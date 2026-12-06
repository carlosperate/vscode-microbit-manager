/**
 * A board over USB on the desktop, for a Flash or a debug session: node-usb behind this bundle's
 * own `navigator`, opened for that long only. node-usb is a native module, so it is loaded here
 * rather than at activation, which must work on any platform.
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
import { type ConfigurableDevice, skipActiveConfiguration } from './usbDevice';
import { explainLoadFailure } from './usbLibrary';

/** A board whose drive was just read is on USB already. */
const LISTED_MS = 3_000;
/** DAPLink restarts its USB device after a flash through the drive, which takes a moment. */
const AFTER_DRIVE_MS = 20_000;

function loadWebUSB(): typeof import('usb').WebUSB {
	try {
		return (require('usb') as typeof import('usb')).WebUSB;
	} catch (error) {
		throw new Error(explainLoadFailure(error, process.platform));
	}
}

/** `serialNumber` is the unique id in the board's `DETAILS.TXT`, which DAPLink gives its USB device too. */
export async function openUsbConnection(serialNumber: string, afterDrive = false): Promise<MicrobitUSBConnection> {
	const WebUSB = loadWebUSB();
	const usb = new WebUSB({ allowedDevices: [{ ...MICROBIT_FILTER, serialNumber }] });
	let devices: USBDevice[];
	for (const deadline = Date.now() + (afterDrive ? AFTER_DRIVE_MS : LISTED_MS); !(devices = await usb.getDevices()).length; ) {
		if (Date.now() > deadline) {
			throw new Error(
				'The micro:bit did not show up on USB. Unplug it, plug it back in and try again. ' +
					'On Linux, check the udev rule in the README.'
			);
		}
		await sleep(250);
	}
	skipActiveConfiguration(Object.getPrototypeOf(devices[0]) as ConfigurableDevice);
	// Only now, so a failure above leaves nothing set; `closeUsbConnection` clears it after.
	navigator.usb = usb;
	const connection = createUSBConnection({
		logging: {
			log: (entry) => log(`USB:${String(entry)}`),
			error: (message, error) => log(`USB:${message}: ${String(error)}`),
			event: (entry) => log(`USB:${entry.type}${entry.message ? ` ${entry.message}` : ''}`),
		},
		deviceSelectionMode: DeviceSelectionMode.UseAnyAllowed,
		pauseOnHidden: false,
	});
	try {
		await connection.initialize();
		await connection.connect();
		return connection;
	} catch (error) {
		await closeUsbConnection(connection);
		throw new Error(
			`The micro:bit could not be opened over USB (${describeError(error)}). On Linux, check the udev rule in the README.`
		);
	}
}

/** `image` is one board's program, never a universal hex. Only the pages that changed are written. */
export function flashUsbConnection(connection: MicrobitUSBConnection, image: string, progress: ProgressCallback): Promise<void> {
	return connection.flash(() => Promise.resolve(image), { partial: true, progress, minimumProgressIncrement: 0.02 });
}

/** Never throws, so a failure to let go cannot hide why a Flash or a session ended. */
export async function closeUsbConnection(connection: MicrobitUSBConnection): Promise<void> {
	try {
		await connection.disconnect();
	} catch (error) {
		log(`USB:could not disconnect: ${describeError(error)}`);
	}
	try {
		connection.dispose();
	} catch (error) {
		log(`USB:could not let go: ${describeError(error)}`);
	}
	navigator.usb = undefined;
}
