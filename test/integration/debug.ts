/**
 * A debug session as a user runs one, on a fake core: the manager's own session, adapter, GDB in
 * its worker and GDB server, in the real workbench. The fake-language fixture names the
 * `bbcmicrobit-manager-fake` type and registers its factory, which asks `globalThis.microbitFakeDebug`.
 */
import type { MicrobitUSBConnection } from '@microbit/microbit-connection/usb';
import * as vscode from 'vscode';

import { startGdbWorker as startWebWorker } from '../../src/browser/gdbHost';
import { inlineAdapter, resolveDebugConfiguration } from '../../src/debug/register';
import type { DebugHost } from '../../src/debug/session';
import { C_MASKINTS, createFakeCore, type FakeCore } from '../fixtures/fake-core';

type Report = (name: string, ok: boolean, detail: string) => void;

const TYPE = 'bbcmicrobit-manager-fake';
/** `add_one`'s body, and seven distinct lines for the seventh breakpoint. */
const ADD_ONE = 5;
const MORE_LINES = [11, 12, 13, 14, 15, 16];

interface Message {
	type: string;
	command?: string;
	event?: string;
	success?: boolean;
	message?: string;
	body?: { reason?: string; output?: string; breakpoints?: { verified: boolean }[] };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether `done` came true within `ms`. */
async function until(done: () => boolean, ms = 10_000): Promise<boolean> {
	for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(20);
	return done();
}

export async function checkADebugSessionOnAFakeCore(manager: vscode.Extension<unknown>, record: Report): Promise<void> {
	const folder = vscode.workspace.workspaceFolders?.[0];
	if (!folder) {
		record('a debug session runs on a fake core', false, 'no workspace folder');
		return;
	}
	const source = vscode.Uri.joinPath(folder.uri, 'debug', 'program.c');
	let fake: FakeCore = createFakeCore();
	let workers = 0;
	const host = await fakeHost(manager.extensionUri, () => fake, (change) => (workers += change));
	const messages: Message[] = [];
	let live = false;
	const hook = globalThis as { microbitFakeDebug?: () => vscode.DebugAdapterDescriptor };
	hook.microbitFakeDebug = () => inlineAdapter(host, manager.extensionUri);
	const disposables = [
		{ dispose: () => delete hook.microbitFakeDebug },
		vscode.debug.registerDebugAdapterTrackerFactory(TYPE, {
			createDebugAdapterTracker: () => ({ onDidSendMessage: (message: Message) => messages.push(message) }),
		}),
		vscode.debug.onDidTerminateDebugSession(() => (live = false)),
	];
	// The manager's own resolution, which its real type gets from its provider.
	const config = (await resolveDebugConfiguration(
		folder,
		{
			type: TYPE,
			request: 'launch',
			name: 'Fake core',
			program: '${workspaceFolder}/debug/program.elf',
			sourceMap: { '/project/source/': '${workspaceFolder}/debug/' },
		},
		manager.extensionUri
	))!;
	const at = (line: number) => new vscode.SourceBreakpoint(new vscode.Location(source, new vscode.Position(line - 1, 0)));

	async function waitFor(event: string, from: number, ms = 20_000, reason?: string): Promise<Message> {
		const hit = () =>
			messages.slice(from).find((m) => m.type === 'event' && m.event === event && (!reason || m.body?.reason === reason));
		if (!(await until(() => hit() !== undefined, ms))) throw new Error(`no ${event} event within ${ms} ms`);
		return hit()!;
	}
	let session: vscode.DebugSession | undefined;
	const frames = async () =>
		((await session!.customRequest('stackTrace', { threadId: 1, startFrame: 0, levels: 100 })) as {
			stackFrames: { name: string; line: number; source?: { path?: string } }[];
		}).stackFrames;
	async function start(): Promise<Message> {
		const from = messages.length;
		// A launch that fails shows a modal dialog, which nobody answers here.
		const started = await Promise.race([
			Promise.resolve(vscode.debug.startDebugging(folder, config)),
			sleep(30_000).then(() => 'no answer in 30 s'),
		]);
		if (started !== true) throw new Error(`startDebugging: ${started}`);
		session = vscode.debug.activeDebugSession;
		live = true;
		// The adapter reports the attach's own stop first, then runs on to the breakpoint.
		return waitFor('stopped', from, 20_000, 'breakpoint');
	}
	/** Whether the session ended, and GDB's worker with it, within 10 s. */
	async function stop(): Promise<boolean> {
		await vscode.debug.stopDebugging(session);
		return until(() => !live && workers === 0);
	}
	const released = () => !fake.state.halted && !fake.state.debugEnabled && fake.state.comparators.every((c) => c === 0);

	try {
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
		vscode.debug.addBreakpoints([at(ADD_ONE)]);
		await start();
		const set = messages.find((m) => m.type === 'response' && m.command === 'setBreakpoints');
		record('a breakpoint set in the editor is verified', set?.body?.breakpoints?.[0]?.verified === true, JSON.stringify(set?.body?.breakpoints));
		let top = (await frames())[0];
		// Desktop VS Code hands a file back as its plain path.
		const named = top?.source?.path === source.toString() || (source.scheme === 'file' && top?.source?.path === source.fsPath);
		record(
			'the session runs into it, the frame naming the workspace file',
			top?.line === ADD_ONE && named,
			`${top?.name} ${top?.source?.path}:${top?.line}`
		);
		const opened = await until(() => vscode.window.activeTextEditor?.document.uri.toString() === source.toString(), 5000);
		record('VS Code opens that source', opened, String(vscode.window.activeTextEditor?.document.uri));

		let from = messages.length;
		await session!.customRequest('stepIn', { threadId: 1, granularity: 'instruction' });
		await waitFor('stopped', from);
		record('one instruction steps, with interrupts masked', fake.state.dhcsrWrites.some((w) => w & C_MASKINTS), `pc ${fake.registers.get(15)?.toString(16)}`);

		vscode.debug.addBreakpoints(MORE_LINES.map(at));
		await until(() => messages.filter((m) => m.command === 'setBreakpoints').length > 1, 5000);
		from = messages.length;
		const said = () => messages.slice(from).map((m) => m.body?.output ?? m.message ?? '');
		const refused = (text: string) => /Cannot insert hardware|HW breakpoint limit reached/.test(text);
		const continued = await Promise.resolve(session!.customRequest('continue', { threadId: 1 })).then(
			() => '',
			(error: Error) => error.message
		);
		await until(() => refused(continued) || said().some(refused), 5000);
		const refusal = [continued, ...said()].find(refused);
		record('a seventh breakpoint is refused, saying why', refusal !== undefined, refusal?.trim().slice(0, 100) ?? said().join(' | ').slice(0, 200));

		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
		await sleep(500);
		await Promise.resolve(session!.customRequest('continue', { threadId: 1 })).catch(() => undefined);
		await until(() => !fake.state.halted, 5000);
		from = messages.length;
		await session!.customRequest('pause', { threadId: 1 });
		const paused = await waitFor('stopped', from);
		const stack = await frames();
		record('pause stops the running program', fake.state.halted, `${paused.body?.reason}, ${stack.length} frame(s)`);

		// GDB reads no command while the program runs, so the adapter pauses it to insert one.
		await Promise.resolve(session!.customRequest('continue', { threadId: 1 })).catch(() => undefined);
		await until(() => !fake.state.halted, 5000);
		from = messages.length;
		vscode.debug.addBreakpoints([at(ADD_ONE)]);
		const reached = await waitFor('stopped', from, 10_000, 'breakpoint').then(
			() => true,
			() => false
		);
		const hitLine = reached ? (await frames())[0]?.line : undefined;
		const stops = messages.slice(from).filter((m) => m.event === 'stopped').map((m) => m.body?.reason);
		record('a breakpoint added while the program runs is hit', hitLine === ADD_ONE, `line ${hitLine}, stops: ${stops.join(', ') || 'none'}`);
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);

		record("stopping ends the session and GDB's worker", await stop(), `${workers} worker(s) left`);
		record('and leaves the board running, with no breakpoint and out of debug', released(), JSON.stringify(fake.state.comparators));

		fake = createFakeCore();
		vscode.debug.addBreakpoints([at(ADD_ONE)]);
		await start();
		top = (await frames())[0];
		record('a second session stops there again', top?.line === ADD_ONE, `${top?.name}:${top?.line}`);

		// GDB, synchronous here, reads no command while the program runs.
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
		await sleep(500);
		await Promise.resolve(session!.customRequest('continue', { threadId: 1 })).catch(() => undefined);
		await until(() => !fake.state.halted, 5000);
		record('stopping while the program runs ends the session too', await stop(), `${workers} worker(s) left`);
		record('and leaves the board running, as found', released(), JSON.stringify({ halted: fake.state.halted, debug: fake.state.debugEnabled }));

		fake = createFakeCore();
		vscode.debug.addBreakpoints([at(ADD_ONE)]);
		await start();
		host.unplug();
		const run = await Promise.resolve(session!.customRequest('continue', { threadId: 1 })).then(
			() => 'continued',
			(error: Error) => error.message
		);
		record('with the board unplugged, the program cannot be run', /disconnected/.test(run), run.slice(0, 80));
		top = (await frames())[0];
		record('and where it stopped still shows', top?.line === ADD_ONE, `${top?.name}:${top?.line}`);
		record("stopping then ends the session and GDB's worker", await stop(), `${workers} worker(s) left`);

		fake = createFakeCore();
		vscode.debug.addBreakpoints([at(ADD_ONE)]);
		await start();
		top = (await frames())[0];
		record('and the board is free for the next session', top?.line === ADD_ONE, `${top?.name}:${top?.line}`);
		await stop();
	} catch (error) {
		const last = messages.slice(-8).map((m) => `${m.command ?? m.event}${m.success === false ? `(${m.message})` : ''}${m.body?.output ? `: ${m.body.output.trim()}` : ''}`);
		record('a debug session runs on a fake core', false, `${String(error)}; last: ${last.join(' | ')}`);
	} finally {
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
		for (const disposable of disposables) disposable.dispose();
	}
}

/** The Peripheral Inspector reads `definitionPath` with `fetch` when it is http(s), else through workspace.fs. */
export async function checkTheConfigurationNamesTheSvd(manager: vscode.Extension<unknown>, record: Report): Promise<void> {
	const folder = vscode.workspace.workspaceFolders?.[0];
	const launch = { type: TYPE, request: 'launch', name: 'SVD', program: '${workspaceFolder}/debug/program.elf' };
	const named = (await resolveDebugConfiguration(folder, { ...launch }, manager.extensionUri))?.definitionPath as string;
	const expected = vscode.Uri.joinPath(manager.extensionUri, 'assets', 'nrfx', 'nrf52833.svd').toString();
	let text = '';
	try {
		text = named.startsWith('http')
			? await (await fetch(named)).text()
			: new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.parse(named)));
	} catch (error) {
		text = String(error);
	}
	record(
		"a debug configuration names the manager's nRF52833 SVD, which reads",
		named === expected && text.includes('<name>nrf52833</name>'),
		`${named}: ${text.length} characters`
	);

	const own = { ...launch, definitionPath: '${workspaceFolder}/my.svd' };
	const kept = (await resolveDebugConfiguration(folder, own, manager.extensionUri))?.definitionPath;
	const mine = folder && `${folder.uri.toString().replace(/\/$/, '')}/my.svd`;
	record('one naming its own SVD keeps it, its folder put in as a URI', kept === mine, String(kept));
}

/**
 * The manager's own GDB workers, built into its `dist/`, over a board that is the fake core.
 * `unplug` tells the session the board has gone, as the connection does when its cable is pulled.
 */
async function fakeHost(
	manager: vscode.Uri,
	fake: () => FakeCore,
	count: (change: number) => void
): Promise<DebugHost & { unplug(): void }> {
	const dist = (name: string) => vscode.Uri.joinPath(manager, 'dist', name);
	// Loaded only on the desktop: on the web, `node:worker_threads` throws at load.
	const startWorker =
		typeof Worker === 'function'
			? () => startWebWorker(dist('gdb-worker-web.js').toString(true))
			: await import('../../src/node/gdbHost').then(
					({ startGdbWorker }) =>
						() =>
							startGdbWorker(dist('gdb-worker-node.js').fsPath)
				);
	type Listener = (change: { status: string; previousStatus: string }) => void;
	const listeners = new Set<Listener>();
	return {
		unplug: () => listeners.forEach((listener) => listener({ status: 'NoAuthorizedDevice', previousStatus: 'Connected' })),
		jspiHint: 'this host has no WebAssembly JSPI',
		gdbScript: dist('gdb.js').toString(true),
		async openBoard() {
			const core = fake();
			// Shaped as the connection keeps its device and its status events: what the session reaches for.
			const connection = {
				device: { adi: core, cortexM: core },
				addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
				removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
			} as unknown as MicrobitUSBConnection;
			return { connection, close: async () => {} };
		},
		startWorker() {
			count(1);
			const worker = startWorker();
			return { ...worker, terminate: () => (worker.terminate(), count(-1)) };
		},
	};
}
