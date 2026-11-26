/**
 * The debugger reaches `adi` and `cortexM` on a wrapper `microbit-connection` does not export.
 * These build the library's own wrapper and connection, so an upgrade that moves either fails
 * here rather than on a board.
 */
import { createUSBConnection, type MicrobitUSBConnection } from '@microbit/microbit-connection/usb';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { debugTargetOf } from '../src/debug/target';
import { MICROBIT_FILTER } from '../src/usb/connect';

const require = createRequire(import.meta.url);
const library = path.dirname(require.resolve('@microbit/microbit-connection/usb'));
const { USBDeviceWrapper } = require(path.join(library, 'device-wrapper.js'));

const quiet = { log() {}, error() {}, event() {} };

function connected(): { connection: MicrobitUSBConnection; wrapper: Record<string, unknown> } {
	const connection = createUSBConnection({ logging: quiet });
	expect(connection).toHaveProperty('device');
	const wrapper = new USBDeviceWrapper(MICROBIT_FILTER, quiet);
	// What the library does once a board answers.
	(connection as unknown as { device: unknown }).device = wrapper;
	return { connection, wrapper };
}

describe("the connection's debug access", () => {
	it("is the library's own adi and cortexM", async () => {
		const { connection, wrapper } = connected();
		const adi = wrapper.adi as { readMem32: (address: number) => Promise<number> };
		adi.readMem32 = async (address) => address + 1;
		const cortexM = wrapper.cortexM as { readCoreRegister: (register: number) => Promise<number> };
		cortexM.readCoreRegister = async (register) => register * 2;

		const target = debugTargetOf(connection);
		expect(await target.readMem32(0x1000)).toBe(0x1001);
		expect(await target.readCoreRegister(15)).toBe(30);
		expect(wrapper.adi).toHaveProperty('writeMem32', expect.any(Function));
		expect(wrapper.adi).toHaveProperty('readBlock', expect.any(Function));
		expect(wrapper.cortexM).toHaveProperty('writeCoreRegister', expect.any(Function));
	});

	it('fails a call at once when the board has gone', async () => {
		const { connection, wrapper } = connected();
		let asked = 0;
		(wrapper.adi as { readMem32: () => Promise<number> }).readMem32 = async () => ++asked;
		let gone = false;
		const target = debugTargetOf(connection, () => gone);
		expect(await target.readMem32(0)).toBe(1);
		gone = true;
		await expect(target.readMem32(0)).rejects.toThrow('the micro:bit was disconnected');
		expect(asked).toBe(1);
	});

	it('says so when no board is connected', () => {
		expect(() => debugTargetOf(createUSBConnection({ logging: quiet }))).toThrow('No micro:bit is connected');
	});

	it('says so when the library has moved them', () => {
		const { connection, wrapper } = connected();
		delete wrapper.cortexM;
		expect(() => debugTargetOf(connection)).toThrow('keeps its debug access elsewhere');
	});
});
