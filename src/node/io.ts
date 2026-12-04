/** The real filesystem behind the drive search, and where this machine mounts one. */
import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { promisify } from 'node:util';

import { DriveNotAnswering, type DriveIo, type Machine, type Volume } from '../drive/volume';

const run = promisify(execFile);

/** A healthy drive answers in milliseconds, and one macOS has stopped serving never does. */
export const DRIVE_MS = 5000;

/**
 * A read past its time limit still holds one of Node's four file threads until the board is
 * replugged, so drive reads go one at a time and none starts while one is hung: a few more would
 * stall every file read in the extension host. Shared by every `DriveIo`, as the threads are.
 */
let hung = false;
let queue: Promise<unknown> = Promise.resolve();

export function timeLimited<T>(path: string, work: () => Promise<T>): Promise<T> {
	const turn = queue.then(() => withLimit(path, work));
	queue = turn.catch(() => undefined);
	return turn;
}

function withLimit<T>(path: string, work: () => Promise<T>): Promise<T> {
	if (hung) return Promise.reject(new DriveNotAnswering(path));
	const reading = work();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			hung = true;
			const ended = () => (hung = false);
			void reading.then(ended, ended);
			reject(new DriveNotAnswering(path));
		}, DRIVE_MS);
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
