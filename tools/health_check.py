#!/usr/bin/env python3
"""
tools/health_check.py

Checks that the catalogs and a sample of screensaver images load from every
host (GitHub Pages, raw GitHub and, once it is live, the CDN). Writes a
Markdown report and exits 1 if anything failed, so the monthly workflow can
open an issue that reaches you by email.

  python tools/health_check.py [--sample 20] [--report health_report.md]
"""

import os
import sys
import json
import random
import argparse
import urllib.request
import urllib.error

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))
import generate_catalogs as gc  # noqa: E402

PAGES_BASE = "https://ultimatejimmy.github.io/storefront-screensavers"
RAW_BASE = "https://raw.githubusercontent.com/ultimatejimmy/storefront-screensavers/main"
CATALOGS = ["screensavers.unified.lite.json", "collections.lite.json"]
USER_AGENT = "Storefront-Health-Check/1.0"


def catalog_hosts():
    with open(gc.HOSTING_JSON, encoding="utf-8") as f:
        cfg = json.load(f)
    hosts = {"GitHub Pages": PAGES_BASE, "raw GitHub": RAW_BASE}
    if cfg.get("useCdn") and cfg.get("cdnBaseUrl"):
        hosts["CDN"] = cfg["cdnBaseUrl"].rstrip("/")
    return hosts


def image_hosts():
    with open(gc.HOSTING_JSON, encoding="utf-8") as f:
        cfg = json.load(f)
    hosts = {"raw GitHub": gc.GITHUB_IMG_BASE}
    if cfg.get("useCdn") and cfg.get("cdnBaseUrl"):
        hosts["CDN"] = cfg["cdnBaseUrl"].rstrip("/") + "/images"
    return hosts


def fetch(url, method="GET", timeout=20):
    req = urllib.request.Request(url, method=method, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read() if method == "GET" else b""
            return resp.status, body, ""
    except urllib.error.HTTPError as e:
        return e.code, b"", str(e)
    except Exception as e:  # DNS, TLS, timeouts
        return 0, b"", str(e)


def check_catalog(url):
    status, body, err = fetch(url)
    if status != 200:
        return f"HTTP {status or 'error'} {err}".strip()
    try:
        data = json.loads(body.decode("utf-8"))
    except ValueError:
        return "not valid JSON"
    items = data.get("collections") if isinstance(data, dict) else data
    if not items:
        return "empty"
    return None


def sample_images(n, seed=None):
    with open(gc.SRC_JSON, encoding="utf-8") as f:
        catalog = json.load(f)
    live = [x for x in catalog if x.get("id") and not x.get("blocked")]
    rng = random.Random(seed)
    picks = rng.sample(live, min(n, len(live)))
    out = []
    for it in picks:
        ext = "png" if str(it.get("fullUrl", "")).lower().endswith(".png") else "jpg"
        out.append((it["id"], ext))
    return out


def run(sample=20, seed=None):
    failures = []
    lines = ["## Storefront health check", ""]
    for host, base in catalog_hosts().items():
        for name in CATALOGS:
            problem = check_catalog(f"{base}/{name}")
            mark = "✅" if not problem else "❌"
            lines.append(f"- {mark} {host}: `{name}`" + (f" ({problem})" if problem else ""))
            if problem:
                failures.append(f"{host} {name}: {problem}")
    images = sample_images(sample, seed)
    for host, base in image_hosts().items():
        bad = []
        for item_id, ext in images:
            for path in (f"{item_id}.{ext}", f"thumbnails/{item_id}.{ext}"):
                status, _, err = fetch(f"{base}/{path}", method="HEAD")
                if status != 200:
                    bad.append(f"`{path}` (HTTP {status or 'error'})")
        ok = len(images) * 2 - len(bad)
        lines.append(f"- {'✅' if not bad else '❌'} {host} images: {ok}/{len(images) * 2} loaded")
        for b in bad[:10]:
            lines.append(f"  - {b}")
        if bad:
            failures.append(f"{host}: {len(bad)} image(s) failed")
    lines.append("")
    lines.append("All good." if not failures else f"**{len(failures)} problem(s).**")
    return failures, "\n".join(lines)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sample", type=int, default=20)
    ap.add_argument("--report", default="health_report.md")
    args = ap.parse_args()
    failures, report = run(args.sample)
    with open(args.report, "w", encoding="utf-8") as f:
        f.write(report + "\n")
    sys.stdout.buffer.write((report + "\n").encode("utf-8"))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
