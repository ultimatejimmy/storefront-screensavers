// Storefront submissions Worker
//
// Public:   POST /api/submit, GET /verify, GET /api/config, GET /api/health
// GitHub:   GET  /files/<id>.<ext>?exp&sig   (signed, for the processing workflow)
// Admin:    /admin and /admin/api/*          (behind Cloudflare Access)
// Cron:     cleanup and the weekly digest
//
// Nothing is public until a maintainer approves it. Approving opens a GitHub
// issue in the format the existing "Process Wallpaper Submission" workflow
// reads, labelled "approved" so the resulting PR merges on its own.

import {
  MAX_FILES, MAX_BYTES, LIMIT_PER_EMAIL_PER_DAY, LIMIT_PER_IP_PER_DAY, VERIFY_TTL_SECONDS,
  FILE_LINK_TTL_SECONDS, KEEP_DECIDED_DAYS, KEEP_UNCONFIRMED_DAYS, CATEGORIES,
  json, html, escapeHtml, isDevMode, randomId, sha256Hex, cleanText, issueSafe, issueSafeUrl, validEmail,
  validateItemMeta, checkImage, verifyTurnstile, takeQuota, signedFileUrl, checkFileSignature,
  verifyAccess, sendEmail, getSub, putSub, listSubs, publicView, cleanUrl, cleanCategory, cleanTags,
  makeTrustToken, checkTrustToken, missingSettings,
} from './lib.js';
import { ADMIN_PAGE } from './admin_page.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function corsHeaders(env, request) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const devOk = env.DEV_MODE === 'true' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (origin && (allowed.includes(origin) || devOk)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
  }
  return {};
}

function page(title, message, { backLink = true } = {}) {
  return html(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1.2rem;line-height:1.5;color:#111}
h1{font-size:1.4rem}a{color:#0a58ca}</style></head><body><h1>${escapeHtml(title)}</h1><p>${message}</p>
${backLink ? '<p><a href="https://ultimatejimmy.github.io/storefront-screensavers/">Back to the Storefront gallery</a></p>' : ''}</body></html>`);
}

// ---------------------------------------------------------------------------
// Public: submit and verify
// ---------------------------------------------------------------------------

async function readImageFromUrl(url) {
  const safe = cleanUrl(url);
  if (!safe || !safe.startsWith('https://')) return { error: 'Image links must start with https://.' };
  let res;
  try {
    res = await fetch(safe, { redirect: 'follow', headers: { 'User-Agent': 'Storefront-Submissions/1.0' } });
  } catch {
    return { error: 'Could not download the image from that link.' };
  }
  if (!res.ok) return { error: `The image link returned HTTP ${res.status}.` };
  const declared = parseInt(res.headers.get('Content-Length') || '0', 10);
  if (declared > MAX_BYTES) return { error: 'Images must be 15 MB or smaller.' };
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      reader.cancel();
      return { error: 'Images must be 15 MB or smaller.' };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { bytes.set(c, off); off += c.byteLength; }
  return { bytes };
}

async function handleSubmit(request, env) {
  const cors = corsHeaders(env, request);
  const fail = (message, status = 400) => json({ ok: false, error: message }, status, cors);

  let form;
  try {
    form = await request.formData();
  } catch {
    return fail('Could not read the form.');
  }

  const email = cleanText(form.get('email'), 254).toLowerCase();
  if (!validEmail(email)) return fail('Please enter a valid email address.');
  if (form.get('agree') !== 'yes') return fail('Please accept the community agreement.');

  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (!(await verifyTurnstile(env, form.get('turnstileToken'), ip))) {
    return fail('The anti-spam check failed. Please reload the page and try again.', 403);
  }

  let metas;
  try {
    metas = JSON.parse(form.get('items') || '[]');
  } catch {
    return fail('Could not read the wallpaper details.');
  }
  if (!Array.isArray(metas) || metas.length === 0) return fail('Add at least one wallpaper.');
  if (metas.length > MAX_FILES) return fail(`At most ${MAX_FILES} wallpapers per submission.`);

  // Validate everything before storing anything.
  const prepared = [];
  for (let i = 0; i < metas.length; i++) {
    const { item, error } = validateItemMeta(metas[i]);
    if (error) return fail(error);
    let bytes;
    const file = form.get(`image${i}`);
    if (file && typeof file === 'object' && 'arrayBuffer' in file) {
      if (file.size > MAX_BYTES) return fail(`"${item.title}": images must be 15 MB or smaller.`);
      bytes = new Uint8Array(await file.arrayBuffer());
    } else if (metas[i].imageUrl) {
      const got = await readImageFromUrl(metas[i].imageUrl);
      if (got.error) return fail(`"${item.title}": ${got.error}`);
      bytes = got.bytes;
    } else {
      return fail(`"${item.title}" has no image.`);
    }
    const checked = checkImage(bytes);
    if (checked.error) return fail(`"${item.title}": ${checked.error}`);
    prepared.push({ item, bytes, info: checked.info });
  }

  const emailHash = await sha256Hex(`${env.EMAIL_HASH_SALT || ''}:${email}`);
  const ipHash = await sha256Hex(`${env.EMAIL_HASH_SALT || ''}:ip:${ip}`);
  if (!(await takeQuota(env, 'email', emailHash, prepared.length, LIMIT_PER_EMAIL_PER_DAY))) {
    return fail('That email has reached today\'s submission limit. Please try again tomorrow.', 429);
  }
  if (ip && !(await takeQuota(env, 'ip', ipHash, prepared.length, LIMIT_PER_IP_PER_DAY))) {
    return fail('Too many submissions from this network today. Please try again tomorrow.', 429);
  }

  // A browser that already confirmed this email skips the confirmation step.
  const trusted = await checkTrustToken(env, form.get('trustToken'), emailHash);

  const batchId = randomId(8);
  const now = Date.now();
  const ids = [];
  for (const { item, bytes, info } of prepared) {
    const id = randomId(8);
    const fileKey = `pending/${id}.${info.type}`;
    await env.PENDING.put(fileKey, bytes, { httpMetadata: { contentType: info.contentType } });
    await putSub(env, {
      id, batchId, status: trusted ? 'pending' : 'unverified', createdAt: now,
      ...(trusted ? { verifiedAt: now, verifiedBy: 'remembered browser' } : {}),
      email, emailHash, ipHash,
      ...item,
      fileKey, ext: info.type, contentType: info.contentType,
      width: info.width, height: info.height, size: bytes.byteLength,
    });
    ids.push(id);
  }

  if (trusted) {
    await notifyAdminInstant(env, ids.length);
    return json({ ok: true, count: ids.length, trusted: true, message: 'Thanks! Your submission is in the review queue.' }, 200, cors);
  }

  const token = randomId(24);
  await env.SUBS.put(`verify:${token}`, JSON.stringify({ batchId, ids, emailHash }), { expirationTtl: VERIFY_TTL_SECONDS });
  const verifyUrl = `${env.PUBLIC_BASE}/verify?t=${token}`;
  const count = ids.length;
  await sendEmail(env, {
    to: email,
    subject: 'Confirm your Storefront screensaver submission',
    text: [
      `Thanks for submitting ${count === 1 ? 'a screensaver' : `${count} screensavers`} to Storefront!`,
      '',
      'Please confirm it was you by opening this link (it works for 24 hours):',
      verifyUrl,
      '',
      'After that, a maintainer reviews every submission to keep the catalog safe for all ages.',
      'You will get one more email when it is approved or if it is not accepted.',
      '',
      'If you did not submit anything, ignore this email and nothing will be published.',
    ].join('\n'),
  });

  const body = { ok: true, count, message: 'Check your email to confirm your submission.' };
  if (isDevMode(env)) body.devVerifyUrl = verifyUrl;
  return json(body, 200, cors);
}

async function handleVerify(request, env) {
  const token = new URL(request.url).searchParams.get('t') || '';
  if (!/^[0-9a-f]{48}$/.test(token)) return page('Link not valid', 'This confirmation link is not valid.');
  const raw = await env.SUBS.get(`verify:${token}`);
  if (!raw) {
    return page('Link expired', 'This confirmation link has expired or was already used. If you already confirmed, you are all set; otherwise please submit again.');
  }
  const { ids, emailHash } = JSON.parse(raw);
  let confirmed = 0;
  for (const id of ids) {
    const sub = await getSub(env, id);
    if (sub && sub.status === 'unverified') {
      sub.status = 'pending';
      sub.verifiedAt = Date.now();
      await putSub(env, sub);
      confirmed++;
    }
  }
  await env.SUBS.delete(`verify:${token}`);
  if (!confirmed) {
    return page('Already reviewed', 'Thanks for confirming. A maintainer already reviewed this submission, so there is nothing more to do.');
  }
  await notifyAdminInstant(env, confirmed);

  // Remember this browser for this email, so next time there is no confirmation step.
  let remember = '';
  if (emailHash && env.FILE_SIGNING_SECRET) {
    const trust = await makeTrustToken(env, emailHash);
    const gallery = env.GALLERY_URL || 'https://ultimatejimmy.github.io/storefront-screensavers/';
    const back = `${gallery}#submit-trust=${trust}`;
    remember = `</p><p><a href="${escapeHtml(back)}">Back to Storefront</a> (this also remembers this browser, so next time you won't need to confirm again)`;
  }
  return page('Submission confirmed', `Thanks! ${confirmed === 1 ? 'Your screensaver is' : 'Your screensavers are'} now waiting for review. You'll get an email when ${confirmed === 1 ? 'it is' : 'they are'} reviewed.${remember}`, { backLink: !remember });
}

async function notifyAdminInstant(env, count) {
  if (count && env.ADMIN_NOTIFY === 'instant' && env.ADMIN_EMAIL) {
    await sendEmail(env, {
      to: env.ADMIN_EMAIL,
      subject: `Storefront: ${count} new submission${count === 1 ? '' : 's'} to review`,
      text: `Review them at ${env.PUBLIC_BASE}/admin`,
    });
  }
}

// ---------------------------------------------------------------------------
// Signed file links for the GitHub workflow
// ---------------------------------------------------------------------------

async function handleFile(request, env, name) {
  const m = /^([0-9a-f]{16})\.(jpg|png|webp)$/.exec(name);
  if (!m) return new Response('Not found', { status: 404 });
  const [, id, ext] = m;
  const url = new URL(request.url);
  if (!(await checkFileSignature(env, id, ext, url.searchParams.get('exp'), url.searchParams.get('sig')))) {
    return new Response('Link expired or not valid', { status: 403 });
  }
  const obj = await env.PENDING.get(`pending/${id}.${ext}`);
  if (!obj) return new Response('Not found', { status: 404 });
  return new Response(obj.body, {
    headers: { 'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream', 'Cache-Control': 'private, no-store' },
  });
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

function issueBody(sub, imageUrl) {
  const author = sub.authorUrl
    ? `[${issueSafe(sub.author).replace(/[[\]]/g, '')}](${issueSafeUrl(sub.authorUrl)})`
    : issueSafe(sub.author);
  const lines = [
    '### Screensaver Submission',
    '',
    `**Title:** ${issueSafe(sub.title)}`,
    `**Author:** ${author}`,
    `**Category:** ${sub.category}`,
    `**Filename:** ${sub.id}.${sub.ext}`,
  ];
  if (sub.tags) lines.push(`**Tags:** ${issueSafe(sub.tags)}`);
  lines.push(`**Image:** ${imageUrl}`, '', '### Image Preview', `![${issueSafe(sub.title).replace(/[[\]]/g, '')}](${imageUrl})`, '');
  lines.push(`**Specs:** ${sub.width} × ${sub.height} px · ${Math.round(sub.size / 1024)} KB`);
  lines.push('', '---', `*Approved by a maintainer in the Storefront submissions queue (submission ${sub.id}).*`);
  return lines.join('\n');
}

async function createIssue(env, sub) {
  if (!env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is not set for this Worker');
  const imageUrl = await signedFileUrl(env, sub.id, sub.ext);
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/issues`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Storefront-Submissions-Worker',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: `Screensaver Submission: ${sub.title}`,
      body: issueBody(sub, imageUrl),
      labels: ['submission', 'approved'],
    }),
  });
  if (!res.ok) throw new Error(`GitHub returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data.html_url;
}

// ---------------------------------------------------------------------------
// Takedowns: delete a published screensaver's files from the CDN right away,
// then open a "takedown" issue; the Process Takedown workflow adds the ID to
// blocked.json, deletes the files from the repo and rebuilds the catalogs.
// ---------------------------------------------------------------------------

const CATALOG_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;
const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp'];
const IMAGE_DIRS = ['images/', 'images/thumbnails/', 'images/thumbnails/plugin/', 'images/thumbnails/rb/'];

async function loadPublicCatalog(env) {
  const obj = await env.PUBLIC.get('screensavers.json');
  if (!obj) return [];
  const data = JSON.parse(await obj.text());
  return Array.isArray(data) ? data : [];
}

export async function deletePublicFiles(env, id) {
  const deleted = [];
  for (const dir of IMAGE_DIRS) {
    const prefix = `${dir}${id}.`;
    const page = await env.PUBLIC.list({ prefix });
    for (const o of page.objects || []) {
      if (IMAGE_EXTS.includes(o.key.slice(prefix.length).toLowerCase())) {
        await env.PUBLIC.delete(o.key);
        deleted.push(o.key);
      }
    }
  }
  return deleted;
}

// Optional: clears Cloudflare's cached copies at once (needs CF_PURGE_TOKEN and CF_ZONE_ID).
async function purgeCdnCache(env, keys) {
  if (!env.CF_PURGE_TOKEN || !env.CF_ZONE_ID || !keys.length) return false;
  const base = (env.CDN_BASE || 'https://storefront-cdn.jimmypautz.com').replace(/\/$/, '');
  const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${env.CF_ZONE_ID}/purge_cache`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.CF_PURGE_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: keys.map((k) => `${base}/${k}`) }),
  });
  return res.ok;
}

async function openTakedownIssue(env, item, reason, files) {
  if (!env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is not set for this Worker');
  const lines = [
    '### Takedown',
    '',
    `**ID:** ${item.id}`,
    `**Name:** ${issueSafe(item.title || item.id)}`,
    `**Reason:** ${issueSafe(reason) || '(none given)'}`,
    '',
    files.length ? `Deleted from the CDN: ${files.map((f) => '`' + f + '`').join(', ')}` : 'No CDN files were found to delete.',
    '',
    '---',
    '*Opened from the Storefront review page. The Process Takedown workflow blocks the ID, deletes the files from the repo and rebuilds the catalogs.*',
  ];
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/issues`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Storefront-Submissions-Worker',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ title: `Takedown: ${item.id}`, body: lines.join('\n'), labels: ['takedown'] }),
  });
  if (!res.ok) throw new Error(`GitHub returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).html_url;
}

async function handleTakedownApi(request, env, path, who) {
  if (path === '/admin/api/catalog' && request.method === 'GET') {
    const items = (await loadPublicCatalog(env)).map((x) => ({
      id: x.id, title: x.title || x.id, author: x.author || '', blocked: Boolean(x.blocked),
      ext: String(x.thumbnailUrl || x.fullUrl || '').toLowerCase().endsWith('.png') ? 'png' : 'jpg',
    }));
    return json({ ok: true, items });
  }
  if (path === '/admin/api/takedowns' && request.method === 'GET') {
    const out = [];
    let cursor;
    do {
      const page = await env.SUBS.list({ prefix: 'takedown:', cursor });
      for (const k of page.keys) {
        const raw = await env.SUBS.get(k.name);
        if (raw) out.push(JSON.parse(raw));
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    out.sort((a, b) => b.at - a.at);
    return json({ ok: true, items: out });
  }
  let m = /^\/admin\/api\/public-thumb\/([A-Za-z0-9._-]{1,120})$/.exec(path);
  if (m && request.method === 'GET') {
    for (const ext of IMAGE_EXTS) {
      const obj = await env.PUBLIC.get(`images/thumbnails/${m[1]}.${ext}`);
      if (obj) return new Response(obj.body, { headers: { 'Content-Type': ext === 'png' ? 'image/png' : 'image/jpeg', 'Cache-Control': 'private, max-age=300' } });
    }
    return new Response('Not found', { status: 404 });
  }
  if (path === '/admin/api/takedown' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const id = String(body.id || '');
    if (!CATALOG_ID_RE.test(id)) return json({ ok: false, error: 'Not a valid screensaver ID' }, 400);
    if (body.confirm !== id) return json({ ok: false, error: 'Confirmation did not match the ID' }, 400);
    const item = (await loadPublicCatalog(env)).find((x) => x.id === id);
    if (!item) return json({ ok: false, error: `No screensaver "${id}" in the published catalog` }, 404);
    const reason = cleanText(body.reason, 300);
    const files = await deletePublicFiles(env, id);
    const purged = await purgeCdnCache(env, files).catch(() => false);
    let issueUrl = '';
    let issueError = '';
    try {
      issueUrl = await openTakedownIssue(env, item, reason, files);
    } catch (e) {
      issueError = e.message;
    }
    const record = { id, title: item.title || id, reason, at: Date.now(), by: who, files, purged, issueUrl, issueError };
    await env.SUBS.put(`takedown:${id}`, JSON.stringify(record));
    if (issueError) {
      return json({ ok: false, error: `Files deleted from the CDN, but the GitHub issue failed: ${issueError}. Add "${id}" to blocked.json by hand.`, record }, 502);
    }
    return json({ ok: true, record });
  }
  return null;
}

async function handleAdminApi(request, env, path, who) {
  const method = request.method;

  const takedown = await handleTakedownApi(request, env, path, who);
  if (takedown) return takedown;

  if (path === '/admin/api/queue' && method === 'GET') {
    const status = new URL(request.url).searchParams.get('status') || 'pending';
    if (!['pending', 'approved', 'rejected', 'unverified'].includes(status)) return json({ ok: false, error: 'bad status' }, 400);
    const subs = await listSubs(env, status);
    return json({ ok: true, items: subs.map(publicView), categories: CATEGORIES });
  }

  if (path === '/admin/api/hashes' && method === 'GET') {
    if (!env.HASHES_URL) return json({});
    const res = await fetch(env.HASHES_URL, { cf: { cacheTtl: 3600 } });
    return res.ok ? new Response(res.body, { headers: { 'Content-Type': 'application/json' } }) : json({});
  }

  let m = /^\/admin\/api\/image\/([0-9a-f]{16})$/.exec(path);
  if (m && method === 'GET') {
    const sub = await getSub(env, m[1]);
    const obj = sub && (await env.PENDING.get(sub.fileKey));
    if (!obj) return new Response('Not found', { status: 404 });
    return new Response(obj.body, { headers: { 'Content-Type': sub.contentType, 'Cache-Control': 'private, max-age=300' } });
  }

  m = /^\/admin\/api\/sub\/([0-9a-f]{16})(?:\/(approve|reject))?$/.exec(path);
  if (!m) return json({ ok: false, error: 'not found' }, 404);
  const [, id, action] = m;
  const sub = await getSub(env, id);
  if (!sub) return json({ ok: false, error: 'Submission not found' }, 404);

  // Unconfirmed submissions can be reviewed too; the submitter just never gets an
  // email, since nobody confirmed that address belongs to them.
  const reviewable = sub.status === 'pending' || sub.status === 'unverified';
  const canEmail = Boolean(sub.verifiedAt);

  if (!action && method === 'PATCH') {
    if (!reviewable) return json({ ok: false, error: `Already ${sub.status}` }, 409);
    const body = await request.json().catch(() => ({}));
    if ('title' in body) {
      const t = cleanText(body.title, 100);
      if (!t) return json({ ok: false, error: 'Title cannot be empty' }, 400);
      sub.title = t;
    }
    if ('author' in body) sub.author = cleanText(body.author, 80) || 'Community';
    if ('authorUrl' in body) sub.authorUrl = cleanUrl(body.authorUrl);
    if ('category' in body) {
      const c = cleanCategory(body.category);
      if (!c) return json({ ok: false, error: 'Pick at least one category' }, 400);
      sub.category = c;
    }
    if ('tags' in body) sub.tags = cleanTags(body.tags);
    sub.editedBy = who;
    await putSub(env, sub);
    return json({ ok: true, item: publicView(sub) });
  }

  if (action === 'approve' && method === 'POST') {
    if (!reviewable) return json({ ok: false, error: `Already ${sub.status}` }, 409);
    let issueUrl;
    try {
      issueUrl = await createIssue(env, sub);
    } catch (e) {
      return json({ ok: false, error: `Could not open the GitHub issue: ${e.message}` }, 502);
    }
    sub.status = 'approved';
    sub.decidedAt = Date.now();
    sub.decidedBy = who;
    sub.issueUrl = issueUrl;
    await putSub(env, sub);
    if (canEmail) await sendEmail(env, {
      to: sub.email,
      subject: `Approved: "${sub.title}" is coming to Storefront`,
      text: [
        `Good news: your screensaver "${sub.title}" was approved.`,
        '',
        'It will appear in the Storefront catalog and the KOReader plugin within about an hour.',
        'Gallery: https://ultimatejimmy.github.io/storefront-screensavers/',
        '',
        'Thank you for sharing it!',
      ].join('\n'),
    });
    return json({ ok: true, item: publicView(sub) });
  }

  if (action === 'reject' && method === 'POST') {
    if (!reviewable) return json({ ok: false, error: `Already ${sub.status}` }, 409);
    const body = await request.json().catch(() => ({}));
    const reason = cleanText(body.reason, 300);
    await env.PENDING.delete(sub.fileKey);
    sub.status = 'rejected';
    sub.decidedAt = Date.now();
    sub.decidedBy = who;
    sub.reason = reason;
    await putSub(env, sub);
    if (body.notify !== false && canEmail) {
      await sendEmail(env, {
        to: sub.email,
        subject: `About your Storefront submission "${sub.title}"`,
        text: [
          `Thanks for submitting "${sub.title}" to Storefront. We weren't able to add it to the catalog this time.`,
          reason ? `\nReason: ${reason}` : '',
          '',
          'The catalog is kept safe for all ages and limited to images we have permission to share.',
          'You are welcome to submit other screensavers at https://ultimatejimmy.github.io/storefront-screensavers/',
        ].join('\n'),
      });
    }
    return json({ ok: true, item: publicView(sub) });
  }

  return json({ ok: false, error: 'not found' }, 404);
}

// ---------------------------------------------------------------------------
// Cron: cleanup and digest
// ---------------------------------------------------------------------------

export async function runScheduled(env, now = Date.now()) {
  const subs = await listSubs(env);
  let removed = 0;
  let pending = 0;
  let unconfirmed = 0;
  for (const sub of subs) {
    const age = now - sub.createdAt;
    const decidedAge = sub.decidedAt ? now - sub.decidedAt : 0;
    if (sub.status === 'unverified' && age > KEEP_UNCONFIRMED_DAYS * DAY_MS) {
      await env.PENDING.delete(sub.fileKey);
      await env.SUBS.delete(`sub:${sub.id}`);
      removed++;
      continue;
    }
    if (sub.status === 'pending') pending++;
    if (sub.status === 'unverified') unconfirmed++;
    // The workflow's signed link expires after FILE_LINK_TTL_SECONDS; the file is not needed after that.
    if (sub.status === 'approved' && decidedAge > FILE_LINK_TTL_SECONDS * 1000 && !sub.fileDeleted) {
      await env.PENDING.delete(sub.fileKey);
      sub.fileDeleted = true;
      await putSub(env, sub);
    }
    // Forget decided submissions (and their email address) after KEEP_DECIDED_DAYS.
    if ((sub.status === 'approved' || sub.status === 'rejected') && decidedAge > KEEP_DECIDED_DAYS * DAY_MS) {
      await env.PENDING.delete(sub.fileKey);
      await env.SUBS.delete(`sub:${sub.id}`);
      removed++;
    }
  }
  const isMonday = new Date(now).getUTCDay() === 1;
  if ((pending || unconfirmed) && isMonday && env.ADMIN_NOTIFY !== 'off' && env.ADMIN_EMAIL) {
    const parts = [];
    if (pending) parts.push(`${pending} waiting for review`);
    if (unconfirmed) parts.push(`${unconfirmed} not confirmed by email yet`);
    await sendEmail(env, {
      to: env.ADMIN_EMAIL,
      subject: `Storefront: ${parts.join(', ')}`,
      text: `Review them at ${env.PUBLIC_BASE}/admin or in Catalog Studio's Pending tab. Unconfirmed submissions can be approved too; they are removed after ${KEEP_UNCONFIRMED_DAYS} days.`,
    });
  }
  return { removed, pending, unconfirmed };
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path.startsWith('/api/')) {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(env, request) });
      const cors = corsHeaders(env, request);
      if (path === '/api/health') return json({ ok: true }, 200, cors);
      const missing = missingSettings(env);
      if (missing.length && (path === '/api/config' || path === '/api/submit')) {
        // Not set up yet: the gallery sees ok:false and keeps using GitHub issues.
        return json({ ok: false, ready: false, error: 'The submission service is not set up yet.', missing }, path === '/api/config' ? 200 : 503, cors);
      }
      if (path === '/api/config') {
        return json({ ok: true, ready: true, turnstileSiteKey: env.TURNSTILE_SITE_KEY || '', maxFiles: MAX_FILES, maxBytes: MAX_BYTES, categories: CATEGORIES }, 200, cors);
      }
      if (path === '/api/submit' && request.method === 'POST') return handleSubmit(request, env);
      return json({ ok: false, error: 'not found' }, 404, cors);
    }

    if (path === '/verify') return handleVerify(request, env);
    if (path.startsWith('/files/')) return handleFile(request, env, path.slice('/files/'.length));

    if (path === '/admin' || path === '/admin/' || path.startsWith('/admin/api/')) {
      const who = await verifyAccess(env, request);
      if (!who) return new Response('Forbidden', { status: 403 });
      if (path.startsWith('/admin/api/')) return handleAdminApi(request, env, path, who);
      return html(ADMIN_PAGE);
    }

    if (path === '/') return Response.redirect('https://ultimatejimmy.github.io/storefront-screensavers/#submit', 302);
    return new Response('Not found', { status: 404 });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env));
  },
};
