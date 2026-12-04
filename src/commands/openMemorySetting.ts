import * as vscode from 'vscode';

import { OPEN_MEMORY_SETTING, PRODUCT } from '../config';

export const opensMemory = (): boolean => vscode.workspace.getConfiguration().get<boolean>(OPEN_MEMORY_SETTING) === true;

/**
 * The menu's way to the setting, saying what changed since nothing else shows it. For every
 * workspace, unless this one sets its own, which would otherwise win over the change.
 */
export const setOpenMemory = (open: boolean) => async (): Promise<void> => {
	const settings = vscode.workspace.getConfiguration();
	const own = settings.inspect(OPEN_MEMORY_SETTING)?.workspaceValue !== undefined;
	await settings.update(OPEN_MEMORY_SETTING, open, own ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
	void vscode.window.showInformationMessage(
		open
			? `${PRODUCT}: the Memory Inspector will open beside the code when a debug session first stops.`
			: `${PRODUCT}: the Memory Inspector will no longer open by itself when debugging.`
	);
};
