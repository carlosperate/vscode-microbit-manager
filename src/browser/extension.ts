/**
 * The web entry point, and the one desktop does not use. A board is reached over
 * WebUSB here, which needs the workbench to bridge a device chooser that only
 * the web workbench registers.
 */
import type { MicrobitManagerApi } from '../../api';
import * as vscode from 'vscode';

import { activateHost } from '../activate';
import { connect, disconnect } from '../commands/board';
import { openTerminal } from '../commands/openTerminal';
import { COMMANDS } from '../config';
import { requireV2 } from '../debug/session';
import { hasSerialSession } from '../serial/eclipse';
import {
	boardAttached,
	boardConnection,
	boardVersion,
	connectBoard as connectUsb,
	createBoard,
	shutdownBoard,
} from '../usb/connection';
import { board, connect as connectBoard, flashHex } from './flash';
import { startGdbWorker } from './gdbHost';

export function activate(context: vscode.ExtensionContext): MicrobitManagerApi {
	const dist = (name: string) => vscode.Uri.joinPath(context.extensionUri, 'dist', name).toString(true);
	return activateHost(context, {
		entry: 'browser',
		commands: {
			[COMMANDS.connect]: connect,
			[COMMANDS.disconnect]: disconnect,
			[COMMANDS.openTerminal]: openTerminal,
		},
		access: { connect: connectBoard, board, flashHex },
		debug: {
			jspiHint: 'Debugging a micro:bit needs WebAssembly JSPI, in Chrome or Edge 137 or later.',
			gdbScript: dist('gdb.js'),
			async openBoard(hex, name) {
				if (!(await connectUsb())) return undefined;
				requireV2(boardVersion());
				if (hex && !(await flashHex(hex, { name }))) return undefined;
				const connection = boardConnection();
				// The manager's own connection, which stays connected after the session.
				return connection && { connection, close: async () => {} };
			},
			startWorker: () => startGdbWorker(dist('gdb-worker-web.js')),
		},
		start: createBoard,
		// A Web Serial terminal holds the board without this extension being connected
		// to it, and the menu has to offer a Disconnect that can say so.
		boardState: () =>
			boardAttached() ? 'connected' : hasSerialSession('webserial') ? 'held-by-terminal' : 'disconnected',
	});
}

/**
 * Awaited by VS Code, which is why the board is handed back here rather than
 * from a subscription: `dispose()` is synchronous and cannot see an asynchronous
 * disconnect through before the worker goes away.
 */
export function deactivate(): Promise<void> {
	return shutdownBoard();
}
