import * as vscode from 'vscode';
import { IdeContextWriter } from './ideContext';
import { getUserLoginEnvironment } from './loginEnv';
import { openTerminalPanel } from './terminalPanel';

let ideContext: IdeContextWriter | undefined;

export function activate(context: vscode.ExtensionContext) {
  ideContext = new IdeContextWriter();
  ideContext.register(context);

  context.subscriptions.push(
    vscode.commands.registerCommand('evo.openInCli', async () => {
      const config = vscode.workspace.getConfiguration('evo');
      await openInCli(config.get<string>('cliPath') || 'evo');
    }),
    vscode.commands.registerCommand('evo.openTerminal', async () => {
      const config = vscode.workspace.getConfiguration('evo');
      await openTerminalPanel(context, config.get<string>('cliPath') || 'evo', ideContext?.statePath);
    }),
  );
}

export async function openInCli(cliPath: string) {
  await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');

  const environment = getUserLoginEnvironment();
  if (ideContext) {
    // The environment variable collection already covers terminals, but this
    // one is spawned with an explicit env taken from the login shell; setting
    // it here keeps the two paths from drifting.
    environment.EVO_IDE_CONTEXT = ideContext.statePath;
  }

  const terminal = vscode.window.createTerminal({
    name: 'evo',
    shellPath: cliPath,
    env: environment,
    location: { viewColumn: vscode.ViewColumn.Two },
    isTransient: true,
    hideFromUser: true, // Prevent Python extension venv activation injection.
  });

  terminal.show();
}

export function deactivate() {}
