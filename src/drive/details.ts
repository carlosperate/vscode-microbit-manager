/**
 * What a micro:bit says about itself in `DETAILS.TXT`, the file DAPLink puts at
 * the root of the drive it mounts.
 */
import type { BoardVersion } from '@microbit/microbit-connection';

/**
 * The board ids DAPLink writes, as the four hex digits they appear as. The same
 * list `@microbit/microbit-connection` validates against, and it grows with each
 * hardware revision, so an id missing from it must fall back to a hex that runs
 * on every board rather than guess at a version.
 */
const BOARDS: Record<string, BoardVersion> = {
	'9900': 'V1',
	'9901': 'V1',
	'9903': 'V2',
	'9904': 'V2',
	'9905': 'V2',
	'9906': 'V2',
};

/** Newer interface builds write the id on a line of its own. */
const BOARD_ID = /^\s*Board ID:\s*([0-9a-f]{4})\b/im;

/** `undefined` for anything unrecognised, including a file that was truncated. */
export function boardVersion(details: string): BoardVersion | undefined {
	// Older interface builds carry the id only as the unique id's first four digits.
	const id = BOARD_ID.exec(details)?.[1] ?? uniqueId(details)?.slice(0, 4);
	return id ? BOARDS[id.toLowerCase()] : undefined;
}

/** The whole unique id, which DAPLink also gives its USB device as the serial number. */
export const uniqueId = (details: string): string | undefined => /^\s*Unique ID:\s*([0-9a-f]+)/im.exec(details)?.[1];

/** How often the drive has cycled since power-up, a clean flash included; DAPLink before 0249 omits it. */
export function remountCount(details: string): number | undefined {
	const count = /^\s*Remount count:\s*(\d+)/im.exec(details)?.[1];
	return count === undefined ? undefined : Number(count);
}
