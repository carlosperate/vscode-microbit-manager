/**
 * node-usb is native, one npm package per platform, and nothing else here reaches it without a
 * board. Run on each OS in CI's matrix, this is what loads that platform's own library at all.
 */
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

import { MICROBIT_FILTER } from '../src/usb/connect';

const require = createRequire(import.meta.url);

describe('node-usb', () => {
	it("loads this platform's native library and lists micro:bits", async () => {
		const { WebUSB } = require('usb') as typeof import('usb');
		const usb = new WebUSB({ allowedDevices: [MICROBIT_FILTER] });
		// Empty in CI, which has no board; a board plugged in here is listed, never opened.
		expect(Array.isArray(await usb.getDevices())).toBe(true);
	});
});
