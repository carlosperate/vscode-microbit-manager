/** Which hex Flash hex to micro:bit sends, and what of it, from the host's tabs and documents as plain values. */
import type { HexSource } from '../../api';

const HEX = /\.hex$/i;

/**
 * The file handed over (the Explorer, the tab's button), else the hex in the
 * active tab, else none and the picker. Never a hex the user is not looking at.
 */
export function hexToFlash<File extends { path: string }>(given: File | undefined, open: File | undefined): File | undefined {
	return given ?? (open && HEX.test(open.path) ? open : undefined);
}

/** What the editor shows when it has unsaved changes, so the flash is what the user sees; else the file. */
export async function hexContents(
	open: { isDirty: boolean; getText(): string } | undefined,
	read: () => PromiseLike<Uint8Array>
): Promise<HexSource> {
	return open?.isDirty ? open.getText() : read();
}
