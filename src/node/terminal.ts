import * as vscode from 'vscode';

import { reportSerialFailure } from '../serial/failure';
import { SerialMonitorError } from '../serial/provider';

const OPEN_SERIAL_COMMAND = 'serial-monitor.openSerial';

/**
 * Eclipse's own open command, which picks the port and the baud rate itself.
 * Desktop only: on the web the same command asks for a Web Serial port.
 */
export async function openTerminal(): Promise<void> {
	try {
		if (!(await vscode.commands.getCommands(true)).includes(OPEN_SERIAL_COMMAND)) {
			throw new SerialMonitorError('Install or enable the Eclipse Serial Monitor extension.');
		}
		await vscode.commands.executeCommand(OPEN_SERIAL_COMMAND);
	} catch (error) {
		await reportSerialFailure(error);
	}
}
