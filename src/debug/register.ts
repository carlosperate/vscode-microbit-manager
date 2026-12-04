/**
 * The `bbcmicrobit-manager` debug type in VS Code: the adapter runs inline in this extension host,
 * as it drives the board over the connection here. F5 with no launch.json debugs `MICROBIT.elf`.
 */
import * as vscode from 'vscode';

import { opensMemory } from '../commands/openMemorySetting';
import { DEBUG_TYPE, DEFAULT_DEBUG_CONFIGURATION, SVD_PATH } from '../config';
import { MEMORY_COMMAND, MEMORY_EDITOR, MEMORY_PANEL, memoryLocation } from './memory';
import { exists, MicrobitDebugSession, type DebugHost } from './session';
import { DEBUG_VIEW, opensDebugViewAtStart } from './views';

export function registerDebugger(context: vscode.ExtensionContext, host: DebugHost): void {
	context.subscriptions.push(
		vscode.debug.registerDebugConfigurationProvider(DEBUG_TYPE, {
			resolveDebugConfiguration: (folder, config) => resolveDebugConfiguration(folder, config, context.extensionUri),
		}),
		vscode.debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, {
			createDebugAdapterDescriptor: () => inlineAdapter(host, context.extensionUri),
		}),
		openDebugViewAtStart(DEBUG_TYPE),
		openMemoryOnFirstStop(DEBUG_TYPE)
	);
}

/** Run and Debug as a session starts, so its Variables view is drawn before the first stop. */
export function openDebugViewAtStart(type: string): vscode.Disposable {
	return vscode.debug.onDidStartDebugSession(async (session) => {
		if (session.type !== type || !opensDebugViewAtStart(vscode.workspace.getConfiguration('debug').get('openDebug'))) return;
		// Asked directly, as listing every command first would delay the view the first stop needs drawn.
		await Promise.resolve(vscode.commands.executeCommand(DEBUG_VIEW)).catch(() => undefined);
	});
}

/**
 * The Memory Inspector beside the code at a session's first stop, which its own commands cannot
 * place: they open over the code. Once VS Code has that stop's variables, as the inspector names
 * them only when it opens and at the next stop. Once a session, with the inspector there and none open.
 */
export function openMemoryOnFirstStop(type: string): vscode.Disposable {
	return vscode.debug.registerDebugAdapterTrackerFactory(type, {
		createDebugAdapterTracker(session) {
			let opened = false;
			return {
				onDidSendMessage(message: { type?: string; command?: string }) {
					if (opened || message.type !== 'response' || message.command !== 'variables') return;
					opened = true;
					void openMemory(session.id);
				},
			};
		},
	});
}

async function openMemory(sessionId: string): Promise<void> {
	if (!opensMemory()) return;
	// Without the inspector, VS Code opens the link anyway, as a binary file it will not show.
	if (inspectorOpen() || !(await vscode.commands.getCommands(true)).includes(MEMORY_COMMAND)) return;
	const uri = vscode.Uri.from(memoryLocation(sessionId));
	const where = { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true };
	await Promise.resolve(vscode.commands.executeCommand('vscode.openWith', uri, MEMORY_EDITOR, where)).catch(() => undefined);
}

/** One of the inspector's editors, or the panels its own commands open. */
const inspectorOpen = () =>
	vscode.window.tabGroups.all.some((group) =>
		group.tabs.some(
			({ input }) =>
				(input instanceof vscode.TabInputCustom && input.viewType === MEMORY_EDITOR) ||
				(input instanceof vscode.TabInputWebview && input.viewType.endsWith(MEMORY_PANEL))
		)
	);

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
