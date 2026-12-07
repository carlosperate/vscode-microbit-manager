/**
 * The copy to a MICROBIT drive, against fake IO and timers: what is asked of the drive, and when.
 * Only DAPLink cycling its drive, its `Remount count` risen, says a copy was taken or refused.
 */
import { constants, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sleep } from '../src/debug/core';
import { copyHex, CYCLE_MS, READY_MS, TARGET, type CopyIo, type DriveState } from '../src/drive/copy';
import { DriveNotAnswering } from '../src/drive/volume';
import { syncFlags, writeLimitMs, writeSynced, type SyncedFile } from '../src/node/io';

const HEX = new TextEncoder().encode(':00000001FF\n');

const OLD: DriveState = { id: 'a', count: 3 };
const NEW: DriveState = { id: 'a', count: 4 };
const GONE = undefined;
const REFUSED = new Error('EPERM: operation not permitted, scandir');

/** IO answering `DETAILS.TXT` and listings from lists, each last answer repeating, every call recorded. */
function fakeCopy(
	options: {
		details?: (DriveState | undefined)[];
		lists?: (string[] | Error)[];
		write?: () => Promise<void>;
		fail?: string;
		unmount?: true | Error;
	} = {}
) {
	const calls: string[] = [];
	const details = [...(options.details ?? [OLD, OLD, NEW])];
	const lists = [...(options.lists ?? [['DETAILS.TXT', 'MICROBIT.HTM']])];
	const next = <T>(answers: T[]): T => (answers.length > 1 ? answers.shift()! : answers[0]!);
	const io: CopyIo = {
		details: async () => {
			const state = next(details);
			calls.push(state ? `details ${state.id === 'a' ? '' : `${state.id} `}${state.count ?? 'none'}` : 'details -');
			return state;
		},
		write: async (name) => {
			calls.push(`write ${name}`);
			await options.write?.();
		},
		list: async () => {
			calls.push('list');
			const names = next(lists);
			if (names instanceof Error) throw names;
			return names;
		},
		read: async (name) => {
			calls.push(`read ${name}`);
			return options.fail ?? '';
		},
		...(options.unmount && {
			unmount: async () => {
				calls.push('unmount');
				if (options.unmount instanceof Error) throw options.unmount;
			},
		}),
		wait: sleep,
		log: (message) => calls.push(`log: ${message}`),
	};
	return { io, calls };
}

const driveCalls = (calls: string[]) => calls.filter((call) => !call.startsWith('log:'));

async function copy(io: CopyIo, board?: string) {
	const copying = copyHex(io, HEX, board);
	await vi.runAllTimersAsync();
	return copying;
}

describe('copying a hex to the drive', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('reads the count, writes once, waits for it to rise, then lists once', async () => {
		const { io, calls } = fakeCopy({ details: [OLD, OLD, OLD, NEW] });
		expect(await copy(io)).toEqual({ result: 'taken' });
		expect(driveCalls(calls)).toEqual(['details 3', 'list', `write ${TARGET}`, 'details 3', 'details 3', 'details 4', 'list']);
	});

	/** macOS's own writes to the drive put DAPLink's cycle off for minutes, and an unmount ends them. */
	it('unmounts at the first read still showing the old count, once', async () => {
		const { io, calls } = fakeCopy({ details: [OLD, OLD, GONE, OLD, GONE, NEW], unmount: true });
		expect(await copy(io)).toEqual({ result: 'taken' });
		expect(driveCalls(calls)).toEqual([
			'details 3',
			'list',
			`write ${TARGET}`,
			'details 3',
			'unmount',
			'details -',
			'details 3',
			'details -',
			'details 4',
			'list',
		]);
	});

	/** It would unmount the drive DAPLink just brought back, which then never returns. */
	it('never unmounts a drive already cycling', async () => {
		const { io, calls } = fakeCopy({ details: [OLD, GONE, GONE, NEW], unmount: true });
		expect(await copy(io)).toEqual({ result: 'taken' });
		expect(calls).not.toContain('unmount');
	});

	it('unmounts once a busy drive that did not answer shows the old count', async () => {
		const { io, calls } = fakeCopy({ details: [OLD, GONE, OLD, NEW], unmount: true });
		expect(await copy(io)).toEqual({ result: 'taken' });
		expect(driveCalls(calls).slice(3)).toEqual(['details -', 'details 3', 'unmount', 'details 4', 'list']);
	});

	it('keeps waiting when the unmount is refused, as the drive may cycle anyway', async () => {
		const { io, calls } = fakeCopy({ details: [OLD, OLD, NEW], unmount: new Error('dissented by mds_stores') });
		expect(await copy(io)).toEqual({ result: 'taken' });
		expect(calls).toContain('log: Could not unmount the drive, so waiting for it as it is: Error: dissented by mds_stores');
	});

	/** The case a copy that only waits for the hex to go misses: a text file renamed `.hex`. */
	it("reports DAPLink's reason from FAIL.TXT", async () => {
		const fail = 'error: The hex file cannot be decoded. Checksum calculation failure occurred.\ntype: user\n';
		const { io, calls } = fakeCopy({ lists: [['DETAILS.TXT'], ['DETAILS.TXT', 'FAIL.TXT']], fail });
		expect(await copy(io)).toEqual({
			result: 'refused',
			reason: 'The hex file cannot be decoded. Checksum calculation failure occurred.',
		});
		expect(driveCalls(calls).slice(-2)).toEqual(['list', 'read FAIL.TXT']);
	});

	it('says it could not confirm when the count does not rise within a minute', async () => {
		const { io, calls } = fakeCopy({ details: [OLD] });
		const copying = copyHex(io, HEX);
		await vi.advanceTimersByTimeAsync(CYCLE_MS - 1000);
		expect(driveCalls(calls)).not.toContain('details 4');
		await vi.runAllTimersAsync();
		expect(await copying).toEqual({ result: 'unconfirmed' });
		expect(calls.filter((call) => call === 'list')).toHaveLength(1);
	});

	/** DAPLink drops a copy made before the last one's cycle, yet the count rises once it cycles. */
	it("lets an earlier copy's hex still on the drive go first", async () => {
		const { io, calls } = fakeCopy({
			details: [OLD, OLD, NEW, NEW, { id: 'a', count: 5 }],
			lists: [['DETAILS.TXT', 'MICROBIT.HEX', '._MICROBIT.HEX'], ['DETAILS.TXT']],
		});
		expect(await copy(io)).toEqual({ result: 'taken' });
		expect(driveCalls(calls)).toEqual([
			'details 3',
			'list',
			'details 3',
			'details 4',
			`write ${TARGET}`,
			'details 4',
			'details 5',
			'list',
		]);
	});

	it("takes macOS's own files for nothing pending", async () => {
		const { io, calls } = fakeCopy({ lists: [['DETAILS.TXT', '._microbit.hex', '.fseventsd']] });
		expect(await copy(io)).toEqual({ result: 'taken' });
		expect(driveCalls(calls).slice(0, 3)).toEqual(['details 3', 'list', `write ${TARGET}`]);
	});

	it('says it could not confirm when an earlier copy never cycles, writing nothing', async () => {
		const { io, calls } = fakeCopy({ details: [OLD], lists: [['DETAILS.TXT', 'microbit.hex']] });
		expect(await copy(io)).toEqual({ result: 'unconfirmed' });
		expect(calls).not.toContain(`write ${TARGET}`);
	});

	it('waits for a drive mid-cycle to answer before writing', async () => {
		const { io, calls } = fakeCopy({ details: [GONE, GONE, OLD, OLD, NEW] });
		expect(await copy(io)).toEqual({ result: 'taken' });
		expect(driveCalls(calls).slice(0, 5)).toEqual(['details -', 'details -', 'details 3', 'list', `write ${TARGET}`]);
	});

	it('writes nothing to a drive that does not answer for half a minute', async () => {
		const { io, calls } = fakeCopy({ details: [GONE] });
		const copying = copyHex(io, HEX);
		await vi.advanceTimersByTimeAsync(READY_MS - 1000);
		expect(calls).not.toContain('log: The micro:bit\'s drive did not answer, so nothing was copied');
		await vi.runAllTimersAsync();
		expect(await copying).toEqual({ result: 'not-answering' });
		expect(calls).not.toContain(`write ${TARGET}`);
	});

	/** DAPLink before 0249 writes no count, so the drive going and coming back is the cycle. */
	it.each([[undefined], [true as const]])(
		'without a count, takes the drive answering again after not as the cycle (unmount %s)',
		async (unmount) => {
			const { io } = fakeCopy({ details: [{ id: 'a' }, { id: 'a' }, GONE, { id: 'a' }], unmount });
			expect(await copy(io)).toEqual({ result: 'taken' });
		}
	);

	it('without a count, never takes a drive that stayed as the cycle', async () => {
		const { io } = fakeCopy({ details: [{ id: 'a' }] });
		expect(await copy(io)).toEqual({ result: 'unconfirmed' });
	});

	it('copies nothing when another board answers at the path of the one picked', async () => {
		const { io, calls } = fakeCopy({ details: [{ id: 'b', count: 1 }] });
		expect(await copy(io, 'a')).toEqual({ result: 'not-there' });
		expect(driveCalls(calls)).toEqual(['details b 1']);
	});

	it('copies to the board picked', async () => {
		const { io } = fakeCopy();
		expect(await copy(io, 'a')).toEqual({ result: 'taken' });
	});

	/** A pending copy missed would be taken in place of this one, and the count would still rise. */
	it.each([
		['a drive that never lists', new Error('EIO: i/o error, scandir'), 'not-written', 5],
		['a drive that stopped answering', new DriveNotAnswering('/Volumes/MICROBIT'), 'not-answering', 1],
	])('writes nothing to %s', async (_name, error, result, lists) => {
		const { io, calls } = fakeCopy({ lists: [error] });
		expect(await copy(io)).toEqual({ result });
		expect(calls).not.toContain(`write ${TARGET}`);
		expect(calls.filter((call) => call === 'list')).toHaveLength(lists);
	});

	it('lists again before the write while the drive refuses a moment', async () => {
		const { io, calls } = fakeCopy({ lists: [REFUSED, ['DETAILS.TXT']] });
		expect(await copy(io)).toEqual({ result: 'taken' });
		expect(driveCalls(calls).slice(0, 4)).toEqual(['details 3', 'list', 'list', `write ${TARGET}`]);
	});

	/** Only a higher count says DAPLink cycled; a read without one is a drive not yet whole. */
	it('needs a higher count from a board that wrote one, whatever a later read lacks', async () => {
		const { io } = fakeCopy({ details: [OLD, OLD, GONE, { id: 'a' }] });
		expect(await copy(io)).toEqual({ result: 'unconfirmed' });
	});

	it('says it could not confirm a hex still listed once the drive cycled', async () => {
		const { io, calls } = fakeCopy({ lists: [['DETAILS.TXT'], ['DETAILS.TXT', 'MICROBIT.HEX', 'FAIL.TXT']] });
		expect(await copy(io)).toEqual({ result: 'unconfirmed' });
		expect(calls).not.toContain('read FAIL.TXT');
	});

	/** Lost, the gap would leave no sign of the cycle, and macOS would unmount the drive just back. */
	it('without a count, starts the wait from the drive seen gone at a failed write', async () => {
		const { io, calls } = fakeCopy({
			details: [{ id: 'a' }, GONE, { id: 'a' }],
			write: () => Promise.reject(new Error('EIO: i/o error, close')),
			unmount: true,
		});
		expect(await copy(io)).toEqual({ result: 'taken' });
		expect(calls).not.toContain('unmount');
	});

	it('never takes another board at the same path for this one', async () => {
		const { io, calls } = fakeCopy({ details: [OLD, OLD, { id: 'b', count: 9 }], unmount: true });
		expect(await copy(io)).toEqual({ result: 'unconfirmed' });
		expect(calls.filter((call) => call === 'unmount')).toHaveLength(1);
	});

	it.each([
		['a full drive', new Error('ENOSPC: no space left on device, write'), 'no-room'],
		['anything else', new Error('EACCES: permission denied, open'), 'not-written'],
	])('stops at once on %s while the drive still shows the old count', async (_name, error, result) => {
		const { io, calls } = fakeCopy({ details: [OLD], write: () => Promise.reject(error) });
		expect(await copy(io)).toEqual({ result });
		expect(driveCalls(calls)).toEqual(['details 3', 'list', `write ${TARGET}`, 'details 3']);
	});

	it('stops at once on a write that hung, asking the drive nothing more', async () => {
		const { io, calls } = fakeCopy({ write: () => Promise.reject(new DriveNotAnswering('/Volumes/MICROBIT')) });
		expect(await copy(io)).toEqual({ result: 'not-answering' });
		expect(driveCalls(calls)).toEqual(['details 3', 'list', `write ${TARGET}`]);
	});

	/** DAPLink can take the whole file and cycle before the OS has finished with it. */
	it('waits on a write that failed as the drive cycled', async () => {
		const { io } = fakeCopy({
			details: [OLD, GONE, GONE, NEW],
			write: () => Promise.reject(new Error('EIO: i/o error, close')),
		});
		expect(await copy(io)).toEqual({ result: 'taken' });
	});

	it('lists again while a remounted drive refuses for a moment, saying nothing of it', async () => {
		const { io, calls } = fakeCopy({ lists: [['DETAILS.TXT'], REFUSED, REFUSED, ['DETAILS.TXT']] });
		expect(await copy(io)).toEqual({ result: 'taken' });
		expect(calls.filter((call) => call === 'list')).toHaveLength(4);
		expect(calls.filter((call) => call.startsWith('log: Could not list'))).toEqual([]);
	});

	it('gives up on a drive that never lists once back, noting only the last failure', async () => {
		const { io, calls } = fakeCopy({ lists: [['DETAILS.TXT'], new Error('EIO')] });
		expect(await copy(io)).toEqual({ result: 'unconfirmed' });
		expect(calls.filter((call) => call === 'list')).toHaveLength(6);
		expect(calls.filter((call) => call.startsWith('log: Could not list'))).toHaveLength(1);
	});

	it('says a drive that stops answering once back is not answering, without listing again', async () => {
		const { io, calls } = fakeCopy({ lists: [['DETAILS.TXT'], new DriveNotAnswering('/Volumes/MICROBIT')] });
		expect(await copy(io)).toEqual({ result: 'not-answering' });
		expect(calls.filter((call) => call === 'list')).toHaveLength(2);
	});
});

describe('the synced write', () => {
	/** A file that records each call, writing at most `chunk` bytes a time. */
	function fakeFile(chunk: number, fail?: 'write' | 'sync') {
		const calls: string[] = [];
		const file: SyncedFile = {
			async write(_bytes, offset, length) {
				calls.push(`write ${offset} ${length}`);
				if (fail === 'write') throw new Error('EIO');
				return { bytesWritten: Math.min(chunk, length) };
			},
			async sync() {
				calls.push('sync');
				if (fail === 'sync') throw new Error('EIO');
			},
			async close() {
				calls.push('close');
			},
		};
		const opened: number[] = [];
		const openFile = async (_path: string, flags: number) => (opened.push(flags), file);
		return { calls, opened, openFile };
	}

	it('opens once with O_SYNC, writes in order until done, syncs, then closes', async () => {
		const { calls, opened, openFile } = fakeFile(5);
		await writeSynced('/Volumes/MICROBIT/microbit.hex', HEX, openFile);
		expect(opened).toEqual([syncFlags()]);
		expect(calls).toEqual(['write 0 12', 'write 5 7', 'write 10 2', 'sync', 'close']);
	});

	it.each(['write', 'sync'] as const)('closes the file when its %s fails', async (fail) => {
		const { calls, openFile } = fakeFile(100, fail);
		await expect(writeSynced('/Volumes/MICROBIT/microbit.hex', HEX, openFile)).rejects.toThrow('EIO');
		expect(calls[calls.length - 1]).toBe('close');
	});

	it('asks for write-through on every platform, by number where Node has no O_SYNC', () => {
		const { O_WRONLY, O_CREAT, O_TRUNC } = constants;
		expect(syncFlags({ O_WRONLY, O_CREAT, O_TRUNC, O_SYNC: 0x101000 })).toBe(O_WRONLY | O_CREAT | O_TRUNC | 0x101000);
		expect(syncFlags({ O_WRONLY, O_CREAT, O_TRUNC })).toBe(O_WRONLY | O_CREAT | O_TRUNC | 0x08000000);
	});

	/** CI's Windows jobs are the check that libuv takes the number rather than failing with EINVAL. */
	it("writes a real file with this platform's flags, and Windows' by number", async () => {
		const folder = await mkdtemp(path.join(tmpdir(), 'mbmgr-sync-'));
		try {
			const file = path.join(folder, TARGET);
			await writeSynced(file, HEX);
			expect(new Uint8Array(await readFile(file))).toEqual(HEX);
			// Again without O_SYNC, as VS Code's Node may lack it where the test's has it.
			if (process.platform === 'win32') {
				const { O_WRONLY, O_CREAT, O_TRUNC } = constants;
				await writeSynced(file, HEX, (name) => open(name, syncFlags({ O_WRONLY, O_CREAT, O_TRUNC })));
				expect(new Uint8Array(await readFile(file))).toEqual(HEX);
			}
		} finally {
			await rm(folder, { recursive: true, force: true });
		}
	});

	it('allows a quarter of the slowest copy measured, plus a drive read', () => {
		expect(writeLimitMs(1_240_000)).toBe(5000 + 62_000);
	});
});
