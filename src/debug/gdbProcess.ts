/**
 * GDB's worker as the process cdt-gdb-adapter expects to spawn: its stdin, stdout and stderr,
 * its exit, and `kill`. Output GDB prints before the adapter listens is held, as a pipe would
 * hold it: the adapter waits for GDB's first prompt before sending anything.
 */
import { EventEmitter } from 'events';

import type { FromWorker, ToWorker } from './gdbWorker';

/**
 * GDB's command line. GDB has the program but none of its sources, so printing a stop's source
 * line would warn "No such file or directory": it prints the stop's location alone.
 */
export const GDB_ARGS = ['--interpreter=mi2', '-nx', '-q', '-iex', 'set print frame-info location'];

/** A port to GDB's worker, as each host makes one. */
export interface GdbWorker {
	post(message: ToWorker, transfer?: ArrayBuffer[]): void;
	onMessage(listener: (message: FromWorker) => void): void;
	terminate(): void;
}

/** What GDB's remote connection reaches: the GDB server. */
interface RemoteEnd {
	receive(bytes: Uint8Array): void;
	pause(): Promise<boolean>;
}

export class GdbProcess extends EventEmitter {
	readonly stdout = new HeldStream();
	readonly stderr = new HeldStream();
	/** Its `close` tells the adapter to give up on what it was waiting for GDB to answer. */
	readonly stdin = Object.assign(new EventEmitter(), {
		write: (text: string, done?: () => void): boolean => {
			this.#worker.post({ type: 'stdin', text: String(text) });
			done?.();
			return true;
		},
	});
	exitCode: number | null = null;
	signalCode: string | null = null;
	readonly #worker: GdbWorker;
	readonly #remote: RemoteEnd;
	readonly #onExit: (earlyFailure: string | undefined) => void;
	#prompted = false;
	#errors = '';

	/** `onExit` gets GDB's errors when it exits before its first prompt. */
	constructor(worker: GdbWorker, remote: RemoteEnd, onExit: (earlyFailure: string | undefined) => void) {
		super();
		this.#worker = worker;
		this.#remote = remote;
		this.#onExit = onExit;
		worker.onMessage((message) => {
			if (message.type === 'remote') remote.receive(message.bytes);
			else if (message.type === 'exit') this.#exit(message.code);
			else if (message.type === 'stdout') {
				this.#prompted ||= message.text.includes('(gdb)');
				this.stdout.send(message.text);
			} else {
				this.#errors += message.text;
				this.stderr.send(message.text);
			}
		});
	}

	getPID = () => 1;

	/** The adapter's pause is a SIGINT, with no signals in WebAssembly: the server halts the core. */
	kill = (signal?: string): boolean => {
		if (signal === 'SIGINT') void this.#remote.pause();
		else if (this.exitCode === null && this.signalCode === null) {
			this.#worker.terminate();
			this.#exit(null);
		}
		return true;
	};

	#exit(code: number | null): void {
		if (this.exitCode !== null || this.signalCode !== null) return;
		if (code === null) this.signalCode = 'SIGTERM';
		else this.exitCode = code;
		this.emit('exit', code, this.signalCode);
		this.stdin.emit('close');
		this.#onExit(this.#prompted ? undefined : this.#errors.trim() || `it exited with code ${code}`);
	}
}

class HeldStream extends EventEmitter {
	readonly #held: string[] = [];

	constructor() {
		super();
		this.on('newListener', (event) => {
			if (event === 'data') queueMicrotask(() => this.#held.splice(0).forEach((chunk) => this.emit('data', chunk)));
		});
	}

	send(text: string): void {
		if (this.listenerCount('data')) this.emit('data', text);
		else this.#held.push(text);
	}
}
