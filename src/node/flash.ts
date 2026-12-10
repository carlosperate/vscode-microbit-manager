/**
 * The board half of the API on the desktop, where there is no chooser and no
 * WebUSB: a board is the drive it mounts, and DAPLink programs the target from
 * whatever hex is copied onto it.
 */
import type { BoardInfo, HexSource } from '../../api';
import * as vscode from 'vscode';

import { PRODUCT } from '../config';
import { copyHex, type CopyOutcome } from '../drive/copy';
import { boardAt, DriveNotAnswering, DrivesNotListed, findBoards, matches, type Board } from '../drive/volume';
import { log } from '../log';
import { flashingTitle } from '../ui/progress';
import { createCopyIo, createDriveIo, machine } from './io';

const driveIo = createDriveIo(log);

/** What `connect()` last found, which is all `board()` has to answer with. */
let attached: Board | undefined;

/**
 * The mount point stands in for a serial number here: it is the only thing that
 * tells two boards apart on this host, and it is what `expect` is checked
 * against. A `DETAILS.TXT` naming a board id we do not know has no version, and
 * saying `V2` there would have a caller build the wrong image, so it says nothing.
 */
export function board(): BoardInfo | undefined {
	return attached?.version ? { version: attached.version, serialNumber: attached.path } : undefined;
}

const NO_BOARD = `${PRODUCT}: no micro:bit found. Plug one in and give it a moment to be ready.`;

const NOT_ANSWERING = `${PRODUCT}: the micro:bit's drive is not answering. Unplug the micro:bit and plug it back in.`;

const NOT_LISTED =
	`${PRODUCT}: Windows did not say which drives are plugged in, so the micro:bit could not be found. ` +
	'It is asked through PowerShell, which may be blocked or slow to start: see the output for why.';

const NOT_THERE = `${PRODUCT}: the micro:bit is not there any more, so the hex was not copied to its drive. Plug it back in and flash again.`;

const WHICH_TO_FLASH = 'Which micro:bit do you want to flash?';

/**
 * A volume search and a read of `DETAILS.TXT`, which is what connecting means
 * here. Every empty answer is explained first, a dismissed pick aside: the
 * caller trusts this, and says nothing of its own.
 */
export async function connect(): Promise<BoardInfo | undefined> {
	const picked = await chooseBoard(WHICH_TO_FLASH);
	// A hex already built goes onto this board fine, so it is a board with
	// something missing rather than a failure to reach one.
	if (picked && !picked.version) {
		void vscode.window.showWarningMessage(
			`${PRODUCT}: found a micro:bit at ${picked.path}, but not whether it is a V1 or a V2. ` +
				'Flashing a hex file still works.'
		);
	}
	return board();
}

/** The drive found, or the one picked between two, `question` heading the pick; told if none. */
export async function chooseBoard(question: string): Promise<Board | undefined> {
	const found = await search();
	if (found?.length === 0) void vscode.window.showWarningMessage(NO_BOARD);
	// Even with none, so `board()` stops naming the last one found.
	return choose(found ?? [], question);
}

/** The board a Flash goes to, `expect` naming the one a hex was built for; told if none. */
export async function boardToFlash(expect?: BoardInfo): Promise<Board | undefined> {
	// Found again every flash, never remembered: a mount point outlives the board
	// that made it, so the next board plugged in inherits the name.
	const found = expect?.serialNumber ? await only(expect.serialNumber) : await search();
	if (!found) return undefined;
	const target = expect ? found.find((board) => matches(board, expect)) : await choose(found, WHICH_TO_FLASH);

	if (!target) {
		if (expect) {
			void vscode.window.showWarningMessage(
				`${PRODUCT}: the micro:bit this was built for is not there any more, so nothing was sent.`
			);
		} else if (found.length === 0) {
			void vscode.window.showWarningMessage(NO_BOARD);
		}
		// Otherwise boards were found and the pick was dismissed, which needs no reply.
		return undefined;
	}
	attached = target;
	return target;
}

/** Read again first: a USB attempt can take half a minute, and a mount point outlives its board. */
export async function copyToDrive(hex: HexSource, target: Board, name?: string): Promise<boolean> {
	const found = await only(target.path);
	if (!found) return false;
	if (!found[0] || found[0].uniqueId !== target.uniqueId) {
		log(`The micro:bit at ${target.path} is not ${target.uniqueId ?? 'the one picked'} any more`);
		void vscode.window.showWarningMessage(NOT_THERE);
		return false;
	}
	// The progress covers the wait as well as the write: the board takes the hex
	// off the drive afterwards, and that is half a minute with nothing on screen.
	return vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: flashingTitle(name) },
		() => send(hex, target)
	);
}

async function send(hex: HexSource, target: Board): Promise<boolean> {
	const bytes = typeof hex === 'string' ? new TextEncoder().encode(hex) : hex;
	const outcome = await copyHex(createCopyIo(target.path, log), bytes, target.uniqueId);
	if (outcome.result === 'taken') {
		log('Flashed through the MICROBIT drive.');
		return true;
	}
	const message = explain(outcome);
	log(message);
	void vscode.window.showErrorMessage(message);
	return false;
}

/** Only the drive rebuilt after the copy says a program was written, so nothing else may say it was. */
function explain(outcome: Exclude<CopyOutcome, { result: 'taken' }>): string {
	switch (outcome.result) {
		case 'refused':
			return `${PRODUCT}: the micro:bit did not accept that file.${outcome.reason ? ` ${outcome.reason}` : ''}`;
		// A drive that does not cycle takes no copy until it does, and a replug cycles it.
		case 'unconfirmed':
			return `${PRODUCT}: could not confirm the micro:bit took that file. Unplug it and plug it back in, then flash again.`;
		case 'no-room':
			return `${PRODUCT}: there is no room left on the micro:bit. Unplug it, plug it back in to clear the drive, and flash again.`;
		case 'not-answering':
			return NOT_ANSWERING;
		case 'not-there':
			return NOT_THERE;
		case 'not-written':
			return `${PRODUCT}: the micro:bit could not be flashed. See the output for why.`;
	}
}

/**
 * Two boards on a machine is a classroom, not an edge case, and the choice is
 * asked every time: flashing each of them in turn is the reason there are two.
 */
async function choose(found: readonly Board[], question: string): Promise<Board | undefined> {
	attached = found.length <= 1 ? found[0] : await pick(found, question);
	return attached;
}

/**
 * The one mount point a board already named, rather than a search: on Windows a
 * search is a PowerShell query, and this runs on the way into every flash.
 */
const only = (path: string): Promise<Board[] | undefined> =>
	answering(async () => {
		const found = await boardAt(driveIo, machine(), path);
		return found ? [found] : [];
	});

async function search(): Promise<Board[] | undefined> {
	const boards = await answering(() => findBoards(driveIo, machine()));
	if (boards) log(`Found ${boards.length} micro:bit drive(s)${boards.length ? `: ${describe(boards)}` : ''}`);
	return boards;
}

/** Undefined once the user has been told why nothing could be looked at; any other failure finds none. */
async function answering(look: () => Promise<Board[]>): Promise<Board[] | undefined> {
	try {
		return await look();
	} catch (error) {
		log(`Could not look for a micro:bit drive: ${String(error)}`);
		if (error instanceof DriveNotAnswering) void vscode.window.showErrorMessage(NOT_ANSWERING);
		else if (error instanceof DrivesNotListed) void vscode.window.showErrorMessage(NOT_LISTED);
		else return [];
		return undefined;
	}
}

const describe = (boards: readonly Board[]) =>
	boards.map((entry) => `${entry.path} (${entry.version ?? 'unknown version'})`).join(', ');

/** The one place the mount point earns its space: it tells two boards apart. */
async function pick(boards: readonly Board[], question: string): Promise<Board | undefined> {
	const picked = await vscode.window.showQuickPick(
		boards.map((entry) => ({
			label: entry.version ? `micro:bit ${entry.version}` : 'micro:bit',
			description: entry.path,
			board: entry,
		})),
		{ title: PRODUCT, placeHolder: question }
	);
	return picked?.board;
}
