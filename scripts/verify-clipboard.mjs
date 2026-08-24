// verify-clipboard.mjs — mechanical proof that ⌘C/⌘V are OUR gestures in the
// math-mode webview terminal, not keystrokes for evo.
//
// The bug this guards: xterm runs with the kitty keyboard protocol enabled, so
// once evo turns it on (CSI > 1 u) every modified key is encoded and forwarded
// — ⌘V leaves as CSI 118;9u, which evo reads as (:super #\v) and answers with
// its "attach the clipboard image" path instead of pasting text, while ⌘C is
// swallowed with nothing copied.
//
// This drives the REAL shipped frontend (media/webview.js) in a headless
// Chrome with a mocked acquireVsCodeApi, exactly like the webview integration
// leg of verify-design-a.mjs, and asserts:
//   1. with kitty enabled, an unrelated chord (⌘X) IS still encoded — proof the
//      protocol is live and the test is not passing vacuously;
//   2. ⌘V emits NO pty input, and instead posts {type:'paste'} to the host;
//   3. the host's {type:'paste-text'} reply reaches the pty as a bracketed
//      paste of that text;
//   4. an image-only clipboard (readText() === '') still yields an EMPTY
//      bracketed paste — evo's signal to attach the clipboard image;
//   5. ⌘C emits no pty input and posts {type:'copy'} with the selected text.
//
// Prints CLIPBOARD_VERIFIED and exits 0 iff every gate passes.

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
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
if (!chrome) {
  console.error('verify-clipboard: no Chrome/Chromium found (set CHROME_PATH)');
  process.exit(2);
}
for (const f of ['media/webview.js', 'media/xterm.css', 'media/webview.css']) {
  if (!existsSync(R(f))) {
    console.error(`verify-clipboard: ${f} missing — run "npm run patch && node scripts/build-webview.mjs"`);
    process.exit(2);
  }
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const xtermCss = readFileSync(R('media/xterm.css'), 'utf8');
const webviewCss = readFileSync(R('media/webview.css'), 'utf8');
const frontend = readFileSync(R('media/webview.js'), 'utf8');

const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ['--no-sandbox'],
  defaultViewport: { width: 900, height: 500, deviceScaleFactor: 1 },
});

try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('PAGE ERROR:', e.message));
  await page.setContent(
    `<!doctype html><html><head><meta charset="utf8"><style>${xtermCss}${webviewCss}</style></head><body><div id="frame"><div id="terminal"></div></div></body></html>`,
  );
  await page.evaluate(() => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({
      postMessage: (m) => window.__posted.push(m),
      getState: () => undefined,
      setState: () => undefined,
    });
  });
  await page.addScriptTag({ content: frontend });
  await page.waitForFunction(() => (window.__posted || []).some((m) => m.type === 'ready'), {
    timeout: 5000,
  });

  // Helpers inside the page: send pty bytes, dispatch a chord at the textarea
  // (where xterm listens), and read back what was posted to the host since a
  // given mark.
  await page.evaluate(() => {
    window.__mark = () => window.__posted.length;
    window.__since = (n) => window.__posted.slice(n);
    window.__inputSince = (n) =>
      window.__posted
        .slice(n)
        .filter((m) => m.type === 'input')
        .map((m) => m.data)
        .join('');
    window.__fromHost = (msg) => window.postMessage(msg, '*');
    window.__chord = (key, code, keyCode) => {
      const ta = document.querySelector('.xterm-helper-textarea');
      const opts = {
        key,
        code,
        keyCode,
        which: keyCode,
        metaKey: true,
        bubbles: true,
        cancelable: true,
      };
      ta.dispatchEvent(new KeyboardEvent('keydown', opts));
      ta.dispatchEvent(new KeyboardEvent('keyup', opts));
    };
    window.__settle = () => new Promise((r) => setTimeout(r, 60));
  });

  // evo's own terminal setup: bracketed paste + kitty disambiguation.
  await page.evaluate(() => window.__fromHost({ type: 'data', data: '\x1b[?2004h\x1b[>1u' }));
  await page.evaluate(() => window.__settle());

  // 1. control: an unhandled chord still goes out as a kitty sequence.
  const ctrl = await page.evaluate(async () => {
    const n = window.__mark();
    window.__chord('x', 'KeyX', 88);
    await window.__settle();
    return window.__inputSince(n);
  });
  check(
    'kitty protocol live: ⌘X still encodes to CSI 120;9u',
    ctrl === '\x1b[120;9u',
    JSON.stringify(ctrl),
  );

  // 2. ⌘V: nothing to the pty, a paste request to the host.
  const v = await page.evaluate(async () => {
    const n = window.__mark();
    window.__chord('v', 'KeyV', 86);
    await window.__settle();
    return { input: window.__inputSince(n), msgs: window.__since(n).map((m) => m.type) };
  });
  check('⌘V sends no keystroke to evo', v.input === '', JSON.stringify(v.input));
  check('⌘V asks the host for the clipboard', v.msgs.includes('paste'), JSON.stringify(v.msgs));

  // 3. the host's reply arrives as a bracketed paste of the clipboard text.
  const text = await page.evaluate(async () => {
    const n = window.__mark();
    window.__fromHost({ type: 'paste-text', text: 'x = 1\n' });
    await window.__settle();
    return window.__inputSince(n);
  });
  check(
    'clipboard text pastes bracketed, CR-normalized',
    text === '\x1b[200~x = 1\r\x1b[201~',
    JSON.stringify(text),
  );

  // 4. image-only clipboard: empty text -> EMPTY bracketed paste (evo attaches
  //    the clipboard image from that).
  const empty = await page.evaluate(async () => {
    const n = window.__mark();
    window.__fromHost({ type: 'paste-text', text: '' });
    await window.__settle();
    return window.__inputSince(n);
  });
  check(
    'image clipboard still reaches evo as an empty bracketed paste',
    empty === '\x1b[200~\x1b[201~',
    JSON.stringify(empty),
  );

  // 5. ⌘C: nothing to the pty, the selection to the host.  The selection is
  //    made the way a user makes one — dragging the mouse across the row.
  await page.evaluate(async () => {
    window.__fromHost({ type: 'data', data: 'hello math' });
    await window.__settle();
  });
  const box = await page.evaluate(() => {
    const r = document.querySelector('.xterm-screen').getBoundingClientRect();
    return { x: r.x, y: r.y };
  });
  await page.mouse.move(box.x + 2, box.y + 6);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 6, { steps: 8 });
  await page.mouse.up();
  const c = await page.evaluate(async () => {
    await window.__settle();
    const n = window.__mark();
    window.__chord('c', 'KeyC', 67);
    await window.__settle();
    return { input: window.__inputSince(n), msgs: window.__since(n) };
  });
  check('⌘C sends no keystroke to evo', c.input === '', JSON.stringify(c.input));
  const copyMsg = c.msgs.find((m) => m.type === 'copy');
  check(
    '⌘C posts the selection to the host clipboard',
    !!copyMsg && /hello math/.test(copyMsg.text || ''),
    copyMsg ? JSON.stringify(copyMsg.text) : 'no copy message',
  );
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
if (failed.length) {
  console.error(`\n${failed.length} check(s) failed`);
  process.exit(1);
}
console.log('\nCLIPBOARD_VERIFIED');
