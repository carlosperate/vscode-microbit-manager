/**
 * Everything both entry points do the same way. The two hosts reach a board by
 * unrelated means, so the commands are the seam and everything else sits above.
 */
import type { BoardInfo, HexSource, MicrobitManagerApi } from '../api';
import * as vscode from 'vscode';

import { createApi } from './api';
import { flashHexFile } from './commands/flashFile';
import { showMenu } from './commands/showMenu';
import { createLayoutCommands } from './commands/layout';
import { setFlashMethod } from './commands/flashMethodSetting';
import { setOpenMemory } from './commands/openMemorySetting';
import { CAN_FLASH_THROUGH_DRIVE_CONTEXT, COMMANDS, PRODUCT, type CommandId, type FlashMethod } from './config';
import { setContext } from './context';
import { BUSY, reserveBoard } from './debug/lock';
import { registerDebugger } from './debug/register';
import type { DebugHost } from './debug/session';
import { createLog, log } from './log';
import { MenuGroups } from './menuGroups';
import { createSerialMonitor } from './serial/eclipse';
import { createPanel } from './ui/panel';
import type { BoardState } from './ui/menu';

export type CommandHandler = (context: vscode.ExtensionContext, ...args: unknown[]) => Promise<void>;

export type FlashHex = (hex: HexSource, options?: { expect?: BoardInfo }) => Promise<boolean>;

/** What only a host can do with a board, which is everything the API is about. */
export interface BoardAccess {
	connect(): Promise<BoardInfo | undefined>;
	board(): BoardInfo | undefined;
	flashHex: FlashHex;
}

export type Entry = 'browser' | 'node';

/** What one entry point supplies, over the shared wiring below. */
export interface Host {
	entry: Entry;
	commands: Partial<Record<CommandId, CommandHandler>>;
	/** Runs once the output channel exists. */
	start?(context: vscode.ExtensionContext): void;
	/** Absent where nothing can be paired, which drops both menu entries. */
	boardState?(): BoardState;
	/** Absent where Flash has one way only, which drops both flash method entries, menu and palette. */
	flashMethod?(): FlashMethod;
	/** How this host reaches a board, which is what the exported API is built from. */
	access: BoardAccess;
	/** How this host opens a board for a debug session and starts GDB's worker. */
	debug: DebugHost;
}

export function activateHost(context: vscode.ExtensionContext, host: Host): MicrobitManagerApi {
	createLog(context);
	log(`Extension activated, ${host.entry} entry`);

	createSerialMonitor(context);
	createPanel(context);
	// The status bar item belongs to whichever host built it: on web it tracks a
	// live connection, so it is created with one rather than beside it.
	host.start?.(context);
	setContext(CAN_FLASH_THROUGH_DRIVE_CONTEXT, host.flashMethod !== undefined);
	registerDebugger(context, host.debug);

	// One object for the command and for the API, so a language extension and a
	// button cannot start two flashes between them.
	const access: BoardAccess = { ...host.access, flashHex: oneAtATime(host.access.flashHex) };
	const groups = new MenuGroups();
	const layout = createLayoutCommands(context, groups);

	const implemented: Partial<Record<CommandId, CommandHandler>> = {
		...host.commands,
		// Read on every opening, so a group registered after activation is there.
		[COMMANDS.showMenu]: (forMenu) =>
			showMenu(forMenu, host.boardState?.() ?? 'unpairable', groups.list(), layout.panelHidden(), host.flashMethod?.()),
		// Shared, because the only host-specific part of it is the write at the end.
		[COMMANDS.flashHexFile]: flashHexFile(access.flashHex),
		[COMMANDS.combineSidebars]: layout.combine,
		[COMMANDS.separateSidebars]: layout.separate,
		[COMMANDS.hidePanel]: layout.hidePanel,
		[COMMANDS.showPanel]: layout.showPanel,
		[COMMANDS.openMemoryWhenDebugging]: setOpenMemory(true),
		[COMMANDS.dontOpenMemoryWhenDebugging]: setOpenMemory(false),
		[COMMANDS.useDirectUsbFlashing]: setFlashMethod('directUsb'),
		[COMMANDS.useDriveFlashing]: setFlashMethod('microbitDrive'),
	};

	// Manifest titles keep stub notifications in sync with the command palette.
	const titles = contributedTitles(context);
	for (const id of Object.values(COMMANDS)) {
		const implementation = implemented[id];
		context.subscriptions.push(
			// Whatever a caller passes is forwarded intact, rather than dropped here.
			vscode.commands.registerCommand(id, async (...args: unknown[]) => {
				log(`Running ${id}`);
				try {
					if (implementation) return await implementation(context, ...args);
					void vscode.window.showInformationMessage(
						`${PRODUCT}: ${titles.get(id) ?? id} is not implemented yet.`
					);
				} catch (error) {
					// Rethrown: anything reaching here is a defect, and should stay loud.
					log(`${id} failed: ${String(error)}`);
					throw error;
				}
			})
		);
	}

	return createApi(access, groups);
}

/**
 * One flash at a time, whoever asked: the button, the Explorer, or a language
 * extension through the API, and none during a debug session, which flashes
 * under the same reservation. Both hosts take a board away for the length of
 * one, so the rule and the sentence that explains it live here, not per host.
 */
function oneAtATime(flashHex: FlashHex): FlashHex {
	return (hex, options) => {
		// Taken before anything is awaited, or a double click gets past it.
		const release = reserveBoard('flash');
		if (typeof release !== 'function') {
			void vscode.window.showWarningMessage(BUSY[release]);
			return Promise.resolve(false);
		}
		return flashHex(hex, options).finally(release);
	};
}

function contributedTitles(context: vscode.ExtensionContext): Map<string, string> {
	const contributed: { command: string; title: string }[] =
		context.extension.packageJSON?.contributes?.commands ?? [];
	return new Map(contributed.map((entry) => [entry.command, entry.title]));
}
