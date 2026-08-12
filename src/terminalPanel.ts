import * as vscode from 'vscode';
import { loadVscodePty, IPty, IPtyModule } from './vscodePty';
import { getUserLoginEnvironment } from './loginEnv';

// A WebviewPanel that hosts our own xterm.js terminal (with the
// device-resolution image addon) and runs `evo` inside it over a real pty.
// This is the whole point of the extension's terminal surface: evo's normal TUI
// runs unchanged, but LaTeX math renders crisp on HiDPI.

// The panel host (a plain WebviewPanel) gets no cancelable before-close hook, so
// it cannot itself veto a close.  But a keybinding scoped with
// `activeWebviewPanelId == 'evoTerminal'` (see package.json) lets us claim the
// close shortcut while an evo panel is focused, run `evo.closeTerminal` instead,
// and confirm before terminating.  This registry is how that command finds the
// panel the shortcut was aimed at.
export interface EvoTerminalHandle {
  readonly panel: vscode.WebviewPanel;
  /** True while the evo process is still alive in this panel. */
  isRunning(): boolean;
  /** Dispose the panel (which kills the pty via onDidDispose). */
  close(): void;
}

const openTerminals = new Set<EvoTerminalHandle>();

/** The evo panel that is currently the active editor, if any. */
export function activeEvoTerminal(): EvoTerminalHandle | undefined {
  for (const h of openTerminals) {
    if (h.panel.active) return h;
  }
  return undefined;
}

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
    // 'wasm-unsafe-eval' is REQUIRED: the image addon decodes each kitty image's
    // base64/QOI payload with a WebAssembly module, and without this directive
    // Chromium blocks WASM instantiation — the throw stalls xterm's parser and
    // the terminal hangs forever the moment evo emits a formula.
    `script-src 'nonce-${n}' 'wasm-unsafe-eval'`,
    `font-src ${webview.cspSource}`,
  ].join('; ');

  // Match the user's terminal font so the reported cell size — and hence evo's
  // math sizing — reflects their actual setup.
  const termCfg = vscode.workspace.getConfiguration('terminal.integrated');
  const config = {
    fontSize: termCfg.get<number>('fontSize') || 14,
    fontFamily:
      termCfg.get<string>('fontFamily') ||
      vscode.workspace.getConfiguration('editor').get<string>('fontFamily') ||
      'Menlo, Consolas, "DejaVu Sans Mono", monospace',
  };

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${xtermCss}">
<link rel="stylesheet" href="${appCss}">
</head>
<body>
<div id="frame"><div id="terminal"></div></div>
<script nonce="${n}">window.__evoConfig=${JSON.stringify(config)};</script>
<script nonce="${n}" src="${js}"></script>
</body>
</html>`;
}

export async function openTerminalPanel(
  context: vscode.ExtensionContext,
  cliPath: string,
  ideContextPath: string | undefined,
): Promise<void> {
  let ptyModule: IPtyModule;
  try {
    ptyModule = loadVscodePty();
  } catch (e) {
    vscode.window.showErrorMessage(`Evo terminal: ${(e as Error).message}`);
    return;
  }

  // Match the old CLI command: anchor on the first editor group and open the
  // terminal in a split to its right, rather than as a full-width tab.
  await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');

  const mediaUri = vscode.Uri.joinPath(context.extensionUri, 'media');
  const panel = vscode.window.createWebviewPanel(
    'evoTerminal',
    'evo',
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [mediaUri],
    },
  );
  panel.webview.html = html(panel.webview, mediaUri);

  const cwd =
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.env.HOME ?? process.cwd();

  // We spawn evo only once the webview reports 'ready', so we can (a) start it
  // at the correct size and (b) inject the device-resolution metrics evo's math
  // extension needs (dpr + the terminal's DEVICE cell size in px).  Those can't
  // be known before the xterm instance has measured itself.
  let pty: IPty | undefined;
  let running = false;
  const disposables: vscode.Disposable[] = [];

  const handle: EvoTerminalHandle = {
    panel,
    isRunning: () => running,
    close: () => panel.dispose(),
  };
  openTerminals.add(handle);

  function startEvo(cols: number, rows: number, dpr: number, cellW: number, cellH: number): void {
    const env = getUserLoginEnvironment();
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.EVO_WEBVIEW = '1'; // our device-resolution kitty surface
    if (dpr > 0) env.EVO_WEBVIEW_DPR = String(dpr);
    if (cellW > 0) env.EVO_TERM_CELL_W_PX = cellW.toFixed(3);
    if (cellH > 0) env.EVO_TERM_CELL_H_PX = cellH.toFixed(3);
    if (ideContextPath) env.EVO_IDE_CONTEXT = ideContextPath;

    let p: IPty;
    try {
      p = ptyModule.spawn(cliPath, [], {
        name: 'xterm-256color',
        cols: Math.max(1, cols),
        rows: Math.max(1, rows),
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
    pty = p;
    running = true;
    disposables.push(
      p.onData((data) => panel.webview.postMessage({ type: 'data', data })),
      p.onExit(({ exitCode }) => {
        running = false;
        // Clean exit (e.g. /quit): close the panel like a transient terminal.
        // Keep it open on a crash so the error stays readable.
        if (exitCode === 0) {
          panel.dispose();
        } else {
          panel.webview.postMessage({ type: 'exit', code: exitCode });
        }
      }),
    );
  }

  disposables.push(
    panel.webview.onDidReceiveMessage((msg: any) => {
      switch (msg?.type) {
        case 'ready':
          if (!pty) {
            startEvo(msg.cols | 0, msg.rows | 0, +msg.dpr || 1, +msg.cellW || 0, +msg.cellH || 0);
          }
          break;
        case 'input':
          pty?.write(String(msg.data ?? ''));
          break;
        case 'resize':
          try {
            pty?.resize(Math.max(1, msg.cols | 0), Math.max(1, msg.rows | 0));
          } catch {
            /* ignore */
          }
          break;
        case 'error': {
          const detail = `evo terminal (${msg.where}): ${msg.message}`;
          console.error(detail, msg.stack || '');
          vscode.window.showErrorMessage(detail);
          break;
        }
      }
    }),
  );

  // Nudge the webview to re-read colours when the VS Code theme changes
  // (belt-and-suspenders alongside the webview's own MutationObserver).
  disposables.push(
    vscode.window.onDidChangeActiveColorTheme(() =>
      panel.webview.postMessage({ type: 'apply-theme' }),
    ),
  );

  panel.onDidDispose(() => {
    openTerminals.delete(handle);
    running = false;
    for (const d of disposables) {
      try {
        d.dispose();
      } catch {
        /* ignore */
      }
    }
    try {
      pty?.kill();
    } catch {
      /* ignore */
    }
  });

  context.subscriptions.push(panel);
}
