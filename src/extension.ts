import * as vscode from "vscode";
import { execSync } from "child_process";

function getUserLoginPath(): string {
  try {
    const shell = process.env.SHELL || "/bin/zsh";
    return execSync(`${shell} -l -c "echo $PATH"`, {
      encoding: "utf8",
      timeout: 3000,
    }).trim();
  } catch {
    return process.env.PATH || "";
  }
}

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

  const loginPath = getUserLoginPath();
  const mergedPath = loginPath
    ? `${loginPath}:${process.env.PATH || ""}`
    : process.env.PATH || "";

  const terminal = vscode.window.createTerminal({
    name: "evo",
    shellPath: cliPath,
    env: { PATH: mergedPath },
    location: { viewColumn: vscode.ViewColumn.Two },
    isTransient: true,
  });

  terminal.show();
}

export function deactivate() {}
