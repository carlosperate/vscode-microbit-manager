// node-usb's native library is one npm package per platform, and npm installs only this machine's.
// The one VSIX serves every desktop, so before packaging this unpacks the others where npm would,
// at the version `usb` pins them to, which is what `npm ls` (and so vsce) then lists.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Every desktop the VSIX debugs on; `config/check-vsix.mjs` fails a VSIX missing one. */
export const PLATFORMS = ['darwin-x64', 'darwin-arm64', 'win32-x64-msvc', 'win32-arm64-msvc', 'linux-x64-gnu', 'linux-arm64-gnu'];

/** A platform's package, and the library in it, as node-usb names them. */
export const nativePackage = (platform) => `@node-usb/usb-${platform}`;
export const nativeLibrary = (platform) => `node_modules/${nativePackage(platform)}/usb.${platform}.node`;

function addPlatforms() {
	const modules = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules');
	const { optionalDependencies } = JSON.parse(readFileSync(path.join(modules, 'usb', 'package.json'), 'utf8'));
	const tarballs = mkdtempSync(path.join(tmpdir(), 'node-usb-'));
	try {
		for (const platform of PLATFORMS) {
			const name = nativePackage(platform);
			const target = path.join(modules, name);
			if (existsSync(target)) continue;
			const spec = `${name}@${optionalDependencies[name]}`;
			const file = execFileSync('npm', ['pack', '--silent', '--pack-destination', tarballs, spec], { encoding: 'utf8' }).trim();
			mkdirSync(target, { recursive: true });
			execFileSync('tar', ['-xzf', path.join(tarballs, file), '-C', target, '--strip-components=1']);
			console.log(`Added ${spec}`);
		}
	} finally {
		rmSync(tarballs, { recursive: true, force: true });
	}
}

// pathToFileURL rather than a `file://` template, which does not match on Windows.
if (import.meta.url === pathToFileURL(process.argv[1]).href) addPlatforms();
