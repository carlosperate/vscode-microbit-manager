/**
 * The `bbcmicrobit-manager` debug type: cdt-gdb-adapter's target session drives GDB, built as
 * WebAssembly and run in a worker, which drives the GDB server here over the board module. A
 * launch reserves the board, has the host open it (flashing the configuration's hex first), then
 * attaches GDB to it.
 */
import type { BoardVersion, ConnectionStatusChange } from '@microbit/microbit-connection';
import type { MicrobitUSBConnection } from '@microbit/microbit-connection/usb';
import type { DebugProtocol } from '@vscode/debugprotocol';
import { hasJspi } from 'arm-none-eabi-gdb-wasm';
import {
	GDBBackend,
	GDBTargetDebugSession,
	type IGDBBackendFactory,
	type IStdioProcess,
	type TargetAttachRequestArguments,
} from 'cdt-gdb-adapter/dist/web';
import * as vscode from 'vscode';

import { PRODUCT } from '../config';
import { log } from '../log';
import { describeError } from '../ui/errors';
import { isLive } from '../usb/policy';
import { Core, sleep } from './core';
import { StableFrames } from './frames';
import { GDB_ARGS, GdbProcess, type GdbWorker } from './gdbProcess';
import { BUSY, reserveBoard } from './lock';
import { createPathMap, hasScheme, mapSources, withoutUnreadable, type PathMap, type SourceMap } from './paths';
import { GdbServer } from './server';
import { debugTargetOf } from './target';

interface MicrobitLaunchArguments extends DebugProtocol.LaunchRequestArguments {
	/** The ELF, as a URI or a path. */
	program: string;
	/** Flashed before the session, when given. */
	hex?: string;
	sourceMap?: SourceMap;
}

export interface SessionBoard {
	connection: MicrobitUSBConnection;
	close(): Promise<void>;
}

/** What differs between the web and the desktop. */
export interface DebugHost {
	/** What the user must update when this host has no WebAssembly JSPI. */
	jspiHint: string;
	/** `dist/gdb.js`, for a web worker to load. */
	gdbScript?: string;
	/**
	 * A V2, checked with `requireV2` before anything is written, then `hex` flashed if given, under
	 * the session's reservation. Undefined once the user has been told why not.
	 */
	openBoard(hex: Uint8Array | undefined, name: string | undefined): Promise<SessionBoard | undefined>;
	startWorker(): GdbWorker;
}

/** The memory map, registers and breakpoint unit here are the nRF52833's. */
export function requireV2(version: BoardVersion | undefined): void {
	if (version === 'V2') return;
	throw new Error(
		`Debugging needs a micro:bit V2, and ${version ? `this one is a ${version}` : 'this one did not say which it is'}.`
	);
}

/** Where the program sits in GDB's own file system. */
const PROGRAM = '/program.elf';

/** Desktop VS Code sends a file source as its plain path. */
const asUri = (path: string): string => (hasScheme(path) ? path : vscode.Uri.file(path).toString());

const read = (path: string) => vscode.workspace.fs.readFile(vscode.Uri.parse(asUri(path)));

export const exists = (uri: vscode.Uri): Promise<boolean> =>
	Promise.resolve(vscode.workspace.fs.stat(uri)).then(
		() => true,
		() => false
	);

const readable = (path: string) => exists(vscode.Uri.parse(asUri(path)));

/** GDB's backtrace through CODAL's idle fiber never ends by itself. */
const BACKTRACE_LIMIT = 64;

/** Long enough for GDB to detach and exit; past it, the session ends without them. */
const STOP_MS = 5000;

const BOARD_LOST =
	`${PRODUCT}: the micro:bit was disconnected. The debugger keeps showing where it stopped, but ` +
	'cannot run the program: stop debugging, connect the micro:bit and start again.';

/** Refused once the board has gone, so what the session last read stays true. */
const RESUMING = new Set(['continue', 'next', 'stepIn', 'stepOut', 'stepBack', 'reverseContinue', 'goto', 'pause', 'restart', 'restartFrame']);

export class MicrobitDebugSession extends GDBTargetDebugSession {
	readonly #launcher: Launcher;
	#ending?: Promise<void>;
	#paths: PathMap = createPathMap({}, asUri);
	readonly #readable = new Map<string, Promise<boolean>>();

	constructor(host: DebugHost, extensionUri: vscode.Uri) {
		const launcher = new Launcher(host, extensionUri, () => void vscode.window.showWarningMessage(BOARD_LOST));
		const factory: IGDBBackendFactory = {
			createGDBManager: async () => ({
				getVersion: async () => '17.2',
				start: () => launcher.startGdb(),
				stop: () => launcher.close(),
			}),
			createBackend: async (_session, manager, _args, name) => new GDBBackend(manager, name),
		};
		super(factory);
		this.#launcher = launcher;
		// The adapter only calls create, get and reset, which is all StableFrames has.
		this.frameHandles = new StableFrames() as unknown as MicrobitDebugSession['frameHandles'];
	}

	/** The user's launch becomes an attach: the GDB server is ours, in this process, not one to start. */
	protected async launchRequest(response: DebugProtocol.LaunchResponse, args: MicrobitLaunchArguments): Promise<void> {
		try {
			this.#paths = createPathMap(args.sourceMap ?? {}, asUri);
			await this.#launcher.open(args);
		} catch (error) {
			await this.#launcher.close();
			// A launch the user stopped fails only because they did, so VS Code shows no dialog for it.
			const format = error instanceof Error ? error.message : String(error);
			log(`Debug launch ${this.#ending ? 'stopped' : 'failed'}: ${format}`);
			this.sendErrorResponse(response, { id: 1, format, showUser: !this.#ending });
			return;
		}
		const attach: TargetAttachRequestArguments = {
			program: PROGRAM,
			// GDB waits on the board or on stdin, never both, so a pause is ours to send (`kill`).
			gdbAsync: false,
			// The program is in flash, where only the FPB can break.
			hardwareBreakpoint: true,
			initCommands: [`set backtrace limit ${BACKTRACE_LIMIT}`],
			target: {
				connectCommands: ['-target-select remote /dev/remote', '-interpreter-exec console "monitor reset halt"'],
			},
		};
		await Promise.race([
			this.attachRequest(response, attach),
			this.#launcher.failedToStart.then((reason) => this.sendErrorResponse(response, 1, `GDB could not start: ${reason}`)),
		]);
	}

	/** VS Code stops a launched session with `terminate`, which the adapter offers but leaves empty. */
	protected async terminateRequest(response: DebugProtocol.TerminateResponse): Promise<void> {
		await this.#end();
		this.sendResponse(response);
	}

	protected async disconnectRequest(response: DebugProtocol.DisconnectResponse): Promise<void> {
		await this.#end();
		this.sendResponse(response);
	}

	/** Once: VS Code sends `disconnect` after `terminate`, and `terminated` is said once. */
	#end(): Promise<void> {
		this.#ending ??= this.#stop();
		return this.#ending;
	}

	/**
	 * GDB, synchronous here, reads no command while the program runs, and the adapter pauses
	 * only an asynchronous GDB before it detaches, so the core is halted first. A GDB that still
	 * does not answer is ended with the session: the board is let go either way, before
	 * `terminated`, or a Flash pressed at once is refused as the session's.
	 */
	async #stop(): Promise<void> {
		try {
			if (this.isRunning && (await this.#launcher.pause())) {
				for (const end = Date.now() + STOP_MS; this.isRunning && Date.now() < end; ) await sleep(20);
			}
			// Unset when the launch failed before GDB started, and the adapter's disconnect reads it.
			if (this.gdb as typeof this.gdb | undefined) await Promise.race([this.doDisconnectRequest(false), sleep(STOP_MS)]);
		} catch (error) {
			log(`Debug session: stopping: ${describeError(error)}`);
		} finally {
			await this.#launcher.close();
			this.sendEvent({ seq: 0, type: 'event', event: 'terminated' });
		}
	}

	protected dispatchRequest(request: DebugProtocol.Request): void {
		if (this.#launcher.lost && RESUMING.has(request.command)) {
			const response = { seq: 0, type: 'response', request_seq: request.seq, command: request.command, success: true };
			this.sendErrorResponse(response, 1, BOARD_LOST);
			return;
		}
		mapSources(request.arguments, this.#paths.toDwarf);
		super.dispatchRequest(request);
	}

	sendResponse(response: DebugProtocol.Response): void {
		mapSources(response.body, this.#paths.fromDwarf);
		const frames = (response as DebugProtocol.StackTraceResponse).body?.stackFrames;
		if (response.command !== 'stackTrace' || !frames) {
			super.sendResponse(response);
			return;
		}
		const send = () => super.sendResponse(response);
		void withoutUnreadable(frames, this.#paths.mapped, readable, this.#readable).then(send, send);
	}

	sendEvent(event: DebugProtocol.Event): void {
		mapSources(event.body, this.#paths.fromDwarf);
		super.sendEvent(event);
	}

	dispose(): void {
		void this.#launcher.close();
		super.dispose();
	}
}

/** The board, the server and GDB's worker for one session, and letting all three go. */
class Launcher {
	readonly #host: DebugHost;
	readonly #extensionUri: vscode.Uri;
	readonly #onLost: () => void;
	#release?: () => void;
	#opening?: Promise<void>;
	#board?: SessionBoard;
	#server?: GdbServer;
	#worker?: GdbWorker;
	#files?: { elf: Uint8Array; wasm: Uint8Array };
	#closing?: Promise<void>;
	#process?: GdbProcess;
	#unwatch?: () => void;
	#failedToStart!: (reason: string) => void;

	/** The board went away mid-session; it stays gone for this session. */
	lost = false;

	/** Settles if GDB exits before its first prompt, which the adapter would wait for forever. */
	readonly failedToStart = new Promise<string>((resolve) => (this.#failedToStart = resolve));

	constructor(host: DebugHost, extensionUri: vscode.Uri, onLost: () => void) {
		this.#host = host;
		this.#extensionUri = extensionUri;
		this.#onLost = onLost;
	}

	/**
	 * Reserved before the board is chosen or flashed, so no other flash or session gets in. A
	 * session ended while the board opens keeps it until the flash and the core's attach end, as
	 * neither stops midway, then lets it go and carries on no further.
	 */
	async open(args: MicrobitLaunchArguments): Promise<void> {
		if (!hasJspi()) throw new Error(this.#host.jspiHint);
		const release = reserveBoard('debug');
		if (typeof release !== 'function') throw new Error(BUSY[release]);
		this.#release = release;
		const [elf, hex, wasm] = await Promise.all([
			read(args.program),
			args.hex ? read(args.hex) : undefined,
			vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.#extensionUri, 'dist', 'gdb.wasm')),
		]);
		this.#stillWanted();
		this.#opening = this.#attach(hex, args.hex && vscode.Uri.parse(asUri(args.hex)).path.split('/').pop());
		await this.#opening;
		this.#stillWanted();
		this.#files = { elf, wasm };
	}

	/** The server is made here, so a session stopped during the attach still lets the core go. */
	async #attach(hex: Uint8Array | undefined, name: string | undefined): Promise<void> {
		this.#board = await this.#host.openBoard(hex, name);
		this.#stillWanted();
		const connection = this.#board?.connection;
		if (!connection) throw new Error('The micro:bit could not be reached, so there is nothing to debug.');
		const onStatus = ({ status }: ConnectionStatusChange) => {
			if (isLive(status) || this.lost || this.#closing) return;
			this.lost = true;
			this.#onLost();
		};
		connection.addEventListener('status', onStatus);
		this.#unwatch = () => connection.removeEventListener('status', onStatus);
		const core = await Core.attach(debugTargetOf(connection, () => this.lost, log));
		this.#server = new GdbServer(core, (bytes) => this.#worker?.post({ type: 'remote', bytes }, [bytes.buffer as ArrayBuffer]), log);
	}

	#stillWanted(): void {
		if (this.#closing) throw new Error('The debug session was stopped.');
	}

	/** False when the program was not running. */
	pause(): Promise<boolean> {
		return this.#server?.pause() ?? Promise.resolve(false);
	}

	/** GDB's worker, as the process the adapter expects to spawn. */
	async startGdb(): Promise<IStdioProcess> {
		this.#stillWanted();
		const server = this.#server;
		const files = this.#files;
		if (!server || !files) throw new Error('The micro:bit was not opened before GDB started.');
		const worker = this.#host.startWorker();
		this.#worker = worker;
		const process = new GdbProcess(worker, server, (earlyFailure) => {
			if (earlyFailure !== undefined) this.#failedToStart(earlyFailure);
			void this.close();
		});
		this.#process = process;
		// Exactly the file's bytes: what the host read may be a view into a larger buffer.
		const wasm = files.wasm.slice().buffer;
		worker.post(
			{
				type: 'start',
				wasm,
				files: { [PROGRAM]: files.elf },
				args: GDB_ARGS,
				script: this.#host.gdbScript,
			},
			[wasm]
		);
		this.#files = undefined;
		return process as unknown as IStdioProcess;
	}

	/** Leaves the board running as it was found and frees it for Flash. Safe to call twice. */
	close(): Promise<void> {
		// Started a tick later: killing GDB calls back here, which must find `#closing` already set.
		this.#closing ??= Promise.resolve().then(async () => {
			await this.#opening?.catch(() => undefined);
			this.#unwatch?.();
			// An exit the adapter hears, so it stops waiting on a GDB that has gone.
			this.#process?.kill();
			await this.#server?.close().catch((error: unknown) => log(`Could not let go of the micro:bit: ${describeError(error)}`));
			await this.#board?.close().catch((error: unknown) => log(`Could not close the micro:bit: ${describeError(error)}`));
			this.#release?.();
		});
		return this.#closing;
	}
}
