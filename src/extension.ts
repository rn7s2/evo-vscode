import * as vscode from 'vscode';
import { IdeContextWriter } from './ideContext';
import { openTerminalPanel } from './terminalPanel';

let ideContext: IdeContextWriter | undefined;

export function activate(context: vscode.ExtensionContext) {
  ideContext = new IdeContextWriter();
  ideContext.register(context);

  context.subscriptions.push(
    vscode.commands.registerCommand('evo.openInCli', async () => {
      const config = vscode.workspace.getConfiguration('evo');
      await openTerminalPanel(context, config.get<string>('cliPath') || 'evo', ideContext?.statePath);
    }),
  );
}

export function deactivate() {}
