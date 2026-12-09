#!/usr/bin/env node
// Upload and submit a Cursor Duck release to the Chrome Web Store, Microsoft Edge
// Add-ons and Firefox AMO through their official APIs. No dependencies, Node 22+.
//
//   node tools/store-release.mjs [--stores chrome,edge,firefox] [--dry-run] [--no-publish]
//
// Reads dist/cursor-duck-{chrome,firefox}-<manifest version>.zip (run tools/build.py first).
// --dry-run   checks zips, version and credentials (token exchange / JWT only), uploads nothing
// --no-publish uploads the package but leaves the submission for the dashboard
// Credentials come from the environment only (GitHub secrets in the workflow), never from files:
//   Chrome:  CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN  (+ CWS_PUBLISHER_ID, CWS_ITEM_ID)
//   Edge:    EDGE_CLIENT_ID, EDGE_API_KEY, EDGE_PRODUCT_ID
//   Firefox: AMO_JWT_ISSUER, AMO_JWT_SECRET  (+ AMO_ADDON_SLUG, default cursor-duck)
// Release notes: --note "text" (Edge notes and AMO release notes, English).

import { readFileSync, existsSync } from 'node:fs';
import { createHmac, randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args[i + 1]; };
const dry = flag('--dry-run');
const publish = !flag('--no-publish');
const note = opt('--note', '');
const stores = opt('--stores', 'chrome,edge,firefox').split(',').map((s) => s.trim()).filter(Boolean);
const version = JSON.parse(readFileSync('manifest.json', 'utf8')).version;
const env = (k, d) => process.env[k] || d || null;
const need = (k) => { const v = env(k); if (!v) throw new Error('missing secret/variable ' + k); return v; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s, m) => console.log(`[${s}] ${m}`);
const zipPath = (t) => `dist/cursor-duck-${t}-${version}.zip`;

async function http(url, init, okStatuses) {
  const r = await fetch(url, init);
  const text = await r.text();
  if (!(okStatuses || [200]).includes(r.status)) {
    throw new Error(`${init?.method || 'GET'} ${new URL(url).host}${new URL(url).pathname} -> ${r.status} ${text.slice(0, 300)}`);
  }
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, headers: r.headers, json, text };
}

// ------------------------------------------------------------------ Chrome (Web Store API v2)
async function chrome() {
  const zip = zipPath('chrome');
  const pub = env('CWS_PUBLISHER_ID', '613cecc2-5ed9-412b-8be6-03ff1d0350a5'), item = env('CWS_ITEM_ID', 'hohfcnokdpmjggmicebcjalgjcfpfblg');
  const tok = await http('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: need('CWS_CLIENT_ID'), client_secret: need('CWS_CLIENT_SECRET'),
      refresh_token: need('CWS_REFRESH_TOKEN'), grant_type: 'refresh_token' }),
  });
  const auth = { authorization: 'Bearer ' + tok.json.access_token };
  const base = `https://chromewebstore.googleapis.com/v2/publishers/${pub}/items/${item}`;
  const st = await http(`${base}:fetchStatus`, { headers: auth });
  log('chrome', `token ok; store state: ${JSON.stringify(st.json).slice(0, 200)}`);
  if (dry) return;
  const up = await http(`https://chromewebstore.googleapis.com/upload/v2/publishers/${pub}/items/${item}:upload`,
    { method: 'POST', headers: auth, body: readFileSync(zip) });
  let state = up.json.uploadState;
  for (let i = 0; state === 'IN_PROGRESS' && i < 30; i++) {
    await sleep(5000);
    state = (await http(`${base}:fetchStatus`, { headers: auth })).json.lastAsyncUploadState;
  }
  if (state !== 'SUCCESS' && state !== 'SUCCEEDED') throw new Error('chrome upload state ' + state + ' ' + JSON.stringify(up.json));
  log('chrome', 'uploaded ' + zip);
  if (!publish) return;
  const p = await http(`${base}:publish`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
  log('chrome', 'submitted for review: ' + JSON.stringify(p.json));
}

// ------------------------------------------------------------------ Edge (Add-ons API v1.1)
async function edge() {
  const zip = zipPath('chrome'); // Edge takes the MV3 package
  const id = need('EDGE_PRODUCT_ID');
  const h = { 'X-ClientID': need('EDGE_CLIENT_ID'), authorization: 'ApiKey ' + need('EDGE_API_KEY') };
  const base = `https://api.addons.microsoftedge.microsoft.com/v1/products/${id}`;
  const poll = async (url) => {
    for (let i = 0; i < 60; i++) {
      const r = await http(url, { headers: h }, [200, 202]);
      if (r.json.status && r.json.status !== 'InProgress') return r.json;
      await sleep(5000);
    }
    throw new Error('edge operation timed out');
  };
  if (dry) {
    const r = await http(`${base}/submissions/draft`, { headers: h }, [200, 404]);
    log('edge', `credentials ok (draft lookup ${r.status})`);
    return;
  }
  const up = await http(`${base}/submissions/draft/package`, { method: 'POST',
    headers: { ...h, 'content-type': 'application/zip' }, body: readFileSync(zip) }, [202]);
  const upOp = await poll(`${base}/submissions/draft/package/operations/${up.headers.get('location')}`);
  if (upOp.status !== 'Succeeded') throw new Error('edge upload ' + JSON.stringify(upOp));
  log('edge', 'uploaded ' + zip);
  if (!publish) return;
  const p = await http(`${base}/submissions`, { method: 'POST',
    headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ notes: note || `Version ${version}` }) }, [202]);
  const pOp = await poll(`${base}/submissions/operations/${p.headers.get('location')}`);
  if (pOp.status !== 'Succeeded') throw new Error('edge publish ' + JSON.stringify(pOp));
  log('edge', 'submitted for review');
}

// ------------------------------------------------------------------ Firefox (AMO API v5)
function amoJwt() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({ iss: need('AMO_JWT_ISSUER'), jti: randomUUID(), iat: now, exp: now + 240 });
  const sig = createHmac('sha256', need('AMO_JWT_SECRET')).update(head + '.' + body).digest('base64url');
  return `${head}.${body}.${sig}`;
}
async function firefox() {
  const zip = zipPath('firefox');
  const slug = env('AMO_ADDON_SLUG', 'cursor-duck');
  const api = 'https://addons.mozilla.org/api/v5/addons';
  const auth = () => ({ authorization: 'JWT ' + amoJwt() });
  const a = await http(`${api}/addon/${slug}/`, { headers: auth() });
  log('firefox', `credentials ok; listed version: ${a.json.current_version?.version}`);
  if (dry) return;
  const form = new FormData();
  form.set('channel', 'listed');
  form.set('upload', new Blob([readFileSync(zip)]), zip.split('/').pop());
  const up = await http(`${api}/upload/`, { method: 'POST', headers: auth(), body: form }, [200, 201, 202]);
  let u = up.json;
  for (let i = 0; !u.processed && i < 60; i++) {
    await sleep(5000);
    u = (await http(`${api}/upload/${up.json.uuid}/`, { headers: auth() })).json;
  }
  if (!u.valid) throw new Error('amo validation failed: ' + JSON.stringify(u.validation?.messages ?? u).slice(0, 600));
  log('firefox', 'uploaded and valid ' + zip);
  if (!publish) return;
  const payload = { upload: up.json.uuid };
  if (note) payload.release_notes = { 'en-US': note };
  const v = await http(`${api}/addon/${slug}/versions/`, { method: 'POST',
    headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify(payload) }, [200, 201]);
  log('firefox', 'version created, awaiting review: ' + v.json.version);
}

// ------------------------------------------------------------------ main
const runners = { chrome, edge, firefox };
let failed = 0;
console.log(`Cursor Duck ${version} -> ${stores.join(', ')}${dry ? ' (dry run)' : ''}${publish ? '' : ' (no publish)'}`);
for (const t of ['chrome', 'firefox']) {
  if (!existsSync(zipPath(t))) { console.error('missing ' + zipPath(t) + ' (run tools/build.py)'); process.exit(1); }
}
const results = await Promise.allSettled(stores.map((s) => {
  if (!runners[s]) throw new Error('unknown store ' + s);
  return runners[s]();
}));
results.forEach((r, i) => {
  if (r.status === 'rejected') { failed++; console.error(`[${stores[i]}] FAILED: ${r.reason.message}`); }
});
process.exit(failed ? 1 : 0);
