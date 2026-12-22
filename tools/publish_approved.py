#!/usr/bin/env python3
"""
tools/publish_approved.py

Adds every screensaver approved on the review page to the catalog in one go.
Run by the "Publish Approved Screensavers" workflow, which the submissions
Worker starts at most once every 15 minutes, when something is waiting.

Input: a JSON list of approved submissions (see publishItem in
submissions-worker/src/index.js), each with a signed link to its image.

Results go into published-submissions.json, which reaches the CDN bucket with
the other catalogs. The Worker reads it there, so "published" means live:

  { "<submission id>": { "ok": true, "id": "<catalog id>", "at": "..." },
    "<submission id>": { "ok": false, "error": "...", "at": "..." } }

  - Running twice with the same input is harmless: finished submissions are skipped.
  - A bad image is recorded and skipped; the others still publish.
  - A download problem that may pass is not recorded; the Worker sends that
    submission again on its next check.

  python tools/publish_approved.py --items-file items.json --commit-message-file msg.txt
"""

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from io import BytesIO

import requests
from PIL import Image, ImageOps

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))

from process_change_suggestion import composite_over_checkerboard, fit_transparent  # noqa: E402

RESULTS_FILE = "published-submissions.json"
KEEP_RESULTS_DAYS = 60  # longer than the Worker keeps decided submissions (30 days)
DEFAULT_FILE_BASE = "https://storefront-submit.jimmypautz.com/files/"
RAW_BASE = "https://raw.githubusercontent.com/ultimatejimmy/storefront-screensavers/main/"

SUB_ID_RE = re.compile(r"^[0-9a-f]{16}$")
ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP", "MPO"}
MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024
MIN_SIDE, MAX_SIDE = 200, 12000
FULL_SIZE = (1860, 2480)
THUMB_SIZE = (180, 240)


class BadImage(Exception):
    """This image can never be published as it is; trying again won't help."""


class TryLater(Exception):
    """A problem that may pass, such as a network error."""


def read_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def split_list(value):
    out = []
    for part in str(value or "").split(","):
        part = part.strip()
        if part and part.lower() not in (x.lower() for x in out):
            out.append(part)
    return out


def download(url, file_base, attempts=3):
    # Only the Worker's own signed links: never fetch an arbitrary address.
    if not url.startswith(file_base):
        raise BadImage("The image link does not point to the submissions service.")
    problem = ""
    for attempt in range(attempts):
        if attempt:
            time.sleep(2 * attempt)
        try:
            res = requests.get(url, timeout=60, allow_redirects=False,
                               headers={"User-Agent": "Storefront-Publisher/1.0"})
        except requests.RequestException as e:
            problem = type(e).__name__  # not str(e): it would print the signed link
            continue
        if res.status_code == 404:
            raise BadImage("The image file is no longer in the submissions storage.")
        if res.status_code != 200:
            problem = f"HTTP {res.status_code}"
            continue
        if len(res.content) > MAX_DOWNLOAD_BYTES:
            raise BadImage("The image is larger than 25 MB.")
        return res.content
    raise TryLater(f"Could not download the image ({problem}).")


def decode(data):
    try:
        with Image.open(BytesIO(data)) as probe:
            fmt, size = probe.format, probe.size
        if fmt not in ALLOWED_FORMATS:
            raise BadImage(f"Unsupported image format {fmt}: only JPG, PNG and WebP work.")
        if min(size) < MIN_SIDE:
            raise BadImage(f"The image is too small ({size[0]} x {size[1]} px; the minimum is {MIN_SIDE} px per side).")
        if max(size) > MAX_SIDE:
            raise BadImage(f"The image is too large ({size[0]} x {size[1]} px; the maximum is {MAX_SIDE} px per side).")
        img = Image.open(BytesIO(data))
        img.load()
        return ImageOps.exif_transpose(img)
    except BadImage:
        raise
    except Image.DecompressionBombError:
        raise BadImage("The image has too many pixels to process.")
    except Exception as e:
        raise BadImage(f"The image file is damaged and can't be read ({type(e).__name__}).")


def is_transparent(img, category, tags):
    if "transparent" in f"{category},{tags}".lower():
        return True
    if "A" in img.getbands() or "transparency" in img.info:
        return img.convert("RGBA").getchannel("A").getextrema()[0] < 250
    return False


def save_images(img, item_id, transparent, root):
    """Writes the full image and thumbnails, as process-submission.yml does. Returns catalog URLs."""
    ext = "png" if transparent else "jpg"
    full, thumb = f"images/{item_id}.{ext}", f"images/thumbnails/{item_id}.{ext}"
    plugin = f"images/thumbnails/plugin/{item_id}.png"
    for d in ("images/thumbnails", "images/thumbnails/plugin"):
        os.makedirs(os.path.join(root, d), exist_ok=True)
    out = lambda rel: os.path.join(root, *rel.split("/"))
    urls = {"thumbnailUrl": RAW_BASE + thumb, "fullUrl": RAW_BASE + full}
    if transparent:
        rgba = img.convert("RGBA")
        master = rgba if rgba.size == FULL_SIZE else fit_transparent(rgba, *FULL_SIZE)
        master.save(out(full), "PNG")
        fit_transparent(master, *THUMB_SIZE).save(out(thumb), "PNG", optimize=True)
        composite_over_checkerboard(master, *THUMB_SIZE).save(out(plugin), "PNG", optimize=True)
        urls["pluginThumbnailUrl"] = RAW_BASE + plugin
    else:
        rgb = img.convert("RGB")
        master = rgb if rgb.size == FULL_SIZE else ImageOps.fit(rgb, FULL_SIZE, Image.Resampling.LANCZOS)
        master.save(out(full), "JPEG", quality=92)
        ImageOps.fit(master, THUMB_SIZE, Image.Resampling.LANCZOS).save(out(thumb), "JPEG", quality=82, optimize=True)
    return urls


def unique_id(title, sub_id, used):
    base = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-") or f"screensaver-{sub_id[:8]}"
    item_id, n = base, 2
    while item_id in used:
        item_id, n = f"{base}-{n}", n + 1
    return item_id


def catalog_entry(item, item_id, urls, transparent, today):
    cats = split_list(item.get("category")) or ["General"]
    tags = split_list(item.get("tags"))
    if transparent:
        for values, name in ((cats, "Transparent"), (tags, "transparent")):
            if name.lower() not in (v.lower() for v in values):
                values.append(name)
    entry = {
        "id": item_id,
        "title": item["title"],
        "author": item.get("author") or "Community",
        "category": cats if len(cats) > 1 else cats[0],
        "compatibility": ["Kindle", "Kobo", "Boox"],
        **urls,
        "downloads": 0,
        "likes": 0,
        "tags": tags,
        "dateAdded": today,
    }
    if item.get("authorUrl"):
        entry["authorUrl"] = item["authorUrl"]
    return entry


def rebuild_catalogs(root):
    from catalog_studio import rebuild_credits_file
    from generate_catalogs import generate_catalogs
    if not generate_catalogs(fetch_remote=False):
        raise RuntimeError("Rebuilding the catalogs failed.")
    rebuild_credits_file(read_json(os.path.join(root, "screensavers.json"), []))


def publish(items, root=REPO_ROOT, file_base=DEFAULT_FILE_BASE, rebuild=rebuild_catalogs, now=None):
    """Returns {"published": [(sub id, catalog id)], "failed": [(sub id, reason)], "later": [...]}."""
    now = now or datetime.now(timezone.utc)
    stamp = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    catalog_path = os.path.join(root, "screensavers.json")
    results_path = os.path.join(root, RESULTS_FILE)
    catalog = read_json(catalog_path, None)
    if not isinstance(catalog, list):
        raise RuntimeError("screensavers.json is missing or not a list.")
    results = read_json(results_path, {})
    blocked = read_json(os.path.join(root, "blocked.json"), {})
    used = {x.get("id") for x in catalog} | set(blocked.get("ids") or [])

    out = {"published": [], "failed": [], "later": []}
    for item in items:
        sub_id = str(item.get("id") or "")
        if not SUB_ID_RE.match(sub_id) or not item.get("title"):
            raise ValueError("Each item needs a submission id and a title.")
        if results.get(sub_id, {}).get("ok"):
            print(f"{sub_id}: already published")
            continue
        try:
            img = decode(download(str(item.get("image") or ""), file_base))
            transparent = is_transparent(img, item.get("category") or "", item.get("tags") or "")
            item_id = unique_id(item["title"], sub_id, used)
            urls = save_images(img, item_id, transparent, root)
        except BadImage as e:
            results[sub_id] = {"ok": False, "error": str(e), "at": stamp}
            out["failed"].append((sub_id, str(e)))
            continue
        except TryLater as e:
            out["later"].append((sub_id, str(e)))
            continue
        used.add(item_id)
        catalog.append(catalog_entry(item, item_id, urls, transparent, now.strftime("%Y-%m-%d")))
        results[sub_id] = {"ok": True, "id": item_id, "at": stamp}
        out["published"].append((sub_id, item_id))

    if out["published"]:
        with open(catalog_path, "w", encoding="utf-8", newline="\n") as f:
            json.dump(catalog, f, indent=2, ensure_ascii=False)
            f.write("\n")
        rebuild(root)
    if out["published"] or out["failed"]:
        oldest = (now - timedelta(days=KEEP_RESULTS_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
        results = {k: v for k, v in results.items() if v.get("at", "") >= oldest}
        with open(results_path, "w", encoding="utf-8", newline="\n") as f:
            json.dump(results, f, indent=1, sort_keys=True)
            f.write("\n")
    return out


def commit_message(out):
    ids = [item_id for _, item_id in out["published"]]
    if len(ids) == 1:
        return f"Add screensaver {ids[0]} from the review page\n"
    if ids:
        return f"Add {len(ids)} screensavers from the review page\n\n" + "\n".join(f"- {i}" for i in ids) + "\n"
    return "Record screensavers that could not be published\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--items-file", required=True)
    ap.add_argument("--commit-message-file", required=True)
    args = ap.parse_args()
    with open(args.items_file, encoding="utf-8") as f:
        items = json.load(f)
    if not isinstance(items, list):
        print("The items file must hold a JSON list.", file=sys.stderr)
        return 1
    out = publish(items, file_base=os.environ.get("SUBMISSION_FILE_BASE") or DEFAULT_FILE_BASE)
    with open(args.commit_message_file, "w", encoding="utf-8", newline="\n") as f:
        f.write(commit_message(out))
    for sub_id, item_id in out["published"]:
        print(f"{sub_id}: added as {item_id}")
    for sub_id, reason in out["failed"]:
        print(f"::warning::{sub_id} can't be published: {reason}")
    for sub_id, reason in out["later"]:
        print(f"::warning::{sub_id} will be tried again: {reason}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
