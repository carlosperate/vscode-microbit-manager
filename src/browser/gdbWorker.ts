/** GDB's worker on the web: a classic script, as VS Code's worker shim requires. */
import type { CreateGdb } from 'arm-none-eabi-gdb-wasm';

import { serveGdb, type ToWorker } from '../debug/gdbWorker';

const handle = serveGdb(
	(script) => {
		importScripts(script!);
		return (self as unknown as { createGdb: CreateGdb }).createGdb;
	},
	(message, transfer) => postMessage(message, { transfer })
);

self.onmessage = ({ data }: MessageEvent<ToWorker>) => handle(data);
