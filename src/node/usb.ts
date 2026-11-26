/**
 * A board for a debug session on the desktop, where the manager otherwise only copies to a drive:
 * node-usb behind this bundle's own `navigator`, opened for the session only. node-usb is a native
 * module, so it is loaded here rather than at activation, which must work on any platform.
 */
import type { ProgressCallback } from '@microbit/microbit-connection';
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

/** A board whose drive was just read is on USB already. */
const LISTED_MS = 3_000;
/** DAPLink restarts its USB device after a flash through the drive, which takes a moment. */
const AFTER_DRIVE_MS = 20_000;

/** `serialNumber` is the unique id in the board's `DETAILS.TXT`, which DAPLink gives its USB device too. */
export async function openDebugConnection(serialNumber: string, afterDrive = false): Promise<MicrobitUSBConnection> {
	const { WebUSB } = require('usb') as typeof import('usb');
	const usb = new WebUSB({ allowedDevices: [{ ...MICROBIT_FILTER, serialNumber }] });
	navigator.usb = usb;
	for (const deadline = Date.now() + (afterDrive ? AFTER_DRIVE_MS : LISTED_MS); !(await usb.getDevices()).length; ) {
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
		throw new Error(
			`The micro:bit could not be opened over USB (${describeError(error)}). On Linux, check the udev rule in the README.`
		);
	}
}

/** `image` is one board's program, never a universal hex. Only the pages that changed are written. */
export function flashDebugConnection(connection: MicrobitUSBConnection, image: string, progress: ProgressCallback): Promise<void> {
	return connection.flash(() => Promise.resolve(image), { partial: true, progress, minimumProgressIncrement: 0.02 });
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
