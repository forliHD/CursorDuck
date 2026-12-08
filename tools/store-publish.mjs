#!/usr/bin/env node
// Upload a Cursor Duck package to one store through its API and submit it.
//
//   node tools/store-publish.mjs <chrome|edge|firefox> <package.zip> [--submit]
//
// Without --submit nothing is sent: it only checks the package and which
// credentials are set. Credentials come from the environment, see store/README.md.
// Listing descriptions are not touched. Needs Node 22+, no dependencies.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ITEM = 'hohfcnokdpmjggmicebcjalgjcfpfblg';
const GUID = 'cursor-duck@forlihd';
const NEEDS = {
  chrome: ['CWS_SERVICE_ACCOUNT_JSON', 'CWS_PUBLISHER_ID'],
  edge: ['EDGE_PRODUCT_ID', 'EDGE_CLIENT_ID', 'EDGE_API_KEY'],
  firefox: ['AMO_JWT_ISSUER', 'AMO_JWT_SECRET']
};

const [store, zip, flag] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = process.env;
const read = (f) => fs.readFileSync(path.join(ROOT, 'store', f), 'utf8').trim();
const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

function fail(msg) { console.error('store-publish: ' + msg); process.exit(1); }

async function call(url, options = {}) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(120000) });
  const text = await res.text();
  if (!res.ok) fail(`${options.method || 'GET'} ${url} -> ${res.status} ${text.slice(0, 600)}`);
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch (e) { body = { text }; }
  return { body, headers: res.headers };
}

async function poll(what, get, done) {
  for (let i = 0; i < 60; i++) {
    const state = await get();
    if (done(state)) return state;
    await sleep(5000);
  }
  fail(what + ' did not finish within 5 minutes, check the dashboard');
}

async function chrome(data) {
  const key = JSON.parse(env.CWS_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now() / 1000);
  const claim = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({
    iss: key.client_email, scope: 'https://www.googleapis.com/auth/chromewebstore',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const jwt = claim + '.' + crypto.sign('RSA-SHA256', Buffer.from(claim), key.private_key).toString('base64url');
  const token = (await call('https://oauth2.googleapis.com/token', { method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt })
  })).body.access_token;
  const auth = { Authorization: 'Bearer ' + token };
  const item = `publishers/${env.CWS_PUBLISHER_ID}/items/${ITEM}`;
  const api = 'https://chromewebstore.googleapis.com';
  let state = (await call(`${api}/upload/v2/${item}:upload`, { method: 'POST', headers: auth, body: data })).body.uploadState;
  if (state === 'IN_PROGRESS') {
    state = (await poll('upload', async () => (await call(`${api}/v2/${item}:fetchStatus`, { headers: auth })).body,
      (s) => s.lastAsyncUploadState !== 'IN_PROGRESS')).lastAsyncUploadState;
  }
  if (state !== 'SUCCEEDED') fail('upload state: ' + state);
  const out = (await call(`${api}/v2/${item}:publish`, { method: 'POST', headers: auth })).body;
  console.log('chrome: submitted, state ' + out.state);
}

async function edge(data) {
  const auth = { Authorization: 'ApiKey ' + env.EDGE_API_KEY, 'X-ClientID': env.EDGE_CLIENT_ID };
  const base = `https://api.addons.microsoftedge.microsoft.com/v1/products/${env.EDGE_PRODUCT_ID}/submissions`;
  async function operation(url, options) {
    const id = (await call(url, options)).headers.get('location');
    if (!id) fail('no operation id from ' + url);
    const op = await poll('operation', async () => (await call(`${url}/operations/${id.split('/').pop()}`, { headers: auth })).body,
      (s) => s.status !== 'InProgress');
    if (op.status !== 'Succeeded') fail(JSON.stringify(op));
  }
  await operation(`${base}/draft/package`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/zip' }, body: data });
  await operation(base, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ notes: reviewerNotes() }) });
  console.log('edge: submitted for certification');
}

async function firefox(data, name) {
  // AMO wants a fresh token (new jti, at most 5 minutes) for every request.
  const auth = () => {
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'HS256', typ: 'JWT' }) + '.' +
      b64({ iss: env.AMO_JWT_ISSUER, jti: crypto.randomUUID(), iat: now, exp: now + 240 });
    return { Authorization: 'JWT ' + head + '.' + crypto.createHmac('sha256', env.AMO_JWT_SECRET).update(head).digest('base64url') };
  };
  const api = 'https://addons.mozilla.org/api/v5/addons';
  const form = new FormData();
  form.set('channel', 'listed');
  form.set('upload', new Blob([data], { type: 'application/zip' }), name);
  const { uuid } = (await call(`${api}/upload/`, { method: 'POST', headers: auth(), body: form })).body;
  const up = await poll('validation', async () => (await call(`${api}/upload/${uuid}/`, { headers: auth() })).body,
    (s) => s.processed);
  if (!up.valid) fail('AMO validation failed: ' + JSON.stringify(up.validation).slice(0, 600));
  await call(`${api}/addon/${GUID}/versions/`, { method: 'POST',
    headers: { ...auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ upload: uuid, approval_notes: reviewerNotes(),
      release_notes: { 'en-US': read('release-notes-en.txt'), de: read('release-notes-de.txt') } }) });
  console.log('firefox: version submitted');
}

// The quoted block under "Reviewer notes" in store/README.md.
function reviewerNotes() {
  const section = read('README.md').split('## Reviewer notes')[1].split('\n## ')[0];
  return section.split(/\r?\n/).filter((l) => l.startsWith('> ')).map((l) => l.slice(2)).join(' ');
}

if (!NEEDS[store] || !zip || (flag && flag !== '--submit')) fail('usage: <chrome|edge|firefox> <package.zip> [--submit]');
const version = (/(\d+\.\d+\.\d+)\.zip$/.exec(zip) || [])[1];
const kind = store === 'firefox' ? 'firefox' : 'chrome';
if (!version || !path.basename(zip).startsWith(`cursor-duck-${kind}-`)) fail(`expected cursor-duck-${kind}-<version>.zip`);
for (const f of ['release-notes-en.txt', 'release-notes-de.txt']) {
  if (!read(f).includes(version)) fail(`store/${f} is not about ${version}`);
}
const data = fs.readFileSync(zip);
const missing = NEEDS[store].filter((n) => !env[n]);

if (flag !== '--submit') {
  console.log(`dry run: ${store}, ${path.basename(zip)} (${data.length} bytes), nothing sent`);
  console.log(missing.length ? 'missing: ' + missing.join(', ') : 'all credentials are set');
} else {
  if (missing.length) fail('missing: ' + missing.join(', '));
  await { chrome, edge, firefox }[store](data, path.basename(zip));
}
