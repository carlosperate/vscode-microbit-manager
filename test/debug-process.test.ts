import { describe, expect, it } from 'vitest';

import type { FromWorker, ToWorker } from '../src/debug/gdbWorker';
import { GdbProcess } from '../src/debug/gdbProcess';

function fakeWorker() {
	let listener: (message: FromWorker) => void = () => {};
	const posted: ToWorker[] = [];
	let terminated = false;
	return {
		posted,
		terminated: () => terminated,
		send: (message: FromWorker) => listener(message),
		worker: {
			post: (message: ToWorker) => posted.push(message),
			onMessage: (next: (message: FromWorker) => void) => (listener = next),
			terminate: () => (terminated = true),
		},
	};
}

const remote = () => {
	const received: Uint8Array[] = [];
	let paused = 0;
	return { received, paused: () => paused, receive: (bytes: Uint8Array) => received.push(bytes), pause: async () => (paused++, true) };
};

describe("GDB's process", () => {
	/** The adapter listens only after spawning, and waits for the prompt GDB has printed by then. */
	it('holds what GDB prints until the adapter listens', async () => {
		const { worker, send } = fakeWorker();
		const process = new GdbProcess(worker, remote(), () => {});
		send({ type: 'stdout', text: '(gdb) \n' });
		const heard: string[] = [];
		process.stdout.on('data', (text: string) => heard.push(text));
		await Promise.resolve();
		expect(heard).toEqual(['(gdb) \n']);
	});

	it("passes stdin to the worker and the remote connection's bytes to the server", () => {
		const { worker, posted, send } = fakeWorker();
		const end = remote();
		const process = new GdbProcess(worker, end, () => {});
		let written = false;
		process.stdin.write('-gdb-exit\n', () => (written = true));
		send({ type: 'remote', bytes: Uint8Array.of(0x24) });
		expect(posted).toEqual([{ type: 'stdin', text: '-gdb-exit\n' }]);
		expect(written).toBe(true);
		expect(end.received).toEqual([Uint8Array.of(0x24)]);
	});

	/** WebAssembly has no signals: the adapter's pause is the server's. */
	it('pauses on SIGINT and ends on any other kill', () => {
		const { worker, terminated } = fakeWorker();
		const end = remote();
		const process = new GdbProcess(worker, end, () => {});
		let exit: unknown[] = [];
		let closed = false;
		process.on('exit', (...args) => (exit = args));
		process.stdin.on('close', () => (closed = true));
		process.kill('SIGINT');
		expect(end.paused()).toBe(1);
		expect(terminated()).toBe(false);
		process.kill();
		expect(terminated()).toBe(true);
		expect(exit).toEqual([null, 'SIGTERM']);
		expect(closed).toBe(true);
	});

	/** The adapter kills GDB as it leaves, and the session closes it too. */
	it('ends GDB once, however often it is killed', () => {
		const { worker } = fakeWorker();
		let terminations = 0;
		const process = new GdbProcess({ ...worker, terminate: () => terminations++ }, remote(), () => {});
		process.kill();
		process.kill();
		expect(terminations).toBe(1);
	});

	/** The adapter waits for the first prompt forever, so an exit before it is a failure to start. */
	it("gives GDB's errors when it exits before its first prompt, and nothing after", () => {
		const early = fakeWorker();
		let failure: string | undefined = 'unset';
		new GdbProcess(early.worker, remote(), (reason) => (failure = reason));
		early.send({ type: 'stderr', text: 'CompileError: bad wasm\n' });
		early.send({ type: 'exit', code: 1 });
		expect(failure).toBe('CompileError: bad wasm');

		const late = fakeWorker();
		new GdbProcess(late.worker, remote(), (reason) => (failure = reason));
		late.send({ type: 'stdout', text: '(gdb) \n' });
		late.send({ type: 'exit', code: 0 });
		expect(failure).toBeUndefined();
	});
});
