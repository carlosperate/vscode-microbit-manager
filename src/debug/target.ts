/**
 * The connection's own `adi` and `cortexM`, which share its command queue with serial: a second
 * probe stack on the USB device would race it. `microbit-connection` keeps them on a device
 * wrapper it does not export, so they are reached by a cast, which is why the library is pinned.
 */
import type { MicrobitUSBConnection } from '@microbit/microbit-connection/usb';

import type { DebugTarget } from './core';

interface Wrapper {
	adi?: Pick<DebugTarget, 'readMem32' | 'writeMem32' | 'readBlock'>;
	cortexM?: Pick<DebugTarget, 'readCoreRegister' | 'writeCoreRegister'>;
}

/** Once `gone` says the board has left, a call fails at once rather than after its time-out. */
export function debugTargetOf(connection: MicrobitUSBConnection, gone: () => boolean = () => false): DebugTarget {
	const device = (connection as unknown as { device?: Wrapper }).device;
	if (!device) throw new Error('No micro:bit is connected.');
	const { adi, cortexM } = device;
	if (typeof adi?.readBlock !== 'function' || typeof cortexM?.readCoreRegister !== 'function') {
		throw new Error('This version of @microbit/microbit-connection keeps its debug access elsewhere.');
	}
	const live = <T>(call: () => Promise<T>): Promise<T> =>
		gone() ? Promise.reject(new Error('the micro:bit was disconnected')) : call();
	return {
		readMem32: (address) => live(() => adi.readMem32(address)),
		writeMem32: (address, value) => live(() => adi.writeMem32(address, value)),
		readBlock: (address, count) => live(() => adi.readBlock(address, count)),
		readCoreRegister: (register) => live(() => cortexM.readCoreRegister(register)),
		writeCoreRegister: (register, value) => live(() => cortexM.writeCoreRegister(register, value)),
	};
}
