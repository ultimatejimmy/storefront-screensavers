// Run with: npm test   (node --test, no Cloudflare account needed)
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker, { runScheduled } from '../src/index.js';
import { runPublish } from '../src/publish.js';
import { ADMIN_PAGE } from '../src/admin_page.js';
import {
  sniffImage, checkImage, cleanCategory, validateItemMeta, issueSafe, signedFileUrl,
  checkFileSignature, verifyAccess, resetAccessCertCache,
} from '../src/lib.js';

// ---------------------------------------------------------------------------
// In-memory KV and R2
// ---------------------------------------------------------------------------
class MemKV {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.has(k) ? this.m.get(k).v : null; }
  async put(k, v, o = {}) { this.m.set(k, { v, metadata: o.metadata }); }
  async delete(k) { this.m.delete(k); }
  async list({ prefix = '' } = {}) {
    const keys = [...this.m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name, metadata: this.m.get(name).metadata }));
    return { keys, list_complete: true };
  }
}
class MemR2 {
  constructor() { this.m = new Map(); }
  async put(k, bytes, o = {}) { this.m.set(k, { bytes: new Uint8Array(bytes), httpMetadata: o.httpMetadata }); }
  async get(k) {
    const o = this.m.get(k);
    return o ? { body: o.bytes, httpMetadata: o.httpMetadata, text: async () => new TextDecoder().decode(o.bytes) } : null;
  }
  async delete(k) { this.m.delete(k); }
  async list({ prefix = '' } = {}) {
    return { objects: [...this.m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false };
  }
}

// ---------------------------------------------------------------------------
// Test images
// ---------------------------------------------------------------------------
function png(w, h) {
  const b = new Uint8Array(64);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(b.buffer);
  dv.setUint32(16, w); dv.setUint32(20, h);
  return b;
}
function jpeg(w, h) {
  // SOI, APP0 (len 16), SOF0 with size, EOI
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
    0xff, 0xd9,
  ]);
}

// ---------------------------------------------------------------------------
// Environment and fetch stubs
// ---------------------------------------------------------------------------
let env;
let sent;     // emails
let issues;   // GitHub issues created
let runs;     // publish workflow runs started: each a list of items
let github;   // status GitHub answers a workflow start with
const realFetch = globalThis.fetch;

beforeEach(() => {
  sent = [];
  issues = [];
  runs = [];
  github = 204;
  env = {
    SUBS: new MemKV(),
    PENDING: new MemR2(),
    PUBLIC: new MemR2(),
    DEV_MODE: 'false',
    PUBLIC_BASE: 'https://submit.example',
    ALLOWED_ORIGINS: 'https://gallery.example',
    GITHUB_REPO: 'owner/repo',
    GITHUB_TOKEN: 'gh-test',
    TURNSTILE_SECRET: 'ts-secret',
    TURNSTILE_SITE_KEY: 'ts-site',
    RESEND_API_KEY: 're-test',
    MAIL_FROM: 'Storefront <s@example>',
    FILE_SIGNING_SECRET: 'sign-secret',
    EMAIL_HASH_SALT: 'salt',
    ADMIN_EMAIL: 'admin@example.com',
    ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
    ACCESS_AUD: 'aud-123',
  };
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('turnstile')) {
      const token = opts.body.get('response');
      return Response.json({ success: token === 'good-token' });
    }
    if (u === 'https://api.resend.com/emails') {
      sent.push(JSON.parse(opts.body));
      return Response.json({ id: 'e1' });
    }
    if (u === 'https://api.github.com/repos/owner/repo/actions/workflows/publish-approved.yml/dispatches') {
      if (github !== 204) return new Response('nope', { status: github });
      const body = JSON.parse(opts.body);
      assert.equal(body.ref, 'main');
      runs.push(JSON.parse(body.inputs.items));
      return new Response(null, { status: 204 });
    }
    if (u.startsWith('https://api.github.com/')) {
      const body = JSON.parse(opts.body);
      issues.push(body);
      return Response.json({ html_url: `https://github.com/owner/repo/issues/${issues.length}` }, { status: 201 });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
});

process.on('exit', () => { globalThis.fetch = realFetch; });

function submitRequest({ email = 'artist@example.com', token = 'good-token', items, files, agree = 'yes', origin = 'https://gallery.example', ip = '203.0.113.9' } = {}) {
  const form = new FormData();
  form.append('email', email);
  form.append('turnstileToken', token);
  form.append('agree', agree);
  form.append('items', JSON.stringify(items));
  (files || []).forEach((f, i) => f && form.append(`image${i}`, new Blob([f]), `x${i}`));
  return new Request('https://submit.example/api/submit', {
    method: 'POST', body: form, headers: { Origin: origin, 'CF-Connecting-IP': ip },
  });
}

const ONE = [{ title: 'Moonlit Owl', author: 'Ada', authorUrl: 'https://ada.example', category: 'nature, art', tags: 'Owl, night, owl' }];

async function submitAndVerify(items = ONE, files = [png(600, 800)]) {
  const res = await worker.fetch(submitRequest({ items, files }), env);
  assert.equal(res.status, 200, await res.clone().text());
  const link = sent.at(-1).text.match(/https:\/\/submit\.example\/verify\?t=[0-9a-f]+/)[0];
  const v = await worker.fetch(new Request(link), env);
  assert.equal(v.status, 200);
  return link;
}

const admin = (path, init = {}) => {
  // Local dev mode: DEV_MODE on and no Access audience configured
  env.DEV_MODE = 'true';
  delete env.ACCESS_AUD;
  return worker.fetch(new Request(`http://localhost${path}`, init), env);
};

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------
test('sniffs PNG and JPEG sizes, rejects other files', () => {
  assert.deepEqual(sniffImage(png(1860, 2480)), { type: 'png', contentType: 'image/png', width: 1860, height: 2480 });
  assert.deepEqual(sniffImage(jpeg(300, 400)), { type: 'jpg', contentType: 'image/jpeg', width: 300, height: 400 });
  assert.equal(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.match(checkImage(png(100, 800)).error, /at least 200/);
  assert.match(checkImage(png(13000, 800)).error, /at most 12000/);
  assert.ok(checkImage(png(600, 800)).info);
});

test('categories are limited to the known list', () => {
  assert.equal(cleanCategory('nature, ART, nonsense, Nature'), 'Nature, Art');
  assert.equal(cleanCategory('nonsense'), '');
  assert.match(validateItemMeta({ title: 'x', category: 'bad' }).error, /category/);
});

test('issue fields cannot fake another field', () => {
  assert.equal(issueSafe('Owl **Image:** https://evil.example/x.png <b>`'), 'Owl Image: https://evil.example/x.png b');
});

test('signed file links expire and cannot be altered', async () => {
  const now = Date.now();
  const url = new URL(await signedFileUrl(env, 'abcdefabcdefabcd', 'png', now));
  const exp = url.searchParams.get('exp');
  const sig = url.searchParams.get('sig');
  assert.ok(await checkFileSignature(env, 'abcdefabcdefabcd', 'png', exp, sig, now));
  assert.ok(!(await checkFileSignature(env, 'abcdefabcdefabcd', 'jpg', exp, sig, now)));
  assert.ok(!(await checkFileSignature(env, 'abcdefabcdefabcd', 'png', String(Number(exp) + 1), sig, now)));
  assert.ok(!(await checkFileSignature(env, 'abcdefabcdefabcd', 'png', exp, sig, now + 8 * 86400 * 1000)));
});

// ---------------------------------------------------------------------------
// Submit and verify
// ---------------------------------------------------------------------------
test('submission is stored privately and needs email confirmation', async () => {
  const res = await worker.fetch(submitRequest({ items: ONE, files: [png(600, 800)] }), env);
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.ok, true);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://gallery.example');
  assert.equal(data.devVerifyUrl, undefined, 'no dev link outside dev mode');

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to[0], 'artist@example.com');
  assert.match(sent[0].text, /verify\?t=/);

  const subs = [...env.SUBS.m.entries()].filter(([k]) => k.startsWith('sub:')).map(([, v]) => JSON.parse(v.v));
  assert.equal(subs.length, 1);
  assert.equal(subs[0].status, 'unverified');
  assert.equal(subs[0].category, 'Nature, Art');
  assert.equal(subs[0].tags, 'owl, night');
  assert.ok(env.PENDING.m.has(subs[0].fileKey));

  // Nothing is visible in the pending queue before confirmation
  let q = await (await admin('/admin/api/queue?status=pending')).json();
  assert.equal(q.items.length, 0);

  const link = sent[0].text.match(/https:\/\/submit\.example\/verify\?t=[0-9a-f]+/)[0];
  const page = await worker.fetch(new Request(link), env);
  assert.match(await page.text(), /confirmed/);
  q = await (await admin('/admin/api/queue?status=pending')).json();
  assert.equal(q.items.length, 1);
  assert.equal(q.items[0].email, undefined, 'email address is not exposed');
  assert.equal(q.items[0].emailHint, 'a…@example.com');

  // The link only works once
  const again = await worker.fetch(new Request(link), env);
  assert.match(await again.text(), /expired/);
});

test('rejects bad captcha, bad email, missing agreement, bad files', async () => {
  const cases = [
    [{ token: 'bad-token', items: ONE, files: [png(600, 800)] }, 403, /anti-spam/],
    [{ email: 'not-an-email', items: ONE, files: [png(600, 800)] }, 400, /email/],
    [{ agree: 'no', items: ONE, files: [png(600, 800)] }, 400, /agreement/],
    [{ items: ONE, files: [new TextEncoder().encode('GIF89a......')] }, 400, /JPG, PNG or WebP/],
    [{ items: ONE, files: [] }, 400, /no image/],
    [{ items: [{ title: '', category: 'Art' }], files: [png(600, 800)] }, 400, /title/],
  ];
  for (const [opts, status, re] of cases) {
    const res = await worker.fetch(submitRequest(opts), env);
    assert.equal(res.status, status, JSON.stringify(opts.items));
    assert.match((await res.json()).error, re);
  }
  assert.equal(env.PENDING.m.size, 0, 'nothing stored on failure');
});

test('a batch of up to 10 needs one confirmation; more than 10 is refused', async () => {
  const items = Array.from({ length: 3 }, (_, i) => ({ title: `T${i}`, category: 'Art' }));
  await submitAndVerify(items, items.map(() => jpeg(900, 1200)));
  const q = await (await admin('/admin/api/queue?status=pending')).json();
  assert.equal(q.items.length, 3);

  const eleven = Array.from({ length: 11 }, (_, i) => ({ title: `T${i}`, category: 'Art' }));
  const res = await worker.fetch(submitRequest({ items: eleven, files: eleven.map(() => png(600, 800)) }), env);
  assert.equal(res.status, 400);
});

test('daily limit per email', async () => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ title: `T${i}`, category: 'Art' }));
  const files = ten.map(() => png(600, 800));
  assert.equal((await worker.fetch(submitRequest({ items: ten, files }), env)).status, 200);
  assert.equal((await worker.fetch(submitRequest({ items: ten, files, ip: '203.0.113.10' }), env)).status, 200);
  const third = await worker.fetch(submitRequest({ items: ONE, files: [png(600, 800)], ip: '203.0.113.11' }), env);
  assert.equal(third.status, 429);
});

test('CORS only for allowed origins', async () => {
  const res = await worker.fetch(new Request('https://submit.example/api/config', { headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  const ok = await worker.fetch(new Request('https://submit.example/api/config', { headers: { Origin: 'https://gallery.example' } }), env);
  assert.equal((await ok.json()).turnstileSiteKey, 'ts-site');
});

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------
test('admin needs Cloudflare Access outside local dev', async () => {
  const res = await worker.fetch(new Request('https://submit.example/admin/api/queue'), env);
  assert.equal(res.status, 403);
  // A stray DEV_MODE in production (where ACCESS_AUD is always set) does not open admin
  env.DEV_MODE = 'true';
  const res2 = await worker.fetch(new Request('https://submit.example/admin/api/queue'), env);
  assert.equal(res2.status, 403);
  const res3 = await worker.fetch(new Request('http://localhost/admin/api/queue'), env);
  assert.equal(res3.status, 403);
});

test('approve queues the edited submission and emails the submitter, without touching GitHub', async () => {
  await submitAndVerify();
  const [item] = (await (await admin('/admin/api/queue')).json()).items;
  const patch = await admin(`/admin/api/sub/${item.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Edited Owl', category: 'Nature' }),
  });
  assert.equal(patch.status, 200);

  const res = await admin(`/admin/api/sub/${item.id}/approve`, { method: 'POST' });
  assert.equal(res.status, 200);
  assert.equal(issues.length + runs.length, 0);
  assert.match(sent.at(-1).subject, /^Approved/);
  const [approved] = (await (await admin('/admin/api/queue?status=approved')).json()).items;
  assert.equal(approved.publish.state, 'queued');

  // Cannot approve twice
  assert.equal((await admin(`/admin/api/sub/${item.id}/approve`, { method: 'POST' })).status, 409);
});

// ---------------------------------------------------------------------------
// Publishing (every 15 minutes)
// ---------------------------------------------------------------------------
const MIN = 60 * 1000;

async function approve(...titles) {
  await submitAndVerify(titles.map((title) => ({ ...ONE[0], title })), titles.map(() => png(600, 800)));
  const { items } = await (await admin('/admin/api/queue')).json();
  for (const it of items) assert.equal((await admin(`/admin/api/sub/${it.id}/approve`, { method: 'POST' })).status, 200);
  sent = [];
  return items.map((it) => it.id);
}
const approvedNow = async () => Object.fromEntries((await (await admin('/admin/api/queue?status=approved')).json()).items.map((it) => [it.id, it]));
const setResults = (results) => env.PUBLIC.put('published-submissions.json', new TextEncoder().encode(JSON.stringify(results)));

test('everything approved goes out in one run, and is live once the CDN says so', async () => {
  const ids = await approve('Owl', 'Fox', 'Elk');
  const t0 = Date.now();
  assert.equal((await runPublish(env, t0)).started, 3);
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].map((i) => i.title).sort(), ['Elk', 'Fox', 'Owl']);
  assert.deepEqual(Object.keys(runs[0][0]), ['id', 'title', 'author', 'authorUrl', 'category', 'tags', 'image']);
  // The signed link serves the image to the workflow
  assert.equal((await worker.fetch(new Request(runs[0][0].image), env)).status, 200);

  // Still running at the next check: not started again
  await runPublish(env, t0 + 15 * MIN);
  assert.equal(runs.length, 1);

  await setResults(Object.fromEntries(ids.map((id, n) => [id, { ok: true, id: `pic-${n}`, at: new Date(t0 + MIN).toISOString() }])));
  assert.equal((await runPublish(env, t0 + 30 * MIN)).published, 3);
  assert.equal((await approvedNow())[ids[0]].publish.itemId, 'pic-0');
  await runPublish(env, t0 + 120 * MIN);
  assert.equal(runs.length, 1);
  assert.equal(sent.length, 0, 'no email when everything works');
});

test('nothing approved: no GitHub run', async () => {
  await submitAndVerify();
  assert.equal((await runPublish(env)).started, 0);
  assert.equal(runs.length, 0);
});

test('a bad image is emailed once with the reason, and can be tried again', async () => {
  const [bad, good] = await approve('Bad', 'Good');
  const t0 = Date.now();
  await runPublish(env, t0);
  const at = new Date(t0 + 2 * MIN).toISOString();
  await setResults({ [bad]: { ok: false, error: 'The image file is damaged.', at }, [good]: { ok: true, id: 'good', at } });
  await runPublish(env, t0 + 15 * MIN);
  await runPublish(env, t0 + 90 * MIN);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to[0], 'admin@example.com');
  assert.match(sent[0].text, /"Bad": The image file is damaged\./);
  assert.doesNotMatch(sent[0].text, /"Good"/);
  assert.equal(runs.length, 1, 'not retried on its own');

  assert.equal((await admin(`/admin/api/sub/${good}/retry`, { method: 'POST' })).status, 409);
  const realNow = Date.now;
  Date.now = () => t0 + 100 * MIN;
  assert.equal((await admin(`/admin/api/sub/${bad}/retry`, { method: 'POST' })).status, 200);
  Date.now = realNow;
  await runPublish(env, t0 + 105 * MIN); // the old failure is ignored
  assert.equal(runs.length, 2);
  assert.equal((await approvedNow())[bad].publish.state, 'sent');
});

test('an expired GitHub token: keeps trying, one email after an hour, then recovers', async () => {
  const [id] = await approve('Owl');
  const t0 = Date.now();
  github = 401;
  for (let m = 0; m <= 45; m += 15) await runPublish(env, t0 + m * MIN);
  assert.equal(sent.length, 0, 'quiet at first');
  for (let m = 61; m <= 300; m += 15) await runPublish(env, t0 + m * MIN);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /"Owl"[\s\S]*token \(401\)[\s\S]*expired/);

  github = 204;
  await runPublish(env, t0 + 315 * MIN);
  assert.equal(runs.length, 1);
  await setResults({ [id]: { ok: true, id: 'owl', at: new Date(t0 + 316 * MIN).toISOString() } });
  await runPublish(env, t0 + 330 * MIN);
  assert.equal(sent.length, 1);

  // A later, separate problem emails again
  github = 403;
  await approve('Fox');
  await runPublish(env, Date.now() + 400 * MIN);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Actions: Read and write/);
});

test('a run that never reports back is started again, and emailed after an hour', async () => {
  await approve('Owl');
  const t0 = Date.now();
  for (let m = 0; m <= 75; m += 15) await runPublish(env, t0 + m * MIN);
  assert.equal(runs.length, 3);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /has not reported back/);
});

test('if the problem email itself fails, it is sent at the next check', async () => {
  await approve('Owl');
  const prev = globalThis.fetch;
  globalThis.fetch = async (url, opts) => (String(url).includes('resend') ? new Response('down', { status: 500 }) : prev(url, opts));
  const t0 = Date.now();
  await runPublish(env, t0 + 70 * MIN);
  globalThis.fetch = prev;
  await runPublish(env, t0 + 85 * MIN);
  assert.equal(sent.length, 1);
});

test('a big batch is split across runs that fit in a GitHub workflow input', async () => {
  await approve('Owl');
  const [sample] = Object.values(await approvedNow());
  const long = { title: '長'.repeat(100), author: 'é'.repeat(80), authorUrl: `https://x.example/${'a'.repeat(280)}`, tags: 'a'.repeat(480) };
  for (let i = 0; i < 34; i++) {
    const id = i.toString(16).padStart(16, '0');
    await env.SUBS.put(`sub:${id}`, JSON.stringify({ ...sample, ...long, id }), { metadata: { status: 'approved', publish: 'queued' } });
  }
  await runPublish(env);
  await runPublish(env);
  assert.deepEqual(runs.map((r) => r.length), [30, 5]);
  assert.ok(JSON.stringify(runs[0]).length < 65535);
});

test('submissions approved under the old GitHub-issue flow are left alone', async () => {
  const id = 'a'.repeat(16);
  await env.SUBS.put(`sub:${id}`, JSON.stringify({ id, status: 'approved', issueUrl: 'https://github.com/x' }), { metadata: { status: 'approved' } });
  assert.equal((await runPublish(env, Date.now() + 500 * MIN)).started, 0);
  assert.equal(runs.length + sent.length, 0);
});

test('cleanup keeps the image of anything not live yet', async () => {
  await approve('Owl');
  await runScheduled(env, Date.now() + 40 * 86400 * 1000);
  assert.equal(env.PENDING.m.size, 1);
  assert.equal(Object.keys(await approvedNow()).length, 1);
});

test('each cron schedule runs its own job', async () => {
  await approve('Owl');
  const cron = async (c) => { let p; await worker.scheduled({ cron: c }, env, { waitUntil: (x) => { p = x; } }); return p; };
  await cron('17 3 * * *');
  assert.equal(runs.length, 0);
  await cron('*/15 * * * *');
  assert.equal(runs.length, 1);
  const { readFileSync } = await import('node:fs');
  assert.match(readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8'), /crons = \["\*\/15 \* \* \* \*", /);
});

test('the review page script is valid JavaScript', () => {
  const script = ADMIN_PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script));
});

test('reject deletes the image and tells the submitter why', async () => {
  await submitAndVerify();
  const [item] = (await (await admin('/admin/api/queue')).json()).items;
  const res = await admin(`/admin/api/sub/${item.id}/reject`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'Not safe for all ages' }),
  });
  assert.equal(res.status, 200);
  assert.equal(env.PENDING.m.size, 0);
  assert.equal(issues.length, 0);
  assert.match(sent.at(-1).text, /Reason: Not safe for all ages/);
});

// ---------------------------------------------------------------------------
// Cron
// ---------------------------------------------------------------------------
test('cleanup keeps unconfirmed for 7 days and forgets decided after 30 days', async () => {
  const t0 = Date.now();
  await worker.fetch(submitRequest({ items: ONE, files: [png(600, 800)] }), env); // never confirmed
  await submitAndVerify();
  const [pending] = (await (await admin('/admin/api/queue')).json()).items;
  await admin(`/admin/api/sub/${pending.id}/reject`, { method: 'POST', body: '{}' });

  let r = await runScheduled(env, t0 + 2 * 86400 * 1000);
  assert.equal(r.removed, 0, 'unconfirmed kept for review for a week');
  assert.equal(r.unconfirmed, 1);
  r = await runScheduled(env, t0 + 8 * 86400 * 1000);
  assert.equal(r.removed, 1, 'unconfirmed removed after 7 days');
  assert.equal(env.PENDING.m.size, 0);
  r = await runScheduled(env, t0 + 31 * 86400 * 1000);
  assert.equal(r.removed, 1, 'decided record forgotten');
  assert.equal([...env.SUBS.m.keys()].filter((k) => k.startsWith('sub:')).length, 0);
});

test('Monday digest when something is waiting', async () => {
  await submitAndVerify();
  const monday = Date.UTC(2026, 11, 14, 3, 17);
  sent = [];
  await runScheduled(env, monday);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to[0], 'admin@example.com');
  sent = [];
  await runScheduled(env, monday + 86400 * 1000);
  assert.equal(sent.length, 0);
});

// ---------------------------------------------------------------------------
// Cloudflare Access JWT
// ---------------------------------------------------------------------------
test('Access JWT: valid token accepted; wrong audience, expired or forged refused', async () => {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' };
  const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
  async function token(payload, key = privateKey) {
    const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' }));
    const p = b64u(JSON.stringify(payload));
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${h}.${p}`));
    return `${h}.${p}.${b64u(new Uint8Array(sig))}`;
  }
  const prev = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url).endsWith('/cdn-cgi/access/certs') ? Response.json({ keys: [jwk] }) : prev(url));
  resetAccessCertCache();
  const base = { aud: ['aud-123'], iss: 'https://team.cloudflareaccess.com', email: 'me@example.com', exp: Math.floor(Date.now() / 1000) + 600 };
  const req = (t) => new Request('https://submit.example/admin', { headers: { 'Cf-Access-Jwt-Assertion': t } });

  assert.equal(await verifyAccess(env, req(await token(base))), 'me@example.com');
  assert.equal(await verifyAccess(env, req(await token({ ...base, aud: ['other'] }))), null);
  assert.equal(await verifyAccess(env, req(await token({ ...base, exp: 1 }))), null);
  assert.equal(await verifyAccess(env, req(await token({ ...base, iss: 'https://evil.cloudflareaccess.com' }))), null);
  const other = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
  assert.equal(await verifyAccess(env, req(await token(base, other.privateKey))), null);
  globalThis.fetch = prev;
});

// ---------------------------------------------------------------------------
// Unconfirmed review and "remember this browser"
// ---------------------------------------------------------------------------
test('unconfirmed submissions can be approved, without emailing the address', async () => {
  await worker.fetch(submitRequest({ items: ONE, files: [png(600, 800)] }), env);
  sent = [];
  const [item] = (await (await admin('/admin/api/queue?status=unverified')).json()).items;
  assert.ok(item);
  assert.equal((await admin(`/admin/api/sub/${item.id}`, { method: 'PATCH', body: JSON.stringify({ title: 'Edited' }) })).status, 200);
  const res = await admin(`/admin/api/sub/${item.id}/approve`, { method: 'POST' });
  assert.equal(res.status, 200);
  assert.equal(sent.length, 0, 'no email to an unconfirmed address');
});

test('unconfirmed submissions can be rejected silently; a late confirmation says it was reviewed', async () => {
  await worker.fetch(submitRequest({ items: ONE, files: [png(600, 800)] }), env);
  const link = sent.at(-1).text.match(/https:\/\/submit\.example\/verify\?t=[0-9a-f]+/)[0];
  sent = [];
  const [item] = (await (await admin('/admin/api/queue?status=unverified')).json()).items;
  await admin(`/admin/api/sub/${item.id}/reject`, { method: 'POST', body: JSON.stringify({ reason: 'spam' }) });
  assert.equal(sent.length, 0);
  env.DEV_MODE = 'false'; env.ACCESS_AUD = 'aud-123';
  const page = await (await worker.fetch(new Request(link), env)).text();
  assert.match(page, /Already reviewed/);
});

async function confirmAndGetTrust(email = 'artist@example.com') {
  await worker.fetch(submitRequest({ email, items: ONE, files: [png(600, 800)] }), env);
  const link = sent.at(-1).text.match(/https:\/\/submit\.example\/verify\?t=[0-9a-f]+/)[0];
  const html = await (await worker.fetch(new Request(link), env)).text();
  const m = html.match(/#submit-trust=([0-9a-f]{64}\.\d+\.[0-9a-f]{64})/);
  assert.ok(m, 'confirmation page links back with a trust token');
  return m[1];
}

function trustedRequest(token, email = 'artist@example.com') {
  const req = submitRequest({ email, items: ONE, files: [png(600, 800)] });
  return req.formData().then((f) => {
    f.append('trustToken', token);
    return new Request('https://submit.example/api/submit', { method: 'POST', body: f, headers: { Origin: 'https://gallery.example', 'CF-Connecting-IP': '203.0.113.20' } });
  });
}

test('a remembered browser skips confirmation for the same email', async () => {
  env.GALLERY_URL = 'https://gallery.example/';
  const trust = await confirmAndGetTrust();
  sent = [];
  const res = await worker.fetch(await trustedRequest(trust), env);
  const data = await res.json();
  assert.equal(data.trusted, true);
  assert.equal(sent.length, 0, 'no confirmation email');
  const pending = (await (await admin('/admin/api/queue?status=pending')).json()).items;
  assert.equal(pending.length, 2, 'first (confirmed) and second (remembered) are both pending');
});

test('the token does not work for another email, or when altered', async () => {
  const trust = await confirmAndGetTrust();
  env.DEV_MODE = 'false'; env.ACCESS_AUD = 'aud-123';
  const other = await (await worker.fetch(await trustedRequest(trust, 'someone-else@example.com'), env)).json();
  assert.equal(other.trusted, undefined);
  const altered = trust.replace(/\.(\d+)\./, (m, exp) => `.${Number(exp) + 1}.`);
  const tampered = await (await worker.fetch(await trustedRequest(altered), env)).json();
  assert.equal(tampered.trusted, undefined);
  assert.match(sent.at(-1).subject, /Confirm/);
});

test('not ready until every setting is in place: config says so and submit refuses', async () => {
  delete env.RESEND_API_KEY;
  env.ACCESS_AUD = 'REPLACE_WITH_ACCESS_APPLICATION_AUD';
  const cfg = await (await worker.fetch(new Request('https://submit.example/api/config', { headers: { Origin: 'https://gallery.example' } }), env)).json();
  assert.equal(cfg.ok, false);
  assert.deepEqual(cfg.missing.sort(), ['ACCESS_AUD', 'BREVO_API_KEY']);
  const res = await worker.fetch(submitRequest({ items: ONE, files: [png(600, 800)] }), env);
  assert.equal(res.status, 503);
  assert.equal(env.PENDING.m.size, 0);
});

test('SendGrid is used when its key is set, with link tracking off', async () => {
  const { sendEmail, parseFrom } = await import('../src/lib.js');
  assert.deepEqual(parseFrom('Storefront <s@example.com>'), { name: 'Storefront', email: 's@example.com' });
  assert.deepEqual(parseFrom('s@example.com'), { name: '', email: 's@example.com' });
  const calls = [];
  const prev = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push([String(url), JSON.parse(opts.body), opts.headers]); return new Response(null, { status: 202 }); };
  const ok = await sendEmail({ ...env, SENDGRID_API_KEY: 'SG.test' }, { to: 'a@example.com', subject: 'Hi', text: 'Open https://x.example/verify?t=1' });
  globalThis.fetch = prev;
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  const [url, body, headers] = calls[0];
  assert.equal(url, 'https://api.sendgrid.com/v3/mail/send');
  assert.equal(headers.Authorization, 'Bearer SG.test');
  assert.deepEqual(body.personalizations, [{ to: [{ email: 'a@example.com' }] }]);
  assert.deepEqual(body.from, { name: 'Storefront', email: 's@example' });
  assert.equal(body.tracking_settings.click_tracking.enable, false);
  assert.equal(body.content[0].value, 'Open https://x.example/verify?t=1');
});

test('Brevo is used when its key is set', async () => {
  const { sendEmail } = await import('../src/lib.js');
  const calls = [];
  const prev = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push([String(url), JSON.parse(opts.body), opts.headers]); return Response.json({ messageId: 'x' }, { status: 201 }); };
  const ok = await sendEmail({ ...env, BREVO_API_KEY: 'xkeysib-test', SENDGRID_API_KEY: 'SG.ignored' }, { to: 'a@example.com', subject: 'Hi', text: 'Body' });
  globalThis.fetch = prev;
  assert.equal(ok, true);
  const [url, body, headers] = calls[0];
  assert.equal(url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(headers['api-key'], 'xkeysib-test');
  assert.deepEqual(body.sender, { name: 'Storefront', email: 's@example' });
  assert.deepEqual(body.to, [{ email: 'a@example.com' }]);
  assert.equal(body.textContent, 'Body');
});

// ---------------------------------------------------------------------------
// Takedowns
// ---------------------------------------------------------------------------
async function seedPublic() {
  env.PUBLIC = new MemR2();
  const enc = new TextEncoder();
  await env.PUBLIC.put('screensavers.json', enc.encode(JSON.stringify([
    { id: 'owl', title: 'Moon Owl', author: 'Ada', fullUrl: 'https://cdn/images/owl.png' },
    { id: 'owl-2', title: 'Second Owl' },
  ])));
  for (const k of ['images/owl.png', 'images/thumbnails/owl.png', 'images/thumbnails/plugin/owl.png', 'images/owl-2.jpg', 'images/thumbnails/owl-2.jpg', 'images/owl.notes.txt']) {
    await env.PUBLIC.put(k, new Uint8Array([1]));
  }
}

test('takedown deletes only that item\'s files and opens a takedown issue', async () => {
  await seedPublic();
  const res = await admin('/admin/api/takedown', { method: 'POST', body: JSON.stringify({ id: 'owl', confirm: 'owl', reason: 'DMCA notice **Image:** x' }) });
  const data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.deepEqual(data.record.files.sort(), ['images/owl.png', 'images/thumbnails/owl.png', 'images/thumbnails/plugin/owl.png']);
  assert.ok(env.PUBLIC.m.has('images/owl-2.jpg'), 'a similar ID is untouched');
  assert.ok(env.PUBLIC.m.has('images/owl.notes.txt'), 'only image files are deleted');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].title, 'Takedown: owl');
  assert.deepEqual(issues[0].labels, ['takedown']);
  assert.match(issues[0].body, /\*\*ID:\*\* owl\n/);
  assert.equal(issues[0].body.match(/\*\*Image:\*\*/g), null, 'reason cannot add fields');
  const past = await (await admin('/admin/api/takedowns')).json();
  assert.equal(past.items[0].id, 'owl');
});

test('takedown requires the typed ID and a published item', async () => {
  await seedPublic();
  let res = await admin('/admin/api/takedown', { method: 'POST', body: JSON.stringify({ id: 'owl', confirm: 'ow', reason: '' }) });
  assert.equal(res.status, 400);
  res = await admin('/admin/api/takedown', { method: 'POST', body: JSON.stringify({ id: 'nope', confirm: 'nope' }) });
  assert.equal(res.status, 404);
  res = await admin('/admin/api/takedown', { method: 'POST', body: JSON.stringify({ id: '../owl', confirm: '../owl' }) });
  assert.equal(res.status, 400);
  assert.equal(env.PUBLIC.m.size, 7, 'nothing deleted');
});

test('takedown needs Cloudflare Access like the rest of admin', async () => {
  await seedPublic();
  const res = await worker.fetch(new Request('https://submit.example/admin/api/takedown', { method: 'POST', body: JSON.stringify({ id: 'owl', confirm: 'owl' }) }), env);
  assert.equal(res.status, 403);
  assert.equal(env.PUBLIC.m.size, 7);
});

test('catalog search list for the Takedown tab', async () => {
  await seedPublic();
  const data = await (await admin('/admin/api/catalog')).json();
  assert.deepEqual(data.items.map((x) => [x.id, x.ext]), [['owl', 'png'], ['owl-2', 'jpg']]);
});
