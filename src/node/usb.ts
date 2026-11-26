/**
 * A board for a debug session on the desktop, where the manager otherwise only copies to a drive:
 * node-usb behind this bundle's own `navigator`, opened for the session only. node-usb is a native
 * module, so it is loaded here rather than at activation, which must work on any platform.
 */
import {
	createUSBConnection,
	DeviceSelectionMode,
	type MicrobitUSBConnection,
} from '@microbit/microbit-connection/usb';

import { sleep } from '../debug/core';
import { log } from '../log';
import { describeError } from '../ui/errors';
import { MICROBIT_FILTER } from '../usb/connect';
import { navigator } from './navigator';

/** DAPLink restarts its USB device after a flash through the drive, which takes a moment. */
const DEVICE_WAIT_MS = 20_000;

/** `serialNumber` is the unique id in the board's `DETAILS.TXT`, which DAPLink gives its USB device too. */
export async function openDebugConnection(serialNumber: string): Promise<MicrobitUSBConnection> {
	const { WebUSB } = require('usb') as typeof import('usb');
	const usb = new WebUSB({ allowedDevices: [{ ...MICROBIT_FILTER, serialNumber }] });
	navigator.usb = usb;
	for (const deadline = Date.now() + DEVICE_WAIT_MS; !(await usb.getDevices()).length; ) {
		if (Date.now() > deadline) {
			navigator.usb = undefined;
			throw new Error(
				'The micro:bit did not show up on USB. Unplug it, plug it back in and try again. ' +
					'On Linux, check the udev rule in the README.'
			);
		}
		await sleep(250);
	}
	const connection = createUSBConnection({
		logging: {
			log: (entry) => log(`Debug board: ${String(entry)}`),
			error: (message, error) => log(`Debug board: ${message}: ${String(error)}`),
			event: (entry) => log(`Debug board: ${entry.type}${entry.message ? ` ${entry.message}` : ''}`),
		},
		deviceSelectionMode: DeviceSelectionMode.UseAnyAllowed,
		pauseOnHidden: false,
	});
	try {
		await connection.initialize();
		await connection.connect();
		return connection;
	} catch (error) {
		await closeDebugConnection(connection);
		throw error;
	}
}

/** Never throws, so a failure to let go cannot hide why a session ended. */
export async function closeDebugConnection(connection: MicrobitUSBConnection): Promise<void> {
	try {
		await connection.disconnect();
	} catch (error) {
		log(`Debug board: could not disconnect: ${describeError(error)}`);
	}
	try {
		connection.dispose();
	} catch (error) {
		log(`Debug board: could not let go: ${describeError(error)}`);
	}
	navigator.usb = undefined;
}
