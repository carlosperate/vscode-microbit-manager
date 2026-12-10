import { describe, expect, it } from 'vitest';

import { hexContents, hexToFlash } from '../src/hex/open';

const file = (path: string) => ({ path });

describe('which hex Flash hex to micro:bit sends', () => {
	it('sends the file it was given, whatever tab is open', () => {
		const given = file('/board/given.hex');
		expect(hexToFlash(given, file('/board/open.hex'))).toBe(given);
		expect(hexToFlash(given, undefined)).toBe(given);
	});

	it('sends the hex open in the active tab when given none, whatever the case', () => {
		const open = file('/board/MAIN.HEX');
		expect(hexToFlash(undefined, open)).toBe(open);
	});

	/** None means the picker, so a source file in the tab never goes to the board. */
	it('sends nothing for a tab that is not a hex', () => {
		expect(hexToFlash(undefined, file('/src/main.ts'))).toBeUndefined();
		expect(hexToFlash(undefined, file('/board/main.hex.txt'))).toBeUndefined();
	});

	it('sends nothing with no tab holding a file', () => {
		expect(hexToFlash(undefined, undefined)).toBeUndefined();
	});
});

describe('what of the hex is sent', () => {
	const fromDisk = new Uint8Array([0x3a]);
	const read = () => Promise.resolve(fromDisk);

	it('sends what the editor shows when it has unsaved changes', async () => {
		expect(await hexContents({ isDirty: true, getText: () => ':edited' }, read)).toBe(':edited');
	});

	it('reads the file when its editor has no changes, or it is not open', async () => {
		expect(await hexContents({ isDirty: false, getText: () => ':stale' }, read)).toBe(fromDisk);
		expect(await hexContents(undefined, read)).toBe(fromDisk);
	});
});
