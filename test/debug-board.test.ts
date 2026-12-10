import { describe, expect, it } from 'vitest';

import { FLASH_METHOD_SETTING } from '../src/config';
import { flashDirectlyOrByDrive, openWithProgram, type BoardSteps, type FlashSteps } from '../src/node/debugBoard';

/** Steps that record what was asked of them, each connection a number in the order it was opened. */
function fakeSteps(fail: { open?: number; usb?: boolean; drive?: boolean } = {}) {
	const calls: string[] = [];
	let opened = 0;
	const steps: BoardSteps<number, string> = {
		async open(afterDrive) {
			opened += 1;
			calls.push(`open ${opened}${afterDrive ? ' after the drive' : ''}`);
			if (fail.open === opened) throw new Error('no USB access');
			return opened;
		},
		async close(connection) {
			calls.push(`close ${connection}`);
		},
		async flashUsb(connection, program) {
			calls.push(`usb ${connection} ${program}`);
			if (fail.usb) throw new Error('the probe stopped answering');
		},
		async flashDrive(program) {
			calls.push(`drive ${program}`);
			return !fail.drive;
		},
		log: (message) => calls.push(`log: ${message}`),
	};
	return { steps, calls };
}

describe("a desktop session's board", () => {
	it('is only opened when there is no program to flash', async () => {
		const { steps, calls } = fakeSteps();
		expect(await openWithProgram(steps, undefined)).toBe(1);
		expect(calls).toEqual(['open 1']);
	});

	it('takes its program over the connection it keeps', async () => {
		const { steps, calls } = fakeSteps();
		expect(await openWithProgram(steps, 'hex')).toBe(1);
		expect(calls).toEqual(['open 1', 'usb 1 hex', 'log: Flashed directly over USB.']);
	});

	it('falls back on the drive when the USB flash fails, then opens the board again', async () => {
		const { steps, calls } = fakeSteps({ usb: true });
		expect(await openWithProgram(steps, 'hex')).toBe(2);
		expect(calls).toEqual([
			'open 1',
			'usb 1 hex',
			'log: Flashing over USB failed, so the drive is tried: the probe stopped answering',
			'close 1',
			'drive hex',
			'open 2 after the drive',
		]);
	});

	it('is left closed when the drive fails too', async () => {
		const { steps, calls } = fakeSteps({ usb: true, drive: true });
		expect(await openWithProgram(steps, 'hex')).toBeUndefined();
		expect(calls.slice(3)).toEqual(['close 1', 'drive hex']);
	});

	/** Without USB a session cannot run, so the drive is not written for nothing. */
	it('flashes nothing when USB cannot be opened', async () => {
		const { steps, calls } = fakeSteps({ open: 1 });
		await expect(openWithProgram(steps, 'hex')).rejects.toThrow('no USB access');
		expect(calls).toEqual(['open 1']);
	});

	it('says so when the board does not come back after the drive', async () => {
		const { steps, calls } = fakeSteps({ usb: true, open: 2 });
		await expect(openWithProgram(steps, 'hex')).rejects.toThrow('no USB access');
		expect(calls.slice(3)).toEqual(['close 1', 'drive hex', 'open 2 after the drive']);
	});
});

/** Flash's steps, recording what was asked of them; the one connection is 1. */
function flashSteps(fail: { open?: string; usb?: boolean; drive?: boolean } = {}) {
	const calls: string[] = [];
	const steps: FlashSteps<number> = {
		async open(uniqueId) {
			calls.push(`open ${uniqueId}`);
			if (fail.open) throw new Error(fail.open);
			return 1;
		},
		async close(connection) {
			calls.push(`close ${connection}`);
		},
		async flashUsb(connection, image, version) {
			calls.push(`usb ${connection} ${image} ${version}`);
			if (fail.usb) throw new Error('the probe stopped answering');
		},
		async flashDrive() {
			calls.push('drive');
			return !fail.drive;
		},
		refuse: (version) => calls.push(`refused for ${version}`),
		log: (message) => calls.push(`log: ${message}`),
	};
	return { steps, calls };
}

const V2 = { version: 'V2', uniqueId: '9906' } as const;
const imageOf = (version: string) => `${version} image`;

describe('Flash on the desktop', () => {
	it('flashes directly over USB, then lets the board go', async () => {
		const { steps, calls } = flashSteps();
		expect(await flashDirectlyOrByDrive(steps, V2, imageOf, 'directUsb')).toBe(true);
		expect(calls).toEqual(['open 9906', 'usb 1 V2 image V2', 'close 1', 'log: Flashed directly over USB.']);
	});

	it('refuses a hex with no program for the board, opening nothing', async () => {
		const { steps, calls } = flashSteps();
		expect(await flashDirectlyOrByDrive(steps, V2, () => undefined, 'directUsb')).toBe(false);
		expect(calls).toEqual(['refused for V2']);
	});

	it('copies to the drive when the setting chooses it, opening nothing', async () => {
		const { steps, calls } = flashSteps();
		expect(await flashDirectlyOrByDrive(steps, V2, imageOf, 'microbitDrive')).toBe(true);
		expect(calls).toEqual([`log: Flashing through the MICROBIT USB drive, as ${FLASH_METHOD_SETTING} chooses it`, 'drive']);
	});

	it('refuses a hex with no program for the board when the setting chooses the drive too', async () => {
		const { steps, calls } = flashSteps();
		expect(await flashDirectlyOrByDrive(steps, V2, () => undefined, 'microbitDrive')).toBe(false);
		expect(calls).toEqual(['refused for V2']);
	});

	it('copies to the drive when the version is unknown, as the hex cannot be split', async () => {
		const { steps, calls } = flashSteps();
		expect(await flashDirectlyOrByDrive(steps, { uniqueId: '9906' }, imageOf, 'directUsb')).toBe(true);
		expect(calls).toEqual(["log: Flashing through the MICROBIT USB drive, as the micro:bit's version is unknown", 'drive']);
	});

	it('copies to the drive when the id is unknown, as no USB device can be told apart', async () => {
		const { steps, calls } = flashSteps();
		expect(await flashDirectlyOrByDrive(steps, { version: 'V1' }, imageOf, 'directUsb')).toBe(true);
		expect(calls).toEqual(["log: Flashing through the MICROBIT USB drive, as the micro:bit's id is unknown", 'drive']);
	});

	it.each([
		['no USB library', 'The USB library could not load (no binding).'],
		['no device with that id', 'The micro:bit did not show up on USB.'],
		['no access to it', 'The micro:bit could not be opened over USB (LIBUSB_ERROR_ACCESS).'],
	])('copies to the drive, the board untouched, with %s', async (_, why) => {
		const { steps, calls } = flashSteps({ open: why });
		expect(await flashDirectlyOrByDrive(steps, V2, imageOf, 'directUsb')).toBe(true);
		expect(calls).toEqual([
			'open 9906',
			`log: Flashing through the MICROBIT USB drive, as direct USB flashing could not start: ${why}`,
			'drive',
		]);
	});

	it('closes the connection and recovers through the drive when flashing fails', async () => {
		const { steps, calls } = flashSteps({ usb: true });
		expect(await flashDirectlyOrByDrive(steps, V2, imageOf, 'directUsb')).toBe(true);
		expect(calls).toEqual([
			'open 9906',
			'usb 1 V2 image V2',
			'close 1',
			'log: Flashing through the MICROBIT USB drive, as direct USB flashing failed: the probe stopped answering',
			'drive',
		]);
	});

	it('fails when the drive fails too, the connection already closed', async () => {
		const { steps, calls } = flashSteps({ usb: true, drive: true });
		expect(await flashDirectlyOrByDrive(steps, V2, imageOf, 'directUsb')).toBe(false);
		expect(calls.filter((call) => !call.startsWith('log'))).toEqual(['open 9906', 'usb 1 V2 image V2', 'close 1', 'drive']);
	});
});
