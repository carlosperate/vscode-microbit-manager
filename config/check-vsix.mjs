// A VSIX missing a file installs fine and then fails on one host only: no bundle for the web, or
// no USB library for one desktop platform. This reads the packaged VSIX and fails naming what is
// missing, so a release cannot go out without it. Usage: node config/check-vsix.mjs <file.vsix>
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { BUNDLED, GDB_FILES, getBuildOptions } from './esbuild.config.mjs';
import { nativeLibrary, PLATFORMS, RUNTIME } from './usb-platforms.mjs';

/** The file names in a zip, from its central directory. A VSIX is far too small for zip64. */
function entries(zip) {
	const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
	if (end < 0) throw new Error('not a zip file');
	const names = [];
	let at = zip.readUInt32LE(end + 16);
	for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
		const nameLength = zip.readUInt16LE(at + 28);
		names.push(zip.toString('utf8', at + 46, at + 46 + nameLength));
		at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
	}
	return names;
}

const file = process.argv[2];
if (!file) throw new Error('Usage: node config/check-vsix.mjs <file.vsix>');
// vsce puts the extension's files under `extension/`.
const shipped = new Set(entries(readFileSync(file)).map((name) => name.replace(/^extension\//, '')));

const files = [
	'package.json',
	...getBuildOptions().map((options) => `dist/${path.basename(options.outfile)}`),
	...GDB_FILES.map((name) => `dist/${name}`),
	'dist/licenses/arm-none-eabi-gdb-wasm/LICENSES',
	// The Peripheral Inspector's register descriptions, which a debug configuration names.
	'assets/nrfx/nrf52833.svd.xml',
	'dist/licenses/nrfx/LICENSE',
	// node-usb's own loader, which picks the library below for the platform it runs on.
	'node_modules/usb/package.json',
	'node_modules/usb/dist/index.js',
	...PLATFORMS.map(nativeLibrary),
	RUNTIME,
];
// A notice keeps whatever name its library gave it, so any file in its folder counts.
const notices = BUNDLED.map((name) => `dist/licenses/${name}/`);

const missing = [
	...files.filter((name) => !shipped.has(name)),
	...notices.filter((folder) => ![...shipped].some((name) => name.startsWith(folder))),
];
if (missing.length) {
	console.error(`${file} is missing:\n${missing.map((name) => `  ${name}`).join('\n')}`);
	process.exit(1);
}
console.log(
	`${file}: all ${files.length} required files, ${notices.length} libraries' notices, ` +
		`and the USB library for ${PLATFORMS.join(', ')}, with ARM64 Windows' C++ runtime`
);
