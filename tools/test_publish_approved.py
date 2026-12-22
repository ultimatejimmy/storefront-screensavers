#!/usr/bin/env python3
"""Tests for tools/publish_approved.py (works on a temporary folder, never the real repo)."""

import json
import os
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from io import BytesIO
from unittest import mock

import requests
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import publish_approved as pa

BASE = "https://submit.example/files/"
NOW = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)


def image_bytes(size=(600, 800), color=(200, 80, 20), fmt="JPEG", mode="RGB"):
    buf = BytesIO()
    Image.new(mode, size, color).save(buf, fmt)
    return buf.getvalue()


def item(n, title="Moon Owl", **extra):
    sub_id = f"{n:016x}"
    return {"id": sub_id, "title": title, "author": "Ada", "category": "Nature, Art", "tags": "owl, night",
            "image": f"{BASE}{sub_id}.jpg?exp=1&sig=x", **extra}


class TestPublish(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.write("screensavers.json", [{"id": "moon-owl", "title": "Moon Owl"}])
        self.write("blocked.json", {"ids": ["gone"]})
        self.files = {}      # submission id -> bytes, HTTP status or exception
        self.rebuilds = 0
        for target, new in (("requests.get", self.fake_get), ("time.sleep", lambda s: None)):
            p = mock.patch.object(getattr(pa, target.split(".")[0]), target.split(".")[1], new)
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(shutil.rmtree, self.root, True)

    def fake_get(self, url, **kwargs):
        what = self.files.get(url[len(BASE):].split(".")[0], 404)
        if isinstance(what, Exception):
            raise what
        return mock.Mock(status_code=what if isinstance(what, int) else 200,
                         content=what if isinstance(what, bytes) else b"")

    def write(self, name, data):
        with open(os.path.join(self.root, name), "w", encoding="utf-8") as f:
            json.dump(data, f)

    def read(self, name):
        with open(os.path.join(self.root, name), encoding="utf-8") as f:
            return json.load(f)

    def has(self, rel):
        return os.path.exists(os.path.join(self.root, rel))

    def run_publish(self, items):
        def rebuild(root):
            self.rebuilds += 1
        return pa.publish(items, root=self.root, file_base=BASE, rebuild=rebuild, now=NOW)

    def test_several_at_once_need_one_rebuild(self):
        items = [item(1), item(2), item(3, "Gone")]
        for i in items:
            self.files[i["id"]] = image_bytes()
        out = self.run_publish(items)
        # Same titles, existing ids and taken-down ids never clash
        self.assertEqual([i for _, i in out["published"]], ["moon-owl-2", "moon-owl-3", "gone-2"])
        self.assertEqual(self.rebuilds, 1)
        catalog = self.read("screensavers.json")
        self.assertEqual(len(catalog), 4)
        self.assertEqual(catalog[1]["category"], ["Nature", "Art"])
        self.assertEqual(catalog[1]["dateAdded"], "2026-12-22")
        with Image.open(os.path.join(self.root, "images/moon-owl-2.jpg")) as im:
            self.assertEqual(im.size, (1860, 2480))
        self.assertTrue(self.has("images/thumbnails/moon-owl-2.jpg"))

    def test_bad_images_are_reported_and_the_rest_publish(self):
        cases = {1: image_bytes(), 2: b"not an image", 3: image_bytes((100, 800)),
                 4: image_bytes(fmt="GIF", mode="P", color=0), 5: 404, 6: image_bytes()[:400]}
        items = [item(n, f"Pic {n}") for n in cases]
        for n, data in cases.items():
            self.files[f"{n:016x}"] = data
        out = self.run_publish(items)
        self.assertEqual([i for _, i in out["published"]], ["pic-1"])
        self.assertEqual(len(out["failed"]), 5)
        results = self.read(pa.RESULTS_FILE)
        self.assertEqual(results[f"{1:016x}"]["id"], "pic-1")
        self.assertIn("too small", results[f"{3:016x}"]["error"])
        self.assertIn("GIF", results[f"{4:016x}"]["error"])
        self.assertEqual(len(self.read("screensavers.json")), 2)

    def test_passing_problems_are_not_recorded(self):
        self.files = {f"{1:016x}": 503, f"{2:016x}": requests.ConnectionError("https://secret-link")}
        out = self.run_publish([item(1), item(2)])
        self.assertEqual(len(out["later"]), 2)
        self.assertNotIn("secret-link", str(out))
        self.assertFalse(self.has(pa.RESULTS_FILE))
        self.assertEqual(self.rebuilds, 0)

    def test_running_twice_adds_nothing(self):
        self.files[f"{1:016x}"] = image_bytes()
        self.run_publish([item(1)])
        out = self.run_publish([item(1)])
        self.assertEqual(out, {"published": [], "failed": [], "later": []})
        self.assertEqual(len(self.read("screensavers.json")), 2)

    def test_a_failed_submission_can_be_tried_again(self):
        self.files[f"{1:016x}"] = b"broken"
        self.run_publish([item(1)])
        self.files[f"{1:016x}"] = image_bytes()
        self.assertEqual(len(self.run_publish([item(1)])["published"]), 1)
        self.assertTrue(self.read(pa.RESULTS_FILE)[f"{1:016x}"]["ok"])

    def test_transparent_images_get_a_plugin_thumbnail(self):
        self.files[f"{1:016x}"] = image_bytes(fmt="PNG", mode="RGBA", color=(255, 0, 0, 0))
        self.run_publish([item(1, "Clear")])
        entry = self.read("screensavers.json")[-1]
        self.assertTrue(entry["fullUrl"].endswith("/images/clear.png"))
        self.assertIn("Transparent", entry["category"])
        self.assertTrue(self.has("images/thumbnails/plugin/clear.png"))

    def test_only_the_submission_service_is_contacted(self):
        with mock.patch.object(pa.requests, "get", side_effect=AssertionError("must not fetch")):
            out = self.run_publish([item(1, image="https://evil.example/x.png")])
        self.assertEqual(len(out["failed"]), 1)

    def test_old_results_are_forgotten(self):
        self.write(pa.RESULTS_FILE, {"a" * 16: {"ok": True, "id": "x", "at": "2026-01-01T00:00:00Z"}})
        self.files[f"{1:016x}"] = image_bytes()
        self.run_publish([item(1)])
        self.assertEqual(list(self.read(pa.RESULTS_FILE)), [f"{1:016x}"])


if __name__ == "__main__":
    unittest.main()
