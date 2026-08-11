// patch-addon.mjs — fork @xterm/addon-image to render images at DEVICE
// resolution instead of CSS resolution.
//
// WHY: VS Code's terminal (and stock xterm.js) draw terminal images into a
// canvas whose backing store is sized in CSS pixels (dimensions.css.canvas),
// blitting 1 image-px -> 1 CSS-px.  On a HiDPI/Retina display (devicePixelRatio
// >= 2) the compositor then upscales that CSS-resolution canvas to the physical
// panel, so every image (our LaTeX math PNGs included) is permanently soft and
// no amount of DPI/supersampling on the sender side can beat it — a bigger PNG
// just occupies more cells at the same sharpness.  xterm's OWN text renderer
// avoids this by sizing its canvas to dimensions.device.canvas (dpr-scaled);
// the image addon simply never does.
//
// FIX: rewrite the addon's shared ImageRenderer (and the kitty handler's
// cell-size math, which must stay coherent with the renderer or the cursor
// desyncs) to operate in DEVICE pixels: the image-layer canvas backing store is
// sized to device.canvas and styled down to css.canvas, and every cell unit is
// device.cell.  Then 1 image-px -> 1 device-px == crisp, and supersampling
// finally helps.  We construct the addon with sixel/iip disabled so only the
// kitty path (what evo emits) is live; the IIP ReportCellSize / XTSMGRAPHICS
// css.* sites are never executed and are deliberately left untouched.
//
// This is a reproducible, version-pinned codemod on the SELF-CONTAINED compiled
// ESM bundle (no external runtime imports).  Every replacement asserts its
// target exists exactly as expected and fails loudly if a future @xterm/
// addon-image bump changes the emitted code — that is the signal to re-verify
// and update this script.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const SRC = resolve(root, 'node_modules/@xterm/addon-image/lib/addon-image.mjs');
const OUT_DIR = resolve(root, 'src/webview/generated');
const OUT = resolve(OUT_DIR, 'addon-image.patched.mjs');

let code = readFileSync(SRC, 'utf8');

// Each edit: a human name, the exact `find` string (asserted to occur exactly
// `count` times), and the `replace`.
const edits = [
  {
    name: 'ImageRenderer.cellSize -> device.cell',
    count: 1,
    find: 'get cellSize(){return{width:this.dimensions?.css.cell.width||-1,height:this.dimensions?.css.cell.height||-1}}',
    replace: 'get cellSize(){return{width:this.dimensions?.device.cell.width||-1,height:this.dimensions?.device.cell.height||-1}}',
  },
  {
    name: 'ImageRenderer.clearLines -> device.cell/device.canvas',
    count: 1,
    find: 'clearLines(t,i,A){let r=t*(this.dimensions?.css.cell.height||0),a=this.dimensions?.css.canvas.width||0,n=(i+1-t)*(this.dimensions?.css.cell.height||0);',
    replace: 'clearLines(t,i,A){let r=t*(this.dimensions?.device.cell.height||0),a=this.dimensions?.device.canvas.width||0,n=(i+1-t)*(this.dimensions?.device.cell.height||0);',
  },
  {
    name: 'ImageRenderer.rescaleCanvas -> device backing store + css style downscale',
    count: 1,
    find: 'rescaleCanvas(){let t=this.dimensions?.css.canvas.width||0,i=this.dimensions?.css.canvas.height||0;for(let A of this._layers.values())(A.canvas.width!==t||A.canvas.height!==i)&&(A.canvas.width=t,A.canvas.height=i)}',
    replace: 'rescaleCanvas(){let t=this.dimensions?.device.canvas.width||0,i=this.dimensions?.device.canvas.height||0,Cw=this.dimensions?.css.canvas.width||0,Ch=this.dimensions?.css.canvas.height||0;for(let A of this._layers.values())(A.canvas.width!==t||A.canvas.height!==i||A.canvas.style.width!==Cw+"px")&&(A.canvas.width=t,A.canvas.height=i,A.canvas.style.width=Cw+"px",A.canvas.style.height=Ch+"px")}',
  },
  {
    name: 'ImageRenderer.insertLayerToDom -> device backing store + css style downscale',
    count: 1,
    find: 'let i=s.createCanvas(this.document,this.dimensions?.css.canvas.width||0,this.dimensions?.css.canvas.height||0);',
    replace: 'let i=s.createCanvas(this.document,this.dimensions?.device.canvas.width||0,this.dimensions?.device.canvas.height||0);i.style.width=(this.dimensions?.css.canvas.width||0)+"px",i.style.height=(this.dimensions?.css.canvas.height||0)+"px";',
  },
  {
    name: 'KittyGraphicsHandler cell size -> device.cell (cursor/column coherence)',
    count: 1,
    find: 'let I=this._renderer.dimensions?.css.cell.width||w.width,_=this._renderer.dimensions?.css.cell.height||w.height',
    replace: 'let I=this._renderer.dimensions?.device.cell.width||w.width,_=this._renderer.dimensions?.device.cell.height||w.height',
  },
];

for (const e of edits) {
  const n = code.split(e.find).length - 1;
  if (n !== e.count) {
    console.error(`\n[patch-addon] FAILED: "${e.name}"`);
    console.error(`  expected ${e.count} occurrence(s) of the target, found ${n}.`);
    console.error(`  The upstream @xterm/addon-image bundle changed; re-verify the`);
    console.error(`  device-resolution patch against the new code and update this script.`);
    process.exit(2);
  }
  code = code.split(e.find).join(e.replace);
}

// Sanity: the patched bundle must reference device dims and keep css only for
// the style-downscale we added.
if (!code.includes('device.canvas.width') || !code.includes('device.cell.width')) {
  console.error('[patch-addon] FAILED: device dimensions missing after patch.');
  process.exit(2);
}

mkdirSync(OUT_DIR, { recursive: true });
const banner =
  '// GENERATED by scripts/patch-addon.mjs from @xterm/addon-image — DO NOT EDIT.\n' +
  '// Device-resolution fork of the image addon (see the script for rationale).\n';
writeFileSync(OUT, banner + code);
console.log(`[patch-addon] applied ${edits.length} edits -> ${OUT}`);
