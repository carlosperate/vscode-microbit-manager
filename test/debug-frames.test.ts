import { describe, expect, it } from 'vitest';

import { StableFrames } from '../src/debug/frames';

describe('frame ids', () => {
	it('name the same thread and depth at every stop', () => {
		const frames = new StableFrames();
		const top = frames.create({ threadId: 1, frameId: 0 });
		const caller = frames.create({ threadId: 1, frameId: 1 });
		frames.reset();
		expect(frames.create({ threadId: 1, frameId: 1 })).toBe(caller);
		expect(frames.create({ threadId: 1, frameId: 0 })).toBe(top);
		expect(new Set([top, caller, frames.create({ threadId: 2, frameId: 0 })]).size).toBe(3);
	});

	it('still answer for the last stop once the adapter resets them', () => {
		const frames = new StableFrames<{ threadId: number; frameId: number; pc: string }>();
		const id = frames.create({ threadId: 1, frameId: 0, pc: '0x1000' });
		frames.reset();
		expect(frames.get(id)).toEqual({ threadId: 1, frameId: 0, pc: '0x1000' });
		frames.create({ threadId: 1, frameId: 0, pc: '0x2000' });
		expect(frames.get(id)?.pc).toBe('0x2000');
		expect(frames.get(id + 1)).toBeUndefined();
	});
});
