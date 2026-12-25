import type { SerialMonitorApi, SerialPortLike } from './types';

/**
 * Owns the opaque handle Eclipse returns for the board's terminal, without
 * reaching into its terminal map. An open in flight is shared, so two clicks
 * before Eclipse answers still make one terminal.
 */
export class SerialSession {
	private handle: string | undefined;
	private opening: Promise<void> | undefined;

	public open(api: SerialMonitorApi, port: SerialPortLike, options: SerialOptions, name: string): Promise<void> {
		this.opening ??= this.revealOrOpen(api, port, options, name).finally(() => (this.opening = undefined));
		return this.opening;
	}

	private async revealOrOpen(
		api: SerialMonitorApi,
		port: SerialPortLike,
		options: SerialOptions,
		name: string
	): Promise<void> {
		if (this.handle !== undefined && (await api.revealSerial(this.handle))) return;
		this.handle = await api.openSerial(port, options, name);
	}
}
