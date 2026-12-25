import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SerialSession } from '../src/serial/session';
import { SERIAL_BAUD_RATE } from '../src/serial/transport-port';
import type { SerialMonitorApi, SerialPortLike } from '../src/serial/types';

function api(): SerialMonitorApi {
	return {
		openSerial: vi.fn(async () => 'handle-1'),
		revealSerial: vi.fn(async () => true),
	};
}

const PORT = {} as SerialPortLike;
const OPTIONS = { baudRate: SERIAL_BAUD_RATE };

let session: SerialSession;
const open = (monitor: SerialMonitorApi) => session.open(monitor, PORT, OPTIONS, 'the board');

beforeEach(() => {
	session = new SerialSession();
});

describe('the handle of the Eclipse terminal', () => {
	it('hands Eclipse the port, its options and the name', async () => {
		const monitor = api();
		await open(monitor);

		expect(monitor.openSerial).toHaveBeenCalledExactlyOnceWith(PORT, OPTIONS, 'the board');
	});

	it('reveals an existing terminal instead of opening a duplicate', async () => {
		const monitor = api();
		await open(monitor);
		await open(monitor);

		expect(monitor.openSerial).toHaveBeenCalledOnce();
		expect(monitor.revealSerial).toHaveBeenCalledWith('handle-1');
	});

	it('reopens after Eclipse says the old handle is stale', async () => {
		const monitor = api();
		vi.mocked(monitor.revealSerial).mockResolvedValueOnce(false);
		vi.mocked(monitor.openSerial).mockResolvedValueOnce('old').mockResolvedValueOnce('new');

		await open(monitor);
		await open(monitor);
		expect(monitor.openSerial).toHaveBeenCalledTimes(2);

		await open(monitor);
		expect(monitor.revealSerial).toHaveBeenLastCalledWith('new');
	});

	it('opens again when next asked, if Eclipse opened nothing', async () => {
		const monitor = api();
		vi.mocked(monitor.openSerial).mockResolvedValueOnce(undefined);

		await open(monitor);
		await open(monitor);
		expect(monitor.openSerial).toHaveBeenCalledTimes(2);
		expect(monitor.revealSerial).not.toHaveBeenCalled();
	});

	/**
	 * A double click on a button reaches here twice before Eclipse has answered
	 * once, and both callers would otherwise see no handle and open a terminal each.
	 */
	it('shares an open in flight, so two requests before Eclipse answers make one terminal', async () => {
		const monitor = api();
		let answer: (handle: string) => void = () => undefined;
		vi.mocked(monitor.openSerial).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));

		const first = open(monitor);
		const second = open(monitor);
		answer('board');
		await Promise.all([first, second]);
		expect(monitor.openSerial).toHaveBeenCalledOnce();

		await open(monitor);
		expect(monitor.revealSerial).toHaveBeenCalledExactlyOnceWith('board');
		expect(monitor.openSerial).toHaveBeenCalledOnce();
	});

	it('lets a failed open be tried again rather than sharing the failure for good', async () => {
		const monitor = api();
		vi.mocked(monitor.openSerial).mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce('later');

		await expect(open(monitor)).rejects.toThrow('busy');
		await open(monitor);
		expect(monitor.openSerial).toHaveBeenCalledTimes(2);
	});
});
