/** GDB's worker on the desktop, from the extension host: a Node worker thread. */
import { Worker } from 'node:worker_threads';

import type { GdbWorker } from '../debug/gdbProcess';

export function startGdbWorker(path: string): GdbWorker {
	const worker = new Worker(path);
	return {
		post: (message, transfer) => worker.postMessage(message, transfer as never),
		onMessage: (listener) => {
			worker.on('message', listener);
			// A worker that fails to load says so only here, and GDB would never answer.
			worker.on('error', (error) => {
				listener({ type: 'stderr', text: `GDB's worker failed: ${String(error)}\n` });
				listener({ type: 'exit', code: 1 });
			});
		},
		terminate: () => void worker.terminate(),
	};
}
