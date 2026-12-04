/**
 * Frame ids naming the same thread and depth at every stop. cdt-gdb-adapter numbers frames afresh
 * at each one, and the Memory Inspector asks about the last stop's frame as the program stops,
 * before VS Code asks about the new one: every lookup then named a frame gone.
 */
interface FrameRef {
	threadId: number;
	frameId: number;
}

/** The adapter's own first id. */
const FIRST_ID = 1000;

export class StableFrames<T extends FrameRef> {
	readonly #ids = new Map<string, number>();
	readonly #refs = new Map<number, T>();

	create(ref: T): number {
		const key = `${ref.threadId}:${ref.frameId}`;
		let id = this.#ids.get(key);
		if (id === undefined) this.#ids.set(key, (id = FIRST_ID + this.#ids.size));
		this.#refs.set(id, ref);
		return id;
	}

	get(id: number): T | undefined {
		return this.#refs.get(id);
	}

	/** Called by the adapter at every stop and resume, when the last stop's ids are still asked about. */
	reset(): void {}
}
