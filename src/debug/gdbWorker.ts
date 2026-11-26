/**
 * GDB in a worker of its own, on either host: JSPI yields only while GDB waits for input, so
 * loading symbols or a runaway unwind would otherwise stall every extension, and terminating
 * the worker is the one sure way to end a GDB that will not exit.
 */
import { startGdb, type CreateGdb, type Gdb } from 'arm-none-eabi-gdb-wasm';

export type ToWorker =
	| {
			type: 'start';
			wasm: ArrayBuffer;
			files: Record<string, Uint8Array>;
			args: string[];
			/** `dist/gdb.js`, for a web worker's `importScripts`. */
			script?: string;
	  }
	| { type: 'stdin'; text: string }
	| { type: 'remote'; bytes: Uint8Array };

export type FromWorker =
	| { type: 'stdout' | 'stderr'; text: string }
	| { type: 'remote'; bytes: Uint8Array }
	| { type: 'exit'; code: number };

/** The handler for what the extension host sends; each host's worker entry wires it up. */
export function serveGdb(
	load: (script?: string) => CreateGdb,
	post: (message: FromWorker, transfer?: ArrayBuffer[]) => void
): (message: ToWorker) => void {
	let gdb: Gdb | undefined;
	const early: ToWorker[] = [];
	const deliver = (to: Gdb, message: ToWorker) => {
		if (message.type === 'stdin') to.stdin(message.text);
		else if (message.type === 'remote') to.remote(message.bytes);
	};
	return (message) => {
		if (message.type !== 'start') {
			if (gdb) deliver(gdb, message);
			else early.push(message);
			return;
		}
		startGdb({
			createGdb: load(message.script),
			wasm: message.wasm,
			files: message.files,
			args: message.args,
			onStdout: (text) => post({ type: 'stdout', text }),
			onStderr: (text) => post({ type: 'stderr', text }),
			onRemote: (bytes) => post({ type: 'remote', bytes }, [bytes.buffer as ArrayBuffer]),
		})
			.then((started) => {
				gdb = started;
				for (const message of early.splice(0)) deliver(started, message);
				return started.exited;
			})
			.then(
				(code) => post({ type: 'exit', code }),
				(error: unknown) => {
					post({ type: 'stderr', text: `${String(error)}\n` });
					post({ type: 'exit', code: 1 });
				}
			);
	};
}
