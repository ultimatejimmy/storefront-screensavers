// Shared helpers for the Storefront submissions Worker.
// Everything here is pure or takes `env`, so it can be tested under Node.

export const MAX_FILES = 10;
export const MAX_BYTES = 15 * 1024 * 1024;
export const MIN_SIDE = 200;
export const MAX_SIDE = 12000;
export const LIMIT_PER_EMAIL_PER_DAY = 20;
export const LIMIT_PER_IP_PER_DAY = 30;
export const VERIFY_TTL_SECONDS = 24 * 60 * 60;
export const FILE_LINK_TTL_SECONDS = 7 * 24 * 60 * 60;
export const KEEP_DECIDED_DAYS = 30;
// Unconfirmed submissions stay reviewable this long (the email link itself lasts 24 hours).
export const KEEP_UNCONFIRMED_DAYS = 7;
// A browser that confirmed an email skips confirmation for that email this long.
export const TRUST_DAYS = 365;

export const CATEGORIES = [
  'Abstract', 'Anime', 'Architecture', 'Art', 'Fantasy', 'Minimalist', 'Nature',
  'Pop Culture', 'Quotes', 'Religion', 'Sci-Fi', 'Transparent',
];

const enc = new TextEncoder();

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

export function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'",
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Local testing (npm run dev) skips Cloudflare Access. It needs DEV_MODE=true AND
// no Access audience configured: production always has ACCESS_AUD set in
// wrangler.toml, so a stray DEV_MODE secret there cannot open the admin pages.
// (Wrangler presents the production hostname even locally, so the request URL
// cannot be used to tell the two apart.)
export function isDevMode(env) {
  return env.DEV_MODE === 'true' && !env.ACCESS_AUD;
}

// Settings the public form needs before it may be used. Until all are set, the
// service reports "not ready" and the gallery keeps using GitHub issues, so the
// Worker can be deployed while setup is still in progress.
export function missingSettings(env) {
  const required = ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET', 'FILE_SIGNING_SECRET', 'EMAIL_HASH_SALT'];
  if (!isDevMode(env)) required.push('GITHUB_TOKEN', 'ACCESS_AUD', 'ACCESS_TEAM_DOMAIN');
  const missing = required.filter((name) => {
    const v = env[name];
    return !v || String(v).startsWith('REPLACE_');
  });
  if (!isDevMode(env) && !env.BREVO_API_KEY && !env.SENDGRID_API_KEY && !env.RESEND_API_KEY) missing.push('BREVO_API_KEY');
  return missing;
}

export function randomId(bytes = 12) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function today(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10).replace(/-/g, '');
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

export function cleanText(value, max) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

// Values go into a GitHub issue that the processing workflow parses line by
// line ("**Title:** ..."). They are single-line already; also drop the
// characters that could fake another field, an HTML tag or code.
export function issueSafe(value) {
  return String(value ?? '').replace(/[*<>`]/g, '').trim();
}

// For a Markdown link target: no spaces or parentheses.
export function issueSafeUrl(url) {
  return String(url ?? '').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');
}

export function validEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[A-Za-z]{2,}$/.test(email);
}

export function cleanUrl(value) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.toString().slice(0, 300);
  } catch {
    return '';
  }
}

export function cleanCategory(value) {
  const parts = String(value ?? '')
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const out = [];
  for (const p of parts) {
    const match = CATEGORIES.find((c) => c.toLowerCase() === p);
    if (match && !out.includes(match)) out.push(match);
  }
  return out.join(', ');
}

export function cleanTags(value) {
  const tags = String(value ?? '')
    .split(',')
    .map((t) => cleanText(t, 30).toLowerCase())
    .filter(Boolean);
  return [...new Set(tags)].slice(0, 15).join(', ');
}

// Validates one item's metadata; returns { item } or { error }.
export function validateItemMeta(raw) {
  const title = cleanText(raw?.title, 100);
  if (!title) return { error: 'Every wallpaper needs a title.' };
  const category = cleanCategory(raw?.category);
  if (!category) return { error: `"${title}" needs a category.` };
  return {
    item: {
      title,
      author: cleanText(raw?.author, 80) || 'Community',
      authorUrl: cleanUrl(raw?.authorUrl),
      category,
      tags: cleanTags(raw?.tags),
    },
  };
}

// ---------------------------------------------------------------------------
// Image sniffing: type from magic bytes, size from the header
// ---------------------------------------------------------------------------

export function sniffImage(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { type: 'png', contentType: 'image/png', width: dv.getUint32(16), height: dv.getUint32(20) };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    const dims = jpegSize(b);
    return dims ? { type: 'jpg', contentType: 'image/jpeg', ...dims } : null;
  }
  if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const dims = webpSize(b);
    return dims ? { type: 'webp', contentType: 'image/webp', ...dims } : null;
  }
  return null;
}

function ascii(b, start, len) {
  return String.fromCharCode(...b.subarray(start, start + len));
}

function jpegSize(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const marker = b[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    if (marker === 0xff) { i++; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
    }
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

function webpSize(b) {
  const chunk = ascii(b, 12, 4);
  if (chunk === 'VP8X') {
    const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
    const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
    return { width: w, height: h };
  }
  if (chunk === 'VP8 ' && b.length >= 30) {
    return { width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff };
  }
  if (chunk === 'VP8L' && b.length >= 25) {
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

export function checkImage(bytes) {
  if (!bytes || bytes.byteLength === 0) return { error: 'The image file is empty.' };
  if (bytes.byteLength > MAX_BYTES) return { error: 'Images must be 15 MB or smaller.' };
  const info = sniffImage(bytes);
  if (!info) return { error: 'Only JPG, PNG or WebP images are accepted.' };
  if (!info.width || !info.height) return { error: 'Could not read the image size.' };
  if (Math.min(info.width, info.height) < MIN_SIDE) return { error: `Images must be at least ${MIN_SIDE} px on each side.` };
  if (Math.max(info.width, info.height) > MAX_SIDE) return { error: `Images must be at most ${MAX_SIDE} px on each side.` };
  return { info };
}

// ---------------------------------------------------------------------------
// Turnstile, rate limits, signed links
// ---------------------------------------------------------------------------

export async function verifyTurnstile(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return false;
  if (!token) return false;
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET);
  form.append('response', token);
  if (ip) form.append('remoteip', ip);
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    const data = await res.json();
    return Boolean(data.success);
  } catch {
    return false;
  }
}

// Counts `n` more against a daily limit; returns false (and counts nothing) if it would go over.
export async function takeQuota(env, kind, who, n, limit, now = Date.now()) {
  const key = `rl:${kind}:${who}:${today(now)}`;
  const used = parseInt((await env.SUBS.get(key)) || '0', 10);
  if (used + n > limit) return false;
  await env.SUBS.put(key, String(used + n), { expirationTtl: 2 * 24 * 60 * 60 });
  return true;
}

export async function signedFileUrl(env, id, ext, now = Date.now()) {
  const exp = Math.floor(now / 1000) + FILE_LINK_TTL_SECONDS;
  const sig = await hmacHex(env.FILE_SIGNING_SECRET, `${id}.${ext}:${exp}`);
  return `${env.PUBLIC_BASE}/files/${id}.${ext}?exp=${exp}&sig=${sig}`;
}

// "Remember this browser": after confirming, the browser keeps a token tied to the
// (salted, hashed) email. Only that email, from a browser holding the token, skips
// confirmation; typing the email elsewhere still needs the link.
export async function makeTrustToken(env, emailHash, now = Date.now()) {
  const exp = Math.floor(now / 1000) + TRUST_DAYS * 24 * 60 * 60;
  const sig = await hmacHex(env.FILE_SIGNING_SECRET, `trust:${emailHash}:${exp}`);
  return `${emailHash}.${exp}.${sig}`;
}

export async function checkTrustToken(env, token, emailHash, now = Date.now()) {
  if (!env.FILE_SIGNING_SECRET || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [hash, exp, sig] = parts;
  if (!timingSafeEqual(hash, emailHash)) return false;
  if (!/^\d+$/.test(exp) || parseInt(exp, 10) < Math.floor(now / 1000)) return false;
  const expected = await hmacHex(env.FILE_SIGNING_SECRET, `trust:${hash}:${exp}`);
  return timingSafeEqual(expected, sig);
}

export async function checkFileSignature(env, id, ext, exp, sig, now = Date.now()) {
  if (!env.FILE_SIGNING_SECRET || !exp || !sig) return false;
  if (parseInt(exp, 10) < Math.floor(now / 1000)) return false;
  const expected = await hmacHex(env.FILE_SIGNING_SECRET, `${id}.${ext}:${exp}`);
  return timingSafeEqual(expected, sig);
}

// ---------------------------------------------------------------------------
// Cloudflare Access (admin pages and the Studio API)
// ---------------------------------------------------------------------------

let accessCerts = null;
let accessCertsAt = 0;

function b64urlToBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function resetAccessCertCache() {
  accessCerts = null;
  accessCertsAt = 0;
}

async function getAccessCerts(env, now) {
  if (!accessCerts || now - accessCertsAt > 60 * 60 * 1000) {
    const res = await fetch(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
    if (!res.ok) throw new Error('could not load Access certs');
    accessCerts = (await res.json()).keys || [];
    accessCertsAt = now;
  }
  return accessCerts;
}

// Returns the verified identity (email, or the service token's common name) or null.
export async function verifyAccess(env, request, now = Date.now()) {
  if (isDevMode(env)) return 'dev@localhost';
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
    if (header.alg !== 'RS256') return null;
    const jwk = (await getAccessCerts(env, now)).find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!aud.includes(env.ACCESS_AUD)) return null;
    if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
    if (!payload.exp || payload.exp * 1000 < now) return null;
    return payload.email || payload.common_name || 'service-token';
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Email: Brevo (BREVO_API_KEY), SendGrid (SENDGRID_API_KEY) or Resend (RESEND_API_KEY).
// With neither set the message is only logged (local testing).
// ---------------------------------------------------------------------------

// "Name <address>" or a bare address -> { name, email }
export function parseFrom(from) {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(String(from || ''));
  if (m) return { name: m[1].replace(/^"|"$/g, ''), email: m[2].trim() };
  return { name: '', email: String(from || '').trim() };
}

export async function sendEmail(env, { to, subject, text }) {
  if (!to) return false;
  if (env.BREVO_API_KEY) {
    const from = parseFrom(env.MAIL_FROM);
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: from.name ? from : { email: from.email },
        to: [{ email: to }],
        subject,
        textContent: text,
      }),
    });
    if (!res.ok) console.log(`Email to ${to} failed: ${res.status} ${await res.text()}`);
    return res.ok;
  }
  if (env.SENDGRID_API_KEY) {
    const from = parseFrom(env.MAIL_FROM);
    const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.SENDGRID_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: to }] }],
        from: from.name ? from : { email: from.email },
        subject,
        content: [{ type: 'text/plain', value: text }],
        // Keep links exactly as written: click tracking would rewrite the confirmation link.
        tracking_settings: { click_tracking: { enable: false, enable_text: false }, open_tracking: { enable: false } },
      }),
    });
    if (!res.ok) console.log(`Email to ${to} failed: ${res.status} ${await res.text()}`);
    return res.ok;
  }
  if (!env.RESEND_API_KEY) {
    console.log(`[email to ${to}] ${subject}\n${text}`);
    return false;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text }),
  });
  if (!res.ok) console.log(`Email to ${to} failed: ${res.status} ${await res.text()}`);
  return res.ok;
}

// ---------------------------------------------------------------------------
// Storage records
// ---------------------------------------------------------------------------

export async function getSub(env, id) {
  const raw = await env.SUBS.get(`sub:${id}`);
  return raw ? JSON.parse(raw) : null;
}

export async function putSub(env, sub) {
  await env.SUBS.put(`sub:${sub.id}`, JSON.stringify(sub), {
    metadata: { status: sub.status, createdAt: sub.createdAt },
  });
}

export async function listSubs(env, status) {
  const out = [];
  let cursor;
  do {
    const page = await env.SUBS.list({ prefix: 'sub:', cursor });
    for (const k of page.keys) {
      if (!status || k.metadata?.status === status) {
        const sub = await getSub(env, k.name.slice(4));
        if (sub && (!status || sub.status === status)) out.push(sub);
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  out.sort((a, b) => a.createdAt - b.createdAt);
  return out;
}

// What the admin page and Studio see: no email address, just a short hint.
export function publicView(sub) {
  const { email, emailHash, ipHash, ...rest } = sub;
  const at = (email || '').indexOf('@');
  return { ...rest, emailHint: at > 0 ? `${email[0]}…${email.slice(at)}` : '' };
}
