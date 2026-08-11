import * as vscode from 'vscode';
import { loadVscodePty, IPty } from './vscodePty';
import { getUserLoginEnvironment } from './loginEnv';

// A WebviewPanel that hosts our own xterm.js terminal (with the
// device-resolution image addon) and runs `evo` inside it over a real pty.
// This is the whole point of the extension's terminal surface: evo's normal TUI
// runs unchanged, but LaTeX math renders crisp on HiDPI.

function nonce(): string {
  let s = '';
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}

function html(webview: vscode.Webview, mediaUri: vscode.Uri): string {
  const n = nonce();
  const js = webview.asWebviewUri(vscode.Uri.joinPath(mediaUri, 'webview.js'));
  const xtermCss = webview.asWebviewUri(vscode.Uri.joinPath(mediaUri, 'xterm.css'));
  const appCss = webview.asWebviewUri(vscode.Uri.joinPath(mediaUri, 'webview.css'));
  const csp = [
    `default-src 'none'`,
    `img-src ${webview.cspSource} data: blob:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${n}'`,
    `font-src ${webview.cspSource}`,
  ].join('; ');
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${xtermCss}">
<link rel="stylesheet" href="${appCss}">
</head>
<body>
<div id="terminal"></div>
<script nonce="${n}" src="${js}"></script>
</body>
</html>`;
}

export function openTerminalPanel(
  context: vscode.ExtensionContext,
  cliPath: string,
  ideContextPath: string | undefined,
): void {
  let ptyModule;
  try {
    ptyModule = loadVscodePty();
  } catch (e) {
    vscode.window.showErrorMessage(`Evo terminal: ${(e as Error).message}`);
    return;
  }

  const mediaUri = vscode.Uri.joinPath(context.extensionUri, 'media');
  const panel = vscode.window.createWebviewPanel(
    'evoTerminal',
    'evo',
    vscode.ViewColumn.Two,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [mediaUri],
    },
  );
  panel.webview.html = html(panel.webview, mediaUri);

  const env = getUserLoginEnvironment();
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.EVO_WEBVIEW = '1'; // hint: our device-resolution kitty surface
  if (ideContextPath) env.EVO_IDE_CONTEXT = ideContextPath;

  const cwd =
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? env.HOME ?? process.cwd();

  let pty: IPty;
  try {
    pty = ptyModule.spawn(cliPath, [], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd,
      env,
    });
  } catch (e) {
    vscode.window.showErrorMessage(
      `Evo terminal: failed to start "${cliPath}": ${(e as Error).message}`,
    );
    panel.dispose();
    return;
  }

  // Buffer pty output until the webview reports ready, so nothing is lost.
  let ready = false;
  let backlog = '';
  const disposables: vscode.Disposable[] = [];

  const onData = pty.onData((data) => {
    if (ready) panel.webview.postMessage({ type: 'data', data });
    else backlog += data;
  });
  const onExit = pty.onExit(({ exitCode }) => {
    panel.webview.postMessage({ type: 'exit', code: exitCode });
  });

  disposables.push(
    panel.webview.onDidReceiveMessage((msg: any) => {
      switch (msg?.type) {
        case 'ready':
          ready = true;
          if (typeof msg.cols === 'number' && typeof msg.rows === 'number') {
            try {
              pty.resize(Math.max(1, msg.cols), Math.max(1, msg.rows));
            } catch {
              /* ignore */
            }
          }
          if (backlog) {
            panel.webview.postMessage({ type: 'data', data: backlog });
            backlog = '';
          }
          break;
        case 'input':
          pty.write(String(msg.data ?? ''));
          break;
        case 'resize':
          try {
            pty.resize(Math.max(1, msg.cols | 0), Math.max(1, msg.rows | 0));
          } catch {
            /* ignore */
          }
          break;
      }
    }),
  );

  panel.onDidDispose(() => {
    try {
      onData.dispose();
      onExit.dispose();
    } catch {
      /* ignore */
    }
    for (const d of disposables) d.dispose();
    try {
      pty.kill();
    } catch {
      /* ignore */
    }
  });

  context.subscriptions.push(panel);
}
