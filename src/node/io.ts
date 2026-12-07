/** The real filesystem behind the drive search and the copy, and where this machine mounts a drive. */
import { execFile } from 'node:child_process';
import { constants, open, readdir, readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { promisify } from 'node:util';

import { sleep } from '../debug/core';
import type { CopyIo } from '../drive/copy';
import { remountCount, uniqueId } from '../drive/details';
import { DETAILS, driveFile, DriveNotAnswering, type DriveIo, type Machine, type Volume } from '../drive/volume';

const run = promisify(execFile);

/** A healthy drive answers in milliseconds, and one macOS has stopped serving never does. */
export const DRIVE_MS = 5000;

/** A quarter of the slowest copy measured, 1.24 MB in 16 s, so only a drive that stopped answering reaches it. */
export const writeLimitMs = (bytes: number): number => DRIVE_MS + bytes / 20;

/** Node has no `O_SYNC` on Windows before 26.8, and libuv's own value opens the file write-through there. */
const UV_FS_O_SYNC = 0x08000000;

type OpenFlags = Pick<typeof constants, 'O_WRONLY' | 'O_CREAT' | 'O_TRUNC'> & { O_SYNC?: number };

export const syncFlags = (flags: OpenFlags = constants): number =>
	flags.O_WRONLY | flags.O_CREAT | flags.O_TRUNC | (flags.O_SYNC ?? UV_FS_O_SYNC);

export interface SyncedFile {
	write(bytes: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesWritten: number }>;
	sync(): Promise<void>;
	close(): Promise<void>;
}

/**
 * One ordered pass, each write reaching the device before the next starts, as DAPLink drops a
 * sector out of order; `sync()` then returns only once the OS has handed everything over.
 */
export async function writeSynced(
	file: string,
	bytes: Uint8Array,
	openFile: (file: string, flags: number) => Promise<SyncedFile> = open
): Promise<void> {
	const handle = await openFile(file, syncFlags());
	try {
		for (let at = 0; at < bytes.length; ) {
			const { bytesWritten } = await handle.write(bytes, at, bytes.length - at, at);
			if (bytesWritten <= 0) throw new Error(`${file} took no bytes at ${at}`);
			at += bytesWritten;
		}
		await handle.sync();
	} finally {
		await handle.close();
	}
}

/**
 * A read or write past its time limit still holds one of Node's four file threads until the board
 * is replugged, so drive IO goes one at a time and none starts while one is hung: a few more would
 * stall every file read in the extension host. Shared by every `DriveIo`, as the threads are.
 */
let hung = false;
let queue: Promise<unknown> = Promise.resolve();

export function timeLimited<T>(path: string, work: () => Promise<T>, ms = DRIVE_MS): Promise<T> {
	const turn = queue.then(() => withLimit(path, work, ms));
	queue = turn.catch(() => undefined);
	return turn;
}

function withLimit<T>(path: string, work: () => Promise<T>, ms: number): Promise<T> {
	if (hung) return Promise.reject(new DriveNotAnswering(path));
	const reading = work();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			hung = true;
			const ended = () => (hung = false);
			void reading.then(ended, ended);
			reject(new DriveNotAnswering(path));
		}, ms);
	});
	return Promise.race([reading, late]).finally(() => clearTimeout(timer));
}

/**
 * A wedged storage service must not hang Flash forever. Not 10s: a cold
 * PowerShell start on a loaded machine reaches that, and what the user then sees
 * is a refusal to say what is mounted, with a board plugged in.
 */
const VOLUME_QUERY_MS = 20_000;

/**
 * `DriveType=2` is removable, so a network drive is never in the answer and
 * never read from. **Not `Win32_Volume`**, which answers the same question and
 * took over ten seconds on a stock CI runner with nothing blocking it; this
 * class is the quick one.
 */
const VOLUME_QUERY =
	"Get-CimInstance -ClassName Win32_LogicalDisk -Filter 'DriveType=2' | " +
	'Select-Object DeviceID,VolumeName | ConvertTo-Json -Compress';

/**
 * Absolute, because `CreateProcess` searches the calling application's directory
 * and the working directory before the system one. A bare name would let a
 * `powershell.exe` sitting in the open project run instead of the real one.
 */
const POWERSHELL = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;

/** A force unmount took up to 9 s while Spotlight indexed the drive. */
const UNMOUNT_MS = 20_000;

export function createCopyIo(drive: string, note: (message: string) => void): CopyIo {
	const file = (name: string) => driveFile(process.platform, drive, name);
	// Unnoted: a drive mid-cycle cannot be read, and the copy asks again, noting only the last failure.
	const quiet = createDriveIo(() => undefined);
	return {
		details: () =>
			quiet.read(file(DETAILS)).then(
				(text) => ({ id: uniqueId(text), count: remountCount(text) }),
				() => undefined
			),
		write: (name, bytes) => timeLimited(drive, () => writeSynced(file(name), bytes), writeLimitMs(bytes.length)),
		// The root: `E:` alone is that drive's working folder.
		list: () => quiet.list(file('')),
		read: (name) => createDriveIo(note).read(file(name)),
		// Spotlight and fseventsd write to a fresh FAT drive for minutes; `force`, as they refuse a plain one.
		...(process.platform === 'darwin' && {
			unmount: async () => void (await run('/usr/sbin/diskutil', ['unmount', 'force', drive], { timeout: UNMOUNT_MS })),
		}),
		wait: sleep,
		log: note,
	};
}

/** `note` is injected rather than imported, so nothing here reaches for `vscode`. */
export function createDriveIo(note: (message: string) => void): DriveIo {
	/**
	 * The search treats every failed read as "not a board", which is right for the
	 * missing paths that are most of them. A permission or I/O error would vanish
	 * the same way, so it is written down on its way past.
	 */
	const noted = <T>(path: string, work: Promise<T>): Promise<T> =>
		work.catch((error: unknown) => {
			const { code } = (error ?? {}) as { code?: string };
			if (code !== 'ENOENT' && code !== 'ENOTDIR') note(`Could not read ${path}: ${String(error)}`);
			throw error;
		});

	return {
		list: (path) => noted(path, timeLimited(path, () => readdir(path))),
		// latin1 never throws, so a decode cannot hide a board.
		read: (path) => noted(path, timeLimited(path, () => readFile(path, 'latin1'))),
		removableVolumes,
	};
}

async function removableVolumes(): Promise<Volume[]> {
	const { stdout } = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', VOLUME_QUERY], {
		timeout: VOLUME_QUERY_MS,
		windowsHide: true,
	});
	return parseVolumes(stdout);
}

/** One row is a bare object, several an array, none no output at all. */
export function parseVolumes(stdout: string): Volume[] {
	const parsed: unknown = JSON.parse(stdout.trim() || '[]');
	const rows: unknown[] = Array.isArray(parsed) ? parsed : [parsed];

	return rows.flatMap((row) => {
		const { DeviceID, VolumeName } = (row ?? {}) as { DeviceID?: unknown; VolumeName?: unknown };
		// A drive with no letter has nowhere to copy to.
		if (typeof DeviceID !== 'string' || !DeviceID) return [];
		return [{ name: typeof VolumeName === 'string' ? VolumeName : '', path: DeviceID }];
	});
}

export const machine = (): Machine => ({ platform: process.platform, user: username() });

/** Throws where the account has no passwd entry; the shared mount points still work. */
function username(): string {
	try {
		return userInfo().username;
	} catch {
		return process.env.USER ?? process.env.USERNAME ?? '';
	}
}
