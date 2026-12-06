import * as vscode from 'vscode';

import { OPEN_MEMORY_SETTING, PRODUCT } from '../config';
import { updateWhereItTakesEffect } from './settings';

export const opensMemory = (): boolean => vscode.workspace.getConfiguration().get<boolean>(OPEN_MEMORY_SETTING) === true;

/** The menu's way to the setting, saying what changed since nothing else shows it. */
export const setOpenMemory = (open: boolean) => async (): Promise<void> => {
	await updateWhereItTakesEffect(OPEN_MEMORY_SETTING, open);
	void vscode.window.showInformationMessage(
		open
			? `${PRODUCT}: the Memory Inspector will open beside the code when a debug session first stops.`
			: `${PRODUCT}: the Memory Inspector will no longer open by itself when debugging.`
	);
};
