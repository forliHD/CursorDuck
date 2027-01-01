// Drives the packaged extension in real browsers.
//   node tests/e2e.mjs chrome|firefox [name filter]
// Tests the zip from dist/ plus the test bridge. The clock, season and day
// change are moved through the bridge, in the world the content scripts run in.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const BROWSER = process.argv[2] || 'chrome';
const FILTER = process.argv[3] || '';
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version;
const FIREFOX = BROWSER === 'firefox';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── test copy of the package: the shipped zip, plus the bridge ──────────
function testPackage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-duck-e2e-'));
  const zip = path.join(ROOT, 'dist', `cursor-duck-${FIREFOX ? 'firefox' : 'chrome'}-${VERSION}.zip`);
  execFileSync('unzip', ['-q', zip, '-d', dir]);
  fs.copyFileSync(path.join(HERE, 'bridge.js'), path.join(dir, 'src', 'test-bridge.js'));
  const mf = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  mf.content_scripts[0].js.unshift('src/test-bridge.js');
  if (FIREFOX) {
    // WebDriver BiDi won't navigate to moz-extension:// URLs, the extension itself can
    fs.writeFileSync(path.join(dir, 'src', 'test-bg.js'),
      "chrome.runtime.onMessage.addListener(function (m, s, r) {\n" +
      "  if (!m || m.type !== 'test:open') return undefined;\n" +
      "  chrome.tabs.update(s.tab.id, { url: chrome.runtime.getURL(m.path) });\n" +
      "  return undefined;\n" +
      "});\n");
    mf.background.scripts.push('src/test-bg.js');
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(mf, null, 2));
  return dir;
}

// An extension page in a tab of its own.
async function openExtPage(from, rel) {
  const url = await duck(from, 'getURL', rel);
  let p;
  if (FIREFOX) {
    // the same tab goes there, asked from inside the extension
    p = from;
    await duck(from, 'openExt', rel);
    await until(() => p.evaluate(() => location.href).then((h) => h === url).catch(() => false), 'the extension page', 5000, 120);
  } else {
    p = await browser.newPage();
    await p.goto(url, { waitUntil: 'load' });
  }
  openPages.add(p);
  if (p !== from) {
    p.errors = [];
    p.on('pageerror', (e) => p.errors.push(String(e)));
  }
  await p.bringToFront().catch(() => {});
  return p;
}

// The website is served with its own content security policy (site/_headers),
// so a test page refuses what the real one would refuse.
function siteHeaders() {
  const m = /^\s*Content-Security-Policy:\s*(.+)$/m.exec(fs.readFileSync(path.join(ROOT, 'site', '_headers'), 'utf8'));
  return m ? { 'content-security-policy': m[1].trim() } : {};
}

function serve(root = path.join(HERE, 'fixtures'), headers = {}) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      let rel = path.posix.normalize(url.pathname).replace(/^\/+/, '');
      if (rel === '' || rel.endsWith('/')) rel += root.endsWith('fixtures') ? 'page.html' : 'index.html';
      const file = path.join(root, rel);
      fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404); res.end(); return; }
        const type = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.png': 'image/png' }[path.extname(file)] || 'text/html; charset=utf-8';
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...headers });
        res.end(buf);
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

// ── plumbing ────────────────────────────────────────────────────────────
async function duck(page, cmd, ...args) {
  const raw = await page.evaluate((c, a, limit) => new Promise((resolve, reject) => {
    const id = Math.random();
    const t = setTimeout(() => { window.removeEventListener('message', on); reject(new Error('bridge timeout: ' + c)); }, limit);
    function on(ev) {
      if (!ev.data || ev.data.__duckTestReply !== id) return;
      window.removeEventListener('message', on);
      clearTimeout(t);
      resolve(ev.data.value);
    }
    window.addEventListener('message', on);
    window.postMessage({ __duckTest: id, cmd: c, args: a }, '*');
  }), cmd, args, cmd === 'soak' ? 120000 : 5000);
  const v = JSON.parse(raw);
  if (v && v.__error) throw new Error(cmd + ': ' + v.__error);
  return v;
}
const state = (page) => duck(page, 'state');

async function until(fn, what, ms = 8000, step = 60) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(step);
  }
  throw new Error('timed out waiting for ' + what);
}

const CALM = {
  enabled: true, follow: true, peck: false, playfulness: 0, ducklings: 0, feed: true, escHide: true,
  effects: true, sound: false, disabledHosts: [], sleepAfter: 60, distance: 1, size: 1, model: 'mallard'
};

let browser, base, siteBase;
const openPages = new Set();

// A fresh page with a quiet duck. Today's gift is out of the way unless a test wants it.
async function open(opts = {}) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 720, hasTouch: !!opts.touch }).catch(() => {});
  openPages.add(page);
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  await page.goto(base + (opts.path || '/page.html') + (opts.hash || ''), { waitUntil: 'load' });
  await until(() => page.evaluate(() => document.documentElement.getAttribute('data-duck-bridge') === '1'), 'bridge');
  await until(() => state(page), 'engine');
  await duck(page, 'storageSet', 'sync', { ...CALM, ...(opts.cfg || {}) });
  await duck(page, 'storageSet', 'local', { stats: { pets: 0, pecks: 0 } });
  // today's gift stays out of every test that doesn't ask for it: a real claim
  // arrives after 3 s and would walk through whatever the test is looking at
  if (!opts.claims) await noGiftToday(page);
  await until(async () => { const s = await state(page); return s.cfg.playfulness === (opts.cfg?.playfulness ?? 0); }, 'settings to arrive');
  await page.bringToFront().catch(() => {});
  return page;
}
async function close(page) { openPages.delete(page); await page.close().catch(() => {}); }

// Park the cursor, then let her settle next to it.
async function settle(page, x = 700, y = 450) {
  await page.mouse.move(x, y);
  await until(async () => {
    const s = await state(page);
    // stopped, not just near: a glide carries her off between reading her position and the press
    return (s.state === 'idle' || s.state === 'look' || s.state === 'bob') && s.speed < 25 &&
      Math.hypot(s.x - x, s.y - y) < s.r * 3.2 ? s : null;
  }, 'her to catch up', 9000);
  return state(page);
}

// The spot on her that counts as "on her".
const onHer = (s) => ({ x: s.x, y: s.y - s.r * 0.75 });

// Today is settled: counted, and its gift is out. The content script keeps quiet if storage says so.
async function noGiftToday(page) {
  const day = await duck(page, 'today');
  await duck(page, 'storageSet', 'local', {
    gifts: { last: day, total: 0, counts: {} }, days: { last: day, streak: 1, best: 1, total: 1 }
  });
}

// What storage.local holds: the day counter, the family.
const local = async (page, keys) => duck(page, 'storageGet', 'local', keys);
const daysOf = async (page) => (await local(page, { days: null })).days;
const broodOf = async (page) => (await local(page, { brood: null })).brood;
// What 1.9.0 leaves behind: the streak in the play counters, no `days`, no `brood`.
async function as190(page, stats, gifts) {
  await duck(page, 'storageClear', 'local');
  await duck(page, 'storageSet', 'local', { stats: { pets: 3, pecks: 1, ...stats }, ...(gifts ? { gifts } : {}) });
}

const results = [];
async function test(name, fn, opts = {}) {
  if (FILTER && !name.includes(FILTER)) return;
  if (opts.chromeOnly && FIREFOX) {
    results.push({ name, skipped: true });
    console.log('  skip ' + name + ' (' + opts.why + ')');
    return;
  }
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log('  ok   ' + name + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)');
  } catch (e) {
    results.push({ name, ok: false, error: String(e.message || e) });
    console.log('  FAIL ' + name + '\n       ' + String(e.message || e).split('\n').slice(0, 6).join('\n       '));
  }
  for (const p of [...openPages]) await close(p);
}

// ── tests ───────────────────────────────────────────────────────────────
async function run() {
  console.log(`\n${BROWSER}: ${await browser.version()}\n`);

  console.log('Fresh install');

  await test('install: the background page fills in the defaults, Esc switch included', async () => {
    const page = await browser.newPage();
    openPages.add(page);
    await page.goto(base + '/page.html', { waitUntil: 'load' });
    await until(() => page.evaluate(() => document.documentElement.getAttribute('data-duck-bridge') === '1'), 'bridge');
    const all = await until(async () => {
      const v = await duck(page, 'storageGet', 'sync', null);
      return v && 'model' in v ? v : null;
    }, 'defaults in storage', 4000);
    assert.equal(all.escHide, true);
    assert.equal(all.edge, false);
    assert.equal(all.randomOnStart, false);
    if (FIREFOX) {
      // BiDi lists it as about:blank, so count the tabs: blank start tab, this one, the welcome page.
      // The tab is created right after the defaults are written; give it a moment to show up.
      await until(async () => (await browser.pages()).length >= 3, 'the welcome page to open', 5000);
    } else {
      assert.ok((await browser.pages()).some((p) => p.url().endsWith('/welcome/welcome.html')), 'the welcome page opened');
    }
  });

  await test('update: going from 1.9.0 opens the update page, a patch does not', async () => {
    // the rule itself, fed the way onInstalled would feed it
    const src = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    assert.ok(src.includes('prev[0] !== cur2[0] || prev[1] !== cur2[1]'));
    const opens = (prev, cur) => { const a = prev.split('.'), b = cur.split('.'); return a[0] !== b[0] || a[1] !== b[1]; };
    assert.equal(opens('1.10.0', '1.11.0'), true);
    assert.equal(opens('1.8.1', '1.11.0'), true);
    assert.equal(opens('1.11.0', '1.11.1'), false);
  });

  // Keep today's gift from walking through the tests below; the gift group sets its own days.
  {
    const p = await open();
    await noGiftToday(p);
    await close(p);
  }

  console.log('Dragging');

  await test('drag: press and pull picks her up, she follows, the page sees no drag', async () => {
    const page = await open();
    const s = await settle(page);
    const at = onHer(s);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    const before = await page.evaluate(() => ({ ...window.__log }));
    await page.mouse.move(at.x - 60, at.y - 40, { steps: 6 });
    const mid = await until(async () => { const c = await state(page); return c.state === 'dragged' ? c : null; }, 'state dragged', 2000);
    assert.equal(mid.drag.active, true);
    await page.mouse.move(at.x - 240, at.y - 120, { steps: 12 });
    await sleep(350);
    const held = await state(page);
    assert.equal(held.state, 'dragged');
    // the spot she was grabbed by stays under the cursor (the legs lift the body by walk * 0.9 r)
    const wantX = at.x - 240 + held.drag.offX, wantY = at.y - 120 + held.drag.offY + held.walk * held.r * 0.9;
    assert.ok(Math.hypot(held.x - wantX, held.y - wantY) < held.r * 0.5,
      `follows the cursor: at ${held.x},${held.y}, want ${wantX},${wantY}`);
    assert.ok(Math.hypot(held.drag.offX, held.drag.offY) < held.r * 2.2, 'and she was grabbed where the press was');
    const during = await page.evaluate(() => ({ ...window.__log, sel: String(getSelection()) }));
    assert.equal(during.sel, '', 'no text got selected');
    assert.ok(during.mousemove - before.mousemove <= 2, `page saw ${during.mousemove - before.mousemove} mouse moves`);
    await page.mouse.up();
    const after = await until(async () => { const c = await state(page); return c.state === 'dragback' ? c : null; }, 'dragback', 2000);
    assert.ok(after.home, 'knows where home is');
    assert.ok(Math.hypot(after.home.x - s.x, after.home.y - s.y) < s.r, 'home is where she was grabbed');
    const end = await page.evaluate(() => window.__log.mouseup);
    assert.ok(end > before.mouseup, 'the page got its mouseup');
    assert.deepEqual(page.errors, []);
  });

  await test('drag: after release she paddles back to where she was, then follows again', async () => {
    const page = await open();
    const s = await settle(page);
    const at = onHer(s);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x - 280, at.y - 180, { steps: 10 });
    await sleep(250);
    await page.mouse.up();
    // cursor goes elsewhere on purpose: she still goes home first
    await page.mouse.move(150, 650, { steps: 5 });
    const passed = await until(async () => {
      const c = await state(page);
      return c.state !== 'dragback' && c.state !== 'dragged' ? c : null;
    }, 'her to finish the way back', 10000);
    assert.ok(Math.hypot(passed.x - s.x, passed.y - s.y) < s.r * 2.2, `back at her spot: off by ${Math.hypot(passed.x - s.x, passed.y - s.y)}`);
    await until(async () => { const c = await state(page); return Math.hypot(c.x - 150, c.y - 650) < c.r * 4 ? c : null; }, 'her to follow again', 9000);
    const c = await state(page);
    assert.equal(c.stats.drags, 1, 'counted once');
  });

  await test('drag: a link under her is not clicked by the release', async () => {
    const page = await open();
    const box = await page.evaluate(() => { const r = document.getElementById('link').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await settle(page, box.x + 60, box.y + 60);
    const r = (await state(page)).r;
    await duck(page, 'place', box.x, box.y + r * 0.75);
    await sleep(30);
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    await page.mouse.move(box.x + 80, box.y + 60, { steps: 8 });
    await sleep(150);
    await page.mouse.move(box.x + 2, box.y + 1, { steps: 6 });     // back over the link
    await page.mouse.up();
    await sleep(120);
    const log = await page.evaluate(() => ({ click: window.__log.click, hash: location.hash }));
    assert.deepEqual(log.click, [], 'no click reached the page');
    assert.equal(log.hash, '', 'no navigation');
  });

  await test('drag: a plain click on her still reaches the link underneath', async () => {
    const page = await open();
    const box = await page.evaluate(() => { const r = document.getElementById('link').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await settle(page, box.x + 60, box.y + 60);
    const r = (await state(page)).r;
    await duck(page, 'place', box.x, box.y + r * 0.75);
    await sleep(30);
    await page.mouse.click(box.x, box.y);
    await sleep(100);
    const log = await page.evaluate(() => ({ click: window.__log.click, hash: location.hash }));
    assert.deepEqual(log.click, ['link']);
    assert.equal(log.hash, '#clicked');
    const c = await state(page);
    assert.notEqual(c.state, 'dragged');
    assert.equal(c.drag, null, 'nothing left armed');
  });

  await test('drag: away from her, text selection and links work as ever', async () => {
    const page = await open();
    await settle(page, 800, 600);
    const t = await page.evaluate(() => { const r = document.getElementById('text').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    await page.mouse.move(t.x + 4, t.y + 12);
    await page.mouse.down();
    const before = await page.evaluate(() => window.__log.mousemove);
    await page.mouse.move(t.x + t.w * 0.8, t.y + t.h * 0.6, { steps: 10 });
    const during = await state(page);
    assert.equal(during.state === 'dragged', false, 'not grabbed');
    assert.equal(during.drag, null);
    await page.mouse.up();
    const sel = await page.evaluate(() => String(getSelection()).length);
    assert.ok(sel > 30, `selected ${sel} characters`);
    const moves = await page.evaluate(() => window.__log.mousemove);
    assert.ok(moves - before >= 5, 'page saw the mouse moves');
    await page.evaluate(() => getSelection().removeAllRanges());
    const l = await page.evaluate(() => { const r = document.getElementById('link').getBoundingClientRect(); return { x: r.left + 5, y: r.top + 5 }; });
    await page.mouse.click(l.x, l.y);
    await sleep(80);
    assert.equal(await page.evaluate(() => location.hash), '#clicked');
  });

  await test('drag: a press on her over a text field stays with the field', async () => {
    const page = await open();
    const b = await page.evaluate(() => { const r = document.getElementById('input').getBoundingClientRect(); return { x: r.left + 40, y: r.top + 10 }; });
    await settle(page, b.x + 70, b.y + 70);
    const r = (await state(page)).r;
    await duck(page, 'place', b.x, b.y + r * 0.75);
    await sleep(30);
    await page.mouse.move(b.x, b.y);
    await page.mouse.down();
    await page.mouse.move(b.x + 60, b.y, { steps: 6 });
    const c = await state(page);
    await page.mouse.up();
    assert.notEqual(c.state, 'dragged');
    assert.equal(c.drag, null);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'input');
  });

  const overText = async (page) => {
    // the middle of the first line of the paragraph, with her right on top of it
    const t = await page.evaluate(() => { const r = document.getElementById('text').getBoundingClientRect(); return { x: r.left + 200, y: r.top + 12 }; });
    await settle(page, t.x + 90, t.y + 140);
    const r = (await state(page)).r;
    await duck(page, 'place', t.x, t.y + r * 0.75);
    await sleep(30);
    return t;
  };

  await test('drag: a double-click on a word under her still selects it', async () => {
    const page = await open();
    const t = await overText(page);
    await page.mouse.click(t.x, t.y, { count: 2 });
    await sleep(60);
    const sel = await page.evaluate(() => String(getSelection()).trim());
    assert.ok(sel.length > 1 && !sel.includes(' '), `selected “${sel}”`);
    assert.equal((await state(page)).drag, null);
  });

  await test('drag: pulling her off the text leaves nothing selected', async () => {
    const page = await open();
    const t = await overText(page);
    await page.mouse.move(t.x, t.y);
    await page.mouse.down();
    await page.mouse.move(t.x + 150, t.y + 12, { steps: 12 });
    await until(async () => (await state(page)).state === 'dragged', 'dragged', 2000);
    await page.mouse.move(t.x + 320, t.y + 40, { steps: 12 });
    assert.equal(await page.evaluate(() => String(getSelection())), '', 'nothing while dragging');
    await page.mouse.up();
    await sleep(80);
    assert.equal(await page.evaluate(() => String(getSelection())), '', 'nothing after the release');
  });

  await test('drag: let go by a popup trick, the rest of the gesture still does nothing to the page', async () => {
    const page = await open();
    const box = await page.evaluate(() => { const r = document.getElementById('link').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await settle(page, box.x + 60, box.y + 60);
    const r = (await state(page)).r;
    await duck(page, 'place', box.x, box.y + r * 0.75);
    await sleep(30);
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    await page.mouse.move(box.x + 30, box.y + 20, { steps: 5 });
    await until(async () => (await state(page)).state === 'dragged', 'dragged', 2000);
    await duck(page, 'trigger', 'quack', 1);
    await sleep(150);                                    // long past the short click guard
    const t = await page.evaluate(() => { const b = document.getElementById('text').getBoundingClientRect(); return { x: b.left + 100, y: b.top + 20 }; });
    await page.mouse.move(t.x, t.y, { steps: 6 });
    assert.equal(await page.evaluate(() => String(getSelection())), '', 'no selection');
    await page.mouse.move(box.x, box.y, { steps: 6 });
    await page.mouse.up();
    await sleep(120);
    const log = await page.evaluate(() => ({ click: window.__log.click, hash: location.hash }));
    assert.deepEqual(log.click, [], 'no click');
    assert.equal(log.hash, '');
  });

  await test('drag: she walked off after the press, so moving the mouse does not yank her back', async () => {
    const page = await open();
    const s = await settle(page);
    const at = onHer(s);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await duck(page, 'place', s.x + 300, s.y + 100);
    await page.mouse.move(at.x + 12, at.y, { steps: 3 });
    await sleep(80);
    const c = await state(page);
    assert.notEqual(c.state, 'dragged');
    assert.equal(c.drag, null, 'called off');
    await page.mouse.up();
  });

  await test('drag: right button and Ctrl/Shift presses do not pick her up', async () => {
    const page = await open();
    const s = await settle(page);
    const at = onHer(s);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(at.x + 60, at.y, { steps: 5 });
    let c = await state(page);
    assert.equal(c.drag, null);
    assert.notEqual(c.state, 'dragged');
    await page.mouse.up({ button: 'right' });
    await page.keyboard.press('Escape').catch(() => {});   // closes a context menu if one opened
  });

  await test('drag: Esc mid-drag lets go without hiding her, and the later release clicks nothing', async () => {
    const page = await open();
    const box = await page.evaluate(() => { const r = document.getElementById('link').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await settle(page, box.x + 60, box.y + 60);
    const r = (await state(page)).r;
    await duck(page, 'place', box.x, box.y + r * 0.75);
    await sleep(30);
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y + 30, { steps: 6 });
    await until(async () => (await state(page)).state === 'dragged', 'dragged', 2000);
    await page.keyboard.press('Escape');
    const c = await until(async () => { const v = await state(page); return v.state !== 'dragged' ? v : null; }, 'her to be let go', 1500);
    assert.equal(c.drag, null);
    assert.equal(c.submerged, false);
    await page.mouse.move(box.x, box.y, { steps: 4 });
    await page.mouse.up();
    await sleep(120);
    assert.deepEqual(await page.evaluate(() => window.__log.click), []);
  });

  await test('drag: she can be grabbed out of a nap, and the nap props go away', async () => {
    const page = await open({ cfg: { model: 'techie' } });
    const s = await settle(page);
    await duck(page, 'trigger', 'sleep');
    await until(async () => (await state(page)).state === 'codenap', 'bedtime', 2000);
    await duck(page, 'setDuck', 'cnPhase', 'type');
    const cur = await state(page);
    const at = onHer(cur);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x - 70, at.y - 50, { steps: 6 });
    await until(async () => (await state(page)).state === 'dragged', 'dragged', 2000);
    await page.mouse.up();
    await until(async () => (await state(page)).state !== 'dragged', 'release', 1000);
    await sleep(100);
    assert.deepEqual(page.errors, []);
    void s;
  });

  await test('touch: long press and drag moves her, the page does not scroll', async () => {
    const page = await open({ touch: true });
    const s = await settle(page);
    const at = onHer(s);
    await page.touchscreen.touchStart(at.x, at.y);
    await sleep(120);
    let c = await state(page);
    assert.notEqual(c.state, 'dragged', 'not yet');
    assert.equal(c.drag && c.drag.touch, true, 'armed');
    await sleep(600);
    c = await state(page);
    assert.equal(c.state, 'dragged', `long press picks her up (${JSON.stringify({ x: c.x, y: c.y, px: c.px, py: c.py, r: c.r, drag: c.drag, sub: c.submerge, at })})`);
    await page.touchscreen.touchMove(at.x - 80, at.y - 60);
    await page.touchscreen.touchMove(at.x - 160, at.y - 120);
    await sleep(250);
    c = await state(page);
    assert.ok(Math.hypot(c.x - (at.x - 160), c.y - (at.y - 120 + c.r * 0.75)) < c.r * 2, 'follows the finger');
    const y = await page.evaluate(() => window.scrollY);
    assert.equal(y, 0, 'page did not scroll');
    await page.touchscreen.touchEnd();
    await until(async () => (await state(page)).state === 'dragback', 'dragback', 1500);
    assert.equal(await page.evaluate(() => window.scrollY), 0);
  }, { chromeOnly: true, why: 'touch input is only emulated in Chromium here' });

  await test('touch: a swipe starting on her scrolls the page, she stays in the water', async () => {
    const page = await open({ touch: true });
    const s = await settle(page);
    const at = onHer(s);
    await page.touchscreen.touchStart(at.x, at.y);
    await sleep(50);
    for (let i = 1; i <= 8; i++) { await page.touchscreen.touchMove(at.x, at.y - i * 30); await sleep(16); }
    const c = await state(page);
    assert.notEqual(c.state, 'dragged');
    assert.equal(c.drag, null, 'the long press was called off');
    await page.touchscreen.touchEnd();
    await until(() => page.evaluate(() => window.scrollY > 0), 'the page to scroll', 1500);
  }, { chromeOnly: true, why: 'touch input is only emulated in Chromium here' });

  console.log('Hide with Esc');

  await test('esc: dives with the family, draws nothing at all, Esc brings all back', async () => {
    const page = await open({ cfg: { ducklings: 3 } });
    const s = await settle(page);
    assert.equal(s.babies.length, 3);
    await duck(page, 'countFrames');
    await page.keyboard.press('Escape');
    const down = await until(async () => { const c = await state(page); return c.submerged ? c : null; }, 'dive', 1500);
    assert.equal(down.state, 'hide');
    const parked = await until(async () => { const c = await state(page); return c.parked ? c : null; }, 'scene to empty', 5000);
    assert.equal(parked.hostDisplay, 'none', 'overlay gone');
    assert.ok(parked.babies.every((b) => b.vanish === 1), 'the ducklings went too');
    await duck(page, 'countFrames');
    await page.mouse.move(400, 300, { steps: 5 });
    await sleep(600);
    assert.equal(await duck(page, 'frames'), 0, 'no frames while hidden, not even when the cursor moves');
    await page.keyboard.press('Escape');
    const up = await until(async () => { const c = await state(page); return !c.submerged ? c : null; }, 'surface', 1500);
    assert.equal(up.hostDisplay, 'block');
    assert.equal(up.state, 'surface');
    assert.ok(Math.hypot(up.x - 400, up.y - 300) < up.r * 4, 'comes up by the cursor');
    await until(async () => { const c = await state(page); return c.babies.every((b) => b.vanish === 0 && b.submerge < 0.3) && c.submerge < 0.2 ? c : null; }, 'everybody back', 3000);
    const c = await state(page);
    assert.equal(c.stats.hides, 1);
    assert.deepEqual(page.errors, []);
  });

  await test('esc: never prevented, the page sees every press', async () => {
    const page = await open();
    await settle(page);
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'dive', 1500);
    await page.keyboard.press('Escape');
    await until(async () => !(await state(page)).submerged, 'surface', 1500);
    const log = await page.evaluate(() => window.__log.keydown.filter((k) => k.key === 'Escape' || k.tail));
    assert.equal(log.filter((k) => k.key === 'Escape').length, 2);
    assert.ok(log.every((k) => !k.prevented), 'nothing was prevented');
    assert.equal(log.filter((k) => k.tail).length, 2, 'propagation went on');
  });

  for (const [id, label] of [['input', 'input'], ['area', 'textarea'], ['edit', 'contenteditable'], ['sel', 'select']]) {
    await test(`esc: stays out of it with the focus in a ${label}`, async () => {
      const page = await open();
      await settle(page);
      await page.evaluate((i) => { document.getElementById(i).focus(); }, id);
      const before = await page.evaluate((i) => document.getElementById(i).value ?? document.getElementById(i).textContent, id);
      await page.keyboard.press('Escape');
      await sleep(250);
      const c = await state(page);
      assert.equal(c.submerged, false);
      assert.equal(await page.evaluate((i) => document.getElementById(i).value ?? document.getElementById(i).textContent, id), before, 'field untouched');
      assert.equal(await page.evaluate(() => document.activeElement.id), id, 'keeps the focus');
    });
  }

  await test('esc: a native modal dialog closes and she stays; the next Esc is hers', async () => {
    const page = await open();
    await settle(page);
    await page.evaluate(() => document.getElementById('btnDialog').click());
    assert.equal(await page.evaluate(() => document.getElementById('dlg').open), true);
    await page.keyboard.press('Escape');
    await until(() => page.evaluate(() => !document.getElementById('dlg').open), 'the dialog to close', 1500);
    assert.equal((await state(page)).submerged, false, 'she stayed');
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'dive', 1500);
  });

  await test('esc: a custom modal that closes itself keeps the key too', async () => {
    const page = await open();
    await settle(page);
    await page.evaluate(() => document.getElementById('btnModal').click());
    await page.keyboard.press('Escape');
    await until(() => page.evaluate(() => !document.getElementById('modal')), 'the modal to close', 1500);
    await sleep(120);
    assert.equal((await state(page)).submerged, false);
  });

  await test('esc: a page handler that calls preventDefault wins', async () => {
    const page = await open();
    await settle(page);
    await page.evaluate(() => document.getElementById('btnMenu').click());
    await page.keyboard.press('Escape');
    await sleep(150);
    const log = await page.evaluate(() => window.__log.keydown.filter((k) => k.closedMenu));
    assert.equal(log.length, 1, 'the menu closed');
    assert.equal((await state(page)).submerged, false);
  });

  await test('esc: a cookie banner marked up as role=dialog does not switch her off', async () => {
    const page = await open();
    await settle(page);
    await page.evaluate(() => {
      const b = document.createElement('div');
      b.setAttribute('role', 'dialog');
      b.style.cssText = 'position:fixed;left:0;bottom:0;width:300px;padding:8px;background:#fff';
      b.innerHTML = '<button id="ok">fine</button>';
      document.body.appendChild(b);
    });
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'dive', 1500);
  });

  await test('esc: a role=dialog that holds the focus keeps the key', async () => {
    const page = await open();
    await settle(page);
    await page.evaluate(() => {
      const b = document.createElement('div');
      b.setAttribute('role', 'dialog');
      b.style.cssText = 'position:fixed;left:300px;top:100px;padding:20px;background:#fff';
      b.innerHTML = '<button id="ok">fine</button>';
      document.body.appendChild(b);
      document.getElementById('ok').focus();
    });
    await page.keyboard.press('Escape');
    await sleep(200);
    assert.equal((await state(page)).submerged, false);
  });

  await test('esc: invisible modals do not count', async () => {
    const page = await open();
    await settle(page);
    await page.evaluate(() => {
      for (const css of ['visibility:hidden', 'opacity:0']) {
        const b = document.createElement('div');
        b.setAttribute('role', 'dialog');
        b.setAttribute('aria-modal', 'true');
        b.style.cssText = 'position:fixed;left:0;top:0;width:100px;height:100px;' + css;
        document.body.appendChild(b);
      }
    });
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'dive', 1500);
  });

  await test('esc: a message the page posts to itself is not a key press', async () => {
    const page = await open();
    await settle(page);
    await page.evaluate(() => window.postMessage({ __cursorDuck: 1, esc: true }, '*'));
    await sleep(200);
    assert.equal((await state(page)).submerged, false);
  });

  await test('esc: a dialog kept hidden in the DOM does not block her', async () => {
    const page = await open();
    await settle(page);
    assert.equal(await page.evaluate(() => document.getElementById('hiddenDialog').getClientRects().length), 0);
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'dive', 1500);
  });

  await test('esc: fullscreen keeps its key', async () => {
    const page = await open();
    await settle(page);
    const r = await page.evaluate(() => { const b = document.getElementById('btnFull').getBoundingClientRect(); return { x: b.left + 8, y: b.top + 8 }; });
    await page.mouse.click(r.x, r.y);
    await until(() => page.evaluate(() => !!document.fullscreenElement), 'fullscreen', 2500);
    await page.keyboard.press('Escape');
    await sleep(300);
    assert.equal((await state(page)).submerged, false);
    await page.evaluate(() => document.fullscreenElement && document.exitFullscreen());
    await until(() => page.evaluate(() => !document.fullscreenElement), 'leaving fullscreen', 2500);
    assert.equal((await state(page)).submerged, false);
  });

  await test('esc: with modifiers or from far away she stays', async () => {
    const page = await open({ cfg: { follow: false } });
    await page.mouse.move(100, 100);
    await duck(page, 'place', 900, 600);
    await sleep(60);
    await page.keyboard.press('Escape');
    await sleep(150);
    assert.equal((await state(page)).submerged, false, 'too far from the cursor');
    await duck(page, 'place', 130, 130);
    await sleep(40);
    await page.keyboard.down('Shift');
    await page.keyboard.press('Escape');
    await page.keyboard.up('Shift');
    await sleep(120);
    assert.equal((await state(page)).submerged, false, 'Shift+Esc is not hers');
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'plain Esc nearby', 1500);
  });

  await test('esc: from inside a frame (and not from a field in that frame)', async () => {
    const page = await open();
    await settle(page);
    const frame = await until(async () => page.frames().find((f) => f.url().includes('frame.html')), 'frame');
    await frame.evaluate(() => document.getElementById('fi').focus());
    await page.keyboard.press('Escape');
    await sleep(200);
    assert.equal((await state(page)).submerged, false, 'field in a frame');
    // a widget in the frame closes its modal on the same key: that press isn't hers
    await frame.evaluate(() => {
      const m = document.createElement('div');
      m.id = 'fmodal';
      m.setAttribute('role', 'dialog');
      m.setAttribute('aria-modal', 'true');
      m.textContent = 'modal in a frame';
      document.body.appendChild(m);
      document.getElementById('p').focus();
    });
    await page.keyboard.press('Escape');
    await sleep(200);
    assert.equal(await frame.evaluate(() => !!document.getElementById('fmodal')), false, 'the frame closed its modal');
    assert.equal((await state(page)).submerged, false, 'modal in a frame');
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'relay from the frame', 1500);
  });

  await test('esc: the popup switch turns it off, and frees a duck that is under', async () => {
    const page = await open();
    await settle(page);
    await duck(page, 'storageSet', 'sync', { escHide: false });
    await until(async () => (await state(page)).cfg.escHide === false, 'setting', 1500);
    await page.keyboard.press('Escape');
    await sleep(200);
    assert.equal((await state(page)).submerged, false, 'switched off');
    await duck(page, 'storageSet', 'sync', { escHide: true });
    await until(async () => (await state(page)).cfg.escHide === true, 'setting', 1500);
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).parked, 'parked', 5000);
    await duck(page, 'storageSet', 'sync', { escHide: false });
    const c = await until(async () => { const v = await state(page); return !v.submerged ? v : null; }, 'her to come back', 1500);
    assert.equal(c.hostDisplay, 'block');
  });

  await test('esc: off and on again while hidden, she is back; settings stay live', async () => {
    const page = await open();
    await settle(page);
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).parked, 'parked', 5000);
    await duck(page, 'storageSet', 'sync', { size: 1.4 });   // any setting: must not revive her
    await until(async () => (await state(page)).cfg.size === 1.4, 'setting', 1500);
    let c = await state(page);
    assert.equal(c.submerged, true, 'a setting change alone leaves her under');
    assert.equal(c.hostDisplay, 'none');
    await duck(page, 'storageSet', 'sync', { enabled: false });
    await until(async () => (await state(page)).cfg.enabled === false, 'off', 1500);
    await duck(page, 'storageSet', 'sync', { enabled: true });
    c = await until(async () => { const v = await state(page); return v.cfg.enabled && v.running ? v : null; }, 'on', 1500);
    assert.equal(c.submerged, false);
    assert.equal(c.hostDisplay, 'block');
    await sleep(200);
    assert.deepEqual(page.errors, []);
  });

  await test('esc: a popup trick while hidden brings her up to do it', async () => {
    const page = await open();
    await settle(page);
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).parked, 'parked', 5000);
    await duck(page, 'trigger', 'quack', 1.2);
    const c = await state(page);
    assert.equal(c.submerged, false);
    assert.equal(c.state, 'quack');
    assert.equal(c.hostDisplay, 'block');
  });

  await test('esc: a focused password field stops her, and the hidden state survives it', async () => {
    const page = await open();
    await settle(page);
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).parked, 'parked', 5000);
    await page.evaluate(() => {
      const i = document.createElement('input'); i.type = 'password'; i.id = 'pw';
      document.body.appendChild(i); i.focus();
    });
    await until(async () => (await state(page)).halted, 'focus mode', 1500);
    await page.evaluate(() => document.getElementById('pw').blur());
    const c = await until(async () => { const v = await state(page); return !v.halted ? v : null; }, 'focus mode to end', 1500);
    assert.equal(c.submerged, true, 'still under');
    assert.equal(c.hostDisplay, 'none', 'and still not drawn');
  });

  console.log('Daily gift');

  async function freshGifts(page) { await duck(page, 'storageSet', 'local', { gifts: { last: '', total: 0, counts: {} } }); }
  async function gifts(page) { return (await duck(page, 'storageGet', 'local', { gifts: null })).gifts; }

  await test('gift: first visit of the day brings one; she shows it, it lands in storage', async () => {
    let page = await open();
    await freshGifts(page);
    await close(page);
    page = await open({ hash: '#clock=2026-11-05T10:00:00', claims: true });
    await page.mouse.move(600, 400);
    const run = await until(async () => { const c = await state(page); return c.giftRun ? c : null; }, 'the gift run', 9000);
    assert.equal(run.state, 'gift');
    const g = await gifts(page);
    assert.equal(g.last, '2026-11-5');
    assert.equal(g.total, 1);
    assert.equal(g.counts[run.giftRun], 1);
    const shown = await until(async () => { const c = await state(page); return c.giftObj ? c : null; }, 'the gift on the water', 6000);
    assert.equal(shown.giftObj.id, run.giftRun);
    assert.ok(shown.giftObj.x >= 0 && shown.giftObj.x <= shown.w && shown.giftObj.y >= 0 && shown.giftObj.y <= shown.h, 'in view');
    await until(async () => (await state(page)).giftObj === null, 'it to fade', 7000);
    const end = await state(page);
    assert.notEqual(end.state, 'gift');
    assert.equal(end.carry, null);
    assert.deepEqual(page.errors, []);
  });

  await test('gift: same day again brings nothing, next day brings the next', async () => {
    let page = await open({ hash: '#clock=2026-11-05T10:00:00' });
    await duck(page, 'storageSet', 'local', { gifts: { last: '2026-11-5', total: 1, counts: { pebble: 1 } } });
    await close(page);
    page = await open({ hash: '#clock=2026-11-05T23:50:00', claims: true });
    await page.mouse.move(600, 400);
    await sleep(5500);
    let c = await state(page);
    assert.equal(c.giftRun, null);
    assert.equal(c.giftObj, null);
    assert.equal((await gifts(page)).total, 1, 'same day');
    await close(page);
    page = await open({ hash: '#clock=2026-11-06T00:01:00', claims: true });
    await page.mouse.move(600, 400);
    await until(async () => (await gifts(page)).total === 2, 'next day', 8000);
    assert.equal((await gifts(page)).last, '2026-11-6');
  });

  await test('gift: a tab left open past midnight waits for its owner', async () => {
    const page = await open({ hash: '#clock=2026-11-07T23:59:30', claims: true });
    await duck(page, 'storageSet', 'local', { gifts: { last: '2026-11-7', total: 5, counts: { pebble: 5 } } });
    await sleep(1200);
    await duck(page, 'setClock', '2026-11-08T00:00:10');
    await duck(page, 'setEngine', 'pointerIdle', 300);   // nobody at the mouse
    await sleep(2500);
    assert.equal((await gifts(page)).total, 5, 'no gift for an empty room');
    await page.mouse.move(500, 300, { steps: 4 });
    await until(async () => (await gifts(page)).total === 6, 'the gift when somebody is back', 6000);
    assert.equal((await gifts(page)).last, '2026-11-8');
  });

  await test('gift: several tabs at once, still only one', async () => {
    const first = await open();
    await duck(first, 'storageSet', 'local', { gifts: { last: '2026-11-8', total: 3, counts: { shell: 3 } } });
    await close(first);
    const pages = await Promise.all([1, 2, 3].map(() => open({ hash: '#clock=2026-11-09T09:00:00', claims: true })));
    // straight at the background page, all in the same moment
    const replies = await Promise.all(pages.map((p) => duck(p, 'claim', '2026-11-9')));
    const given = replies.filter((r) => r && r.gift);
    assert.equal(given.length, 1, JSON.stringify(replies));
    await sleep(4500);
    const g = await gifts(pages[2]);   // the tab in front; the others are hidden and throttled
    assert.equal(g.total, 4, 'one more, not three');
    assert.equal(g.last, '2026-11-9');
  });

  await test('gift: not on a paused site, not while switched off, not while hidden', async () => {
    let page = await open();
    await duck(page, 'storageSet', 'local', { gifts: { last: '2026-11-10', total: 2, counts: { pebble: 2 } } });
    await duck(page, 'storageSet', 'sync', { disabledHosts: ['127.0.0.1'] });
    await close(page);
    page = await open({ hash: '#clock=2026-11-11T09:00:00', claims: true, cfg: { disabledHosts: ['127.0.0.1'] } });
    await sleep(4500);
    assert.equal((await gifts(page)).total, 2, 'paused site');
    await duck(page, 'storageSet', 'sync', { disabledHosts: [], enabled: false });
    await sleep(4500);
    assert.equal((await gifts(page)).total, 2, 'switched off');
    await duck(page, 'storageSet', 'sync', { enabled: true });
    await page.mouse.move(600, 400);
    await sleep(120);
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'dive', 2000);
    await sleep(4500);
    assert.equal((await gifts(page)).total, 2, 'hidden');
    await page.keyboard.press('Escape');
    await until(async () => (await gifts(page)).total === 3, 'the gift once she is back', 8000);
  });

  await test('gift: grabbing her on the way does not lose it', async () => {
    const page = await open();
    const s = await settle(page);
    await duck(page, 'trigger', 'gift');
    // above water with it; under water there's nothing to grab
    const c = await until(async () => { const v = await state(page); return v.carry && v.submerge < 0.3 ? v : null; }, 'something in her beak', 3000);
    const at = onHer(c);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x - 60, at.y - 50, { steps: 6 });
    await until(async () => (await state(page)).state === 'dragged', 'dragged', 2000);
    const held = await state(page);
    assert.equal(held.carry, null, 'dropped');
    assert.ok(held.giftObj, 'and floating');
    await page.mouse.up();
    void s;
  });

  await test('gift: sent under with Esc on the way, she brings it when she is back', async () => {
    const page = await open();
    await settle(page);
    await duck(page, 'trigger', 'gift');
    const run = await until(async () => { const c = await state(page); return c.giftRun ? c : null; }, 'the run', 1500);
    await page.keyboard.press('Escape');
    let c = await until(async () => { const v = await state(page); return v.submerged ? v : null; }, 'dive', 1500);
    assert.equal(c.giftObj, null, 'nothing pops out on the way down');
    assert.equal(c.giftQ, run.giftRun, 'it waits');
    await page.keyboard.press('Escape');
    c = await until(async () => { const v = await state(page); return v.giftObj ? v : null; }, 'the gift after she is back', 6000);
    assert.equal(c.giftObj.id, run.giftRun);
  });

  await test('gift: the trick button only shows one, nothing lands in the collection', async () => {
    const page = await open();
    await noGiftToday(page);
    const before = await gifts(page);
    await settle(page);
    await duck(page, 'trigger', 'gift');
    await until(async () => (await state(page)).giftObj, 'the preview', 5000);
    assert.equal((await gifts(page)).total, before.total);
  });

  console.log('Keep-out areas');

  // A playing video without a media file: a canvas stream, muted (autoplay rules), placed on the page or in the frame.
  const PLAY_VIDEO = (box) => {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 36;
    const g = c.getContext('2d');
    g.fillStyle = '#c33'; g.fillRect(0, 0, 64, 36);
    const v = document.createElement('video');
    v.id = 'testVideo';
    v.muted = true; v.playsInline = true;
    v.style.cssText = `position:fixed;left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;z-index:1`;
    v.srcObject = c.captureStream(10);
    document.body.appendChild(v);
    setInterval(() => { g.fillStyle = '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'); g.fillRect(0, 0, 64, 36); }, 100);
    return v.play().then(() => true);
  };

  await test('video: a playing video becomes a keep-out area, she waits at its rim, and it ends with the video', async () => {
    const page = await open();
    await settle(page);
    assert.deepEqual((await state(page)).blocks, []);
    const box = { x: 380, y: 260, w: 480, h: 270 };
    await page.evaluate(PLAY_VIDEO, box);
    const s = await until(async () => { const v = await state(page); return v.blocks.length === 1 ? v : null; }, 'the keep-out area', 4000);
    assert.ok(Math.abs(s.blocks[0].x - box.x) < 2 && Math.abs(s.blocks[0].w - box.w) < 2 && Math.abs(s.blocks[0].h - box.h) < 2, JSON.stringify(s.blocks));
    // the cursor goes right into the picture: she stays outside of it and keeps looking out for it
    await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2, { steps: 8 });
    await sleep(2500);
    for (let i = 0; i < 4; i++) {
      const v = await state(page);
      const inside = v.x > box.x + 4 && v.x < box.x + box.w - 4 && v.y > box.y + 4 && v.y < box.y + box.h - 4;
      assert.ok(!inside, 'she swam into the video at ' + Math.round(v.x) + ',' + Math.round(v.y));
      await sleep(300);
    }
    await page.evaluate(() => document.getElementById('testVideo').pause());
    await until(async () => (await state(page)).blocks.length === 0, 'the area to end with the video', 4000);
  });

  await test('video: a muted video in a frame counts too, mapped to the page', async () => {
    const page = await open();
    await settle(page);
    const frame = await until(async () => page.frames().find((f) => f.url().includes('frame.html')), 'frame');
    await frame.evaluate(PLAY_VIDEO, { x: 0, y: 0, w: 280, h: 100 });
    const s = await until(async () => { const v = await state(page); return v.blocks.length === 1 ? v : null; }, 'the area from the frame', 4000);
    const fb = await page.evaluate(() => { const r = document.getElementById('frame').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    const b = s.blocks[0];
    assert.ok(b.x >= fb.x - 1 && b.y >= fb.y - 1 && b.x + b.w <= fb.x + fb.w + 1 && b.y + b.h <= fb.y + fb.h + 1, JSON.stringify({ b, fb }));
    assert.ok(b.w > 160 && b.h > 90, JSON.stringify(b));
    await frame.evaluate(() => document.getElementById('testVideo').pause());
    await until(async () => (await state(page)).blocks.length === 0, 'the frame video to end', 4000);
  });

  await test('video: a small clip (a thumbnail, an animated avatar) is no keep-out area', async () => {
    const page = await open();
    await settle(page);
    await page.evaluate(PLAY_VIDEO, { x: 100, y: 100, w: 120, h: 70 });
    await sleep(2500);
    assert.deepEqual((await state(page)).blocks, []);
  });

  await test('edge: with "stays at the edge" her free-roam goals lie along the rim of the page', async () => {
    const page = await open();
    await duck(page, 'storageSet', 'sync', { follow: false, edge: true });
    await until(async () => { const s = await state(page); return s.cfg.edge === true && s.cfg.follow === false ? s : null; }, 'the settings', 2000);
    const s0 = await state(page);
    const band = s0.r * 2 + s0.r * 1.2 + 2;
    for (let i = 0; i < 25; i++) {
      const g = await duck(page, 'plan');
      const near = Math.min(g.x, g.y, s0.w - g.x, s0.h - g.y);
      assert.ok(near <= band, `goal ${Math.round(g.x)},${Math.round(g.y)} is ${Math.round(near)} px from the rim (band ${Math.round(band)})`);
    }
    await duck(page, 'storageSet', 'sync', { edge: false });
    await until(async () => (await state(page)).cfg.edge === false, 'edge off', 2000);
    let inner = 0;
    for (let i = 0; i < 40; i++) {
      const g = await duck(page, 'plan');
      if (Math.min(g.x, g.y, s0.w - g.x, s0.h - g.y) > band) inner++;
    }
    assert.ok(inner > 0, 'without the setting goals also lie in the middle');
  });

  console.log('Popup');

  async function popupPage(setup) {
    const page = await open();
    await duck(page, 'storageSet', 'local', setup.local);
    if (setup.sync) await duck(page, 'storageSet', 'sync', setup.sync);
    const p = await openExtPage(page, 'popup/popup.html');
    await until(() => p.evaluate(() => document.querySelectorAll('#gifts .g').length > 0), 'the shelf');
    return p;
  }

  await test('popup: footer links open the site and the wishing pond in a new tab', async () => {
    const p = await popupPage({ local: { gifts: { last: 'x', total: 5, counts: { pebble: 3 } }, stats: { pets: 0, pecks: 0 } } });
    const links = await p.evaluate(() => ['linkSite', 'linkPond'].map((id) => {
      const a = document.getElementById(id);
      return { href: a.href, target: a.target, rel: a.rel, text: a.textContent };
    }));
    assert.ok(/^https:\/\/cursorduck\.com\/(de\/)?$/.test(links[0].href), links[0].href);
    assert.ok(/^https:\/\/cursorduck\.com\/(de\/)?#pond$/.test(links[1].href), links[1].href);
    for (const l of links) { assert.equal(l.target, '_blank'); assert.ok(l.rel.includes('noopener')); assert.ok(l.text.length > 0); }
  });

  await test('popup: a duckling gets a name, it is kept in the brood, and she keeps it', async () => {
    const p = await popupPage({ sync: { ducklings: 3 }, local: { gifts: { last: 'x', total: 1, counts: { pebble: 1 } }, stats: { pets: 0, pecks: 0 }, brood: { v: 1, ages: [4, 9, 2, 0, 0, 0, 0, 0], fledged: 0 } } });
    await until(() => p.evaluate(() => document.querySelectorAll('#brood input.nm').length === 3), 'three name fields');
    await p.evaluate(() => document.querySelector('[data-sec="family"]').classList.remove('collapsed'));
    const input = await p.$('#brood input.nm[data-slot="1"]');
    await input.click();
    await p.keyboard.type('  Pip   Pop ');
    await p.keyboard.press('Tab');
    const stored = await until(() => p.evaluate(() => new Promise((res) => chrome.storage.local.get({ brood: null }, (o) => res(o.brood && o.brood.names && o.brood.names[1] ? o.brood : null)))), 'the name in storage');
    assert.equal(stored.names[1], 'Pip Pop');
    assert.deepEqual(stored.ages.slice(0, 3), [4, 9, 2], 'the ages stay as they were');
    // the popup shows it again after a reload of the family
    await until(() => p.evaluate(() => document.querySelector('#brood input.nm[data-slot="1"]').value === 'Pip Pop'), 'the name in the field');
    // too long: cut to the limit
    const i2 = await p.$('#brood input.nm[data-slot="0"]');
    assert.equal(await i2.evaluate((el) => el.maxLength), 14);
  });

  await test('popup: shelf shows what she brought, the rest stays a mystery', async () => {
    const p = await popupPage({ local: { gifts: { last: 'x', total: 5, lastKind: 'coin', counts: { pebble: 3, shell: 1, coin: 1 } }, stats: { pets: 0, pecks: 0 } } });
    const info = await p.evaluate(() => ({
      tiles: document.querySelectorAll('#gifts .g').length,
      locked: document.querySelectorAll('#gifts .g.locked').length,
      count: document.getElementById('giftCount').textContent,
      mystery: [...document.querySelectorAll('#gifts .g.locked span')].every((s) => s.textContent === '???'),
      times: [...document.querySelectorAll('#gifts .g .n')].map((n) => n.textContent),
      ach: document.getElementById('achCount').textContent
    }));
    assert.equal(info.tiles, 14);
    assert.equal(info.locked, 11);
    assert.equal(info.count, '3/14');
    assert.ok(info.mystery);
    assert.deepEqual(info.times, ['×3']);
    assert.ok(info.ach.endsWith('/76'), info.ach);
    assert.deepEqual(p.errors, []);
  });

  await test('popup: gift achievements count from the collection, 7 kinds unlock the wreath', async () => {
    const counts = { pebble: 1, shell: 1, snail: 1, feather: 1, acorn: 1, marble: 1 };
    let p = await popupPage({ local: { gifts: { last: 'x', total: 6, counts }, stats: { pets: 0, pecks: 0 } } });
    const wreathLocked = () => p.evaluate(() => {
      const tiles = [...document.querySelectorAll('#wearHats .w')];
      return tiles[tiles.length - 1].classList.contains('locked');
    });
    await until(() => p.evaluate(() => document.querySelectorAll('#wearHats .w').length > 0), 'wardrobe');
    assert.equal(await wreathLocked(), true, 'six kinds: still locked');
    await close(p);
    p = await popupPage({ local: { gifts: { last: 'x', total: 7, counts: { ...counts, cork: 1 } }, stats: { pets: 0, pecks: 0, drags: 5, hides: 10, leaves: 5 } } });
    await until(() => p.evaluate(() => document.querySelectorAll('#wearHats .w').length > 0), 'wardrobe');
    assert.equal(await wreathLocked(), false, 'seven kinds: unlocked');
    const done = await p.evaluate(() => document.querySelectorAll('#achievements .a.done').length);
    // first gift, 7 kinds, drag bronze, hide, leaf
    assert.equal(done, 5);
  });

  await test('popup: the Esc switch is there, on by default, and saves', async () => {
    const p = await popupPage({ local: { gifts: null } });
    assert.equal(await p.evaluate(() => document.getElementById('escHide').checked), true);
    await p.evaluate(() => document.getElementById('escHide').click());
    const v = await p.evaluate(() => new Promise((res) => chrome.storage.sync.get({ escHide: null }, (o) => res(o.escHide))));
    assert.equal(v, false);
    const lab = await p.evaluate(() => document.querySelector('[data-i18n="chkEscHide"]').textContent);
    assert.ok(/Esc/.test(lab));
    await p.evaluate(() => document.getElementById('escHide').click());
  });

  await test('popup: the day counter shows streak, record and total, and lights up once today is counted', async () => {
    const today = await (async () => { const pg = await open(); const d = await duck(pg, 'today'); await close(pg); return d; })();
    const parts = today.split('-').map(Number);
    const key = (off) => { const d = new Date(parts[0], parts[1] - 1, parts[2] + off); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
    const read = (p) => p.evaluate(() => ({
      n: document.getElementById('dayStreak').textContent, label: document.getElementById('dayLabel').textContent,
      sub: document.getElementById('daySub').textContent, hint: document.getElementById('dayHint').textContent,
      cold: document.getElementById('days').classList.contains('cold'), visible: document.getElementById('days').getBoundingClientRect().height > 20,
      top: document.getElementById('days').getBoundingClientRect().top, debug: document.getElementById('dayDebug').hidden
    }));
    // counted today
    let p = await popupPage({ local: { days: { last: today, streak: 12, best: 30, total: 87 }, gifts: null, stats: { pets: 0, pecks: 0 } } });
    let v = await read(p);
    assert.deepEqual([v.n, v.cold, v.hint], ['12', false, '']);
    assert.ok(/30/.test(v.sub) && /87/.test(v.sub), v.sub);
    assert.ok(v.visible && v.top < 330, 'in view without opening anything: ' + v.top);
    assert.equal(v.debug, true, 'the test switch stays out of sight');
    await close(p);
    // yesterday: the run is alive, today not counted yet
    p = await popupPage({ local: { days: { last: key(-1), streak: 12, best: 30, total: 87 }, gifts: null } });
    v = await read(p);
    assert.deepEqual([v.n, v.cold], ['12', true]);
    assert.ok(v.hint.length > 10, 'says how today gets counted');
    await close(p);
    // the day before yesterday: over
    p = await popupPage({ local: { days: { last: key(-2), streak: 12, best: 30, total: 87 }, gifts: null } });
    v = await read(p);
    assert.deepEqual([v.n, v.cold], ['0', true]);
    assert.ok(/30/.test(v.sub), 'the record stays');
    await close(p);
    // one day reads as one day
    p = await popupPage({ local: { days: { last: today, streak: 1, best: 1, total: 1 }, gifts: null } });
    v = await read(p);
    assert.equal(v.n, '1');
    assert.ok(!/days|Tage/.test(v.label), 'singular: ' + v.label);
    await close(p);
    // not updated yet: the 1.9.0 streak is shown from the play counters
    const pg = await open();
    await duck(pg, 'storageClear', 'local');
    await duck(pg, 'storageSet', 'local', { stats: { pets: 0, pecks: 0, streakDays: 9, streakLast: today } });
    p = await openExtPage(pg, 'popup/popup.html');
    await until(() => p.evaluate(() => document.getElementById('dayStreak').textContent === '9'), 'the old streak', 3000);
    assert.deepEqual(p.errors, []);
  });

  await test('popup: day badges count from the record, so a missed day takes none away', async () => {
    const p = await popupPage({ local: {
      days: { last: '2026-1-1', streak: 1, best: 31, total: 100 }, brood: { ages: [0], fledged: 1 }, gifts: null,
      stats: { pets: 0, pecks: 0, flocks: 3, streakDays: 2 }
    } });
    const done = await p.evaluate(() => [...document.querySelectorAll('#achievements .a.done .tx')].map((t) => t.textContent));
    assert.equal(done.length, 5, done.join(', '));   // week, month, hundred days, fledged, birds
    assert.equal(await p.evaluate(() => document.getElementById('achCount').textContent), '5/76');
  });

  await test('popup: the family shows every duckling at her stage, and how long until the next', async () => {
    let p = await popupPage({ local: { brood: { ages: [0, 6, 11, 17, 3, 3, 3, 3], fledged: 2 }, gifts: null }, sync: { ducklings: 4 } });
    await until(() => p.evaluate(() => document.querySelectorAll('#brood .k').length === 4), 'four tiles');
    let v = await p.evaluate(() => ({
      names: [...document.querySelectorAll('#brood .k .st')].map((n) => n.textContent),
      next: [...document.querySelectorAll('#brood .k span:not(.st)')].map((n) => n.textContent),
      note: document.getElementById('broodNote').textContent, count: document.getElementById('broodCount').textContent,
      drawn: [...document.querySelectorAll('#brood canvas')].map((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++; return n; })
    }));
    assert.equal(new Set(v.names).size, 4, 'four different stages: ' + v.names);
    assert.deepEqual(v.next.map((t) => +t.replace(/\D/g, '')), [3, 1, 1, 1], v.next.join(' | '));
    assert.ok(/2\s*$/.test(v.note), 'two have grown up: ' + v.note);
    assert.equal(v.count, '4');
    for (let i = 1; i < 4; i++) assert.ok(v.drawn[i] > v.drawn[i - 1], 'each drawn bigger than the one before: ' + v.drawn);
    // the slider changes the family at once
    await p.evaluate(() => { const el = document.getElementById('ducklings'); el.value = 2; el.dispatchEvent(new Event('input')); });
    assert.equal(await p.evaluate(() => document.querySelectorAll('#brood .k').length), 2);
    await p.evaluate(() => { const el = document.getElementById('ducklings'); el.value = 0; el.dispatchEvent(new Event('input')); });
    v = await p.evaluate(() => ({ tiles: document.querySelectorAll('#brood .k').length, note: document.getElementById('broodNote').textContent }));
    assert.equal(v.tiles, 0);
    assert.ok(v.note.length > 20, 'says where the ducklings are');
    assert.deepEqual(p.errors, []);
  });

  await test('popup: five clicks on the counter show the test switch, +1 day counts and grows without moving the date', async () => {
    const pg = await open();
    const today = await duck(pg, 'today');
    await duck(pg, 'storageSet', 'sync', { ducklings: 2 });
    await duck(pg, 'storageSet', 'local', {
      days: { last: today, at: 1234, streak: 3, best: 3, total: 3 }, brood: { ages: [2, 16, 0, 0, 0, 0, 0, 0], fledged: 0 },
      gifts: { last: today, total: 3, counts: { pebble: 3 } }
    });
    const p = await openExtPage(pg, 'popup/popup.html');
    await until(() => p.evaluate(() => document.getElementById('dayStreak').textContent === '3'), 'the counter');
    assert.equal(await p.evaluate(() => document.getElementById('dayDebug').hidden), true);
    for (let i = 0; i < 4; i++) await p.evaluate(() => document.getElementById('dayMain').click());
    assert.equal(await p.evaluate(() => document.getElementById('dayDebug').hidden), true, 'four are not enough');
    await p.evaluate(() => document.getElementById('dayMain').click());
    assert.equal(await p.evaluate(() => document.getElementById('dayDebug').hidden), false);
    await p.evaluate(() => document.getElementById('dbgDay').click());
    await until(() => p.evaluate(() => document.getElementById('dayStreak').textContent === '4'), 'one more day', 3000);
    let all = await p.evaluate(() => new Promise((res) => chrome.storage.local.get(null, res)));
    assert.deepEqual([all.days.last, all.days.at, all.days.streak, all.days.best, all.days.total], [today, 1234, 4, 4, 4]);
    assert.deepEqual(all.brood.ages.slice(0, 2), [3, 17]);
    assert.equal(all.gifts.total, 3, 'no gift from the test switch');
    assert.ok(await p.evaluate(() => /ages 3,17/.test(document.getElementById('dbgInfo').textContent)), 'the raw state is there to read');
    await p.evaluate(() => document.getElementById('dbgDay').click());
    await until(() => p.evaluate(() => document.getElementById('dayStreak').textContent === '5'), 'and another', 3000);
    all = await p.evaluate(() => new Promise((res) => chrome.storage.local.get(null, res)));
    assert.deepEqual([all.brood.ages[1], all.brood.fledged], [0, 1], 'the elder one grew up');
    await until(() => p.evaluate(() => /1\s*$/.test(document.getElementById('broodNote').textContent)), 'the family note follows', 2000);
    // it stays open for the next popup, until five more clicks put it away
    // reloaded from inside: Firefox's remote protocol doesn't navigate extension pages itself
    await p.evaluate(() => { window.__old = true; location.reload(); }).catch(() => {});
    await until(() => p.evaluate(() => !window.__old && !!document.getElementById('dayDebug') &&
      document.getElementById('dayStreak').textContent === '5').catch(() => false), 'the popup again', 6000);
    assert.equal(await p.evaluate(() => document.getElementById('dayDebug').hidden), false);
    for (let i = 0; i < 5; i++) await p.evaluate(() => document.getElementById('dayMain').click());
    assert.equal(await p.evaluate(() => document.getElementById('dayDebug').hidden), true);
    assert.deepEqual(p.errors, []);
  });

  await test('popup: asked through the page, the test day gives the ducklings there their ceremony', async () => {
    // Firefox turns a tab of its own into the popup; opened first, before it can reset what this test stores
    const spare = FIREFOX ? await open({ cfg: { ducklings: 2 } }) : null;
    const pg = await open({ cfg: { ducklings: 2 } });
    const today = await duck(pg, 'today');
    await duck(pg, 'storageSet', 'local', {
      days: { last: today, streak: 3, best: 3, total: 3 }, brood: { ages: [2, 5, 0, 0, 0, 0, 0, 0], fledged: 0 },
      gifts: { last: today, total: 3, counts: { pebble: 3 } }
    });
    await until(async () => (await state(pg)).brood.ages[0] === 2, 'the family', 2000);
    // The popup sends this to the tab it was opened on. A popup opened as a tab has no such
    // tab, so the message goes out by hand; only `pg` has a duck to hear it.
    const p = await openExtPage(spare || pg, 'popup/popup.html');
    const replies = await p.evaluate(() => new Promise((res) => {
      chrome.tabs.query({}, (tabs) => {
        let left = tabs.length;
        const got = [];
        tabs.forEach((t) => chrome.tabs.sendMessage(t.id, { type: 'duck:nextday' }, (r) => {
          void chrome.runtime.lastError;
          if (r) got.push(r);
          if (--left === 0) res(got);
        }));
      });
    }));
    assert.deepEqual(replies, [{ ok: true }]);
    await pg.bringToFront();
    const s = await until(async () => { const v = await state(pg); return v.babies[0].stage === 1 && v.brood.queue.length === 0 ? v : null; }, 'her growth spurt', 9000, 60);
    assert.deepEqual(s.brood.ages.slice(0, 2), [3, 6]);
    const d = await daysOf(pg);
    assert.deepEqual([d.streak, d.last], [4, today]);
    assert.deepEqual(pg.errors, []);
  });

  await test('update page: new features listed, buttons work, no errors', async () => {
    const page = await open();
    const p = await openExtPage(page, 'welcome/update.html');
    await until(() => p.evaluate(() => document.readyState === 'complete'), 'the page');
    const stored = () => p.evaluate(() => new Promise((res) => chrome.storage.local.get({ brood: null, days: null }, (o) => res(JSON.stringify(o)))));
    const storedBefore = await stored();
    const items = await p.evaluate(() => [...document.querySelectorAll('.card li')].map((li) => li.textContent));
    assert.equal(items.length, 4);
    assert.ok(items.every((t) => t.length > 40), 'every item has its text');
    await until(() => p.evaluate(() => !!window.__duck), 'the page duck');
    const fam = () => p.evaluate(() => window.__duck.babies.map((b) => b.stage));
    const before = await fam();
    assert.ok(before.length >= 3, 'a family to grow');
    assert.ok(new Set(before).size > 1, 'at different stages: ' + before);
    await p.evaluate(() => document.getElementById('birdsBtn').click());
    assert.equal(await p.evaluate(() => !!window.__duck.flock), true);
    await until(() => p.evaluate(() => document.querySelectorAll('[data-cursor-duck-sky]').length === 1), 'the birds\' layer', 2000);
    // one more day: the two behind the eldest reach their next stage
    await p.evaluate(() => document.getElementById('dayBtn').click());
    await until(async () => { const now = await fam(); return now[1] === before[1] + 1 && now[2] === before[2] + 1; }, 'two growth spurts', 12000);
    // and another: the eldest is grown up, leaves, and an egg takes her place
    await p.evaluate(() => document.getElementById('dayBtn').click());
    await until(() => p.evaluate(() => !!window.__duck.fledge), 'her farewell', 12000);
    await until(() => p.evaluate(() => !!window.__duck.babies[0].egg), 'the egg', 3000);
    await until(() => p.evaluate(() => !window.__duck.babies[0].egg && window.__duck.babies[0].stage === 0 && !window.__duck.fledge), 'the hatchling', 9000);
    // nothing of this page's play is stored or counted
    assert.equal(await stored(), storedBefore);
    assert.deepEqual(p.errors, []);
  });

  console.log('Drifting leaves');

  await test('leaves: on their own only from September through November', async () => {
    for (const [iso, expected] of [
      ['2026-08-31T12:00:00', false], ['2026-09-01T12:00:00', true], ['2026-10-15T12:00:00', true],
      ['2026-11-30T12:00:00', true], ['2026-12-01T12:00:00', false], ['2027-03-15T12:00:00', false]
    ]) {
      const page = await open({ hash: '#clock=' + iso, cfg: { playfulness: 1 } });
      await noGiftToday(page);
      await settle(page);
      await duck(page, 'setEngine', 'fishCd', 999);
      await duck(page, 'setEngine', 'visitorCd', 999);
      await duck(page, 'leafNow');
      await sleep(200);
      const c = await state(page);
      assert.equal(!!c.leaf, expected, iso);
      await close(page);
    }
  });

  await test('leaves: not on their own under reduced motion, with effects off or at low playfulness', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00', cfg: { playfulness: 1 } });
    await noGiftToday(page);
    await settle(page);
    await duck(page, 'setEngine', 'fishCd', 999);
    await duck(page, 'setEngine', 'visitorCd', 999);
    await duck(page, 'apply', { reduceMotion: true });
    await duck(page, 'leafNow');
    await sleep(200);
    assert.equal((await state(page)).leaf, null, 'reduced motion');
    await duck(page, 'apply', { reduceMotion: false, effects: false });
    await duck(page, 'leafNow');
    await sleep(200);
    assert.equal((await state(page)).leaf, null, 'effects off');
    await duck(page, 'apply', { effects: true, playfulness: 0.2 });
    await duck(page, 'leafNow');
    await sleep(200);
    assert.equal((await state(page)).leaf, null, 'low playfulness');
    await duck(page, 'apply', { playfulness: 1 });
    await duck(page, 'leafNow');
    await sleep(200);
    assert.ok((await state(page)).leaf, 'and on again');
  });

  await test('leaves: reduced motion follows the real media query, a requested leaf stays calm', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await until(async () => (await state(page)).cfg.reduceMotion === true, 'the OS setting to arrive', 2000);
    await settle(page);
    await duck(page, 'trigger', 'leaf');
    const c = await state(page);
    assert.ok(c.leaf, 'the button still works');
    assert.equal(c.leaf.spin, 0);
    assert.equal(c.leaf.z, 0, 'no fall');
  }, { chromeOnly: true, why: 'media feature emulation needs CDP; the engine side is covered above' });

  await test('leaves: she taps one that drifts close, and it counts', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
    await noGiftToday(page);
    await settle(page);
    await page.mouse.move(700, 450);
    await duck(page, 'spawnLeafAt', 60, 6);
    await duck(page, 'setEngine', 'pointerIdle', 0);
    const nudged = await until(async () => { const c = await state(page); return c.state === 'leafnudge' || c.state === 'sleep' ? c : null; }, 'a reaction', 3000);
    if (nudged.state === 'sleep') return;   // the other branch of the coin toss has its own test
    const c = await until(async () => { const v = await state(page); return v.state !== 'leafnudge' ? v : null; }, 'the tap', 3000);
    assert.equal(c.stats.leaves, 1);
    assert.ok(Math.abs(c.leaf.vx) > 5, 'the leaf got a push');
  });

  await test('leaves: no early bedtime against the nap setting, nor past a bedtime ritual', async () => {
    let page = await open({ hash: '#clock=2026-10-15T12:00:00', cfg: { sleepAfter: 60 } });
    await noGiftToday(page);
    await settle(page);
    for (let i = 0; i < 4; i++) {
      await duck(page, 'setEngine', 'pointerIdle', 5);
      await duck(page, 'spawnLeafAt', 40, 4);
      const c = await until(async () => { const v = await state(page); return v.state !== 'idle' && v.state !== 'look' && v.state !== 'bob' ? v : null; }, 'a reaction', 2500);
      assert.equal(c.state, 'leafnudge', 'round ' + i);
      await until(async () => (await state(page)).state !== 'leafnudge', 'the tap', 2500);
      await duck(page, 'setEngine', 'leaf', null);
    }
    await close(page);
    page = await open({ hash: '#clock=2026-10-15T12:00:00', cfg: { sleepAfter: 5, ducklings: 2 } });
    await noGiftToday(page);
    await settle(page);
    await duck(page, 'setEngine', 'pointerIdle', 4);
    await duck(page, 'spawnLeafAt', 40, 4);
    const c = await until(async () => { const v = await state(page); return v.state !== 'idle' && v.state !== 'look' && v.state !== 'bob' ? v : null; }, 'a reaction', 2500);
    assert.equal(c.state, 'leafnudge', 'ducklings first');
  });

  await test('stats: a delayed save carries what another tab reported meanwhile', async () => {
    const page = await open();
    await settle(page);
    await duck(page, 'setEngine', 'pointerIdle', 1);
    // two counts in quick succession: the second one goes out with the delayed write
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'dive', 1500);
    await page.keyboard.press('Escape');
    await until(async () => !(await state(page)).submerged, 'back', 1500);
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'dive again', 1500);
    // meanwhile another tab wrote: pets went up
    await duck(page, 'storageSet', 'local', { stats: { pets: 42, pecks: 0, hides: 2 } });
    await sleep(2300);
    const stored = (await duck(page, 'storageGet', 'local', { stats: null })).stats;
    assert.equal(stored.pets, 42, 'the other tab\'s count survived');
  });

  await test('leaves: she dozes off and it comes to rest on her; waking shakes it off', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
    await noGiftToday(page);
    const s = await settle(page);
    await duck(page, 'trigger', 'sleep');
    await until(async () => (await state(page)).state === 'sleep', 'nap', 3000);
    await sleep(1800);   // she coasts to a stop first, and that glide rightly counts as motion
    await duck(page, 'spawnLeafAt', s.r * 2.4, 0);
    const on = await until(async () => { const c = await state(page); return c.leaf && c.leaf.on ? c : null; }, 'the leaf to settle', 8000);
    assert.equal(on.stats.leaves, 1);
    await duck(page, 'countFrames');
    await sleep(1000);
    const fps = await duck(page, 'frames');
    assert.ok(fps <= 40, `a leaf on a sleeping duck keeps the calm rate: ${fps} fps, busy ${JSON.stringify(await duck(page, 'busyFrames'))}`);
    await page.mouse.move(650, 400, { steps: 6 });
    const off = await until(async () => { const c = await state(page); return c.state !== 'sleep' ? c : null; }, 'her to wake', 2000);
    await until(async () => { const c = await state(page); return !c.leaf || !c.leaf.on; }, 'the leaf to fall', 2000);
    void off;
    assert.deepEqual(page.errors, []);
  });

  await test('leaves: one left behind fades instead of stretching the stage', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
    await noGiftToday(page);
    await settle(page, 200, 500);
    await duck(page, 'spawnLeafAt', 40, 0);
    await duck(page, 'setEngine', 'leafCd', 999);
    await page.mouse.move(1000, 150, { steps: 6 });
    await until(async () => (await state(page)).leaf === null, 'the leaf to go', 6000);
  });

  console.log('Days together');

  await test('days: the first visit of a day counts it, on the page she is on', async () => {
    let page = await open();
    await duck(page, 'storageClear', 'local');
    await close(page);
    page = await open({ hash: '#clock=2026-11-13T10:00:00', claims: true });
    await duck(page, 'storageClear', 'local');              // open() wrote its own counters; start from nothing
    await page.mouse.move(600, 400);
    const d = await until(() => daysOf(page), 'the day to be counted', 9000);
    assert.deepEqual([d.last, d.streak, d.best, d.total], ['2026-11-13', 1, 1, 1]);
    assert.ok(Math.abs(d.at - new Date('2026-11-13T10:00:00').getTime()) < 60000, 'with the moment of the visit: ' + d.at);
    const g = (await local(page, { gifts: null })).gifts;
    assert.equal(g.last, '2026-11-13', 'the gift comes with the same visit');
    assert.ok(await broodOf(page), 'and the family has its record');
    // the rest of the day: nothing more, however long she is watched
    await sleep(4500);
    assert.deepEqual((await daysOf(page)).total, 1);
    assert.deepEqual(page.errors, []);
  });

  await test('days: day after day through the background page, and a missed day', async () => {
    const page = await open();
    await duck(page, 'storageClear', 'local');
    const steps = [
      ['2026-11-13', 1, 1, 1], ['2026-11-13', 1, 1, 1], ['2026-11-14', 2, 2, 2], ['2026-11-15', 3, 3, 3],
      ['2026-11-17', 1, 3, 4],                               // the 16th is missing
      ['2026-11-18', 2, 3, 5], ['2026-11-19', 3, 3, 6], ['2026-11-20', 4, 4, 7]
    ];
    for (const [day, streak, best, total] of steps) {
      await duck(page, 'claim', day, 0);
      const d = await daysOf(page);
      assert.deepEqual([d.last, d.streak, d.best, d.total], [day, streak, best, total], day);
    }
  });

  await test('days: the streak runs through the month end, New Year and a leap day', async () => {
    const page = await open();
    for (const run of [['2026-11-29', '2026-11-30', '2026-12-1'], ['2026-12-30', '2026-12-31', '2027-1-1', '2027-1-2'], ['2028-2-27', '2028-2-28', '2028-2-29', '2028-3-1']]) {
      await duck(page, 'storageClear', 'local');
      for (const day of run) await duck(page, 'claim', day, 0);
      const d = await daysOf(page);
      assert.deepEqual([d.last, d.streak, d.total], [run[run.length - 1], run.length, run.length], run.join(' '));
      assert.equal((await local(page, { gifts: null })).gifts.total, run.length, 'a gift for every one of them');
    }
  });

  await test('days: several tabs at once count the day once, and the ducklings grow once', async () => {
    const first = await open({ cfg: { ducklings: 3 } });
    await duck(first, 'storageSet', 'local', {
      days: { last: '2026-11-13', streak: 4, best: 6, total: 20 }, gifts: { last: '2026-11-13', total: 3, counts: { shell: 3 } },
      brood: { ages: [1, 5, 9, 4, 4, 4, 4, 4], fledged: 2 }
    });
    await close(first);
    const pages = await Promise.all([1, 2, 3].map(() => open({ hash: '#clock=2026-11-14T09:00:00', claims: true, cfg: { ducklings: 3 } })));
    const replies = await Promise.all(pages.map((p) => duck(p, 'claim', '2026-11-14', 0)));
    assert.equal(replies.filter((r) => r && r.gift).length, 1, JSON.stringify(replies));
    assert.equal(replies.filter((r) => r && r.ages).length, 1, 'one of them was told about the growth');
    await sleep(4500);                                       // the tabs' own claims come and find nothing left to do
    const d = await daysOf(pages[2]);
    assert.deepEqual([d.last, d.streak, d.best, d.total], ['2026-11-14', 5, 6, 21]);
    const b = await broodOf(pages[2]);
    assert.deepEqual(b.ages, [2, 6, 10, 4, 4, 4, 4, 4], 'the three that are out, one day each');
    assert.equal(b.fledged, 2);
  });

  await test('days: a tab left open past midnight counts the new day when its owner is back', async () => {
    const page = await open({ hash: '#clock=2026-11-20T23:59:30', claims: true });
    await duck(page, 'storageSet', 'local', {
      days: { last: '2026-11-20', streak: 7, best: 7, total: 7 }, gifts: { last: '2026-11-20', total: 7, counts: { pebble: 7 } }
    });
    await sleep(1200);
    await duck(page, 'setClock', '2026-11-21T00:00:10');
    await duck(page, 'setEngine', 'pointerIdle', 300);       // nobody at the mouse
    await sleep(2500);
    assert.equal((await daysOf(page)).streak, 7, 'an empty room is not a day together');
    await page.mouse.move(500, 300, { steps: 4 });
    const d = await until(async () => { const v = await daysOf(page); return v.streak === 8 ? v : null; }, 'the day when somebody is back', 6000);
    assert.deepEqual([d.last, d.total], ['2026-11-21', 8]);
  });

  await test('days: not on a paused site and not while switched off', async () => {
    let page = await open();
    const before = { days: { last: '2026-11-10', streak: 2, best: 2, total: 2 }, gifts: { last: '2026-11-10', total: 2, counts: { pebble: 2 } } };
    await duck(page, 'storageSet', 'local', before);
    await close(page);
    page = await open({ hash: '#clock=2026-11-11T09:00:00', claims: true, cfg: { disabledHosts: ['127.0.0.1'] } });
    await sleep(4500);
    assert.equal((await daysOf(page)).total, 2, 'paused site');
    await duck(page, 'storageSet', 'sync', { disabledHosts: [], enabled: false });
    await sleep(4500);
    assert.equal((await daysOf(page)).total, 2, 'switched off');
    await duck(page, 'storageSet', 'sync', { enabled: true });
    await until(async () => (await daysOf(page)).total === 3, 'the day once she is on the page', 8000);
    assert.equal((await daysOf(page)).streak, 3);
  });

  await test('migration: the first visit after the update takes the 1.9.0 streak along', async () => {
    let page = await open();
    await as190(page, { streakDays: 12, streakLast: '2026-11-12' }, { last: '2026-11-12', total: 8, counts: { pebble: 8 } });
    await close(page);
    page = await open({ hash: '#clock=2026-11-13T09:00:00', claims: true, cfg: { ducklings: 2 } });
    await as190(page, { streakDays: 12, streakLast: '2026-11-12' }, { last: '2026-11-12', total: 8, counts: { pebble: 8 } });
    await page.mouse.move(600, 400);
    const d = await until(() => daysOf(page), 'the new record', 9000);
    assert.deepEqual([d.last, d.streak, d.best, d.total], ['2026-11-13', 13, 13, 13]);
    const b = await broodOf(page);
    assert.deepEqual(b.ages.slice(0, 3), [1, 6, 10], 'the starting family, the two that are out a day older');
    assert.equal((await local(page, { gifts: null })).gifts.total, 9);
    const stats = (await local(page, { stats: null })).stats;
    assert.equal(stats.pets, 3, 'the play counters are left alone');
    assert.deepEqual(page.errors, []);
  });

  await test('migration: updated on a day 1.9.0 had counted, the record is written and nothing counted twice', async () => {
    const page = await open({ hash: '#clock=2026-11-13T15:00:00' });
    await as190(page, { streakDays: 5, streakLast: '2026-11-13' }, { last: '2026-11-13', total: 5, counts: { shell: 5 } });
    const res = await duck(page, 'claim', '2026-11-13', 0);
    assert.equal(res.gift, null);
    assert.deepEqual(res.news, []);
    const d = await daysOf(page);
    assert.deepEqual([d.last, d.streak, d.best, d.total], ['2026-11-13', 5, 5, 5]);
    assert.deepEqual((await broodOf(page)).ages.slice(0, 4), [0, 5, 10, 15], 'nobody grew: the day was spent already');
    // the next day goes on from there
    await duck(page, 'claim', '2026-11-14', 0);
    assert.equal((await daysOf(page)).streak, 6);
  });

  await test('migration: a fresh install starts everything at nothing', async () => {
    const page = await open();
    await duck(page, 'storageClear', 'local');
    const res = await duck(page, 'claim', '2026-11-13', 0);
    assert.ok(res.gift, 'a first gift');
    const all = await local(page, null);
    assert.deepEqual([all.days.streak, all.days.best, all.days.total, all.gifts.total, all.brood.fledged], [1, 1, 1, 1, 0]);
    assert.equal(all.stats, undefined, 'the counters are the page\'s to write');
  });

  await test('migration: damaged records in storage are mended instead of spreading', async () => {
    const page = await open({ cfg: { ducklings: 3 } });
    await duck(page, 'storageSet', 'local', {
      days: { last: 17, streak: 'x', best: -4, total: null }, brood: { ages: ['a', null, 99], fledged: 'y' },
      gifts: { last: '2026-11-13', total: 1, counts: { pebble: 1 } }
    });
    const res = await duck(page, 'claim', '2026-11-13', 0);
    assert.equal(res.gift, null);
    const d = await daysOf(page), b = await broodOf(page);
    assert.deepEqual([d.last, d.streak, d.best, d.total], ['2026-11-13', 1, 1, 1]);
    assert.ok(b.ages.every((a) => Number.isInteger(a) && a >= 0 && a < 18), JSON.stringify(b.ages));
    // the first two got their starting ages and this day on top; the one with the impossible
    // age counted as nearly grown, so today she left
    assert.deepEqual([b.ages.slice(0, 3), b.fledged], [[1, 6, 0], 1]);
    // and a claim that isn't a date changes nothing: no day, no growth, no gift
    const before = await local(page, null);
    for (const bad of ['tomorrow', '', '2026-13-40', null]) {
      const r = await duck(page, 'claim', bad, 0);
      assert.deepEqual(r, { gift: null, news: [] }, String(bad));
    }
    assert.deepEqual(await local(page, null), before);
    // the real day still gets what it is due afterwards
    assert.ok((await duck(page, 'claim', '2026-11-14', 0)).gift, 'the next day brings its gift');
    const s = await state(page);
    assert.ok(s.babies.every((k) => k.r > 0 && k.stage >= 0), 'the ducklings on the page are fine');
  });

  console.log('Ducklings that grow up');

  await test('brood: every duckling shows the stage of her age', async () => {
    const page = await open({ cfg: { ducklings: 4, model: 'pirate' } });
    await duck(page, 'storageSet', 'local', { brood: { ages: [0, 4, 8, 14, 0, 0, 0, 0], fledged: 0 } });
    const s = await until(async () => { const v = await state(page); return v.babies.length === 4 && v.babies[3].stage === 3 ? v : null; }, 'the family', 3000);
    assert.deepEqual(s.babies.map((b) => b.stage), [0, 1, 2, 3]);
    for (let i = 1; i < 4; i++) {
      assert.ok(s.babies[i].r > s.babies[i - 1].r, 'bigger with every stage');
      assert.ok(s.babies[i].neck > s.babies[i - 1].neck, 'and longer in the neck');
      assert.ok(s.babies[i].gap - s.babies[i - 1].gap > s.babies[i - 1].gap - (i > 1 ? s.babies[i - 2].gap : 0), 'with more room in the row');
    }
    assert.ok(Math.abs(s.babies[0].r - s.r * 0.55) < 0.01, 'the fluffball is the size the ducklings always were');
    assert.ok(s.babies[3].r < s.r, 'and none is as big as mama');
    assert.ok(s.babies.every((b) => b.hat === null), 'mama keeps her pirate hat to herself');
    // another model: same ages, same stages
    await duck(page, 'storageSet', 'sync', { model: 'swan' });
    const s2 = await until(async () => { const v = await state(page); return v.cfg.model === 'swan' ? v : null; }, 'the swan', 2000);
    assert.deepEqual(s2.babies.map((b) => b.stage), [0, 1, 2, 3]);
    // fewer and more ducklings: each one keeps her own age
    await duck(page, 'storageSet', 'sync', { ducklings: 2 });
    await until(async () => (await state(page)).babies.length === 2, 'two', 2000);
    await duck(page, 'storageSet', 'sync', { ducklings: 4 });
    const s3 = await until(async () => { const v = await state(page); return v.babies.length === 4 ? v : null; }, 'four again', 2000);
    assert.deepEqual(s3.babies.map((b) => b.stage), [0, 1, 2, 3]);
    assert.deepEqual(page.errors, []);
  });

  await test('brood: a new day lets the ones that are out grow, on the page and in storage', async () => {
    let page = await open();
    const setup = {
      days: { last: '2026-11-13', streak: 2, best: 2, total: 2 }, gifts: { last: '2026-11-13', total: 2, counts: { pebble: 2 } },
      brood: { ages: [2, 6, 11, 2, 2, 2, 2, 2], fledged: 0 }
    };
    await duck(page, 'storageSet', 'local', setup);
    await close(page);
    page = await open({ hash: '#clock=2026-11-14T09:00:00', claims: true, cfg: { ducklings: 3 } });
    await duck(page, 'storageSet', 'local', setup);
    await page.mouse.move(600, 400);
    const before = await state(page);
    assert.deepEqual(before.babies.map((b) => b.stage), [0, 1, 2]);
    await until(async () => (await daysOf(page)).streak === 3, 'the new day', 9000);
    assert.deepEqual((await broodOf(page)).ages, [3, 7, 12, 2, 2, 2, 2, 2], 'the fourth stays at home and stays as she is');
    // each of the three gets her moment, one after the other, once the gift is on the water
    const seen = [];
    const done = await until(async () => {
      const v = await state(page);
      seen.push(v.babies.map((b) => b.stage).join(''));
      return v.brood.queue.length === 0 && v.babies[2].stage === 3 ? v : null;
    }, 'three growth spurts', 20000, 100);
    assert.deepEqual(done.babies.map((b) => b.stage), [1, 2, 3]);
    assert.deepEqual(done.brood.shown.slice(0, 3), [3, 7, 12]);
    assert.deepEqual([...new Set(seen)], ['012', '112', '122', '123'], 'one at a time, front to back');
    assert.equal(done.state === 'gift', false);
    assert.deepEqual(page.errors, []);
  });

  await test('brood: grown up, she flies off and a new one hatches from an egg in her place', async () => {
    let page = await open();
    const setup = {
      days: { last: '2026-11-13', streak: 2, best: 2, total: 2 }, gifts: { last: '2026-11-14', total: 2, counts: { pebble: 2 } },
      brood: { ages: [17, 5, 2, 2, 2, 2, 2, 2], fledged: 4 }
    };
    await duck(page, 'storageSet', 'local', setup);
    await close(page);
    page = await open({ hash: '#clock=2026-11-14T09:00:00', claims: true, cfg: { ducklings: 2 } });
    await duck(page, 'storageSet', 'local', setup);
    await page.mouse.move(600, 400);
    const kid = (await state(page)).babies[0];
    assert.equal(kid.stage, 3);
    const f = await until(async () => (await state(page)).fledge, 'her farewell', 12000, 40);
    assert.ok(Math.hypot(f.x - kid.x, f.y - kid.y) < 120, 'where she was swimming');
    const b = await broodOf(page);
    assert.deepEqual([b.ages[0], b.ages[1], b.fledged], [0, 6, 5]);
    // up and away, fading; her sister stays who she is
    const up = await until(async () => { const v = await state(page); return v.fledge && v.fledge.rise > 30 ? v : null; }, 'the take-off', 4000, 30);
    assert.equal(up.babies[1].stage, 1);
    assert.ok(up.stage.w * up.stage.h <= 900 * 720, `the stage follows her up, not across the page: ${up.stage.w}x${up.stage.h}`);
    await until(async () => { const v = await state(page); return v.fledge === null && v.babies[0].egg !== null && v.babies[0].egg >= 0; }, 'the egg in her place', 5000, 40);
    const out = await until(async () => { const v = await state(page); return v.babies[0].egg === null ? v : null; }, 'the hatchling', 5000, 40);
    assert.equal(out.babies[0].stage, 0);
    assert.ok(Math.abs(out.babies[0].r - out.r * 0.55) < 0.01, 'a fluffball');
    await sleep(600);
    const calm = await state(page);
    assert.deepEqual([calm.fledge, calm.brood.queue.length, calm.babies[0].vanish], [null, 0, 0]);
    assert.deepEqual(page.errors, []);
  });

  await test('brood: what happened in another tab arrives without the ceremony', async () => {
    const page = await open({ cfg: { ducklings: 2 } });
    await duck(page, 'storageSet', 'local', { brood: { ages: [2, 17, 0, 0, 0, 0, 0, 0], fledged: 0 }, days: { last: '2026-11-13', streak: 1, best: 1, total: 1 } });
    await until(async () => (await state(page)).babies[1].stage === 3, 'the family', 2000);
    // the claim is made elsewhere: this page only sees storage change
    await duck(page, 'claim', '2026-11-14', 0);
    const s = await until(async () => { const v = await state(page); return v.babies[0].stage === 1 && v.babies[1].stage === 0 ? v : null; }, 'the new looks', 2000);
    assert.deepEqual([s.fledge, s.brood.queue.length, s.babies[1].egg], [null, 0, null]);
    assert.equal((await broodOf(page)).fledged, 1);
  });

  await test('brood: the ceremony waits while she is under water, and while they are in the nest', async () => {
    const page = await open({ cfg: { ducklings: 2 } });
    await settle(page);
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'dive', 2000);
    await duck(page, 'setBrood', [3, 0, 0, 0, 0, 0, 0, 0], [{ slot: 0, kind: 'grow', stage: 1 }, { slot: 1, kind: 'fledge' }]);
    await sleep(2500);
    let s = await state(page);
    assert.deepEqual([s.brood.queue.length, s.fledge], [2, null], 'nothing happens down there');
    await page.keyboard.press('Escape');
    // they come up one after the other: each ceremony starts with its duckling in view, not on empty water
    const starts = [];
    s = await until(async () => {
      const v = await state(page);
      if (v.brood.queue.length < 2 - starts.length) starts.push(v);
      return v.brood.queue.length === 0 && !v.fledge && v.babies[1].egg === null ? v : null;
    }, 'both ceremonies', 15000, 25);
    assert.equal(starts.length, 2);
    assert.ok(starts[0].babies[0].vanish === 0 && starts[0].babies[0].submerge < 0.5, 'the first is up for her growth spurt: ' + JSON.stringify(starts[0].babies[0]));
    assert.notEqual(starts[0].state, 'surface', 'and mama has finished coming up');
    assert.equal(starts[0].submerged, false);
    assert.deepEqual(s.babies.map((b) => b.stage), [1, 0]);
    // tucked in for the night: nobody is woken for a growth spurt
    await duck(page, 'trigger', 'sleep');
    await until(async () => (await state(page)).state === 'sleep', 'her nap', 12000);
    await duck(page, 'setBrood', [7, 0, 0, 0, 0, 0, 0, 0], [{ slot: 0, kind: 'grow', stage: 2 }]);
    await sleep(2500);
    s = await state(page);
    assert.deepEqual([s.brood.queue.length, s.babies[0].stage, s.state], [1, 1, 'sleep']);
    await page.mouse.move(640, 430, { steps: 4 });
    s = await until(async () => { const v = await state(page); return v.brood.queue.length === 0 && v.babies[0].stage === 2 ? v : null; }, 'the spurt once they are up', 9000);
    assert.deepEqual(page.errors, []);
  });

  await test('brood: sent under water mid-ceremony, the egg waits and hatches once they are back', async () => {
    const page = await open({ cfg: { ducklings: 1 } });
    await settle(page);
    await duck(page, 'setBrood', [0, 0, 0, 0, 0, 0, 0, 0], [{ slot: 0, kind: 'fledge' }]);
    await until(async () => (await state(page)).fledge, 'her farewell', 5000, 40);
    await page.keyboard.press('Escape');
    const under = await until(async () => { const v = await state(page); return v.parked ? v : null; }, 'the scene to empty', 8000);
    assert.equal(under.fledge, null, 'she left with the dive');
    const t0 = under.babies[0].egg;
    assert.ok(t0 !== null && t0 < 2, 'the egg is still an egg: ' + t0);
    await sleep(3000);
    assert.equal((await state(page)).babies[0].egg, t0, 'and its clock stands still down there');
    await page.keyboard.press('Escape');
    const out = await until(async () => { const v = await state(page); return !v.submerged && v.babies[0].egg === null ? v : null; }, 'the hatchling', 9000, 50);
    assert.deepEqual([out.babies[0].stage, out.babies[0].vanish], [0, 0]);
    assert.deepEqual(page.errors, []);
  });

  await test('brood: under reduced motion she fades where she swims, and the egg does not rock', async () => {
    const page = await open({ cfg: { ducklings: 1 } });
    await settle(page);
    await duck(page, 'setBrood', [17, 0, 0, 0, 0, 0, 0, 0]);
    await duck(page, 'apply', { reduceMotion: true });
    await duck(page, 'setBrood', [0, 0, 0, 0, 0, 0, 0, 0], [{ slot: 0, kind: 'fledge' }]);
    let highest = 0, faded = false;
    await until(async () => {
      const v = await state(page);
      if (v.fledge) { highest = Math.max(highest, v.fledge.rise); if (v.fledge.alpha < 0.5) faded = true; }
      return v.brood.queue.length === 0 && !v.fledge && v.babies[0].egg === null && v.babies[0].stage === 0;
    }, 'the quiet version', 12000, 40);
    assert.equal(highest, 0, 'no take-off');
    assert.ok(faded, 'she fades out instead');
  });

  await test('brood: big ducklings still fit the nest, and mama gets to sleep', async () => {
    const page = await open({ cfg: { ducklings: 6, sleepAfter: 5 } });
    await duck(page, 'setBrood', [14, 15, 16, 17, 13, 12, 0, 0]);
    await settle(page);
    await duck(page, 'trigger', 'sleep');
    const s = await until(async () => { const v = await state(page); return v.state === 'sleep' ? v : null; }, 'her nap after tucking six big ones in', 16000);
    assert.equal(s.babies.length, 6);
    assert.deepEqual(page.errors, []);
  });

  console.log('Autumn migration');

  // A flock on its way, with nothing else going on around her.
  async function quietPond(page) {
    await duck(page, 'setEngine', 'fishCd', 999);
    await duck(page, 'setEngine', 'visitorCd', 999);
    await duck(page, 'setEngine', 'leafCd', 999);
  }

  await test('birds: on their own only from September through November', async () => {
    for (const [iso, expected] of [
      ['2026-08-31T12:00:00', false], ['2026-09-01T12:00:00', true], ['2026-10-15T12:00:00', true],
      ['2026-11-13T12:00:00', true], ['2026-11-30T23:30:00', true], ['2026-12-01T00:30:00', false], ['2027-04-10T12:00:00', false]
    ]) {
      const page = await open({ hash: '#clock=' + iso, cfg: { playfulness: 1 } });
      await noGiftToday(page);
      await quietPond(page);
      await duck(page, 'flockNow');
      await sleep(250);
      const c = await state(page);
      assert.equal(!!c.flock, expected, iso);
      assert.ok(c.flockCd > 400, 'and the next ones are minutes away: ' + c.flockCd);
      await close(page);
    }
  });

  await test('birds: not on their own under reduced motion, with effects off, at low playfulness or while she is hidden', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00', cfg: { playfulness: 1 } });
    await noGiftToday(page);
    await quietPond(page);
    await settle(page);
    const none = async (why) => {
      await duck(page, 'flockNow');
      await sleep(250);
      const c = await state(page);
      assert.equal(c.flock, null, why);
      assert.equal(c.sky, null, why + ': no layer either');
    };
    await duck(page, 'apply', { reduceMotion: true });
    await none('reduced motion');
    await duck(page, 'apply', { reduceMotion: false, effects: false });
    await none('effects off');
    await duck(page, 'apply', { effects: true, playfulness: 0.2 });
    await none('low playfulness');
    await duck(page, 'apply', { playfulness: 1 });
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'dive', 2000);
    await none('hidden with Esc');
    await page.keyboard.press('Escape');
    await until(async () => !(await state(page)).submerged, 'back', 2000);
    await duck(page, 'flockNow');
    await until(async () => (await state(page)).flock, 'and on again', 1500);
  });

  await test('birds: rare by default, the first minutes of a page stay empty', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00', cfg: { playfulness: 1 } });
    const c = await state(page);
    assert.ok(c.flockCd >= 85 && c.flockCd <= 240, 'first flock after ' + c.flockCd + ' s');
    assert.equal(c.flock, null);
    assert.equal(c.sky, null, 'no second layer on the page while nothing flies');
  });

  await test('birds: they cross the top on a layer of their own, and the page never notices', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
    await noGiftToday(page);
    await quietPond(page);
    await page.mouse.move(700, 520);
    await duck(page, 'place', 620, 540);
    await sleep(900);
    const idle = await state(page);
    const over0 = await duck(page, 'overflow');
    await duck(page, 'trigger', 'birds');
    const xs = [], samples = [];
    await until(async () => {
      const v = await state(page);
      if (!v.flock) return samples.length > 5;
      if (v.sky) {
        samples.push(v);
        xs.push(v.flock.x * v.flock.dir);
      }
      return false;
    }, 'the flock to cross', 22000, 60);
    assert.ok(samples.length > 20, 'watched it cross: ' + samples.length + ' samples');
    for (const v of samples) {
      assert.equal(v.sky.layers, 1);
      assert.equal(v.sky.position, 'fixed');
      assert.equal(v.sky.pointerEvents, 'none');
      assert.ok(v.sky.w <= 220 && v.sky.h <= 150, `a small layer: ${v.sky.w}x${v.sky.h}`);
      assert.ok(v.sky.y >= 0 && v.sky.y + v.sky.h <= 190, `along the top edge: ${v.sky.y}..${v.sky.y + v.sky.h}`);
      assert.ok(v.flock.n >= 5 && v.flock.n <= 7, 'a small V: ' + v.flock.n);
      // her own stage stays where she is, as small as when nothing flies
      assert.ok(v.stage.w * v.stage.h <= Math.max(idle.stage.w * idle.stage.h * 1.6, 448 * 384), `stage ${v.stage.w}x${v.stage.h}, idle ${idle.stage.w}x${idle.stage.h}`);
      assert.ok(v.stage.h < 500, 'and never reaches up to the birds: ' + v.stage.h);
    }
    for (let i = 1; i < xs.length; i++) assert.ok(xs[i] >= xs[i - 1] - 0.01, 'always onward');
    assert.ok(xs[xs.length - 1] - xs[0] > 600, 'all the way across');
    assert.ok(samples.some((v) => v.sky.ink > 150), 'and they are painted: ' + Math.max(...samples.map((v) => v.sky.ink)));
    assert.deepEqual(await duck(page, 'overflow'), over0, 'no scrollbar came or went');
    const end = await state(page);
    assert.deepEqual([end.flock, end.sky], [null, null], 'gone, layer and all');
    // and with them gone the scene is calm again
    await sleep(1500);
    await duck(page, 'countFrames');
    await sleep(1000);
    const fps = await duck(page, 'frames');
    assert.ok(fps <= 40, `back to the calm rate: ${fps} fps, busy ${JSON.stringify(await duck(page, 'busyFrames'))}`);
    assert.deepEqual(page.errors, []);
  });

  await test('birds: a click on a link under the flock is the page\'s click', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
    await noGiftToday(page);
    await quietPond(page);
    await page.mouse.move(700, 520);
    await duck(page, 'place', 620, 540);
    const link = await page.evaluate(() => { const r = document.getElementById('link').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    // several flocks if need be: each takes its own height, and this one has to pass over the link
    let over = null;
    for (let round = 0; round < 6 && !over; round++) {
      await duck(page, 'trigger', 'birds');
      over = await until(async () => {
        const v = await state(page);
        if (!v.flock) return 'gone';
        return v.sky && v.sky.x < link.x - 8 && v.sky.x + v.sky.w > link.x + 8 && v.sky.y < link.y - 4 && v.sky.y + v.sky.h > link.y + 4 ? v : null;
      }, 'the flock over the link', 22000, 25);
      if (over === 'gone') over = null;
    }
    assert.ok(over, 'a flock passed over the link');
    const top = await page.evaluate((p) => { const el = document.elementFromPoint(p.x, p.y); return el && el.id; }, link);
    assert.equal(top, 'link', 'the page still finds its link under the layer');
    await page.mouse.click(link.x, link.y);
    await sleep(80);
    const log = await page.evaluate(() => ({ click: window.__log.click, hash: location.hash }));
    assert.deepEqual(log.click, ['link']);
    assert.equal(log.hash, '#clicked');
  });

  await test('birds: she looks up, follows them and calls after them twice; it counts once', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00', cfg: { ducklings: 2 } });
    await noGiftToday(page);
    await quietPond(page);
    await settle(page, 600, 480);
    await duck(page, 'trigger', 'birds');
    const w = await until(async () => { const v = await state(page); return v.state === 'birdwatch' ? v : null; }, 'her to notice', 9000, 40);
    assert.ok(w.flock.prog > 0.09 && w.flock.prog < 0.8, 'once they are well in view: ' + w.flock.prog);
    const up = await until(async () => { const v = await state(page); return v.state === 'birdwatch' && v.headRot < -0.3 ? v : null; }, 'her beak to go up', 2500, 40);
    assert.equal(up.face, up.flock.x > up.x ? 1 : -1, 'turned toward them');
    assert.ok(up.babies.every((b) => b.headRot <= -0.4), 'the ducklings look up with her');
    assert.ok(up.speed < 40, 'and she has stopped to watch');
    const watched = [];
    const done = await until(async () => {
      const v = await state(page);
      if (v.state === 'birdwatch' && v.flock) watched.push(v);
      return v.calls >= 2 || !v.flock ? v : null;
    }, 'her two calls', 14000, 50);
    assert.equal(done.calls, 2);
    assert.equal(done.stats.flocks, 1);
    assert.ok(done.flock.called);
    assert.equal(done.flock.looks, 1, 'one look, start to finish');
    // she keeps facing them all the way (right overhead either side is fine), beak up
    for (const v of watched) {
      if (Math.abs(v.flock.x - v.x) > v.r) assert.equal(v.face, v.flock.x > v.x ? 1 : -1, 'facing them at ' + v.flock.prog.toFixed(2));
    }
    assert.ok(watched.filter((v) => v.headRot < -0.25).length > watched.length * 0.7, 'beak up most of the time');
    // and both calls came once they had passed her, or were nearly gone
    assert.ok((done.flock.x - done.x) * done.flock.dir > 0 || done.flock.prog > 0.7, 'she called after them');
    const after = await until(async () => { const v = await state(page); return !v.flock ? v : null; }, 'them to leave', 14000, 80);
    await until(async () => (await state(page)).state !== 'birdwatch', 'her to get on with her day', 2000);
    assert.equal((await state(page)).stats.flocks, 1, 'one flock, one count');
    assert.equal(after.sky, null);
    assert.deepEqual(page.errors, []);
  });

  await test('birds: asleep she lets them pass, and a moving cursor takes her along', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
    await noGiftToday(page);
    await quietPond(page);
    await settle(page, 600, 480);
    await duck(page, 'trigger', 'sleep');
    await until(async () => (await state(page)).state === 'sleep', 'nap', 3000);
    await duck(page, 'trigger', 'birds');
    await until(async () => { const v = await state(page); return v.flock && v.flock.prog > 0.5; }, 'half way', 12000);
    let s = await state(page);
    assert.equal(s.state, 'sleep');
    assert.equal(s.stats.flocks || 0, 0);
    await duck(page, 'setEngine', 'flock', null);
    await sleep(120);
    assert.equal((await state(page)).sky, null, 'the layer goes with the flock');
    // awake and watching, then the cursor moves off: she follows it, not the birds
    await page.mouse.move(610, 470, { steps: 3 });
    await settle(page, 600, 480);
    await duck(page, 'trigger', 'birds');
    await until(async () => (await state(page)).state === 'birdwatch', 'her to watch', 9000, 40);
    await page.mouse.move(150, 650, { steps: 12 });
    await until(async () => (await state(page)).state !== 'birdwatch', 'her to come along', 3000, 40);
    await until(async () => { const v = await state(page); return Math.hypot(v.x - 150, v.y - 650) < v.r * 4; }, 'her to arrive', 9000);
    assert.deepEqual(page.errors, []);
  });

  await test('birds: with the cursor on the move she stays with it, and says “!” at most once', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
    await noGiftToday(page);
    await quietPond(page);
    await settle(page, 300, 500);
    await duck(page, 'countSays');
    await duck(page, 'trigger', 'birds');
    // long sweeps to and fro, well ahead of her, for the whole crossing
    let looks = 0, watching = 0, samples = 0, i = 0;
    await until(async () => {
      i++;
      await page.mouse.move(600 + Math.sin(i / 5) * 420, 430 + Math.cos(i / 7) * 160, { steps: 3 });
      const v = await state(page);
      if (!v.flock) return true;
      samples++;
      looks = Math.max(looks, v.flock.looks);
      if (v.state === 'birdwatch') watching++;
      return false;
    }, 'the flock to cross', 22000, 25);
    const end = await state(page);
    assert.ok(samples > 40, 'swept through the crossing: ' + samples);
    // her “!” for the birds has its own blue; a cursor that jumps far or swipes through her
    // gets the reactions it always got
    assert.ok(end.says.filter((t) => t === '! #59b6f7').length <= 1, 'bubbles: ' + JSON.stringify(end.says));
    // however the input arrives (in bursts, in Firefox), another look takes two seconds to come
    assert.ok(looks <= 6, 'no flicker in and out of watching: ' + looks + ' looks, ' + watching + ' of ' + samples + ' samples watching');
    assert.deepEqual(page.errors, []);
  });

  await test('birds: Esc, the off switch and a paused site take the flock with them', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
    await noGiftToday(page);
    await quietPond(page);
    await settle(page);
    const inFlight = async () => {
      await duck(page, 'trigger', 'birds');
      await until(async () => (await state(page)).sky, 'the layer', 2000, 40);
    };
    await inFlight();
    await page.keyboard.press('Escape');
    await until(async () => (await state(page)).submerged, 'dive', 2000);
    assert.equal(await page.evaluate(() => document.querySelectorAll('[data-cursor-duck-sky]').length), 0, 'Esc');
    const parked = await until(async () => { const v = await state(page); return v.parked ? v : null; }, 'the scene to empty', 6000);
    assert.equal(parked.flock, null);
    await page.keyboard.press('Escape');
    await until(async () => !(await state(page)).submerged, 'back', 2000);
    await inFlight();
    await duck(page, 'storageSet', 'sync', { enabled: false });
    await until(() => page.evaluate(() => document.querySelectorAll('[data-cursor-duck-sky]').length === 0), 'switched off', 2000);
    await duck(page, 'storageSet', 'sync', { enabled: true });
    await until(async () => (await state(page)).running, 'on again', 2000);
    await inFlight();
    await duck(page, 'storageSet', 'sync', { disabledHosts: ['127.0.0.1'] });
    await until(() => page.evaluate(() => document.querySelectorAll('[data-cursor-duck-sky]').length === 0), 'paused site', 2000);
    await duck(page, 'storageSet', 'sync', { disabledHosts: [] });
    assert.deepEqual(page.errors, []);
  });

  await test('birds: a requested flock under reduced motion still crosses, and she keeps her wings still', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
    await noGiftToday(page);
    await quietPond(page);
    await settle(page, 600, 480);
    await duck(page, 'apply', { reduceMotion: true });
    await duck(page, 'trigger', 'birds');
    const a = await until(async () => { const v = await state(page); return v.flock && v.sky && v.sky.ink > 100 ? v : null; }, 'the gliding flock', 3000, 40);
    const b = await until(async () => { const v = await state(page); return v.flock && v.flock.prog > a.flock.prog + 0.2 ? v : null; }, 'it to move on', 6000);
    assert.ok(b.flock.prog > a.flock.prog);
    let flapped = 0, watched = 0;
    const done = await until(async () => {
      const v = await state(page);
      if (v.state === 'birdwatch') { watched++; flapped = Math.max(flapped, v.wing); }
      return v.calls >= 2 || !v.flock ? v : null;
    }, 'her calls', 14000, 30);
    assert.equal(done.calls, 2, 'she still calls after them');
    assert.ok(watched > 10, 'and was watched doing it: ' + watched);
    assert.ok(flapped < 0.1, 'no wave with the second call: ' + flapped);
    assert.deepEqual(page.errors, []);
  });

  console.log('Quiet by default');

  await test('calm: idle at about 30 fps with a small stage, leaf or not', async () => {
    const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
    await noGiftToday(page);
    // beside her: a cursor resting on her starts peekaboo, which rightly runs at full rate
    await page.mouse.move(700, 450);
    await duck(page, 'place', 620, 470);
    await sleep(1600);
    await duck(page, 'countFrames');
    await sleep(2000);
    const idle = await duck(page, 'frames') / 2;
    const s0 = await state(page);
    await duck(page, 'spawnLeafAt', s0.r * 4, 0);
    await sleep(300);
    await duck(page, 'countFrames');
    await sleep(2000);
    const withLeaf = await duck(page, 'frames') / 2;
    const s1 = await state(page);
    assert.ok(idle > 15 && idle < 40, `idle ${idle} fps`);
    assert.ok(withLeaf > 15 && withLeaf < 40, `with leaf ${withLeaf} fps`);
    assert.ok(s0.stage.w * s0.stage.h <= 512 * 512, `idle stage ${s0.stage.w}x${s0.stage.h}`);
    assert.ok(s1.stage.w * s1.stage.h <= s0.stage.w * s0.stage.h * 2.5, `leaf stage ${s1.stage.w}x${s1.stage.h}`);
    console.log(`       idle ${idle} fps on ${s0.stage.w}x${s0.stage.h}, with leaf ${withLeaf} fps on ${s1.stage.w}x${s1.stage.h}`);
  });

  console.log('Website');

  // The page's own duck, on the page as it is deployed. `viewport` for a phone,
  // `calm` for a visitor who asked the system for reduced motion.
  async function sitePage(pathname, opts = {}) {
    const ext = await open();
    await duck(ext, 'storageSet', 'sync', { disabledHosts: ['localhost'] });   // only the page's own duck here
    await close(ext);
    const page = await browser.newPage();
    openPages.add(page);
    await page.setViewport(opts.viewport || { width: 1100, height: 720 }).catch(() => {});
    if (opts.calm) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    if (opts.block) {
      // a file that never arrives (a flaky connection, a blocker)
      await page.setRequestInterception(true);
      page.on('request', (r) => (opts.block.test(r.url()) ? r.abort() : r.continue()).catch(() => {}));
    }
    if (opts.late) {
      // a file that arrives after the page has loaded (a slow connection)
      await page.setRequestInterception(true);
      page.on('request', (r) => setTimeout(() => r.continue().catch(() => {}), opts.late.test(r.url()) ? 1200 : 0));
    }
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(String(e)));
    // the console stays clean too, and every file is there (the pond's API is not part of this server)
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) page.errors.push('console: ' + m.text()); });
    page.on('response', (r) => { if (r.status() >= 400 && !/\/api\//.test(r.url())) page.errors.push(r.status() + ' ' + r.url()); });
    // what the page's own content security policy refused
    await page.evaluateOnNewDocument(() => {
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
    });
    await page.goto(siteBase + pathname, { waitUntil: 'load' });
    if (!opts.block) await until(() => page.evaluate(() => !!window.__duck), 'the page duck');
    return page;
  }
  // No script error, nothing refused by the policy.
  async function clean(page) {
    assert.deepEqual(page.errors, []);
    assert.deepEqual(await page.evaluate(() => window.__csp), []);
  }
  // A quiet duck that stays awake, so a test sees what it asked for and nothing else.
  const quiet = (page) => page.evaluate(() => window.__duck.apply({ sleepAfter: 60, playfulness: 0 }));
  const press = (page, sel) => page.evaluate((q) => document.querySelector(q).click(), sel);
  const text = (page, sel) => page.evaluate((q) => { const e = document.querySelector(q); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; }, sel);
  const sideways = (page) => page.evaluate(() => { const el = document.scrollingElement; return el.scrollWidth - el.clientWidth; });
  const stored = (page) => page.evaluate(() => JSON.stringify([Object.keys(localStorage).sort(), Object.keys(sessionStorage).sort()]));
  const kept = async (page) => (await stored(page)).replace('"cd-lang"', '');   // the language somebody picked may stay
  const PHONE = FIREFOX ? { width: 390, height: 844 } : { width: 390, height: 844, isMobile: true, hasTouch: true };
  // Which folds are open, by id; what of a list is on screen.
  const openFolds = (page) => page.evaluate(() => [...document.querySelectorAll('details[data-fold]')].filter((d) => d.open).map((d) => d.id));
  // (not by its box: Chromium lays out what is inside a closed fold as well)
  const shown = (page, sel) => page.evaluate((q) => [...document.querySelectorAll(q)].filter((e) => e.checkVisibility()).length, sel);
  const openAll = (page) => page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));

  await test('site: counts, new cards and the tricks run on the real engine', async () => {
    const page = await sitePage('/');
    const info = await page.evaluate(() => ({
      ach: document.getElementById('statAch').textContent,
      tricks: document.getElementById('statTricks').textContent,
      cards: ['f15h', 'f16h', 'f17h', 'f18h', 'f19h', 'f20h', 'f21h'].map((k) => (document.querySelector('[data-i18n="' + k + '"]') || {}).textContent),
      log: false
    }));
    info.log = await until(() => page.evaluate(() => document.getElementById('timeline').textContent.includes('1.11.0')), 'the duck log', 3000);
    assert.equal(info.ach, '76');
    assert.equal(info.tricks, '21');
    assert.ok(info.cards.every(Boolean), JSON.stringify(info.cards));
    assert.ok(info.log, 'the duck log lists 1.11.0');
    assert.ok(await page.evaluate(() => document.getElementById('timeline').textContent.includes('1.10.0')), 'and still 1.10.0');
    // the hero's two ducklings: a fluffball, and a big sister who is nearly fledged
    assert.deepEqual(await page.evaluate(() => window.__duck.babies.map((b) => b.stage)), [0, 3]);
    // (the label follows the browser's language, the bird doesn't)
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('#tricks button')].some((b) => b.textContent.includes('🕊'))), true);
    await page.evaluate(() => window.__duck.trigger('birds'));
    await until(() => page.evaluate(() => document.querySelectorAll('[data-cursor-duck-sky]').length === 1), 'the birds over the site', 2000);
    assert.equal(await sideways(page), 0, 'no sideways scroll');
    await page.evaluate(() => window.__duck.dropFlock());
    await page.evaluate(() => window.__duck.trigger('leaf'));
    assert.equal(await page.evaluate(() => !!window.__duck.leaf), true);
    await page.evaluate(() => window.__duck.trigger('gift'));
    assert.equal(await page.evaluate(() => window.__duck.duck.state), 'gift');
    await until(() => page.evaluate(() => !!window.__duck.giftObj), 'the gift', 5000);
    await page.mouse.move(500, 300);
    await sleep(300);
    await page.evaluate(() => window.__duck.trigger('quack'));
    await page.evaluate(() => { window.__duck.px = window.__duck.duck.x + 40; window.__duck.py = window.__duck.duck.y; });
    await page.keyboard.press('Escape');
    await until(() => page.evaluate(() => window.__duck.submerged), 'Esc on the site', 1500);
    await page.keyboard.press('Escape');
    await until(() => page.evaluate(() => !window.__duck.submerged), 'Esc again', 1500);
    await clean(page);
  });

  await test('site: the German start page carries the new cards and names', async () => {
    const page = await sitePage('/de/');
    const info = await page.evaluate(() => ({
      lang: document.documentElement.lang,
      f15: document.querySelector('[data-i18n="f15h"]').textContent,
      f18: document.querySelector('[data-i18n="f18h"]').textContent,
      f19: document.querySelector('[data-i18n="f19h"]').textContent,
      f20: document.querySelector('[data-i18n="f20h"]').textContent,
      f21: document.querySelector('[data-i18n="f21h"]').textContent,
      name: window.__duck.giftName('shell'),
      stage: window.__duck.stageName('fluff'), grown: window.__duck.stageName('grown')
    }));
    assert.equal(info.lang, 'de');
    assert.equal(info.f15, 'Am Schlafittchen');
    assert.equal(info.f18, 'Treibende Blätter');
    assert.deepEqual([info.f19, info.f20, info.f21], ['Vogelzug im Herbst', 'Küken, die heranwachsen', 'Tage zusammen']);
    assert.equal(info.name, 'Muschel');
    assert.deepEqual([info.stage, info.grown], ['Flaumküken', 'Ausgewachsen']);
    await clean(page);
  });

  await test('site: the try-it buttons speak German, and keep their state through a language switch', async () => {
    const page = await sitePage('/de/');
    assert.deepEqual([await text(page, '#roamBtn'), await text(page, '#diveBtn'), await text(page, '#birdsBtn'), await text(page, '[data-day="1"]'), await text(page, '[data-day="2"]')],
      ['🧭 Frei schwimmen lassen', '🤫 Abtauchen', '🕊️ Vögel schicken', '☀️ Ein Tag weiter', '💤 Einen Tag verpassen']);
    assert.equal(await text(page, '#streak'), '🔥 1 Tag in Folge Rekord: 1 · 1 Tag zusammen');
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#family .kid')].map((k) => k.textContent)),
      ['🐣 Flaumkükennoch 1 Tag', '🪶 Fast flüggenoch 2 Tage']);
    // the popup's own names for the tricks, from the German locale file
    const tricks = await page.evaluate(() => [...document.querySelectorAll('#tricks button')].map((b) => b.textContent));
    assert.ok(tricks.includes('🚶 Landgang') && tricks.includes('🕊️ Vogelzug') && tricks.includes('+ Mehr Kunststücke'), JSON.stringify(tricks));
    await press(page, '#hatBtn');
    await press(page, '#roamBtn');
    await press(page, '#diveBtn');
    assert.deepEqual([await text(page, '#diveBtn'), await text(page, '#roamBtn'), await text(page, '#wearing')],
      ['🫧 Wieder auftauchen', '🏊 Wieder folgen', 'Sie trägt: Kappe']);
    await press(page, '#langBtn');
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
    assert.deepEqual([await text(page, '#diveBtn'), await text(page, '#roamBtn'), await text(page, '#wearing'), await text(page, '#leafBtn')],
      ['🫧 Come back up', '🏊 Follow me again', 'Wearing: Cap', '🍂 Send a leaf']);
    assert.equal(await text(page, '#streak'), '🔥 1 day in a row Best: 1 · 1 day together');
    await clean(page);
  });

  await test('site: every trick button of the popup, eleven at once and the rest behind "More tricks"', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    const labels = () => page.evaluate(() => [...document.querySelectorAll('#tricks button')].map((b) => b.textContent));
    let l = await labels();
    assert.equal(l.length, 11 + 3, JSON.stringify(l));
    assert.deepEqual(l.slice(-3), ['+ More tricks', '🎲 Another duck', '🔇 Sound off']);
    assert.equal(await page.evaluate(() => document.getElementById('moreTricks').getAttribute('aria-expanded')), 'false');
    await press(page, '#moreTricks');
    l = await labels();
    assert.equal(l.length, 21 + 3, JSON.stringify(l));
    assert.equal(l.length - 3, Number(await text(page, '#statTricks')), 'as many as the page says the popup has');
    assert.ok(l.every((t) => /^\S+ \S/.test(t)), 'every one has a name: ' + JSON.stringify(l));
    assert.ok(l.includes('🌀 Pirouette') && l.includes('😴 Nap') && l.includes('🫣 Peekaboo'), JSON.stringify(l));
    // the ten open right after their switch, so Tab walks into them
    assert.deepEqual([l[11], l[12], l[21]], ['− Fewer tricks', '🧼 Preen', '🫣 Peekaboo'], JSON.stringify(l));
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'moreTricks', 'the keyboard keeps its place');
    assert.equal(await page.evaluate(() => document.getElementById('moreTricks').getAttribute('aria-expanded')), 'true');
    // they are the engine's own tricks
    await page.mouse.move(560, 330);
    await page.evaluate(() => [...document.querySelectorAll('#tricks button')].find((b) => b.textContent.includes('Pirouette')).click());
    assert.equal(await page.evaluate(() => window.__duck.duck.state), 'spin');
    await page.evaluate(() => [...document.querySelectorAll('#tricks button')].find((b) => b.textContent.includes('Nap')).click());
    assert.equal(await page.evaluate(() => window.__duck.duck.state), 'tuckin', 'with ducklings, a nap starts at the nest');
    await press(page, '#moreTricks');
    assert.equal((await labels()).length, 11 + 3);
    assert.equal(await sideways(page), 0);
    await clean(page);
  });

  await test('site: the cards send a leaf, the birds and a gift', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    await page.mouse.move(560, 330);
    const before = await stored(page);
    await press(page, '#leafBtn');
    assert.equal(await page.evaluate(() => !!window.__duck.leaf), true, 'a leaf');
    await press(page, '#birdsBtn');
    await until(() => page.evaluate(() => !!window.__duck.flock && document.querySelectorAll('[data-cursor-duck-sky]').length === 1), 'the birds', 2000);
    assert.equal(await sideways(page), 0, 'no sideways scroll under the flock');
    await page.evaluate(() => window.__duck.dropFlock());
    await press(page, '#giftBtn');
    assert.equal(await page.evaluate(() => window.__duck.duck.state), 'gift');
    await until(() => page.evaluate(() => !!window.__duck.giftObj), 'the gift', 6000);
    assert.equal(await stored(page), before, 'nothing is kept beyond the visit');
    // hidden with Esc, a button brings her back up for it
    await press(page, '#diveBtn');
    assert.equal(await page.evaluate(() => window.__duck.submerged), true);
    await press(page, '#birdsBtn');
    assert.equal(await page.evaluate(() => window.__duck.submerged), false);
    assert.equal(await text(page, '#diveBtn'), '🤫 Dive', 'and the dive button knows');
    // so does a new hat: she comes up to show it
    await press(page, '#diveBtn');
    await press(page, '#hatBtn');
    assert.deepEqual([await page.evaluate(() => window.__duck.submerged), await text(page, '#diveBtn')], [false, '🤫 Dive']);
    await clean(page);
  });

  await test('site: the dive button does what Esc does, and says which way it goes', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    await page.mouse.move(560, 330);
    await sleep(300);
    assert.equal(await text(page, '#diveBtn'), '🤫 Dive');
    await press(page, '#diveBtn');
    assert.equal(await page.evaluate(() => window.__duck.submerged), true);
    assert.equal(await text(page, '#diveBtn'), '🫧 Come back up');
    await until(() => page.evaluate(() => window.__duck.babies.every((b) => b.vanish > 0.9)), 'the family under water', 3000);
    await press(page, '#diveBtn');
    assert.equal(await page.evaluate(() => window.__duck.submerged), false);
    assert.equal(await text(page, '#diveBtn'), '🤫 Dive');
    // the key and the button are one switch: the label follows the key
    await until(() => page.evaluate(() => window.__duck.duck.grabbable()), 'her back up', 4000);
    await page.evaluate(() => { window.__duck.px = window.__duck.duck.x + 40; window.__duck.py = window.__duck.duck.y; });
    await page.keyboard.press('Escape');
    await until(() => page.evaluate(() => window.__duck.submerged), 'Esc', 1500);
    await until(async () => (await text(page, '#diveBtn')) === '🫧 Come back up', 'the label after Esc', 2500);
    await page.keyboard.press('Escape');
    await until(async () => (await text(page, '#diveBtn')) === '🤫 Dive', 'the label after the second Esc', 2500);
    await clean(page);
  });

  await test('site: free roam from the card, and back to the cursor', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    await page.mouse.move(560, 330);
    assert.equal(await page.evaluate(() => window.__duck.cfg.follow), true);
    await press(page, '#roamBtn');
    assert.equal(await page.evaluate(() => window.__duck.cfg.follow), false);
    assert.equal(await text(page, '#roamBtn'), '🏊 Follow me again');
    // she really is on her own now: the cursor leaves, she doesn't come after it
    await page.mouse.move(1000, 600);
    await sleep(1500);
    const far = await page.evaluate(() => Math.hypot(window.__duck.duck.x - 1000, window.__duck.duck.y - 600));
    assert.ok(far > 150, 'she stayed where she lives: ' + far);
    await press(page, '#roamBtn');
    assert.equal(await page.evaluate(() => window.__duck.cfg.follow), true);
    assert.equal(await text(page, '#roamBtn'), '🧭 Let her roam');
    await until(() => page.evaluate(() => Math.hypot(window.__duck.duck.x - 1000, window.__duck.duck.y - 600) < 150), 'her back at the cursor', 8000);
    await clean(page);
  });

  await test('site: "keep to the edge" from the card takes her off the cursor, and back', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    assert.equal(await page.evaluate(() => window.__duck.cfg.edge), false);
    await press(page, '#edgeBtn');
    assert.deepEqual(await page.evaluate(() => [window.__duck.cfg.edge, window.__duck.cfg.follow]), [true, false]);
    assert.equal(await text(page, '#edgeBtn'), '🪟 Back to the middle');
    await press(page, '#edgeBtn');
    assert.equal(await page.evaluate(() => window.__duck.cfg.edge), false);
    assert.equal(await text(page, '#edgeBtn'), '🪟 Keep to the edge');
    await clean(page);
  });

  await test('site: one day later the fluffball has grown; another day and her sister flies off, an egg hatches', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    await page.mouse.move(560, 330);
    const before = await stored(page);
    const kids = () => page.evaluate(() => [...document.querySelectorAll('#family .kid')].map((k) => [k.querySelector('b').textContent, k.querySelector('span').textContent, k.querySelector('canvas').width > 0]));
    assert.deepEqual(await kids(), [['🐣 Fluffball', '1 more day', true], ['🪶 Nearly fledged', '2 more days', true]]);
    await sleep(800);
    await press(page, '#family + .row [data-day="1"]');
    // the card knows at once, the duckling has her little ceremony first
    assert.deepEqual(await kids(), [['🐥 Duckling', '4 more days', true], ['🪶 Nearly fledged', '1 more day', true]]);
    await until(() => page.evaluate(() => window.__duck.babies[0].stage === 1), 'the fluffball as a duckling', 10000);
    assert.equal(await page.evaluate(() => window.__duck.babies[1].stage), 3);
    await press(page, '#family + .row [data-day="1"]');
    assert.deepEqual(await kids(), [['🐥 Duckling', '3 more days', true], ['🐣 Fluffball', '3 more days', true]]);
    assert.equal(await text(page, '#family .gone'), 'Grown up and gone so far: 1');
    await until(() => page.evaluate(() => !!window.__duck.fledge), 'her farewell', 12000, 40);
    await until(() => page.evaluate(() => !window.__duck.fledge && window.__duck.babies[1].egg != null), 'the egg in her place', 8000, 40);
    await until(() => page.evaluate(() => window.__duck.babies[1].egg == null && window.__duck.babies[1].stage === 0), 'the hatchling', 8000, 40);
    assert.equal(await page.evaluate(() => window.__duck.broodQ.length), 0);
    // the two cards share the calendar: three days in a row by now
    assert.equal(await text(page, '#streak'), '🔥 3 days in a row Best: 3 · 3 days together');
    assert.equal(await stored(page), before, 'nothing of it is stored');
    await clean(page);
  });

  await test('site: asleep in the nest, "One day later" wakes the family for it, in free roam too', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    await page.mouse.move(560, 330);
    await sleep(500);
    const asleep = async () => {
      await page.evaluate(() => { window.__duck.pointerIdle = 5; window.__duck.trigger('sleep', 8); });
      await until(() => page.evaluate(() => window.__duck.duck.state === 'sleep' && !!window.__duck.nest && window.__duck.pointerIdle > 1), 'the family asleep in the nest', 20000);
    };
    await asleep();
    // a click that moves no mouse, the way Enter on the focused button arrives
    await press(page, '#family + .row [data-day="1"]');
    await until(() => page.evaluate(() => window.__duck.babies[0].stage === 1), 'the fluffball as a duckling', 12000);
    await press(page, '#roamBtn');
    await sleep(400);
    await asleep();
    await press(page, '#family + .row [data-day="1"]');
    await until(() => page.evaluate(() => !!window.__duck.fledge), 'her farewell, from a nap in free roam', 14000, 40);
    await clean(page);
  });

  await test('site: a link to the pond lands on it, though the release notes above it arrive late', async () => {
    for (const path of ['/#pond', '/de/#pond']) {
      const page = await sitePage(path, { late: /releases\.json/ });
      await until(() => page.evaluate(() => !!document.querySelector('#timeline .release')), 'the release notes', 5000);
      await sleep(300);
      const at = await page.evaluate(() => ({ top: document.getElementById('pond').getBoundingClientRect().top, vh: innerHeight }));
      assert.ok(at.top >= 0 && at.top < at.vh / 2, path + ': the pond is at ' + Math.round(at.top) + ' px');
      await clean(page);
      await close(page);
    }
  });

  await test('site: a file that never arrives: no engine greys the buttons out, no data keeps the tricks', async () => {
    let page = await sitePage('/?lang=en', { block: /\/src\/engine\.js/ });
    await sleep(400);
    assert.equal(await page.evaluate(() => typeof window.__duck), 'undefined');
    const dead = await page.evaluate(() => [...document.querySelectorAll('.feat .row button')].map((b) => [b.id || b.textContent.trim(), b.disabled]));
    assert.equal(dead.length, 12);
    assert.deepEqual(dead.filter((b) => b[1] !== (b[0] !== 'beatBtn')), [], 'all greyed out but the beat');
    assert.deepEqual([await text(page, '#streak'), await page.evaluate(() => document.querySelectorAll('#family .kid').length)], ['', 0], 'no counter without her');
    assert.equal(await shown(page, '.shelf, .tune'), 0, 'and no empty shelves');
    assert.deepEqual(page.errors, []);
    await close(page);
    page = await sitePage('/?lang=en', { block: /\/data\.js/ });
    await until(() => page.evaluate(() => !!window.__duck), 'the page duck');
    const l = await page.evaluate(() => [...document.querySelectorAll('#tricks button')].map((b) => b.textContent));
    assert.deepEqual(l.slice(0, 3).concat(l.length), ['Quack', 'Flap', 'Crumbs', 11 + 2], JSON.stringify(l));
    await page.evaluate(() => [...document.querySelectorAll('#tricks button')].find((b) => b.textContent === 'Flap').click());
    assert.equal(await page.evaluate(() => window.__duck.duck.state), 'flap');
    // the cards still work, they only keep quiet where their words are missing
    await press(page, '[data-day="1"]');
    assert.deepEqual([await text(page, '#streak'), await page.evaluate(() => document.querySelectorAll('#family .kid').length)], ['', 0]);
    assert.deepEqual(await page.evaluate(() => window.__duck.broodAges.slice(0, 2)), [3, 17]);
    assert.equal(await shown(page, '.shelf'), 0, 'no shelves without their words');
    await press(page, '#giftBtn');
    assert.equal(await page.evaluate(() => window.__duck.duck.state), 'gift', 'she brings one all the same');
    assert.deepEqual(page.errors, []);
  }, { chromeOnly: true, why: 'requests are only intercepted in Chromium here' });

  await test('site: the pretend calendar counts like the real one: a missed day ends the run, never the record', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    const before = await stored(page);
    assert.equal(await text(page, '#streak'), '🔥 1 day in a row Best: 1 · 1 day together');
    await press(page, '#streak + .row [data-day="1"]');
    await press(page, '#streak + .row [data-day="1"]');
    assert.equal(await text(page, '#streak'), '🔥 3 days in a row Best: 3 · 3 days together');
    await press(page, '#streak + .row [data-day="2"]');
    assert.equal(await text(page, '#streak'), '🔥 1 day in a row Best: 3 · 4 days together');
    await press(page, '#streak + .row [data-day="1"]');
    assert.equal(await text(page, '#streak'), '🔥 2 days in a row Best: 3 · 5 days together');
    // the ducklings lived through the same days
    assert.deepEqual(await page.evaluate(() => window.__duck.broodAges.slice(0, 2)), [6, 2]);
    assert.equal(await stored(page), before, 'nothing of it is stored');
    await clean(page);
  });

  await test('site: the wardrobe goes round, piece by piece, and back to her own', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    assert.equal(await text(page, '#wearing'), '');
    await press(page, '#hatBtn');
    assert.equal(await page.evaluate(() => window.__duck.cfg.hat), 'cap');
    await press(page, '#glassesBtn');
    assert.equal(await text(page, '#wearing'), 'Wearing: Cap · Sunglasses');
    const hats = await page.evaluate(() => DuckModels.wardrobe.filter((w) => w.kind === 'hat').length);
    assert.equal(hats, 16);
    const seen = new Set(['cap']);
    for (let i = 1; i < hats; i++) { await press(page, '#hatBtn'); seen.add(await page.evaluate(() => window.__duck.cfg.hat)); }
    assert.equal(seen.size, hats, 'every hat once');
    assert.ok(seen.has('headphones') && seen.has('wreath'), 'the newer ones too');
    await press(page, '#hatBtn');
    assert.equal(await page.evaluate(() => window.__duck.cfg.hat), '', 'and her own again');
    assert.equal(await text(page, '#wearing'), 'Wearing: Sunglasses');
    for (let i = 0; i < 6; i++) await press(page, '#glassesBtn');
    assert.deepEqual([await page.evaluate(() => window.__duck.cfg.glasses), await text(page, '#wearing')], ['', '']);
    await clean(page);
  });

  await test('site: another duck: the family on the card takes after her, and she comes up if she was under', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    const look = () => page.evaluate(() => [...document.querySelectorAll('#family .kid canvas')].map((c) => c.toDataURL().length + ':' + c.toDataURL().slice(-40)));
    const mallard = await look();
    assert.equal(mallard.length, 2);
    await press(page, '#diveBtn');
    // the box is a live region: a new mama repaints the pictures and leaves the words alone
    const rewritten = (act) => page.evaluate((a) => new Promise((resolve) => {
      let n = 0;
      const mo = new MutationObserver((m) => { n += m.length; });
      mo.observe(document.getElementById('family'), { childList: true, subtree: true, characterData: true });
      if (a === 'rubber') [...document.querySelectorAll('#gallery .tile')].find((t) => t.__tile.m.id === 'rubber').click();
      else document.querySelector(a).click();
      setTimeout(() => { mo.disconnect(); resolve(n); }, 120);
    }), act);
    assert.equal(await rewritten('rubber'), 0, 'nothing for a screen reader to read out again');
    assert.equal(await page.evaluate(() => window.__duck.modelId), 'rubber');
    const rubber = await look();
    assert.equal(rubber.length, 2);
    assert.notDeepEqual(rubber, mallard, 'redrawn in her colours');
    assert.deepEqual([await page.evaluate(() => window.__duck.submerged), await text(page, '#diveBtn')], [false, '🤫 Dive']);
    // the stages are the ducklings' own, whoever mama is
    assert.deepEqual(await page.evaluate(() => window.__duck.babies.map((b) => b.stage)), [0, 3]);
    assert.ok(await rewritten('#family + .row [data-day="1"]') > 0, 'a day later there is news');
    await clean(page);
  });

  await test('site: a visitor who presses everything, again and again, leaves nothing behind', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    await page.mouse.move(560, 330);
    const before = await stored(page);
    const r = await page.evaluate(() => {
      const e = window.__duck;
      let seed = 20261113;
      const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
      const bad = [];
      for (let i = 0; i < 400; i++) {
        const buttons = [...document.querySelectorAll('#tricks button, .feat .row button')]
          .filter((b) => !/Another duck|Sound o/.test(b.textContent) && b.id !== 'beatBtn');
        buttons[Math.floor(rnd() * buttons.length)].click();
        // in between somebody clicks into the password field, or out of it
        if (i % 9 === 4) { const f = document.getElementById('focusField'); if (document.activeElement === f) f.blur(); else f.focus(); }
        e.pointerIdle = 0;
        try { e.simulate(0.2 + rnd() * 1.2); } catch (err) { bad.push(i + ': ' + err); break; }
        const ages = e.broodAges.slice(0, e.babies.length);
        if (ages.some((a) => !(a >= 0 && a < 18))) { bad.push(i + ': ages ' + ages); break; }
      }
      // let whatever is still going on finish: up again, following, then a quiet while
      if (e.submerged) e.surface();
      e.apply({ follow: true });
      for (let t = 0; t < 60; t++) { e.pointerIdle = 0; e.simulate(1); }
      return {
        bad, queue: e.broodQ.length, fledge: !!e.fledge, eggs: e.babies.filter((b) => b.egg).length,
        flock: !!e.flock, sky: document.querySelectorAll('[data-cursor-duck-sky]').length,
        shown: e.babies.map((b) => b.stage).join(), ages: e.broodAges.slice(0, e.babies.length).map((a) => DuckModels.stageOf(a)).join(),
        hidden: e.babies.filter((b) => b.vanish).length + (e.duck.vanish ? 1 : 0), submerged: e.submerged,
        kids: document.querySelectorAll('#family .kid').length, babies: e.babies.length,
        streak: document.getElementById('streak').textContent,
        shelf: document.querySelectorAll('#gifts .g:not(.locked)').length + '/14' === document.getElementById('giftCount').textContent,
        badges: document.querySelectorAll('#badgeList .done').length + '/76' === document.getElementById('badgeCount').textContent
      };
    });
    assert.deepEqual(r.bad, []);
    assert.deepEqual([r.shelf, r.badges], [true, true], 'the counts match the shelves');
    assert.deepEqual([r.queue, r.fledge, r.eggs, r.flock, r.sky, r.hidden, r.submerged], [0, false, 0, false, 0, 0, false], JSON.stringify(r));
    assert.equal(r.shown, r.ages, 'every duckling looks her age: ' + JSON.stringify(r));
    assert.equal(r.kids, r.babies);
    assert.match(r.streak, /^🔥 \d+ days? in a row Best: \d+ · \d+ days together$/);
    assert.equal(await sideways(page), 0);
    assert.equal(await stored(page), before, 'and nothing was stored');
    await clean(page);
  });

  await test('site: privacy, legal notice and the 404 page keep their duck, without the cards', async () => {
    for (const pathname of ['/privacy.html', '/imprint.html', '/404.html']) {
      const page = await sitePage(pathname);
      assert.deepEqual(await page.evaluate(() => window.__duck.babies.map((b) => b.stage)), [0, 3], pathname);
      assert.equal(await page.evaluate(() => document.querySelectorAll('#tricks button, [data-day]').length), 0, pathname);
      await page.evaluate(() => window.__duck.trigger('birds'));
      await until(() => page.evaluate(() => document.querySelectorAll('[data-cursor-duck-sky]').length === 1), 'the birds on ' + pathname, 2000);
      assert.equal(await sideways(page), 0, pathname);
      await clean(page);
      await close(page);
    }
  });

  await test('site: the copyright line ends in the current year on every page', async () => {
    for (const pathname of ['/', '/de/', '/privacy.html', '/imprint.html', '/404.html']) {
      const page = await sitePage(pathname);
      const { year, lines } = await page.evaluate(() => ({
        year: new Date().getFullYear(),
        lines: document.body.textContent.match(/© 2026[–0-9]*/g)
      }));
      const want = year > 2026 ? '© 2026–' + year : '© 2026';
      assert.deepEqual(lines, lines.map(() => want), pathname);
      assert.equal(lines.length, pathname === '/imprint.html' ? 3 : 1, pathname);
      await close(page);
    }
  });

  await test('site: on a phone nothing sticks out sideways and every new button is within reach', async () => {
    const page = await sitePage('/?lang=en', { viewport: PHONE });
    await quiet(page);
    assert.equal(await sideways(page), 0);
    await openAll(page);
    await press(page, '[aria-controls="gallery"]');
    await press(page, '#moreTricks');
    await press(page, '#hatBtn');
    await press(page, '#glassesBtn');
    await press(page, '[data-day="2"]');
    await press(page, '#birdsBtn');
    await until(() => page.evaluate(() => document.querySelectorAll('[data-cursor-duck-sky]').length === 1), 'the birds', 2000);
    assert.equal(await sideways(page), 0, 'with everything open');
    const reach = '#tricks button, .feat .row > *, #family .kid, #streak, summary, .peek-btn, .tile, .release';
    const out = await page.evaluate((q) => [...document.querySelectorAll(q)]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.left < 0 || r.right > innerWidth); })
      .map((e) => e.textContent.trim().slice(0, 24)), reach);
    assert.deepEqual(out, []);
    assert.equal(await shown(page, '.feat .row button'), 12, 'with the groups open, every button is on the page');
    // the birds fit the narrow sky
    const sky = await page.evaluate(() => { const r = document.querySelector('[data-cursor-duck-sky]').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
    assert.ok(sky[0] <= 220 && sky[1] <= 150, 'a small layer: ' + sky);
    await clean(page);
  });

  await test('site: folds: a phone starts with the short page, and everything is still on it', async () => {
    const page = await sitePage('/?lang=en', { viewport: PHONE });
    await until(() => page.evaluate(() => !!document.getElementById('older-releases')), 'the duck log', 3000);
    assert.deepEqual(await openFolds(page), [], 'everything closed');
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    assert.ok(height < 6000, 'the page is short: ' + height);
    // the words are in the page all the same, for search engines and find-in-page
    const there = await page.evaluate(() => ({
      groups: [...document.querySelectorAll('.group')].map((g) => g.id + ':' + g.querySelectorAll('.feat').length),
      cards: [...document.querySelectorAll('.feat h4[data-i18n]')].filter((h) => h.textContent.trim()).length,
      words: document.getElementById('features').textContent.includes('a new fluffball hatches from an egg'),
      tiles: document.querySelectorAll('#gallery .tile').length, releases: document.querySelectorAll('.release').length
    }));
    assert.deepEqual(there.groups, ['play:6', 'browsing:6', 'pond-life:6', 'day-by-day:3']);
    assert.deepEqual([there.cards, there.words, there.tiles], [21, true, 39], JSON.stringify(there));
    assert.deepEqual([await shown(page, '.feat'), await shown(page, '#tricks button'), await shown(page, '#gallery .tile'), await shown(page, '.release')], [0, 0, 6, 1]);
    // by keyboard: the handles are ordinary stops, Enter opens, Space closes
    await page.evaluate(() => document.querySelector('#play > summary').focus());
    await page.keyboard.press('Enter');
    await until(async () => (await openFolds(page)).join() === 'play', 'the group to open', 1500);
    assert.equal(await shown(page, '.feat'), 6);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'roamBtn', 'Tab goes into it');
    await page.evaluate(() => document.querySelector('#play > summary').focus());
    await page.keyboard.press(' ');
    await until(async () => (await openFolds(page)).length === 0, 'the group to close', 1500);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.parentNode.id), 'browsing', 'Tab passes what is closed');
    assert.equal(await sideways(page), 0);
    await clean(page);
  });

  await test('site: folds: the ducks and the ideas show a few, a button shows the rest', async () => {
    const page = await sitePage('/?lang=en', { viewport: PHONE });
    const btn = '[aria-controls="gallery"]';
    const state = () => page.evaluate((q) => { const b = document.querySelector(q); return [b.textContent, b.getAttribute('aria-expanded')]; }, btn);
    assert.deepEqual(await state(), ['Show all 39 ducks', 'false']);
    await page.evaluate((q) => document.querySelector(q).focus(), btn);
    await page.keyboard.press('Enter');
    assert.deepEqual(await state(), ['Show fewer ducks', 'true']);
    assert.equal(await shown(page, '#gallery .tile'), 39);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('#gallery .tile')].indexOf(document.activeElement)), 6, 'the keyboard goes on with the first new duck');
    // the rest is the real thing: pick one
    await page.evaluate(() => [...document.querySelectorAll('#gallery .tile')].pop().click());
    assert.equal(await page.evaluate(() => window.__duck.modelId), await page.evaluate(() => DuckModels.list[38].id));
    await press(page, btn);
    assert.deepEqual([await state(), await shown(page, '#gallery .tile')], [['Show all 39 ducks', 'false'], 6]);
    // the ideas arrive later (there is no board behind this server: five by hand, two of them built)
    assert.equal(await shown(page, '[aria-controls="pads"]'), 0, 'no button without ideas');
    const ideas = (n) => page.evaluate((k) => {
      const box = document.getElementById('pads');
      box.textContent = '';
      for (let i = 0; i < k; i++) {
        if (i === 3) box.appendChild(document.createElement('h3')).textContent = 'Already built';
        const p = box.appendChild(document.createElement('article'));
        p.className = 'pad';
        p.appendChild(document.createElement('button')).textContent = 'crumb ' + i;
      }
    }, n);
    await ideas(5);
    await until(async () => (await shown(page, '[aria-controls="pads"]')) === 1, 'the button', 1500);
    assert.deepEqual([await text(page, '[aria-controls="pads"]'), await shown(page, '#pads .pad'), await shown(page, '#pads h3')], ['Show all 5 ideas', 3, 0], 'a heading goes with what it stands above');
    await press(page, '[aria-controls="pads"]');
    assert.deepEqual([await text(page, '[aria-controls="pads"]'), await shown(page, '#pads .pad'), await shown(page, '#pads h3')], ['Show fewer ideas', 5, 1]);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'crumb 3');
    await ideas(5);   // a vote: the board is drawn again
    await sleep(60);
    assert.equal(await shown(page, '#pads .pad'), 5, 'still all of them');
    await ideas(2);
    await until(async () => (await shown(page, '[aria-controls="pads"]')) === 0, 'two need no button', 1500);
    await clean(page);
  });

  await test('site: folds: a link opens what it points at, on arrival, from the menu and a second time', async () => {
    let page = await sitePage('/?lang=en#pond-life', { viewport: PHONE });
    const topOf = (sel) => page.evaluate((q) => Math.round(document.querySelector(q).getBoundingClientRect().top), sel);
    assert.deepEqual(await openFolds(page), ['pond-life']);
    await until(async () => { const y = await topOf('#pond-life'); return y >= 55 && y < 130; }, 'the group right below the bar', 2500);
    // the menu: a section and the one list it is about
    await press(page, '#menuBtn');
    await press(page, '#siteNav a[href="#ducks"]');
    assert.equal(await shown(page, '#gallery .tile'), 39);
    assert.equal(await text(page, '[aria-controls="gallery"]'), 'Show fewer ducks');
    await press(page, '#siteNav a[href="#changelog"]');
    await until(async () => (await openFolds(page)).includes('older-releases'), 'the earlier versions', 2000);
    assert.equal(await shown(page, '.release'), await page.evaluate(() => document.querySelectorAll('.release').length));
    // closed again, the same link opens it again (the address doesn't change this time)
    await page.evaluate(() => { document.getElementById('older-releases').open = false; });
    await until(async () => !(await openFolds(page)).includes('older-releases'), 'closed', 1500);
    await sleep(80);
    await press(page, '#siteNav a[href="#changelog"]');
    assert.ok((await openFolds(page)).includes('older-releases'));
    // the address bar: a question, and a card inside a closed group
    await page.evaluate(() => { location.hash = '#faq-safari'; });
    await until(() => page.evaluate(() => document.getElementById('faq-safari').open), 'the question', 1500);
    await page.evaluate(() => { location.hash = '#focus-mode'; });
    await until(() => page.evaluate(() => document.getElementById('browsing').open), 'the group around the card', 1500);
    await until(async () => { const y = await topOf('#focus-mode'); return y > 60 && y < 420; }, 'the card in view', 4000);
    assert.equal(await page.evaluate(() => document.getElementById('play').open), false, 'the others stay closed');
    // nowhere, and nonsense: nothing happens
    await page.evaluate(() => { location.hash = '#nowhere'; });
    await page.evaluate(() => { location.hash = '#%E0%A4%A'; });
    await sleep(120);
    await clean(page);
    await close(page);
    // the changelog arrives after the page: a link to it waits for that
    page = await sitePage('/de/#changelog', { viewport: PHONE });
    await until(async () => (await openFolds(page)).includes('older-releases'), 'the earlier versions on arrival', 3000);
    assert.equal(await page.evaluate(() => location.hash), '#changelog', 'the address keeps its target');
    await clean(page);
  });

  await test('site: folds: what a link points at lands in view, not under the bar or the group’s handle', async () => {
    const ids = ['her-tricks', 'settings', 'play', 'browsing', 'pond-life', 'day-by-day', 'focus-mode', 'collection', 'badges', 'gallery', 'older-releases', 'faq-speed', 'faq-safari'];
    for (const viewport of [PHONE, { width: 1100, height: 720 }]) {
      const page = await sitePage('/de/', { viewport });   // German: the longer handles
      await until(() => page.evaluate(() => !!document.getElementById('older-releases')), 'the duck log', 3000);
      await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
      const off = [];
      for (const id of ids) {
        await page.evaluate((i) => { window.scrollTo(0, 0); location.hash = '#' + i; }, id);
        await sleep(160);
        const r = await page.evaluate((i) => {
          const t = document.getElementById(i), own = t.tagName === 'DETAILS' ? t.querySelector('summary') : null;
          const head = own && own.checkVisibility() ? own : t;
          const g = t.closest('.group'), h = g && g !== t ? g.querySelector('summary') : null;
          const covered = Math.max(document.querySelector('.nav').getBoundingClientRect().bottom,
            h && getComputedStyle(h).position === 'sticky' ? h.getBoundingClientRect().bottom : 0);
          return { top: Math.round(head.getBoundingClientRect().top), covered: Math.round(covered), h: innerHeight };
        }, id);
        if (!(r.top >= r.covered - 1 && r.top < r.h - 40)) off.push(id + ' ' + JSON.stringify(r));
      }
      assert.deepEqual(off, [], viewport.width + ' px wide');
      await clean(page);
      await close(page);
    }
  });

  await test('site: folds: in German too, and a language switch leaves open what is open', async () => {
    const page = await sitePage('/de/#day-by-day', { viewport: PHONE });
    await until(() => page.evaluate(() => !!document.getElementById('older-releases')), 'the duck log', 3000);
    assert.deepEqual(await openFolds(page), ['day-by-day']);
    const n = await page.evaluate(() => document.querySelectorAll('.release').length - 1);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.group h3, #her-tricks > summary, #older-releases > summary, .peek-btn:not([hidden])')].map((e) => e.textContent)),
      ['🎪 Ihre Kunststücke', 'Mit ihr spielen', 'Während du surfst', 'Leben auf dem Teich', 'Tag für Tag', 'Alle 39 Enten zeigen', `Frühere Versionen (${n})`]);
    await page.evaluate(() => { document.getElementById('older-releases').open = true; });
    await press(page, '[aria-controls="gallery"]');
    await sleep(80);
    await press(page, '#langBtn');
    assert.deepEqual(await openFolds(page), ['day-by-day', 'older-releases'], 'the rebuilt log is open again');
    assert.deepEqual([await text(page, '#play h3'), await text(page, '#older-releases > summary'), await text(page, '[aria-controls="gallery"]')],
      ['Playing with her', `Earlier versions (${n})`, 'Show fewer ducks']);
    assert.equal(await sideways(page), 0);
    await clean(page);
  });

  await test('site: folds: wide screens see everything, and each kind of screen keeps what was opened on it', async () => {
    const page = await sitePage('/?lang=en');
    await until(() => page.evaluate(() => !!document.getElementById('older-releases')), 'the duck log', 3000);
    const all = await page.evaluate(() => [...document.querySelectorAll('details[data-fold]')].map((d) => d.id));
    assert.deepEqual(all, ['her-tricks', 'play', 'browsing', 'pond-life', 'day-by-day', 'latest-notes', 'older-releases']);
    assert.deepEqual(await openFolds(page), all);
    assert.deepEqual([await shown(page, '.feat'), await shown(page, '#gallery .tile'), await shown(page, '.peek-btn'), await shown(page, '.quiet > summary')], [21, 39, 0, 0]);
    // a group can be closed here as well
    await press(page, '#play > summary');
    await until(async () => !(await openFolds(page)).includes('play'), 'closed', 1500);
    await sleep(80);
    // the window becomes a phone: folded, and what is opened there belongs there
    await page.setViewport({ width: 390, height: 844 });
    await until(async () => (await openFolds(page)).length === 0, 'the short page', 3000);
    assert.deepEqual([await shown(page, '#gallery .tile'), await shown(page, '.peek-btn')], [6, 1]);
    await press(page, '#pond-life > summary');
    await until(async () => (await openFolds(page)).join() === 'pond-life', 'one group', 1500);
    await sleep(80);
    await page.setViewport({ width: 1100, height: 720 });
    await until(async () => (await openFolds(page)).length === all.length - 1, 'the wide page', 3000);
    assert.ok(!(await openFolds(page)).includes('play'), 'as it was left');
    await page.setViewport({ width: 390, height: 844 });
    await until(async () => (await openFolds(page)).join() === 'pond-life', 'and back to the phone', 3000);
    await clean(page);
  });

  await test('site: folds: the open group’s handle stays in reach, and closing it keeps the place', async () => {
    const page = await sitePage('/?lang=en#browsing', { viewport: PHONE });
    const rect = (sel) => page.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; }, sel);
    // deep inside the group the handle is still on screen, below the bar
    await page.evaluate(() => document.querySelector('#diveBtn').scrollIntoView({ block: 'end', behavior: 'instant' }));
    const bar = await rect('.nav'), handle = await rect('#browsing > summary');
    assert.ok((await rect('#browsing')).top < -200, 'far down in it');
    assert.ok(handle.top >= bar.bottom - 1 && handle.top < bar.bottom + 20, JSON.stringify([bar, handle]));
    await press(page, '#browsing > summary');
    await until(async () => { const r = await rect('#browsing > summary'); return r.top >= bar.bottom - 1 && r.bottom < 844; }, 'the closed group still on screen', 2000);
    await clean(page);
  });

  await test('site: folds: without the page script a wide screen opens them, a phone’s still work by hand', async () => {
    let page = await sitePage('/?lang=en', { block: /\/site\.js/ });
    assert.deepEqual(await openFolds(page), ['her-tricks', 'play', 'browsing', 'pond-life', 'day-by-day'], 'theme.js, while the page is read');
    assert.equal(await shown(page, '.feat'), 21);
    await close(page);
    page = await sitePage('/?lang=en', { viewport: PHONE, block: /\/site\.js/ });
    assert.deepEqual(await openFolds(page), []);
    await press(page, '#play > summary');
    assert.deepEqual([await openFolds(page), await shown(page, '.feat')], [['play'], 6]);
  }, { chromeOnly: true, why: 'requests are only intercepted in Chromium here' });

  // Focus mode on the page: is she away, and what has she said since.
  const away = (page) => page.evaluate(() => window.__duck.halted === true && window.__duck.running === false &&
    window.__duck.host.style.getPropertyValue('display') === 'none');
  const back = (page) => page.evaluate(() => window.__duck.running === true && window.__duck.host.style.getPropertyValue('display') === 'block');
  const listen = (page) => page.evaluate(() => {
    const d = window.__duck.duck, say = d.say;
    if (!window.__said) d.say = function (t) { window.__said.push(t); return say.apply(this, arguments); };
    window.__said = [];
  });
  const said = (page) => page.evaluate(() => window.__said.filter((t) => t === '!').length);

  await test('site: focus mode: she steps aside for the password field on the card, and reports back with “!”', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    await listen(page);
    const before = await kept(page);
    await page.evaluate(() => document.getElementById('focusField').scrollIntoView({ block: 'center', behavior: 'instant' }));
    await sleep(200);
    assert.deepEqual([await text(page, '#focusState'), await back(page)], ['', true]);
    const at = await page.evaluate(() => { const r = document.getElementById('focusField').getBoundingClientRect(); return { x: r.x + 60, y: r.y + r.height / 2 }; });
    await page.mouse.click(at.x, at.y);
    await until(() => away(page), 'her to step aside', 1500);
    assert.equal(await text(page, '#focusState'), '🙈 She has stepped aside. Leave the field and she’s back.');
    await page.keyboard.type('not a real one');
    assert.equal(await page.evaluate(() => document.getElementById('focusField').value), 'not a real one', 'the field is an ordinary field');
    // whatever else changes meanwhile, she stays away: a new duck, a hat, the language, the system's motion setting
    await page.evaluate(() => [...document.querySelectorAll('#gallery .tile')][2].click());
    await press(page, '#hatBtn');
    await press(page, '#roamBtn');
    await press(page, '#roamBtn');
    await press(page, '#langBtn');
    assert.equal(await text(page, '#focusState'), '🙈 Sie ist abgetreten. Verlass das Feld, und sie ist wieder da.');
    await page.mouse.move(at.x + 200, at.y + 120, { steps: 5 });
    await sleep(200);
    assert.equal(await away(page), true, 'still away');
    assert.equal(await page.evaluate(() => window.__duck.cfg.hat), 'cap', 'and the settings arrived');
    await press(page, '#langBtn');
    await listen(page);
    await page.keyboard.press('Tab');
    await until(() => back(page), 'her back', 1500);
    assert.deepEqual([await said(page), await text(page, '#focusState')], [1, '']);
    assert.equal(await page.evaluate(() => document.getElementById('focusField').value), '', 'the field has emptied itself');
    assert.equal(await kept(page), before, 'nothing is stored but the language that was picked');
    await clean(page);
  });

  await test('site: focus mode: the moderators’ login counts too, and from field to field she doesn’t pop up', async () => {
    const page = await sitePage('/?lang=en&admin');
    await until(() => away(page), 'her away on arrival: the login has the focus', 2000);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'adminTokenInput');
    assert.equal(await text(page, '#focusState'), '', 'the card speaks of its own field only');
    await listen(page);
    await page.evaluate(() => {
      window.__starts = 0;
      const start = window.__duck.start;
      window.__duck.start = function () { window.__starts++; return start.apply(this, arguments); };
    });
    await page.evaluate(() => document.getElementById('focusField').focus());
    await sleep(150);
    await page.evaluate(() => document.getElementById('adminTokenInput').focus());
    await sleep(150);
    assert.deepEqual([await away(page), await said(page), await page.evaluate(() => window.__starts)], [true, 0, 0]);
    // an ordinary text field is no reason to go
    await page.evaluate(() => document.querySelector('#browsing textarea').focus());
    await until(() => back(page), 'her back', 1500);
    assert.equal(await said(page), 1);
    await clean(page);
  });

  await test('site: focus mode: a fullscreen video sends her away, a fullscreen picture doesn’t', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    await page.evaluate(() => {
      // a picture, a player around a video, the video itself, an embedded player's frame
      for (const [id, outer, inner] of [['fsPlain', 'div', 'p'], ['fsPlayer', 'div', 'video'], ['fsVideo', 'video', ''], ['fsFrame', 'iframe', '']]) {
        const box = document.body.appendChild(document.createElement(outer));
        box.id = id;
        if (inner) box.appendChild(document.createElement(inner));
        const b = document.body.appendChild(document.createElement('button'));
        b.id = id + 'Btn';
        b.textContent = id;
        b.addEventListener('click', () => box.requestFullscreen());
      }
    });
    await listen(page);
    const full = async (id) => {
      await page.evaluate((i) => document.getElementById(i).scrollIntoView({ block: 'center', behavior: 'instant' }), id + 'Btn');
      await sleep(150);
      const at = await page.evaluate((i) => { const r = document.getElementById(i).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, id + 'Btn');
      await page.mouse.click(at.x, at.y);
      await until(() => page.evaluate(() => !!document.fullscreenElement), 'fullscreen', 2500);
    };
    const leave = async () => {
      await page.evaluate(() => document.exitFullscreen());
      await until(() => page.evaluate(() => !document.fullscreenElement), 'leaving fullscreen', 2500);
    };
    await full('fsPlain');
    await sleep(200);
    assert.equal(await away(page), false);
    await leave();
    for (const id of ['fsPlayer', 'fsVideo', 'fsFrame']) {
      await listen(page);
      await full(id);
      await until(() => away(page), 'her to step aside for ' + id, 1500);
      await leave();
      await until(() => back(page), 'her back after ' + id, 1500);
      assert.equal(await said(page), 1, id);
    }
    await clean(page);
  });

  await test('site: focus mode: under water she stays under water, without a word', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    await page.mouse.move(560, 330);
    await sleep(300);
    await press(page, '#diveBtn');
    await until(() => page.evaluate(() => window.__duck._parked), 'the family under water', 5000);
    await listen(page);
    await page.evaluate(() => document.getElementById('focusField').focus());
    await until(() => page.evaluate(() => window.__duck.halted), 'focus mode', 1500);
    await page.evaluate(() => document.getElementById('focusField').blur());
    await until(() => page.evaluate(() => !window.__duck.halted), 'focus mode to end', 1500);
    assert.deepEqual(await page.evaluate(() => [window.__duck.submerged, window.__duck.host.style.getPropertyValue('display')]), [true, 'none']);
    assert.deepEqual([await said(page), await text(page, '#diveBtn')], [0, '🫧 Come back up']);
    await press(page, '#diveBtn');
    await until(() => back(page), 'her back up', 2000);
    await clean(page);
  });

  // The popup's own words, from the locale files the build reads.
  const msgs = (loc) => JSON.parse(fs.readFileSync(path.join(ROOT, '_locales', loc, 'messages.json'), 'utf8'));
  // The next gift is the first (0) or the last (1) of the catalog.
  const bring = (page, at) => page.evaluate((r) => {
    const rnd = Math.random;
    Math.random = () => r;
    try { document.getElementById('giftBtn').click(); } finally { Math.random = rnd; }
    const run = window.__duck.duck.giftRun;
    return [run.id, run.isNew];
  }, at ? 0.999999 : 0);

  await test('site: collection: a press brings a gift and keeps it on the shelf, for this visit only', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    await page.mouse.move(560, 330);
    const before = await kept(page), en = msgs('en'), de = msgs('de');
    assert.equal(await page.evaluate(() => document.getElementById('collection').open), false, 'closed until asked for, on a wide screen too');
    assert.deepEqual([await text(page, '#giftCount'), await text(page, '#giftNews'), await text(page, '#giftDesc')], ['0/14', '', '']);
    const tile = (i) => page.evaluate((k) => {
      const b = document.querySelectorAll('#gifts .g')[k];
      return [b.textContent, b.disabled, b.classList.contains('locked'), b.getAttribute('aria-label')];
    }, i);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#gifts .g').length), 14);
    assert.deepEqual(await tile(0), ['???', true, true, 'Not found yet']);
    // the extension's own draw, with what is already there (the missing ones count double)
    await page.evaluate(() => {
      const roll = DuckModels.rollGift;
      window.__rolls = [];
      DuckModels.rollGift = (rnd, counts) => { window.__rolls.push(JSON.stringify(counts)); return roll(rnd, counts); };
    });
    assert.deepEqual(await bring(page, 0), ['pebble', true]);
    assert.deepEqual([await tile(0), await text(page, '#giftCount')], [['Pebble', false, false, null], '1/14']);
    assert.equal(await text(page, '#giftNews'), '✨ New in your collection: Pebble');
    assert.deepEqual(await bring(page, 0), ['pebble', false]);
    assert.deepEqual([await tile(0), await text(page, '#giftNews')], [['Pebble×2', false, false, null], '🎁 Another one: Pebble']);
    assert.deepEqual(await bring(page, 1), ['goldegg', true]);
    assert.deepEqual(await page.evaluate(() => window.__rolls), ['{}', '{"pebble":1}', '{"pebble":2}']);
    assert.equal(await text(page, '#giftCount'), '2/14');
    // she really brings it
    await until(() => page.evaluate(() => window.__duck.giftObj && window.__duck.giftObj.id === 'goldegg'), 'the golden egg on the water', 8000);
    // opened by keyboard; the shelf tells about the last one, and about the one that is pressed
    await page.evaluate(() => document.querySelector('#collection > summary').focus());
    await page.keyboard.press('Enter');
    await until(() => page.evaluate(() => document.getElementById('collection').open), 'the shelf', 1500);
    assert.equal(await text(page, '#giftDesc'), 'Golden egg: ' + en.giftD_goldegg.message);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Pebble×2', 'the first found one is the next stop');
    await page.keyboard.press('Enter');
    assert.equal(await text(page, '#giftDesc'), 'Pebble: ' + en.giftD_pebble.message);
    // in German it is the same shelf
    await press(page, '#langBtn');
    assert.deepEqual([(await tile(0))[0], await text(page, '#giftDesc'), await text(page, '#giftNews'), (await tile(1))[3]],
      [de.gift_pebble.message + '×2', de.gift_pebble.message + ': ' + de.giftD_pebble.message, '✨ Neu in deiner Sammlung: ' + de.gift_goldegg.message, 'Noch nicht gefunden']);
    await press(page, '#langBtn');
    // from under water she comes up for it
    await press(page, '#diveBtn');
    assert.deepEqual(await bring(page, 0), ['pebble', false]);
    assert.deepEqual([await page.evaluate(() => window.__duck.submerged), await text(page, '#diveBtn')], [false, '🤫 Dive']);
    assert.equal(await kept(page), before, 'nothing of it is stored');
    await page.evaluate(() => location.reload());
    await until(() => page.evaluate(() => !!window.__duck && document.getElementById('giftCount').textContent === '0/14').catch(() => false), 'an empty shelf after a reload', 4000);
    await clean(page);
  });

  await test('site: badges: the popup’s list, counted live while somebody plays, for this visit only', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    const before = await kept(page), en = msgs('en'), de = msgs('de');
    // every badge of the popup, in its order, with its goal
    const popup = fs.readFileSync(path.join(ROOT, 'popup', 'popup.js'), 'utf8');
    const keys = [...popup.matchAll(/^\s+\['\w+', (\d+|DuckModels\.gifts\.length), '[^']+', '(ach\w+)'/gm)].map((m) => [m[2], m[1].startsWith('Duck') ? 14 : Number(m[1])]);
    assert.equal(keys.length, 76);
    assert.equal(await page.evaluate(() => document.getElementById('badges').open), false, 'closed until asked for');
    const list = () => page.evaluate(() => [...document.querySelectorAll('#badgeList .ach')].map((d) => [d.querySelector('.tx').textContent, d.querySelector('.pr').textContent, d.classList.contains('done')]));
    const l = await list();
    assert.deepEqual(l.map((b) => b[0]), keys.map((k) => en[k[0]].message));
    assert.deepEqual(l.filter((b) => b[1].split('/')[0] !== '0').map((b) => b[0] + ' ' + b[1]),
      ['achStreak7', 'achStreak', 'achDays100'].map((k) => en[k].message + ' 1/' + keys.find((x) => x[0] === k)[1]), 'today together counts already');
    assert.equal(await text(page, '#badgeCount'), '0/76');
    const badge = async (key) => (await list())[keys.findIndex((k) => k[0] === key)].slice(1);
    // the pretend calendar: a week, and a duckling that leaves on the way
    for (let i = 0; i < 6; i++) await press(page, '#streak + .row [data-day="1"]');
    assert.deepEqual([await badge('achStreak7'), await badge('achStreak'), await badge('achFledge')], [['✓', true], ['7/30', false], ['✓', true]]);
    // a missed day ends the run, never a badge
    await press(page, '#streak + .row [data-day="2"]');
    assert.deepEqual(await badge('achStreak7'), ['✓', true]);
    // the collection
    await bring(page, 0);
    await bring(page, 1);
    assert.deepEqual([await badge('achGift1'), await badge('achGift2'), await badge('achGift3')], [['✓', true], ['2/7', false], ['✓', true]]);
    assert.equal(await text(page, '#badgeCount'), '4/76');
    // what the engine counts on this page
    await press(page, '#diveBtn');
    await press(page, '#diveBtn');
    await until(async () => (await badge('achHide'))[0] === '1/10', 'the dive to count', 2500);
    await page.evaluate(() => { window.__duck.stats.pets = 10; window.__duck.saveStats(); });
    await until(async () => (await badge('achPets1'))[1], 'petting fan', 2500);
    assert.equal(await text(page, '#badgeCount'), '5/76');
    // one explanation at a time, with the tier in words, and the list scrolls in itself
    await page.evaluate(() => { document.getElementById('badges').open = true; });
    await page.evaluate(() => document.querySelector('#badgeList summary').focus());
    await page.keyboard.press('Enter');
    await until(() => page.evaluate(() => document.querySelector('#badgeList .ach').open), 'the explanation', 1500);
    assert.equal(await text(page, '#badgeList .ach p'), en.tierBronze.message + ' · ' + en.achPets1D.message.replace(/\s+/g, ' '));
    await page.evaluate(() => document.querySelectorAll('#badgeList summary')[1].click());
    await until(() => page.evaluate(() => [...document.querySelectorAll('#badgeList .ach')].filter((d) => d.open).length === 1), 'only one open', 1500);
    const box = await page.evaluate(() => { const b = document.getElementById('badgeList'); return [b.clientHeight, b.scrollHeight, b.scrollWidth - b.clientWidth]; });
    assert.ok(box[0] <= 320 && box[1] > 1500 && box[2] === 0, JSON.stringify(box));
    await press(page, '#langBtn');
    assert.deepEqual((await list()).map((b) => b[0]), keys.map((k) => de[k[0]].message));
    assert.deepEqual([await text(page, '#badges > summary'), await badge('achPets1')], ['Alle Abzeichen 5/76', ['✓', true]]);
    assert.equal(await kept(page), before, 'nothing of it is stored');
    await page.evaluate(() => location.reload());
    await until(() => page.evaluate(() => !!window.__duck && document.getElementById('badgeCount').textContent === '0/76').catch(() => false), 'a fresh start after a reload', 4000);
    await clean(page);
  });

  await test('site: settings: size, speed and ducklings for this visit, and the family on the card follows', async () => {
    const page = await sitePage('/?lang=en');
    await quiet(page);
    const before = await kept(page);
    assert.equal(await page.evaluate(() => document.getElementById('settings').open), false, 'closed until asked for');
    const panel = () => page.evaluate(() => [...document.querySelectorAll('.tune-box label')].map((l) => l.textContent + ' ' + document.querySelector('output[for="' + l.htmlFor + '"]').textContent));
    assert.deepEqual(await panel(), ['Size 1.1×', 'Speed 1.0×', 'Ducklings 2']);
    await press(page, '#settings > summary');
    // by keyboard, the way a slider is moved
    await page.evaluate(() => document.getElementById('tuneBabies').focus());
    for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowRight');
    assert.deepEqual([await panel(), await page.evaluate(() => [window.__duck.cfg.ducklings, window.__duck.babies.length])], [['Size 1.1×', 'Speed 1.0×', 'Ducklings 6'], [6, 6]]);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#family .kid').length), 6, 'six of them on the card');
    await page.keyboard.press('Home');
    assert.deepEqual(await page.evaluate(() => [window.__duck.babies.length, document.querySelectorAll('#family .kid').length]), [0, 0]);
    await page.evaluate(() => document.getElementById('tuneSize').focus());
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => window.__duck.cfg.size), 2.2);
    await page.evaluate(() => document.getElementById('tuneSpeed').focus());
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => window.__duck.cfg.speed), 0.4);
    await press(page, '#langBtn');
    assert.deepEqual(await panel(), ['Größe 2.2×', 'Tempo 0.4×', 'Küken 0']);
    assert.equal(await kept(page), before, 'nothing of it is stored');
    await clean(page);
    await close(page);
    // on a phone it waits inside the tricks, and fits
    const phone = await sitePage('/?lang=en#settings', { viewport: PHONE });
    assert.deepEqual([await openFolds(phone), await shown(phone, '.tune-box')], [['her-tricks'], 1], 'the link opens both');
    const out = await phone.evaluate(() => [...document.querySelectorAll('.tune-box, .tune-box *')]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; }).length);
    assert.deepEqual([out, await sideways(phone)], [0, 0]);
    await clean(phone);
  });

  await test('site: folds: a link to the collection or the badges opens the shelf and the group it is in', async () => {
    let page = await sitePage('/de/#badges', { viewport: PHONE });
    const open = () => page.evaluate(() => ['day-by-day', 'collection', 'badges', 'play'].map((id) => document.getElementById(id).open));
    assert.deepEqual(await open(), [true, false, true, false]);
    await until(() => page.evaluate(() => { const y = document.getElementById('badges').getBoundingClientRect().top; return y > 60 && y < 500; }), 'the badges in view', 3000);
    assert.equal(await sideways(page), 0);
    await page.evaluate(() => { location.hash = '#collection'; });
    await until(async () => (await open())[1], 'the collection', 1500);
    assert.equal(await sideways(page), 0);
    const out = await page.evaluate(() => [...document.querySelectorAll('.g, .ach, .shelf > summary, .field')]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; }).length);
    assert.equal(out, 0);
    await clean(page);
  });

  await test('site: Esc is never taken away from the page: not by a fold, the password field or the menu', async () => {
    const page = await sitePage('/?lang=en', { viewport: { width: 800, height: 720 } });
    await quiet(page);
    await page.mouse.move(400, 300);
    await page.evaluate(() => {
      window.__esc = [];
      window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.__esc.push(e.defaultPrevented); });   // the last stop of the bubble phase
    });
    for (const focus of ['#focusField', '#play > summary', '#collection > summary, #day-by-day > summary', '#faq-safari > summary', '#langBtn']) {
      await page.evaluate((q) => document.querySelector(q).focus(), focus);
      await sleep(60);
      const was = await page.evaluate(() => window.__esc.length);
      await page.keyboard.press('Escape');
      assert.deepEqual(await page.evaluate((n) => window.__esc.slice(n), was), [false], focus);
      assert.equal(await page.evaluate((q) => document.activeElement === document.querySelector(q), focus), true, focus + ' keeps the focus');
      if (focus === '#focusField') {
        assert.deepEqual(await page.evaluate(() => [window.__duck.submerged, window.__duck.halted]), [false, true], 'in the field Esc is the field’s');
      }
    }
    await press(page, '#menuBtn');
    const was = await page.evaluate(() => window.__esc.length);
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate((n) => window.__esc.slice(n), was), [false], 'the menu closes without keeping the key');
    await clean(page);
  });

  await test('site: focus mode: by touch, in the folded page', async () => {
    const page = await sitePage('/?lang=en#focus-mode', { viewport: PHONE });
    await quiet(page);
    await until(() => page.evaluate(() => document.getElementById('browsing').open), 'the group around the card', 2000);
    await page.evaluate(() => document.getElementById('focusField').scrollIntoView({ block: 'center', behavior: 'instant' }));
    await sleep(300);
    const at = await page.evaluate(() => { const r = document.getElementById('focusField').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await page.touchscreen.tap(at.x, at.y);
    await until(() => away(page), 'her to step aside', 1500);
    await page.evaluate(() => document.activeElement.blur());   // the keyboard's "done"
    await until(() => back(page), 'her back', 1500);
    assert.equal(await sideways(page), 0);
    await clean(page);
  }, { chromeOnly: true, why: 'touch input is only emulated in Chromium here' });

  await test('site: touch: the hint talks about tapping, a tap presses the buttons, a long press drags her', async () => {
    const page = await sitePage('/?lang=en', { viewport: { width: 390, height: 844, isMobile: true, hasTouch: true } });
    await quiet(page);
    assert.match(await text(page, '[data-i18n="heroHint"]'), /Tap anywhere/);
    const middle = async (sel) => {
      await page.evaluate((q) => document.querySelector(q).scrollIntoView({ block: 'center', behavior: 'instant' }), sel);
      await sleep(300);
      return page.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, sel);
    };
    // a tap opens the group the card is in
    const handle = await middle('#browsing > summary');
    await page.touchscreen.tap(handle.x, handle.y);
    await until(() => page.evaluate(() => document.getElementById('browsing').open), 'the group to open', 1500);
    // a tap on a card button, at its place on the page
    const at = await middle('#diveBtn');
    await page.touchscreen.tap(at.x, at.y);
    await until(() => page.evaluate(() => window.__duck.submerged), 'a tap on Dive', 1500);
    await page.touchscreen.tap(at.x, at.y);
    await until(() => page.evaluate(() => !window.__duck.submerged && window.__duck.duck.grabbable()), 'a tap brings her back', 4000);
    // she came to the finger; hold her and pull
    const free = await page.evaluate(() => {
      for (let y = 120; y < innerHeight - 80; y += 16) for (let x = 60; x < innerWidth - 60; x += 16) {
        const el = document.elementFromPoint(x, y);
        if (el && !el.closest('a,button,textarea,input,summary')) return { x, y };
      }
      return null;
    });
    await page.touchscreen.tap(free.x, free.y);
    const s = await until(() => page.evaluate(() => {
      const d = window.__duck.duck;
      return (d.state === 'idle' || d.state === 'look' || d.state === 'bob') && Math.hypot(d.vx || 0, d.vy || 0) < 25 ? { x: d.x, y: d.y, r: d.radius() } : null;
    }), 'her to settle by the finger', 9000);
    const y0 = await page.evaluate(() => scrollY);
    await page.touchscreen.touchStart(s.x, s.y - s.r * 0.75);
    await sleep(650);
    assert.equal(await page.evaluate(() => window.__duck.duck.state), 'dragged', 'a long press picks her up');
    await page.touchscreen.touchMove(s.x + 40, s.y - 90);
    await page.touchscreen.touchMove(s.x + 70, s.y - 150);
    await sleep(150);
    const moved = await page.evaluate(() => ({ y: window.__duck.duck.y, scroll: scrollY }));
    assert.ok(moved.y < s.y - 60, 'she comes along: ' + JSON.stringify(moved));
    assert.equal(moved.scroll, y0, 'the page stays put');
    await page.touchscreen.touchEnd();
    await until(() => page.evaluate(() => window.__duck.duck.state === 'dragback'), 'the way back', 1500);
    await clean(page);
  }, { chromeOnly: true, why: 'touch input is only emulated in Chromium here' });

  await test('site: with reduced motion asked for, the buttons still answer, calmly', async () => {
    const page = await sitePage('/?lang=en', { calm: true });
    await quiet(page);
    await page.mouse.move(560, 330);
    assert.equal(await page.evaluate(() => window.__duck.cfg.reduceMotion), true, 'the page told her');
    await sleep(600);
    await press(page, '#birdsBtn');
    await until(() => page.evaluate(() => !!window.__duck.flock), 'the birds, asked for', 2000);
    await page.evaluate(() => window.__duck.dropFlock());
    await press(page, '[data-day="1"]');
    await until(() => page.evaluate(() => window.__duck.babies[0].stage === 1), 'the fluffball as a duckling', 10000);
    assert.equal(await page.evaluate(() => window.__duck.babies[0].hopY || 0), 0, 'without the hop');
    await press(page, '#diveBtn');
    assert.equal(await page.evaluate(() => window.__duck.submerged), true);
    await clean(page);
  }, { chromeOnly: true, why: 'the reduced-motion media query is only emulated in Chromium here' });

  console.log('Soak');

  const soakSeen = {};
  for (const model of ['mallard', 'techie', 'tycoon']) {
    await test(`soak: 8 fast-forwarded minutes of random input, ${model}`, async () => {
      const page = await open({ hash: '#clock=2026-10-15T12:00:00' });
      await noGiftToday(page);
      await settle(page);
      await duck(page, 'countFrames');
      const r = await duck(page, 'soak', model.length * 7919, 8, model);
      assert.deepEqual(r.bad, []);
      for (const st in r.seen) soakSeen[st] = (soakSeen[st] || 0) + r.seen[st];
      const e = r.end;
      assert.equal(e.vanish, 0, JSON.stringify(e));
      assert.ok(e.submerge < 0.1, 'stuck under water: ' + JSON.stringify(e));
      assert.equal(e.babiesHidden, 0, JSON.stringify(e));
      assert.deepEqual([e.carry, e.giftRun, e.submerged, e.drag, e.hoard, e.laptop, e.buddy, e.disco],
        [null, false, false, false, false, false, false, false], JSON.stringify(e));
      // the birds have left with their layer, and every duckling looks her age
      assert.deepEqual([e.flock, e.sky, e.fledge, e.eggs, e.broodQ], [false, 0, false, 0, 0], JSON.stringify(e));
      assert.equal(e.shown, e.ages, JSON.stringify(e));
      assert.equal(await page.evaluate(() => document.querySelectorAll('[data-cursor-duck-sky]').length), 0);
      await duck(page, 'countFrames');
      await sleep(500);
      assert.ok(await duck(page, 'frames') > 5, 'the frame loop is still alive');
      assert.deepEqual(page.errors, []);
    });
  }

  await test('soak: between them, the runs went through naps and leaf tricks too', async () => {
    for (const st of ['dragged', 'dragback', 'hide', 'surface', 'gift', 'sleep', 'goldnap', 'codenap', 'tuckin', 'dance', 'burst', 'waddle',
      'birdwatch', 'egg', 'fledge']) {
      assert.ok(soakSeen[st] > 0, 'never reached ' + st + ': ' + JSON.stringify(soakSeen));
    }
  });

  await test('nap: she stays asleep at the far end of the keep-away slider', async () => {
    const page = await open({ cfg: { distance: 3 } });
    await page.mouse.move(800, 450);
    const r = (await state(page)).r;
    await duck(page, 'place', 800 - r * 1.9 * 3, 450);
    await sleep(100);
    await duck(page, 'trigger', 'sleep');
    await sleep(1200);
    assert.equal((await state(page)).state, 'sleep');
  });

  await test('calm: no listeners armed between presses', async () => {
    const page = await open();
    const s = await settle(page);
    const at = onHer(s);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.up();
    const c = await state(page);
    assert.equal(c.drag, null);
  });
}

// `npx @puppeteer/browsers install firefox@stable --path ~/.cache/puppeteer`, or FIREFOX_BIN
function firefoxPath() {
  if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
  const cache = path.join(os.homedir(), '.cache', 'puppeteer', 'firefox');
  for (const dir of fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse() : []) {
    for (const rel of ['Firefox.app/Contents/MacOS/firefox', 'firefox/firefox', 'core/firefox.exe', 'firefox/firefox.exe']) {
      const bin = path.join(cache, dir, rel);
      if (fs.existsSync(bin)) return bin;
    }
  }
  return undefined;   // puppeteer's own lookup
}

// ── boot ────────────────────────────────────────────────────────────────
(async () => {
  const pkg = testPackage();
  const srv = await serve();
  const siteSrv = await serve(path.join(ROOT, '_site'), siteHeaders());
  base = `http://127.0.0.1:${srv.address().port}`;
  siteBase = `http://localhost:${siteSrv.address().port}`;
  try {
    if (FIREFOX) {
      // system access: BiDi may only run scripts on moz-extension:// pages with it
      browser = await puppeteer.launch({
        browser: 'firefox', headless: true, executablePath: firefoxPath(),
        env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }
      });
      await browser.installExtension(pkg);
    } else {
      browser = await puppeteer.launch({ headless: true, enableExtensions: [pkg], args: ['--no-first-run'] });
    }
    await sleep(800);
    await run();
  } catch (e) {
    console.error('harness failure:', e);
    results.push({ name: 'harness', ok: false, error: String(e) });
  } finally {
    await browser?.close().catch(() => {});
    srv.close();
    siteSrv.close();
    fs.rmSync(pkg, { recursive: true, force: true });
  }
  const ok = results.filter((r) => r.ok).length;
  const bad = results.filter((r) => r.ok === false);
  const skip = results.filter((r) => r.skipped).length;
  console.log(`\n${BROWSER}: ${ok} passed, ${bad.length} failed, ${skip} skipped`);
  fs.mkdirSync(path.join(HERE, 'out'), { recursive: true });
  fs.writeFileSync(path.join(HERE, 'out', `e2e-${BROWSER}.json`), JSON.stringify(results, null, 2));
  process.exit(bad.length ? 1 : 0);
})();
