"""
Storefront Catalog Management Studio - Local Server
Provides a local REST API & Web UI for managing the screensaver catalog,
uploading/replacing images, resizing thumbnails, and updating credits.
"""

import os
import sys
import json
import time
import shutil
import urllib.parse
import urllib.request
import urllib.error
import webbrowser
import re
import base64
from http.server import HTTPServer, SimpleHTTPRequestHandler
from io import BytesIO
from datetime import datetime

# PIL for image processing
try:
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = None
    PIL_AVAILABLE = True
except ImportError:
    PIL_AVAILABLE = False
    print("Warning: Pillow (PIL) is not installed. Image resizing and format conversions will be limited.")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.normpath(os.path.join(BASE_DIR, '..'))
STUDIO_DIR = os.path.join(BASE_DIR, 'studio')
BACKUPS_DIR = os.path.join(BASE_DIR, 'backups')
IMAGES_DIR = os.path.join(REPO_ROOT, 'images')
THUMBS_DIR = os.path.join(IMAGES_DIR, 'thumbnails')
PLUGIN_THUMBS_DIR = os.path.join(THUMBS_DIR, 'plugin')
SCREENSAVERS_JSON = os.path.join(REPO_ROOT, 'screensavers.json')
COLLECTIONS_JSON = os.path.join(REPO_ROOT, 'collections.json')
CREDITS_MD = os.path.join(REPO_ROOT, 'CREDITS.md')
COLLECTIONS_IMAGES_DIR = os.path.join(IMAGES_DIR, 'collections')
COLLECTIONS_THUMBS_DIR = os.path.join(COLLECTIONS_IMAGES_DIR, 'thumbnails')

os.makedirs(STUDIO_DIR, exist_ok=True)
os.makedirs(BACKUPS_DIR, exist_ok=True)
os.makedirs(IMAGES_DIR, exist_ok=True)
os.makedirs(THUMBS_DIR, exist_ok=True)
os.makedirs(PLUGIN_THUMBS_DIR, exist_ok=True)
os.makedirs(COLLECTIONS_IMAGES_DIR, exist_ok=True)
os.makedirs(COLLECTIONS_THUMBS_DIR, exist_ok=True)

GITHUB_RAW_BASE = "https://raw.githubusercontent.com/ultimatejimmy/storefront-screensavers/main/"
RATINGS_API_URL = "https://storefront-vote.ultimatejimmy.workers.dev/ratings"

# Submissions review queue (submissions-worker). Studio reaches its admin API with a
# Cloudflare Access service token; for a local `npm run dev` Worker no token is needed.
SUBMIT_API_URL = os.environ.get("STOREFRONT_SUBMIT_URL", "https://storefront-submit.jimmypautz.com").rstrip("/")
SUBMIT_ID_RE = re.compile(r"^[0-9a-f]{16}$")


def submit_api_configured():
    local = SUBMIT_API_URL.startswith(("http://localhost", "http://127.0.0.1"))
    has_token = bool(os.environ.get("CF_ACCESS_CLIENT_ID") and os.environ.get("CF_ACCESS_CLIENT_SECRET"))
    return local or has_token


def submit_api(method, path, body=None, timeout=30):
    """Call the submissions Worker's admin API. Returns (status, bytes, content_type)."""
    headers = {"User-Agent": "Storefront-Catalog-Studio/1.0"}
    cid = os.environ.get("CF_ACCESS_CLIENT_ID")
    secret = os.environ.get("CF_ACCESS_CLIENT_SECRET")
    if cid and secret:
        headers["CF-Access-Client-Id"] = cid
        headers["CF-Access-Client-Secret"] = secret
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(SUBMIT_API_URL + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read(), resp.headers.get("Content-Type", "")
    except urllib.error.HTTPError as e:
        return e.code, e.read(), e.headers.get("Content-Type", "")
    except Exception as e:
        return 0, json.dumps({"ok": False, "error": f"Could not reach the submissions service: {e}"}).encode(), "application/json"

_ratings_cache = {
    "data": None,
    "timestamp": 0
}

def fetch_live_ratings(force_refresh=False):
    """Fetch aggregated ratings and download counts from Cloudflare worker."""
    now = time.time()
    if not force_refresh and _ratings_cache["data"] is not None and (now - _ratings_cache["timestamp"] < 300):
        return _ratings_cache["data"]
    
    try:
        req = urllib.request.Request(
            RATINGS_API_URL,
            headers={"User-Agent": "Mozilla/5.0 (CatalogStudio/1.0)"}
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode('utf-8'))
                if isinstance(data, dict):
                    _ratings_cache["data"] = data
                    _ratings_cache["timestamp"] = now
                    return data
    except Exception as e:
        print(f"Notice: Could not fetch live ratings from worker: {e}")
        if _ratings_cache["data"] is not None:
            return _ratings_cache["data"]
    return {}

def merge_ratings_into_catalog(catalog, ratings=None):
    """Merge download counts and likes from live ratings into catalog items."""
    if ratings is None:
        ratings = fetch_live_ratings()
    
    ratings_map = ratings or {}
    total_downloads = 0
    low_performing_count = 0

    for item in catalog:
        item_id = item.get('id', '')
        r = ratings_map.get(item_id) or (ratings_map.get(item_id.lower()) if item_id else None)
        existing_dl = int(item.get('downloads') or 0)
        dl = existing_dl
        if r and isinstance(r, dict):
            live_dl = int(r.get('downloads') or 0)
            dl = max(live_dl, existing_dl)
            if 'up' in r or 'down' in r:
                item['likes'] = max(0, (r.get('up') or 0) - (r.get('down') or 0))
            if 'wilson' in r:
                item['wilson'] = r['wilson']

        item['downloads'] = int(dl or 0)
        total_downloads += item['downloads']
        if item['downloads'] <= 5:
            low_performing_count += 1

    return {
        "totalDownloads": total_downloads,
        "lowPerformingCount": low_performing_count
    }

CHECKERBOARD_TILE = 12
CB_LIGHT = (255, 255, 255, 255)
CB_DARK  = (210, 210, 210, 255)

def make_checkerboard(w, h):
    """Generate checkerboard background for transparent screensavers."""
    tile_size = CHECKERBOARD_TILE * 2
    tile = Image.new('RGBA', (tile_size, tile_size), CB_LIGHT)
    dark_sq = Image.new('RGBA', (CHECKERBOARD_TILE, CHECKERBOARD_TILE), CB_DARK)
    tile.paste(dark_sq, (0, 0))
    tile.paste(dark_sq, (CHECKERBOARD_TILE, CHECKERBOARD_TILE))

    bg = Image.new('RGBA', (w, h))
    for x in range(0, w, tile_size):
        for y in range(0, h, tile_size):
            bg.paste(tile, (x, y))
    return bg

def composite_over_checkerboard(img_rgba, target_w=600, target_h=800):
    """Composite RGBA image over a neutral checkerboard background."""
    bg = make_checkerboard(target_w, target_h)
    w, h = img_rgba.size
    if w > 0 and h > 0:
        scale = min(target_w / w, target_h / h)
        new_w = max(1, round(w * scale))
        new_h = max(1, round(h * scale))
        img_thumb = img_rgba.resize((new_w, new_h), Image.Resampling.LANCZOS) if (new_w, new_h) != (w, h) else img_rgba.copy()
    else:
        img_thumb = img_rgba.copy()
    x = (target_w - img_thumb.width) // 2
    y = (target_h - img_thumb.height) // 2
    bg.paste(img_thumb, (x, y), img_thumb)
    return bg.convert('RGB')

def create_backup():
    """Create a timestamped backup of screensavers.json and collections.json."""
    if not os.path.exists(SCREENSAVERS_JSON):
        return None
    timestamp = time.strftime("%Y%m%d_%H%M%S")
    backup_path = os.path.join(BACKUPS_DIR, f"screensavers_{timestamp}.json")
    try:
        shutil.copy2(SCREENSAVERS_JSON, backup_path)
        # Keep only last 30 backups
        backups = sorted([f for f in os.listdir(BACKUPS_DIR) if f.startswith("screensavers_") and f.endswith(".json")])
        while len(backups) > 30:
            oldest = os.path.join(BACKUPS_DIR, backups.pop(0))
            try:
                os.remove(oldest)
            except Exception:
                pass

        # Also backup collections.json if present
        if os.path.exists(COLLECTIONS_JSON):
            col_backup_path = os.path.join(BACKUPS_DIR, f"collections_{timestamp}.json")
            shutil.copy2(COLLECTIONS_JSON, col_backup_path)
            col_backups = sorted([f for f in os.listdir(BACKUPS_DIR) if f.startswith("collections_") and f.endswith(".json")])
            while len(col_backups) > 30:
                oldest_col = os.path.join(BACKUPS_DIR, col_backups.pop(0))
                try:
                    os.remove(oldest_col)
                except Exception:
                    pass

        return os.path.basename(backup_path)
    except Exception as e:
        print(f"Error creating backup: {e}")
        return None

def clean_expired_featured(catalog):
    """Auto-clears expired featured flags from catalog items."""
    today_str = datetime.now().strftime("%Y-%m-%d")
    modified = False
    for item in catalog:
        if item.get("featured"):
            feat_until = item.get("featuredUntil")
            if feat_until and str(feat_until).strip() < today_str:
                item["featured"] = False
                item.pop("featuredUntil", None)
                item.pop("featuredPriority", None)
                modified = True
    return modified

def load_catalog():
    if not os.path.exists(SCREENSAVERS_JSON):
        return []
    with open(SCREENSAVERS_JSON, 'r', encoding='utf-8') as f:
        catalog = json.load(f)
    if clean_expired_featured(catalog):
        try:
            save_catalog(catalog)
        except Exception:
            pass
    return catalog

def save_catalog(catalog_data):
    create_backup()
    with open(SCREENSAVERS_JSON, 'w', encoding='utf-8') as f:
        json.dump(catalog_data, f, indent=2, ensure_ascii=False)

def load_collections():
    """Load collections from collections.json."""
    if not os.path.exists(COLLECTIONS_JSON):
        return []
    try:
        with open(COLLECTIONS_JSON, 'r', encoding='utf-8') as f:
            data = json.load(f)
            return data if isinstance(data, list) else []
    except Exception as e:
        print(f"Error loading collections: {e}")
        return []

def save_collections(collections_data):
    """Save collections to collections.json with timestamped backup."""
    create_backup()
    with open(COLLECTIONS_JSON, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(collections_data, f, indent=2, ensure_ascii=False)
        f.write('\n')

def sync_collection_cover(col, force=False):
    """Regenerate collection cover if applicable and update coverHash."""
    try:
        from build_collection_covers import generate_cover_for_collection
        if col.get('coverMode') == 'upload':
            return False
        did_build, new_hash = generate_cover_for_collection(col, force=force)
        if did_build and new_hash:
            col['coverHash'] = new_hash
            return True
        elif new_hash and not col.get('coverHash'):
            col['coverHash'] = new_hash
    except Exception as e:
        print(f"Error syncing collection cover for {col.get('id')}: {e}")
    return False

def clean_cover_layout(layout):
    """Cover layouts Studio can build; retired ones (fan, hero) become grid."""
    return layout if layout in ('grid', 'feature') else 'grid'

def clean_cover_items(cover_items, member_ids):
    """Pinned cover picks: members of the collection, no repeats, at most 4."""
    if not isinstance(cover_items, list):
        return []
    members = set(member_ids or [])
    out = []
    for item_id in cover_items:
        if isinstance(item_id, str) and item_id in members and item_id not in out:
            out.append(item_id)
    return out[:4]

def collection_featured_fields(payload):
    """Featured settings of a collection from an API payload.

    Returns {} when not featured, so unfeaturing removes the keys entirely.
    """
    if not payload.get('featured'):
        return {}
    fields = {'featured': True}
    until = str(payload.get('featuredUntil') or '').strip()
    if until:
        fields['featuredUntil'] = until
    prio = int(payload.get('featuredPriority') or 0)
    if prio:
        fields['featuredPriority'] = prio
    return fields

def remove_items_from_collections(target_ids):
    """Remove target item IDs from all collections."""
    target_set = set(target_ids) if isinstance(target_ids, (list, set)) else {target_ids}
    collections = load_collections()
    modified = False
    for col in collections:
        items = col.get('items') or []
        new_items = [i for i in items if i not in target_set]
        if len(new_items) != len(items):
            col['items'] = new_items
            modified = True
        for key in ('coverItems', 'coverPicks'):
            cover_ids = col.get(key) or []
            if any(i in target_set for i in cover_ids):
                col[key] = [i for i in cover_ids if i not in target_set]
                modified = True
    if modified:
        save_collections(collections)

def rename_item_in_collections(old_id, new_id):
    """Update item ID references across all collections."""
    collections = load_collections()
    modified = False
    for col in collections:
        items = col.get('items') or []
        if old_id in items:
            col['items'] = [new_id if i == old_id else i for i in items]
            modified = True
        if col.get('coverItemId') == old_id:
            col['coverItemId'] = new_id
            modified = True
        for key in ('coverItems', 'coverPicks'):
            cover_ids = col.get(key) or []
            if old_id in cover_ids:
                col[key] = [new_id if i == old_id else i for i in cover_ids]
                modified = True
    if modified:
        save_collections(collections)

def rebuild_credits_file(catalog):
    """Regenerate CREDITS.md from catalog data."""
    lines = [
        "# External Sourcing & Attribution Credits",
        "",
        "All open access, Public Domain, CC0, and community-shared screensavers in this catalog are credited below.",
        "",
        "| Title | Creator / Artist | Category | License | Source & Attribution |",
        "|---|---|---|---|---|"
    ]
    for item in catalog:
        if item.get('blocked'):
            continue  # taken down: no credit line for a removed image
        title = (item.get('title') or '').replace('|', '\\|')
        author = (item.get('author') or 'Unknown').replace('|', '\\|')
        cat_val = item.get('category')
        if isinstance(cat_val, list):
            category_str = ', '.join(str(c) for c in cat_val if c)
        else:
            category_str = str(cat_val) if cat_val else 'General'
        category = category_str.replace('|', '\\|')
        license_name = (item.get('license') or 'Community Share').replace('|', '\\|')
        source_url = item.get('sourceUrl') or ''
        attribution = item.get('attribution') or author or 'Community Share'

        if source_url:
            source_md = f"[{attribution}]({source_url})".replace('|', '\\|')
        else:
            source_md = attribution.replace('|', '\\|')

        lines.append(f"| {title} | {author} | {category} | {license_name} | {source_md} |")

    lines.append("")
    with open(CREDITS_MD, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines))

def clean_filename_to_title(filename):
    """Convert a filename like 'foggy_mountain-pines_4k.png' into 'Foggy Mountain Pines 4k'."""
    base = os.path.splitext(os.path.basename(filename))[0]
    clean = re.sub(r'[-_.]+', ' ', base).strip()
    words = [w.capitalize() for w in clean.split() if w]
    return ' '.join(words) if words else base

def generate_unique_id(title, existing_ids):
    """Generate a unique slug identifier for a screensaver."""
    raw_slug = "".join(c.lower() if c.isalnum() else '-' for c in (title or 'screensaver')).strip('-')
    base_id = '-'.join(filter(None, raw_slug.split('-'))) or f"screensaver-{int(time.time())}"
    item_id = base_id
    counter = 1
    while item_id in existing_ids:
        item_id = f"{base_id}-{counter}"
        counter += 1
    return item_id

def generate_default_tags(title, category=None):
    """Generate meaningful default tags from category and title keywords."""
    tags = set()
    if category:
        if isinstance(category, list):
            for c in category:
                if c and str(c).strip():
                    tags.add(str(c).strip().lower())
        elif isinstance(category, str) and category.strip():
            for c in category.split(','):
                if c.strip():
                    tags.add(c.strip().lower())
    if title:
        words = re.findall(r'[a-zA-Z0-9]+', str(title).lower())
        stop_words = {'the', 'a', 'an', 'and', 'or', 'of', 'in', 'on', 'at', 'to', 'by', 'for', 'with', 'is', 'it', 'screensaver', 'wallpaper'}
        for w in words:
            if len(w) > 2 and w not in stop_words:
                tags.add(w)
    if not tags:
        tags.add('screensaver')
    return sorted(list(tags))

# Fields the GitHub bot and live metrics own. When both sides changed them, upstream wins.
UPSTREAM_OWNED_FIELDS = {'downloads', 'wilson', 'likes', 'dislikes'}

# Files rebuilt from screensavers.json on every sync. On a merge conflict they are
# taken from upstream and then regenerated, so their local versions are never needed.
GENERATED_CATALOG_FILES = {
    'screensavers.lite.json',
    'screensavers.min.json',
    'screensavers.unified.lite.json',
    'collections.lite.json',
    'CREDITS.md',
}

_MISSING = object()

def _index_by_id(items):
    return {str(i['id']): i for i in items if isinstance(i, dict) and i.get('id')}

def _merge_item_fields(iid, base, ours, theirs, conflicts):
    """Three-way merge of one screensaver's fields. Returns the merged dict."""
    out = {}
    for key in dict.fromkeys(list(ours) + list(theirs)):
        b = base.get(key, _MISSING)
        o = ours.get(key, _MISSING)
        t = theirs.get(key, _MISSING)
        if key in UPSTREAM_OWNED_FIELDS:
            val = t if t is not _MISSING else o
        elif o == t:
            val = o
        elif o == b:
            val = t          # only upstream changed it (or removed it)
        elif t == b:
            val = o          # only studio changed it
        else:
            val = o          # both changed: keep the studio's edit, report it
            conflicts.append(f"{iid}.{key}")
        if val is not _MISSING:
            out[key] = val
    return out

def merge_catalog_items(base_items, ours_items, theirs_items):
    """Three-way merge of screensaver lists keyed by id.

    base_items: last common version (may be empty), ours_items: local studio copy,
    theirs_items: upstream copy on GitHub. Returns (merged_list, conflict_names).
    Items added or removed on either side are kept or removed accordingly.
    """
    base = _index_by_id(base_items or [])
    ours = _index_by_id(ours_items or [])
    theirs = _index_by_id(theirs_items or [])
    merged, conflicts, seen = [], [], set()

    for item in ours_items or []:
        if not (isinstance(item, dict) and item.get('id')):
            merged.append(item)
            continue
        iid = str(item['id'])
        seen.add(iid)
        if iid not in theirs:
            if iid in base:
                continue                      # upstream removed it
            merged.append(item)               # added locally
            continue
        merged.append(_merge_item_fields(iid, base.get(iid, {}), item, theirs[iid], conflicts))

    for item in theirs_items or []:
        if not (isinstance(item, dict) and item.get('id')):
            continue
        iid = str(item['id'])
        if iid in seen:
            continue
        if iid in base:
            continue                          # studio removed it
        merged.append(item)                   # new upstream submission
    return merged, conflicts

def merge_catalog_json_text(base_text, ours_text, theirs_text):
    """Merge three versions of screensavers.json (as text). Returns (text, conflicts)."""
    def parse(text):
        return json.loads(text) if text and text.strip() else []
    merged, conflicts = merge_catalog_items(parse(base_text), parse(ours_text), parse(theirs_text))
    return json.dumps(merged, indent=2, ensure_ascii=False), conflicts

def pull_latest():
    """Bring the local catalog up to date with GitHub without losing studio edits.

    Merges origin/main into the local branch. Conflicts in screensavers.json are
    merged field by field (see merge_catalog_items); generated files take upstream
    and are rebuilt by the sync. Any other conflict aborts the merge.
    Uncommitted local changes are stashed and restored.
    Returns (ok, message); never raises.
    """
    import subprocess

    def git(*args):
        return subprocess.run(['git', *args], cwd=REPO_ROOT, capture_output=True,
                              encoding='utf-8', errors='replace', timeout=120)

    def show_stage(stage, rel):
        proc = git('show', f':{stage}:{rel}')
        return proc.stdout if proc.returncode == 0 else None

    stashed = False
    try:
        fetch = git('fetch', 'origin', 'main')
        if fetch.returncode != 0:
            msg = (fetch.stderr or fetch.stdout).strip() or 'git fetch failed'
            print(f"Warning: could not fetch latest catalog from GitHub:\n{msg}")
            return False, msg

        if git('merge-base', '--is-ancestor', 'origin/main', 'HEAD').returncode == 0:
            print("  Catalog up to date with GitHub")
            return True, "Already up to date with GitHub"

        if git('status', '--porcelain', '--untracked-files=no').stdout.strip():
            stash = git('stash', 'push', '-m', 'catalog-studio-sync')
            if stash.returncode != 0:
                msg = (stash.stderr or stash.stdout).strip()
                return False, f"could not stash local changes: {msg}"
            stashed = True

        merge = git('merge', '--no-edit', 'origin/main')
        if merge.returncode != 0:
            unmerged = git('diff', '--name-only', '--diff-filter=U').stdout.split()
            mergeable = GENERATED_CATALOG_FILES | {'screensavers.json'}
            if not unmerged or any(f not in mergeable for f in unmerged):
                msg = (merge.stderr or merge.stdout).strip() or 'merge failed'
                git('merge', '--abort')
                if stashed:
                    git('stash', 'pop')
                print(f"Warning: could not merge latest catalog from GitHub:\n{msg}")
                return False, msg

            all_conflicts = []
            for rel in unmerged:
                if rel == 'screensavers.json':
                    text, conflicts = merge_catalog_json_text(
                        show_stage(1, rel), show_stage(2, rel), show_stage(3, rel))
                    with open(os.path.join(REPO_ROOT, rel), 'w', encoding='utf-8') as f:
                        f.write(text)
                    all_conflicts.extend(conflicts)
                else:
                    git('checkout', '--theirs', '--', rel)
                git('add', '--', rel)

            commit = git('commit', '--no-edit')
            if commit.returncode != 0:
                msg = (commit.stderr or commit.stdout).strip() or 'merge commit failed'
                git('merge', '--abort')
                if stashed:
                    git('stash', 'pop')
                return False, msg
            if all_conflicts:
                print(f"Note: {len(all_conflicts)} field(s) changed on both sides; kept the studio's value: "
                      + ", ".join(all_conflicts[:20]))

        if stashed:
            pop = git('stash', 'pop')
            if pop.returncode != 0:
                msg = (pop.stderr or pop.stdout).strip()
                return False, ("merged with GitHub, but restoring your uncommitted changes conflicted. "
                               f"They are kept in the stash (git stash list). Details: {msg}")
        print("  Catalog merged with latest GitHub changes")
        return True, "Merged latest GitHub changes"
    except Exception as e:
        print(f"Warning: catalog pull failed: {e}")
        return False, f"catalog pull failed: {e}"

def sync_all_catalog():
    """
    Comprehensive Catalog Sync:
    1. Normalizes all catalog metadata and category formats.
    2. Verifies on-disk master images and auto-generates any missing thumbnails.
    3. Normalizes URL pointers to match actual file extensions (.png vs .jpg).
    4. Detects unlinked/orphan images on disk.
    5. Regenerates CREDITS.md.
    6. Creates an automatic snapshot backup and saves cleaned screensavers.json.
    """
    pulled, pull_msg = pull_latest()
    if not pulled:
        return {
            "success": False,
            "error": f"Could not pull latest catalog from GitHub, so sync was stopped to avoid overwriting newer screensavers. Details: {pull_msg}",
            "git": {"committed": False, "pushed": False, "message": pull_msg},
        }
    catalog = load_catalog()
    create_backup()

    thumbnails_regenerated = 0
    urls_normalized = 0
    missing_images = []
    
    catalog_ids = set()

    for item in catalog:
        item_id = item.get('id')
        if not item_id:
            continue
        catalog_ids.add(item_id)

        # Normalize category: merge Fine Art into Art and deduplicate
        cur_cat = item.get('category')
        if cur_cat:
            if isinstance(cur_cat, list):
                new_cat = []
                seen_cat = set()
                for c in cur_cat:
                    c_str = str(c).strip()
                    if c_str.lower() == "fine art":
                        c_str = "Art"
                    if c_str and c_str.lower() not in seen_cat:
                        seen_cat.add(c_str.lower())
                        new_cat.append(c_str)
                item['category'] = new_cat if len(new_cat) > 1 else (new_cat[0] if new_cat else "Art")
            elif isinstance(cur_cat, str):
                item['category'] = "Art" if cur_cat.strip().lower() == "fine art" else cur_cat.strip()

        # Normalize tags
        cur_tags = item.get('tags') or []
        if isinstance(cur_tags, str):
            cur_tags = [t.strip().lower() for t in cur_tags.split(',') if t.strip()]
        elif isinstance(cur_tags, list):
            cur_tags = [str(t).strip().lower() for t in cur_tags if str(t).strip()]
        else:
            cur_tags = []
        if not cur_tags:
            cur_tags = generate_default_tags(item.get('title', ''), item.get('category'))
        item['tags'] = sorted(list(set(cur_tags)))

        # Detect actual file extension on disk
        ext = None
        for candidate_ext in ['png', 'jpg', 'jpeg', 'webp']:
            if os.path.exists(os.path.join(IMAGES_DIR, f"{item_id}.{candidate_ext}")):
                ext = candidate_ext
                break

        if ext:
            expected_full_rel = f"images/{item_id}.{ext}"
            expected_thumb_rel = f"images/thumbnails/{item_id}.{ext}"
            expected_full_url = GITHUB_RAW_BASE + expected_full_rel
            expected_thumb_url = GITHUB_RAW_BASE + expected_thumb_rel

            # Normalize URLs if needed
            if item.get('fullUrl') != expected_full_url or item.get('thumbnailUrl') != expected_thumb_url:
                item['fullUrl'] = expected_full_url
                item['thumbnailUrl'] = expected_thumb_url
                urls_normalized += 1

            # Check if thumbnail exists, if not, auto-generate from master image
            thumb_path = os.path.join(REPO_ROOT, expected_thumb_rel)
            master_path = os.path.join(REPO_ROOT, expected_full_rel)

            if not os.path.exists(thumb_path) and PIL_AVAILABLE and os.path.exists(master_path):
                try:
                    with Image.open(master_path) as m_img:
                        if ext == 'png' and m_img.mode != 'RGBA':
                            m_img = m_img.convert('RGBA')
                        elif ext != 'png' and m_img.mode != 'RGB':
                            m_img = m_img.convert('RGB')
                        thumb_img = ImageOps.fit(m_img, (180, 240), Image.Resampling.LANCZOS)
                        if ext == 'png':
                            try:
                                thumb_quant = thumb_img.quantize(colors=256, method=Image.Quantize.FASTOCTREE)
                                thumb_quant.save(thumb_path, 'PNG', optimize=True)
                            except Exception:
                                thumb_img.save(thumb_path, 'PNG', optimize=True)
                        else:
                            thumb_img.save(thumb_path, 'JPEG', quality=78, optimize=True)
                        thumbnails_regenerated += 1
                except Exception as e:
                    print(f"Error regenerating thumbnail for {item_id}: {e}")

            # Check if transparent - handle plugin thumbnail
            cat_val = item.get('category', [])
            cat_str = ' '.join(cat_val) if isinstance(cat_val, list) else str(cat_val)
            is_transparent = 'transparent' in cat_str.lower() or ext == 'png' or item.get('ext') == 'png'
            plugin_thumb_rel = f"images/thumbnails/plugin/{item_id}.png"
            plugin_thumb_path = os.path.join(REPO_ROOT, plugin_thumb_rel)
            expected_plugin_url = GITHUB_RAW_BASE + plugin_thumb_rel

            if is_transparent:
                # Ensure plugin thumbnail exists on disk
                if (not os.path.exists(plugin_thumb_path) or os.path.getsize(plugin_thumb_path) == 0) and PIL_AVAILABLE and os.path.exists(master_path):
                    try:
                        with Image.open(master_path) as m_img:
                            if m_img.mode != 'RGBA':
                                m_img = m_img.convert('RGBA')
                            plugin_thumb_img = composite_over_checkerboard(m_img, 180, 240)
                            plugin_thumb_img.save(plugin_thumb_path, 'PNG', optimize=True)
                            thumbnails_regenerated += 1
                    except Exception as e:
                        print(f"Error generating plugin thumbnail for {item_id}: {e}")

                if os.path.exists(plugin_thumb_path):
                    if item.get('pluginThumbnailUrl') != expected_plugin_url:
                        item['pluginThumbnailUrl'] = expected_plugin_url
                        urls_normalized += 1
            else:
                # Non-transparent item: remove any bogus pluginThumbnailUrl pointing to jpg or non-plugin files
                if 'pluginThumbnailUrl' in item:
                    item.pop('pluginThumbnailUrl', None)
                    urls_normalized += 1
                if os.path.exists(plugin_thumb_path):
                    try:
                        os.remove(plugin_thumb_path)
                    except Exception:
                        pass
        else:
            missing_images.append(item_id)

    # Rebuild credits markdown
    rebuild_credits_file(catalog)

    # Clean up orphan images if they are no longer in the catalog
    orphan_images = []
    orphans_removed = 0
    if os.path.exists(IMAGES_DIR):
        for f in os.listdir(IMAGES_DIR):
            p = os.path.join(IMAGES_DIR, f)
            if os.path.isfile(p):
                base_name = os.path.splitext(f)[0]
                if base_name not in catalog_ids:
                    orphan_images.append(f)
                    try:
                        os.remove(p)
                        orphans_removed += 1
                    except Exception:
                        pass

    if os.path.exists(THUMBS_DIR):
        for f in os.listdir(THUMBS_DIR):
            p = os.path.join(THUMBS_DIR, f)
            if os.path.isfile(p):
                base_name = os.path.splitext(f)[0]
                if base_name not in catalog_ids:
                    try:
                        os.remove(p)
                    except Exception:
                        pass

    # Merge live ratings before saving
    try:
        merge_ratings_into_catalog(catalog, fetch_live_ratings(force_refresh=True))
    except Exception as e:
        print(f"Warning merging ratings: {e}")

    # Save cleaned catalog
    save_catalog(catalog)

    try:
        from generate_catalogs import generate_catalogs
        generate_catalogs()
    except Exception as e:
        print(f"Warning generating optimized catalogs: {e}")

    try:
        from build_collection_covers import build_all_collection_covers
        build_all_collection_covers()
    except Exception as e:
        print(f"Warning generating collection covers: {e}")

    # Git commit and push (including deletions)
    git_result = {"committed": False, "pushed": False, "message": ""}
    import subprocess
    try:
        # Stage all catalog, collections, credits, and image changes/deletions
        subprocess.run(['git', 'add', '-A', 'screensavers.json', 'screensavers.lite.json', 'screensavers.min.json', 'screensavers.unified.lite.json', 'collections.json', 'collections.lite.json', 'CREDITS.md', 'images/'], cwd=REPO_ROOT, check=True)

        # Check if there are staged git changes
        status_proc = subprocess.run(['git', 'status', '--porcelain'], cwd=REPO_ROOT, capture_output=True, text=True)
        has_changes = bool(status_proc.stdout.strip())
        
        if has_changes:
            # Commit
            commit_msg = f"Sync catalog, images, and credits ({len(catalog)} screensavers)"
            commit_proc = subprocess.run(['git', 'commit', '-m', commit_msg], cwd=REPO_ROOT, capture_output=True, text=True)
            git_result["committed"] = True
            
            # Push
            push_proc = subprocess.run(['git', 'push'], cwd=REPO_ROOT, capture_output=True, text=True)
            if push_proc.returncode == 0:
                git_result["pushed"] = True
                git_result["message"] = "Changes & removals successfully committed and pushed to GitHub!"
            else:
                git_result["message"] = f"Committed locally, but git push returned: {push_proc.stderr.strip() or push_proc.stdout.strip()}"
        else:
            # Try to push any existing unpushed commits if clean working tree
            push_proc = subprocess.run(['git', 'push'], cwd=REPO_ROOT, capture_output=True, text=True)
            if push_proc.returncode == 0:
                git_result["pushed"] = True
                git_result["message"] = "Working directory was clean. Pushed latest commits to GitHub!"
            else:
                git_result["message"] = f"Nothing new to commit, but git push failed: {push_proc.stderr.strip() or push_proc.stdout.strip()}"
    except Exception as e:
        git_result["message"] = f"Git operation failed: {e}"

    return {
        "success": True,
        "total_items": len(catalog),
        "urls_normalized": urls_normalized,
        "thumbnails_regenerated": thumbnails_regenerated,
        "missing_master_images": missing_images,
        "orphan_image_files": orphan_images,
        "credits_synced": True,
        "git": git_result
    }

def process_and_save_image(image_bytes, item_id, is_png=False):
    """Resize image to master (1860x2480) and thumb (600x800) and save to disk."""
    if not PIL_AVAILABLE:
        raise RuntimeError("Pillow is required for image processing.")

    Image.MAX_IMAGE_PIXELS = 50_000_000
    ALLOWED_FORMATS = {'JPEG', 'PNG', 'WEBP', 'BMP', 'MPO'}
    img_stream = BytesIO(image_bytes)
    try:
        verify_img = Image.open(img_stream)
        detected_format = verify_img.format
        verify_img.verify()
    except Exception as exc:
        raise ValueError(f"Invalid or corrupted image structure: {exc}")

    if detected_format not in ALLOWED_FORMATS:
        raise ValueError(f"Unsupported format '{detected_format}'. Only standard raster images (JPEG, PNG, WebP) are allowed.")

    img_stream.seek(0)
    try:
        img = Image.open(img_stream)
        img.load()
    except Exception as exc:
        raise ValueError(f"Failed to decode image raster: {exc}")

    if img.width < 200 or img.height < 200:
        raise ValueError(f"Image dimensions ({img.width}x{img.height} px) are too small. Minimum resolution is 200x200 px.")
    
    # Determine if transparency should be preserved
    has_alpha = ('A' in img.getbands()) or (img.mode == 'RGBA') or (img.info.get('transparency') is not None) or is_png
    ext = "png" if (has_alpha or is_png) else "jpg"

    full_rel_path = f"images/{item_id}.{ext}"
    thumb_rel_path = f"images/thumbnails/{item_id}.{ext}"
    full_abs_path = os.path.join(REPO_ROOT, full_rel_path)
    thumb_abs_path = os.path.join(REPO_ROOT, thumb_rel_path)

    # Master: 1860 x 2480 (3:4 ratio)
    # Thumbnail: 180 x 240 (3:4 ratio) optimized for fast e-ink transfers
    plugin_thumb_rel_path = None
    if has_alpha:
        if img.mode != 'RGBA':
            img = img.convert('RGBA')
        
        master_img = ImageOps.fit(img, (1860, 2480), Image.Resampling.LANCZOS)
        thumb_img = ImageOps.fit(img, (180, 240), Image.Resampling.LANCZOS)
        
        master_img.save(full_abs_path, 'PNG', optimize=True)
        # Quantize thumbnail to 8-bit palette with alpha for 85%+ smaller file size
        try:
            thumb_quant = thumb_img.quantize(colors=256, method=Image.Quantize.FASTOCTREE)
            thumb_quant.save(thumb_abs_path, 'PNG', optimize=True)
        except Exception:
            thumb_img.save(thumb_abs_path, 'PNG', optimize=True)

        # Generate checkerboard composite plugin thumbnail (180 x 240 RGB)
        plugin_thumb_rel_path = f"images/thumbnails/plugin/{item_id}.png"
        plugin_thumb_abs_path = os.path.join(REPO_ROOT, plugin_thumb_rel_path)
        try:
            plugin_thumb_img = composite_over_checkerboard(img, 180, 240)
            plugin_thumb_img.save(plugin_thumb_abs_path, 'PNG', optimize=True)
        except Exception as e:
            print(f"Warning: Failed to generate plugin thumbnail for {item_id}: {e}")
    else:
        if img.mode != 'RGB':
            img = img.convert('RGB')
            
        master_img = ImageOps.fit(img, (1860, 2480), Image.Resampling.LANCZOS)
        thumb_img = ImageOps.fit(img, (180, 240), Image.Resampling.LANCZOS)
        
        master_img.save(full_abs_path, 'JPEG', quality=92)
        thumb_img.save(thumb_abs_path, 'JPEG', quality=78, optimize=True)

        # Remove old plugin thumbnail if switching from transparent to non-transparent
        old_plugin_thumb = os.path.join(REPO_ROOT, f"images/thumbnails/plugin/{item_id}.png")
        if os.path.exists(old_plugin_thumb):
            try:
                os.remove(old_plugin_thumb)
            except Exception:
                pass

    # If the extension changed (e.g. was jpg, now png or vice-versa), clean up old file if exists
    other_ext = "jpg" if ext == "png" else "png"
    for old_path in [os.path.join(REPO_ROOT, f"images/{item_id}.{other_ext}"),
                     os.path.join(REPO_ROOT, f"images/thumbnails/{item_id}.{other_ext}")]:
        if os.path.exists(old_path):
            try:
                os.remove(old_path)
            except Exception:
                pass

    res = {
        "fullRel": full_rel_path,
        "thumbRel": thumb_rel_path,
        "fullUrl": GITHUB_RAW_BASE + full_rel_path,
        "thumbnailUrl": GITHUB_RAW_BASE + thumb_rel_path,
        "format": ext
    }
    if plugin_thumb_rel_path:
        res["pluginThumbRel"] = plugin_thumb_rel_path
        res["pluginThumbnailUrl"] = GITHUB_RAW_BASE + plugin_thumb_rel_path
    return res

def bulk_add_screensavers(items):
    """
    Bulk process and add multiple screensavers to the catalog.
    Handles image resizing, slugification, deduplication, auto-tagging,
    credits regeneration, and catalog persistence.
    """
    catalog = load_catalog()
    existing_ids = {x.get('id') for x in catalog}
    added = []
    errors = []

    for i, raw_item in enumerate(items):
        title = (raw_item.get('title') or '').strip()
        filename = raw_item.get('filename') or ''
        local_file = raw_item.get('localFilePath') or ''

        if not title:
            if filename:
                title = clean_filename_to_title(filename)
            elif local_file:
                title = clean_filename_to_title(os.path.basename(local_file))
            else:
                title = f"Screensaver {int(time.time())}-{i+1}"

        item_id = generate_unique_id(title, existing_ids)
        existing_ids.add(item_id)

        try:
            # Image acquisition
            image_data = raw_item.get('imageData')
            image_url = raw_item.get('imageUrl')
            is_png = raw_item.get('isPng', False)

            raw_bytes = None
            if local_file:
                local_file = local_file.strip().strip('"\'')
                if not os.path.isabs(local_file):
                    cand = os.path.normpath(os.path.join(REPO_ROOT, local_file))
                    if os.path.isfile(cand):
                        local_file = cand
                if not os.path.isfile(local_file):
                    raise FileNotFoundError(f"Local file does not exist: {local_file}")
                with open(local_file, 'rb') as f:
                    raw_bytes = f.read()
                if local_file.lower().endswith('.png'):
                    is_png = True
            elif image_data:
                if ',' in image_data:
                    image_data = image_data.split(',', 1)[1]
                raw_bytes = base64.b64decode(image_data)
            elif image_url:
                req = urllib.request.Request(image_url, headers={'User-Agent': 'Mozilla/5.0'})
                with urllib.request.urlopen(req, timeout=20) as resp:
                    raw_bytes = resp.read()
                if image_url.lower().endswith('.png'):
                    is_png = True

            if not raw_bytes:
                raise ValueError("No image data or file path provided")

            img_res = process_and_save_image(raw_bytes, item_id, is_png=is_png)

            # Category normalization
            cat_input = raw_item.get('category')
            if isinstance(cat_input, list):
                raw_cats = [str(c).strip() for c in cat_input if str(c).strip()]
            elif isinstance(cat_input, str) and cat_input.strip():
                raw_cats = [c.strip() for c in cat_input.split(',') if c.strip()]
            else:
                raw_cats = ['Nature']
            cat_list = []
            seen_c = set()
            for c in raw_cats:
                c_clean = "Art" if c.lower() == "fine art" else c
                if c_clean and c_clean.lower() not in seen_c:
                    seen_c.add(c_clean.lower())
                    cat_list.append(c_clean)
            category_val = cat_list if len(cat_list) > 1 else (cat_list[0] if cat_list else 'Nature')

            # Tags normalization
            tag_input = raw_item.get('tags')
            if isinstance(tag_input, list):
                tags_list = [str(t).strip().lower() for t in tag_input if str(t).strip()]
            elif isinstance(tag_input, str) and tag_input.strip():
                tags_list = [t.strip().lower() for t in tag_input.split(',') if t.strip()]
            else:
                tags_list = []
            if not tags_list:
                tags_list = generate_default_tags(title, category_val)
            tags_list = sorted(list(set(tags_list)))

            author = (raw_item.get('author') or 'Community Share').strip()
            license_name = (raw_item.get('license') or 'Community Share').strip()
            attribution = (raw_item.get('attribution') or author or 'Community Share').strip()

            new_item = {
                "id": item_id,
                "title": title,
                "author": author,
                "category": category_val,
                "compatibility": ["Kindle", "Kobo", "Boox", "PocketBook"],
                "thumbnailUrl": img_res['thumbnailUrl'],
                "fullUrl": img_res['fullUrl'],
                "license": license_name,
                "attribution": attribution,
                "tags": tags_list,
                "dateAdded": raw_item.get('dateAdded') or datetime.now().strftime('%Y-%m-%d'),
                "downloads": 0,
                "likes": 0
            }
            if img_res.get('pluginThumbnailUrl'):
                new_item['pluginThumbnailUrl'] = img_res['pluginThumbnailUrl']
            if raw_item.get('sourceUrl'):
                new_item['sourceUrl'] = raw_item['sourceUrl'].strip()
            if raw_item.get('featured'):
                new_item['featured'] = True
                if raw_item.get('featuredUntil'):
                    new_item['featuredUntil'] = str(raw_item['featuredUntil']).strip()
                if raw_item.get('featuredPriority'):
                    new_item['featuredPriority'] = int(raw_item['featuredPriority'])

            catalog.append(new_item)
            added.append(new_item)
        except Exception as exc:
            errors.append({"index": i, "title": title, "error": str(exc)})

    if added:
        save_catalog(catalog)
        rebuild_credits_file(catalog)
        try:
            from generate_catalogs import generate_catalogs
            generate_catalogs()
        except Exception:
            pass

    return {
        "success": True,
        "addedCount": len(added),
        "failedCount": len(errors),
        "items": added,
        "errors": errors,
        "totalCatalog": len(catalog)
    }


class CatalogStudioHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        # Default directory for static serving fallback
        super().__init__(*args, directory=REPO_ROOT, **kwargs)

    def end_headers(self):
        # Disable caching for API and image requests in the studio so changes show immediately
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def proxy_submit_json(self, method, api_path, body=None):
        status, data, ctype = submit_api(method, api_path, body)
        if "json" not in ctype:
            msg = "Not signed in to the submissions service. Set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET (see submissions-worker/README.md)."
            if status in (200, 302, 401, 403):
                self.send_json({"ok": False, "error": msg}, status=502)
            else:
                self.send_json({"ok": False, "error": f"Submissions service returned HTTP {status}"}, status=502)
            return
        self.send_response(status or 502)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_pending_get(self, path, parsed):
        """Pending tab: read the review queue. Returns True if handled."""
        if path == '/api/pending/status':
            self.send_json({"ok": True, "configured": submit_api_configured(), "url": SUBMIT_API_URL})
            return True
        if path == '/api/pending':
            status = urllib.parse.parse_qs(parsed.query).get('status', ['pending'])[0]
            if status not in ('pending', 'approved', 'rejected', 'unverified'):
                status = 'pending'
            self.proxy_submit_json('GET', f'/admin/api/queue?status={status}')
            return True
        if path.startswith('/api/pending/image/'):
            sub_id = path.rsplit('/', 1)[-1]
            if not SUBMIT_ID_RE.match(sub_id):
                self.send_error(404)
                return True
            status, data, ctype = submit_api('GET', f'/admin/api/image/{sub_id}')
            if status != 200 or not ctype.startswith('image/'):
                self.send_error(404)
                return True
            self.send_response(200)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'private, max-age=300')
            self.end_headers()
            self.wfile.write(data)
            return True
        return False

    def handle_pending_post(self, path, payload):
        """Pending tab: edit, approve, reject or try publishing again. Returns True if handled."""
        m = re.match(r'^/api/pending/([0-9a-f]{16})/(update|approve|reject|retry)$', path)
        if not m:
            return False
        # A custom header that browsers only send from this page (blocks cross-site form posts).
        if self.headers.get('X-Studio-Request') != '1':
            self.send_json({"ok": False, "error": "Missing X-Studio-Request header"}, status=403)
            return True
        sub_id, action = m.groups()
        if action == 'update':
            fields = {k: payload[k] for k in ('title', 'author', 'authorUrl', 'category', 'tags') if k in payload}
            self.proxy_submit_json('PATCH', f'/admin/api/sub/{sub_id}', fields)
        elif action in ('approve', 'retry'):
            self.proxy_submit_json('POST', f'/admin/api/sub/{sub_id}/{action}', {})
        else:
            self.proxy_submit_json('POST', f'/admin/api/sub/{sub_id}/reject', {"reason": str(payload.get('reason') or '')[:300]})
        return True

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path.startswith('/api/pending') and self.handle_pending_get(path, parsed):
            return

        # API: Catalog Data
        if path == '/api/catalog':
            query_params = urllib.parse.parse_qs(parsed.query)
            refresh_downloads = query_params.get('refresh_downloads', ['0'])[0] in ['1', 'true', 'yes']

            catalog = load_catalog()
            ratings = fetch_live_ratings(force_refresh=refresh_downloads)
            stats_meta = merge_ratings_into_catalog(catalog, ratings)

            # Calculate categories and stats (supporting both list and string categories)
            cat_set = {'Abstract', 'Anime', 'Architecture', 'Art', 'Fantasy', 'Minimalist', 'Nature', 'Pop Culture', 'Quotes', 'Religion', 'Sci-Fi', 'Transparent'}
            for item in catalog:
                cat = item.get('category')
                if isinstance(cat, list):
                    for c in cat:
                        if c and str(c).strip():
                            cat_set.add(str(c).strip())
                elif isinstance(cat, str) and cat.strip():
                    for c in cat.split(','):
                        if c.strip():
                            cat_set.add(c.strip())

            categories = sorted(list(cat_set))
            
            backups = []
            if os.path.exists(BACKUPS_DIR):
                for f in sorted(os.listdir(BACKUPS_DIR), reverse=True):
                    if f.startswith("screensavers_") and f.endswith(".json"):
                        backups.append(f)

            featured_count = sum(1 for item in catalog if item.get('featured'))

            response_data = {
                "total": len(catalog),
                "featuredCount": featured_count,
                "totalDownloads": stats_meta["totalDownloads"],
                "lowPerformingCount": stats_meta["lowPerformingCount"],
                "categories": categories,
                "backups": backups,
                "items": catalog
            }
            self.send_json(response_data)
            return

        # API: Live ratings and download metrics
        if path == '/api/catalog/ratings':
            ratings = fetch_live_ratings(force_refresh=True)
            self.send_json(ratings)
            return

        # API: Collections
        if path == '/api/collections':
            collections = load_collections()
            self.send_json({"success": True, "collections": collections})
            return

        # API: Get AI prompt for a collection
        if path.startswith('/api/collections/') and path.endswith('/ai-prompt'):
            col_id = urllib.parse.unquote(path[len('/api/collections/'):-len('/ai-prompt')])
            collections = load_collections()
            col = next((c for c in collections if c.get('id') == col_id), None)
            if not col:
                self.send_error(404, f"Collection '{col_id}' not found")
                return
            catalog = load_catalog()
            catalog_map = {x['id']: x for x in catalog if x.get('id')}
            try:
                from build_collection_covers import build_ai_prompt_for_collection
                prompt = build_ai_prompt_for_collection(col, catalog_map)
                self.send_json({"success": True, "prompt": prompt})
            except Exception as e:
                self.send_json({"success": False, "error": str(e)}, status=500)
            return

        # API: Preview local image file (used by folder scan preview)
        if path == '/api/catalog/preview-local-image':
            query_params = urllib.parse.parse_qs(parsed.query)
            file_path = query_params.get('path', [''])[0].strip().strip('"\'')
            if file_path and not os.path.isabs(file_path):
                cand = os.path.normpath(os.path.join(REPO_ROOT, file_path))
                if os.path.isfile(cand):
                    file_path = cand
            if file_path and os.path.isfile(file_path):
                ext = os.path.splitext(file_path)[1].lower()
                content_type_map = {
                    '.png': 'image/png',
                    '.jpg': 'image/jpeg',
                    '.jpeg': 'image/jpeg',
                    '.webp': 'image/webp',
                    '.bmp': 'image/bmp'
                }
                if ext in content_type_map:
                    try:
                        with open(file_path, 'rb') as f:
                            data = f.read()
                        self.send_response(200)
                        self.send_header('Content-Type', content_type_map[ext])
                        self.send_header('Content-Length', str(len(data)))
                        self.end_headers()
                        self.wfile.write(data)
                        return
                    except Exception:
                        pass
            self.send_error(404, "File not found or not an image")
            return

        # Root goes to studio index.html
        if path == '/' or path == '/index.html' or path == '/studio' or path == '/studio/':
            studio_index = os.path.join(STUDIO_DIR, 'index.html')
            if os.path.exists(studio_index):
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.end_headers()
                with open(studio_index, 'rb') as f:
                    self.wfile.write(f.read())
                return

        # Check if file exists inside STUDIO_DIR (e.g. styles.css, app.js)
        # Strip leading slash or '/studio/' prefix
        rel_path = path.lstrip('/')
        if rel_path.startswith('studio/'):
            rel_path = rel_path[len('studio/'):]

        # Prioritize files in tools/studio/ (except for images/ or screensavers.json)
        if not path.startswith('/images/') and not path == '/screensavers.json':
            studio_file = os.path.join(STUDIO_DIR, rel_path)
            if os.path.isfile(studio_file):
                self.send_response(200)
                if studio_file.endswith('.css'):
                    self.send_header('Content-Type', 'text/css; charset=utf-8')
                elif studio_file.endswith('.js'):
                    self.send_header('Content-Type', 'application/javascript; charset=utf-8')
                elif studio_file.endswith('.html'):
                    self.send_header('Content-Type', 'text/html; charset=utf-8')
                elif studio_file.endswith('.json'):
                    self.send_header('Content-Type', 'application/json; charset=utf-8')
                elif studio_file.endswith('.png'):
                    self.send_header('Content-Type', 'image/png')
                elif studio_file.endswith('.jpg') or studio_file.endswith('.jpeg'):
                    self.send_header('Content-Type', 'image/jpeg')
                elif studio_file.endswith('.svg'):
                    self.send_header('Content-Type', 'image/svg+xml')
                self.end_headers()
                with open(studio_file, 'rb') as f:
                    self.wfile.write(f.read())
                return

        # Fallback to serving images or static files from repo root
        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        # Parse JSON body
        content_length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(content_length) if content_length > 0 else b'{}'
        try:
            payload = json.loads(body.decode('utf-8'))
        except Exception:
            payload = {}

        if path.startswith('/api/pending/') and self.handle_pending_post(path, payload):
            return

        # API: Save full catalog
        if path == '/api/catalog/save':
            if 'items' in payload and isinstance(payload['items'], list):
                save_catalog(payload['items'])
                self.send_json({"success": True, "count": len(payload['items'])})
                return
            self.send_error(400, "Invalid catalog items payload")
            return

        # API: Add new catalog item
        if path == '/api/catalog/item':
            catalog = load_catalog()
            new_item = payload.get('item')
            if not new_item or not new_item.get('title'):
                self.send_error(400, "Item and Title are required")
                return

            existing_ids = {x.get('id') for x in catalog}
            item_id = new_item.get('id')
            if not item_id:
                item_id = generate_unique_id(new_item['title'], existing_ids)
            else:
                original_id = item_id
                counter = 1
                while item_id in existing_ids:
                    item_id = f"{original_id}-{counter}"
                    counter += 1
            new_item['id'] = item_id

            # Handle image data if provided (base64 or remote URL)
            image_data = payload.get('imageData')
            image_url = payload.get('imageUrl')
            is_png = payload.get('isPng', False)

            if image_data:
                if ',' in image_data:
                    image_data = image_data.split(',', 1)[1]
                raw_bytes = base64.b64decode(image_data)
                img_res = process_and_save_image(raw_bytes, item_id, is_png=is_png)
                new_item['thumbnailUrl'] = img_res['thumbnailUrl']
                new_item['fullUrl'] = img_res['fullUrl']
                if img_res.get('pluginThumbnailUrl'):
                    new_item['pluginThumbnailUrl'] = img_res['pluginThumbnailUrl']
            elif image_url:
                req = urllib.request.Request(image_url, headers={'User-Agent': 'Mozilla/5.0'})
                with urllib.request.urlopen(req, timeout=20) as resp:
                    raw_bytes = resp.read()
                img_res = process_and_save_image(raw_bytes, item_id, is_png=image_url.lower().endswith('.png'))
                new_item['thumbnailUrl'] = img_res['thumbnailUrl']
                new_item['fullUrl'] = img_res['fullUrl']
                if img_res.get('pluginThumbnailUrl'):
                    new_item['pluginThumbnailUrl'] = img_res['pluginThumbnailUrl']
            else:
                # Default URLs if images not uploaded yet
                new_item.setdefault('thumbnailUrl', f"{GITHUB_RAW_BASE}images/thumbnails/{item_id}.jpg")
                new_item.setdefault('fullUrl', f"{GITHUB_RAW_BASE}images/{item_id}.jpg")

            new_item.setdefault('dateAdded', datetime.now().strftime('%Y-%m-%d'))
            new_item.setdefault('downloads', 0)
            new_item.setdefault('likes', 0)
            new_item.setdefault('compatibility', ["Kindle", "Kobo", "Boox", "PocketBook"])
            new_item.setdefault('license', "Community Share")
            new_item.setdefault('category', "Nature")

            # Ensure valid non-empty tags
            cur_tags = new_item.get('tags') or []
            if isinstance(cur_tags, str):
                cur_tags = [t.strip().lower() for t in cur_tags.split(',') if t.strip()]
            elif isinstance(cur_tags, list):
                cur_tags = [str(t).strip().lower() for t in cur_tags if str(t).strip()]
            else:
                cur_tags = []
            if not cur_tags:
                cur_tags = generate_default_tags(new_item['title'], new_item.get('category'))
            new_item['tags'] = sorted(list(set(cur_tags)))

            if new_item.get('featured'):
                new_item['featured'] = True
                if new_item.get('featuredUntil'):
                    new_item['featuredUntil'] = str(new_item['featuredUntil']).strip()
                if new_item.get('featuredPriority'):
                    new_item['featuredPriority'] = int(new_item['featuredPriority'])
            else:
                new_item.pop('featured', None)
                new_item.pop('featuredUntil', None)
                new_item.pop('featuredPriority', None)

            catalog.append(new_item)
            save_catalog(catalog)
            rebuild_credits_file(catalog)
            try:
                from generate_catalogs import generate_catalogs
                generate_catalogs()
            except Exception:
                pass
            self.send_json({"success": True, "item": new_item})
            return

        # API: Bulk add catalog items
        if path == '/api/catalog/bulk-add':
            items = payload.get('items', [])
            if not isinstance(items, list) or len(items) == 0:
                self.send_json({"success": False, "error": "No items provided in bulk-add payload"}, status=400)
                return
            result = bulk_add_screensavers(items)
            self.send_json(result)
            return

        # API: Scan local directory for image files
        if path == '/api/catalog/scan-folder':
            folder = payload.get('folder', '').strip().strip('"\'')
            if not folder:
                self.send_json({"success": False, "error": "Folder path is required"}, status=400)
                return
            if not os.path.isabs(folder):
                candidate = os.path.normpath(os.path.join(REPO_ROOT, folder))
                if os.path.isdir(candidate):
                    folder = candidate
            if not os.path.isdir(folder):
                self.send_json({"success": False, "error": f"Directory not found or inaccessible: '{folder}'"}, status=400)
                return

            valid_extensions = {'.png', '.jpg', '.jpeg', '.webp', '.bmp'}
            found_files = []
            try:
                for entry in os.scandir(folder):
                    if entry.is_file():
                        ext = os.path.splitext(entry.name)[1].lower()
                        if ext in valid_extensions:
                            size_bytes = entry.stat().st_size
                            title = clean_filename_to_title(entry.name)
                            found_files.append({
                                "filename": entry.name,
                                "path": os.path.abspath(entry.path),
                                "title": title,
                                "size": size_bytes,
                                "ext": ext.lstrip('.')
                            })
                found_files.sort(key=lambda x: x['filename'].lower())
                self.send_json({
                    "success": True,
                    "folder": folder,
                    "count": len(found_files),
                    "files": found_files
                })
                return
            except Exception as e:
                self.send_json({"success": False, "error": f"Failed scanning directory: {str(e)}"}, status=500)
                return

        # API: Replace image for existing item
        if path.startswith('/api/catalog/item/') and path.endswith('/replace-image'):
            parts = path.split('/')
            # /api/catalog/item/<id>/replace-image
            item_id = urllib.parse.unquote(parts[4])
            catalog = load_catalog()
            item = next((x for x in catalog if x.get('id') == item_id), None)
            if not item:
                self.send_error(404, f"Item '{item_id}' not found")
                return

            image_data = payload.get('imageData')
            image_url = payload.get('imageUrl')
            is_png = payload.get('isPng', False)

            try:
                if image_data:
                    import base64
                    if ',' in image_data:
                        image_data = image_data.split(',', 1)[1]
                    raw_bytes = base64.b64decode(image_data)
                    img_res = process_and_save_image(raw_bytes, item_id, is_png=is_png)
                elif image_url:
                    req = urllib.request.Request(image_url, headers={'User-Agent': 'Mozilla/5.0'})
                    with urllib.request.urlopen(req, timeout=20) as resp:
                        raw_bytes = resp.read()
                    img_res = process_and_save_image(raw_bytes, item_id, is_png=image_url.lower().endswith('.png'))
                else:
                    self.send_error(400, "No imageData or imageUrl provided")
                    return

                item['thumbnailUrl'] = img_res['thumbnailUrl']
                item['fullUrl'] = img_res['fullUrl']
                if img_res.get('pluginThumbnailUrl'):
                    item['pluginThumbnailUrl'] = img_res['pluginThumbnailUrl']
                elif 'pluginThumbnailUrl' in item:
                    item.pop('pluginThumbnailUrl', None)
                save_catalog(catalog)
                self.send_json({"success": True, "item": item, "image": img_res})
                return
            except Exception as e:
                self.send_json({"success": False, "error": str(e)}, status=500)
                return

        # API: Sync Downloads from live metrics
        if path == '/api/catalog/sync-downloads':
            ratings = fetch_live_ratings(force_refresh=True)
            catalog = load_catalog()
            stats_meta = merge_ratings_into_catalog(catalog, ratings)
            persist = payload.get('persist', False)
            if persist:
                save_catalog(catalog)
                try:
                    from generate_catalogs import generate_catalogs
                    generate_catalogs()
                except Exception:
                    pass
            self.send_json({
                "success": True,
                "total": len(catalog),
                "totalDownloads": stats_meta["totalDownloads"],
                "lowPerformingCount": stats_meta["lowPerformingCount"],
                "items": catalog
            })
            return

        # API: Sync Everything
        if path == '/api/catalog/sync-all':
            result = sync_all_catalog()
            self.send_json(result)
            return

        # API: Rebuild CREDITS.md
        if path == '/api/catalog/rebuild-credits':
            catalog = load_catalog()
            rebuild_credits_file(catalog)
            self.send_json({"success": True, "count": len(catalog)})
            return

        # API: Restore Backup
        if path == '/api/catalog/restore-backup':
            backup_name = payload.get('backup')
            if not backup_name:
                self.send_error(400, "Backup filename required")
                return
            backup_file = os.path.join(BACKUPS_DIR, os.path.basename(backup_name))
            if not os.path.exists(backup_file):
                self.send_error(404, "Backup file not found")
                return
            create_backup()  # backup current state before restoring
            shutil.copy2(backup_file, SCREENSAVERS_JSON)
            catalog = load_catalog()
            self.send_json({"success": True, "count": len(catalog), "restored": backup_name})
            return

        # API: Batch updates
        if path == '/api/catalog/batch':
            action = payload.get('action')
            target_ids = set(payload.get('ids', []))
            catalog = load_catalog()

            if action == 'delete':
                delete_files = payload.get('deleteFiles', False)
                if delete_files:
                    for item_id in target_ids:
                        for ext in ['jpg', 'png', 'jpeg', 'webp']:
                            for p in [os.path.join(IMAGES_DIR, f"{item_id}.{ext}"),
                                      os.path.join(THUMBS_DIR, f"{item_id}.{ext}"),
                                      os.path.join(PLUGIN_THUMBS_DIR, f"{item_id}.{ext}")]:
                                if os.path.exists(p):
                                    try:
                                        os.remove(p)
                                    except Exception:
                                        pass
                catalog = [x for x in catalog if x.get('id') not in target_ids]
                save_catalog(catalog)
                remove_items_from_collections(target_ids)
                rebuild_credits_file(catalog)
                try:
                    from generate_catalogs import generate_catalogs
                    generate_catalogs()
                except Exception:
                    pass
                self.send_json({"success": True, "deleted": len(target_ids), "remaining": len(catalog)})
                return
            elif action == 'add_category' or action == 'add_categories':
                new_cats = payload.get('categories') or []
                if isinstance(new_cats, str):
                    new_cats = [new_cats]
                for x in catalog:
                    if x.get('id') in target_ids:
                        cur_cat = x.get('category')
                        cats = []
                        if isinstance(cur_cat, list):
                            cats = [str(c).strip() for c in cur_cat if str(c).strip()]
                        elif isinstance(cur_cat, str) and cur_cat.strip():
                            cats = [c.strip() for c in cur_cat.split(',') if c.strip()]
                        
                        for nc in new_cats:
                            nc_clean = str(nc).strip()
                            if nc_clean.lower() == 'fine art':
                                nc_clean = 'Art'
                            if nc_clean and nc_clean not in cats and nc_clean.lower() not in [c.lower() for c in cats]:
                                cats.append(nc_clean)
                        
                        x['category'] = cats if len(cats) > 1 else (cats[0] if cats else 'General')
            elif action == 'remove_category':
                rem_cat = (payload.get('category') or '').strip()
                for x in catalog:
                    if x.get('id') in target_ids:
                        cur_cat = x.get('category')
                        cats = []
                        if isinstance(cur_cat, list):
                            cats = [str(c).strip() for c in cur_cat if str(c).strip()]
                        elif isinstance(cur_cat, str) and cur_cat.strip():
                            cats = [c.strip() for c in cur_cat.split(',') if c.strip()]
                        cats = [c for c in cats if c != rem_cat]
                        x['category'] = cats if len(cats) > 1 else (cats[0] if cats else 'General')
            elif action == 'set_category':
                cat = payload.get('category')
                if isinstance(cat, str) and cat.strip().lower() == 'fine art':
                    cat = 'Art'
                elif isinstance(cat, list):
                    normalized_cats = []
                    seen = set()
                    for c in cat:
                        c_str = 'Art' if str(c).strip().lower() == 'fine art' else str(c).strip()
                        if c_str and c_str.lower() not in seen:
                            seen.add(c_str.lower())
                            normalized_cats.append(c_str)
                    cat = normalized_cats if len(normalized_cats) > 1 else (normalized_cats[0] if normalized_cats else 'General')
                for x in catalog:
                    if x.get('id') in target_ids:
                        x['category'] = cat
            elif action == 'add_tags':
                new_tags = payload.get('tags') or []
                if isinstance(new_tags, str):
                    new_tags = [t.strip().lower() for t in new_tags.split(',') if t.strip()]
                for x in catalog:
                    if x.get('id') in target_ids:
                        cur_tags = x.get('tags') or []
                        if isinstance(cur_tags, str):
                            cur_tags = [t.strip().lower() for t in cur_tags.split(',') if t.strip()]
                        t_set = set(str(t).strip().lower() for t in cur_tags if str(t).strip())
                        for nt in new_tags:
                            nt_clean = str(nt).strip().lower()
                            if nt_clean:
                                t_set.add(nt_clean)
                        x['tags'] = sorted(list(t_set))
            elif action == 'remove_tag':
                rem_tag = (payload.get('tag') or '').strip().lower()
                for x in catalog:
                    if x.get('id') in target_ids:
                        cur_tags = x.get('tags') or []
                        if isinstance(cur_tags, str):
                            cur_tags = [t.strip().lower() for t in cur_tags.split(',') if t.strip()]
                        x['tags'] = [t for t in cur_tags if str(t).strip().lower() != rem_tag]
            elif action == 'set_license':
                license_val = payload.get('license')
                for x in catalog:
                    if x.get('id') in target_ids:
                        x['license'] = license_val
            elif action == 'feature':
                until = payload.get('featuredUntil')
                prio = payload.get('featuredPriority')
                for x in catalog:
                    if x.get('id') in target_ids:
                        x['featured'] = True
                        if until:
                            x['featuredUntil'] = str(until).strip()
                        elif 'featuredUntil' in x:
                            x.pop('featuredUntil', None)
                        if prio is not None:
                            x['featuredPriority'] = int(prio)
            elif action == 'unfeature':
                for x in catalog:
                    if x.get('id') in target_ids:
                        x['featured'] = False
                        x.pop('featuredUntil', None)
                        x.pop('featuredPriority', None)
            elif action == 'reorder_featured':
                ordered_ids = payload.get('orderedIds') or payload.get('ids') or []
                total = len(ordered_ids)
                for idx, item_id in enumerate(ordered_ids):
                    for x in catalog:
                        if x.get('id') == item_id:
                            x['featured'] = True
                            x['featuredPriority'] = (total - idx) * 10
                            break
                if payload.get('unfeaturedIds'):
                    for x in catalog:
                        if x.get('id') in payload['unfeaturedIds']:
                            x['featured'] = False
                            x.pop('featuredUntil', None)
                            x.pop('featuredPriority', None)
            elif action == 'add_to_collection':
                col_id = payload.get('collectionId')
                collections = load_collections()
                col = next((c for c in collections if c.get('id') == col_id), None)
                if not col:
                    self.send_error(404, f"Collection '{col_id}' not found")
                    return
                cur_items = list(col.get('items') or [])
                for tid in payload.get('ids', []):
                    tid_clean = str(tid).strip()
                    if tid_clean and tid_clean not in cur_items:
                        cur_items.append(tid_clean)
                if len(cur_items) > 50:
                    self.send_json({"success": False, "error": f"Cannot add items: collection would exceed the hard cap of 50 items (current: {len(col.get('items') or [])}, after adding: {len(cur_items)})."}, status=400)
                    return
                col['items'] = cur_items
                col['updatedAt'] = datetime.now().strftime("%Y-%m-%d")
                sync_collection_cover(col, force=False)
                save_collections(collections)
                try:
                    from generate_catalogs import generate_catalogs
                    generate_catalogs(fetch_remote=False)
                except Exception:
                    pass
                self.send_json({"success": True, "collection": col, "added": len(target_ids)})
                return
            elif action == 'remove_from_collection':
                col_id = payload.get('collectionId')
                collections = load_collections()
                col = next((c for c in collections if c.get('id') == col_id), None)
                if not col:
                    self.send_error(404, f"Collection '{col_id}' not found")
                    return
                rem_set = set(payload.get('ids', []))
                col['items'] = [i for i in (col.get('items') or []) if i not in rem_set]
                col['updatedAt'] = datetime.now().strftime("%Y-%m-%d")
                sync_collection_cover(col, force=False)
                save_collections(collections)
                try:
                    from generate_catalogs import generate_catalogs
                    generate_catalogs(fetch_remote=False)
                except Exception:
                    pass
                self.send_json({"success": True, "collection": col, "removed": len(target_ids)})
                return

            save_catalog(catalog)
            try:
                from generate_catalogs import generate_catalogs
                generate_catalogs()
            except Exception:
                pass
            self.send_json({"success": True, "updated": len(target_ids), "total": len(catalog)})
            return

        # API: Quick toggle / schedule featured for specific item
        if path.startswith('/api/catalog/item/') and path.endswith('/feature'):
            item_id = urllib.parse.unquote(path[len('/api/catalog/item/'):-len('/feature')])
            catalog = load_catalog()
            target_item = next((x for x in catalog if x.get('id') == item_id), None)
            if not target_item:
                self.send_error(404, f"Item '{item_id}' not found")
                return

            is_feat = payload.get('featured', True)
            until = payload.get('featuredUntil')
            prio = payload.get('featuredPriority')
            if is_feat:
                target_item['featured'] = True
                if until:
                    target_item['featuredUntil'] = str(until).strip()
                elif 'featuredUntil' in target_item:
                    target_item.pop('featuredUntil', None)
                if prio is not None:
                    target_item['featuredPriority'] = int(prio)
            else:
                target_item['featured'] = False
                target_item.pop('featuredUntil', None)
                target_item.pop('featuredPriority', None)

            save_catalog(catalog)
            try:
                from generate_catalogs import generate_catalogs
                generate_catalogs()
            except Exception:
                pass
            self.send_json({"success": True, "item": target_item})
            return

        # API: Create new collection
        if path == '/api/collections':
            title = (payload.get('title') or '').strip()
            if not title:
                self.send_json({"success": False, "error": "Title is required"}, status=400)
                return

            collections = load_collections()
            existing_ids = {c.get('id') for c in collections if c.get('id')}
            raw_id = (payload.get('id') or '').strip()
            col_id = raw_id if raw_id else generate_unique_id(title, existing_ids)
            if raw_id and raw_id in existing_ids:
                self.send_json({"success": False, "error": f"Collection with id '{raw_id}' already exists"}, status=400)
                return

            items = payload.get('items') or []
            if not isinstance(items, list):
                items = []
            if len(items) > 50:
                self.send_json({"success": False, "error": "Collection cannot have more than 50 items (hard cap)."}, status=400)
                return

            today_str = datetime.now().strftime("%Y-%m-%d")
            new_col = {
                "id": col_id,
                "title": title,
                "description": (payload.get('description') or '').strip(),
                "curator": (payload.get('curator') or 'Maintainer').strip(),
                "status": payload.get('status') if payload.get('status') in ['published', 'draft'] else 'draft',
                "items": items,
                "coverMode": payload.get('coverMode') or 'auto',
                "coverItemId": payload.get('coverItemId'),
                "coverLayout": clean_cover_layout(payload.get('coverLayout')),
                "coverItems": clean_cover_items(payload.get('coverItems'), items),
                "coverHash": "",
                "dateAdded": today_str,
                "updatedAt": today_str,
                "priority": int(payload.get('priority') or 0),
                "pinned": bool(payload.get('pinned')),
                **collection_featured_fields(payload),
                "from": payload.get('from') or None,
                "until": payload.get('until') or None
            }
            sync_collection_cover(new_col, force=True)
            collections.append(new_col)
            save_collections(collections)
            try:
                from generate_catalogs import generate_catalogs
                generate_catalogs(fetch_remote=False)
            except Exception:
                pass
            self.send_json({"success": True, "collection": new_col})
            return

        # API: Manage items inside a collection (add, remove, reorder)
        if path.startswith('/api/collections/') and path.endswith('/items'):
            col_id = urllib.parse.unquote(path[len('/api/collections/'):-len('/items')])
            collections = load_collections()
            col = next((c for c in collections if c.get('id') == col_id), None)
            if not col:
                self.send_error(404, f"Collection '{col_id}' not found")
                return

            action = payload.get('action')
            if action == 'add':
                new_ids = payload.get('items') or payload.get('ids') or []
                cur_items = list(col.get('items') or [])
                for nid in new_ids:
                    nid_str = str(nid).strip()
                    if nid_str and nid_str not in cur_items:
                        cur_items.append(nid_str)
                if len(cur_items) > 50:
                    self.send_json({"success": False, "error": f"Cannot add items: collection would exceed the hard cap of 50 items (current: {len(col.get('items') or [])}, after adding: {len(cur_items)})."}, status=400)
                    return
                col['items'] = cur_items
                col['updatedAt'] = datetime.now().strftime("%Y-%m-%d")
            elif action == 'remove':
                rem_ids = set(payload.get('items') or payload.get('ids') or [])
                col['items'] = [i for i in (col.get('items') or []) if i not in rem_ids]
                col['updatedAt'] = datetime.now().strftime("%Y-%m-%d")
            elif action == 'reorder':
                ordered_ids = payload.get('orderedIds') or []
                cur_set = set(col.get('items') or [])
                valid_ordered = [i for i in ordered_ids if i in cur_set]
                for i in (col.get('items') or []):
                    if i not in valid_ordered:
                        valid_ordered.append(i)
                if len(valid_ordered) > 50:
                    valid_ordered = valid_ordered[:50]
                col['items'] = valid_ordered
                col['updatedAt'] = datetime.now().strftime("%Y-%m-%d")
            else:
                self.send_json({"success": False, "error": f"Unknown action '{action}'"}, status=400)
                return

            sync_collection_cover(col, force=False)
            save_collections(collections)
            try:
                from generate_catalogs import generate_catalogs
                generate_catalogs(fetch_remote=False)
            except Exception:
                pass
            self.send_json({"success": True, "collection": col})
            return

        # API: Reorder collections themselves
        if path == '/api/collections/reorder':
            ordered_ids = payload.get('orderedIds') or []
            collections = load_collections()
            total = len(ordered_ids)
            col_map = {c.get('id'): c for c in collections}
            for idx, cid in enumerate(ordered_ids):
                if cid in col_map:
                    col_map[cid]['priority'] = (total - idx) * 10
                    col_map[cid]['updatedAt'] = datetime.now().strftime("%Y-%m-%d")
            save_collections(collections)
            try:
                from generate_catalogs import generate_catalogs
                generate_catalogs(fetch_remote=False)
            except Exception:
                pass
            self.send_json({"success": True, "collections": collections})
            return

        # API: Collection Cover Generation & Upload
        if path.startswith('/api/collections/') and path.endswith('/cover'):
            col_id = urllib.parse.unquote(path[len('/api/collections/'):-len('/cover')])
            collections = load_collections()
            col = next((c for c in collections if c.get('id') == col_id), None)
            if not col:
                self.send_error(404, f"Collection '{col_id}' not found")
                return

            mode = payload.get('mode') or 'auto'
            if mode not in ('auto', 'item', 'upload'):
                self.send_json({"success": False, "error": f"Unknown cover mode '{mode}'"}, status=400)
                return
            layout = clean_cover_layout(payload.get('layout') or col.get('coverLayout'))
            cover_item_id = payload.get('coverItemId') or col.get('coverItemId')
            image_b64 = payload.get('imageBase64')

            col['coverMode'] = mode
            col['coverLayout'] = layout
            if cover_item_id:
                col['coverItemId'] = cover_item_id

            try:
                from build_collection_covers import (
                    generate_cover_for_collection,
                    COL_IMAGES_DIR,
                    COL_THUMBS_DIR,
                    TARGET_W,
                    TARGET_H,
                    THUMB_W,
                    THUMB_H
                )
                if mode == 'upload' and image_b64:
                    if ',' in image_b64:
                        image_b64 = image_b64.split(',', 1)[1]
                    raw_bytes = base64.b64decode(image_b64)
                    from PIL import Image, ImageOps
                    img = Image.open(BytesIO(raw_bytes)).convert('RGB')
                    full = ImageOps.fit(img, (TARGET_W, TARGET_H), Image.Resampling.LANCZOS)
                    out_full = os.path.join(COL_IMAGES_DIR, f"{col_id}.jpg")
                    out_thumb = os.path.join(COL_THUMBS_DIR, f"{col_id}.jpg")
                    full.save(out_full, "JPEG", quality=85, optimize=True)
                    thumb = full.resize((THUMB_W, THUMB_H), Image.Resampling.LANCZOS)
                    thumb.save(out_thumb, "JPEG", quality=82, optimize=True)
                    col['coverHash'] = f"upload_{int(time.time())}"
                    col['updatedAt'] = datetime.now().strftime("%Y-%m-%d")
                    save_collections(collections)
                    self.send_json({"success": True, "mode": mode, "collection": col})
                    return
                else:
                    did_build, new_hash = generate_cover_for_collection(col, force=True, repick=True)
                    col['coverHash'] = new_hash
                    col['updatedAt'] = datetime.now().strftime("%Y-%m-%d")
                    save_collections(collections)
                    self.send_json({"success": True, "mode": mode, "collection": col})
                    return
            except Exception as e:
                self.send_json({"success": False, "error": f"Failed to build cover: {e}"}, status=500)
                return

        self.send_error(404, "Endpoint not found")

    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        # API: Update specific item /api/catalog/item/<id>
        if path.startswith('/api/catalog/item/'):
            item_id = urllib.parse.unquote(path[len('/api/catalog/item/'):])
            content_length = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(content_length)
            try:
                updates = json.loads(body.decode('utf-8'))
            except Exception:
                self.send_error(400, "Invalid JSON")
                return

            catalog = load_catalog()
            idx = next((i for i, x in enumerate(catalog) if x.get('id') == item_id), None)
            if idx is None:
                self.send_error(404, f"Item '{item_id}' not found")
                return

            existing = catalog[idx]
            new_id = updates.get('id', item_id).strip()

            # Handle ID rename if requested
            if new_id and new_id != item_id:
                # Check for conflict
                if any(x.get('id') == new_id for i, x in enumerate(catalog) if i != idx):
                    self.send_json({"success": False, "error": f"ID '{new_id}' already exists in catalog."}, status=400)
                    return
                # Rename associated image files
                for ext in ['jpg', 'png', 'jpeg', 'webp']:
                    old_full = os.path.join(IMAGES_DIR, f"{item_id}.{ext}")
                    new_full = os.path.join(IMAGES_DIR, f"{new_id}.{ext}")
                    if os.path.exists(old_full):
                        try:
                            os.rename(old_full, new_full)
                        except Exception:
                            pass

                    old_thumb = os.path.join(THUMBS_DIR, f"{item_id}.{ext}")
                    new_thumb = os.path.join(THUMBS_DIR, f"{new_id}.{ext}")
                    if os.path.exists(old_thumb):
                        try:
                            os.rename(old_thumb, new_thumb)
                        except Exception:
                            pass

                    old_plugin_thumb = os.path.join(PLUGIN_THUMBS_DIR, f"{item_id}.{ext}")
                    new_plugin_thumb = os.path.join(PLUGIN_THUMBS_DIR, f"{new_id}.{ext}")
                    if os.path.exists(old_plugin_thumb):
                        try:
                            os.rename(old_plugin_thumb, new_plugin_thumb)
                        except Exception:
                            pass

                # Update collections referencing renamed item
                rename_item_in_collections(item_id, new_id)

                # Update URL pointers
                if 'thumbnailUrl' in existing and item_id in existing['thumbnailUrl']:
                    updates['thumbnailUrl'] = existing['thumbnailUrl'].replace(f"/{item_id}.", f"/{new_id}.")
                if 'pluginThumbnailUrl' in existing and item_id in existing['pluginThumbnailUrl']:
                    updates['pluginThumbnailUrl'] = existing['pluginThumbnailUrl'].replace(f"/{item_id}.", f"/{new_id}.")
                if 'fullUrl' in existing and item_id in existing['fullUrl']:
                    updates['fullUrl'] = existing['fullUrl'].replace(f"/{item_id}.", f"/{new_id}.")

            # Apply updates
            if updates.get('featured'):
                updates['featured'] = True
                if updates.get('featuredUntil'):
                    updates['featuredUntil'] = str(updates['featuredUntil']).strip()
                if updates.get('featuredPriority'):
                    updates['featuredPriority'] = int(updates['featuredPriority'])
            elif 'featured' in updates and not updates.get('featured'):
                updates['featured'] = False
                existing.pop('featuredUntil', None)
                existing.pop('featuredPriority', None)

            existing.update(updates)
            catalog[idx] = existing
            save_catalog(catalog)
            try:
                from generate_catalogs import generate_catalogs
                generate_catalogs()
            except Exception:
                pass
            self.send_json({"success": True, "item": existing})
            return

        # API: Update collection /api/collections/<id>
        if path.startswith('/api/collections/'):
            col_id = urllib.parse.unquote(path[len('/api/collections/'):])
            content_length = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(content_length)
            try:
                updates = json.loads(body.decode('utf-8'))
            except Exception:
                self.send_error(400, "Invalid JSON")
                return

            collections = load_collections()
            col = next((c for c in collections if c.get('id') == col_id), None)
            if not col:
                self.send_error(404, f"Collection '{col_id}' not found")
                return

            for key in ['title', 'description', 'curator', 'status', 'coverMode', 'coverItemId', 'coverLayout', 'from', 'until']:
                if key in updates:
                    col[key] = updates[key]
            if 'coverLayout' in updates:
                col['coverLayout'] = clean_cover_layout(updates['coverLayout'])
            if 'items' in updates and isinstance(updates['items'], list):
                member_ids = updates['items']
            else:
                member_ids = col.get('items') or []
            if 'coverItems' in updates:
                col['coverItems'] = clean_cover_items(updates['coverItems'], member_ids)
            if 'pinned' in updates:
                col['pinned'] = bool(updates['pinned'])
            if 'priority' in updates:
                col['priority'] = int(updates['priority'] or 0)
            if 'featured' in updates:
                for key in ('featured', 'featuredUntil', 'featuredPriority'):
                    col.pop(key, None)
                col.update(collection_featured_fields(updates))
            if 'items' in updates and isinstance(updates['items'], list):
                if len(updates['items']) > 50:
                    self.send_json({"success": False, "error": "Collection cannot have more than 50 items (hard cap)."}, status=400)
                    return
                col['items'] = updates['items']

            col['updatedAt'] = datetime.now().strftime("%Y-%m-%d")
            sync_collection_cover(col, force=True)
            save_collections(collections)
            try:
                from generate_catalogs import generate_catalogs
                generate_catalogs(fetch_remote=False)
            except Exception:
                pass
            self.send_json({"success": True, "collection": col})
            return

        self.send_error(404, "Endpoint not found")

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        # API: Delete item /api/catalog/item/<id>?deleteFiles=1
        if path.startswith('/api/catalog/item/'):
            item_id = urllib.parse.unquote(path[len('/api/catalog/item/'):])
            query_params = urllib.parse.parse_qs(parsed.query)
            delete_files = query_params.get('deleteFiles', ['0'])[0] in ['1', 'true', 'yes']

            catalog = load_catalog()
            before_len = len(catalog)
            catalog = [x for x in catalog if x.get('id') != item_id]

            if len(catalog) == before_len:
                self.send_error(404, f"Item '{item_id}' not found")
                return

            if delete_files:
                for ext in ['jpg', 'png', 'jpeg', 'webp']:
                    for p in [os.path.join(IMAGES_DIR, f"{item_id}.{ext}"),
                              os.path.join(THUMBS_DIR, f"{item_id}.{ext}"),
                              os.path.join(PLUGIN_THUMBS_DIR, f"{item_id}.{ext}")]:
                        if os.path.exists(p):
                            try:
                                os.remove(p)
                            except Exception:
                                pass

            save_catalog(catalog)
            remove_items_from_collections(item_id)
            rebuild_credits_file(catalog)
            try:
                from generate_catalogs import generate_catalogs
                generate_catalogs(fetch_remote=False)
            except Exception:
                pass
            self.send_json({"success": True, "deletedId": item_id, "remaining": len(catalog)})
            return

        # API: Delete collection /api/collections/<id>?deleteFiles=1
        if path.startswith('/api/collections/'):
            col_id = urllib.parse.unquote(path[len('/api/collections/'):])
            collections = load_collections()
            before_len = len(collections)
            collections = [c for c in collections if c.get('id') != col_id]

            if len(collections) == before_len:
                self.send_error(404, f"Collection '{col_id}' not found")
                return

            query_params = urllib.parse.parse_qs(parsed.query)
            delete_files = query_params.get('deleteFiles', ['0'])[0] in ['1', 'true', 'yes']
            if delete_files:
                for p in [os.path.join(COLLECTIONS_IMAGES_DIR, f"{col_id}.jpg"),
                          os.path.join(COLLECTIONS_THUMBS_DIR, f"{col_id}.jpg")]:
                    if os.path.exists(p):
                        try:
                            os.remove(p)
                        except Exception:
                            pass

            save_collections(collections)
            try:
                from generate_catalogs import generate_catalogs
                generate_catalogs(fetch_remote=False)
            except Exception:
                pass
            self.send_json({"success": True, "deletedId": col_id, "remaining": len(collections)})
            return

        self.send_error(404, "Endpoint not found")

    def send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def run_server(port=5173, auto_open=True):
    pull_latest()
    server_address = ('127.0.0.1', port)
    try:
        httpd = HTTPServer(server_address, CatalogStudioHandler)
    except OSError:
        # If port is occupied, pick 5174 or 8080
        port = 8080
        server_address = ('127.0.0.1', port)
        httpd = HTTPServer(server_address, CatalogStudioHandler)

    url = f"http://127.0.0.1:{port}/"
    print("=" * 60)
    print("  STOREFRONT SCREENSAVERS - CATALOG MANAGEMENT STUDIO")
    print("=" * 60)
    print(f"  Server running locally at: {url}")
    print(f"  Managing catalog: {SCREENSAVERS_JSON}")
    print(f"  Backups directory: {BACKUPS_DIR}")
    print(f"  Images directory: {IMAGES_DIR}")
    print("=" * 60)
    print("  Press Ctrl+C in this terminal to stop the server.\n")

    if auto_open:
        try:
            webbrowser.open(url)
        except Exception:
            pass

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping Catalog Studio Server...")
        httpd.server_close()

if __name__ == '__main__':
    port = 5173
    if len(sys.argv) > 1 and sys.argv[1].isdigit():
        port = int(sys.argv[1])
    auto_open = '--no-open' not in sys.argv
    run_server(port=port, auto_open=auto_open)
