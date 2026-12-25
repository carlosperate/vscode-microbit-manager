import type { MenuGroup } from '../../api';

import { COMMANDS, PRODUCT, type FlashMethod } from '../config';

/** One row of `contributes.commands`, which is where the menu's titles come from. */
export interface Contributed {
	command: string;
	title: string;
}

/** One row of `contributes.menus.commandPalette`, which is where the palette's exclusions come from. */
export interface PaletteEntry {
	command: string;
	when?: string;
}

/** In the order the work happens, which is neither the manifest's nor the palette's. */
const WORK: readonly string[] = [COMMANDS.flashHexFile, COMMANDS.openTerminal];

/** Sidebar layout rather than the micro:bit, so the panel offers them and this menu does not. */
export const PANEL_ONLY: readonly string[] = [COMMANDS.combineSidebars, COMMANDS.separateSidebars, COMMANDS.hidePanel];

/**
 * Decides which of Connect and Disconnect is offered. `unpairable` is a host
 * with no way to authorise a board at all, so neither describes anything there.
 */
export type BoardState = 'unpairable' | 'disconnected' | 'connected';

/**
 * Connect leads when nothing below it can work yet; Disconnect trails, since it
 * undoes the menu rather than using it. The groups' entries sit between, ahead
 * of ours: a language's Flash is what the user came for, ours the safety net.
 */
export const menuOrder = (theirs: readonly string[]): readonly string[] => [
	COMMANDS.connect,
	...theirs,
	...WORK,
	COMMANDS.useDriveFlashing,
	COMMANDS.useDirectUsbFlashing,
	COMMANDS.dontOpenMemoryWhenDebugging,
	COMMANDS.openMemoryWhenDebugging,
	COMMANDS.showPanel,
	COMMANDS.disconnect,
];

/**
 * The palette's own entries plus every registered group's, ordered for a menu.
 * Both the titles and the exclusions come from the manifest, so this list cannot
 * drift from the palette it mirrors, and a command missing from the order still
 * appears, at the end: dropping one silently would make it unreachable.
 */
export function menuCommands(
	contributed: readonly Contributed[],
	palette: readonly PaletteEntry[],
	board: BoardState,
	groups: readonly MenuGroup[] = [],
	{
		panelHidden = false,
		opensMemory = false,
		flashMethod,
	}: { panelHidden?: boolean; opensMemory?: boolean; flashMethod?: FlashMethod } = {}
): Contributed[] {
	// Only a flat `false` is decidable here; any other clause is the workbench's to evaluate.
	const hidden = palette.filter((entry) => entry.when === 'false').map((entry) => entry.command);
	// Show Panel brings a hidden panel back; each toggle shows only where it changes its setting,
	// and the flash method's only from a host that has one.
	const onlyWhen: Record<string, boolean> = {
		[COMMANDS.connect]: board === 'disconnected',
		[COMMANDS.disconnect]: board === 'connected',
		[COMMANDS.showPanel]: panelHidden,
		[COMMANDS.openMemoryWhenDebugging]: !opensMemory,
		[COMMANDS.dontOpenMemoryWhenDebugging]: opensMemory,
		[COMMANDS.useDirectUsbFlashing]: flashMethod === 'microbitDrive',
		[COMMANDS.useDriveFlashing]: flashMethod === 'directUsb',
	};
	const offered = (command: string) => !hidden.includes(command) && !PANEL_ONLY.includes(command) && (onlyWhen[command] ?? true);
	const ours = contributed.filter((entry) => offered(entry.command));
	// Named twice, offered once: ours keep our place and rules, a shared one goes under the first group.
	const taken = new Set(contributed.map((entry) => entry.command));
	const theirs: Contributed[] = [];
	for (const { command, label } of groups.flatMap((group) => group.commands)) {
		if (taken.has(command)) continue;
		taken.add(command);
		theirs.push({ command, title: label });
	}
	const order = menuOrder(theirs.map((entry) => entry.command));
	return [...ours, ...theirs].sort((a, b) => place(order, a.command) - place(order, b.command));
}

/** One labelled part of the menu. Only the leading one may go without a label. */
export interface MenuSection {
	label?: string;
	entries: Contributed[];
}

/**
 * Labelled sections, so a language's "Flash" and our "Flash hex to micro:bit"
 * never sit side by side unnamed. `ours` decides ownership only: a group may
 * name one of our commands, and the entry left standing is still ours.
 */
export function menuSections(
	entries: readonly Contributed[],
	groups: readonly MenuGroup[] = [],
	ours: readonly Contributed[] = []
): MenuSection[] {
	const own = new Set(ours.map((entry) => entry.command));
	const owner = (entry: Contributed) =>
		own.has(entry.command) ? undefined : groups.find((group) => group.commands.some((their) => their.command === entry.command));

	// A run per owner, ours included, which the order already keeps together.
	const runs: { group: MenuGroup | undefined; entries: Contributed[] }[] = [];
	for (const entry of entries) {
		const group = owner(entry);
		const last = runs[runs.length - 1];
		if (last && last.group === group) last.entries.push(entry);
		else runs.push({ group, entries: [entry] });
	}

	return runs.map(({ group, entries }, at) => {
		if (group) return { label: group.label, entries };
		return at === 0 ? { entries } : { label: PRODUCT, entries };
	});
}

/** Unplaced commands sort after every placed one, keeping their manifest order. */
const place = (order: readonly string[], command: string) => {
	const at = order.indexOf(command);
	return at === -1 ? order.length : at;
};
