"""
Test suite for Catalog Studio endpoints and Pillow image operations.
"""

import os
import sys
import json
import unittest

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from PIL import Image
import catalog_studio as cs

class TestCatalogStudio(unittest.TestCase):
    def setUp(self):
        self.catalog = cs.load_catalog()
        self.orig_create_backup = cs.create_backup
        cs.create_backup = lambda: None

    def tearDown(self):
        cs.create_backup = self.orig_create_backup
        try:
            from generate_catalogs import generate_catalogs
            generate_catalogs(fetch_remote=False)
        except Exception:
            pass

    def test_load_catalog(self):
        self.assertGreater(len(self.catalog), 0)
        item = self.catalog[0]
        self.assertIn('id', item)
        self.assertIn('title', item)
        self.assertIn('category', item)
        self.assertIn('tags', item)
        self.assertIsInstance(item['tags'], list)

    def test_tags_present_on_all_items(self):
        for item in self.catalog:
            self.assertIn('tags', item, f"Item {item.get('id')} missing tags")
            self.assertIsInstance(item['tags'], list, f"Item {item.get('id')} tags is not a list")
            self.assertGreater(len(item['tags']), 0, f"Item {item.get('id')} has empty tags list")

    def test_image_processing_pil(self):
        # Create test RGBA image
        img = Image.new('RGBA', (800, 600), color=(255, 0, 0, 128))
        from io import BytesIO
        buf = BytesIO()
        img.save(buf, format='PNG')
        raw_bytes = buf.getvalue()

        test_id = 'test-studio-sample-temp'
        res = cs.process_and_save_image(raw_bytes, test_id, is_png=True)
        self.assertEqual(res['format'], 'png')
        self.assertTrue(os.path.exists(os.path.join(cs.REPO_ROOT, res['fullRel'])))
        self.assertTrue(os.path.exists(os.path.join(cs.REPO_ROOT, res['thumbRel'])))

        # Clean up test files
        for p in [os.path.join(cs.REPO_ROOT, res['fullRel']), os.path.join(cs.REPO_ROOT, res['thumbRel']), os.path.join(cs.REPO_ROOT, res.get('pluginThumbRel', ''))]:
            if p and os.path.exists(p):
                os.remove(p)

    def test_credits_generation(self):
        cs.rebuild_credits_file(self.catalog)
        self.assertTrue(os.path.exists(cs.CREDITS_MD))

    def test_clean_filename_to_title(self):
        self.assertEqual(cs.clean_filename_to_title("foggy_mountain-pines_4k.png"), "Foggy Mountain Pines 4k")
        self.assertEqual(cs.clean_filename_to_title("minimalist-ocean.jpg"), "Minimalist Ocean")
        self.assertEqual(cs.clean_filename_to_title("artistic_flower.webp"), "Artistic Flower")

    def test_generate_unique_id(self):
        existing = {"misty-pines", "misty-pines-1"}
        new_id = cs.generate_unique_id("Misty Pines", existing)
        self.assertEqual(new_id, "misty-pines-2")

        brand_new_id = cs.generate_unique_id("Ocean Sunset", existing)
        self.assertEqual(brand_new_id, "ocean-sunset")

    def test_generate_default_tags(self):
        tags = cs.generate_default_tags("Majestic Mountain Sunset", ["Nature", "Landscape"])
        self.assertIn("nature", tags)
        self.assertIn("mountain", tags)
        self.assertIn("sunset", tags)
        self.assertIsInstance(tags, list)
        self.assertGreater(len(tags), 0)

    def test_bulk_add_screensavers(self):
        # Create temporary test image
        img = Image.new('RGB', (400, 600), color=(100, 150, 200))
        from io import BytesIO
        import base64
        buf = BytesIO()
        img.save(buf, format='JPEG')
        b64_data = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode('utf-8')

        initial_catalog = cs.load_catalog()
        initial_count = len(initial_catalog)

        test_items = [
            {
                "title": "Bulk Test Item Alpha",
                "category": ["Minimalist", "Art"],
                "author": "Test Author",
                "license": "CC0",
                "imageData": b64_data,
                "isPng": False
            },
            {
                "filename": "bulk_test_item_beta.jpg",
                "category": "Sci-Fi",
                "imageData": b64_data,
                "isPng": False
            }
        ]

        result = cs.bulk_add_screensavers(test_items)
        self.assertTrue(result['success'])
        self.assertEqual(result['addedCount'], 2)
        self.assertEqual(result['failedCount'], 0)

        updated_catalog = cs.load_catalog()
        self.assertEqual(len(updated_catalog), initial_count + 2)

        added_ids = [item['id'] for item in result['items']]
        self.assertIn('bulk-test-item-alpha', added_ids)
        self.assertIn('bulk-test-item-beta', added_ids)

        for added_item in result['items']:
            self.assertIn('tags', added_item)
            self.assertGreater(len(added_item['tags']), 0)
            self.assertIn('fullUrl', added_item)
            self.assertIn('thumbnailUrl', added_item)

            full_path = os.path.join(cs.REPO_ROOT, f"images/{added_item['id']}.jpg")
            thumb_path = os.path.join(cs.REPO_ROOT, f"images/thumbnails/{added_item['id']}.jpg")
            self.assertTrue(os.path.exists(full_path))
            self.assertTrue(os.path.exists(thumb_path))

            # Cleanup created image files
            if os.path.exists(full_path):
                os.remove(full_path)
            if os.path.exists(thumb_path):
                os.remove(thumb_path)

        # Restore catalog
        cs.save_catalog(initial_catalog)
        cs.rebuild_credits_file(initial_catalog)
        self.assertEqual(len(cs.load_catalog()), initial_count)

    def test_scan_folder_and_local_file_bulk_add(self):
        import tempfile
        with tempfile.TemporaryDirectory() as temp_dir:
            # Create two test images in temp directory
            img1 = Image.new('RGB', (300, 400), color=(50, 100, 150))
            img1_path = os.path.join(temp_dir, "misty_forest_view.jpg")
            img1.save(img1_path, 'JPEG')

            img2 = Image.new('RGBA', (300, 400), color=(150, 50, 100, 200))
            img2_path = os.path.join(temp_dir, "minimalist_cat.png")
            img2.save(img2_path, 'PNG')

            # Verify directory scan logic
            valid_extensions = {'.png', '.jpg', '.jpeg', '.webp', '.bmp'}
            scanned = []
            for entry in os.scandir(temp_dir):
                ext = os.path.splitext(entry.name)[1].lower()
                if ext in valid_extensions:
                    scanned.append({
                        "filename": entry.name,
                        "title": cs.clean_filename_to_title(entry.name),
                        "path": entry.path,
                        "ext": ext.lstrip('.')
                    })
            self.assertEqual(len(scanned), 2)
            titles = {x['title'] for x in scanned}
            self.assertIn("Misty Forest View", titles)
            self.assertIn("Minimalist Cat", titles)

            # Test bulk_add_screensavers with localFilePath
            initial_catalog = cs.load_catalog()
            initial_count = len(initial_catalog)

            items_to_add = [
                {
                    "title": "Misty Forest View",
                    "localFilePath": img1_path,
                    "category": "Nature"
                },
                {
                    "title": "Minimalist Cat",
                    "localFilePath": img2_path,
                    "category": ["Minimalist", "Art"],
                    "isPng": True
                }
            ]

            result = cs.bulk_add_screensavers(items_to_add)
            self.assertTrue(result['success'])
            self.assertEqual(result['addedCount'], 2)

            for added in result['items']:
                full_path = os.path.join(cs.REPO_ROOT, f"images/{added['id']}.{added['fullUrl'].split('.')[-1]}")
                thumb_path = os.path.join(cs.REPO_ROOT, f"images/thumbnails/{added['id']}.{added['thumbnailUrl'].split('.')[-1]}")
                self.assertTrue(os.path.exists(full_path))
                self.assertTrue(os.path.exists(thumb_path))

                if os.path.exists(full_path):
                    os.remove(full_path)
                if os.path.exists(thumb_path):
                    os.remove(thumb_path)

            # Restore catalog
            cs.save_catalog(initial_catalog)
            cs.rebuild_credits_file(initial_catalog)
            self.assertEqual(len(cs.load_catalog()), initial_count)

    def test_transparent_plugin_thumbnail_generation(self):
        import tempfile
        with tempfile.TemporaryDirectory() as temp_dir:
            img = Image.new('RGBA', (400, 600), color=(200, 100, 50, 128))
            img_path = os.path.join(temp_dir, "transparent_sample.png")
            img.save(img_path, 'PNG')

            initial_catalog = cs.load_catalog()
            initial_count = len(initial_catalog)

            items_to_add = [
                {
                    "title": "Transparent Sample Alpha",
                    "localFilePath": img_path,
                    "category": ["Transparent", "Art"],
                    "isPng": True
                }
            ]

            result = cs.bulk_add_screensavers(items_to_add)
            self.assertTrue(result['success'])
            self.assertEqual(result['addedCount'], 1)

            added_item = result['items'][0]
            self.assertIn('pluginThumbnailUrl', added_item)
            self.assertTrue(added_item['pluginThumbnailUrl'].endswith('/images/thumbnails/plugin/transparent-sample-alpha.png'))

            master_path = os.path.join(cs.REPO_ROOT, "images/transparent-sample-alpha.png")
            thumb_path = os.path.join(cs.REPO_ROOT, "images/thumbnails/transparent-sample-alpha.png")
            plugin_thumb_path = os.path.join(cs.REPO_ROOT, "images/thumbnails/plugin/transparent-sample-alpha.png")

            self.assertTrue(os.path.exists(master_path))
            self.assertTrue(os.path.exists(thumb_path))
            self.assertTrue(os.path.exists(plugin_thumb_path))

            # Verify plugin thumbnail is RGB composited
            with Image.open(plugin_thumb_path) as p_img:
                self.assertEqual(p_img.size, (180, 240))
                self.assertEqual(p_img.mode, 'RGB')

            # Cleanup
            for p in [master_path, thumb_path, plugin_thumb_path]:
                if os.path.exists(p):
                    os.remove(p)

            # Restore catalog
            cs.save_catalog(initial_catalog)
            cs.rebuild_credits_file(initial_catalog)
            self.assertEqual(len(cs.load_catalog()), initial_count)

    def test_ratings_fetching_and_merging(self):
        # Test merging simulated and real ratings into catalog
        sample_catalog = [
            {"id": "test-item-high", "title": "High Performer"},
            {"id": "test-item-low", "title": "Low Performer"},
            {"id": "test-item-zero", "title": "Zero Performer"},
        ]
        sample_ratings = {
            "test-item-high": {"downloads": 150, "up": 10, "down": 1, "wilson": 0.8},
            "test-item-low": {"downloads": 3, "up": 1, "down": 0, "wilson": 0.2},
            # test-item-zero has no entry in database
        }

        meta = cs.merge_ratings_into_catalog(sample_catalog, sample_ratings)
        self.assertEqual(meta["totalDownloads"], 153)
        self.assertEqual(meta["lowPerformingCount"], 2)  # low (3) and zero (0)

        self.assertEqual(sample_catalog[0]["downloads"], 150)
        self.assertEqual(sample_catalog[0]["likes"], 9)
        self.assertEqual(sample_catalog[1]["downloads"], 3)
        self.assertEqual(sample_catalog[2]["downloads"], 0)

    def test_prune_filters_identification(self):
        # Ensure low-performing screensavers can be filtered accurately
        test_items = [
            {"id": "item-0", "downloads": 0},
            {"id": "item-3", "downloads": 3},
            {"id": "item-5", "downloads": 5},
            {"id": "item-10", "downloads": 10},
            {"id": "item-50", "downloads": 50},
        ]
        zero_dl = [x for x in test_items if x.get("downloads", 0) == 0]
        self.assertEqual(len(zero_dl), 1)
        self.assertEqual(zero_dl[0]["id"], "item-0")

        low_5 = [x for x in test_items if x.get("downloads", 0) <= 5]
        self.assertEqual(len(low_5), 3)

        low_10 = [x for x in test_items if x.get("downloads", 0) <= 10]
        self.assertEqual(len(low_10), 4)

        # Sort ascending by downloads (least downloads first for pruning)
        sorted_asc = sorted(test_items, key=lambda x: x.get("downloads", 0))
        self.assertEqual([x["id"] for x in sorted_asc], ["item-0", "item-3", "item-5", "item-10", "item-50"])

    def test_submission_dates_and_sorting(self):
        # Verify dateAdded exists on catalog items
        catalog = cs.load_catalog()
        with_dates = [x for x in catalog if x.get('dateAdded')]
        self.assertGreater(len(with_dates), 0)
        import re
        date_pattern = re.compile(r'^\d{4}-\d{2}-\d{2}$')
        for x in with_dates[:20]:
            self.assertTrue(date_pattern.match(x['dateAdded']), f"Invalid date format: {x['dateAdded']}")

        # Verify sorting by newest and oldest
        test_items = [
            {"id": "old", "dateAdded": "2026-08-01"},
            {"id": "mid", "dateAdded": "2026-08-15"},
            {"id": "new", "dateAdded": "2026-09-29"},
        ]
        sorted_newest = sorted(test_items, key=lambda x: x['dateAdded'], reverse=True)
        self.assertEqual([x['id'] for x in sorted_newest], ["new", "mid", "old"])

        sorted_oldest = sorted(test_items, key=lambda x: x['dateAdded'])
        self.assertEqual([x['id'] for x in sorted_oldest], ["old", "mid", "new"])

    def test_featured_expiration_logic(self):
        # Verify clean_expired_featured correctly cleans up overdue items
        items = [
            {"id": "feat-active", "title": "Active", "featured": True, "featuredUntil": "2099-12-31"},
            {"id": "feat-indefinite", "title": "Indefinite", "featured": True},
            {"id": "feat-expired", "title": "Expired", "featured": True, "featuredUntil": "2020-01-01"},
            {"id": "unfeatured", "title": "Normal", "featured": False}
        ]
        modified = cs.clean_expired_featured(items)
        self.assertTrue(modified)

        # feat-active and feat-indefinite should still be featured
        self.assertTrue(items[0].get("featured"))
        self.assertEqual(items[0].get("featuredUntil"), "2099-12-31")
        self.assertTrue(items[1].get("featured"))

        # feat-expired should no longer be featured
        self.assertFalse(items[2].get("featured"))
        self.assertNotIn("featuredUntil", items[2])

    def test_generate_catalogs_featured_in_lite(self):
        from generate_catalogs import generate_catalogs
        catalog = cs.load_catalog()
        if len(catalog) > 0:
            orig_feat = catalog[0].get("featured")
            orig_until = catalog[0].get("featuredUntil")
            try:
                # Mark first item as featured until future
                catalog[0]["featured"] = True
                catalog[0]["featuredUntil"] = "2099-12-31"
                cs.save_catalog(catalog)
                generate_catalogs()

                with open(cs.REPO_ROOT + "/screensavers.lite.json", "r", encoding="utf-8") as f:
                    lite_data = json.load(f)
                first_lite = next((x for x in lite_data if x["id"] == catalog[0]["id"]), None)
                self.assertIsNotNone(first_lite)
                self.assertEqual(first_lite.get("featured"), 1)
            finally:
                # Restore original status
                if orig_feat is not None:
                    catalog[0]["featured"] = orig_feat
                else:
                    catalog[0].pop("featured", None)
                if orig_until is not None:
                    catalog[0]["featuredUntil"] = orig_until
                else:
                    catalog[0].pop("featuredUntil", None)
                cs.save_catalog(catalog)
                generate_catalogs()

    def test_reorder_featured_batch_action(self):
        catalog = cs.load_catalog()
        orig_catalog = [dict(x) for x in catalog]
        try:
            # Pick first 3 items and set featured
            item1 = catalog[0]['id']
            item2 = catalog[1]['id']
            item3 = catalog[2]['id']

            # Simulate batch reorder: item3 as rank #1, item1 as rank #2, item2 as rank #3
            ordered_ids = [item3, item1, item2]
            
            # Map items
            item_map = {item['id']: item for item in catalog}
            total = len(ordered_ids)
            for idx, item_id in enumerate(ordered_ids):
                if item_id in item_map:
                    it = item_map[item_id]
                    it['featured'] = True
                    it['featuredPriority'] = (total - idx) * 10
            cs.save_catalog(catalog)

            # Reload and verify priorities
            reloaded = cs.load_catalog()
            reloaded_map = {item['id']: item for item in reloaded}
            self.assertEqual(reloaded_map[item3]['featuredPriority'], 30)
            self.assertEqual(reloaded_map[item1]['featuredPriority'], 20)
            self.assertEqual(reloaded_map[item2]['featuredPriority'], 10)

            # Ensure item3 > item1 > item2 priority order
            self.assertGreater(reloaded_map[item3]['featuredPriority'], reloaded_map[item1]['featuredPriority'])
            self.assertGreater(reloaded_map[item1]['featuredPriority'], reloaded_map[item2]['featuredPriority'])
        finally:
            cs.save_catalog(orig_catalog)

    def test_collections_crud_and_integrity(self):
        orig_cols = cs.load_collections()
        try:
            # 1. Test save & load
            test_col = {
                "id": "test-cats",
                "title": "Test Cats",
                "description": "Lovely cats",
                "curator": "Tester",
                "status": "published",
                "items": ["foggy-forest-pines"],
                "coverItems": ["foggy-forest-pines"],
                "coverMode": "auto",
                "coverLayout": "fan",
                "coverHash": "",
                "dateAdded": "2026-10-20",
                "updatedAt": "2026-10-20",
                "priority": 50,
                "pinned": False,
                "from": None,
                "until": None
            }
            cs.save_collections([test_col])
            loaded = cs.load_collections()
            self.assertEqual(len(loaded), 1)
            self.assertEqual(loaded[0]["id"], "test-cats")

            # 2. Test remove_items_from_collections
            cs.remove_items_from_collections(["foggy-forest-pines"])
            loaded2 = cs.load_collections()
            self.assertEqual(len(loaded2[0]["items"]), 0)
            self.assertEqual(loaded2[0]["coverItems"], [])

            # 3. Test rename_item_in_collections
            loaded2[0]["items"] = ["old-id-item"]
            loaded2[0]["coverItemId"] = "old-id-item"
            loaded2[0]["coverItems"] = ["old-id-item"]
            cs.save_collections(loaded2)
            cs.rename_item_in_collections("old-id-item", "new-id-item")
            loaded3 = cs.load_collections()
            self.assertEqual(loaded3[0]["items"], ["new-id-item"])
            self.assertEqual(loaded3[0]["coverItemId"], "new-id-item")
            self.assertEqual(loaded3[0]["coverItems"], ["new-id-item"])
        finally:
            cs.save_collections(orig_cols)

    def test_collections_catalog_generation(self):
        orig_cols = cs.load_collections()
        try:
            from generate_catalogs import generate_catalogs, COLLECTIONS_LITE_JSON
            cat = cs.load_catalog()
            valid_ids = [cat[0]["id"], cat[1]["id"], cat[2]["id"]]

            # Col 1: Published with >= 3 items -> should be in feed
            col1 = {
                "id": "valid-col",
                "title": "Valid Collection",
                "description": "Good",
                "curator": "Tester",
                "status": "published",
                "items": valid_ids,
                "coverLayout": "fan",
                "pinned": True,
                "priority": 10
            }
            # Col 2: Draft -> should NOT be in feed
            col2 = {
                "id": "draft-col",
                "title": "Draft Collection",
                "status": "draft",
                "items": valid_ids
            }
            # Col 3: Fewer than 3 items -> should NOT be in feed
            col3 = {
                "id": "small-col",
                "title": "Small Collection",
                "status": "published",
                "items": [valid_ids[0]]
            }
            # Col 4: Expired until date -> should NOT be in feed
            col4 = {
                "id": "expired-col",
                "title": "Expired Collection",
                "status": "published",
                "items": valid_ids,
                "until": "2020-01-01"
            }
            # Col 5: Future start date -> should NOT be in feed
            col5 = {
                "id": "future-col",
                "title": "Future Collection",
                "status": "published",
                "items": valid_ids,
                "from": "2099-01-01"
            }

            cs.save_collections([col1, col2, col3, col4, col5])
            generate_catalogs(fetch_remote=False)

            self.assertTrue(os.path.exists(COLLECTIONS_LITE_JSON))
            with open(COLLECTIONS_LITE_JSON, "r", encoding="utf-8") as f:
                feed = json.load(f)

            self.assertEqual(feed["v"], 1)
            feed_cols = feed["collections"]
            # Only col1 should have made it into the feed
            self.assertEqual(len(feed_cols), 1)
            self.assertEqual(feed_cols[0]["id"], "valid-col")
            # Retired layouts (fan) are published as grid
            self.assertEqual(feed_cols[0]["coverLayout"], "grid")
            self.assertEqual(feed_cols[0]["n"], 3)
            self.assertTrue(feed_cols[0]["pinned"])
        finally:
            cs.save_collections(orig_cols)
            from generate_catalogs import generate_catalogs
            generate_catalogs(fetch_remote=False)


    def test_featured_collections_in_feed(self):
        orig_cols = cs.load_collections()
        try:
            from generate_catalogs import generate_catalogs, COLLECTIONS_LITE_JSON
            cat = cs.load_catalog()
            ids = [cat[0]["id"], cat[1]["id"], cat[2]["id"]]
            base = {"status": "published", "items": ids}
            cols = [
                dict(base, id="feat-low", title="Low", featured=True, featuredPriority=5),
                dict(base, id="feat-high", title="High", featured=True, featuredPriority=50, featuredUntil="2099-01-01"),
                dict(base, id="feat-expired", title="Expired", featured=True, featuredUntil="2020-01-01"),
                dict(base, id="plain", title="Plain", pinned=True),
                dict({"status": "draft", "items": ids}, id="feat-draft", title="Draft", featured=True),
            ]
            cs.save_collections(cols)
            generate_catalogs(fetch_remote=False)
            with open(COLLECTIONS_LITE_JSON, "r", encoding="utf-8") as f:
                feed = {c["id"]: c for c in json.load(f)["collections"]}
            self.assertEqual(feed["feat-high"]["featured"], 1)
            self.assertEqual(feed["feat-high"]["featuredPriority"], 50)
            self.assertEqual(feed["feat-low"]["featured"], 1)
            self.assertNotIn("featured", feed["feat-expired"])
            self.assertNotIn("featured", feed["plain"])
            self.assertNotIn("feat-draft", feed)
            # Expired settings are cleaned out of collections.json too
            saved = {c["id"]: c for c in cs.load_collections()}
            self.assertNotIn("featured", saved["feat-expired"])
            self.assertNotIn("featuredUntil", saved["feat-expired"])
        finally:
            cs.save_collections(orig_cols)
            from generate_catalogs import generate_catalogs
            generate_catalogs(fetch_remote=False)

    def test_collection_featured_fields(self):
        self.assertEqual(cs.collection_featured_fields({}), {})
        self.assertEqual(cs.collection_featured_fields({"featured": False, "featuredUntil": "2099-01-01"}), {})
        self.assertEqual(
            cs.collection_featured_fields({"featured": True, "featuredUntil": " 2099-01-01 ", "featuredPriority": "7"}),
            {"featured": True, "featuredUntil": "2099-01-01", "featuredPriority": 7})
        self.assertEqual(cs.collection_featured_fields({"featured": True, "featuredPriority": 0}), {"featured": True})


class TestManageBatchPR(unittest.TestCase):
    def test_parse_command_single_index(self):
        import manage_batch_pr
        targets, reason = manage_batch_pr.parse_command("/reject 2")
        self.assertEqual(targets, ["2"])
        self.assertEqual(reason, "Not specified")

    def test_parse_command_multiple_indices(self):
        import manage_batch_pr
        targets, reason = manage_batch_pr.parse_command("/reject 2 4")
        self.assertEqual(targets, ["2", "4"])
        self.assertEqual(reason, "Not specified")

        targets, reason = manage_batch_pr.parse_command("/reject 2, 4")
        self.assertEqual(targets, ["2", "4"])
        self.assertEqual(reason, "Not specified")

        targets, reason = manage_batch_pr.parse_command("/reject #2, #4 not suitable")
        self.assertEqual(targets, ["2", "4"])
        self.assertEqual(reason, "not suitable")

    def test_parse_command_ids_and_aliases(self):
        import manage_batch_pr
        targets, reason = manage_batch_pr.parse_command("/drop lingerie-model")
        self.assertEqual(targets, ["lingerie-model"])
        self.assertEqual(reason, "Not specified")

        targets, reason = manage_batch_pr.parse_command("/remove lingerie-model blonde-mermaid inappropriate")
        self.assertEqual(targets, ["lingerie-model", "blonde-mermaid"])
        self.assertEqual(reason, "inappropriate")

        targets, reason = manage_batch_pr.parse_command("/reject 3 blurry image")
        self.assertEqual(targets, ["3"])
        self.assertEqual(reason, "blurry image")

    def test_parse_pr_table(self):
        import manage_batch_pr
        mock_body = """
## Batch Screensaver Submission
| Item | Preview | Title | Author | Category | Target ID |
|---|---|---|---|---|---|
| **1** | <img src='t1.jpg' /> | **Raven** | Author1 | Nature | `raven-2` |
| **2** | <img src='t2.png' /> | ~~**Lingerie model**~~ *(❌ Rejected: test)* | Author2 | Model | `lingerie-model` |
| **3** | <img src='t3.png' /> | **Mermaid** | Author3 | Fantasy | `mermaid` |
"""
        table = manage_batch_pr.parse_pr_table(mock_body)
        self.assertEqual(len(table), 3)
        self.assertEqual(table[1]["title"], "Raven")
        self.assertEqual(table[1]["id"], "raven-2")
        self.assertFalse(table[1]["is_rejected"])

        self.assertEqual(table[2]["title"], "Lingerie model")
        self.assertEqual(table[2]["id"], "lingerie-model")
        self.assertTrue(table[2]["is_rejected"])

        self.assertEqual(table[3]["title"], "Mermaid")
        self.assertEqual(table[3]["id"], "mermaid")
        self.assertFalse(table[3]["is_rejected"])


class TestAspectFitUpscaling(unittest.TestCase):
    def test_fit_transparent_upscales_small_rgba_image(self):
        import process_change_suggestion as pcs
        small = Image.new("RGBA", (600, 600), (255, 0, 0, 255))
        fitted = pcs.fit_transparent(small, 1860, 2480)
        self.assertEqual(fitted.size, (1860, 2480))
        self.assertEqual(fitted.getbbox(), (0, 310, 1860, 2170))

    def test_composite_over_checkerboard_upscales_small_rgba_image(self):
        import process_change_suggestion as pcs
        small = Image.new("RGBA", (90, 90), (255, 0, 0, 255))
        comp = pcs.composite_over_checkerboard(small, 180, 240)
        self.assertEqual(comp.size, (180, 240))
        # Center strip should be solid red after upscaling to 180x180
        self.assertEqual(comp.getpixel((0, 120)), (255, 0, 0))
        self.assertEqual(comp.getpixel((179, 120)), (255, 0, 0))

    def test_build_thumbnails_upscales_small_sources(self):
        import build_thumbnails as bt
        small_rgba = Image.new("RGBA", (60, 90), (0, 128, 255, 255))
        small_rgba.putpixel((30, 45), (0, 0, 0, 0))
        web_thumb, is_trans = bt.render_thumbnail(small_rgba, is_transparent=True, bake_checkerboard=False)
        self.assertTrue(is_trans)
        self.assertEqual(web_thumb.size, (180, 240))
        self.assertEqual(web_thumb.getbbox(), (10, 0, 170, 240))

        plugin_thumb, is_trans_plugin = bt.render_thumbnail(small_rgba, is_transparent=True, bake_checkerboard=True)
        self.assertTrue(is_trans_plugin)
        self.assertEqual(plugin_thumb.size, (180, 240))
        self.assertEqual(plugin_thumb.getpixel((12, 12)), (0, 128, 255))

        small_rgb = Image.new("RGB", (60, 90), (10, 20, 30))
        rgb_thumb, is_trans_rgb = bt.render_thumbnail(small_rgb, is_transparent=False, bake_checkerboard=False)
        self.assertFalse(is_trans_rgb)
        self.assertEqual(rgb_thumb.size, (180, 240))
        # Upscaled 60x90 -> 160x240 centered horizontally (x in 10..170)
        self.assertEqual(rgb_thumb.getpixel((0, 120)), (255, 255, 255))
        self.assertEqual(rgb_thumb.getpixel((90, 120)), (10, 20, 30))

    def test_catalog_studio_composite_over_checkerboard_upscales(self):
        small = Image.new("RGBA", (90, 90), (255, 0, 0, 255))
        comp = cs.composite_over_checkerboard(small, 180, 240)
        self.assertEqual(comp.size, (180, 240))
        self.assertEqual(comp.getpixel((0, 120)), (255, 0, 0))
        self.assertEqual(comp.getpixel((179, 120)), (255, 0, 0))


class TestCollectionCovers(unittest.TestCase):
    """Cover picks, hashing and layouts; builds images in memory only."""

    def setUp(self):
        import build_collection_covers as bcc
        self.bcc = bcc
        self.catalog_map = bcc.load_catalog_map()
        ids = [i for i in self.catalog_map if bcc.find_wallpaper_path(i)]
        self.assertGreaterEqual(len(ids), 6)
        self.ids = ids[:6]
        self.col = {"id": "test-cover", "title": "Test Cover", "items": list(self.ids),
                    "coverMode": "auto", "coverLayout": "grid"}

    def test_pinned_items_come_first_in_order(self):
        col = dict(self.col, coverItems=[self.ids[5], self.ids[3], "not-a-member"])
        picks = self.bcc.pick_cover_items(col, 4, self.catalog_map)
        self.assertEqual(picks[:2], [self.ids[5], self.ids[3]])
        self.assertEqual(len(picks), 4)
        self.assertEqual(len(set(picks)), 4)
        self.assertNotIn("not-a-member", picks)

    def popular_map(self):
        """Catalog map where ids[5] is most downloaded, ids[0] least."""
        cmap = {k: dict(v) for k, v in self.catalog_map.items()}
        for rank, item_id in enumerate(self.ids):
            cmap[item_id]["downloads"] = 1000 + rank * 100
            cmap[item_id]["author"] = f"artist-{rank}"
        return cmap

    def test_auto_picks_most_downloaded(self):
        picks = self.bcc.pick_cover_items(self.col, 4, self.popular_map())
        self.assertEqual(picks, [self.ids[5], self.ids[4], self.ids[3], self.ids[2]])

    def test_reordering_keeps_the_cover(self):
        cmap = self.popular_map()
        col = dict(self.col)
        picks = self.bcc.pick_cover_items(col, 4, cmap)
        self.bcc.remember_picks(col, picks)
        h1 = self.bcc.compute_collection_cover_hash(col, picks)
        col["items"] = list(reversed(col["items"]))
        # Popularity shifts too: the saved picks still win
        cmap[self.ids[0]]["downloads"] = 99999
        picks2 = self.bcc.pick_cover_items(col, 4, cmap)
        self.assertEqual(picks2, picks)
        self.assertEqual(self.bcc.compute_collection_cover_hash(col, picks2), h1)
        # Rebuild Cover (repick) follows the new download counts
        fresh = self.bcc.pick_cover_items(col, 4, cmap, repick=True)
        self.assertEqual(fresh[0], self.ids[0])

    def test_removed_pick_is_replaced_by_next_most_popular(self):
        cmap = self.popular_map()
        col = dict(self.col)
        self.bcc.remember_picks(col, self.bcc.pick_cover_items(col, 4, cmap))
        col["items"] = [i for i in col["items"] if i != self.ids[4]]
        picks = self.bcc.pick_cover_items(col, 4, cmap)
        self.assertEqual(picks, [self.ids[5], self.ids[3], self.ids[2], self.ids[1]])

    def test_pinned_items_are_not_saved_as_auto_picks(self):
        col = dict(self.col, coverItems=[self.ids[0]])
        picks = self.bcc.pick_cover_items(col, 4, self.popular_map())
        self.bcc.remember_picks(col, picks)
        self.assertEqual(picks[0], self.ids[0])
        self.assertNotIn(self.ids[0], col["coverPicks"])
        self.assertEqual(len(col["coverPicks"]), 3)

    def test_small_collection_still_fills_cover(self):
        col = dict(self.col, items=self.ids[:2])
        picks = self.bcc.pick_cover_items(col, 4, self.catalog_map)
        self.assertEqual(sorted(picks), sorted(self.ids[:2]))
        img = self.bcc.build_grid_cover(col, picks)
        self.assertEqual(img.size, (self.bcc.TARGET_W, self.bcc.TARGET_H))

    def test_hash_changes_with_item_count(self):
        picks = self.bcc.pick_cover_items(self.col, 4, self.catalog_map)
        h1 = self.bcc.compute_collection_cover_hash(self.col, picks)
        bigger = dict(self.col, items=self.col["items"] + ["extra-item"])
        h2 = self.bcc.compute_collection_cover_hash(bigger, picks)
        self.assertNotEqual(h1, h2)

    def test_retired_layouts_fall_back_to_grid(self):
        for layout in ("fan", "hero", None, "bogus"):
            self.assertEqual(self.bcc.normalize_layout(layout), "grid")
        self.assertEqual(self.bcc.normalize_layout("feature"), "feature")

    def test_all_layouts_render_full_size(self):
        picks = self.bcc.pick_cover_items(self.col, 4, self.catalog_map)
        long_title = dict(self.col, title="A Rather Long Collection Title For Wrapping")
        for build in (self.bcc.build_grid_cover, self.bcc.build_feature_cover, self.bcc.build_item_cover):
            for col in (self.col, long_title):
                img = build(col, picks)
                self.assertEqual(img.size, (self.bcc.TARGET_W, self.bcc.TARGET_H))

    def test_transparent_art_gets_visible_backdrop(self):
        dark_art = Image.new("RGBA", (30, 40), (0, 0, 0, 0))
        dark_art.paste((0, 0, 0, 255), (10, 10, 20, 30))
        light_art = Image.new("RGBA", (30, 40), (0, 0, 0, 0))
        light_art.paste((255, 255, 255, 255), (10, 10, 20, 30))
        self.assertEqual(self.bcc.flatten(dark_art).getpixel((0, 0)), self.bcc.LIGHT_BACKDROP)
        self.assertEqual(self.bcc.flatten(light_art).getpixel((0, 0)), self.bcc.DARK_BACKDROP)


if __name__ == '__main__':
    unittest.main()




