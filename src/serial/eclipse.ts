import * as vscode from 'vscode';

import { SERIAL_MONITOR_EXTENSION } from '../config';
import { loadSerialMonitor } from './provider';
import { SerialSession } from './session';
import type { SerialMonitorApi, SerialPortLike } from './types';

const session = new SerialSession();

export async function openEclipseSerial(port: SerialPortLike, options: SerialOptions, name: string): Promise<void> {
	await session.open(await serialMonitorApi(), port, options, name);
}

async function serialMonitorApi(): Promise<SerialMonitorApi> {
	const extension = vscode.extensions.getExtension(SERIAL_MONITOR_EXTENSION);
	return loadSerialMonitor(
		extension
			? {
					version: String(extension.packageJSON?.version ?? ''),
					activate: () => extension.activate(),
				}
			: undefined
	);
}
