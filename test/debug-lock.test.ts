import { describe, expect, it } from 'vitest';

import { debugging, reserveBoard } from '../src/debug/lock';

const release = (reserved: ReturnType<typeof reserveBoard>) => {
	if (typeof reserved !== 'function') throw new Error(`the board is in use: ${reserved}`);
	reserved();
};

describe('the board reservation', () => {
	it('is held by one flash or one debug session at a time, until it lets go', () => {
		const session = reserveBoard('debug');
		expect(debugging()).toBe(true);
		expect(reserveBoard('flash')).toBe('debug');
		expect(reserveBoard('debug')).toBe('debug');
		release(session);

		const flashing = reserveBoard('flash');
		expect(debugging()).toBe(false);
		expect(reserveBoard('debug')).toBe('flash');
		release(flashing);
	});

	/** A release called twice must not free what a later user reserved. */
	it('ignores a second release', () => {
		const first = reserveBoard('flash');
		release(first);
		const second = reserveBoard('debug');
		release(first);
		expect(debugging()).toBe(true);
		release(second);
	});
});
