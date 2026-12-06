import * as vscode from 'vscode';

/** For every workspace, unless this one sets its own, which would otherwise win over the change. */
export async function updateWhereItTakesEffect(setting: string, value: unknown): Promise<void> {
	const settings = vscode.workspace.getConfiguration();
	const own = settings.inspect(setting)?.workspaceValue !== undefined;
	await settings.update(setting, value, own ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
}
