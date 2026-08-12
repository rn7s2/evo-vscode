import * as vscode from 'vscode';
import { IdeContextWriter } from './ideContext';
import { openTerminalPanel, activeEvoTerminal } from './terminalPanel';

let ideContext: IdeContextWriter | undefined;

export function activate(context: vscode.ExtensionContext) {
  ideContext = new IdeContextWriter();
  ideContext.register(context);

  context.subscriptions.push(
    vscode.commands.registerCommand('evo.openInCli', async () => {
      const config = vscode.workspace.getConfiguration('evo');
      await openTerminalPanel(context, config.get<string>('cliPath') || 'evo', ideContext?.statePath);
    }),
    // Bound to the close shortcut (Cmd/Ctrl+W) only while an evo panel is the
    // active editor — see the keybinding in package.json whose `when` is
    // `activeWebviewPanelId == 'evoTerminal'`.  A plain WebviewPanel has no
    // before-close veto, so instead of letting the shortcut close the tab we
    // intercept it here and confirm first.
    vscode.commands.registerCommand('evo.closeTerminal', async () => {
      const terminal = activeEvoTerminal();
      if (!terminal) {
        // Shouldn't happen (the `when` clause gates this), but stay well-behaved.
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
        return;
      }
      if (!terminal.isRunning()) {
        terminal.close();
        return;
      }
      const TERMINATE = 'Terminate';
      const choice = await vscode.window.showWarningMessage(
        'evo is still running in this panel. Terminate it?',
        { modal: true },
        TERMINATE,
      );
      if (choice === TERMINATE) {
        terminal.close();
      }
    }),
  );
}

export function deactivate() {}
