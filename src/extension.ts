import * as vscode from "vscode";

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.commands.registerCommand("evo.openInCli", async () => {
      const config = vscode.workspace.getConfiguration("evo");
      await openInCli(config.get<string>("cliPath") || "evo");
    }),
  );
}

export async function openInCli(cliPath: string) {
  await vscode.commands.executeCommand(
    "workbench.action.focusFirstEditorGroup",
  );

  const terminal = vscode.window.createTerminal({
    name: "evo",
    shellPath: cliPath,
    location: { viewColumn: vscode.ViewColumn.Two },
    isTransient: true,
  });

  terminal.show();
}

export function deactivate() {}
