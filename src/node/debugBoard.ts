import type { BoardVersion } from '@microbit/microbit-connection';

import { FLASH_METHOD_SETTING, type FlashMethod } from '../config';

/**
 * A desktop session's board with its program on it. USB is opened first, since a session cannot
 * run without it, and the program goes over that connection, which writes only what changed. A
 * copy to the drive writes all of it every time, so it is only what a failed USB flash falls back on.
 */
export interface BoardSteps<Connection, Program> {
	/** `afterDrive` once DAPLink has taken a hex off its drive, when its USB device may be restarting. */
	open(afterDrive: boolean): Promise<Connection>;
	/** Never throws. */
	close(connection: Connection): Promise<void>;
	flashUsb(connection: Connection, program: Program): Promise<void>;
	/** False once the user has been told why. */
	flashDrive(program: Program): Promise<boolean>;
	log(message: string): void;
}

/** Undefined once the user has been told why not. Every exit closes what it opened. */
export async function openWithProgram<Connection, Program>(
	steps: BoardSteps<Connection, Program>,
	program: Program | undefined
): Promise<Connection | undefined> {
	const connection = await steps.open(false);
	if (program === undefined) return connection;
	try {
		await steps.flashUsb(connection, program);
		steps.log('Flashed directly over USB.');
		return connection;
	} catch (error) {
		steps.log(`Flashing over USB failed, so the drive is tried: ${reason(error)}`);
	}
	await steps.close(connection);
	return (await steps.flashDrive(program)) ? steps.open(true) : undefined;
}

export interface FlashSteps<Connection> {
	/** Throws when USB cannot be reached: no USB library, no device with that id, or no access to it. */
	open(uniqueId: string): Promise<Connection>;
	/** Never throws. */
	close(connection: Connection): Promise<void>;
	flashUsb(connection: Connection, image: string, version: BoardVersion): Promise<void>;
	/** False once the user has been told why. */
	flashDrive(): Promise<boolean>;
	/** Tells the user the hex has no program for this board. */
	refuse(version: BoardVersion): void;
	log(message: string): void;
}

/**
 * Flash on the desktop: directly over USB, which writes only what changed, or through the drive
 * when that cannot start or fails, or when `method` says so. `imageFor` gives one board's program,
 * as a universal hex written whole crashes the board. Every exit closes what it opened.
 */
export async function flashDirectlyOrByDrive<Connection>(
	steps: FlashSteps<Connection>,
	board: { version?: BoardVersion; uniqueId?: string },
	imageFor: (version: BoardVersion) => string | undefined,
	method: FlashMethod
): Promise<boolean> {
	const { version, uniqueId } = board;
	const image = version && imageFor(version);
	if (version && !image) {
		steps.refuse(version);
		return false;
	}
	if (method === 'microbitDrive') return byDrive(steps, `${FLASH_METHOD_SETTING} chooses it`);
	if (!version || !image) return byDrive(steps, "the micro:bit's version is unknown");
	if (!uniqueId) return byDrive(steps, "the micro:bit's id is unknown");

	let connection: Connection;
	try {
		connection = await steps.open(uniqueId);
	} catch (error) {
		return byDrive(steps, `direct USB flashing could not start: ${reason(error)}`);
	}
	let failure: string | undefined;
	try {
		await steps.flashUsb(connection, image, version);
	} catch (error) {
		failure = reason(error);
	}
	await steps.close(connection);
	if (failure === undefined) {
		steps.log('Flashed directly over USB.');
		return true;
	}
	return byDrive(steps, `direct USB flashing failed: ${failure}`);
}

function byDrive(steps: FlashSteps<unknown>, why: string): Promise<boolean> {
	steps.log(`Flashing through the MICROBIT USB drive, as ${why}`);
	return steps.flashDrive();
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
