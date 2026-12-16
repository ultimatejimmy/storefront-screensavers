#!/usr/bin/env python3
"""
tools/process_takedown.py

Applies a takedown opened from the review page (a GitHub issue labelled
"takedown" with "**ID:**" and "**Reason:**" lines):

  1. adds the ID to blocked.json, with the reason, date and issue number
  2. deletes the image and its thumbnails from images/
  3. rebuilds collection covers, catalogs and CREDITS.md

Prints the ID on success. Exits 1 with a message if the issue can't be applied.

  python tools/process_takedown.py --issue-body-file body.md --issue 123
"""

import os
import re
import sys
import json
import glob
import argparse
from datetime import datetime, timezone

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "tools"))

ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,120}$")
IMAGE_EXTS = ("jpg", "jpeg", "png", "webp")
IMAGE_DIRS = ("images", "images/thumbnails", "images/thumbnails/plugin", "images/thumbnails/rb")


def parse_issue(body):
    m = re.search(r"\*\*ID:\*\*\s*`?([^\s`]+)`?", body or "")
    if not m or not ID_RE.match(m.group(1)):
        raise ValueError("No valid **ID:** line in the issue.")
    r = re.search(r"\*\*Reason:\*\*\s*(.*)", body or "")
    reason = (r.group(1).strip() if r else "")
    if reason == "(none given)":
        reason = ""
    return m.group(1), reason[:300]


def image_files(item_id, root=REPO_ROOT):
    found = []
    for d in IMAGE_DIRS:
        for ext in IMAGE_EXTS:
            path = os.path.join(root, d, f"{item_id}.{ext}")
            if os.path.exists(path):
                found.append(path)
    return found


def block_id(item_id, reason, issue, root=REPO_ROOT, today=None):
    path = os.path.join(root, "blocked.json")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {"ids": list(data or [])}
    ids = data.setdefault("ids", [])
    notes = data.setdefault("notes", {})
    if item_id not in ids:
        ids.append(item_id)
    day = today or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    note = f"Takedown {day}" + (f" (#{issue})" if issue else "") + (f": {reason}" if reason else "")
    notes[item_id] = note
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")


def apply_takedown(body, issue, root=REPO_ROOT, rebuild=True):
    item_id, reason = parse_issue(body)
    with open(os.path.join(root, "screensavers.json"), encoding="utf-8") as f:
        catalog = json.load(f)
    if not any(x.get("id") == item_id for x in catalog):
        raise ValueError(f'"{item_id}" is not in screensavers.json.')
    block_id(item_id, reason, issue, root)
    removed = image_files(item_id, root)
    for path in removed:
        os.remove(path)
    if rebuild:
        from build_collection_covers import build_all_collection_covers
        from generate_catalogs import generate_catalogs
        from catalog_studio import rebuild_credits_file
        build_all_collection_covers()
        generate_catalogs(fetch_remote=True)
        with open(os.path.join(root, "screensavers.json"), encoding="utf-8") as f:
            rebuild_credits_file(json.load(f))
    return item_id, reason, [os.path.relpath(p, root).replace("\\", "/") for p in removed]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--issue-body-file", required=True)
    ap.add_argument("--issue", default="")
    args = ap.parse_args()
    with open(args.issue_body_file, encoding="utf-8") as f:
        body = f.read()
    try:
        item_id, reason, removed = apply_takedown(body, args.issue)
    except ValueError as e:
        print(f"Takedown not applied: {e}", file=sys.stderr)
        return 1
    print(item_id)
    print(f"Removed {len(removed)} file(s): {', '.join(removed) or 'none (already gone)'}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
