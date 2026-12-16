#!/usr/bin/env python3
"""
tools/sync_readerbackdrop.py

Syncs ReaderBackdrop's catalog through its Open API, under the terms ReaderBackdrop
approved for Storefront (Hendrik, 2026-12):

  * Allowlisted client: every request sends USER_AGENT below (prefix-matched).
  * Daily incremental sync (default): read the newest-first listing from the top and
    stop at the first image we already have. Page 1 is revalidated with its ETag,
    so a quiet day costs one request that usually answers 304.
  * Weekly full pass (--full): page through the whole catalog, a few seconds apart,
    and drop anything no longer returned (deleted, retagged NSFW). Titles and tags
    are refreshed. The one-time backfill is a full pass on an empty catalog.
  * Never rehost: images and thumbnails are shown from the URLs the API returns.
    A thumbnailUrl equal to imageUrl means "no thumbnail yet" and is not kept.
  * Download counts: ReaderBackdrop's count is kept as first seen. Storefront adds
    its own downloads when building the feed (generate_catalogs.py).
  * Limits: 30 requests a minute, 300 an hour. On 429 the sync waits Retry-After
    once, then stops without writing.

A failed or suspicious run never replaces the saved catalog.

Writes:
  - readerbackdrop.json        full metadata, newest first
  - readerbackdrop.lite.json   feed items for KOReader (merged by generate_catalogs.py)
  - readerbackdrop.state.json  page-1 ETag and run timestamps
"""

import os
import sys
import json
import time
import argparse
import urllib.request
import urllib.error
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional, Tuple

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_FULL_JSON = os.path.join(REPO_ROOT, "readerbackdrop.json")
OUT_LITE_JSON = os.path.join(REPO_ROOT, "readerbackdrop.lite.json")
STATE_JSON = os.path.join(REPO_ROOT, "readerbackdrop.state.json")

API_IMAGES_URL = "https://www.readerbackdrop.com/api/open/v1/images"
PAGE_URL_TEMPLATE = "https://readerbackdrop.com/backgrounds/{id}"
USER_AGENT = "Storefront-Screensaver-Sync/1.0 (+https://github.com/ultimatejimmy/storefront-screensavers)"

PAGE_SIZE = 48                   # the most the API serves per page (24 without a limit)
REQUEST_DELAY_SECONDS = 3.0      # between requests: 20 a minute at most, under the limit of 30
MAX_RETRY_AFTER_SECONDS = 300    # a longer wait stops the run instead
INCREMENTAL_MAX_PAGES = 10       # more new images than this means: run a full pass
MIN_KEEP_RATIO = 0.5             # a full pass returning less than half of what we have is not trusted


class SyncError(Exception):
    pass


def map_category(tags: List[str], device: str) -> str:
    """Maps ReaderBackdrop tags and device info to Storefront categories."""
    tag_str = " ".join(t.lower() for t in tags)

    if "transparent" in tag_str or "overlay" in tag_str:
        return "Transparent"
    if any(k in tag_str for k in ["space", "astronomy", "sci-fi", "scifi", "cyberpunk", "futuristic", "galaxy"]):
        return "Sci-Fi"
    if any(k in tag_str for k in ["anime", "manga", "ghibli", "pokemon", "zelda", "pixel art"]):
        return "Anime"
    if any(k in tag_str for k in ["quote", "typography", "text", "poem", "poetry", "reading", "words"]):
        return "Quotes"
    if any(k in tag_str for k in ["nature", "landscape", "mountain", "forest", "tree", "ocean", "sea", "beach", "botanical", "flower", "cat", "dog", "animal", "bird", "wildlife", "lake"]):
        return "Nature"
    if any(k in tag_str for k in ["minimalist", "minimal", "simple", "clean", "black and white", "monochrome", "silhouette", "line art"]):
        return "Minimalist"
    if any(k in tag_str for k in ["architecture", "building", "city", "urban", "street", "bridge", "house", "interior"]):
        return "Architecture"
    if any(k in tag_str for k in ["fantasy", "dragon", "magic", "mythology", "castle", "medieval"]):
        return "Fantasy"
    if any(k in tag_str for k in ["abstract", "geometric", "pattern", "dark", "texture"]):
        return "Abstract"
    return "Art"


def map_compatibility(device: str) -> List[str]:
    """Infers device compatibility based on ReaderBackdrop device metadata."""
    if not device:
        return ["Kindle", "Kobo", "Boox", "PocketBook"]
    dev_lower = device.lower()
    comp = [name for name in ("Kindle", "Kobo", "Boox", "PocketBook") if name.lower() in dev_lower]
    if not comp:
        return ["Kindle", "Kobo", "Boox", "PocketBook"]
    if len(comp) == 1:
        # Most e-reader screensavers are interchangeable if aspect ratios are similar
        if comp == ["Kindle"]:
            comp.extend(["Kobo", "Boox", "PocketBook"])
        elif comp == ["Kobo"]:
            comp.extend(["Kindle", "Boox", "PocketBook"])
    return comp


# ---------------------------------------------------------------------------
# HTTP

def http_get(url: str, headers: Dict[str, str]) -> Tuple[int, Dict[str, str], bytes]:
    """One GET. Returns (status, headers, body); HTTP errors are returned, not raised."""
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, e.read() or b""


def sleep(seconds: float) -> None:
    time.sleep(seconds)


def fetch_page(page: int, etag: Optional[str] = None) -> Tuple[str, Optional[Dict[str, Any]], Optional[str]]:
    """Fetch one newest-first page. Returns ("ok", data, etag) or ("not_modified", None, etag).

    Waits Retry-After once on 429; raises SyncError for anything else that is not a page.
    """
    url = f"{API_IMAGES_URL}?sortBy=newest&limit={PAGE_SIZE}&page={page}"
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    if etag:
        headers["If-None-Match"] = etag
    for attempt in (1, 2):
        try:
            status, resp_headers, body = http_get(url, headers)
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            if attempt == 1:
                sleep(REQUEST_DELAY_SECONDS * 2)
                continue
            raise SyncError(f"page {page}: network error: {e}")
        if status == 304:
            return "not_modified", None, etag
        if status == 429 and attempt == 1:
            try:
                wait = int(resp_headers.get("retry-after", "60"))
            except ValueError:
                wait = 60
            if wait > MAX_RETRY_AFTER_SECONDS:
                raise SyncError(f"page {page}: rate limited for {wait}s; stopping")
            print(f"Rate limited on page {page}; waiting {wait}s as asked", file=sys.stderr)
            sleep(wait)
            continue
        if status != 200:
            raise SyncError(f"page {page}: HTTP {status}: {body[:200]!r}")
        try:
            data = json.loads(body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as e:
            raise SyncError(f"page {page}: invalid JSON: {e}")
        if not isinstance(data, dict) or not isinstance(data.get("images"), list):
            raise SyncError(f"page {page}: unexpected response shape")
        return "ok", data, resp_headers.get("etag")
    raise SyncError(f"page {page}: still rate limited after waiting")


# ---------------------------------------------------------------------------
# Mapping

def is_nsfw(img: Dict[str, Any]) -> bool:
    if img.get("isNSFW"):
        return True
    return any(str(t).strip().lower() == "nsfw" for t in (img.get("tags") or []))


def to_entry(img: Dict[str, Any], previous: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """API image -> full catalog entry. None when it must not be listed."""
    rb_id = str(img.get("id") or "").strip()
    image_url = str(img.get("imageUrl") or "").strip()
    if not rb_id or "/" in rb_id or "\\" in rb_id or not image_url.startswith("https://") or is_nsfw(img):
        return None

    tags = []
    for t in img.get("tags") or []:
        name = (t.get("name") if isinstance(t, dict) else t) or ""
        name = str(name).strip().lower()
        if name and name not in tags:
            tags.append(name)

    author_obj = img.get("author") if isinstance(img.get("author"), dict) else {}
    creator = str(author_obj.get("name") or "").strip()
    title = str(img.get("title") or "").strip() or f"ReaderBackdrop #{rb_id}"
    device = str(img.get("device") or "").strip()
    category = map_category(tags, device)

    # ReaderBackdrop returns the full image as the thumbnail when it has not made one yet
    thumb = str(img.get("thumbnailUrl") or "").strip()
    if thumb == image_url or not thumb.startswith("https://"):
        thumb = ""

    created = str(img.get("createdAt") or "").strip()
    # Their download count as first seen; later passes keep it (Storefront counts its own)
    downloads = int(previous.get("downloads", 0)) if previous else int(img.get("downloads") or 0)

    entry = {
        "id": f"rb-{rb_id}",
        "rbId": rb_id,
        "title": title,
        # "(ReaderBackdrop)" keeps the credit visible in plugin versions that only show author
        "author": f"{creator} (ReaderBackdrop)" if creator else "ReaderBackdrop",
        "creator": creator,
        "category": category,
        "compatibility": map_compatibility(device),
        "tags": tags,
        "fullUrl": image_url,
        "pageUrl": str(img.get("pageUrl") or "").strip() or PAGE_URL_TEMPLATE.format(id=rb_id),
        "attribution": f"{creator} on ReaderBackdrop" if creator else "ReaderBackdrop",
        "license": "ReaderBackdrop Community Share",
        "source": "ReaderBackdrop",
        "downloads": downloads,
        "device": device,
        "ext": "png" if (image_url.lower().endswith(".png") or category == "Transparent") else "jpg",
        "createdAt": created,
        "dateAdded": created[:10],
    }
    if thumb:
        entry["thumbnailUrl"] = thumb
    if img.get("thumbHash"):
        entry["thumbHash"] = str(img["thumbHash"])
    return entry


def to_lite(entry: Dict[str, Any]) -> Dict[str, Any]:
    """Feed item for KOReader. pageUrl is left out: the plugin builds it from the id."""
    lite = {k: entry[k] for k in ("id", "title", "author", "category", "tags", "fullUrl", "downloads", "ext", "dateAdded") if entry.get(k) not in (None, "", [])}
    lite["source"] = "ReaderBackdrop"
    if entry.get("thumbnailUrl"):
        lite["thumbnailUrl"] = entry["thumbnailUrl"]
    return lite


# ---------------------------------------------------------------------------
# Files

def load_json(path: str, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save_catalog(entries: List[Dict[str, Any]], state: Dict[str, Any]) -> None:
    with open(OUT_FULL_JSON, "w", encoding="utf-8", newline="\n") as f:
        json.dump(entries, f, indent=2, ensure_ascii=False)
        f.write("\n")
    with open(OUT_LITE_JSON, "w", encoding="utf-8", newline="\n") as f:
        json.dump([to_lite(e) for e in entries], f, separators=(",", ":"), ensure_ascii=False)
    with open(STATE_JSON, "w", encoding="utf-8", newline="\n") as f:
        json.dump(state, f, indent=2)
        f.write("\n")


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------------------
# Sync modes

def sync_incremental() -> bool:
    """New images since the last run. Returns True when the catalog is current."""
    existing = load_json(OUT_FULL_JSON, [])
    state = load_json(STATE_JSON, {})
    if not existing:
        raise SyncError("no ReaderBackdrop catalog yet: run the one-time backfill with --full")
    known = {e.get("rbId") for e in existing}

    new_entries: List[Dict[str, Any]] = []
    first_etag = None
    reached_known = False
    for page in range(1, INCREMENTAL_MAX_PAGES + 1):
        if page > 1:
            sleep(REQUEST_DELAY_SECONDS)
        status, data, etag = fetch_page(page, state.get("page1Etag") if page == 1 else None)
        if status == "not_modified":
            # Nothing written, so a quiet day makes no commit
            print("ReaderBackdrop: no new images (page 1 unchanged)")
            return True
        if page == 1:
            first_etag = etag
        images = data["images"]
        for img in images:
            if str(img.get("id") or "").strip() in known:
                reached_known = True
                break
            entry = to_entry(img)
            if entry:
                new_entries.append(entry)
        if reached_known or not images or page >= int(data.get("totalPages") or page):
            break
    else:
        raise SyncError(f"more than {INCREMENTAL_MAX_PAGES} pages of new images: run a full pass")

    if not reached_known:
        raise SyncError("reached the end of the listing without finding a known image: run a full pass")

    if not new_entries and first_etag == state.get("page1Etag"):
        print("ReaderBackdrop: no new images")
        return True
    state["page1Etag"] = first_etag
    save_catalog(new_entries + existing, state)
    print(f"ReaderBackdrop: {len(new_entries)} new images ({len(existing) + len(new_entries)} total)")
    return True


def sync_full() -> bool:
    """Whole catalog, newest first. Doubles as the one-time backfill."""
    existing = load_json(OUT_FULL_JSON, [])
    state = load_json(STATE_JSON, {})
    previous = {e.get("rbId"): e for e in existing}

    entries: List[Dict[str, Any]] = []
    seen = set()
    first_etag = None
    page, total_pages, skipped = 1, 1, 0
    while page <= total_pages:
        if page > 1:
            sleep(REQUEST_DELAY_SECONDS)
        _, data, etag = fetch_page(page)
        if page == 1:
            first_etag = etag
        total_pages = int(data.get("totalPages") or page)
        for img in data["images"]:
            rb_id = str(img.get("id") or "").strip()
            if rb_id in seen:
                continue  # an upload during the pass shifts items onto the next page
            seen.add(rb_id)
            entry = to_entry(img, previous.get(rb_id))
            if entry:
                entries.append(entry)
            else:
                skipped += 1
        print(f"Page {page}/{total_pages}: {len(entries)} images so far")
        page += 1

    if not entries:
        raise SyncError("full pass returned no images; keeping the saved catalog")
    if existing and len(entries) < len(existing) * MIN_KEEP_RATIO:
        raise SyncError(f"full pass returned {len(entries)} images, under half of the {len(existing)} saved; keeping the saved catalog")

    current = {e["rbId"] for e in entries}
    removed = [e for e in existing if e.get("rbId") not in current]
    added = [e for e in entries if e["rbId"] not in previous]
    state["page1Etag"] = first_etag
    state["lastFull"] = now_iso()
    save_catalog(entries, state)
    print(f"ReaderBackdrop full pass: {len(entries)} images, {len(added)} added, {len(removed)} removed, {skipped} skipped")
    return True


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Sync the ReaderBackdrop catalog (approved Open API use).")
    parser.add_argument("--full", action="store_true", help="Weekly full pass, or the one-time backfill when the catalog is empty")
    args = parser.parse_args(argv)
    try:
        ok = sync_full() if args.full else sync_incremental()
    except SyncError as e:
        print(f"ERROR: {e}. Keeping the existing catalog.", file=sys.stderr)
        return 1
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
