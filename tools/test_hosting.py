#!/usr/bin/env python3
"""Tests for image hosting settings, the blocked.json kill switch and image hashes.

Runs locally (python -m unittest test_hosting). Works on temporary copies of the
catalog files, never the real ones.
"""

import os
import sys
import json
import shutil
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import generate_catalogs as gc

REPO_ROOT = gc.REPO_ROOT


class CatalogSandbox(unittest.TestCase):
    """Points generate_catalogs at a temp copy of the repo's catalog files."""

    FILES = ["screensavers.json", "collections.json", "readerbackdrop.lite.json"]

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        for name in self.FILES:
            src = os.path.join(REPO_ROOT, name)
            if os.path.exists(src):
                shutil.copy(src, os.path.join(self.tmp, name))
        with open(os.path.join(self.tmp, "screensavers.json"), encoding="utf-8") as f:
            self.catalog = json.load(f)
        self.patches = [
            mock.patch.object(gc, "REPO_ROOT", self.tmp),
            mock.patch.object(gc, "SRC_JSON", os.path.join(self.tmp, "screensavers.json")),
            mock.patch.object(gc, "LITE_JSON", os.path.join(self.tmp, "screensavers.lite.json")),
            mock.patch.object(gc, "MIN_JSON", os.path.join(self.tmp, "screensavers.min.json")),
            mock.patch.object(gc, "COLLECTIONS_JSON", os.path.join(self.tmp, "collections.json")),
            mock.patch.object(gc, "COLLECTIONS_LITE_JSON", os.path.join(self.tmp, "collections.lite.json")),
            mock.patch.object(gc, "BLOCKED_JSON", os.path.join(self.tmp, "blocked.json")),
            mock.patch.object(gc, "IMAGE_HASHES_JSON", os.path.join(self.tmp, "image-hashes.json")),
            mock.patch.object(gc, "write_image_hashes", lambda items: 0),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def read(self, name):
        with open(os.path.join(self.tmp, name), encoding="utf-8") as f:
            return json.load(f)

    def block(self, ids):
        with open(os.path.join(self.tmp, "blocked.json"), "w", encoding="utf-8") as f:
            json.dump({"ids": ids}, f)


class TestBlockedKillSwitch(CatalogSandbox):

    def test_blocked_item_leaves_feeds_but_stays_in_source(self):
        col = self.read("collections.json")[0]
        target = col["items"][0]
        self.block([target])
        self.assertTrue(gc.generate_catalogs(fetch_remote=False))

        lite_ids = {x["id"] for x in self.read("screensavers.unified.lite.json")}
        min_ids = {x["id"] for x in self.read("screensavers.min.json")}
        self.assertNotIn(target, lite_ids)
        self.assertNotIn(target, min_ids)

        source = {x["id"]: x for x in self.read("screensavers.json")}
        self.assertIn(target, source)
        self.assertTrue(source[target].get("blocked"))

        feed = self.read("collections.lite.json")["collections"]
        for c in feed:
            self.assertNotIn(target, c["ids"])
        # The collection itself keeps the member so unblocking restores it
        saved = {c["id"]: c for c in self.read("collections.json")}
        self.assertIn(target, saved[col["id"]]["items"])

    def test_unblocking_restores_item(self):
        target = self.catalog[0]["id"]
        self.block([target])
        gc.generate_catalogs(fetch_remote=False)
        self.block([])
        gc.generate_catalogs(fetch_remote=False)
        source = {x["id"]: x for x in self.read("screensavers.json")}
        self.assertNotIn("blocked", source[target])
        self.assertIn(target, {x["id"] for x in self.read("screensavers.unified.lite.json")})

    def test_missing_blocked_file_blocks_nothing(self):
        self.assertEqual(gc.load_blocked_ids(), set())

    def test_feed_has_cover_urls(self):
        gc.generate_catalogs(fetch_remote=False)
        for c in self.read("collections.lite.json")["collections"]:
            self.assertTrue(c["coverUrl"].startswith(gc.BASE_IMG_URL + "/collections/thumbnails/" + c["id"] + ".jpg"))


class TestImageHostSwitch(CatalogSandbox):

    def test_switching_to_cdn_rewrites_own_urls_only(self):
        cdn = "https://cdn.example.test/images"
        with mock.patch.object(gc, "BASE_IMG_URL", cdn), \
             mock.patch.object(gc, "OWN_IMG_BASES", {gc.GITHUB_IMG_BASE, cdn}):
            gc.generate_catalogs(fetch_remote=False)
        for item in self.read("screensavers.json"):
            for key in ("fullUrl", "thumbnailUrl"):
                url = item.get(key, "")
                self.assertFalse(url.startswith(gc.GITHUB_IMG_BASE + "/"), url)
                if url.startswith("https://raw.githubusercontent.com/ultimatejimmy/storefront-screensavers/"):
                    self.fail(f"left on GitHub: {url}")

    def test_switching_back_restores_github(self):
        cdn = "https://cdn.example.test/images"
        with mock.patch.object(gc, "BASE_IMG_URL", cdn), \
             mock.patch.object(gc, "OWN_IMG_BASES", {gc.GITHUB_IMG_BASE, cdn}):
            gc.generate_catalogs(fetch_remote=False)
        with mock.patch.object(gc, "BASE_IMG_URL", gc.GITHUB_IMG_BASE), \
             mock.patch.object(gc, "OWN_IMG_BASES", {gc.GITHUB_IMG_BASE, cdn}):
            gc.generate_catalogs(fetch_remote=False)
        self.assertEqual(
            [x.get("fullUrl") for x in self.read("screensavers.json")],
            [x.get("fullUrl") for x in self.catalog],
        )

    def test_foreign_urls_untouched(self):
        with mock.patch.object(gc, "BASE_IMG_URL", "https://cdn.example.test/images"), \
             mock.patch.object(gc, "OWN_IMG_BASES", {gc.GITHUB_IMG_BASE}):
            self.assertEqual(gc.rebase_own_url("https://other.example/x.jpg"), "https://other.example/x.jpg")
            self.assertEqual(
                gc.rebase_own_url(gc.GITHUB_IMG_BASE + "/thumbnails/a.png"),
                "https://cdn.example.test/images/thumbnails/a.png",
            )

    def test_hosting_defaults_to_github(self):
        base, own = gc.load_hosting()
        with open(gc.HOSTING_JSON, encoding="utf-8") as f:
            cfg = json.load(f)
        if not cfg.get("useCdn") and not os.environ.get("STOREFRONT_IMAGE_BASE"):
            self.assertEqual(base, gc.GITHUB_IMG_BASE)
        self.assertIn(gc.GITHUB_IMG_BASE, own)


class TestImageHashes(unittest.TestCase):

    def test_same_image_same_hash_and_different_images_differ(self):
        from PIL import Image, ImageDraw
        tmp = tempfile.mkdtemp()
        try:
            # A smooth gradient with a soft shape, like a photo: robust to resizing
            a = Image.linear_gradient("L").resize((180, 240)).convert("RGB")
            ImageDraw.Draw(a).ellipse([30, 40, 120, 180], fill=(40, 40, 40))
            b = Image.new("RGB", (180, 240), "white")
            ImageDraw.Draw(b).ellipse([60, 60, 170, 230], fill="black")
            pa, pa2, pb = (os.path.join(tmp, n) for n in ("a.png", "a2.jpg", "b.png"))
            a.save(pa)
            a.resize((360, 480), Image.Resampling.LANCZOS).save(pa2, quality=80)
            b.save(pb)
            ha, ha2, hb = gc.image_dhash(pa), gc.image_dhash(pa2), gc.image_dhash(pb)
            self.assertEqual(len(ha), 128)
            distance = lambda x, y: bin(int(x, 16) ^ int(y, 16)).count("1")
            self.assertLessEqual(distance(ha, ha2), 20)
            self.assertGreater(distance(ha, hb), 20)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_small_shapes_on_white_are_not_twins(self):
        # Clipart on a plain background: the old 64-bit hash put these within its threshold
        from PIL import Image, ImageDraw
        tmp = tempfile.mkdtemp()
        try:
            a = Image.new("RGB", (600, 800), "white")
            ImageDraw.Draw(a).ellipse([220, 450, 380, 650], fill="orange")
            b = Image.new("RGB", (600, 800), "white")
            ImageDraw.Draw(b).ellipse([230, 330, 370, 470], outline=(220, 170, 220), width=8)
            pa, pb = os.path.join(tmp, "a.png"), os.path.join(tmp, "b.png")
            a.save(pa)
            b.save(pb)
            distance = bin(int(gc.image_dhash(pa), 16) ^ int(gc.image_dhash(pb), 16)).count("1")
            self.assertGreater(distance, 20)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
