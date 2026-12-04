/**
 * The connection's own `adi` and `cortexM`, which share its command queue with serial: a second
 * probe stack on the USB device would race it. `microbit-connection` keeps them on a device
 * wrapper it does not export, so they are reached by a cast, which is why the library is pinned.
 * Its unexported transfer error's `response` is read the same way, to wait out a busy board.
 */
import type { MicrobitUSBConnection } from '@microbit/microbit-connection/usb';

import { type DebugTarget, sleep } from './core';

/** A CMSIS-DAP transfer's acknowledgement is its low three bits; WAIT is the target busy. */
const ACK_BITS = 7;
const ACK_WAIT = 2;
/** Past the 85 ms a flash page erase can take, and inside GDB's 2 s remote timeout. */
export const BUSY_LIMIT_MS = 1000;
const BUSY_RETRY_MS = 20;

const busyAnswer = (error: unknown) => (Number((error as { response?: unknown } | undefined)?.response) & ACK_BITS) === ACK_WAIT;

/**
 * A call answered busy may have reached the bus in part, a block's first words or a posted read,
 * so only where doing it twice is harmless is it asked again: memory, and the core's own system
 * registers. A peripheral register can act on each read, as UART's RXD takes a byte off its FIFO.
 */
const PERIPHERALS = 0x40000000;
const SYSTEM = 0xe0000000;
const repeatable = (address: number, words = 1) => address + 4 * words <= PERIPHERALS || address >= SYSTEM;

interface Wrapper {
	adi?: Pick<DebugTarget, 'readMem32' | 'writeMem32' | 'readBlock'>;
	cortexM?: Pick<DebugTarget, 'readCoreRegister' | 'writeCoreRegister'>;
}

/**
 * Once `gone` says the board has left, a call fails at once rather than after its time-out. A
 * call the board answers busy, as it does while the program erases flash, is asked again: the
 * library gives up within a millisecond, and CODAL erases a page as it first starts after a flash.
 */
export function debugTargetOf(
	connection: MicrobitUSBConnection,
	gone: () => boolean = () => false,
	log: (message: string) => void = () => {}
): DebugTarget {
	const device = (connection as unknown as { device?: Wrapper }).device;
	if (!device) throw new Error('No micro:bit is connected.');
	const { adi, cortexM } = device;
	if (typeof adi?.readBlock !== 'function' || typeof cortexM?.readCoreRegister !== 'function') {
		throw new Error('This version of @microbit/microbit-connection keeps its debug access elsewhere.');
	}
	const live = async <T>(call: () => Promise<T>, retry = true): Promise<T> => {
		const start = Date.now();
		for (let waited = false; ; waited = true) {
			if (gone()) throw new Error('the micro:bit was disconnected');
			try {
				const answer = await call();
				if (waited) log(`Debug: the micro:bit was busy for ${Date.now() - start} ms.`);
				return answer;
			} catch (error) {
				if (!retry || !busyAnswer(error) || Date.now() - start >= BUSY_LIMIT_MS) throw error;
			}
			await sleep(BUSY_RETRY_MS);
		}
	};
	return {
		readMem32: (address) => live(() => adi.readMem32(address), repeatable(address)),
		writeMem32: (address, value) => live(() => adi.writeMem32(address, value), repeatable(address)),
		readBlock: (address, count) => live(() => adi.readBlock(address, count), repeatable(address, count)),
		readCoreRegister: (register) => live(() => cortexM.readCoreRegister(register)),
		writeCoreRegister: (register, value) => live(() => cortexM.writeCoreRegister(register, value)),
	};
}
