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


class TestSyncGuard(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.full = os.path.join(self.tmp, "readerbackdrop.json")
        self.lite = os.path.join(self.tmp, "readerbackdrop.lite.json")
        self.saved = (srb.OUT_FULL_JSON, srb.OUT_LITE_JSON, srb.fetch_page, srb.time.sleep)
        srb.OUT_FULL_JSON, srb.OUT_LITE_JSON = self.full, self.lite
        srb.time.sleep = lambda s: None

    def tearDown(self):
        srb.OUT_FULL_JSON, srb.OUT_LITE_JSON, srb.fetch_page, srb.time.sleep = self.saved

    def write_previous(self, n):
        with open(self.lite, "w", encoding="utf-8") as f:
            json.dump([{"id": f"rb-{i}"} for i in range(n)], f)

    def test_blocked_api_keeps_existing_catalog(self):
        self.write_previous(100)

        def blocked(page, limit=50, retries=3):
            raise RuntimeError("HTTP Error 403: Forbidden")
        srb.fetch_page = blocked
        self.assertFalse(srb.sync_all())
        with open(self.lite, encoding="utf-8") as f:
            self.assertEqual(len(json.load(f)), 100)
        self.assertFalse(os.path.exists(self.full))

    def test_empty_response_keeps_existing_catalog(self):
        self.write_previous(100)
        srb.fetch_page = lambda page, limit=50, retries=3: {"images": [], "total": 0, "totalPages": 1}
        self.assertFalse(srb.sync_all())
        with open(self.lite, encoding="utf-8") as f:
            self.assertEqual(len(json.load(f)), 100)

    def test_partial_response_keeps_existing_catalog(self):
        self.write_previous(100)
        imgs = [{"id": f"x{i}", "title": "t", "tags": [], "imageUrl": "https://e/x.jpg"} for i in range(10)]
        srb.fetch_page = lambda page, limit=50, retries=3: {"images": imgs, "total": 10, "totalPages": 1}
        self.assertFalse(srb.sync_all())
        with open(self.lite, encoding="utf-8") as f:
            self.assertEqual(len(json.load(f)), 100)

    def test_good_response_is_written(self):
        self.write_previous(10)
        imgs = [{"id": f"x{i}", "title": "t", "tags": [], "imageUrl": "https://e/x.jpg"} for i in range(10)]
        srb.fetch_page = lambda page, limit=50, retries=3: {"images": imgs, "total": 10, "totalPages": 1}
        self.assertTrue(srb.sync_all())
        with open(self.lite, encoding="utf-8") as f:
            self.assertEqual(len(json.load(f)), 10)


if __name__ == "__main__":
    unittest.main()
