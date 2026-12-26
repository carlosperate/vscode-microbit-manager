/**
 * A debug session as a user runs one, on a fake core: the manager's own session, adapter, GDB in
 * its worker and GDB server, in the real workbench. The fake-language fixture names the
 * `bbcmicrobit-manager-fake` type and registers its factory, which asks `globalThis.microbitFakeDebug`.
 */
import type { MicrobitUSBConnection } from '@microbit/microbit-connection/usb';
import * as vscode from 'vscode';

import { startGdbWorker as startWebWorker } from '../../src/browser/gdbHost';
import { OPEN_MEMORY_SETTING } from '../../src/config';
import { reserveBoard } from '../../src/debug/lock';
import { MEMORY_SCHEME } from '../../src/debug/memory';
import { inlineAdapter, openDebugViewAtStart, openMemoryOnFirstStop, resolveDebugConfiguration } from '../../src/debug/register';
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
	const messages: Message[] = [];
	/** How many messages the adapter had sent when the board was last closed. */
	let closedAt = -1;
	const host = await fakeHost(manager.extensionUri, () => fake, (change) => (workers += change), () => (closedAt = messages.length));
	let live = false;
	const hook = globalThis as { microbitFakeDebug?: () => vscode.DebugAdapterDescriptor };
	hook.microbitFakeDebug = () => inlineAdapter(host, manager.extensionUri);
	const disposables = [
		{ dispose: () => delete hook.microbitFakeDebug },
		vscode.debug.registerDebugAdapterTrackerFactory(TYPE, {
			createDebugAdapterTracker: () => ({ onDidSendMessage: (message: Message) => messages.push(message) }),
		}),
		vscode.debug.onDidTerminateDebugSession(() => (live = false)),
		openDebugViewAtStart(TYPE),
		openMemoryOnFirstStop(TYPE),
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
			stackFrames: { id: number; name: string; line: number; source?: { path?: string }; instructionPointerReference?: string }[];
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

	// On, so the check of what opens tests the missing inspector rather than the setting's default.
	await vscode.workspace.getConfiguration().update(OPEN_MEMORY_SETTING, true, vscode.ConfigurationTarget.Global);
	try {
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
		vscode.debug.addBreakpoints([at(ADD_ONE)]);
		await start();
		// GDB opens /dev/remote as a serial device, and the GDB package makes it a terminal.
		const tty = messages.filter((m) => /tty_state/.test(m.body?.output ?? '')).map((m) => m.body?.output?.trim());
		record('the connect logs no tty failure', tty.length === 0, tty.join(' | ') || 'none');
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
		await sleep(1000);
		const memory = vscode.window.tabGroups.all
			.flatMap((group) => group.tabs)
			.filter(({ input }) => (input as { uri?: vscode.Uri } | undefined)?.uri?.scheme === MEMORY_SCHEME);
		record('with no Memory Inspector, the first stop opens no memory', memory.length === 0, memory.map((tab) => tab.label).join(', '));

		let from = messages.length;
		const lastTop = (await frames())[0].id;
		await session!.customRequest('stepIn', { threadId: 1, granularity: 'instruction' });
		await waitFor('stopped', from);
		record('one instruction steps, with interrupts masked', fake.state.dhcsrWrites.some((w) => w & C_MASKINTS), `pc ${fake.registers.get(15)?.toString(16)}`);
		// As the Memory Inspector does, before VS Code asks about the new stop.
		const pc = await Promise.resolve(session!.customRequest('evaluate', { expression: '$pc', frameId: lastTop, context: 'watch' })).then(
			(answer: { result?: string }) => answer.result ?? '',
			(error: unknown) => String(error)
		);
		const newTop = (await frames())[0];
		record(
			"the last stop's top frame id names the new top frame",
			Number(/0x[0-9a-f]+/i.exec(pc)?.[0]) === Number(newTop.instructionPointerReference),
			`${pc} at ${lastTop}, top ${newTop.instructionPointerReference} at ${newTop.id}`
		);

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

		from = messages.length;
		record("stopping ends the session and GDB's worker", await stop(), `${workers} worker(s) left`);
		record('and leaves the board running, with no breakpoint and out of debug', released(), JSON.stringify(fake.state.comparators));
		// Before the board is let go, a Flash pressed at once is refused as the session's.
		const ended = messages.flatMap((m, i) => (i >= from && m.event === 'terminated' ? [i] : []));
		record(
			'the session says it has ended once, after letting the board go',
			ended.length === 1 && ended[0] >= closedAt,
			`terminated at message ${ended.join(', ') || 'none'}; the board closed at ${closedAt}`
		);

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

		// Neither a flash nor the core's attach stops midway, so a launch stopped during one keeps the board until it ends.
		const holder = () => {
			const release = reserveBoard('flash');
			if (typeof release !== 'function') return release;
			release();
			return 'free';
		};
		for (const stage of ['flash', 'attach'] as const) {
			fake = createFakeCore();
			const go = host.hold(stage);
			const late = host.lateCalls();
			const launching = Promise.resolve(vscode.debug.startDebugging(folder, config));
			const reached = await until(() => host.reached());
			// VS Code announces a session only once its launch answers, so every session is stopped.
			const stopping = Promise.resolve(vscode.debug.stopDebugging());
			await sleep(500);
			const during = holder();
			go();
			await Promise.race([stopping, sleep(10_000)]);
			const after = holder();
			const answer = await Promise.race([launching, sleep(5000).then(() => 'no answer in 5 s')]);
			record(
				`a launch stopped during its ${stage} keeps the board until that ends, then lets it go quietly, debug off`,
				reached && during === 'debug' && after === 'free' && answer === false && host.lateCalls() === late && !fake.state.debugEnabled,
				`${reached ? '' : 'never reached; '}during the ${stage} ${during}, after it ${after}; startDebugging ${String(answer)}; ` +
					`${host.lateCalls() - late} call(s) after the board closed; debug ${fake.state.debugEnabled ? 'on' : 'off'}`
			);
		}
	} catch (error) {
		const last = messages.slice(-8).map((m) => `${m.command ?? m.event}${m.success === false ? `(${m.message})` : ''}${m.body?.output ? `: ${m.body.output.trim()}` : ''}`);
		record('a debug session runs on a fake core', false, `${String(error)}; last: ${last.join(' | ')}`);
	} finally {
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
		for (const disposable of disposables) disposable.dispose();
		await vscode.workspace.getConfiguration().update(OPEN_MEMORY_SETTING, undefined, vscode.ConfigurationTarget.Global);
	}
}

/** The Peripheral Inspector reads `definitionPath` with `fetch` when it is http(s), else through workspace.fs. */
export async function checkTheConfigurationNamesTheSvd(manager: vscode.Extension<unknown>, record: Report): Promise<void> {
	const folder = vscode.workspace.workspaceFolders?.[0];
	const launch = { type: TYPE, request: 'launch', name: 'SVD', program: '${workspaceFolder}/debug/program.elf' };
	const named = (await resolveDebugConfiguration(folder, { ...launch }, manager.extensionUri))?.definitionPath as string;
	const expected = vscode.Uri.joinPath(manager.extensionUri, 'assets', 'nrfx', 'nrf52833.svd.xml').toString();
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
 * `hold` parks the next board's flash, or its first debug call, until its release is called.
 */
async function fakeHost(
	manager: vscode.Uri,
	fake: () => FakeCore,
	count: (change: number) => void,
	onClose: () => void
): Promise<DebugHost & { unplug(): void; hold(stage: 'flash' | 'attach'): () => void; reached(): boolean; lateCalls(): number }> {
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
	type Hold = { stage: 'flash' | 'attach'; until: Promise<void>; reached: boolean };
	let held: Hold | undefined;
	let lateCalls = 0;
	const wait = async (hold: Hold | undefined) => {
		if (!hold) return;
		hold.reached = true;
		await hold.until;
	};
	return {
		unplug: () => listeners.forEach((listener) => listener({ status: 'NoAuthorizedDevice', previousStatus: 'Connected' })),
		hold: (stage) => {
			let done!: () => void;
			held = { stage, until: new Promise((resolve) => (done = resolve)), reached: false };
			return () => {
				held = undefined;
				done();
			};
		},
		reached: () => held?.reached ?? false,
		lateCalls: () => lateCalls,
		jspiHint: 'this host has no WebAssembly JSPI',
		gdbScript: dist('gdb.js').toString(true),
		async openBoard() {
			await wait(held?.stage === 'flash' ? held : undefined);
			const core = fake();
			const attaching = held?.stage === 'attach' ? held : undefined;
			let closed = false;
			const call =
				<A extends number[], R>(method: (...args: A) => Promise<R>) =>
				async (...args: A): Promise<R> => {
					await wait(attaching);
					if (closed) lateCalls += 1;
					return method(...args);
				};
			const target = {
				readMem32: call(core.readMem32),
				writeMem32: call(core.writeMem32),
				readBlock: call(core.readBlock),
				readCoreRegister: call(core.readCoreRegister),
				writeCoreRegister: call(core.writeCoreRegister),
			};
			// Shaped as the connection keeps its device and its status events: what the session reaches for.
			const connection = {
				device: { adi: target, cortexM: target },
				addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
				removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
			} as unknown as MicrobitUSBConnection;
			return {
				connection,
				close: async () => {
					closed = true;
					onClose();
				},
			};
		},
		startWorker() {
			count(1);
			const worker = startWorker();
			return { ...worker, terminate: () => (worker.terminate(), count(-1)) };
		},
	};
}
