import { describe, expect, it } from 'vitest';

import { memoryLocation } from '../src/debug/memory';

describe("the Memory Inspector's address", () => {
	const location = memoryLocation('session-1');

	it("is VS Code's own debug memory URI for the session", () => {
		expect(location.scheme).toBe('vscode-debug-memory');
		expect(location.authority).toBe('session-1');
	});

	it('gives the inspector the stack, read back as it reads it: the first path segment, decoded', () => {
		expect(decodeURIComponent(location.path.split('/')[1])).toBe('$sp');
	});
});
