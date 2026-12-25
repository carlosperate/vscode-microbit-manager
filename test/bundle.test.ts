/**
 * What ships is the bundles, not the source, so these assertions are made
 * against the built bytes. Types cover only the code we wrote: a dependency, or
 * a `globalThis.process` written to get past the compiler, reaches the host
 * unseen by everything else. An import crossing between the two entry points
 * fails only at runtime and only on the other platform.
 */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

// @ts-expect-error -- plain .mjs config, no types
import { build, BUNDLED } from '../config/esbuild.config.mjs';

// Built here rather than read from dist/, so `npm test` needs no prior build.
let outDir: string;
let browser: string;
let node: string;

beforeAll(async () => {
	outDir = await mkdtemp(path.join(tmpdir(), 'bbcmicrobit-manager-build-'));
	await build(outDir);
	const read = (name: string) => readFile(path.join(outDir, 'dist', name), 'utf8');
	[browser, node] = await Promise.all([read('browser.js'), read('node.js')]);
}, 60_000);

afterAll(async () => {
	await rm(outDir, { recursive: true, force: true });
});

/** Read inside a test, never at collection: nothing is built until `beforeAll`. */
const bundleFor = (which: string) => (which === 'browser' ? browser : node);
const BOTH = ['browser', 'node'];

it.each(BOTH)('%s is CJS, which is what an extension host loads', (which) => {
	expect(bundleFor(which)).toContain('module.exports');
	expect(bundleFor(which)).not.toMatch(/^\s*export[\s{]/m);
});

it('leaves vscode external in the browser bundle and pulls in nothing else at runtime', () => {
	expect(required(browser)).toEqual(['vscode']);
});

/**
 * Node builtins are the point of the desktop entry, so what is pinned is which
 * ones. Anything new here is a dependency arriving at the desktop host, and
 * adding to the list should be a decision rather than a diff.
 *
 * `node:child_process` is the one to think twice about: it is here to ask Windows
 * for its volume names and macOS to unmount a drive after a copy, and nothing
 * else may reach for it. The debug adapter brings `events`, `fs`, `net`, `os`,
 * `path` and `url`; GDB's worker `node:worker_threads`; and `usb` is node-usb,
 * native, shipped beside the bundle.
 */
it('pins what the node bundle asks the host for', () => {
	expect(required(node)).toEqual([
		'events',
		'fs',
		'net',
		'node:child_process',
		'node:fs/promises',
		'node:os',
		'node:util',
		'node:worker_threads',
		'os',
		'path',
		'url',
		'usb',
		'vscode',
	]);
});

/**
 * node-usb is native, so it is loaded when a Flash or a debug session opens a
 * board: at load it would take activation down on any platform without its binary.
 */
it('loads node-usb only when a board is opened over USB', () => {
	expect(node).toMatch(/^\s+return require\("usb"\)\.WebUSB;$/m);
	expect(node).not.toMatch(/^var \w+ = require\("usb"\)/m);
});

/**
 * VS Code's Node host guards the global `navigator`, and a `usb` on it would tell
 * every extension there it runs on the web. So every read in the desktop bundle,
 * the libraries' included, is of the bundle's own, which has `usb` only during a
 * debug session; the WebUSB chooser bridge stays the web's alone.
 */
it("reads the desktop bundle's own navigator, never the host's", () => {
	expect(node).toMatch(/^var navigator;$/m);
	expect(node).not.toMatch(/globalThis\.navigator|globalThis\[["']navigator["']\]/);
	expect(node).not.toContain('requestUsbDevice');
	expect(browser).toContain('navigator.usb');
});

/** On the web, Eclipse's own open command asks for a Web Serial port, which Firefox never lets it use. */
it('leaves opening a port to Eclipse on the desktop only', () => {
	expect(node).toContain('serial-monitor.openSerial');
	expect(browser).not.toMatch(/serial-monitor\.openSerial|requestSerialPort|navigator\.serial/);
});

/**
 * Which libraries the desktop bundle takes in: a new one there should be a decision. The universal
 * hex library picks the V2 program a debug session flashes over USB.
 */
it('pins the libraries the node bundle takes', () => {
	expect(packages(node)).toEqual([
		'@microbit/microbit-connection',
		'@microbit/microbit-universal-hex',
		'@vscode/debugadapter',
		'arm-none-eabi-gdb-wasm',
		'async-mutex',
		'cdt-gdb-adapter',
		'nrf-intel-hex',
		'tslib',
	]);
});

/** A library bundled without its notice is one shipped against its licence. */
it('ships the notice of every library the bundles take in', async () => {
	const workers = await Promise.all(
		['gdb-worker-web.js', 'gdb-worker-node.js'].map((name) => readFile(path.join(outDir, 'dist', name), 'utf8'))
	);
	const taken = [...new Set([browser, node, ...workers].flatMap(packages))].sort();
	expect(taken).toEqual([...BUNDLED].sort());
	for (const name of BUNDLED) {
		expect((await readdir(path.join(outDir, 'dist', 'licenses', name))).length, name).toBeGreaterThan(0);
	}
	expect(await readdir(path.join(outDir, 'dist', 'licenses', 'arm-none-eabi-gdb-wasm'))).toContain('LICENSES');
});

/** The distinct first captures of a pattern across a bundle, sorted. */
const found = (bundle: string, pattern: RegExp): string[] =>
	[...new Set([...bundle.matchAll(pattern)].map((match) => match[1] ?? ''))].sort();

/** Every `require(...)` left in a bundle, which is what the host has to supply. */
const required = (bundle: string) => found(bundle, /require\(["']([^"']+)["']\)/g);

/** Every library folded into a bundle, from the path comments esbuild leaves above each file. */
const packages = (bundle: string) => found(bundle, /^\/\/ node_modules\/((?:@[^/\s]+\/)?[^/\s]+)\//gm);
