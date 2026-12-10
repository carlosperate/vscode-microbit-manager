import { ProgressStage, type BoardVersion } from '@microbit/microbit-connection';
import type { HexSource } from '../../api';

import { PRODUCT } from '../config';

/** The drive copy's progress title, which has no stages to report. */
export const flashingTitle = (name: string | undefined) => `${PRODUCT}: flashing ${name ? `${name} to ` : ''}the micro:bit`;

/** The output's first line for every flash, so the log says what went where. */
export function flashingLine(hex: HexSource, name: string | undefined, version: BoardVersion | undefined): string {
	const bytes = typeof hex === 'string' ? hex.length : hex.byteLength;
	return `Flashing ${name ?? 'a hex'} (${Math.ceil(bytes / 1024)} KB) to the micro:bit${version ? ` ${version}` : ''}`;
}

/** One `progress.report`: a label always, a bar movement only when there is one. */
export interface Step {
	message: string;
	/** Percentage points to add. VS Code takes deltas, the library gives totals. */
	increment?: number;
}

/**
 * Covers native-only stages so a version bump cannot render a blank label.
 * Callers omit a static title because VS Code joins it to every message with
 * `: `; each detail is therefore a complete notification.
 */
const DETAILS: Record<ProgressStage, string> = {
	Initializing: 'Getting ready',
	FindingDevice: 'Looking for the micro:bit',
	CheckingBond: 'Pairing with the micro:bit',
	ResettingDevice: 'Resetting the micro:bit',
	Connecting: 'Connecting to the micro:bit',
	PartialFlashing: 'Performing fast flash',
	// Not "the first time": a fallback from partial flashing hits this too.
	FullFlashing: 'Performing a full flash, which can take longer',
};

/**
 * Turns the library's stages into `withProgress` reports.
 *
 * It gives a total from 0 to 1, and only for the two flashing stages; VS Code
 * wants a delta, and cannot be moved backwards. So a partial flash falling back
 * to a full one keeps the bar where it was and says so in the label, which is
 * the only honest thing a one-directional bar can do.
 */
export function createProgress(version: BoardVersion, name?: string): (stage: ProgressStage, progress?: number) => Step {
	let reported = 0;
	const prefix = `${PRODUCT}: flashing ${name ? `${name} to ` : ''}micro:bit ${version}.`;

	return (stage, progress) => {
		const detail = DETAILS[stage] ?? DETAILS[ProgressStage.Initializing];
		const message = `${prefix} ${detail}`;
		if (progress === undefined) return { message };

		const target = Math.min(Math.max(progress, 0), 1) * 100;
		const increment = Math.max(0, target - reported);
		reported += increment;
		return { message, increment };
	};
}
