// main.ts — the webview frontend of our own terminal surface.
//
// It hosts xterm.js (our ─-collapse fork, via the esbuild alias), the WebGL
// renderer for crisp text, and our DEVICE-RESOLUTION fork of @xterm/addon-image
// so LaTeX-math PNGs sent by evo over the kitty graphics protocol render sharp
// on HiDPI instead of the blurry CSS-resolution the built-in terminal is stuck
// with.  It talks to the extension host over postMessage: pty bytes in, user
// input + resize out.

import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { ImageAddon } from './generated/addon-image.patched.mjs';

interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(s: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

type ToWebview =
  | { type: 'data'; data: string }
  | { type: 'exit'; code: number }
  | { type: 'config'; fontSize?: number; fontFamily?: string }
  | { type: 'apply-theme' }
  | { type: 'paste-text'; text: string };
type FromWebview =
  | { type: 'ready'; cols: number; rows: number; dpr: number; cellW: number; cellH: number }
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'copy'; text: string }
  | { type: 'paste' }
  | { type: 'error'; where: string; message: string; stack?: string };

const vscode = acquireVsCodeApi();
const cfg = (globalThis as any).__evoConfig || {};

// Surface any failure to the extension host instead of silently freezing the
// terminal — a throw inside xterm's render callback would otherwise stall the
// write pipeline and look like a hang.
function reportError(where: string, e: unknown): void {
  const err = e as any;
  try {
    vscode.postMessage({
      type: 'error',
      where,
      message: String((err && err.message) || err),
      stack: err && err.stack ? String(err.stack) : undefined,
    });
  } catch {
    /* ignore */
  }
}
window.addEventListener('error', (ev) => reportError('window.error', (ev as ErrorEvent).error || (ev as ErrorEvent).message));
window.addEventListener('unhandledrejection', (ev) => reportError('unhandledrejection', (ev as PromiseRejectionEvent).reason));

// Full-width ─ rule lines collapse to one row on narrow-resize (our xterm fork).
(globalThis as any).__evoCollapseHR = true;

// VS Code injects its active theme's colours into the webview as --vscode-*
// CSS variables (and updates them live on theme switch).  Build xterm's theme
// from the terminal.* colours so our terminal matches the integrated one.
function cssVar(name: string): string | undefined {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || undefined;
}
const ANSI: Record<string, string> = {
  black: 'ansiBlack', red: 'ansiRed', green: 'ansiGreen', yellow: 'ansiYellow',
  blue: 'ansiBlue', magenta: 'ansiMagenta', cyan: 'ansiCyan', white: 'ansiWhite',
  brightBlack: 'ansiBrightBlack', brightRed: 'ansiBrightRed', brightGreen: 'ansiBrightGreen',
  brightYellow: 'ansiBrightYellow', brightBlue: 'ansiBrightBlue', brightMagenta: 'ansiBrightMagenta',
  brightCyan: 'ansiBrightCyan', brightWhite: 'ansiBrightWhite',
};
function readTheme(): Record<string, string> {
  const bg = cssVar('--vscode-terminal-background') || cssVar('--vscode-panel-background') || cssVar('--vscode-editor-background');
  const fg = cssVar('--vscode-terminal-foreground') || cssVar('--vscode-editor-foreground') || cssVar('--vscode-foreground');
  const t: Record<string, string> = {};
  if (bg) t.background = bg;
  if (fg) t.foreground = fg;
  const cursor = cssVar('--vscode-terminalCursor-foreground') || fg;
  if (cursor) t.cursor = cursor;
  const cursorAccent = cssVar('--vscode-terminalCursor-background') || bg;
  if (cursorAccent) t.cursorAccent = cursorAccent;
  const sel = cssVar('--vscode-terminal-selectionBackground') || cssVar('--vscode-editor-selectionBackground');
  if (sel) t.selectionBackground = sel;
  for (const [k, id] of Object.entries(ANSI)) {
    const v = cssVar('--vscode-terminal-' + id);
    if (v) t[k] = v;
  }
  return t;
}

const term = new Terminal({
  allowProposedApi: true,
  fontSize: typeof cfg.fontSize === 'number' ? cfg.fontSize : 14,
  fontFamily: cfg.fontFamily || 'Menlo, Consolas, "DejaVu Sans Mono", "Courier New", monospace',
  cursorBlink: true,
  scrollback: 10000,
  theme: readTheme(),
  vtExtensions: { kittyKeyboard: true },
});

function applyTheme(): void {
  try {
    const t = readTheme();
    term.options.theme = t;
  } catch (e) {
    reportError('applyTheme', e);
  }
}
// Re-apply whenever VS Code swaps the theme: it flips attributes on <html>
// (class + data-vscode-theme-*) and updates the injected colour variables.
const themeObserver = new MutationObserver(() => applyTheme());
const themeAttrs = ['class', 'style', 'data-vscode-theme-kind', 'data-vscode-theme-name', 'data-vscode-theme-id'];
themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: themeAttrs });
themeObserver.observe(document.body, { attributes: true, attributeFilter: themeAttrs });

const fit = new FitAddon();
term.loadAddon(fit);

// kitty only — evo speaks kitty; keeping sixel/iip off means their CSS-space
// code never runs, so the device-resolution fork stays coherent.
const image = new ImageAddon({ sixelSupport: false, iipSupport: false } as any);
term.loadAddon(image);

const container = document.getElementById('terminal')!;
term.open(container);

// WebGL after open, for crisp GPU text; fall back to DOM renderer on loss.
try {
  const webgl = new WebglAddon();
  webgl.onContextLoss(() => {
    webgl.dispose();
  });
  term.loadAddon(webgl);
} catch {
  /* WebGL unavailable — DOM renderer is fine, images still work */
}

function post(msg: FromWebview): void {
  vscode.postMessage(msg);
}

function doFit(sendResize: boolean): void {
  try {
    fit.fit();
  } catch {
    /* ignore */
  }
  if (sendResize) post({ type: 'resize', cols: term.cols, rows: term.rows });
}

// Keystrokes / paste -> pty
term.onData((data) => post({ type: 'input', data }));

// ---------------------------------------------------------------------------
// Clipboard.
//
// We run xterm with the kitty keyboard protocol on, which means it *encodes*
// every modified key and hands it to the pty: ⌘C leaves as CSI 99;9u and ⌘V as
// CSI 118;9u.  evo reads the latter as its "attach the clipboard's image"
// gesture, so ⌘V used to answer with the image-attach path instead of pasting
// what you copied — and ⌘C did nothing at all, because xterm had already
// cancelled the event before the browser could copy.
//
// So we own both gestures here.  The actual clipboard IO goes through the
// extension host (vscode.env.clipboard), which is the only clipboard that is
// reliably reachable from inside a webview iframe — navigator.clipboard is
// gated on permissions VS Code does not grant.
//
// Pasting a screenshot still works: an image on the clipboard reads back as an
// empty string, and term.paste('') emits an EMPTY bracketed paste — which is
// precisely evo's "the user pasted something that is not text" signal, so the
// image gets attached, this time as a deliberate consequence of a real paste.
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function isClipboardChord(e: KeyboardEvent, letter: string): boolean {
  const key = (e.key || '').toLowerCase();
  // A keyup for the modifier itself reports key === 'meta'/'control'; only the
  // letter's own event counts.
  if (key !== letter) return false;
  if (e.altKey) return false;
  return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && e.shiftKey && !e.metaKey;
}

function copySelection(): void {
  try {
    const text = term.getSelection();
    if (text) post({ type: 'copy', text });
  } catch (e) {
    reportError('copySelection', e);
  }
}

// When we ask the host for the clipboard, a native paste event for the same
// keystroke (VS Code's Edit ▸ Paste menu role can fire one behind our back)
// would paste a second time.  Swallow anything that lands in that window.
let pasteRequestedAt = 0;
function requestPaste(): void {
  pasteRequestedAt = Date.now();
  post({ type: 'paste' });
}
window.addEventListener(
  'paste',
  (ev: ClipboardEvent) => {
    if (Date.now() - pasteRequestedAt < 1000) {
      ev.preventDefault();
      ev.stopPropagation(); // capture phase: xterm's own handler never sees it
    }
    // Otherwise it is a paste we did not initiate (context menu, Edit menu):
    // leave it to xterm, which pastes clipboardData directly.
  },
  true,
);

term.attachCustomKeyEventHandler((e: KeyboardEvent) => {
  const copy = isClipboardChord(e, 'c');
  const paste = !copy && isClipboardChord(e, 'v');
  if (!copy && !paste) return true;
  if (e.type === 'keydown') {
    if (copy) copySelection();
    else requestPaste();
  }
  // Cancel it outright: xterm must not encode it, and the pty must not see it.
  e.preventDefault();
  e.stopPropagation();
  return false;
});

// Resize -> pty (debounced via rAF)
let rafPending = false;
const ro = new ResizeObserver(() => {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    doFit(true);
  });
});
ro.observe(container);
window.addEventListener('resize', () => doFit(true));

// pty bytes / lifecycle from the extension host
window.addEventListener('message', (ev: MessageEvent<ToWebview>) => {
  const msg = ev.data;
  try {
    switch (msg.type) {
      case 'data':
        term.write(msg.data);
        break;
      case 'exit':
        term.write(`\r\n\x1b[90m[evo exited with code ${msg.code}]\x1b[0m\r\n`);
        break;
      case 'config':
        if (msg.fontSize) term.options.fontSize = msg.fontSize;
        if (msg.fontFamily) term.options.fontFamily = msg.fontFamily;
        doFit(true);
        break;
      case 'apply-theme':
        applyTheme();
        break;
      case 'paste-text':
        // Empty text is meaningful, not a no-op: see the clipboard note above.
        term.paste(typeof msg.text === 'string' ? msg.text : '');
        term.focus();
        break;
    }
  } catch (e) {
    reportError(`message:${(msg as any)?.type}`, e);
  }
});

// The DEVICE cell size (px) of our terminal — what the device-resolution image
// addon tiles by.  evo's math extension needs it (plus dpr) to size its PNGs so
// they land crisp and at the right on-screen size.  Read from the render
// service; fall back to a css*dpr estimate.
function deviceCell(): { w: number; h: number } {
  const dims = (term as any)._core?._renderService?.dimensions;
  const dev = dims?.device?.cell;
  if (dev && dev.width > 0 && dev.height > 0) return { w: dev.width, h: dev.height };
  const css = dims?.css?.cell;
  const dpr = window.devicePixelRatio || 1;
  if (css && css.width > 0) return { w: css.width * dpr, h: css.height * dpr };
  return { w: 9 * (window.devicePixelRatio || 1), h: 18 * (window.devicePixelRatio || 1) };
}

// Initial fit, then tell the host we are ready, how big we are, and the metrics
// evo needs to render device-resolution math.
doFit(false);
term.focus();
{
  const cell = deviceCell();
  post({
    type: 'ready',
    cols: term.cols,
    rows: term.rows,
    dpr: window.devicePixelRatio || 1,
    cellW: cell.w,
    cellH: cell.h,
  });
}
