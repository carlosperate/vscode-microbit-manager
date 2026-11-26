/**
 * Debug control of the micro:bit V2's Cortex-M4 through the connection's own memory access: halt,
 * run, step, hardware breakpoints, registers and memory. Every board call is bounded, since one
 * that never answers would otherwise hang a debug session for good.
 */

/** What this needs of a board: `microbit-connection`'s `adi` and `cortexM` provide exactly this. */
export interface DebugTarget {
	readMem32(address: number): Promise<number>;
	writeMem32(address: number, value: number): Promise<void>;
	readBlock(address: number, count: number): Promise<Uint32Array>;
	readCoreRegister(register: number): Promise<number>;
	writeCoreRegister(register: number, value: number): Promise<void>;
}

/** Why a `run()` ended. `halted` is a stop nobody here asked for, such as a step or a reset. */
export type Stop = 'breakpoint' | 'paused' | 'halted' | 'released';

const DHCSR = 0xe000edf0;
const DFSR = 0xe000ed30;
const DEMCR = 0xe000edfc;
const AIRCR = 0xe000ed0c;
const FP_CTRL = 0xe0002000;
const FP_COMP0 = 0xe0002008;

const DBGKEY = 0xa05f0000;
const C_DEBUGEN = 1;
const C_HALT = 2;
const C_STEP = 4;
const C_MASKINTS = 8;
const S_HALT = 1 << 17;
const DFSR_BKPT = 2;
const DFSR_ALL = 0x1f;
const VC_CORERESET = 1;
const SYSRESETREQ = 0x05fa0004;
const FPB_KEY = 2;
const FPB_ENABLE = 1;

/** The FPB matches instruction fetches in the code region only. */
const CODE_END = 0x20000000;

/** The SRAM region, the only one where part of a word may be read and written back. */
const RAM_START = 0x20000000;
const RAM_END = 0x40000000;

/** Unsigned: `&` makes a negative number of an address from 0x80000000 up. */
const wordOf = (address: number) => (address & ~3) >>> 0;

const POLL_MS = 20;
const CALL_TIMEOUT_MS = 3000;
const HALT_TIMEOUT_MS = 1000;
/** Failed polls in a row while running before the board counts as gone. */
const POLL_FAILURES = 5;

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function bounded<T>(call: Promise<T>, ms = CALL_TIMEOUT_MS): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`the micro:bit did not answer within ${ms} ms`)), ms);
	});
	return Promise.race([call, timeout]).finally(() => clearTimeout(timer));
}

interface Comparator {
	address: number;
	/** GDB inserts one address twice, its own and the user's breakpoint. */
	uses: number;
}

export class Core {
	readonly #target: DebugTarget;
	readonly #comparators: (Comparator | undefined)[];
	#running = false;
	#pausing = false;
	#released = false;

	private constructor(target: DebugTarget, comparators: number) {
		this.#target = target;
		this.#comparators = Array.from({ length: comparators }, () => undefined);
	}

	/** Takes debug control, leaving the program running, and counts the comparators. */
	static async attach(target: DebugTarget): Promise<Core> {
		await bounded(target.writeMem32(DHCSR, DBGKEY | C_DEBUGEN));
		const ctrl = await bounded(target.readMem32(FP_CTRL));
		return new Core(target, ((ctrl >> 4) & 0xf) | ((ctrl >> 8) & 0x70));
	}

	get breakpointLimit(): number {
		return this.#comparators.length;
	}

	async isHalted(): Promise<boolean> {
		return ((await this.#read(DHCSR)) & S_HALT) !== 0;
	}

	async halt(): Promise<void> {
		await this.#write(DHCSR, DBGKEY | C_DEBUGEN | C_HALT);
		await this.#waitForHalt();
	}

	/**
	 * Lets the program run, resolving when the core next stops. Interrupts are unmasked in a
	 * write that keeps the core halted, before the one that resumes it: changing `C_MASKINTS`
	 * as it resumes is UNPREDICTABLE, and on the nRF52833 the mask stays, so no interrupt runs.
	 */
	async run(): Promise<Stop> {
		// Running from the first call, so a pause that arrives while this starts is never lost.
		this.#pausing = false;
		this.#running = true;
		try {
			await this.#write(DFSR, DFSR_ALL);
			await this.#write(DHCSR, DBGKEY | C_DEBUGEN | C_HALT);
			if (this.#pausing) return 'paused';
			await this.#write(DHCSR, DBGKEY | C_DEBUGEN);
			return await this.#untilStopped();
		} finally {
			this.#running = false;
		}
	}

	/** Stops a `run()`, which then resolves `paused`. False when nothing was running. */
	async pause(): Promise<boolean> {
		if (!this.#running) return false;
		this.#pausing = true;
		await this.#write(DHCSR, DBGKEY | C_DEBUGEN | C_HALT);
		return true;
	}

	/** One instruction with interrupts masked, or the step lands in whatever interrupt is pending. */
	async step(): Promise<void> {
		await this.#write(DHCSR, DBGKEY | C_DEBUGEN | C_MASKINTS | C_HALT);
		await this.#write(DHCSR, DBGKEY | C_DEBUGEN | C_MASKINTS | C_STEP);
		await this.#waitForHalt();
	}

	/** A system reset, halting at the reset vector if asked to. */
	async reset(halt: boolean): Promise<void> {
		if (!halt) {
			await this.#write(AIRCR, SYSRESETREQ);
			return;
		}
		await this.halt();
		const demcr = await this.#read(DEMCR);
		await this.#write(DEMCR, demcr | VC_CORERESET);
		try {
			await this.#write(AIRCR, SYSRESETREQ);
			// The debug port reads nothing useful while the chip is in reset.
			await sleep(100);
			await this.#waitForHalt();
		} finally {
			// Left set, every later reset, the board's button included, stops the program.
			await this.#write(DEMCR, demcr & ~VC_CORERESET);
		}
	}

	/** `register` is the DCRSR selector: 0 to 15 the core registers, 16 xPSR, and so on. */
	readRegister(register: number): Promise<number> {
		return bounded(this.#target.readCoreRegister(register));
	}

	writeRegister(register: number, value: number): Promise<void> {
		return bounded(this.#target.writeCoreRegister(register, value >>> 0));
	}

	async readMemory(address: number, length: number): Promise<Uint8Array> {
		const start = wordOf(address);
		const offset = address - start;
		const words = Math.ceil((offset + length) / 4);
		// One word is one transfer; a block is two, as it sets the address first.
		const block =
			words === 1 ? Uint32Array.of(await this.#read(start)) : await bounded(this.#target.readBlock(start, words));
		return new Uint8Array(block.buffer, block.byteOffset, words * 4).slice(offset, offset + length);
	}

	/**
	 * Whole words are written as they are: a peripheral register acts on every write it sees.
	 * Part of a word is read, changed and written back, which only RAM can take, as the debug
	 * port here writes words alone.
	 */
	async writeMemory(address: number, bytes: Uint8Array): Promise<void> {
		for (let at = 0; at < bytes.length; ) {
			const word = wordOf(address + at);
			const shift = address + at - word;
			const count = Math.min(4 - shift, bytes.length - at);
			let value = 0;
			if (count < 4) {
				if (word < RAM_START || word >= RAM_END) {
					throw new Error(`only whole words can be written at 0x${word.toString(16)}`);
				}
				value = await this.#read(word);
			}
			for (let i = 0; i < count; i++) {
				const bit = (shift + i) * 8;
				value = (value & ~(0xff << bit)) | (bytes[at + i] << bit);
			}
			await this.#write(word, value);
			at += count;
		}
	}

	/** False when every comparator is taken, or the address is outside the code region. */
	async addBreakpoint(address: number): Promise<boolean> {
		const existing = this.#comparators.find((comparator) => comparator?.address === address);
		if (existing) {
			existing.uses++;
			return true;
		}
		const free = this.#comparators.indexOf(undefined);
		if (free < 0 || address >= CODE_END) return false;
		// FPB version 1: bit 31 or 30 picks the upper or lower halfword of the word matched.
		const half = address & 2 ? 0x80000000 : 0x40000000;
		await this.#write(FP_CTRL, FPB_KEY | FPB_ENABLE);
		await this.#write(FP_COMP0 + 4 * free, (half | (address & 0x1ffffffc) | 1) >>> 0);
		this.#comparators[free] = { address, uses: 1 };
		return true;
	}

	async removeBreakpoint(address: number): Promise<void> {
		const index = this.#comparators.findIndex((comparator) => comparator?.address === address);
		const comparator = this.#comparators[index];
		if (!comparator || --comparator.uses > 0) return;
		await this.#write(FP_COMP0 + 4 * index, 0);
		this.#comparators[index] = undefined;
	}

	/** Leaves the board as found: no comparators, interrupts unmasked, running, debug off. */
	async release(): Promise<void> {
		this.#released = true;
		for (let i = 0; i < this.#comparators.length; i++) {
			await this.#write(FP_COMP0 + 4 * i, 0);
			this.#comparators[i] = undefined;
		}
		await this.#write(FP_CTRL, FPB_KEY);
		await this.#write(DHCSR, DBGKEY | C_DEBUGEN | C_HALT);
		await this.#write(DHCSR, DBGKEY | C_DEBUGEN);
		await this.#write(DHCSR, DBGKEY);
	}

	async #untilStopped(): Promise<Stop> {
		let failures = 0;
		for (;;) {
			await sleep(POLL_MS);
			if (this.#released) return 'released';
			let halted: boolean;
			try {
				halted = await this.isHalted();
				failures = 0;
			} catch (error) {
				if (++failures >= POLL_FAILURES) throw error;
				continue;
			}
			if (!halted) continue;
			if (this.#pausing) return 'paused';
			return (await this.#read(DFSR)) & DFSR_BKPT ? 'breakpoint' : 'halted';
		}
	}

	async #waitForHalt(): Promise<void> {
		const deadline = Date.now() + HALT_TIMEOUT_MS;
		while (!(await this.isHalted())) {
			if (Date.now() > deadline) throw new Error(`the micro:bit did not halt within ${HALT_TIMEOUT_MS} ms`);
			await sleep(POLL_MS);
		}
	}

	#read(address: number): Promise<number> {
		return bounded(this.#target.readMem32(address));
	}

	#write(address: number, value: number): Promise<void> {
		return bounded(this.#target.writeMem32(address, value >>> 0));
	}
}
