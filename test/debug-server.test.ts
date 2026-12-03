/**
 * Real GDB, the WebAssembly build the debugger ships, against the server and a fake core, over MI
 * as the debug adapter drives it. One session, in order, as a user's would run.
 */
import { startGdb, type Gdb } from 'arm-none-eabi-gdb-wasm';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Core } from '../src/debug/core';
import { GDB_ARGS } from '../src/debug/gdbProcess';
import { GdbServer } from '../src/debug/server';
import { C_MASKINTS, createFakeCore, RESET_HANDLER, type FakeCore } from './fixtures/fake-core';

const ELF = readFileSync(path.join(__dirname, 'workspace', 'debug', 'program.elf'));

let fake: FakeCore;
let server: GdbServer;
let gdb: Gdb;
const lines: string[] = [];
const waiters = new Set<{ test: (line: string) => boolean; resolve: (line: string) => void }>();
let partial = '';
let token = 0;

function onStdout(text: string) {
	const parts = (partial + text).split('\n');
	partial = parts.pop() ?? '';
	for (const line of parts) {
		lines.push(line);
		for (const waiter of waiters) {
			if (!waiter.test(line)) continue;
			waiters.delete(waiter);
			waiter.resolve(line);
		}
	}
}

function waitFor(test: (line: string) => boolean, from: number, ms = 4000): Promise<string> {
	const seen = lines.slice(from).find(test);
	if (seen !== undefined) return Promise.resolve(seen);
	return new Promise((resolve, reject) => {
		waiters.add({ test, resolve });
		setTimeout(() => reject(new Error(`no MI line matched in ${ms} ms; last: ${lines.slice(-4).join(' | ')}`)), ms);
	});
}

/** An MI command, answered by its result record unless `until` says otherwise. */
function mi(command: string, until?: (line: string, id: number) => boolean): Promise<string> {
	const id = ++token;
	const from = lines.length;
	gdb.stdin(`${id}${command}\n`);
	return waitFor(until ? (line) => until(line, id) : (line) => line.startsWith(`${id}^`), from);
}

const value = (line: string) => /value="([^"]*)"/.exec(line)?.[1] ?? '';
const pc = async () => Number(value(await mi('-data-evaluate-expression $pc')).split(' ')[0]);

/** `^running` comes before GDB sends the continue, so a pause waits for the core to run. */
async function untilRunning(): Promise<void> {
	while (fake.state.halted) await new Promise((resolve) => setTimeout(resolve, 5));
}

async function continueTo(stop: () => Promise<unknown> = async () => {}): Promise<string> {
	const from = lines.length;
	await mi('-exec-continue', (line, id) => line.startsWith(`${id}^running`));
	await stop();
	return waitFor((line) => line.startsWith('*stopped'), from);
}

const pauseOnceRunning = async () => {
	await untilRunning();
	expect(await server.pause()).toBe(true);
};

beforeAll(async () => {
	fake = createFakeCore({ pc: 0x8018 });
	server = new GdbServer(await Core.attach(fake), (bytes) => gdb.remote(bytes));
	gdb = await startGdb({
		files: { '/program.elf': ELF },
		args: GDB_ARGS,
		onStdout,
		onStderr: () => {},
		onRemote: (bytes) => server.receive(bytes),
	});
	// As the debug adapter runs it: GDB waits on the board or on stdin, never both.
	await mi('-gdb-set mi-async off');
	await mi('-file-exec-and-symbols /program.elf');
});

afterAll(async () => {
	gdb?.stdin('-gdb-exit\n');
	await gdb?.exited;
});

describe('GDB through the server', () => {
	it('connects and reads the memory map', async () => {
		expect(await mi('-target-select remote /dev/remote')).toContain('^connected');
		const map = lines.length;
		await mi('-interpreter-exec console "info mem"');
		expect(lines.slice(map).join('\n')).toMatch(/0x00000000\s+0x00080000\s+flash/);
	});

	it('knows the system and FPU registers', async () => {
		const names = await mi('-data-list-register-names');
		for (const name of ['msp', 'psp', 's0', 'fpscr']) expect(names).toContain(`"${name}"`);
		expect(value(await mi('-data-evaluate-expression $msp'))).toMatch(/^0x2001ffc0/);
		expect(value(await mi('-data-evaluate-expression $psp'))).toMatch(/^0x20003000/);
		expect(value(await mi('-data-evaluate-expression $s0'))).toBe('1.5');
	});

	it('runs to a breakpoint, placed as a hardware one', async () => {
		expect(await mi('-break-insert add_one')).toContain('^done');
		const stopped = await continueTo();
		expect(stopped).toContain('breakpoint-hit');
		expect(stopped).toContain('func="add_one"');
		// GDB takes its breakpoints out at every stop, so what is left is the FPB switched on.
		expect(fake.state.fpbEnabled).toBe(true);
	});

	/** The connect and a breakpoint print their stop to the console too, where a source line would warn. */
	it('prints a stop as its location, never a missing source file', () => {
		expect(lines).toContain('~"Breakpoint 1, add_one (value=0) at program.c:5\\n"');
		expect(lines.join('\n')).not.toMatch(/No such file|\\tin program\.c/);
	});

	it("refuses a seventh breakpoint with GDB's own message", async () => {
		for (const address of [0x8018, 0x801c, 0x801e, 0x8020, 0x8026, 0x8028]) await mi(`-break-insert *0x${address.toString(16)}`);
		const from = lines.length;
		await mi('-exec-continue', (line, id) => line.startsWith(`${id}^error`) || line.startsWith('*stopped'));
		expect(lines.slice(from).join('\n')).toMatch(/Cannot insert hardware breakpoint/);
		await mi('-break-delete');
	});

	it('pauses a running program', async () => {
		expect(await continueTo(pauseOnceRunning)).toContain('signal-received');
	});

	/** A Step Over on a line that loops on itself: GDB steps on and on, and the core never runs. */
	it('pauses a step over a line that does not end', async () => {
		fake.state.stepAdvances = false;
		// Each read yields, as a USB transfer does, or the endless stepping starves every timer.
		const read = fake.readMem32;
		fake.readMem32 = (address) => new Promise((resolve) => setImmediate(() => resolve(read(address))));
		const from = lines.length;
		await mi('-exec-next', (line, id) => line.startsWith(`${id}^running`));
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(await server.pause()).toBe(true);
		const stopped = await waitFor((line) => line.startsWith('*stopped'), from);
		fake.state.stepAdvances = true;
		fake.readMem32 = read;
		expect(stopped).toContain('signal-received');
	});

	/** A pause that came while stopped must not turn the next step into a stop where it is. */
	it('ignores a pause while stopped, and steps', async () => {
		await new Promise((resolve) => setTimeout(resolve, 600));
		expect(await server.pause()).toBe(false);
		const before = await pc();
		await mi('-exec-step-instruction', (line) => line.startsWith('*stopped'));
		expect(await pc()).toBe(before + 2);
	});

	it('steps one instruction with interrupts masked, then runs with them back', async () => {
		const before = await pc();
		await mi('-exec-step-instruction', (line) => line.startsWith('*stopped'));
		expect(await pc()).toBe(before + 2);
		expect(fake.state.dhcsrWrites.some((write) => write & C_MASKINTS)).toBe(true);
		await continueTo(pauseOnceRunning);
		expect(fake.state.ranMasked).toBe(false);
	});

	it('reads memory, and never writes flash', async () => {
		expect(await mi('-data-read-memory-bytes 0x20000000 8')).toContain('contents="0000000000000000"');
		expect(await mi('-data-write-memory-bytes 0x1000 00')).toContain('^error');
		expect(await mi('-data-write-memory-bytes 0x20000000 2a')).toContain('^done');
		expect(fake.memory.get(0x20000000)).toBe(0x2a);
	});

	it('resets and halts at the reset vector', async () => {
		expect(await mi('-interpreter-exec console "monitor reset halt"')).toContain('^done');
		expect(fake.registers.get(15)).toBe(RESET_HANDLER);
		expect(fake.state.halted).toBe(true);
	});

	it('leaves the board running with no breakpoint when GDB detaches', async () => {
		await mi('-break-insert add_one');
		await mi('-target-detach');
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(fake.state.comparators.every((c) => c === 0)).toBe(true);
		expect(fake.state.halted).toBe(false);
		expect(fake.state.debugEnabled).toBe(false);
	});
});
