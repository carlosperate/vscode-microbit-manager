import { describe, expect, it } from 'vitest';

// @ts-expect-error -- plain .mjs config, no types
import { isArm64Dll } from '../config/usb-platforms.mjs';

/** The smallest PE header the check reads: `e_lfanew` at 0x3c, then the signature and machine type. */
function dll(machine: number): Buffer {
	const bytes = Buffer.alloc(0x50);
	bytes.write('MZ', 0, 'latin1');
	bytes.writeUInt32LE(0x40, 0x3c);
	bytes.write('PE\0\0', 0x40, 'latin1');
	bytes.writeUInt16LE(machine, 0x44);
	return bytes;
}

describe('isArm64Dll', () => {
	it('takes an ARM64 DLL', () => expect(isArm64Dll(dll(0xaa64))).toBe(true));
	it('refuses an x64 or x86 one, which ARM64 Windows will not load beside an ARM64 library', () => {
		expect(isArm64Dll(dll(0x8664))).toBe(false);
		expect(isArm64Dll(dll(0x14c))).toBe(false);
	});
	it('refuses a file that is not a DLL', () => expect(isArm64Dll(Buffer.from('<html>Not Found</html>'))).toBe(false));
});
