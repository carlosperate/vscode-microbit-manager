/** The workbench command that opens Run and Debug. */
export const DEBUG_VIEW = 'workbench.view.debug';

/**
 * Whether a session opens Run and Debug as it starts: only where VS Code opens it at the first
 * breakpoint (`debug.openDebug`), since a Variables view first drawn then leaves Local collapsed.
 */
export const opensDebugViewAtStart = (openDebug: unknown): boolean => openDebug === 'openOnDebugBreak';
