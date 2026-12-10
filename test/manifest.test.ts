/**
 * The manifest and the build agree on which bundle each host loads. VS Code
 * reads `main` and `browser` and esbuild writes `outfile`, in two files nothing
 * links together, so a rename there is an extension that activates to nothing
 * and a swap is the node bundle loaded in a Web Worker.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// @ts-expect-error -- plain .mjs config, no types
import { getBuildOptions } from '../config/esbuild.config.mjs';
import manifest from '../package.json';
import {
	BOARD_VIEW_ID,
	CAN_COMBINE_CONTEXT,
	CAN_FLASH_THROUGH_DRIVE_CONTEXT,
	CAN_PAIR_CONTEXT,
	COMBINED_STATE,
	COMMANDS,
	CONTAINER_ID,
	DEBUG_TYPE,
	DEFAULT_DEBUG_CONFIGURATION,
	OFFERS,
	PANEL_HIDDEN_STATE,
} from '../src/config';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The extension's own bundles, not GDB's workers, keyed by the platform each was built for and
 * spelled as the manifest does: repo-root-relative, leading `./`.
 */
const written = new Map<string, string>(
	getBuildOptions()
		.filter((options: { entryPoints: string[] }) => path.basename(options.entryPoints[0]) === 'extension.ts')
		.map((options: { platform: string; outfile: string }) => [
			options.platform,
			`./${path.relative(root, options.outfile).split(path.sep).join('/')}`,
		])
);

describe('manifest entry points', () => {
	it('sends each host to the bundle built for it', () => {
		expect(manifest.browser).toBe(written.get('browser'));
		expect(manifest.main).toBe(written.get('node'));
	});

	// Not covered by the above: a build writing one outfile for both platforms
	// would satisfy it with `main` and `browser` equal.
	it('gives the two hosts different bundles', () => {
		expect(manifest.main).not.toBe(manifest.browser);
	});
});

describe('the panel', () => {
	const container = manifest.contributes.viewsContainers.activitybar.find((entry) => entry.id === CONTAINER_ID);
	const views: { id: string; name: string; when?: string }[] = manifest.contributes.views[CONTAINER_ID];

	/** VS Code merges a lone view's name into the container header, and shows it once only when the two match. */
	it('names its one view the same as its container', () => {
		expect(views.map((view) => view.id)).toEqual([BOARD_VIEW_ID]);
		expect(views[0]?.name).toBe(container?.title);
	});

	/**
	 * Unset reads as shown, so the icon is there from the first paint for anyone
	 * who never hid it; a clause needing a key set would bring it a moment late.
	 */
	it('shows the view unless the user hid it', () => {
		expect(views[0]?.when).toBe(`!${PANEL_HIDDEN_STATE}`);
	});

	/** VS Code draws a line that is only a link as a button, so a zero-width space ahead keeps this one a link. */
	it('ends its buttons with a link to the menu, not one more button', () => {
		const lines = manifest.contributes.viewsWelcome
			.filter((entry) => !entry.when?.includes('.offer'))
			.flatMap((entry) => entry.contents.split('\n'));
		const loneLink = /^\[[^\]]*\]\([^)]*\)$/;
		expect(lines[lines.length - 1]).toBe(`\u200b[Open micro:bit command palette](command:${COMMANDS.showMenu})`);
		expect(lines.slice(0, -1).every((line) => loneLink.test(line))).toBe(true);
	});

	/** VS Code drops an empty line, so the gap is a line holding a zero-width space, which it keeps. */
	it('leaves a blank line above the install links, and only while they show', () => {
		const blank = '\u200b';
		for (const entry of manifest.contributes.viewsWelcome) {
			const [first, ...rest] = entry.contents.split('\n');
			expect(first === blank, entry.contents).toBe(Boolean(entry.when?.includes('.offer')));
			expect(rest).not.toContain(blank);
		}
	});

	/** A key a clause reads and nothing sets is a button that never shows, with no error anywhere. */
	it('reads only the context keys the code sets', () => {
		const clauses = [
			...manifest.contributes.views[CONTAINER_ID].map((view) => view.when),
			...manifest.contributes.viewsWelcome.map((entry) => entry.when),
			...Object.values(manifest.contributes.menus).flatMap((entries) => entries.map((entry) => entry.when)),
		];
		// The left of `==` only: `view == bbcmicrobit-manager.board` names a view, not a key.
		const keys = new Set(
			clauses
				.flatMap((clause) => (clause ?? '').split(/&&|\|\|/))
				.map((term) => term.split('==')[0]!.trim().replace(/^!/, ''))
				.filter((key) => key.startsWith('bbcmicrobit-manager.'))
		);
		const set = [
			CAN_FLASH_THROUGH_DRIVE_CONTEXT,
			CAN_PAIR_CONTEXT,
			CAN_COMBINE_CONTEXT,
			COMBINED_STATE,
			PANEL_HIDDEN_STATE,
			...OFFERS.map((offer) => offer.context),
		];
		expect([...keys].sort()).toEqual(set.sort());
	});

	/** Every combination of installed extensions, so a clause that overlaps another shows a link twice. */
	it('links each missing language extension exactly once, and no installed one', () => {
		const offers = manifest.contributes.viewsWelcome.filter(
			(entry) => entry.view === BOARD_VIEW_ID && entry.when?.includes('.offer')
		);
		const link = (extension: string) => `command:extension.open?${encodeURIComponent(JSON.stringify([extension]))}`;
		for (const missing of [[], [0], [1], [0, 1]].map((at) => at.map((index) => OFFERS[index]!))) {
			const keys = new Set<string>(missing.map((offer) => offer.context));
			// The clauses here are `a && !b` only, which is all this evaluates.
			const shown = offers.filter((entry) =>
				(entry.when ?? '').split(' && ').every((term) => (term.startsWith('!') ? !keys.has(term.slice(1)) : keys.has(term)))
			);
			const contents = shown.map((entry) => entry.contents).join('\n');
			for (const { extension } of OFFERS) {
				const expected = missing.some((offer) => offer.extension === extension) ? 1 : 0;
				expect(contents.split(link(extension)).length - 1, `${extension} with ${[...keys].join(', ') || 'nothing'} offered`).toBe(expected);
			}
			expect(shown.length, 'one block, so the sentence shows once').toBe(missing.length ? 1 : 0);
		}
	});
});

describe('Flash hex to micro:bit', () => {
	const hexOnly = 'resourceExtname =~ /\\.hex$/i';

	/** A clause that stops matching is a button that silently stops appearing. */
	it("is a button in a hex file's tab, beside the editor's own", () => {
		const entries = manifest.contributes.menus['editor/title'].filter((entry) => entry.command === COMMANDS.flashHexFile);
		expect(entries).toEqual([{ command: COMMANDS.flashHexFile, when: hexOnly, group: 'navigation' }]);
	});

	it("is on a hex file's Explorer menu", () => {
		const entry = manifest.contributes.menus['explorer/context'].find((item) => item.command === COMMANDS.flashHexFile);
		expect(entry?.when).toBe(hexOnly);
	});

	/** A missing icon file is an empty button, with no error anywhere. */
	it('has an icon for light themes and for dark', () => {
		const command = manifest.contributes.commands.find((entry) => entry.command === COMMANDS.flashHexFile);
		const icon = command?.icon as { light: string; dark: string } | undefined;
		for (const theme of ['light', 'dark'] as const) {
			expect(icon?.[theme], theme).toBeDefined();
			expect(fs.existsSync(path.join(root, icon![theme])), icon![theme]).toBe(true);
		}
	});
});

describe('the flash method commands', () => {
	/** The web flashes over WebUSB only, so offering either there would change nothing. */
	it('are offered in the palette only where the host has a flash method', () => {
		const palette: { command: string; when?: string }[] = manifest.contributes.menus.commandPalette;
		for (const command of [COMMANDS.useDirectUsbFlashing, COMMANDS.useDriveFlashing]) {
			expect(palette.find((entry) => entry.command === command)?.when).toContain(CAN_FLASH_THROUGH_DRIVE_CONTEXT);
		}
	});
});

/** A type the manifest names and the code does not register starts no session. */
describe('the debugger', () => {
	const [debuggerContribution] = manifest.contributes.debuggers;

	it('is the type the code registers', () => {
		expect(debuggerContribution.type).toBe(DEBUG_TYPE);
	});

	it('offers launch.json the configuration F5 uses with none', () => {
		expect(debuggerContribution.initialConfigurations).toEqual([DEFAULT_DEBUG_CONFIGURATION]);
	});

	/** A default replaces the Memory Inspector's own list (1.3.0's four), so a type left out loses its variable tracking. */
	it("adds its type to the Memory Inspector's, keeping the inspector's own", () => {
		expect(manifest.contributes.configurationDefaults['memory-inspector.debugTypes']).toEqual([
			'gdb',
			'embedded-debug',
			'arm-debugger',
			'gdbtarget',
			DEBUG_TYPE,
		]);
	});

	/** The inspector hides the column its tracking fills. */
	it("shows the Memory Inspector's Variables column", () => {
		expect(manifest.contributes.configurationDefaults['memory-inspector.columns.variables']).toBe(true);
	});
});
