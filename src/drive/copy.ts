/**
 * A copy to the MICROBIT drive. DAPLink programs as the sectors arrive, then cycles its drive and
 * raises `DETAILS.TXT`'s `Remount count`, whatever the result; only the drive after that says how
 * the copy went. Reads never put the cycle off, OS writes do, and macOS's go on for minutes.
 */
import { DriveNotAnswering } from './volume';

/** What `DETAILS.TXT` says; firmware before 0249 has no count. */
export interface DriveState {
	id?: string;
	count?: number;
}

export interface CopyIo {
	/** Undefined while it cannot be read, as for a drive mid-cycle. */
	details(): Promise<DriveState | undefined>;
	/** The whole file in one synced pass; `DriveNotAnswering` past its time limit. */
	write(name: string, bytes: Uint8Array): Promise<void>;
	list(): Promise<string[]>;
	read(name: string): Promise<string>;
	/** Where the OS goes on writing to a drive after a copy, which DAPLink waits out. */
	unmount?(): Promise<void>;
	wait(ms: number): Promise<void>;
	log(message: string): void;
}

export type CopyOutcome =
	| { result: 'taken' }
	| { result: 'refused'; reason: string | undefined }
	| { result: 'unconfirmed' }
	| { result: 'no-room' }
	| { result: 'not-answering' }
	| { result: 'not-there' }
	| { result: 'not-written' };

export const TARGET = 'microbit.hex';

/** Written by DAPLink onto the rebuilt drive when it would not program the hex. */
const FAIL = 'FAIL.TXT';

/** A drive mid-cycle is gone for up to 7 s, and one closing an incomplete copy for 20. */
export const READY_MS = 30_000;

/** DAPLink cycles 1 to 8 s after the OS stops writing; a minute without it is a drive stuck. */
export const CYCLE_MS = 60_000;

const POLL_MS = 250;

const LIST_TRIES = 5;
const LIST_RETRY_MS = 500;

/** `board` is the unique id of the micro:bit picked, which another at the same path must not get. */
export async function copyHex(io: CopyIo, bytes: Uint8Array, board?: string): Promise<CopyOutcome> {
	let before = await answering(io);
	if (!before) {
		io.log("The micro:bit's drive did not answer, so nothing was copied");
		return { result: 'not-answering' };
	}
	if (board && before.id !== board) {
		io.log(`The drive now holds ${before.id ?? 'a micro:bit with no id'}, not ${board}, so nothing was copied`);
		return { result: 'not-there' };
	}
	const listed = await listing(io);
	if ('error' in listed) return failed(io, 'list the drive', listed.error);
	// DAPLink drops a copy made before the last one's cycle, and still raises the count after.
	if (listed.names.some(isHex)) {
		io.log('A hex from an earlier copy is still on the drive, so the micro:bit takes that first');
		before = await cycled(io, before);
		if (!before) return unconfirmed(io);
	}
	let gap = false;
	try {
		await io.write(TARGET, bytes);
		io.log(`Wrote ${TARGET}, waiting for the micro:bit to take it`);
	} catch (error) {
		if (error instanceof DriveNotAnswering) return failed(io, `copy ${TARGET}`, error);
		// A drive already cycling may have taken the whole copy.
		const now = await io.details();
		if (now && !isBack(before, now, false)) return failed(io, `copy ${TARGET}`, error);
		io.log(`The copy failed as the drive cycled, so it may have worked: ${String(error)}`);
		gap = !now;
	}
	const after = await cycled(io, before, gap);
	if (!after) return unconfirmed(io);
	io.log(`The micro:bit cycled its drive (remount count ${after.count ?? 'not given'})`);
	return look(io);
}

/** A drive mid-cycle is briefly gone, so a copy straight after another waits for it. */
async function answering(io: CopyIo): Promise<DriveState | undefined> {
	const until = Date.now() + READY_MS;
	for (;;) {
		const state = await io.details();
		if (state || Date.now() >= until) return state;
		await io.wait(POLL_MS);
	}
}

/** Any hex but macOS's `._` files: Finder, Explorer or `cp` may have left one mid-cycle. */
const isHex = (name: string) => /^[^.].*\.hex$/i.test(name);

/** A board that wrote a count must show a higher one; without, the drive answering again after not. */
const isBack = (before: DriveState, now: DriveState, gap: boolean) =>
	now.id === before.id && (before.count !== undefined ? now.count !== undefined && now.count > before.count : gap);

/**
 * Waits for the drive to cycle, `gap` if it was already seen gone. The unmount waits for a read
 * still showing the old state: a drive already cycling would lose its fresh mount, and a busy
 * drive that does not answer is only asked again.
 */
async function cycled(io: CopyIo, before: DriveState, gap = false): Promise<DriveState | undefined> {
	const until = Date.now() + CYCLE_MS;
	let unmount = !!io.unmount;
	while (Date.now() < until) {
		const now = await io.details();
		if (!now) gap = true;
		else if (now.id === before.id) {
			if (isBack(before, now, gap)) return now;
			if (unmount) {
				unmount = false;
				await io.unmount?.().then(
					() => io.log('Unmounted the drive, so the OS stops writing to it'),
					(error: unknown) => io.log(`Could not unmount the drive, so waiting for it as it is: ${String(error)}`)
				);
			}
		}
		await io.wait(POLL_MS);
	}
	return undefined;
}

/** Tried again quietly, as macOS can refuse a freshly remounted drive for a moment. */
async function listing(io: CopyIo): Promise<{ names: string[] } | { error: unknown }> {
	for (let attempt = 1; ; attempt += 1) {
		try {
			return { names: await io.list() };
		} catch (error) {
			if (error instanceof DriveNotAnswering || attempt === LIST_TRIES) return { error };
			await io.wait(LIST_RETRY_MS);
		}
	}
}

function failed(io: CopyIo, what: string, error: unknown): CopyOutcome {
	io.log(`Could not ${what}: ${String(error)}`);
	if (error instanceof DriveNotAnswering) return { result: 'not-answering' };
	if (/ENOSPC|no space left/i.test(String(error))) return { result: 'no-room' };
	return { result: 'not-written' };
}

function unconfirmed(io: CopyIo): CopyOutcome {
	io.log(`The micro:bit did not cycle its drive within ${CYCLE_MS / 1000} s`);
	return { result: 'unconfirmed' };
}

/** One listing, then `FAIL.TXT` only when listed: a failed read must not pass for a happy board. */
async function look(io: CopyIo): Promise<CopyOutcome> {
	const listed = await listing(io);
	if ('error' in listed) {
		if (listed.error instanceof DriveNotAnswering) return { result: 'not-answering' };
		io.log(`Could not list the drive once it was back: ${String(listed.error)}`);
		return { result: 'unconfirmed' };
	}
	const { names } = listed;
	// A drive DAPLink rebuilt holds no hex.
	if (names.some(isHex)) {
		io.log('A hex is still on the drive after it cycled');
		return { result: 'unconfirmed' };
	}
	if (!names.includes(FAIL)) return { result: 'taken' };
	const text = await io.read(FAIL).catch(() => '');
	// `error:` is the line worth repeating; the rest is DAPLink's own taxonomy.
	const reason = (/^error:\s*(.+)$/im.exec(text)?.[1] ?? text).trim();
	return { result: 'refused', reason: reason || undefined };
}
