/**
 * The desktop entry point, and the one the web does not use. There is no WebUSB
 * here and no way to reach one: the workbench command that bridges the device
 * chooser is registered only by the web workbench, so a board is reached through
 * the drive it mounts instead.
 */
import type { MicrobitManagerApi } from '../../api';
import type { MicrobitUSBConnection } from '@microbit/microbit-connection/usb';
import * as vscode from 'vscode';

import { activateHost } from '../activate';
import { pairingIsNotNeeded } from '../commands/board';
import { COMMANDS, PRODUCT } from '../config';
import { requireV2 } from '../debug/session';
import { imageFor } from '../hex/universal';
import { log } from '../log';
import { openWithProgram } from './debugBoard';
import { board, chooseBoard, connect, flashHex } from './flash';
import { startGdbWorker } from './gdbHost';
import { openTerminal } from './terminal';
import { closeDebugConnection, flashDebugConnection, openDebugConnection } from './usb';
import { createProgress } from '../ui/progress';
import { createIdleStatusBar } from '../ui/statusbar';

/** A session's program: the file as given, for the drive, and the V2's part of it, for USB. */
interface Program {
	hex: Uint8Array;
	image: string;
}

/** Over the connection the session then debugs through. */
async function flashUsb(connection: MicrobitUSBConnection, program: Program): Promise<void> {
	// No title: each step is already a whole sentence that names the product.
	await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: false }, (progress) => {
		const step = createProgress('V2');
		return flashDebugConnection(connection, program.image, (stage, percentage) => progress.report(step(stage, percentage)));
	});
}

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
				// Picked by its drive, as Flash picks it.
				const board = await chooseBoard('Which micro:bit do you want to debug?');
				if (!board) return undefined;
				requireV2(board.version);
				// The drive's unique id is what tells this board's USB device from another's.
				const id = board.uniqueId;
				if (!id) throw new Error(`Could not read the micro:bit's id from ${board.path}.`);
				// Chosen before anything is opened: a universal hex written whole crashes the board.
				const image = hex && imageFor(new TextDecoder().decode(hex), 'V2');
				if (hex && !image) {
					void vscode.window.showErrorMessage(`${PRODUCT}: that hex file has no program for a micro:bit V2.`);
					return undefined;
				}
				const connection = await openWithProgram(
					{
						open: (afterDrive) => openDebugConnection(id, afterDrive),
						close: closeDebugConnection,
						flashUsb,
						flashDrive: (program) => flashHex(program.hex, { expect: { version: 'V2', serialNumber: board.path } }),
						log,
					},
					hex && image ? { hex, image } : undefined
				);
				return connection && { connection, close: () => closeDebugConnection(connection) };
			},
			startWorker: () => startGdbWorker(vscode.Uri.joinPath(context.extensionUri, 'dist', 'gdb-worker-node.js').fsPath),
		},
		// No `boardState`, so the menu offers neither Connect nor Disconnect.
		start: (context) => context.subscriptions.push(createIdleStatusBar()),
	});
}

export function deactivate(): void {}
