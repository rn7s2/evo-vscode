import * as vscode from 'vscode';
import { getUserLoginEnvironment } from './loginEnv';

// The original terminal path, restored: run evo in VS Code's *own* built-in
// terminal, split to the right of the editor.  It is the default surface again
// because it is the one that behaves like every other terminal in the window —
// scrollback, links, find, accessibility, shell integration, zero moving parts.
//
// What it cannot do is draw inline images at device resolution (VS Code's
// terminal composites the kitty graphics evo uses for `$…$` into a
// CSS-resolution canvas, so formulas are upscaled on HiDPI).  That, and only
// that, is what the webview panel in terminalPanel.ts exists for — see
// `Evo: Open in CLI (Math Mode)`.

export async function openInBuiltInTerminal(
  cliPath: string,
  ideContextPath: string | undefined,
): Promise<void> {
  // Anchor on the first editor group so the terminal lands in a split to its
  // right rather than wherever focus happened to be.
  await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');

  const environment = getUserLoginEnvironment();
  if (ideContextPath) {
    // The environment variable collection already covers terminals, but this
    // one is spawned with an explicit env taken from the login shell; setting
    // it here keeps the two paths from drifting.
    environment.EVO_IDE_CONTEXT = ideContextPath;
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
