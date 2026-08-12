import * as vscode from 'vscode';
import { IdeContextWriter } from './ideContext';
import { openInBuiltInTerminal } from './cliTerminal';
import { openTerminalPanel } from './terminalPanel';

// Two ways to open evo, because they are good at different things:
//
//   evo.openInCli           VS Code's built-in terminal — the normal, boring,
//                           fully integrated one.  The default.
//   evo.openInCliMathMode   our own xterm.js terminal in a webview, with the
//                           device-resolution image addon, so LaTeX math is
//                           crisp on HiDPI.  Everything else about evo is the
//                           same; the panel just draws pictures better.

let ideContext: IdeContextWriter | undefined;

export function activate(context: vscode.ExtensionContext) {
  ideContext = new IdeContextWriter();
  ideContext.register(context);

  const cliPath = () =>
    vscode.workspace.getConfiguration('evo').get<string>('cliPath') || 'evo';

  context.subscriptions.push(
    vscode.commands.registerCommand('evo.openInCli', async () => {
      await openInBuiltInTerminal(cliPath(), ideContext?.statePath);
    }),
    vscode.commands.registerCommand('evo.openInCliMathMode', async () => {
      await openTerminalPanel(context, cliPath(), ideContext?.statePath);
    }),
  );
}

export function deactivate() {}
