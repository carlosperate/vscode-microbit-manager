/**
 * The desktop entry point, and the one the web does not use. There is no device
 * chooser here: the workbench command that bridges it is registered only by the
 * web workbench, so a board is picked by the drive it mounts, then reached over
 * node-usb or through that drive.
 */
import type { FlashOptions, HexSource, MicrobitManagerApi } from '../../api';
import type { BoardVersion } from '@microbit/microbit-connection';
import type { MicrobitUSBConnection } from '@microbit/microbit-connection/usb';
import * as vscode from 'vscode';

import { activateHost } from '../activate';
import { pairingIsNotNeeded } from '../commands/board';
import { flashMethod } from '../commands/flashMethodSetting';
import { COMMANDS, PRODUCT } from '../config';
import { requireV2 } from '../debug/session';
import { imageFor, isIntelHex } from '../hex/universal';
import { log } from '../log';
import { NOT_A_HEX, noProgramFor } from '../ui/errors';
import { flashDirectlyOrByDrive, openWithProgram } from './debugBoard';
import { board, boardToFlash, chooseBoard, connect, copyToDrive } from './flash';
import { startGdbWorker } from './gdbHost';
import { openTerminal } from './terminal';
import { closeUsbConnection, flashUsbConnection, openUsbConnection } from './usb';
import { createProgress, flashingLine } from '../ui/progress';
import { createIdleStatusBar } from '../ui/statusbar';

async function flashUsb(connection: MicrobitUSBConnection, image: string, version: BoardVersion, name?: string): Promise<void> {
	// No title: each step is already a whole sentence that names the product.
	await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: false }, (progress) => {
		const step = createProgress(version, name);
		return flashUsbConnection(connection, image, (stage, percentage) => progress.report(step(stage, percentage)));
	});
}

function refuse(version: BoardVersion): void {
	log(noProgramFor(version));
	void vscode.window.showErrorMessage(`${PRODUCT}: ${noProgramFor(version)}`);
}

function refuseNotHex(text: string, name: string | undefined): boolean {
	if (isIntelHex(text)) return false;
	log(`Not sent: ${name ?? 'the file'} is not Intel hex`);
	void vscode.window.showErrorMessage(`${PRODUCT}: ${NOT_A_HEX}`);
	return true;
}

async function flashBoard(hex: HexSource, options?: FlashOptions): Promise<boolean> {
	const name = options?.name;
	const text = typeof hex === 'string' ? hex : new TextDecoder().decode(hex);
	if (refuseNotHex(text, name)) return false;
	const target = await boardToFlash(options?.expect);
	if (!target) return false;
	log(flashingLine(hex, name, target.version));
	return flashDirectlyOrByDrive(
		{
			open: openUsbConnection,
			close: closeUsbConnection,
			flashUsb: (connection, image, version) => flashUsb(connection, image, version, name),
			flashDrive: () => copyToDrive(hex, target, name),
			refuse,
			log,
		},
		target,
		(version) => imageFor(text, version),
		flashMethod()
	);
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
		access: { connect, board, flashHex: flashBoard },
		debug: {
			jspiHint: 'Debugging a micro:bit needs VS Code 1.103 or later.',
			async openBoard(hex, name) {
				const text = hex && new TextDecoder().decode(hex);
				if (text && refuseNotHex(text, name)) return undefined;
				// Picked by its drive, as Flash picks it.
				const board = await chooseBoard('Which micro:bit do you want to debug?');
				if (!board) return undefined;
				requireV2(board.version);
				// The drive's unique id is what tells this board's USB device from another's.
				const id = board.uniqueId;
				if (!id) throw new Error(`Could not read the micro:bit's id from ${board.path}.`);
				if (hex) log(flashingLine(hex, name, 'V2'));
				// Chosen before anything is opened: a universal hex written whole crashes the board.
				const image = text && imageFor(text, 'V2');
				if (hex && !image) {
					refuse('V2');
					return undefined;
				}
				const connection = await openWithProgram(
					{
						open: (afterDrive) => openUsbConnection(id, afterDrive),
						close: closeUsbConnection,
						flashUsb: (connection, program) => flashUsb(connection, program.image, 'V2', name),
						// Through the drive only: the session's own USB connection has just failed.
						flashDrive: (program) => copyToDrive(program.hex, board, name),
						log,
					},
					hex && image ? { hex, image } : undefined
				);
				return connection && { connection, close: () => closeUsbConnection(connection) };
			},
			startWorker: () => startGdbWorker(vscode.Uri.joinPath(context.extensionUri, 'dist', 'gdb-worker-node.js').fsPath),
		},
		flashMethod,
		// No `boardState`, so the menu offers neither Connect nor Disconnect.
		start: (context) => context.subscriptions.push(createIdleStatusBar()),
	});
}

export function deactivate(): void {}
