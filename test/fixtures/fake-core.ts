/**
 * A pretend Cortex-M4 behind the same calls as `microbit-connection`'s `adi` and `cortexM`: the
 * debug registers, six FPB comparators, reset and step. Running ends at the first enabled
 * comparator after `runMs`, as a program reaching a breakpoint would.
 */
import type { DebugTarget } from '../../src/debug/core';

const DHCSR = 0xe000edf0;
const DFSR = 0xe000ed30;
const DEMCR = 0xe000edfc;
export const AIRCR = 0xe000ed0c;
const FP_CTRL = 0xe0002000;
const FP_COMP0 = 0xe0002008;
export const C_DEBUGEN = 1;
export const C_HALT = 2;
const C_STEP = 4;
export const C_MASKINTS = 8;
const S_REGRDY = 1 << 16;
const S_HALT = 1 << 17;
export const RESET_HANDLER = 0x356e4;

export interface FakeCore extends DebugTarget {
	readonly state: {
		halted: boolean;
		debugEnabled: boolean;
		dfsr: number;
		demcr: number;
		fpbEnabled: boolean;
		comparators: number[];
		maskInterrupts: boolean;
		/** Whether the program ever ran with interrupts masked. */
		ranMasked: boolean;
		/** Every DHCSR write, without the key. */
		dhcsrWrites: number[];
		/** False for a line that loops on itself: a step leaves the PC where it was. */
		stepAdvances: boolean;
	};
	readonly registers: Map<number, number>;
	readonly memory: Map<number, number>;
}

export function createFakeCore({ pc = 0x1c6ae, runMs = 30 } = {}): FakeCore {
	const memory = new Map<number, number>();
	const registers = new Map<number, number>([
		[13, 0x2001ffc0],
		[14, 0x1c255],
		[15, pc],
		[0x10, 0x01000000],
		[0x11, 0x2001ffc0],
		[0x12, 0x20003000],
		// s0 is 1.5, and FPSCR its reset value with default NaN.
		[0x40, 0x3fc00000],
		[0x21, 0x03000000],
	]);
	const state: FakeCore['state'] = {
		halted: true,
		debugEnabled: false,
		dfsr: 0,
		demcr: 0,
		fpbEnabled: false,
		comparators: Array(6).fill(0),
		maskInterrupts: false,
		ranMasked: false,
		dhcsrWrites: [],
		stepAdvances: true,
	};
	let timer: ReturnType<typeof setTimeout> | undefined;

	const halt = (reason: number) => {
		clearTimeout(timer);
		state.halted = true;
		state.dfsr |= reason;
	};
	function run() {
		state.halted = false;
		if (state.maskInterrupts) state.ranMasked = true;
		const hit = state.fpbEnabled ? state.comparators.find((c) => c & 1) : undefined;
		if (hit === undefined) return;
		const address = (hit & 0x1ffffffc) | (hit & 0x80000000 ? 2 : 0);
		timer = setTimeout(() => {
			registers.set(15, address);
			halt(2);
		}, runMs);
	}

	const read32 = (address: number): number => {
		if (address === DHCSR) return S_REGRDY | (state.halted ? S_HALT : 0) | (state.debugEnabled ? C_DEBUGEN : 0);
		if (address === DFSR) return state.dfsr;
		if (address === DEMCR) return state.demcr;
		// Six code comparators, two literal ones, FPB version 1.
		if (address === FP_CTRL) return 0x260 | (state.fpbEnabled ? 1 : 0);
		if (address >= FP_COMP0 && address < FP_COMP0 + 24) return state.comparators[(address - FP_COMP0) / 4];
		return memory.get(address) ?? 0;
	};
	const write32 = (address: number, value: number) => {
		value >>>= 0;
		if (address === DHCSR) {
			state.dhcsrWrites.push(value & 0xffff);
			state.debugEnabled = (value & C_DEBUGEN) !== 0;
			if (!state.debugEnabled) {
				if (state.halted) run();
				return;
			}
			// As the nRF52833 does: the mask changes only in a write that keeps the core halted.
			if (value & C_HALT) state.maskInterrupts = (value & C_MASKINTS) !== 0;
			if (value & C_HALT) halt(1);
			else if (value & C_STEP) {
				if (state.stepAdvances) registers.set(15, (registers.get(15) ?? 0) + 2);
				halt(1);
			} else if (state.halted) run();
			return;
		}
		if (address === DFSR) state.dfsr &= ~value;
		else if (address === DEMCR) state.demcr = value;
		else if (address === FP_CTRL) {
			if (value & 2) state.fpbEnabled = (value & 1) !== 0;
		} else if (address >= FP_COMP0 && address < FP_COMP0 + 24) state.comparators[(address - FP_COMP0) / 4] = value;
		else if (address === AIRCR) {
			registers.set(15, RESET_HANDLER);
			if (state.demcr & 1) halt(8);
			else run();
		} else memory.set(address, value);
	};

	return {
		state,
		registers,
		memory,
		readMem32: async (address) => read32(address),
		writeMem32: async (address, value) => write32(address, value),
		readBlock: async (address, count) => Uint32Array.from({ length: count }, (_, i) => read32(address + 4 * i)),
		readCoreRegister: async (register) => registers.get(register) ?? 0,
		writeCoreRegister: async (register, value) => {
			registers.set(register, value >>> 0);
		},
	};
}
