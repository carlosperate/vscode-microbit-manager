/**
 * A desktop session's board with its program on it. USB is opened first, since a session cannot
 * run without it, and the program goes over that connection, which writes only what changed. A
 * copy to the drive writes all of it every time, so it is only what a failed USB flash falls back on.
 */
export interface BoardSteps<Connection, Program> {
	/** `afterDrive` once DAPLink has taken a hex off its drive, when its USB device may be restarting. */
	open(afterDrive: boolean): Promise<Connection>;
	/** Never throws. */
	close(connection: Connection): Promise<void>;
	flashUsb(connection: Connection, program: Program): Promise<void>;
	/** False once the user has been told why. */
	flashDrive(program: Program): Promise<boolean>;
	log(message: string): void;
}

/** Undefined once the user has been told why not. Every exit closes what it opened. */
export async function openWithProgram<Connection, Program>(
	steps: BoardSteps<Connection, Program>,
	program: Program | undefined
): Promise<Connection | undefined> {
	const connection = await steps.open(false);
	if (program === undefined) return connection;
	try {
		await steps.flashUsb(connection, program);
		return connection;
	} catch (error) {
		steps.log(`Flashing over USB failed, so the drive is tried: ${error instanceof Error ? error.message : String(error)}`);
	}
	await steps.close(connection);
	return (await steps.flashDrive(program)) ? steps.open(true) : undefined;
}
