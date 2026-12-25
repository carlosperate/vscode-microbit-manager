import { PRODUCT } from '../config';
import { log } from '../log';
import { openEclipseSerial } from '../serial/eclipse';
import { reportSerialFailure } from '../serial/failure';
import { SERIAL_BAUD_RATE, TransportSerialPort } from '../serial/transport-port';
import { connectBoard, getSerialTransport } from '../usb/connection';
import { MICROBIT_FILTER } from '../usb/connect';

/** Always a port of ours: left to open its own, Eclipse's extension uses Web Serial on the web. */
export async function openTerminal(): Promise<void> {
	try {
		if (!(await connectBoard())) return;

		const transport = getSerialTransport();
		if (!transport) {
			// The board left between connecting and here, and the UI says so; this is the
			// only trace of why no terminal opened.
			log('The micro:bit was gone before a terminal could be opened');
			return;
		}

		const port = new TransportSerialPort(transport, {
			info: { usbVendorId: MICROBIT_FILTER.vendorId, usbProductId: MICROBIT_FILTER.productId },
			disconnected: 'The micro:bit was disconnected.',
		});
		await openEclipseSerial(port, { baudRate: SERIAL_BAUD_RATE }, PRODUCT);
	} catch (error) {
		await reportSerialFailure(error);
	}
}
