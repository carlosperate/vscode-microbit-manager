import { describe, expect, it } from 'vitest';

import { bounded, Core, type DebugTarget } from '../src/debug/core';
import { AIRCR, C_DEBUGEN, C_HALT, C_MASKINTS, createFakeCore, RESET_HANDLER } from './fixtures/fake-core';

describe('the core', () => {
	it('takes debug control without stopping a running program', async () => {
		const fake = createFakeCore();
		fake.state.halted = false;
		const core = await Core.attach(fake);
		expect(fake.state.debugEnabled).toBe(true);
		expect(fake.state.halted).toBe(false);
		expect(core.breakpointLimit).toBe(6);
	});

	it('halts', async () => {
		const fake = createFakeCore();
		fake.state.halted = false;
		const core = await Core.attach(fake);
		await core.halt();
		expect(await core.isHalted()).toBe(true);
	});

	/** On the nRF52833 one write leaves the mask set, so CODAL's timers never fire again. */
	it('unmasks interrupts while still halted, then resumes', async () => {
		const fake = createFakeCore();
		const core = await Core.attach(fake);
		await core.step();
		expect(fake.state.maskInterrupts).toBe(true);
		const stop = core.run();
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(fake.state.halted).toBe(false);
		expect(fake.state.ranMasked).toBe(false);
		expect(fake.state.dhcsrWrites.slice(-2)).toEqual([C_DEBUGEN | C_HALT, C_DEBUGEN]);
		await core.pause();
		expect(await stop).toBe('paused');
	});

	it('steps with interrupts masked', async () => {
		const fake = createFakeCore({ pc: 0x1000 });
		const core = await Core.attach(fake);
		await core.step();
		expect(fake.registers.get(15)).toBe(0x1002);
		expect(fake.state.dhcsrWrites).toContain(C_DEBUGEN | C_MASKINTS | C_HALT);
	});

	it('runs into a breakpoint and says so', async () => {
		const fake = createFakeCore();
		const core = await Core.attach(fake);
		expect(await core.addBreakpoint(0x1c6a2)).toBe(true);
		expect(await core.run()).toBe('breakpoint');
		expect(fake.registers.get(15)).toBe(0x1c6a2);
	});

	it('says a pause stopped it, not a breakpoint', async () => {
		const fake = createFakeCore();
		const core = await Core.attach(fake);
		const stop = core.run();
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(await core.pause()).toBe(true);
		expect(await stop).toBe('paused');
		expect(await core.pause()).toBe(false);
	});

	it('keeps a pause that arrives while a run is starting', async () => {
		const core = await Core.attach(createFakeCore());
		const stop = core.run();
		expect(await core.pause()).toBe(true);
		expect(await stop).toBe('paused');
	});

	it('resets to the reset vector, halted when asked', async () => {
		const fake = createFakeCore();
		fake.state.halted = false;
		const core = await Core.attach(fake);
		await core.reset(true);
		expect(fake.state.halted).toBe(true);
		expect(fake.registers.get(15)).toBe(RESET_HANDLER);
		expect(fake.state.demcr & 1).toBe(0);
	});

	/** Left set, every later reset, the board's button included, would stop the program. */
	it('does not leave the board to halt on reset when a reset fails', async () => {
		const fake = createFakeCore();
		fake.state.halted = false;
		const core = await Core.attach(fake);
		const write = fake.writeMem32;
		fake.writeMem32 = async (address, value) => {
			if (address === AIRCR) throw new Error('USB stalled');
			return write(address, value);
		};
		await expect(core.reset(true)).rejects.toThrow('USB stalled');
		expect(fake.state.demcr & 1).toBe(0);
	});

	it('reads and writes registers and memory, at any alignment', async () => {
		const fake = createFakeCore();
		const core = await Core.attach(fake);
		await core.writeRegister(0, 0xdeadbeef);
		expect(await core.readRegister(0)).toBe(0xdeadbeef);
		await core.writeMemory(0x20000001, Uint8Array.of(0x11, 0x22, 0x33, 0x44));
		expect(fake.memory.get(0x20000000)).toBe(0x33221100);
		expect(fake.memory.get(0x20000004)).toBe(0x44);
		expect([...(await core.readMemory(0x20000002, 3))]).toEqual([0x22, 0x33, 0x44]);
	});
});

describe('memory', () => {
	/** GDB reads here whenever a system register is looked at. */
	it('reads the system region at its own address, one word as a word and more as a block', async () => {
		const fake = createFakeCore();
		const words: number[] = [];
		const blocks: [number, number][] = [];
		const readMem32 = fake.readMem32;
		const readBlock = fake.readBlock;
		fake.readMem32 = (address) => (words.push(address), readMem32(address));
		fake.readBlock = (address, count) => (blocks.push([address, count]), readBlock(address, count));
		const core = await Core.attach(fake);
		words.length = 0;
		await core.readMemory(0xe000ed00, 4);
		await core.readMemory(0xe000ed02, 4);
		expect(words).toEqual([0xe000ed00]);
		expect(blocks).toEqual([[0xe000ed00, 2]]);
	});

	it('writes a whole word once, as it is, with no read', async () => {
		const fake = createFakeCore();
		const reads: number[] = [];
		const writes: number[] = [];
		const read = fake.readMem32;
		const write = fake.writeMem32;
		fake.readMem32 = (address) => (reads.push(address), read(address));
		fake.writeMem32 = (address, value) => (writes.push(address), write(address, value));
		const core = await Core.attach(fake);
		reads.length = writes.length = 0;
		await core.writeMemory(0x40000500, Uint8Array.of(1, 0, 0, 0));
		expect(writes).toEqual([0x40000500]);
		expect(reads).toEqual([]);
		expect(fake.memory.get(0x40000500)).toBe(1);
	});

	it('refuses part of a word outside RAM, where a read can change what it reads', async () => {
		const core = await Core.attach(createFakeCore());
		await expect(core.writeMemory(0x40000501, Uint8Array.of(1))).rejects.toThrow('only whole words');
	});
});

describe('hardware breakpoints', () => {
	it('places one in the lower or upper halfword', async () => {
		const fake = createFakeCore();
		const core = await Core.attach(fake);
		await core.addBreakpoint(0x1000);
		await core.addBreakpoint(0x1006);
		expect(fake.state.fpbEnabled).toBe(true);
		expect(fake.state.comparators.slice(0, 2)).toEqual([0x40001001, 0x80001005]);
	});

	/** GDB reports the refusal as "Cannot insert hardware breakpoint", which is the user's limit. */
	it('refuses a seventh, and anything outside the code region', async () => {
		const core = await Core.attach(createFakeCore());
		for (let i = 0; i < 6; i++) expect(await core.addBreakpoint(0x1000 + 4 * i)).toBe(true);
		expect(await core.addBreakpoint(0x2000)).toBe(false);
		expect(await (await Core.attach(createFakeCore())).addBreakpoint(0x20000000)).toBe(false);
	});

	it('shares a comparator between two breakpoints at one address', async () => {
		const fake = createFakeCore();
		const core = await Core.attach(fake);
		await core.addBreakpoint(0x1000);
		await core.addBreakpoint(0x1000);
		await core.removeBreakpoint(0x1000);
		expect(fake.state.comparators[0]).not.toBe(0);
		await core.removeBreakpoint(0x1000);
		expect(fake.state.comparators[0]).toBe(0);
		expect(await core.addBreakpoint(0x1004)).toBe(true);
	});
});

describe('letting go', () => {
	it('leaves the board running with no breakpoint, unmasked and out of debug', async () => {
		const fake = createFakeCore();
		const core = await Core.attach(fake);
		await core.addBreakpoint(0x1000);
		await core.step();
		await core.release();
		expect(fake.state.comparators.every((c) => c === 0)).toBe(true);
		expect(fake.state.fpbEnabled).toBe(false);
		expect(fake.state.maskInterrupts).toBe(false);
		expect(fake.state.halted).toBe(false);
		expect(fake.state.debugEnabled).toBe(false);
	});

	it('ends a run in progress', async () => {
		const core = await Core.attach(createFakeCore());
		const stop = core.run();
		await new Promise((resolve) => setTimeout(resolve, 5));
		await core.release();
		expect(await stop).toBe('released');
	});
});

describe('a board that stops answering', () => {
	it('times a call out', async () => {
		await expect(bounded(new Promise(() => {}), 20)).rejects.toThrow('did not answer within 20 ms');
	});

	it('ends a run once polling keeps failing', async () => {
		const fake = createFakeCore();
		const core = await Core.attach(fake);
		const stop = core.run();
		await new Promise((resolve) => setTimeout(resolve, 5));
		const gone: DebugTarget['readMem32'] = () => Promise.reject(new Error('USB gone'));
		fake.readMem32 = gone;
		await expect(stop).rejects.toThrow('USB gone');
	});
});
