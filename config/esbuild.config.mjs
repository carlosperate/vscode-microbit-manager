import esbuild from 'esbuild';
import { copyFile, cp, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// This script lives in config/, but src/ and dist/ are repo-root-relative, so
// `root` steps back up out of config/.
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

/**
 * What both bundles share. `format: cjs` is what an extension host loads either
 * way, and `vscode` stays external because the host injects it.
 */
const shared = {
	bundle: true,
	format: 'cjs',
	external: ['vscode'],
	// Kept for the development build; .vscodeignore drops the .map files from the VSIX.
	sourcemap: true,
	logLevel: 'warning',
	absWorkingDir: root,
};

const shim = (name) => path.join(root, 'config', 'shims', name);

const web = {
	...shared,
	platform: 'browser',
	target: 'es2020',
	// Prefer `module` over `browser`: a UMD `browser` build assigns to
	// `global`, which the Web Worker doesn't have.
	mainFields: ['module', 'browser', 'main'],
};

/** What a web bundle carrying the debug adapter needs. */
const withDebugAdapter = {
	...web,
	alias: {
		// The debug adapter's own browser build, which its `dist/web.d.ts` types.
		'cdt-gdb-adapter/dist/web': 'cdt-gdb-adapter/dist/browser/web.js',
		// `@vscode/debugadapter`, which that build is made on, asks Node for `URL`.
		url: shim('url.js'),
	},
	inject: [shim('buffer.js')],
};

/**
 * The bundles this extension ships, rooted at `outDir`. One VSIX carries both
 * and the host picks: `browser` in a Web Worker, `main` in Node. Those paths are
 * a contract with those two fields in package.json. Each host's GDB worker too.
 *
 * @param {string} outDir directory to build into
 * @returns {import('esbuild').BuildOptions[]}
 */
export function getBuildOptions(outDir = root) {
	return [
		{
			...withDebugAdapter,
			entryPoints: [path.join(root, 'src', 'browser', 'extension.ts')],
			outfile: path.join(outDir, 'dist', 'browser.js'),
		},
		// GDB's worker on the web, a classic script.
		{
			...web,
			entryPoints: [path.join(root, 'src', 'browser', 'gdbWorker.ts')],
			outfile: path.join(outDir, 'dist', 'gdb-worker-web.js'),
			format: 'iife',
		},
		// GDB's worker thread on the desktop; `gdb.js` is copied beside it.
		{
			...shared,
			entryPoints: [path.join(root, 'src', 'node', 'gdbWorker.ts')],
			outfile: path.join(outDir, 'dist', 'gdb-worker-node.js'),
			platform: 'node',
			target: 'node18',
			external: ['./gdb.js'],
		},
		{
			...shared,
			entryPoints: [path.join(root, 'src', 'node', 'extension.ts')],
			outfile: path.join(outDir, 'dist', 'node.js'),
			platform: 'node',
			// node-usb is native, so it ships beside the bundle in the VSIX.
			external: [...shared.external, 'usb'],
			// Every `navigator` read in this bundle, the libraries' included, gets this one.
			inject: [path.join(root, 'src', 'node', 'navigator.ts')],
			// The oldest node any editor meeting `engines.vscode` runs its host on.
			target: 'node18',
			// `module` ahead of node's own default, so both bundles get the same
			// build of a dependency rather than two that can drift apart.
			mainFields: ['module', 'main'],
		},
	];
}

/** GDB itself, which no bundle takes in: each host's worker loads it its own way. */
export const GDB_FILES = ['gdb.js', 'gdb.wasm'];

/** Every library a bundle takes in, whose notice must ship with it; `test/bundle.test.ts` checks the list. */
export const BUNDLED = [
	'@microbit/microbit-connection',
	'@microbit/microbit-universal-hex',
	'@vscode/debugadapter',
	'arm-none-eabi-gdb-wasm',
	'async-mutex',
	'base64-js',
	'buffer',
	'cdt-gdb-adapter',
	'events',
	'ieee754',
	'nrf-intel-hex',
	'tslib',
];

const NOTICE = /^(licen[cs]es?|notice|copying)(\.(md|txt))?$/i;

/**
 * Each bundled library's own notice files into `dist/licenses/<package>/`, and GDB's whole set,
 * whose `LICENSES` names its parts and where their source is.
 *
 * @param {string} outDir
 */
async function copyLicences(outDir) {
	const out = path.join(outDir, 'dist', 'licenses');
	await rm(out, { recursive: true, force: true });
	for (const name of BUNDLED) {
		const from = path.join(root, 'node_modules', name);
		await mkdir(path.join(out, name), { recursive: true });
		for (const file of (await readdir(from)).filter((file) => NOTICE.test(file))) {
			await copyFile(path.join(from, file), path.join(out, name, file));
		}
	}
	await cp(path.join(root, 'node_modules', 'arm-none-eabi-gdb-wasm', 'dist', 'licenses'), path.join(out, 'arm-none-eabi-gdb-wasm'), {
		recursive: true,
	});
	// `assets/nrfx/` is CODAL's copy of nrfx 2.1.0's nRF52833 SVD (codal-nrf52 140d1be), what programs are built against.
	await mkdir(path.join(out, 'nrfx'));
	await copyFile(path.join(root, 'assets', 'nrfx', 'LICENSE'), path.join(out, 'nrfx', 'LICENSE'));
}

/** @param {string} [outDir] */
export async function build(outDir = root) {
	const gdb = path.join(root, 'node_modules', 'arm-none-eabi-gdb-wasm', 'dist');
	await mkdir(path.join(outDir, 'dist'), { recursive: true });
	await Promise.all([
		...getBuildOptions(outDir).map((options) => esbuild.build(options)),
		...GDB_FILES.map((name) => copyFile(path.join(gdb, name), path.join(outDir, 'dist', name))),
		copyLicences(outDir),
	]);
}

/**
 * The integration tests: one bundle for both hosts, built as the web bundle is,
 * since it runs a debug session too. On the desktop it starts GDB's worker thread.
 */
const integrationBuildOptions = {
	...withDebugAdapter,
	entryPoints: [path.join(root, 'test', 'integration', 'index.ts')],
	outfile: path.join(root, 'test', 'integration', 'dist', 'index.js'),
	external: [...shared.external, 'node:worker_threads'],
};

// pathToFileURL rather than a `file://` template, which does not match what
// import.meta.url carries on Windows.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	await (process.argv.includes('--integration') ? esbuild.build(integrationBuildOptions) : build());
}
