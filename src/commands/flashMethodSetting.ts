import * as vscode from 'vscode';

import { FLASH_METHOD_SETTING, PRODUCT, type FlashMethod } from '../config';
import { updateWhereItTakesEffect } from './settings';

/** Anything but the drive is the default, so a mistyped value still flashes directly. */
export const flashMethod = (): FlashMethod =>
	vscode.workspace.getConfiguration().get(FLASH_METHOD_SETTING) === 'microbitDrive' ? 'microbitDrive' : 'directUsb';

export const setFlashMethod = (method: FlashMethod) => async (): Promise<void> => {
	await updateWhereItTakesEffect(FLASH_METHOD_SETTING, method);
	void vscode.window.showInformationMessage(
		method === 'directUsb'
			? `${PRODUCT}: Flash will write to the micro:bit directly over USB, and use its MICROBIT USB drive when that cannot work.`
			: `${PRODUCT}: Flash will copy to the micro:bit's MICROBIT USB drive.`
	);
};
