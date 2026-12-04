/**
 * One mapping, used both ways around the debug adapter: VS Code's sources to the paths the
 * program's debug information names, and back. A launch configuration's `sourceMap` gives the
 * prefixes, as `{ "/project/source/": "${workspaceFolder}/" }`.
 */

/** DWARF path prefixes to URI prefixes. */
export type SourceMap = Readonly<Record<string, string>>;

export interface PathMap {
	toDwarf(path: string): string;
	fromDwarf(path: string): string;
	/** Whether a path `fromDwarf` gave is one a prefix mapped. */
	mapped(path: string): boolean;
}

/** A URI rather than a plain path: a Windows drive letter is one character, so no scheme. */
export const hasScheme = (path: string): boolean => /^[a-z][a-z0-9+.-]+:/i.test(path);

/** `//project/a` and `/project/a` are one file to GDB, so neither form decides a match. */
const oneLeadingSlash = (path: string) => path.replace(/^\/+/, '/');

const decode = (path: string) => path.split('/').map(decodeURIComponent).join('/');
const encode = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/**
 * `asUri` makes a URI of what VS Code sent, as desktop VS Code sends a file source as its plain
 * path and the web as a URI. A path no prefix matches passes through unchanged.
 */
export function createPathMap(sourceMap: SourceMap, asUri: (path: string) => string): PathMap {
	const prefixes = Object.entries(sourceMap).map(([dwarf, target]) => ({
		dwarf: oneLeadingSlash(dwarf),
		target: asUri(target),
	}));
	return {
		toDwarf(path) {
			const uri = asUri(path);
			const prefix = prefixes.find(({ target }) => uri.startsWith(target));
			if (!prefix) return path;
			// GDB matches a relative name against the end of each file's, which the doubled slash
			// some DWARF carries (`//project/...`) cannot defeat.
			return (prefix.dwarf + decode(uri.slice(prefix.target.length))).replace(/^\/+/, '');
		},
		fromDwarf(path) {
			const plain = oneLeadingSlash(path);
			const prefix = prefixes.find(({ dwarf }) => plain.startsWith(dwarf));
			return prefix ? prefix.target + encode(plain.slice(prefix.dwarf.length)) : path;
		},
		mapped: (path) => prefixes.some(({ target }) => path.startsWith(target)),
	};
}

interface Frame {
	source?: { path?: string };
}

/**
 * Frames whose file cannot be read lose their source, in place, so VS Code lists them as
 * "Unknown Source" and focuses the first frame it can open: given a path it shows an error, given
 * only a name a placeholder. A library built elsewhere, as CODAL is, names files not on this
 * computer. `trusted` paths, which a prefix mapped, are not checked; `checked` keeps each answer.
 */
export async function withoutUnreadable(
	frames: Frame[],
	trusted: (path: string) => boolean,
	readable: (path: string) => Promise<boolean>,
	checked = new Map<string, Promise<boolean>>()
): Promise<void> {
	await Promise.all(
		frames.map(async (frame) => {
			const path = frame.source?.path;
			if (!path || trusted(path)) return;
			if (!checked.has(path)) checked.set(path, readable(path));
			if (await checked.get(path)) return;
			// Not `subtle`: VS Code folds those away, and a stop with no file left shows nothing.
			delete frame.source;
		})
	);
}

/** Rewrites every Debug Adapter Protocol `source.path` in a message body, in place. */
export function mapSources(value: unknown, map: (path: string) => string): void {
	if (!value || typeof value !== 'object') return;
	if (Array.isArray(value)) {
		for (const item of value) mapSources(item, map);
		return;
	}
	for (const [key, child] of Object.entries(value)) {
		if (key === 'source' && child && typeof child === 'object' && typeof child.path === 'string') {
			child.path = map(child.path);
		} else mapSources(child, map);
	}
}
