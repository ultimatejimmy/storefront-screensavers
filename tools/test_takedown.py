#!/usr/bin/env python3
"""Tests for tools/process_takedown.py (works on a temporary copy, never the real repo)."""

import os
import sys
import json
import shutil
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import process_takedown as pt

BODY = """### Takedown

**ID:** owl
**Name:** Moon Owl
**Reason:** DMCA notice from the rights holder

Deleted from the CDN: `images/owl.png`
"""


class TestTakedown(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        for d in pt.IMAGE_DIRS:
            os.makedirs(os.path.join(self.root, d), exist_ok=True)
        for rel in ("images/owl.png", "images/thumbnails/owl.png", "images/thumbnails/plugin/owl.png",
                    "images/owl-2.jpg", "images/thumbnails/owl-2.jpg"):
            open(os.path.join(self.root, rel), "wb").close()
        with open(os.path.join(self.root, "screensavers.json"), "w", encoding="utf-8") as f:
            json.dump([{"id": "owl"}, {"id": "owl-2"}], f)
        with open(os.path.join(self.root, "blocked.json"), "w", encoding="utf-8") as f:
            json.dump({"ids": [], "notes": {}}, f)

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def test_parse(self):
        self.assertEqual(pt.parse_issue(BODY), ("owl", "DMCA notice from the rights holder"))
        with self.assertRaises(ValueError):
            pt.parse_issue("**ID:** ../etc")
        self.assertEqual(pt.parse_issue("**ID:** x\n**Reason:** (none given)"), ("x", ""))

    def test_blocks_and_deletes_only_that_id(self):
        item_id, reason, removed = pt.apply_takedown(BODY, "42", root=self.root, rebuild=False)
        self.assertEqual(item_id, "owl")
        self.assertEqual(sorted(removed), ["images/owl.png", "images/thumbnails/owl.png", "images/thumbnails/plugin/owl.png"])
        self.assertTrue(os.path.exists(os.path.join(self.root, "images/owl-2.jpg")))
        blocked = json.load(open(os.path.join(self.root, "blocked.json"), encoding="utf-8"))
        self.assertEqual(blocked["ids"], ["owl"])
        self.assertIn("#42", blocked["notes"]["owl"])
        self.assertIn("DMCA notice", blocked["notes"]["owl"])

    def test_running_twice_is_harmless(self):
        pt.apply_takedown(BODY, "42", root=self.root, rebuild=False)
        _, _, removed = pt.apply_takedown(BODY, "42", root=self.root, rebuild=False)
        self.assertEqual(removed, [])
        blocked = json.load(open(os.path.join(self.root, "blocked.json"), encoding="utf-8"))
        self.assertEqual(blocked["ids"], ["owl"])

    def test_unknown_id_is_refused(self):
        with self.assertRaises(ValueError):
            pt.apply_takedown(BODY.replace("**ID:** owl", "**ID:** ghost"), "1", root=self.root, rebuild=False)
        self.assertTrue(os.path.exists(os.path.join(self.root, "images/owl.png")))


if __name__ == "__main__":
    unittest.main()
