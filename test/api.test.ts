import { describe, expect, it } from 'vitest';

import { API_VERSION } from '../src/config';

describe('the API version', () => {
	it('is a semver string, which is what the compatibility rule compares', () => {
		expect(API_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
	});
});
