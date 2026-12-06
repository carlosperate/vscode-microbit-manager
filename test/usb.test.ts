/**
 * node-usb is native, one npm package per platform, and nothing else here reaches it without a
 * board. Run on each OS in CI's matrix, this is what loads that platform's own library at all.
 */
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

import { skipActiveConfiguration } from '../src/node/usbDevice';
import { explainLoadFailure } from '../src/node/usbLibrary';
import { MICROBIT_FILTER } from '../src/usb/connect';

const require = createRequire(import.meta.url);

describe('node-usb', () => {
	it("loads this platform's native library and lists micro:bits", async () => {
		const { WebUSB } = require('usb') as typeof import('usb');
		const usb = new WebUSB({ allowedDevices: [MICROBIT_FILTER] });
		// Empty in CI, which has no board; a board plugged in here is listed, never opened.
		expect(Array.isArray(await usb.getDevices())).toBe(true);
	});

	it('lets its device class be patched to skip the active configuration', () => {
		const { UsbDevice } = require('usb/index.js') as { UsbDevice: { prototype: object } };
		expect(Object.getOwnPropertyDescriptor(UsbDevice.prototype, 'selectConfiguration')).toMatchObject({ writable: true });
	});
});

describe('skipActiveConfiguration', () => {
	class FakeDevice {
		configuration: { configurationValue: number } | null = null;
		selected: number[] = [];
		async selectConfiguration(configurationValue: number): Promise<void> {
			this.selected.push(configurationValue);
			this.configuration = { configurationValue };
		}
	}
	skipActiveConfiguration(FakeDevice.prototype);
	const patched = FakeDevice.prototype.selectConfiguration;
	skipActiveConfiguration(FakeDevice.prototype);

	it('patches a class once however often asked', () => {
		expect(FakeDevice.prototype.selectConfiguration).toBe(patched);
	});

	it('sets a configuration that is not active', async () => {
		const device = new FakeDevice();
		await device.selectConfiguration(1);
		await device.selectConfiguration(2);
		expect(device.selected).toEqual([1, 2]);
	});

	it('skips the active one', async () => {
		const device = new FakeDevice();
		device.configuration = { configurationValue: 1 };
		await device.selectConfiguration(1);
		expect(device.selected).toEqual([]);
	});
});

/** node-usb's error as it reaches us: each attempt rewrapped, message only, the last attempt outermost. */
function loadError(...attempts: string[]): Error {
	const chain = attempts.reduce<Error | null>((cause, message) => Object.assign(new Error(message), { cause }), null);
	return Object.assign(new Error('Cannot find native binding. npm has a bug related to optional dependencies.'), { cause: chain });
}

describe('explainLoadFailure', () => {
	/** As a clean Windows 11 ARM64 failed, the C++ runtime missing. */
	const missingRuntime = loadError(
		"Cannot find module './usb.win32-arm64-msvc.node'",
		'The specified module could not be found.\r\n\\\\?\\G:\\ext\\node_modules\\@node-usb\\usb-win32-arm64-msvc\\usb.win32-arm64-msvc.node',
		"Cannot find module './usb.wasi.cjs'",
		"Cannot find module '@node-usb/usb-wasm32-wasi'"
	);

	it("gives Windows' reason when the library is there but will not start", () => {
		expect(explainLoadFailure(missingRuntime, 'win32')).toBe(
			'The USB library could not start: The specified module could not be found.'
		);
	});

	it('gives only the reason elsewhere', () => {
		const error = loadError("Cannot find module './usb.linux-arm64-gnu.node'", 'libudev.so.1: cannot open shared object file: /x/usb.linux-arm64-gnu.node');
		expect(explainLoadFailure(error, 'linux')).toBe('The USB library could not start: libudev.so.1: cannot open shared object file: /x/usb.linux-arm64-gnu.node');
	});

	it('says there is no build when every attempt found nothing', () => {
		const error = loadError("Cannot find module './usb.freebsd-x64.node'", "Cannot find module '@node-usb/usb-freebsd-x64'");
		expect(explainLoadFailure(error, 'freebsd')).toBe('The USB library has no build for this computer (freebsd).');
	});
});
