/**
 * The desktop entry point, and the one the web does not use. There is no WebUSB
 * here and no way to reach one: the workbench command that bridges the device
 * chooser is registered only by the web workbench, so a board is reached through
 * the drive it mounts instead.
 */
import type { MicrobitManagerApi } from '../../api';
import * as vscode from 'vscode';

import { activateHost } from '../activate';
import { pairingIsNotNeeded } from '../commands/board';
import { COMMANDS } from '../config';
import { requireV2 } from '../debug/session';
import { board, chooseBoard, connect, flashHex } from './flash';
import { startGdbWorker } from './gdbHost';
import { openTerminal } from './terminal';
import { closeDebugConnection, openDebugConnection } from './usb';
import { createIdleStatusBar } from '../ui/statusbar';

export function activate(context: vscode.ExtensionContext): MicrobitManagerApi {
	return activateHost(context, {
		entry: 'node',
		commands: {
			[COMMANDS.openTerminal]: openTerminal,
			// Hidden from the palette and the menu here, but every contributed command must resolve.
			[COMMANDS.connect]: pairingIsNotNeeded,
			[COMMANDS.disconnect]: pairingIsNotNeeded,
		},
		access: { connect, board, flashHex },
		debug: {
			jspiHint: 'Debugging a micro:bit needs VS Code 1.103 or later.',
			async openBoard(hex) {
				// Picked by its drive, as Flash picks it, and before the flash, which remounts the drive.
				const board = await chooseBoard('Which micro:bit do you want to debug?');
				if (!board) return undefined;
				requireV2(board.version);
				// The drive's unique id is what tells this board's USB device from another's.
				if (!board.uniqueId) throw new Error(`Could not read the micro:bit's id from ${board.path}.`);
				if (hex && !(await flashHex(hex, { expect: { version: 'V2', serialNumber: board.path } }))) return undefined;
				const connection = await openDebugConnection(board.uniqueId);
				return { connection, close: () => closeDebugConnection(connection) };
			},
			startWorker: () => startGdbWorker(vscode.Uri.joinPath(context.extensionUri, 'dist', 'gdb-worker-node.js').fsPath),
		},
		// No `boardState`, so the menu offers neither Connect nor Disconnect.
		start: (context) => context.subscriptions.push(createIdleStatusBar()),
	});
}

export function deactivate(): void {}
