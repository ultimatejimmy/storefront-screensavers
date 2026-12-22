// The review page served at /admin (behind Cloudflare Access).
// Plain HTML + JS so it works on a phone with nothing to build.

export const ADMIN_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Storefront submissions</title>
<style>
  :root { color-scheme: light dark; --bg:#f6f7f9; --card:#fff; --ink:#15181d; --muted:#5f6b7a; --line:#dde2e8; --ok:#1a7f37; --bad:#c62828; --warn:#9a6700; --accent:#0a58ca; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0f1216; --card:#181c22; --ink:#e8ebef; --muted:#9aa6b5; --line:#2a313a; --accent:#6ea8fe; } }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.45 system-ui, sans-serif; background:var(--bg); color:var(--ink); }
  header { position:sticky; top:0; z-index:2; background:var(--card); border-bottom:1px solid var(--line); padding:.7rem 1rem; display:flex; gap:.6rem; align-items:center; flex-wrap:wrap; }
  header h1 { font-size:1.05rem; margin:0 auto 0 0; }
  .tabs button { border:1px solid var(--line); background:transparent; color:var(--ink); padding:.35rem .7rem; border-radius:999px; font:inherit; cursor:pointer; }
  .tabs button.on { background:var(--ink); color:var(--bg); }
  main { max-width:860px; margin:0 auto; padding:1rem; display:grid; gap:1rem; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:1rem; display:grid; grid-template-columns:180px 1fr; gap:1rem; }
  @media (max-width:560px) { .card { grid-template-columns:1fr; } .card img.main { max-width:240px; margin:0 auto; } }
  img.main { width:100%; aspect-ratio:3/4; object-fit:contain; background:repeating-conic-gradient(#ccc 0 25%, #fff 0 50%) 0 0/16px 16px; border-radius:8px; border:1px solid var(--line); cursor:zoom-in; }
  label { display:block; font-size:.78rem; color:var(--muted); margin:.45rem 0 .15rem; }
  input { width:100%; padding:.5rem .6rem; border:1px solid var(--line); border-radius:8px; background:var(--bg); color:var(--ink); font:inherit; }
  .cats { display:flex; flex-wrap:wrap; gap:.3rem; }
  /* Categories are toggle pills: the checkbox is hidden, the pill shows its state */
  .cats label { position:relative; margin:0; display:inline-flex; align-items:center; white-space:nowrap; font-size:.85rem; color:var(--ink); border:1px solid var(--line); border-radius:999px; padding:.3rem .75rem; cursor:pointer; user-select:none; }
  .cats input { position:absolute; opacity:0; width:1px; height:1px; margin:0; pointer-events:none; }
  .cats label:has(input:checked) { background:var(--ink); color:var(--bg); border-color:var(--ink); }
  .cats label:has(input:checked)::before { content:"✓ "; white-space:pre; }
  .cats label:has(input:focus-visible) { outline:2px solid var(--accent); outline-offset:2px; }
  .cats label:has(input:disabled) { cursor:default; opacity:.75; }
  .meta { font-size:.8rem; color:var(--muted); margin-top:.5rem; }
  .dup { margin-top:.5rem; padding:.5rem .6rem; border-radius:8px; background:rgba(154,103,0,.12); color:var(--warn); font-size:.85rem; }
  .actions { display:flex; gap:.5rem; flex-wrap:wrap; margin-top:.8rem; }
  .actions button { flex:1 1 auto; padding:.6rem .9rem; border-radius:8px; border:1px solid var(--line); background:transparent; color:var(--ink); font:inherit; font-weight:600; cursor:pointer; min-height:44px; }
  .actions .approve { background:var(--ok); border-color:var(--ok); color:#fff; }
  .actions .reject { color:var(--bad); border-color:var(--bad); }
  .actions button:disabled { opacity:.5; cursor:progress; }
  .reject-box { margin-top:.8rem; padding:.7rem; border:1px solid var(--bad); border-radius:8px; }
  .reject-box[hidden] { display:none; }
  .actions .reject-confirm { background:var(--bad); border-color:var(--bad); color:#fff; }
  .empty { text-align:center; color:var(--muted); padding:3rem 1rem; }
  .status { font-size:.85rem; font-weight:600; }
  .toast { position:fixed; left:50%; bottom:1rem; transform:translateX(-50%); background:var(--ink); color:var(--bg); padding:.6rem 1rem; border-radius:8px; opacity:0; transition:opacity .2s; pointer-events:none; }
  .toast.show { opacity:1; }
  .td-search { width:100%; }
  .td-results { display:grid; gap:.4rem; margin-top:.6rem; }
  .td-row { display:flex; gap:.7rem; align-items:center; padding:.45rem; border:1px solid var(--line); border-radius:8px; background:var(--card); cursor:pointer; text-align:left; font:inherit; color:var(--ink); width:100%; }
  .td-row:hover { border-color:var(--accent); }
  .td-row img, .td-pick img { width:48px; height:64px; object-fit:cover; border-radius:4px; background:#ccc; flex:none; }
  .td-pick img { width:120px; height:160px; }
  .td-row small, .td-pick small { color:var(--muted); display:block; }
  .td-pick { display:flex; gap:1rem; align-items:flex-start; }
  .td-warn { color:var(--bad); font-weight:600; margin:.6rem 0 .2rem; }
  .td-delete { background:var(--bad) !important; border-color:var(--bad) !important; color:#fff !important; }
  .td-delete:disabled { opacity:.4; cursor:not-allowed; }
  .td-past { font-size:.85rem; color:var(--muted); }
  .td-past li { margin:.3rem 0; }
  dialog { border:none; padding:0; background:transparent; max-width:95vw; max-height:95vh; }
  dialog img { max-width:95vw; max-height:95vh; display:block; }
  dialog::backdrop { background:rgba(0,0,0,.8); }
</style>
</head>
<body>
<header>
  <h1>Storefront submissions</h1>
  <div class="tabs" id="tabs">
    <button data-s="pending" class="on">Pending</button>
    <button data-s="approved">Approved</button>
    <button data-s="rejected">Rejected</button>
    <button data-s="unverified">Unconfirmed</button>
    <button data-s="takedown">Takedown</button>
  </div>
</header>
<main id="list"><div class="empty">Loading…</div></main>
<dialog id="zoom"><img alt=""></dialog>
<div class="toast" id="toast"></div>
<script>
(() => {
  let status = 'pending';
  let categories = [];
  let hashes = null;
  const list = document.getElementById('list');

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  const toast = (msg) => { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3500); };
  const when = (ms) => ms ? new Date(ms).toLocaleString() : '';

  async function api(path, opts) {
    const res = await fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}));
    const data = await res.json().catch(() => ({ ok: false, error: 'HTTP ' + res.status }));
    if (!res.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  // 512-bit difference hash, same as tools/generate_catalogs.py image_dhash:
  // horizontal gradients on a 17x16 grid, then vertical on 16x17, each an area
  // average (matches PIL's BOX resize). A bit is set only where a cell is over
  // MARGIN brighter than its neighbour, so flat or dark areas don't flip bits
  // on small decoder differences. Kept as 16 32-bit words.
  // A match needs at most MAX_DIFF differing bits, and no more than MAX_RATIO of
  // the set bits of the plainer image: near-blank images match each other easily.
  const GRID = 16, HEX_LEN = GRID * GRID * 2 / 4, MARGIN = 8, MAX_DIFF = 20, MAX_RATIO = 0.4;
  function lumaGrid(img, cols, rows) {
    const S = 32, W = cols * S, H = rows * S;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, 0, 0, W, H);
    const big = x.getImageData(0, 0, W, H).data;
    const g = new Float64Array(cols * rows);
    for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
      const s = (y * W + xx) * 4;
      g[((y / S) | 0) * cols + ((xx / S) | 0)] += 0.299 * big[s] + 0.587 * big[s + 1] + 0.114 * big[s + 2];
    }
    for (let i = 0; i < g.length; i++) g[i] = Math.round(g[i] / (S * S));
    return g;
  }
  function dhash(img) {
    const out = new Uint32Array(HEX_LEN / 8);
    let k = 0;
    const push = (bit) => { if (bit) out[k >> 5] |= (1 << (31 - (k & 31))) >>> 0; k++; };
    const h = lumaGrid(img, GRID + 1, GRID);
    for (let r = 0; r < GRID; r++) for (let col = 0; col < GRID; col++) push(h[r * (GRID + 1) + col] > h[r * (GRID + 1) + col + 1] + MARGIN);
    const v = lumaGrid(img, GRID, GRID + 1);
    for (let r = 0; r < GRID; r++) for (let col = 0; col < GRID; col++) push(v[r * GRID + col] > v[(r + 1) * GRID + col] + MARGIN);
    return out;
  }
  function words(hex) {
    const out = new Uint32Array(HEX_LEN / 8);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 8, i * 8 + 8), 16);
    return out;
  }
  function popcount(v) { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
  const ones = (w) => w.reduce((n, x) => n + popcount(x), 0);
  let hashWords = null;
  function closest(bits) {
    if (!hashes) return null;
    // Skip hashes in an older, shorter format until the catalog's hashes are regenerated
    if (!hashWords) hashWords = Object.entries(hashes).filter(([, hex]) => typeof hex === 'string' && hex.length === HEX_LEN).map(([id, hex]) => { const w = words(hex); return [id, w, ones(w)]; });
    const mine = ones(bits);
    let best = null;
    for (const [id, w, theirs] of hashWords) {
      const limit = Math.min(MAX_DIFF, MAX_RATIO * Math.min(mine, theirs));
      let n = 0;
      for (let i = 0; i < w.length && n <= limit; i++) n += popcount(bits[i] ^ w[i]);
      if (n <= limit && (!best || n < best.n)) best = { id, n };
    }
    return best;
  }

  // Where an approved submission is on its way to the catalog
  function publishStatus(it) {
    const p = it.publish;
    if (!p) return '';
    if (p.state === 'published') return ' · <span>Live as ' + esc(p.itemId) + '</span>';
    if (p.state === 'failed') return '<div style="color:var(--bad)">Not published: ' + esc(p.error) + '</div>' +
      (it.fileDeleted ? '' : '<div class="actions"><button class="retry">Try again</button></div>');
    const text = p.state === 'sent' ? 'Publishing now' : 'Goes out with the next batch (every 15 minutes)';
    return '<div style="color:var(--warn)">' + text + (p.error ? '. Last try: ' + esc(p.error) : '') + '</div>';
  }

  function card(it) {
    const editable = status === 'pending' || status === 'unverified';
    const cats = (it.category || '').split(',').map((s) => s.trim());
    const catBoxes = categories.map((c) => '<label><input type="checkbox" value="' + esc(c) + '"' + (cats.includes(c) ? ' checked' : '') + (editable ? '' : ' disabled') + '>' + esc(c) + '</label>').join('');
    const ro = editable ? '' : ' readonly';
    let tail = '';
    if (status === 'approved') tail = '<div class="status" style="color:var(--ok)">Approved ' + esc(when(it.decidedAt)) + (it.issueUrl ? ' · <a href="' + esc(it.issueUrl) + '" target="_blank" rel="noopener">GitHub issue</a>' : '') + publishStatus(it) + '</div>';
    if (status === 'rejected') tail = '<div class="status" style="color:var(--bad)">Rejected ' + esc(when(it.decidedAt)) + (it.reason ? ': ' + esc(it.reason) : '') + '</div>';
    if (status === 'unverified') tail = '<div class="status" style="color:var(--warn)">Email not confirmed yet. You can still approve or reject it, but the submitter will not be emailed. Removed automatically after 7 days.</div>';
    const reasonHint = status === 'unverified' ? 'Reason, for your records (unconfirmed submitters are not emailed)' : 'Reason, emailed to the submitter (optional)';
    const actions = editable
      ? '<div class="actions"><button class="approve">Approve</button><button class="save">Save edits</button><button class="reject">Reject…</button></div>' +
        '<div class="reject-box" hidden><label>' + reasonHint + '</label><input name="reason" maxlength="300" placeholder="e.g. Not safe for all ages, or already in the catalog">' +
        '<div class="actions"><button class="reject-confirm">Reject and delete</button><button class="reject-cancel">Cancel</button></div></div>'
      : '';
    const imgSrc = (status === 'approved' && it.fileDeleted) || status === 'rejected' ? '' : '/admin/api/image/' + it.id;
    return '<article class="card" data-id="' + it.id + '">' +
      '<div>' + (imgSrc ? '<img class="main" loading="lazy" alt="" src="' + imgSrc + '">' : '<div class="empty">Image removed</div>') + '<div class="dup" hidden></div></div>' +
      '<div>' +
        '<label>Title</label><input name="title" value="' + esc(it.title) + '"' + ro + '>' +
        '<label>Artist / credit</label><input name="author" value="' + esc(it.author) + '"' + ro + '>' +
        '<label>Artist link</label><input name="authorUrl" value="' + esc(it.authorUrl) + '"' + ro + ' placeholder="https://…">' +
        '<label>Categories</label><div class="cats">' + catBoxes + '</div>' +
        '<label>Tags</label><input name="tags" value="' + esc(it.tags) + '"' + ro + ' placeholder="comma, separated">' +
        '<div class="meta">' + esc(it.width) + ' × ' + esc(it.height) + ' px · ' + Math.round((it.size || 0) / 1024) + ' KB · ' + esc((it.ext || '').toUpperCase()) +
          ' · submitted ' + esc(when(it.createdAt)) + ' by ' + esc(it.emailHint) + '</div>' +
        tail + actions +
      '</div></article>';
  }

  function fields(el) {
    const v = (n) => el.querySelector('[name="' + n + '"]').value;
    const category = [...el.querySelectorAll('.cats input:checked')].map((c) => c.value).join(', ');
    return { title: v('title'), author: v('author'), authorUrl: v('authorUrl'), tags: v('tags'), category };
  }

  // ---- Takedown tab: permanently delete a published screensaver -----------
  let catalog = null;
  async function loadTakedown() {
    list.innerHTML = '<div class="empty">Loading the catalog…</div>';
    try {
      if (!catalog) catalog = (await api('/admin/api/catalog')).items;
      const past = (await api('/admin/api/takedowns')).items;
      list.innerHTML =
        '<article class="card" style="grid-template-columns:1fr"><div>' +
          '<label>Find the screensaver to remove (title, ID or artist)</label>' +
          '<input class="td-search" placeholder="Start typing…" autocomplete="off">' +
          '<div class="td-results"></div><div class="td-selected"></div>' +
        '</div></article>' +
        '<article class="card" style="grid-template-columns:1fr"><div><label>Past takedowns</label>' +
          (past.length ? '<ul class="td-past">' + past.map((t) => '<li><b>' + esc(t.title) + '</b> (' + esc(t.id) + '), ' + esc(when(t.at)) +
            (t.reason ? ': ' + esc(t.reason) : '') + (t.issueUrl ? ' · <a href="' + esc(t.issueUrl) + '" target="_blank" rel="noopener">GitHub issue</a>' : '') +
            (t.issueError ? ' · <span style="color:var(--bad)">GitHub issue failed; add the ID to blocked.json by hand</span>' : '') + '</li>').join('') + '</ul>'
            : '<div class="td-past">None yet.</div>') +
        '</div></article>';
      const search = list.querySelector('.td-search');
      const results = list.querySelector('.td-results');
      const selected = list.querySelector('.td-selected');
      const thumb = (id) => '/admin/api/public-thumb/' + encodeURIComponent(id);
      search.addEventListener('input', () => {
        const q = search.value.trim().toLowerCase();
        selected.innerHTML = '';
        if (q.length < 2) { results.innerHTML = ''; return; }
        const hits = catalog.filter((x) => !x.blocked && (x.id.toLowerCase().includes(q) || (x.title || '').toLowerCase().includes(q) || (x.author || '').toLowerCase().includes(q))).slice(0, 20);
        results.innerHTML = hits.length ? hits.map((x) => '<button class="td-row" data-id="' + esc(x.id) + '"><img loading="lazy" alt="" src="' + thumb(x.id) + '"><span><b>' + esc(x.title) + '</b><small>' + esc(x.id) + (x.author ? ' · ' + esc(x.author) : '') + '</small></span></button>').join('') : '<div class="td-past">No match.</div>';
      });
      results.addEventListener('click', (e) => {
        const row = e.target.closest('.td-row'); if (!row) return;
        const it = catalog.find((x) => x.id === row.dataset.id);
        results.innerHTML = '';
        selected.innerHTML =
          '<div class="td-pick"><img alt="" src="' + thumb(it.id) + '"><div><b>' + esc(it.title) + '</b><small>ID: ' + esc(it.id) + (it.author ? ' · ' + esc(it.author) : '') + '</small>' +
          '<label>Reason (kept in blocked.json and the GitHub issue; public)</label><input class="td-reason" maxlength="300" placeholder="e.g. DMCA notice from the rights holder, 2026-12-20">' +
          '<div class="td-warn">This permanently deletes the image from the CDN and the repo, and removes it from every catalog.</div>' +
          '<label>Type the ID <b>' + esc(it.id) + '</b> to confirm</label><input class="td-confirm" autocomplete="off">' +
          '<div class="actions"><button class="td-delete" disabled>Delete permanently</button><button class="td-cancel">Cancel</button></div></div></div>';
        const confirmBox = selected.querySelector('.td-confirm');
        const del = selected.querySelector('.td-delete');
        confirmBox.addEventListener('input', () => { del.disabled = confirmBox.value.trim() !== it.id; });
        selected.querySelector('.td-cancel').addEventListener('click', () => { selected.innerHTML = ''; search.focus(); });
        del.addEventListener('click', async () => {
          del.disabled = true; del.textContent = 'Deleting…';
          try {
            const r = await api('/admin/api/takedown', { method: 'POST', body: JSON.stringify({ id: it.id, confirm: confirmBox.value.trim(), reason: selected.querySelector('.td-reason').value }) });
            it.blocked = true;
            toast('Deleted ' + r.record.files.length + ' file(s) from the CDN. The catalogs update within about 15 minutes.');
            loadTakedown();
          } catch (err) {
            toast(err.message);
            del.textContent = 'Delete permanently'; del.disabled = false;
          }
        });
      });
      search.focus();
    } catch (e) {
      list.innerHTML = '<div class="empty">Could not load: ' + esc(e.message) + '</div>';
    }
  }

  async function load() {
    if (status === 'takedown') return loadTakedown();
    list.innerHTML = '<div class="empty">Loading…</div>';
    try {
      const data = await api('/admin/api/queue?status=' + status);
      categories = data.categories || [];
      if (!data.items.length) { list.innerHTML = '<div class="empty">Nothing here.</div>'; return; }
      const items = (status === 'pending' || status === 'unverified') ? data.items : data.items.slice().reverse();
      list.innerHTML = items.map(card).join('');
      if (status === 'pending' || status === 'unverified') checkDuplicates();
    } catch (e) {
      list.innerHTML = '<div class="empty">Could not load: ' + esc(e.message) + '</div>';
    }
  }

  async function checkDuplicates() {
    if (!hashes) { try { hashes = await (await fetch('/admin/api/hashes')).json(); } catch { hashes = {}; } }
    list.querySelectorAll('.card').forEach((el) => {
      const img = el.querySelector('img.main');
      if (!img) return;
      const run = () => {
        const hit = closest(dhash(img));
        if (!hit) return;
        const box = el.querySelector('.dup');
        box.hidden = false;
        box.textContent = 'Possible duplicate: looks like "' + hit.id + '", which is already in the catalog.';
      };
      if (img.complete && img.naturalWidth) run(); else img.addEventListener('load', run, { once: true });
    });
  }

  list.addEventListener('click', async (e) => {
    const el = e.target.closest('.card');
    if (!el) return;
    const id = el.dataset.id;
    if (e.target.matches('img.main')) {
      const d = document.getElementById('zoom'); d.querySelector('img').src = e.target.src; d.showModal(); return;
    }
    const btn = e.target.closest('button');
    if (!btn) return;
    const rejectBox = el.querySelector('.reject-box');
    if (btn.classList.contains('reject')) {
      rejectBox.hidden = false;
      rejectBox.querySelector('input').focus();
      return;
    }
    if (btn.classList.contains('reject-cancel')) {
      rejectBox.hidden = true;
      return;
    }
    const buttons = el.querySelectorAll('.actions button');
    buttons.forEach((b) => b.disabled = true);
    try {
      if (btn.classList.contains('save') || btn.classList.contains('approve')) {
        await api('/admin/api/sub/' + id, { method: 'PATCH', body: JSON.stringify(fields(el)) });
      }
      if (btn.classList.contains('retry')) {
        await api('/admin/api/sub/' + id + '/retry', { method: 'POST' });
        toast('It goes out with the next batch.'); load(); return;
      }
      if (btn.classList.contains('save')) { toast('Saved'); }
      if (btn.classList.contains('approve')) {
        await api('/admin/api/sub/' + id + '/approve', { method: 'POST' });
        el.remove(); toast('Approved. It goes live with the next batch, usually within half an hour.');
      }
      if (btn.classList.contains('reject-confirm')) {
        const reason = rejectBox.querySelector('input').value;
        await api('/admin/api/sub/' + id + '/reject', { method: 'POST', body: JSON.stringify({ reason }) });
        el.remove(); toast('Rejected and deleted.');
      }
      if (!list.querySelector('.card')) list.innerHTML = '<div class="empty">Nothing here.</div>';
    } catch (err) {
      toast(err.message);
    } finally {
      buttons.forEach((b) => b.disabled = false);
    }
  });

  document.getElementById('zoom').addEventListener('click', (e) => e.currentTarget.close());
  document.getElementById('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
    status = b.dataset.s; load();
  });
  load();
})();
</script>
</body>
</html>`;
