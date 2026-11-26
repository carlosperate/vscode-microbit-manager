import { describe, expect, it } from 'vitest';

import { openWithProgram, type BoardSteps } from '../src/node/debugBoard';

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
		expect(calls).toEqual(['open 1', 'usb 1 hex']);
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
