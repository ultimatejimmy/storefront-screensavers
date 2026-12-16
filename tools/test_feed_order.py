"""Tests for the unified feed order and the ReaderBackdrop sync guard."""

import os
import sys
import json
import tempfile
import unittest

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from generate_catalogs import order_unified_catalog
import sync_readerbackdrop as srb


def it(iid, **kw):
    d = {"id": iid, "title": iid}
    d.update(kw)
    return d


class TestOrderUnifiedCatalog(unittest.TestCase):
    def ids(self, items):
        return [x["id"] for x in items]

    def test_featured_first_without_readerbackdrop(self):
        # The live feed case: nothing from ReaderBackdrop, featured items buried in the middle
        items = [it("a", downloads=900), it("f1", featured=1, featuredPriority=10, downloads=1),
                 it("b", downloads=500), it("f2", featured=1, featuredPriority=20, downloads=1)]
        self.assertEqual(self.ids(order_unified_catalog(items, [])), ["f2", "f1", "a", "b"])

    def test_featured_ties_newest_first(self):
        items = [it("old", featured=1, dateAdded="2026-01-01"), it("new", featured=1, dateAdded="2026-12-01")]
        self.assertEqual(self.ids(order_unified_catalog(items, [])), ["new", "old"])

    def test_alternates_after_featured(self):
        sf = [it("f", featured=1), it("s1", downloads=30), it("s2", downloads=20), it("s3", downloads=10)]
        rb = [it("rb-1", downloads=300), it("rb-2", downloads=200)]
        self.assertEqual(self.ids(order_unified_catalog(sf, rb)), ["f", "s1", "rb-1", "s2", "rb-2", "s3"])

    def test_rb_items_inside_own_catalog_alternate(self):
        # Four rb- images live in screensavers.json even with no ReaderBackdrop file
        sf = [it("s1", downloads=30), it("rb-a", downloads=100), it("s2", downloads=20), it("s3", downloads=10)]
        self.assertEqual(self.ids(order_unified_catalog(sf, [])), ["s1", "rb-a", "s2", "s3"])

    def test_featured_readerbackdrop_item_is_featured(self):
        sf = [it("s1", downloads=30), it("rb-a", featured=1)]
        self.assertEqual(self.ids(order_unified_catalog(sf, []))[0], "rb-a")

    def test_duplicates_dropped(self):
        sf = [it("rb-a", downloads=5)]
        rb = [it("rb-a", downloads=9), it("rb-b", downloads=1)]
        self.assertEqual(self.ids(order_unified_catalog(sf, rb)), ["rb-a", "rb-b"])

    def test_empty(self):
        self.assertEqual(order_unified_catalog([], []), [])


def api_img(rb_id, **kw):
    d = {
        "id": rb_id, "title": f"Title {rb_id}", "imageUrl": f"https://utfs.io/f/full-{rb_id}",
        "thumbnailUrl": f"https://utfs.io/f/thumb-{rb_id}", "thumbHash": "abc", "downloads": 7,
        "tags": ["ocean"], "author": {"id": "u", "name": "Ann"}, "device": "Kindle Paperwhite",
        "createdAt": "2026-12-01T10:00:00Z", "pageUrl": f"https://readerbackdrop.com/backgrounds/{rb_id}",
    }
    d.update(kw)
    return d


class FakeAPI:
    """Stands in for http_get: pages of images, plus scripted statuses."""

    def __init__(self, pages, etag='"e1"'):
        self.pages = pages          # list of lists of images, newest first
        self.etag = etag
        self.requests = []          # (url, headers)
        self.script = {}            # page -> list of (status, headers) to return first

    def __call__(self, url, headers):
        self.requests.append((url, dict(headers)))
        page = int(url.split("page=")[1].split("&")[0])
        queued = self.script.get(page)
        if queued:
            status, hdrs = queued.pop(0)
            return status, hdrs, b"{}"
        if page == 1 and headers.get("If-None-Match") == self.etag:
            return 304, {"etag": self.etag}, b""
        body = {"images": self.pages[page - 1] if page <= len(self.pages) else [],
                "total": sum(len(p) for p in self.pages), "totalPages": len(self.pages), "currentPage": page}
        return 200, {"etag": self.etag if page == 1 else '"other"'}, json.dumps(body).encode()


class TestReaderBackdropSync(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.saved = (srb.OUT_FULL_JSON, srb.OUT_LITE_JSON, srb.STATE_JSON, srb.http_get, srb.sleep)
        srb.OUT_FULL_JSON = os.path.join(self.tmp, "readerbackdrop.json")
        srb.OUT_LITE_JSON = os.path.join(self.tmp, "readerbackdrop.lite.json")
        srb.STATE_JSON = os.path.join(self.tmp, "readerbackdrop.state.json")
        self.sleeps = []
        srb.sleep = self.sleeps.append

    def tearDown(self):
        srb.OUT_FULL_JSON, srb.OUT_LITE_JSON, srb.STATE_JSON, srb.http_get, srb.sleep = self.saved

    def use(self, api):
        srb.http_get = api
        return api

    def saved_ids(self):
        with open(srb.OUT_FULL_JSON, encoding="utf-8") as f:
            return [e["id"] for e in json.load(f)]

    def backfill(self, pages):
        self.use(FakeAPI(pages))
        self.assertEqual(srb.main(["--full"]), 0)

    # --- full pass / backfill
    def test_backfill_reads_every_page_slowly(self):
        api = self.use(FakeAPI([[api_img("a"), api_img("b")], [api_img("c")]]))
        self.assertEqual(srb.main(["--full"]), 0)
        self.assertEqual(self.saved_ids(), ["rb-a", "rb-b", "rb-c"])
        self.assertEqual(len(api.requests), 2)
        self.assertEqual(self.sleeps, [srb.REQUEST_DELAY_SECONDS])
        self.assertGreaterEqual(srb.REQUEST_DELAY_SECONDS, 2.0)  # 30 a minute at most
        for _, headers in api.requests:
            self.assertEqual(headers["User-Agent"], srb.USER_AGENT)
        self.assertTrue(api.requests[0][0].startswith("https://www.readerbackdrop.com/api/open/v1/images?sortBy=newest"))
        self.assertIn("limit=48", api.requests[0][0])   # ~70 requests for a full pass, not ~140

    def test_entry_and_feed_item(self):
        self.backfill([[api_img("a")]])
        with open(srb.OUT_FULL_JSON, encoding="utf-8") as f:
            e = json.load(f)[0]
        self.assertEqual(e["author"], "Ann (ReaderBackdrop)")
        self.assertEqual(e["creator"], "Ann")
        self.assertEqual(e["pageUrl"], "https://readerbackdrop.com/backgrounds/a")
        self.assertEqual(e["thumbnailUrl"], "https://utfs.io/f/thumb-a")
        self.assertEqual(e["thumbHash"], "abc")
        self.assertEqual(e["dateAdded"], "2026-12-01")
        with open(srb.OUT_LITE_JSON, encoding="utf-8") as f:
            lite = json.load(f)[0]
        self.assertEqual(lite["source"], "ReaderBackdrop")
        self.assertEqual(lite["thumbnailUrl"], "https://utfs.io/f/thumb-a")
        self.assertNotIn("pageUrl", lite)    # the plugin builds it from the id
        self.assertNotIn("thumbHash", lite)

    def test_full_image_as_thumbnail_means_no_thumbnail(self):
        self.backfill([[api_img("a", thumbnailUrl="https://utfs.io/f/full-a")]])
        with open(srb.OUT_LITE_JSON, encoding="utf-8") as f:
            self.assertNotIn("thumbnailUrl", json.load(f)[0])

    def test_nsfw_skipped(self):
        self.backfill([[api_img("a"), api_img("b", tags=["NSFW", "x"]), api_img("c", isNSFW=True)]])
        self.assertEqual(self.saved_ids(), ["rb-a"])

    def test_full_pass_drops_removed_refreshes_and_keeps_first_downloads(self):
        self.backfill([[api_img("a", downloads=100), api_img("b"), api_img("c")]])
        self.use(FakeAPI([[api_img("new"), api_img("a", title="Renamed", downloads=999), api_img("c")]]))
        self.assertEqual(srb.main(["--full"]), 0)
        with open(srb.OUT_FULL_JSON, encoding="utf-8") as f:
            entries = {e["id"]: e for e in json.load(f)}
        self.assertEqual(sorted(entries), ["rb-a", "rb-c", "rb-new"])   # b was deleted upstream
        self.assertEqual(entries["rb-a"]["title"], "Renamed")
        self.assertEqual(entries["rb-a"]["downloads"], 100)            # first-seen count kept

    def test_duplicate_across_pages_counted_once(self):
        self.backfill([[api_img("a"), api_img("b")], [api_img("b"), api_img("c")]])
        self.assertEqual(self.saved_ids(), ["rb-a", "rb-b", "rb-c"])

    def test_failed_page_keeps_saved_catalog(self):
        self.backfill([[api_img("a"), api_img("b")]])
        api = self.use(FakeAPI([[api_img("x")], [api_img("y")]]))
        api.script[2] = [(500, {}), (500, {})]
        self.assertEqual(srb.main(["--full"]), 1)
        self.assertEqual(self.saved_ids(), ["rb-a", "rb-b"])

    def test_shrunk_result_keeps_saved_catalog(self):
        self.backfill([[api_img(str(i)) for i in range(10)]])
        self.use(FakeAPI([[api_img("1"), api_img("2")]]))
        self.assertEqual(srb.main(["--full"]), 1)
        self.assertEqual(len(self.saved_ids()), 10)

    def test_rate_limit_waits_once_then_continues(self):
        api = self.use(FakeAPI([[api_img("a")]]))
        api.script[1] = [(429, {"retry-after": "42"})]
        self.assertEqual(srb.main(["--full"]), 0)
        self.assertIn(42, self.sleeps)
        self.assertEqual(self.saved_ids(), ["rb-a"])

    def test_long_rate_limit_stops_without_writing(self):
        api = self.use(FakeAPI([[api_img("a")]]))
        api.script[1] = [(429, {"retry-after": "3600"})]
        self.assertEqual(srb.main(["--full"]), 1)
        self.assertFalse(os.path.exists(srb.OUT_FULL_JSON))

    def test_refused_client_writes_nothing(self):
        api = self.use(FakeAPI([[api_img("a")]]))
        api.script[1] = [(403, {})]
        self.assertEqual(srb.main(["--full"]), 1)
        self.assertFalse(os.path.exists(srb.OUT_FULL_JSON))

    # --- daily incremental
    def test_incremental_needs_a_backfill_first(self):
        api = self.use(FakeAPI([[api_img("a")]]))
        self.assertEqual(srb.main([]), 1)
        self.assertEqual(api.requests, [])          # no full download by accident

    def test_incremental_stops_at_first_known_image(self):
        self.backfill([[api_img("a"), api_img("b")]])
        api = self.use(FakeAPI([[api_img("n2"), api_img("n1"), api_img("a"), api_img("b")], [api_img("older")]], etag='"e2"'))
        self.assertEqual(srb.main([]), 0)
        self.assertEqual(self.saved_ids(), ["rb-n2", "rb-n1", "rb-a", "rb-b"])
        self.assertEqual(len(api.requests), 1)
        self.assertEqual(api.requests[0][1].get("If-None-Match"), '"e1"')

    def test_incremental_unchanged_page_writes_nothing(self):
        self.backfill([[api_img("a")]])
        before = os.path.getmtime(srb.OUT_FULL_JSON), os.path.getmtime(srb.STATE_JSON)
        api = self.use(FakeAPI([[api_img("a")]]))      # same ETag -> 304
        self.assertEqual(srb.main([]), 0)
        self.assertEqual(len(api.requests), 1)
        self.assertEqual((os.path.getmtime(srb.OUT_FULL_JSON), os.path.getmtime(srb.STATE_JSON)), before)

    def test_incremental_too_many_new_images_asks_for_full_pass(self):
        self.backfill([[api_img("a")]])
        pages = [[api_img(f"n{p}-{i}") for i in range(2)] for p in range(srb.INCREMENTAL_MAX_PAGES + 2)]
        api = self.use(FakeAPI(pages, etag='"e9"'))
        self.assertEqual(srb.main([]), 1)
        self.assertEqual(len(api.requests), srb.INCREMENTAL_MAX_PAGES)
        self.assertEqual(self.saved_ids(), ["rb-a"])


if __name__ == "__main__":
    unittest.main()
