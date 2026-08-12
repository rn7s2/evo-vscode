// verify-design-a.mjs — mechanical proof for the "Design A" goal.
//
// Pipeline:
//   1. regenerate the device-resolution addon fork (patch-addon.mjs);
//   2. bundle the browser harness with esbuild;
//   3. drive a headless Chrome (system Google Chrome, no download) at
//      devicePixelRatio=2 and, for BOTH the stock addon and our fork, render a
//      kitty image and read the image-layer canvas geometry;
//   4. assert the fork renders at DEVICE resolution (backing store == css*dpr,
//      displayed at css size) while stock renders at CSS resolution;
//   5. secondary: screenshot the same on-screen box for each and assert the
//      fork's render is measurably sharper (higher per-pixel edge energy);
//   6. reflow: assert a full-width "─" line stays one row after narrowing
//      (Phase 3b) — pending until the xterm reflow patch is wired.
//
// Prints DESIGN_A_VERIFIED and exits 0 iff every gate passes.

import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import zlib from 'node:zlib';
import * as esbuild from 'esbuild';
import puppeteer from 'puppeteer-core';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const R = (...p) => resolve(root, ...p);

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
].filter(Boolean);
const chrome = CHROME_CANDIDATES.find((p) => existsSync(p));

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// ---- minimal PNG encoder (RGBA, one IDAT) ----------------------------------
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePNG(w, h, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}
// checkerboard: `cell`-device-px squares, high contrast black/white opaque
function checkerboard(w, h, cell) {
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const on = ((x / cell) | 0) + ((y / cell) | 0);
      const v = on % 2 ? 255 : 0;
      const i = (y * w + x) * 4;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = v;
      rgba[i + 3] = 255;
    }
  return encodePNG(w, h, rgba);
}

// ---- minimal PNG decoder (screenshots: 8-bit, color types 2/6) -------------
function decodePNG(buf) {
  let p = 8;
  let w = 0, h = 0, ct = 0, idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('ascii', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const chans = ct === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * chans;
  const out = Buffer.alloc(w * h * 4);
  const cur = Buffer.alloc(stride);
  const prev = Buffer.alloc(stride);
  let q = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[q++];
    for (let x = 0; x < stride; x++) {
      const rawb = raw[q++];
      const a = x >= chans ? cur[x - chans] : 0;
      const b = prev[x];
      const c = x >= chans ? prev[x - chans] : 0;
      let v;
      switch (f) {
        case 0: v = rawb; break;
        case 1: v = rawb + a; break;
        case 2: v = rawb + b; break;
        case 3: v = rawb + ((a + b) >> 1); break;
        case 4: {
          const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
          v = rawb + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: v = rawb;
      }
      cur[x] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, s = x * chans;
      out[o] = cur[s]; out[o + 1] = cur[s + 1]; out[o + 2] = cur[s + 2];
      out[o + 3] = chans === 4 ? cur[s + 3] : 255;
    }
    cur.copy(prev);
  }
  return { w, h, rgba: out };
}
// per-pixel edge energy (mean |gradient| of luminance) — size-independent
function edgeEnergy({ w, h, rgba }) {
  const lum = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  let sum = 0, n = 0;
  for (let y = 0; y < h - 1; y++)
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      sum += Math.abs(lum[i] - lum[i + 1]) + Math.abs(lum[i] - lum[i + w]);
      n += 2;
    }
  return n ? sum / n : 0;
}

async function main() {
  if (!chrome) {
    console.error('No Chrome/Chromium found. Set CHROME_PATH.');
    process.exit(3);
  }

  // 1) regenerate the forks (device-resolution addon + ─-collapse xterm)
  for (const s of ['scripts/patch-addon.mjs', 'scripts/patch-xterm.mjs']) {
    const patch = spawnSync(process.execPath, [R(s)], { stdio: 'inherit' });
    if (patch.status !== 0) process.exit(patch.status || 2);
  }

  // 2) bundle the harness — alias @xterm/xterm to our ─-collapse fork so the
  // reflow check exercises the patched Terminal (same one the webview ships).
  mkdirSync(R('media'), { recursive: true });
  await esbuild.build({
    entryPoints: [R('src/webview/verify-harness.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    outfile: R('media/verify-harness.js'),
    alias: { '@xterm/xterm': R('src/webview/generated/xterm.patched.mjs') },
    logLevel: 'silent',
  });

  // Also bundle the REAL product frontend so we can smoke-test it end to end.
  await esbuild.build({
    entryPoints: [R('src/webview/main.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    outfile: R('media/webview.js'),
    alias: { '@xterm/xterm': R('src/webview/generated/xterm.patched.mjs') },
    logLevel: 'silent',
  });
  copyFileSync(R('node_modules/@xterm/xterm/css/xterm.css'), R('media/xterm.css'));
  copyFileSync(R('src/webview/webview.css'), R('media/webview.css'));

  const xtermCss = readFileSync(R('node_modules/@xterm/xterm/css/xterm.css'), 'utf8');
  const webviewCss = readFileSync(R('media/webview.css'), 'utf8');
  const harnessJs = readFileSync(R('media/verify-harness.js'), 'utf8');
  // image-layer canvases must overlay (absolute), which xterm.css does not do.
  const layerCss =
    '.xterm-image-layer-top,.xterm-image-layer-bottom{position:absolute;left:0;top:0;pointer-events:none;}';

  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', '--force-device-scale-factor=2', '--high-dpi-support=1'],
    defaultViewport: { width: 1000, height: 600, deviceScaleFactor: 2 },
  });
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.error('PAGE ERROR:', e.message));
    await page.setContent(`<!doctype html><html><head><meta charset="utf8"><style>${xtermCss}${layerCss}html,body{margin:0;background:#000}</style></head><body></body></html>`);
    await page.addScriptTag({ content: harnessJs });
    await page.evaluate(() => new Promise((r) => (window.EVOVERIFY ? r() : setTimeout(r, 50))));

    const dpr = await page.evaluate(() => window.devicePixelRatio);
    check('page devicePixelRatio == 2', dpr === 2, `dpr=${dpr}`);

    const png = checkerboard(240, 96, 1).toString('base64'); // 1-px checkerboard

    async function measure(kind) {
      const geo = await page.evaluate((k, b64) => window.EVOVERIFY.run(k, b64), kind, png);
      // screenshot the image's on-screen box (same CSS box for both kinds)
      let shot = null;
      if (geo.imageFound && geo.layerStyleW > 0) {
        const clipW = Math.min(geo.layerStyleW, 300);
        const buf = await page.screenshot({ clip: { x: 0, y: 0, width: clipW, height: Math.min(geo.layerStyleH, 100) } });
        shot = edgeEnergy(decodePNG(buf));
      }
      await page.evaluate(() => window.EVOVERIFY.cleanup());
      return { geo, shot };
    }

    const stock = await measure('stock');
    const patched = await measure('patched');
    console.log('stock  geo:', JSON.stringify(stock.geo));
    console.log('patched geo:', JSON.stringify(patched.geo));

    check('stock addon inserts image layer', stock.geo.imageFound);
    check('patched addon inserts image layer', patched.geo.imageFound);

    // PRIMARY (deterministic): resolution of the layer canvas backing store.
    const sBackVsCss = stock.geo.layerBackingW / stock.geo.cssCanvasW;
    check('stock renders at CSS resolution (backing ≈ css)', near(sBackVsCss, 1, 0.02), `ratio=${sBackVsCss.toFixed(3)}`);

    const pBackVsCss = patched.geo.layerBackingW / patched.geo.cssCanvasW;
    check('patched renders at DEVICE resolution (backing ≈ css*dpr)', near(pBackVsCss, dpr, 0.02), `ratio=${pBackVsCss.toFixed(3)} (want ${dpr})`);
    check('patched layer DISPLAYS at CSS size (style ≈ css)', near(patched.geo.layerStyleW, patched.geo.cssCanvasW, 1.5), `style=${patched.geo.layerStyleW} css=${patched.geo.cssCanvasW}`);
    check('patched cell math is device (device.cell ≈ css.cell*dpr)', near(patched.geo.cellDeviceW, patched.geo.cellCssW * dpr, 1.0), `dev=${patched.geo.cellDeviceW} css=${patched.geo.cellCssW}`);

    // SECONDARY: sharpness of the composited render.
    if (stock.shot != null && patched.shot != null) {
      const ratio = patched.shot / Math.max(stock.shot, 1e-6);
      check('patched render is sharper than stock (edge energy)', ratio >= 1.3, `patched=${patched.shot.toFixed(2)} stock=${stock.shot.toFixed(2)} ratio=${ratio.toFixed(2)}`);
    } else {
      check('patched render is sharper than stock (edge energy)', false, 'no screenshot');
    }

    // Phase 3b reflow gate (pending until the xterm patch is wired).
    const hasReflow = await page.evaluate(() => typeof window.EVOVERIFY.reflowCheck === 'function');
    if (hasReflow) {
      const rc = await page.evaluate(() => window.EVOVERIFY.reflowCheck());
      check('full-width ─ line stays one row after narrowing', rc && rc.ok, rc ? rc.detail : '');
    } else {
      check('full-width ─ line stays one row after narrowing', false, 'Phase 3b not wired yet');
    }
    // INTEGRATION: the REAL product frontend (media/webview.js) renders a
    // kitty image at device resolution end-to-end (mocked acquireVsCodeApi).
    {
      const p2 = await browser.newPage();
      p2.on('pageerror', (e) => console.error('WEBVIEW PAGE ERROR:', e.message));
      await p2.setContent(
        `<!doctype html><html><head><meta charset="utf8"><style>${xtermCss}${layerCss}${webviewCss}</style></head><body><div id="frame"><div id="terminal"></div></div></body></html>`,
      );
      await p2.evaluate(() => {
        window.__posted = [];
        window.acquireVsCodeApi = () => ({
          postMessage: (m) => window.__posted.push(m),
          getState: () => undefined,
          setState: () => undefined,
        });
      });
      await p2.addScriptTag({ content: readFileSync(R('media/webview.js'), 'utf8') });
      // wait for the frontend to post {type:'ready'}
      await p2.waitForFunction(() => (window.__posted || []).some((m) => m.type === 'ready'), { timeout: 5000 });
      const esc = `\x1b_Gf=100,a=T;${png}\x1b\\`;
      await p2.evaluate((d) => window.postMessage(d, '*'), { type: 'data', data: esc });
      await p2.evaluate(() => new Promise((r) => setTimeout(r, 250)));
      const g = await p2.evaluate(() => {
        const c = document.querySelector('canvas.xterm-image-layer-top');
        if (!c) return { found: false };
        const cs = getComputedStyle(c);
        return { found: true, backingW: c.width, styleW: parseFloat(cs.width), dpr: window.devicePixelRatio, ready: (window.__posted || []).some((m) => m.type === 'ready') };
      });
      console.log('webview smoke:', JSON.stringify(g));
      check('real webview posts ready + renders image', g.found && g.ready);
      check('real webview image layer is DEVICE resolution', g.found && near(g.backingW / g.styleW, g.dpr, 0.05), g.found ? `ratio=${(g.backingW / g.styleW).toFixed(3)}` : 'no layer');
      await p2.close();
    }

    // CSP REGRESSION: the real VS Code webview serves a strict
    // `script-src 'nonce-…'` CSP.  The image addon instantiates a WebAssembly
    // base64 decoder for every kitty image, which needs 'wasm-unsafe-eval' —
    // without it Chromium throws and the terminal hangs.  Prove images render
    // UNDER the production CSP, and that omitting the directive surfaces the
    // exact WASM error (so the fix can't silently regress).
    // Inline-safe copy of the shipped bundle (neutralise any "</script>").
    const webviewJsProd = readFileSync(R('media/webview.js'), 'utf8').replace(/<\/script>/gi, '<\\/script>');
    async function underCsp(withWasm) {
      const nonce = 'evocsptestnonce';
      const csp =
        `default-src 'none'; img-src * data: blob:; style-src 'unsafe-inline'; ` +
        `script-src 'nonce-${nonce}'${withWasm ? " 'wasm-unsafe-eval'" : ''}; font-src *`;
      const pg = await browser.newPage();
      await pg.setContent(
        `<!doctype html><html><head><meta charset=utf8>` +
          `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
          `<style>${xtermCss}${layerCss}${webviewCss}</style></head><body>` +
          `<div id="frame"><div id="terminal"></div></div>` +
          `<script nonce="${nonce}">window.__posted=[];window.acquireVsCodeApi=()=>({postMessage:m=>window.__posted.push(m),getState:()=>{},setState:()=>{}});</script>` +
          `<script nonce="${nonce}">${webviewJsProd}</script></body></html>`,
      );
      await pg.waitForFunction(() => (window.__posted || []).some((m) => m.type === 'ready'), { timeout: 5000 }).catch(() => {});
      const esc = `\x1b_Gf=100,a=T;${png}\x1b\\`;
      await pg.evaluate((d) => window.postMessage({ type: 'data', data: d }, '*'), esc);
      await pg.evaluate(() => new Promise((r) => setTimeout(r, 600)));
      const r = await pg.evaluate(() => ({
        imageFound: !!document.querySelector('canvas.xterm-image-layer-top'),
        errors: (window.__posted || []).filter((m) => m.type === 'error').map((m) => m.message),
      }));
      await pg.close();
      return r;
    }
    const withW = await underCsp(true);
    const withoutW = await underCsp(false);
    console.log('under prod CSP  (wasm allowed):', JSON.stringify(withW));
    console.log('under strict CSP (wasm blocked):', JSON.stringify(withoutW));
    check('image renders under production CSP (wasm-unsafe-eval)', withW.imageFound && withW.errors.length === 0);
    check('omitting wasm-unsafe-eval surfaces the WASM CSP error', withoutW.errors.some((m) => /WebAssembly|wasm/i.test(m)));
  } finally {
    await browser.close();
  }

  const passed = results.every((r) => r.ok);
  console.log('\n' + results.filter((r) => !r.ok).length + ' failing check(s).');
  if (passed) {
    console.log('DESIGN_A_VERIFIED');
    process.exit(0);
  }
  process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
