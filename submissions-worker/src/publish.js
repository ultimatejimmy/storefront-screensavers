// Publishing approved submissions.
//
// Approving only marks a submission "queued". Every 15 minutes runPublish:
//   1. reads published-submissions.json from the CDN bucket. The publish workflow
//      writes it and it is uploaded with the catalogs, so "published" means live;
//   2. starts one "Publish Approved Screensavers" run for everything still waiting
//      (starting it again is harmless: it skips what it already added);
//   3. emails the maintainer about images that can't be published, and about
//      anything still not live after an hour. One email per problem.
//
// sub.publish = { state, queuedAt, sentAt?, error?, emailed?, itemId?, at? }
//   queued     waiting for the next check
//   sent       the workflow was started; no result yet
//   published  live, as catalog item `itemId`
//   failed     this image can't be published (see `error`); needs a person

import { getSub, putSub, sendEmail, signedFileUrl } from './lib.js';

const MINUTE = 60 * 1000;
export const PUBLISH_CRON = '*/15 * * * *';
export const PUBLISH_WORKFLOW = 'publish-approved.yml';
const RESULTS_KEY = 'published-submissions.json';
const ALERT_KEY = 'publish-alert';
const RESEND_AFTER_MS = 29 * MINUTE; // give a started run two checks to finish
const LATE_AFTER_MS = 60 * MINUTE;
const MAX_PER_RUN = 30;              // keeps the workflow input under GitHub's 65,535 characters

export const isWaiting = (sub) => sub.publish?.state === 'queued' || sub.publish?.state === 'sent';

export function queueForPublishing(sub, now = Date.now()) {
  sub.publish = { state: 'queued', queuedAt: now };
}

async function listWaiting(env) {
  const out = [];
  let cursor;
  do {
    const page = await env.SUBS.list({ prefix: 'sub:', cursor });
    for (const k of page.keys) {
      // The state is in the key's metadata, so an idle check reads no records.
      if (k.metadata?.publish !== 'queued' && k.metadata?.publish !== 'sent') continue;
      const sub = await getSub(env, k.name.slice(4));
      if (sub && isWaiting(sub)) out.push(sub);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out.sort((a, b) => a.publish.queuedAt - b.publish.queuedAt);
}

async function readResults(env) {
  const obj = await env.PUBLIC.get(RESULTS_KEY);
  if (!obj) return {};
  const data = JSON.parse(await obj.text());
  return data && typeof data === 'object' ? data : {};
}

// What tools/publish_approved.py reads.
async function publishItem(env, sub, now) {
  return {
    id: sub.id,
    title: sub.title,
    author: sub.author,
    authorUrl: sub.authorUrl || '',
    category: sub.category,
    tags: sub.tags || '',
    image: await signedFileUrl(env, sub.id, sub.ext, now),
  };
}

// Returns '' when the run was started, otherwise what went wrong.
async function startWorkflow(env, items) {
  if (!env.GITHUB_TOKEN) return 'GITHUB_TOKEN is not set for the Worker.';
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${PUBLISH_WORKFLOW}/dispatches`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Storefront-Submissions-Worker',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: 'main', inputs: { items: JSON.stringify(items) } }),
    });
  } catch (e) {
    return `GitHub could not be reached (${e.message}).`;
  }
  if (res.ok) return '';
  if (res.status === 401) return 'GitHub refused the token (401). It has probably expired: create a new one and run "npx wrangler secret put GITHUB_TOKEN".';
  if (res.status === 403) return 'The GitHub token is not allowed to start workflows (403). It needs "Actions: Read and write".';
  if (res.status === 404) return `GitHub could not find ${PUBLISH_WORKFLOW} on main, or the token cannot see it (404).`;
  return `GitHub returned ${res.status}: ${(await res.text()).slice(0, 200)}`;
}

function problemEmail(env, failed, late) {
  const text = [];
  if (failed.length) {
    text.push("These images can't be published. The rest of the batch was not held up:", '');
    for (const s of failed) text.push(`- "${s.title}": ${s.publish.error}`);
    text.push('', 'Trying again only helps if the cause was fixed. "Try again" is in the Approved tab.', '');
  }
  if (late.length) {
    text.push('These were approved more than an hour ago and are still not live:', '');
    for (const s of late) text.push(`- "${s.title}"`);
    const reason = late.map((s) => s.publish.error).find(Boolean);
    text.push('', reason
      ? `Reason: ${reason}`
      : 'The GitHub job was started but has not reported back. It may have failed, or the upload to the CDN did.');
    text.push('', `GitHub runs: https://github.com/${env.GITHUB_REPO}/actions`);
    text.push('', 'It keeps trying on its own. You will not get another email about this problem.', '');
  }
  text.push(`Review page: ${env.PUBLIC_BASE}/admin`);
  const n = failed.length + late.length;
  return {
    to: env.ADMIN_EMAIL,
    subject: `Storefront: ${n} approved screensaver${n === 1 ? '' : 's'} not published`,
    text: text.join('\n'),
  };
}

export async function runPublish(env, now = Date.now()) {
  const waiting = await listWaiting(env);
  const summary = { published: 0, failed: 0, started: 0, late: 0, error: '' };
  const changed = new Set();
  const failed = [];
  let open = waiting;

  if (waiting.length) {
    const results = await readResults(env);
    open = [];
    for (const sub of waiting) {
      const r = results[sub.id];
      if (r?.ok) {
        sub.publish = { state: 'published', queuedAt: sub.publish.queuedAt, itemId: r.id, at: now };
        summary.published++;
        changed.add(sub);
      } else if (r && Date.parse(r.at) >= sub.publish.queuedAt) { // older: from before "Try again"
        sub.publish = { state: 'failed', queuedAt: sub.publish.queuedAt, error: r.error || 'Unknown problem.', at: now };
        summary.failed++;
        changed.add(sub);
        failed.push(sub);
      } else {
        open.push(sub);
      }
    }

    const due = open
      .filter((s) => s.publish.state === 'queued' || now - s.publish.sentAt >= RESEND_AFTER_MS)
      .slice(0, MAX_PER_RUN);
    if (due.length) {
      const items = [];
      for (const sub of due) items.push(await publishItem(env, sub, now));
      summary.error = await startWorkflow(env, items);
      if (summary.error) console.log(`Publishing: ${summary.error}`);
      for (const sub of due) {
        const { queuedAt } = sub.publish;
        const next = summary.error
          ? { state: 'queued', queuedAt, error: summary.error }
          : { state: 'sent', queuedAt, sentAt: now };
        if (JSON.stringify(next) !== JSON.stringify(sub.publish)) {
          sub.publish = next;
          changed.add(sub);
        }
      }
      if (!summary.error) summary.started = due.length;
    }
  }

  // Save before emailing, so an email problem can't lose a result.
  for (const sub of changed) await putSub(env, sub);

  const late = open.filter((s) => now - s.publish.queuedAt >= LATE_AFTER_MS);
  summary.late = late.length;
  const alerted = await env.SUBS.get(ALERT_KEY);
  if (!late.length && alerted) await env.SUBS.delete(ALERT_KEY); // solved: the next problem emails again
  const newlyLate = late.length && !alerted ? late : [];
  const canEmail = env.ADMIN_EMAIL && env.ADMIN_NOTIFY !== 'off';
  if (canEmail && (failed.length || newlyLate.length)) {
    const ok = await sendEmail(env, problemEmail(env, failed, newlyLate));
    if (ok && newlyLate.length) await env.SUBS.put(ALERT_KEY, String(now));
  }
  return summary;
}
