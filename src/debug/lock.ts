/**
 * One user of the board at a time: a flash, or a debug session from before its own flash until
 * it ends. Two flashes, or two sessions, race for one drive or USB device; a flash under a
 * debugger replaces the program it is stopped in. Serial is left alone, sharing the connection.
 */
import { PRODUCT } from '../config';

type BoardUse = 'flash' | 'debug';

/** Why the board cannot be had, by who has it. */
export const BUSY: Record<BoardUse, string> = {
	flash: `${PRODUCT}: the micro:bit is still being programmed. Wait for that to finish first.`,
	debug: `${PRODUCT}: a debug session is using the micro:bit. Stop debugging first.`,
};

let holder: BoardUse | undefined;

export const debugging = (): boolean => holder === 'debug';

/** The release, or who has the board when it is already in use. */
export function reserveBoard(use: BoardUse): (() => void) | BoardUse {
	if (holder) return holder;
	holder = use;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		holder = undefined;
	};
}
