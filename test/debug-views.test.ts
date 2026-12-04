import { describe, expect, it } from 'vitest';

import { opensDebugViewAtStart } from '../src/debug/views';

describe('Run and Debug at the start of a session', () => {
	it("opens where VS Code would at the first breakpoint, its default", () => {
		expect(opensDebugViewAtStart('openOnDebugBreak')).toBe(true);
	});

	it('leaves every other choice of the user alone', () => {
		for (const choice of ['neverOpen', 'openOnSessionStart', 'openOnFirstSessionStart', undefined]) {
			expect(opensDebugViewAtStart(choice)).toBe(false);
		}
	});
});
