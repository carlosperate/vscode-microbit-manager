/** GDB's worker on the web, from the extension host: a classic script, as VS Code's shim requires. */
import type { GdbWorker } from '../debug/gdbProcess';
import type { FromWorker } from '../debug/gdbWorker';

export function startGdbWorker(script: string): GdbWorker {
	const worker = new Worker(script, { name: 'GDB' });
	return {
		post: (message, transfer = []) => worker.postMessage(message, transfer),
		onMessage: (listener) => {
			worker.onmessage = ({ data }: MessageEvent<FromWorker>) => listener(data);
			// A worker that fails to load says so only here, and GDB would never answer.
			worker.onerror = (event) => {
				listener({ type: 'stderr', text: `GDB's worker failed: ${event.message}\n` });
				listener({ type: 'exit', code: 1 });
			};
		},
		terminate: () => worker.terminate(),
	};
}
