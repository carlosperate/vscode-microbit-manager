/** GDB's worker on the desktop, a Node worker thread, loading the `gdb.js` copied beside it. */
import type { CreateGdb } from 'arm-none-eabi-gdb-wasm';
import { parentPort } from 'node:worker_threads';

import { serveGdb } from '../debug/gdbWorker';

const port = parentPort!;
// Left external at build time, so it resolves beside this file in dist/.
const handle = serveGdb(
	() => require('./gdb.js') as CreateGdb,
	(message, transfer) => port.postMessage(message, transfer as never)
);
port.on('message', handle);
