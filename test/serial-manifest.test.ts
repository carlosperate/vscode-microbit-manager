import { expect, it } from 'vitest';

import manifest from '../package.json';
import { SERIAL_MONITOR_EXTENSION } from '../src/config';

/**
 * The serial terminal's owner and the two debug inspectors, no more. A pack installs alongside
 * and leaves the user free to remove it; anything added here arrives with this extension.
 */
it('offers the exact extension-pack companions', () => {
	expect(manifest.extensionPack).toEqual([
		SERIAL_MONITOR_EXTENSION,
		'eclipse-cdt.memory-inspector',
		'eclipse-cdt.peripheral-inspector',
	]);
});
