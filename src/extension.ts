import * as vscode from "vscode";
import { execFileSync } from "child_process";
import { IdeContextWriter } from "./ideContext";

function getUserLoginEnvironment(): NodeJS.ProcessEnv {
  try {
    const shell = process.env.SHELL || "/bin/zsh";
    const output = execFileSync(shell, ["-l", "-c", "printf '\\0'; env -0"], {
      encoding: "utf8",
      timeout: 3000,
    });
    const environment: NodeJS.ProcessEnv = {};

    for (const entry of output.slice(output.indexOf("\0") + 1).split("\0")) {
      const separator = entry.indexOf("=");
      if (separator > 0) {
        environment[entry.slice(0, separator)] = entry.slice(separator + 1);
      }
    }

    return environment;
  } catch {
    return { ...process.env };
  }
}

let ideContext: IdeContextWriter | undefined;

export function activate(context: vscode.ExtensionContext) {
  ideContext = new IdeContextWriter();
  ideContext.register(context);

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

  const environment = getUserLoginEnvironment();
  if (ideContext) {
    // The environment variable collection already covers terminals, but this
    // one is spawned with an explicit env taken from the login shell; setting
    // it here keeps the two paths from drifting.
    environment.EVO_IDE_CONTEXT = ideContext.statePath;
  }

  const terminal = vscode.window.createTerminal({
    name: "evo",
    shellPath: cliPath,
    env: environment,
    location: { viewColumn: vscode.ViewColumn.Two },
    isTransient: true,
    hideFromUser: true, // Prevent Python extension venv activation injection.
  });

  terminal.show();
}

export function deactivate() {}
