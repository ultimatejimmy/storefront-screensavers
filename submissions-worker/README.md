# Storefront submissions Worker

A Cloudflare Worker that takes screensaver submissions without a GitHub account:

1. The gallery's Submit form uploads the cropped image(s) here, with an email address and a Cloudflare Turnstile anti-spam check.
2. The submitter gets a confirmation link by email. Unconfirmed submissions are deleted after 24 hours.
3. Confirmed submissions wait in a **private** R2 bucket. Nothing is public yet.
4. You review them at `https://storefront-submit.jimmypautz.com/admin` (phone-friendly, behind Cloudflare Access) or in Catalog Studio's **Pending** tab.
5. **Approve** puts it in the publishing queue and emails the submitter. Every 15 minutes, everything approved is published together (see [Publishing](#publishing)).
   **Reject** deletes the image and emails the reason.
6. Records, including email addresses, are deleted 30 days after a decision. On Mondays a digest email lists anything waiting.

If the Worker can't be reached, the gallery form falls back to the old GitHub-issue route on its own.

## Publishing

Every 15 minutes the Worker (`src/publish.js`) checks for approved submissions. If there are any:
1. It starts one run of the *Publish Approved Screensavers* workflow, which adds them all, rebuilds the catalog once and makes one commit (`tools/publish_approved.py`). No issues or pull requests are involved.
2. *Publish to R2* and *Deploy Gallery Site* run once after it.
3. The workflow records each result in `published-submissions.json`. The Worker reads that file from the CDN bucket, so a screensaver only counts as published once it is live.

The review page's **Approved** tab shows where each one is. `ADMIN_EMAIL` gets an email when:
- **An image can't be published** (damaged, for example): one email with the reason. The rest of the batch still goes out. **Try again** in the Approved tab puts it back in the queue.
- **Something is still not live an hour after approval** (expired GitHub token, an outage): one email with the reason. It keeps trying on its own: every 15 minutes if the workflow couldn't be started, every 30 if it started but didn't report back.

`ADMIN_NOTIFY = "off"` turns these emails off too.

## Local testing (no Cloudflare account needed)

```powershell
cd submissions-worker
npm install
copy .dev.vars.example .dev.vars
npm run dev                      # Worker on http://localhost:8787 (wrangler.dev.toml)
```

In a second terminal, serve the gallery from the repo root and open it with the local Worker:

```powershell
python -m http.server 8090 --bind 127.0.0.1
```

Then open `http://localhost:8090/?submitApi=http://localhost:8787#submit`. The confirmation link is printed in the Worker's output, and the review page is at `http://localhost:8787/admin`. For Studio's Pending tab, start Studio with `STOREFRONT_SUBMIT_URL=http://127.0.0.1:8787` (`localhost` is slow on Windows: it tries IPv6 first).

Unit tests: `npm test` (uses Node's built-in test runner, no Cloudflare needed).

Two things only work this way locally:
- **Admin sign-in is skipped** only when `DEV_MODE=true` *and* `ACCESS_AUD` is empty, which is what `.dev.vars` sets. Production always has `ACCESS_AUD` set, so the bypass can't happen there.
- **The Turnstile check uses Cloudflare's published test keys**, which always pass.

## Going live (needs your Cloudflare and GitHub logins)

Work through these in order. Each step has a check.

### 1. Buckets
1. Cloudflare dashboard → R2 → create bucket **`storefront-screensavers`**. Under Settings → Custom Domains, connect **`storefront-cdn.jimmypautz.com`**. This is the public image and catalog host.
2. Create bucket **`storefront-submissions`**. Leave it with **no** public access and **no** custom domain.

### 2. Publish images to R2 (screensavers repo)
1. Storage & databases → R2 → Overview → **Account Details** → **Manage** next to *API Tokens*. Then **Create API token** → **Account API token**, with **Object Read & Write** on `storefront-screensavers` only. Copy the Access Key ID and Secret Access Key right away; they're shown once. The Account ID is on the same Overview page. If there's no API Tokens link, R2 isn't switched on yet (it needs the free plan purchased first).
2. GitHub → storefront-screensavers → Settings → Secrets and variables → Actions:
   - Secrets: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
3. Actions → **Publish to R2** → Run workflow. The first run uploads about 830 MB.
4. Check: `https://storefront-cdn.jimmypautz.com/screensavers.unified.lite.json` and `https://storefront-cdn.jimmypautz.com/images/thumbnails/foggy-forest-pines.jpg` both load.

### 3. CDN settings (zone jimmypautz.com)
1. **Caching** → Cache Rules → new rule: hostname equals `storefront-cdn.jimmypautz.com` → *Eligible for cache*. (Images are cached by default, but JSON isn't.)
2. *(Optional)* Rate limit, in the **jimmypautz.com** domain: **Security → Security rules → Create rule → Rate limiting rules**. The free plan can only match the URL path (not the hostname), so the closest rule is URI Path starts with `/images/`, characteristic IP, 600 requests per 10 seconds, Block. That rule applies to every site on the domain with an `/images/` path. With the cache rule above, repeat requests are served from cache and cost nothing, so this can be skipped; the billing notification below is the real backstop.
3. **Billing** → turn on usage notifications for R2.

### 4. Switch the catalog to the CDN (screensavers repo)
1. In `tools/hosting.json`, set `"useCdn": true`. Then run `python tools/generate_catalogs.py --no-remote` (or a Studio Sync) and commit.
2. Check: `screensavers.json` now has `https://storefront-cdn.jimmypautz.com/images/...` URLs, and the gallery loads images from the CDN.
3. To roll back, set `useCdn` to `false` and rebuild. GitHub keeps every file either way.

### 5. Smaller Pages site (screensavers repo)
1. Settings → Pages → Build and deployment → Source: **GitHub Actions**.
2. Settings → Secrets and variables → Actions → Variables: `PAGES_FROM_ACTIONS` = `true`.
3. Actions → **Deploy Gallery Site** → Run workflow.
4. Check: the gallery works, and `https://ultimatejimmy.github.io/storefront-screensavers/collections.lite.json` loads.

### 6. Submissions Worker
Run these in `submissions-worker/` after `npm install`:

1. `npx wrangler login`
2. `npx wrangler kv namespace create SUBS`. Copy the printed id into `wrangler.toml` (`REPLACE_WITH_KV_NAMESPACE_ID`).
3. **Turnstile**: dashboard → Turnstile → add a widget for hostnames `ultimatejimmy.github.io` and `storefront-cdn.jimmypautz.com`, mode *Managed*. Put the site key in `wrangler.toml` (`TURNSTILE_SITE_KEY`), then run `npx wrangler secret put TURNSTILE_SECRET`.
4. **Email** (Brevo; SendGrid or Resend also work via `SENDGRID_API_KEY` / `RESEND_API_KEY`):
   1. In Brevo, allow the sender in `MAIL_FROM` (`storefront@jimmypautz.com`): **Senders, Domains & Dedicated IPs → Domains** → authenticate `jimmypautz.com` (add its DNS records in Cloudflare, proxy off), or change `MAIL_FROM` to a sender already verified there.
   2. **SMTP & API → API Keys → Generate a new API key**, then run `npx wrangler secret put BREVO_API_KEY`.
   3. If Brevo's **Authorised IPs** protection is on (Security settings), API calls from Cloudflare's changing addresses get blocked; deactivate IP blocking for this to work.
5. **GitHub token**: github.com → Settings → Developer settings → Fine-grained tokens. Create one limited to `ultimatejimmy/storefront-screensavers` with **Actions: Read and write** (starts the publish workflow) and **Issues: Read and write** (takedowns), and nothing else. Run `npx wrangler secret put GITHUB_TOKEN`. Note the expiry date in your calendar: when it expires, nothing is lost: approved screensavers wait, and you get an email after an hour.
6. Two random secrets. Run `openssl rand -hex 32` twice and paste each:
   - `npx wrangler secret put FILE_SIGNING_SECRET`
   - `npx wrangler secret put EMAIL_HASH_SALT`
7. `npx wrangler secret put ADMIN_EMAIL`: where the Monday digest and publishing problems go.
8. **Access** (Zero Trust → Access → Applications → Self-hosted):
   1. Domain `storefront-submit.jimmypautz.com`, path `admin*`.
   2. Policy: *Allow*, Include → Emails → your address.
   3. Copy the application's **AUD tag** into `wrangler.toml` (`ACCESS_AUD`).
   4. Copy your team domain (`<team>.cloudflareaccess.com`) into `ACCESS_TEAM_DOMAIN`.
9. **Studio access**:
   1. Zero Trust → Access → Service Auth → create a service token.
   2. Add a second policy to the same application: *Service Auth*, Include → Service Token → that token.
   3. On your PC, run:
      ```powershell
      setx CF_ACCESS_CLIENT_ID "<client id>"
      ```
      ```powershell
      setx CF_ACCESS_CLIENT_SECRET "<client secret>"
      ```
   4. Restart Studio.
10. `npx wrangler deploy`
11. Check:
    - `https://storefront-submit.jimmypautz.com/api/health` returns `{"ok":true}`.
    - The gallery's Submit tab shows the email field.
    - A test submission emails you a link.
    - It appears at `/admin` and in Studio's Pending tab.
    - After approving it, the Approved tab says "Live as ..." within about half an hour, and the screensaver appears in the catalog.

### 7. Plugin release (storefront.koplugin, branch `storefront-cdn-mirrors`)
Release this only after step 4, so devices find the CDN serving.
- Older plugin versions keep working throughout: they use GitHub Pages and raw GitHub, which keep everything.

## Takedowns (DMCA or similar)

On the review page, open the **Takedown** tab:
1. Search for the screensaver by title, ID or artist and pick it.
2. Enter a reason. It's public: it goes into `blocked.json` and the GitHub issue.
3. Type the ID to confirm, then click **Delete permanently**.

What happens:
- **Immediately:** the image and its thumbnails are deleted from the CDN bucket.
- **Within about 15 minutes:** a `takedown` issue is opened. The *Process Takedown* workflow then:
  - adds the ID to `blocked.json`,
  - deletes the files from `images/`,
  - rebuilds the covers, catalogs and CREDITS.md,
  - commits, then comments on and closes the issue.

  The item then disappears from the gallery, the plugin and collections. Devices that already downloaded it keep their copy.
- **Cached copies:** Cloudflare may keep a cached copy of the image for up to a day. To clear it at once, add a Cloudflare API token with **Zone → Cache Purge** for jimmypautz.com (`npx wrangler secret put CF_PURGE_TOKEN`), and set `CF_ZONE_ID` in `wrangler.toml` `[vars]` to the zone ID shown on the domain's Overview page.
- **Git history:** older commits still contain the file. Removing it from history needs GitHub support or a history rewrite.

If the GitHub step fails (for example, an expired token), the review page says so. The files are already off the CDN; add the ID to `blocked.json` by hand.

## Files
| File | What it is |
|---|---|
| `src/index.js` | Routes: submit, verify, signed file links, admin API, cron |
| `src/publish.js` | The 15-minute check: starts the publish workflow, reads results, emails problems |
| `src/lib.js` | Validation, image sniffing, Turnstile, Access token checks, email, storage |
| `src/admin_page.js` | The `/admin` review page |
| `wrangler.toml` | Production config (no secrets) |
| `wrangler.dev.toml`, `.dev.vars.example` | Local testing |
| `test/worker.test.js` | Unit tests (`npm test`) |
