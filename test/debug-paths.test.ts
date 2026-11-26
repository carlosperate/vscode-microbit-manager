import { describe, expect, it } from 'vitest';

import { createPathMap, hasScheme, mapSources, withoutUnreadable } from '../src/debug/paths';

const CODAL_BUILT = '/home/runner/work/microbit-clang-wasm-codal/microbit-clang-wasm-codal/samples/libraries/';

/** What the session does with `vscode.Uri.file`, without `vscode`: a plain path is a file. */
const asUri = (path: string) => (hasScheme(path) ? path : `file://${encodeURI(path)}`);

describe('the path mapping', () => {
	const web = createPathMap(
		{ '/project/source/': 'vscode-test-web://mount/', [CODAL_BUILT]: 'codal:/libraries/' },
		asUri
	);

	it("names a workspace source as the DWARF does, relative so GDB matches the file's end", () => {
		expect(web.toDwarf('vscode-test-web://mount/source/main.cpp')).toBe('project/source/source/main.cpp');
	});

	it('names a stack frame by its workspace URI, whatever slashes the DWARF doubled', () => {
		expect(web.fromDwarf('//project/source/source/main.cpp')).toBe('vscode-test-web://mount/source/main.cpp');
		expect(web.fromDwarf('/project/source/source/main.cpp')).toBe('vscode-test-web://mount/source/main.cpp');
	});

	it('sends CODAL to its own read-only scheme and back', () => {
		const built = `${CODAL_BUILT}codal-nrf52/source/NRF52LEDMatrix.cpp`;
		expect(web.fromDwarf(built)).toBe('codal:/libraries/codal-nrf52/source/NRF52LEDMatrix.cpp');
		expect(web.toDwarf('codal:/libraries/codal-nrf52/source/NRF52LEDMatrix.cpp')).toBe(built.slice(1));
	});

	it('takes a source as the plain path desktop VS Code sends, and answers with its URI', () => {
		const desktop = createPathMap({ '/project/source/': 'file:///Users/me/my%20project/' }, asUri);
		expect(desktop.toDwarf('/Users/me/my project/source/main.cpp')).toBe('project/source/source/main.cpp');
		expect(desktop.toDwarf('file:///Users/me/my%20project/source/main.cpp')).toBe('project/source/source/main.cpp');
		expect(desktop.fromDwarf('/project/source/a b.cpp')).toBe('file:///Users/me/my%20project/a%20b.cpp');
	});

	it('takes a prefix written as a plain path', () => {
		const plain = createPathMap({ '/project/source/': '/Users/me/project/' }, asUri);
		expect(plain.fromDwarf('/project/source/main.cpp')).toBe('file:///Users/me/project/main.cpp');
	});

	it('passes through what no prefix matches', () => {
		expect(web.toDwarf('untitled:Untitled-1')).toBe('untitled:Untitled-1');
		expect(web.fromDwarf('/usr/include/stdio.h')).toBe('/usr/include/stdio.h');
	});
});

describe('frames whose file is not here', () => {
	const frame = (path: string): { source?: { path: string }; presentationHint?: string } => ({ source: { path } });

	it('lose their source, so VS Code shows disassembly rather than an error', async () => {
		const frames = [frame(`${CODAL_BUILT}codal-microbit-v2/model/MicroBit.cpp`), frame('/Users/me/project/main.cpp')];
		await withoutUnreadable(frames, () => false, async (path) => path.startsWith('/Users/'));
		expect(frames[0]).toEqual({ presentationHint: 'subtle' });
		expect(frames[1].source?.path).toBe('/Users/me/project/main.cpp');
	});

	it('trusts what a prefix mapped, and asks about each file once', async () => {
		const asked: string[] = [];
		const frames = [frame('codal:/libraries/a.cpp'), frame('/x/b.cpp'), frame('/x/b.cpp')];
		await withoutUnreadable(frames, (path) => path.startsWith('codal:'), async (path) => (asked.push(path), false));
		expect(frames[0].source?.path).toBe('codal:/libraries/a.cpp');
		expect(asked).toEqual(['/x/b.cpp']);
	});

	it('knows which paths a prefix mapped', () => {
		const map = createPathMap({ [CODAL_BUILT]: 'codal:/libraries/' }, asUri);
		expect(map.mapped('codal:/libraries/x.cpp')).toBe(true);
		expect(map.mapped('/home/runner/elsewhere.cpp')).toBe(false);
	});
});

describe('rewriting a message', () => {
	it('maps every source path, however deep', () => {
		const body = {
			stackFrames: [{ source: { name: 'main.cpp', path: 'a' } }, { source: { path: 'b' } }],
			breakpoints: [{ source: { path: 'c' } }],
			source: { path: 'd', sources: [{ path: 'nested is not a source key' }] },
		};
		mapSources(body, (path) => path.toUpperCase());
		expect(body.stackFrames.map((frame) => frame.source.path)).toEqual(['A', 'B']);
		expect(body.breakpoints[0].source.path).toBe('C');
		expect(body.source.path).toBe('D');
		expect(body.source.sources[0].path).toBe('nested is not a source key');
	});
});
