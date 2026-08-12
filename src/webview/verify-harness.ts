// verify-harness.ts — browser-side harness for the Design A verification.
//
// Bundled by esbuild (IIFE, platform=browser) and loaded into a headless
// Chromium at devicePixelRatio=2.  It creates an xterm.js terminal, loads
// EITHER the stock @xterm/addon-image OR our device-resolution fork, writes a
// kitty graphics escape carrying a test PNG, and reports the geometry of the
// image-layer canvas so the driver can prove the fork renders at DEVICE
// resolution while the stock addon renders at CSS resolution.
//
// It also exposes a helper to measure separator-line reflow behaviour once the
// xterm reflow patch (Phase 3b) is wired.

import { Terminal } from '@xterm/xterm';
import { ImageAddon as StockImageAddon } from '@xterm/addon-image';
import { ImageAddon as PatchedImageAddon } from './generated/addon-image.patched.mjs';

type Kind = 'stock' | 'patched';

interface Geometry {
  dpr: number;
  cssCanvasW: number;
  cssCanvasH: number;
  cellCssW: number;
  cellDeviceW: number;
  layerBackingW: number;
  layerBackingH: number;
  layerStyleW: number;
  layerStyleH: number;
  imageFound: boolean;
}

function raf(n: number): Promise<void> {
  return new Promise((res) => {
    let i = 0;
    const step = () => (++i >= n ? res() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  });
}

function makeKittyEscape(b64: string, extra: string): string {
  // Single-chunk transmit+display (our PNGs here are small).
  const ESC = '\x1b';
  return `${ESC}_Gf=100,a=T${extra};${b64}${ESC}\\`;
}

async function run(kind: Kind, pngB64: string): Promise<Geometry> {
  const host = document.createElement('div');
  host.style.position = 'absolute';
  host.style.left = '0';
  host.style.top = '0';
  host.style.width = '900px';
  host.style.height = '480px';
  document.body.appendChild(host);

  const term = new Terminal({
    cols: 80,
    rows: 24,
    fontSize: 14,
    fontFamily: 'monospace',
    // Keep the DOM renderer (default): it populates dimensions.css AND
    // dimensions.device (= css * dpr), which is all the image addon needs.
    allowProposedApi: true,
  });
  const AddonCtor = kind === 'patched' ? PatchedImageAddon : StockImageAddon;
  // Only the kitty path is exercised; disable sixel/iip so their CSS-space
  // code never runs (matches how the real webview constructs the addon).
  const image = new AddonCtor({ sixelSupport: false, iipSupport: false } as any);
  term.loadAddon(image);
  term.open(host);
  await raf(3);

  // Place the image at the top-left and write it.
  term.write('\x1b[H');
  await new Promise<void>((res) => term.write(makeKittyEscape(pngB64, ''), res));
  // Force a few render passes so the addon inserts + draws its layer canvas.
  (term as any)._core?._renderService?.refreshRows?.(0, term.rows - 1);
  await raf(5);

  const dims = (image as any)._renderer?.dimensions;
  const layer = host.querySelector('canvas.xterm-image-layer-top') as HTMLCanvasElement | null;
  const cs = layer ? getComputedStyle(layer) : null;

  const geo: Geometry = {
    dpr: window.devicePixelRatio,
    cssCanvasW: dims?.css?.canvas?.width ?? -1,
    cssCanvasH: dims?.css?.canvas?.height ?? -1,
    cellCssW: dims?.css?.cell?.width ?? -1,
    cellDeviceW: dims?.device?.cell?.width ?? -1,
    layerBackingW: layer ? layer.width : -1,
    layerBackingH: layer ? layer.height : -1,
    layerStyleW: cs ? parseFloat(cs.width) : -1,
    layerStyleH: cs ? parseFloat(cs.height) : -1,
    imageFound: !!layer,
  };

  // Leave the terminal in the DOM so the driver can screenshot it for the
  // secondary sharpness metric; the driver disposes between runs.
  (window as any).__lastTerm = term;
  (window as any).__lastHost = host;
  return geo;
}

// ---- Phase 3b: separator (─) reflow collapse -------------------------------

function countHrRows(term: Terminal): { rows: number; wrappedHr: number } {
  const buf = term.buffer.active;
  let rows = 0;
  let wrappedHr = 0;
  for (let i = 0; i < buf.length; i++) {
    const line = buf.getLine(i);
    if (!line) continue;
    const s = line.translateToString(true); // trimRight
    if (s.length > 0 && [...s].every((c) => c === '\u2500')) {
      rows++;
      if (line.isWrapped) wrappedHr++;
    }
  }
  return { rows, wrappedHr };
}

async function reflowScenario(collapse: boolean): Promise<{ rows: number; wrappedHr: number }> {
  (window as any).__evoCollapseHR = collapse;
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:0;top:520px;width:900px;height:260px';
  document.body.appendChild(host);
  const term = new Terminal({ cols: 80, rows: 10, fontSize: 14, fontFamily: 'monospace', scrollback: 200, allowProposedApi: true });
  term.open(host);
  await raf(2);
  await new Promise<void>((res) => term.write('\u2500'.repeat(80) + '\r\nhello world\r\n', res));
  await raf(2);
  term.resize(40, 10); // narrow -> triggers reflow
  await raf(2);
  const c = countHrRows(term);
  term.dispose();
  host.remove();
  return c;
}

async function reflowCheck(): Promise<{ ok: boolean; detail: string }> {
  const on = await reflowScenario(true); // patch active (default)
  const off = await reflowScenario(false); // patch disabled -> stock xterm reflow
  (window as any).__evoCollapseHR = true;
  const ok = on.rows === 1 && on.wrappedHr === 0 && off.rows >= 2;
  return {
    ok,
    detail: `patched: hr-rows=${on.rows} (wrapped ${on.wrappedHr}); unpatched: hr-rows=${off.rows}`,
  };
}

function cleanup(): void {
  const t = (window as any).__lastTerm as Terminal | undefined;
  const h = (window as any).__lastHost as HTMLElement | undefined;
  try {
    t?.dispose();
  } catch {
    /* ignore */
  }
  h?.remove();
  (window as any).__lastTerm = undefined;
  (window as any).__lastHost = undefined;
}

(window as any).EVOVERIFY = { run, cleanup, reflowCheck };
