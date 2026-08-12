// build-webview.mjs — bundle the webview frontend into media/.
//
// Assumes the vendor forks are already generated (run `npm run patch` first;
// `vscode:prepublish` does).  Produces media/webview.js (aliasing @xterm/xterm
// to the ─-collapse fork) and copies xterm's stylesheet plus our app shell CSS
// to media/.  Nothing native is produced or shipped — node-pty is loaded from
// VS Code.

import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import * as esbuild from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const R = (...p) => resolve(root, ...p);

mkdirSync(R('media'), { recursive: true });
copyFileSync(R('node_modules/@xterm/xterm/css/xterm.css'), R('media/xterm.css'));
copyFileSync(R('src/webview/webview.css'), R('media/webview.css'));

await esbuild.build({
  entryPoints: [R('src/webview/main.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
  sourcemap: true,
  minify: true,
  outfile: R('media/webview.js'),
  alias: { '@xterm/xterm': R('src/webview/generated/xterm.patched.mjs') },
  logLevel: 'info',
});
console.log('[build-webview] built media/webview.js');
