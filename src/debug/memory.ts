/** The Memory Inspector's custom editor, and a command it registers once installed and active. */
export const MEMORY_EDITOR = 'memory-inspector.inspect';
export const MEMORY_COMMAND = 'memory-inspector.show';
/** The end of the view type of the panels its own commands open. */
export const MEMORY_PANEL = 'memory-inspector.memory';
/** VS Code's scheme for a debug session's memory. */
export const MEMORY_SCHEME = 'vscode-debug-memory';

/** The stack pointer, as GDB reads it in the selected frame: the locals the inspector names live there. */
const MEMORY_START = '$sp';

/**
 * A session's stack memory, shaped as VS Code's own "View Binary Data" link, which is what the
 * inspector's editor reads its address from: the first path segment, URI-decoded. `$` is legal in a
 * path, so left as it is, the inspector's title reads `$sp` rather than `%24sp`.
 */
export const memoryLocation = (sessionId: string) => ({
	scheme: MEMORY_SCHEME,
	authority: sessionId,
	path: `/${MEMORY_START}/Memory`,
});
