#!/usr/bin/env python3
"""
tools/build_collection_covers.py

Generates e-ink friendly covers for screensaver collections.
Outputs:
  - images/collections/<id>.jpg (600x800 full size)
  - images/collections/thumbnails/<id>.jpg (180x240 plugin & web thumb)

Cover modes (coverMode):
  - 'auto':   composite of member screensavers, using coverLayout
  - 'item':   one screensaver full-bleed with the title band
  - 'upload': a custom image uploaded in Studio (kept as is)

Auto layouts (coverLayout):
  - 'grid':    2x2 screensavers at their own 3:4 shape, title band across the middle (default)
  - 'feature': one large screensaver and two smaller ones, title band below

Picks: coverItems (pinned in Studio) first, then the saved automatic picks
(coverPicks), then the most-downloaded members (at most two per artist).
The picks are saved, so re-sorting a collection never changes its cover;
Studio's "Rebuild Cover" chooses fresh from current download counts.
"""

import os
import sys
import json
import hashlib
from PIL import Image, ImageDraw, ImageFont, ImageOps, ImageStat

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMAGES_DIR = os.path.join(REPO_ROOT, "images")
THUMBS_DIR = os.path.join(IMAGES_DIR, "thumbnails")
COLLECTIONS_JSON = os.path.join(REPO_ROOT, "collections.json")
CATALOG_JSON = os.path.join(REPO_ROOT, "screensavers.json")
COL_IMAGES_DIR = os.path.join(IMAGES_DIR, "collections")
COL_THUMBS_DIR = os.path.join(COL_IMAGES_DIR, "thumbnails")
FONTS_DIR = os.path.join(REPO_ROOT, "tools", "fonts")

TARGET_W = 600
TARGET_H = 800
THUMB_W = 180
THUMB_H = 240

LAYOUTS = ("grid", "feature")
DEFAULT_LAYOUT = "grid"
MAX_COVER_ITEMS = 4
COVER_VERSION = "v4"

BG = (0, 0, 0)
GUTTER = 6
INK = (255, 255, 255)
INK_SOFT = (200, 200, 200)
# Backdrops for transparent screensavers: light for dark line art, dark for light art.
LIGHT_BACKDROP = (226, 226, 226)
DARK_BACKDROP = (48, 48, 48)

os.makedirs(COL_IMAGES_DIR, exist_ok=True)
os.makedirs(COL_THUMBS_DIR, exist_ok=True)


def normalize_layout(layout):
    """Layouts that no longer exist (fan, hero) fall back to the grid."""
    return layout if layout in LAYOUTS else DEFAULT_LAYOUT


def get_title_font(size, bold=True):
    font_name = "TitleFont-Bold.ttf" if bold else "TitleFont-Regular.ttf"
    font_path = os.path.join(FONTS_DIR, font_name)
    if os.path.exists(font_path):
        try:
            return ImageFont.truetype(font_path, size)
        except Exception:
            pass
    try:
        return ImageFont.truetype("arialbd.ttf" if bold else "arial.ttf", size)
    except Exception:
        return ImageFont.load_default()


def find_wallpaper_path(item_id, prefer_thumb=False):
    """Find the local master (or thumbnail) for an item id."""
    masters = [os.path.join(IMAGES_DIR, f"{item_id}.{ext}") for ext in ("png", "jpg", "jpeg", "webp")]
    thumbs = [os.path.join(THUMBS_DIR, f"{item_id}.{ext}") for ext in ("png", "jpg", "jpeg")]
    for path in (thumbs + masters) if prefer_thumb else (masters + thumbs):
        if os.path.exists(path):
            return path
    return None


def load_catalog_map():
    try:
        with open(CATALOG_JSON, "r", encoding="utf-8") as f:
            data = json.load(f)
        return {x["id"]: x for x in data if isinstance(x, dict) and x.get("id")}
    except Exception:
        return {}


def has_transparency(img):
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        alpha = img.convert("RGBA").getchannel("A")
        return alpha.getextrema()[0] < 250
    return False


def flatten(img):
    """Flatten transparent art onto a backdrop that keeps it visible."""
    if not has_transparency(img):
        return img.convert("RGB")
    rgba = img.convert("RGBA")
    alpha = rgba.getchannel("A")
    gray = rgba.convert("L")
    mask = alpha.point(lambda a: 255 if a > 128 else 0)
    stat = ImageStat.Stat(gray, mask)
    art_lum = stat.mean[0] if stat.count[0] else 0
    backdrop = DARK_BACKDROP if art_lum > 150 else LIGHT_BACKDROP
    bg = Image.new("RGBA", rgba.size, backdrop + (255,))
    return Image.alpha_composite(bg, rgba).convert("RGB")


def score_item(item_id):
    """(usable, transparent, contrast) for a screensaver, from its thumbnail."""
    path = find_wallpaper_path(item_id, prefer_thumb=True)
    if not path:
        return False, False, 0.0
    try:
        with Image.open(path) as im:
            transparent = has_transparency(im)
            gray = flatten(im).convert("L").resize((60, 80))
            stat = ImageStat.Stat(gray)
            return True, transparent, stat.stddev[0]
    except Exception:
        return False, False, 0.0


def artist_key(item_id, catalog_map):
    it = catalog_map.get(item_id) or {}
    author = (it.get("author") or it.get("attribution") or "").strip().lower()
    return author or item_id


def is_blocked(item_id, catalog_map):
    return bool((catalog_map.get(item_id) or {}).get("blocked"))


def live_count(col, catalog_map=None):
    """Members that are not on the kill-switch list (blocked.json)."""
    if catalog_map is None:
        catalog_map = load_catalog_map()
    return sum(1 for i in (col.get("items") or []) if i and not is_blocked(i, catalog_map))


def popularity(item_id, catalog_map):
    it = catalog_map.get(item_id) or {}
    try:
        return int(it.get("downloads") or 0)
    except (TypeError, ValueError):
        return 0


def rank_by_popularity(col, exclude, catalog_map):
    """Members with a local image, most downloaded first.

    Near-empty images (very low contrast) go last, and at most two picks
    come from one artist before repeats are allowed. The collection's own
    order is not used, so re-sorting it never changes the result.
    """
    items = [i for i in (col.get("items") or []) if i and i not in exclude and not is_blocked(i, catalog_map)]
    scored = []
    for item_id in items:
        usable, _transparent, contrast = score_item(item_id)
        if usable:
            scored.append(((contrast < 12, -popularity(item_id, catalog_map), item_id), item_id))
    scored.sort()
    per_artist = {}
    for pid in exclude:
        key = artist_key(pid, catalog_map)
        per_artist[key] = per_artist.get(key, 0) + 1
    ranked, overflow = [], []
    for _, item_id in scored:
        key = artist_key(item_id, catalog_map)
        if per_artist.get(key, 0) >= 2:
            overflow.append(item_id)
            continue
        ranked.append(item_id)
        per_artist[key] = per_artist.get(key, 0) + 1
    return ranked + overflow


def pick_cover_items(col, count, catalog_map=None, repick=False):
    """Choose which screensavers appear on the cover.

    1. Pinned coverItems, in the order given.
    2. The saved automatic picks (coverPicks) that are still members, so the
       cover stays the same when the collection is re-sorted or download
       counts change.
    3. The most-downloaded remaining members, to fill any gap.

    repick=True ignores the saved picks and chooses fresh from current
    download counts (Studio's "Rebuild Cover" button).
    """
    if catalog_map is None:
        catalog_map = load_catalog_map()
    items = [i for i in (col.get("items") or []) if i and not is_blocked(i, catalog_map)]
    members = set(items)
    picks = []
    for pid in col.get("coverItems") or []:
        if pid in members and pid not in picks and find_wallpaper_path(pid):
            picks.append(pid)
    picks = picks[:count]
    if not repick:
        for pid in col.get("coverPicks") or []:
            if len(picks) >= count:
                break
            if pid in members and pid not in picks and find_wallpaper_path(pid):
                picks.append(pid)
    if len(picks) < count:
        for item_id in rank_by_popularity(col, picks, catalog_map):
            if len(picks) >= count:
                break
            picks.append(item_id)
    return picks


def remember_picks(col, picks):
    """Store the automatic part of the picks; returns True if it changed."""
    pinned = set(col.get("coverItems") or [])
    auto = [p for p in picks if p not in pinned]
    if col.get("coverPicks") != auto:
        col["coverPicks"] = auto
        return True
    return False


def load_cell(item_id, w, h):
    """Load a screensaver fitted to a cell, cropping as little as possible."""
    path = find_wallpaper_path(item_id) if item_id else None
    if path:
        try:
            with Image.open(path) as raw:
                return ImageOps.fit(flatten(raw), (w, h), Image.Resampling.LANCZOS, centering=(0.5, 0.45))
        except Exception:
            pass
    return Image.new("RGB", (w, h), (40, 40, 40))


def fit_title(draw, title, max_w, sizes=(72, 40)):
    """Largest size that fits on one line, else a two-line break, else shrink."""
    hi, lo = sizes
    for sz in range(hi, lo - 1, -2):
        f = get_title_font(sz)
        if draw.textlength(title, font=f) <= max_w:
            return [title], f
    words = title.split()
    if len(words) > 1:
        for sz in range(min(hi, 60), lo - 1, -2):
            f = get_title_font(sz)
            for i in range(1, len(words)):
                l1, l2 = " ".join(words[:i]), " ".join(words[i:])
                if draw.textlength(l1, font=f) <= max_w and draw.textlength(l2, font=f) <= max_w:
                    return [l1, l2], f
    for sz in range(lo, 20, -2):
        f = get_title_font(sz)
        if draw.textlength(title, font=f) <= max_w:
            return [title], f
    return [title], get_title_font(20)


def title_block(title, count, max_w):
    """Measure the title and count lines; returns (lines, font, meta, meta_font, height)."""
    probe = ImageDraw.Draw(Image.new("RGB", (1, 1)))
    lines, font = fit_title(probe, title, max_w)
    meta = f"{count} screensaver{'s' if count != 1 else ''}"
    meta_font = get_title_font(30)
    line_h = int(font.size * 1.08)
    height = line_h * len(lines) + 14 + meta_font.size
    return lines, font, meta, meta_font, height


def draw_band(img, title, count, top=None, bottom=None, pad_y=26, rule=True):
    """Solid black band with the centered title and count.

    Give top to start the band there, bottom to end it there, or both to
    fill that span with the text centered in it; with neither it is
    centered on the image. Returns the band's (top, bottom).
    """
    w, h = img.size
    pad_x = 30
    lines, font, meta, meta_font, block_h = title_block(title, count, w - pad_x * 2)
    band_h = block_h + pad_y * 2
    if top is not None and bottom is not None:
        pad_y = max(pad_y, (bottom - top - block_h) // 2)
    elif top is None and bottom is None:
        top = (h - band_h) // 2
        bottom = top + band_h
    elif top is None:
        top = bottom - band_h
    else:
        bottom = top + band_h

    d = ImageDraw.Draw(img)
    d.rectangle([(0, top), (w, bottom)], fill=BG)
    if rule:
        d.line([(0, top), (w, top)], fill=INK, width=3)
        if bottom < h:
            d.line([(0, bottom - 1), (w, bottom - 1)], fill=INK, width=3)

    y = top + pad_y
    line_h = int(font.size * 1.08)
    for line in lines:
        d.text((w // 2, y), line, font=font, fill=INK, anchor="mt")
        y += line_h
    d.text((w // 2, y + 14), meta, font=meta_font, fill=INK_SOFT, anchor="mt")
    return top, bottom


def build_grid_cover(col, picks):
    """2x2 screensavers, each at the full 3:4 shape, title band across the middle."""
    base = Image.new("RGB", (TARGET_W, TARGET_H), BG)
    cw = (TARGET_W - GUTTER) // 2
    ch = (TARGET_H - GUTTER) // 2
    cells = list(picks[:4])
    while cells and len(cells) < 4:
        cells.append(cells[len(cells) % len(picks)])
    for idx, item_id in enumerate(cells):
        x = (idx % 2) * (cw + GUTTER)
        y = (idx // 2) * (ch + GUTTER)
        base.paste(load_cell(item_id, cw, ch), (x, y))
    draw_band(base, col.get("title") or "Collection", live_count(col))
    return base


def build_feature_cover(col, picks):
    """One large screensaver with two smaller ones beside it, title band below."""
    base = Image.new("RGB", (TARGET_W, TARGET_H), BG)
    big_w = (TARGET_W - GUTTER) * 2 // 3
    small_w = TARGET_W - GUTTER - big_w
    big_h = big_w * 4 // 3
    small_h = (big_h - GUTTER) // 2
    cells = list(picks[:3])
    while cells and len(cells) < 3:
        cells.append(cells[0])
    if cells:
        base.paste(load_cell(cells[0], big_w, big_h), (0, 0))
        base.paste(load_cell(cells[1], small_w, small_h), (big_w + GUTTER, 0))
        base.paste(load_cell(cells[2], small_w, big_h - small_h - GUTTER), (big_w + GUTTER, small_h + GUTTER))
    draw_band(base, col.get("title") or "Collection", live_count(col), top=big_h + GUTTER, bottom=TARGET_H, rule=False)
    return base


def build_item_cover(col, picks):
    """One screensaver full-bleed with the title band at the bottom."""
    target = col.get("coverItemId") or (picks[0] if picks else None)
    base = load_cell(target, TARGET_W, TARGET_H)
    draw_band(base, col.get("title") or "Collection", live_count(col), bottom=TARGET_H)
    return base


def compute_collection_cover_hash(col, picks=None):
    """Deterministic hash; a change means the cover needs rebuilding."""
    if picks is None:
        picks = pick_cover_items(col, MAX_COVER_ITEMS)
    raw = ":".join([
        COVER_VERSION,
        str(col.get("id")),
        str(col.get("title")),
        str(col.get("coverMode")),
        normalize_layout(col.get("coverLayout")),
        str(col.get("coverItemId")),
        str(live_count(col)),
        ",".join(picks),
    ])
    return hashlib.md5(raw.encode("utf-8")).hexdigest()[:12]


def save_cover(full_img, col_id):
    out_full = os.path.join(COL_IMAGES_DIR, f"{col_id}.jpg")
    out_thumb = os.path.join(COL_THUMBS_DIR, f"{col_id}.jpg")
    full_img.convert("RGB").save(out_full, "JPEG", quality=85, optimize=True)
    thumb = full_img.convert("RGB").resize((THUMB_W, THUMB_H), Image.Resampling.LANCZOS)
    thumb.save(out_thumb, "JPEG", quality=82, optimize=True)


def generate_cover_for_collection(col, force=False, catalog_map=None, repick=False):
    """Generates 600x800 and 180x240 covers for a collection if its hash changed.

    Saves the automatic picks in col["coverPicks"]; the caller saves col.
    repick=True chooses fresh picks from current download counts.
    """
    col_id = col.get("id")
    if not col_id:
        return False, None

    out_full = os.path.join(COL_IMAGES_DIR, f"{col_id}.jpg")
    out_thumb = os.path.join(COL_THUMBS_DIR, f"{col_id}.jpg")
    mode = col.get("coverMode") or "auto"

    # Uploaded art (and covers from the retired AI option) is kept as is;
    # only the thumbnail is refreshed.
    if mode in ("upload", "ai") and os.path.exists(out_full):
        new_hash = col.get("coverHash") or f"upload_{col_id}"
        if not force and os.path.exists(out_thumb):
            return False, new_hash
        try:
            with Image.open(out_full) as im:
                thumb = im.convert("RGB").resize((THUMB_W, THUMB_H), Image.Resampling.LANCZOS)
                thumb.save(out_thumb, "JPEG", quality=82, optimize=True)
            return True, new_hash
        except Exception as e:
            print(f"Error making thumb for uploaded cover {col_id}: {e}")
            return False, new_hash

    picks = pick_cover_items(col, MAX_COVER_ITEMS, catalog_map, repick=repick)
    remember_picks(col, picks)
    new_hash = compute_collection_cover_hash(col, picks)
    if not force and col.get("coverHash") == new_hash and os.path.exists(out_full) and os.path.exists(out_thumb):
        return False, new_hash

    if mode == "item":
        full_img = build_item_cover(col, picks)
    elif normalize_layout(col.get("coverLayout")) == "feature":
        full_img = build_feature_cover(col, picks)
    else:
        full_img = build_grid_cover(col, picks)
    save_cover(full_img, col_id)
    return True, new_hash


def build_all_collection_covers(force=False):
    """Scan collections.json and generate covers for all collections."""
    if not os.path.exists(COLLECTIONS_JSON):
        return 0

    with open(COLLECTIONS_JSON, "r", encoding="utf-8") as f:
        collections = json.load(f)

    if not isinstance(collections, list):
        return 0

    catalog_map = load_catalog_map()
    updated_count = 0
    modified = False

    for col in collections:
        layout = normalize_layout(col.get("coverLayout"))
        if col.get("coverLayout") != layout:
            col["coverLayout"] = layout
            modified = True
        before = list(col.get("coverPicks") or [])
        did_build, new_hash = generate_cover_for_collection(col, force=force, catalog_map=catalog_map)
        if (col.get("coverPicks") or []) != before:
            modified = True
        if new_hash and col.get("coverHash") != new_hash:
            col["coverHash"] = new_hash
            modified = True
        if did_build:
            updated_count += 1
            print(f"[Cover] Generated {col.get('id')} ({col.get('coverMode') or 'auto'}/{layout})")

    if modified:
        with open(COLLECTIONS_JSON, "w", encoding="utf-8", newline="\n") as f_out:
            json.dump(collections, f_out, indent=2, ensure_ascii=False)
            f_out.write("\n")

    print(f"Collection covers built: {updated_count} updated, {len(collections)} total")
    return updated_count


def build_ai_prompt_for_collection(col, catalog_map=None):
    """A prompt to paste into a free image tool (Gemini web, etc.); the result is uploaded in Studio."""
    title = col.get("title") or "Collection"
    desc = col.get("description") or ""
    tags = set()
    categories = set()
    if catalog_map:
        for item_id in (col.get("items") or [])[:8]:
            it = catalog_map.get(item_id)
            if it:
                for t in it.get("tags") or []:
                    tags.add(t)
                cat = it.get("category")
                if isinstance(cat, list):
                    categories.update(cat)
                elif isinstance(cat, str):
                    categories.add(cat)

    tag_str = ", ".join(sorted(tags)[:6])
    cat_str = ", ".join(sorted(categories)[:3])

    prompt = f"Minimalist, elegant book cover illustration for a theme called '{title}'."
    if desc:
        prompt += f" Theme context: {desc}."
    if cat_str:
        prompt += f" Style influences: {cat_str}."
    if tag_str:
        prompt += f" Visual elements: {tag_str}."
    prompt += " High-contrast composition, striking silhouettes, clean fine lines, beautiful typography-ready background, vertical 3:4 portrait poster, no text, no lettering, no words, no signatures."
    return prompt


if __name__ == "__main__":
    force_build = "--force" in sys.argv
    build_all_collection_covers(force=force_build)
