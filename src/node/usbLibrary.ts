/**
 * Why node-usb did not load, in place of its own message, which blames npm whatever happened. Its
 * cause chain keeps each attempt's message only, so a binary that is there but would not start is
 * the one message naming a `.node` file that is not "Cannot find module".
 */
export function explainLoadFailure(error: unknown, platform: string): string {
	const messages: string[] = [];
	for (let at: unknown = error; at instanceof Error; at = (at as { cause?: unknown }).cause) messages.push(at.message);
	const refused = messages.find((message) => message.includes('.node') && !message.startsWith('Cannot find module'));
	if (!refused) return `The USB library has no build for this computer (${platform}).`;
	// Windows' own words, in the system's language; the path follows on the next line.
	return `The USB library could not start: ${refused.split(/\r?\n/)[0].trim()}`;
}
