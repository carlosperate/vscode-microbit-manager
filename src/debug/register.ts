/**
 * The `bbcmicrobit-manager` debug type in VS Code: the adapter runs inline in this extension host,
 * as it drives the board over the connection here. F5 with no launch.json debugs `MICROBIT.elf`.
 */
import * as vscode from 'vscode';

import { DEBUG_TYPE, DEFAULT_DEBUG_CONFIGURATION, SVD_PATH } from '../config';
import { exists, MicrobitDebugSession, type DebugHost } from './session';

export function registerDebugger(context: vscode.ExtensionContext, host: DebugHost): void {
	context.subscriptions.push(
		vscode.debug.registerDebugConfigurationProvider(DEBUG_TYPE, {
			resolveDebugConfiguration: (folder, config) => resolveDebugConfiguration(folder, config, context.extensionUri),
		}),
		vscode.debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, {
			createDebugAdapterDescriptor: () => inlineAdapter(host, context.extensionUri),
		})
	);
}

/** One session, run in this extension host. */
export const inlineAdapter = (host: DebugHost, extensionUri: vscode.Uri): vscode.DebugAdapterDescriptor =>
	new vscode.DebugAdapterInlineImplementation(
		new MicrobitDebugSession(host, extensionUri) as unknown as vscode.DebugAdapter
	);

/**
 * `${workspaceFolder}` is put in as the folder's URI before VS Code substitutes it, which on the
 * web would give a path with no scheme, naming no file VS Code can read.
 */
export async function resolveDebugConfiguration(
	folder: vscode.WorkspaceFolder | undefined,
	config: vscode.DebugConfiguration,
	extensionUri: vscode.Uri
): Promise<vscode.DebugConfiguration | undefined> {
	if (!config.type && !config.request && !config.name) {
		config = structuredClone(DEFAULT_DEBUG_CONFIGURATION);
		// Flashing a hex that is not there would fail the launch: without one, the board's program is debugged.
		const hex = folder && vscode.Uri.joinPath(folder.uri, 'MICROBIT.hex');
		if (!hex || !(await exists(hex))) delete config.hex;
	}
	if (typeof config.program !== 'string' || !config.program) {
		void vscode.window.showErrorMessage('A micro:bit debug configuration needs "program", the ELF to debug.');
		return undefined;
	}
	// A URI, which the Peripheral Inspector fetches when it is http(s) and reads through workspace.fs otherwise.
	if (typeof config.definitionPath !== 'string' || !config.definitionPath) {
		config.definitionPath = vscode.Uri.joinPath(extensionUri, ...SVD_PATH).toString();
	}
	if (!folder) return config;
	const root = folder.uri.toString().replace(/\/$/, '');
	const substitute = (value: string) => value.split('${workspaceFolder}').join(root);
	config.program = substitute(config.program);
	config.definitionPath = substitute(config.definitionPath);
	if (typeof config.hex === 'string') config.hex = substitute(config.hex);
	if (config.sourceMap && typeof config.sourceMap === 'object') {
		config.sourceMap = Object.fromEntries(
			Object.entries(config.sourceMap as Record<string, string>).map(([dwarf, target]) => [dwarf, substitute(target)])
		);
	}
	return config;
}
