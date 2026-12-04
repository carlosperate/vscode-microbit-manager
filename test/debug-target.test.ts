/**
 * The debugger reaches `adi` and `cortexM` on a wrapper `microbit-connection` does not export.
 * These build the library's own wrapper and connection, so an upgrade that moves either fails
 * here rather than on a board.
 */
import { createUSBConnection, type MicrobitUSBConnection } from '@microbit/microbit-connection/usb';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { BUSY_LIMIT_MS, debugTargetOf } from '../src/debug/target';
import { MICROBIT_FILTER } from '../src/usb/connect';

const require = createRequire(import.meta.url);
const library = path.dirname(require.resolve('@microbit/microbit-connection/usb'));
const { USBDeviceWrapper } = require(path.join(library, 'device-wrapper.js'));
const { DapTransferError } = require(path.join(library, 'cmsis-dap.js'));

/** CMSIS-DAP's acknowledgements: the board busy, refusing, and not answering at all. */
const WAIT = 2;
const FAULT = 4;
const NO_ACK = 7;
const answered = (response: number): Error => new DapTransferError(response, 0, 6);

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

	it('asks a busy board again until it answers, as while it erases flash', async () => {
		const { connection, wrapper } = connected();
		let asked = 0;
		(wrapper.adi as { readMem32: () => Promise<number> }).readMem32 = async () => {
			if (++asked < 3) throw answered(WAIT);
			return 7;
		};
		const said: string[] = [];
		expect(await debugTargetOf(connection, undefined, (line) => said.push(line)).readMem32(0)).toBe(7);
		expect(asked).toBe(3);
		expect(said).toEqual([expect.stringMatching(/busy for \d+ ms/)]);
	});

	it('asks again only where a second try is harmless: memory and the core, never a peripheral', async () => {
		const { connection, wrapper } = connected();
		const busy = answered(WAIT);
		const tries = new Map<number, number>();
		const busyOnce = async (address: number) => {
			tries.set(address, (tries.get(address) ?? 0) + 1);
			if (tries.get(address) === 1) throw busy;
			return 1;
		};
		Object.assign(wrapper.adi as object, { readMem32: busyOnce, writeMem32: busyOnce, readBlock: busyOnce });
		const target = debugTargetOf(connection);
		const DHCSR = 0xe000edf0;
		const UART_RXD = 0x40002518;
		const UART_TXD = 0x4000251c;
		await expect(target.readMem32(DHCSR)).resolves.toBe(1);
		await expect(target.readBlock(0x20000000, 4)).resolves.toBe(1);
		await expect(target.readMem32(UART_RXD)).rejects.toBe(busy);
		await expect(target.writeMem32(UART_TXD, 0x41)).rejects.toBe(busy);
		// RAM's last word and the first peripheral's.
		await expect(target.readBlock(0x3ffffffc, 2)).rejects.toBe(busy);
		expect([...tries.values()]).toEqual([2, 2, 1, 1, 1]);
	});

	it('fails at once on any other answer', async () => {
		for (const response of [FAULT, NO_ACK]) {
			const { connection, wrapper } = connected();
			const error = answered(response);
			let asked = 0;
			(wrapper.adi as { readMem32: () => Promise<number> }).readMem32 = async () => {
				asked++;
				throw error;
			};
			await expect(debugTargetOf(connection).readMem32(0)).rejects.toBe(error);
			expect(asked).toBe(1);
		}
	});

	it('gives up on a board busy for longer than a flash erase', async () => {
		vi.useFakeTimers();
		try {
			const { connection, wrapper } = connected();
			const busy = answered(WAIT);
			(wrapper.adi as { readMem32: () => Promise<number> }).readMem32 = async () => {
				throw busy;
			};
			const failed = expect(debugTargetOf(connection).readMem32(0)).rejects.toBe(busy);
			await vi.advanceTimersByTimeAsync(BUSY_LIMIT_MS + 100);
			await failed;
		} finally {
			vi.useRealTimers();
		}
	});

	it('stops asking a busy board once it has gone', async () => {
		const { connection, wrapper } = connected();
		let gone = false;
		let asked = 0;
		(wrapper.adi as { readMem32: () => Promise<number> }).readMem32 = async () => {
			asked++;
			gone = true;
			throw answered(WAIT);
		};
		await expect(debugTargetOf(connection, () => gone).readMem32(0)).rejects.toThrow('the micro:bit was disconnected');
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
