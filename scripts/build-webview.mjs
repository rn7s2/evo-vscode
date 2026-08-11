// build-webview.mjs — produce the webview assets in media/:
//   1. regenerate the device-resolution addon fork + the ─-collapse xterm fork;
//   2. bundle src/webview/main.ts (aliasing @xterm/xterm to our fork) to
//      media/webview.js;
//   3. copy xterm's stylesheet to media/xterm.css.
// Nothing native is produced or shipped — node-pty is loaded from VS Code.

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const R = (...p) => resolve(root, ...p);

const watch = process.argv.includes('--watch');

for (const s of ['scripts/patch-addon.mjs', 'scripts/patch-xterm.mjs']) {
  const r = spawnSync(process.execPath, [R(s)], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 2);
}

mkdirSync(R('media'), { recursive: true });
copyFileSync(R('node_modules/@xterm/xterm/css/xterm.css'), R('media/xterm.css'));

const options = {
  entryPoints: [R('src/webview/main.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
  sourcemap: true,
  minify: !watch,
  outfile: R('media/webview.js'),
  alias: { '@xterm/xterm': R('src/webview/generated/xterm.patched.mjs') },
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('[build-webview] watching…');
} else {
  await esbuild.build(options);
  console.log('[build-webview] built media/webview.js');
}
