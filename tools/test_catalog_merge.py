"""Tests for the field-aware catalog merge used by the studio's pull."""

import os
import sys
import json
import unittest

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

import catalog_studio as cs


def item(iid, **fields):
    base = {'id': iid, 'title': iid.title(), 'downloads': 10, 'wilson': 0.0, 'likes': 0}
    base.update(fields)
    return base


class TestMergeCatalogItems(unittest.TestCase):
    def test_stats_take_upstream(self):
        base = [item('a')]
        ours = [item('a', downloads=12)]
        theirs = [item('a', downloads=15, wilson=0.4, likes=2)]
        merged, conflicts = cs.merge_catalog_items(base, ours, theirs)
        self.assertEqual(merged[0]['downloads'], 15)
        self.assertEqual(merged[0]['wilson'], 0.4)
        self.assertEqual(merged[0]['likes'], 2)
        self.assertEqual(conflicts, [])

    def test_studio_edit_kept_when_upstream_unchanged(self):
        base = [item('a')]
        ours = [item('a', featured=True, featuredPriority=3)]
        theirs = [item('a')]
        merged, conflicts = cs.merge_catalog_items(base, ours, theirs)
        self.assertTrue(merged[0]['featured'])
        self.assertEqual(merged[0]['featuredPriority'], 3)
        self.assertEqual(conflicts, [])

    def test_upstream_edit_kept_when_studio_unchanged(self):
        base = [item('a')]
        ours = [item('a')]
        theirs = [item('a', title='New Title')]
        merged, conflicts = cs.merge_catalog_items(base, ours, theirs)
        self.assertEqual(merged[0]['title'], 'New Title')
        self.assertEqual(conflicts, [])

    def test_editorial_conflict_keeps_studio_and_reports(self):
        base = [item('a')]
        ours = [item('a', featured=True)]
        theirs = [item('a', featured=False)]
        merged, conflicts = cs.merge_catalog_items(base, ours, theirs)
        self.assertTrue(merged[0]['featured'])
        self.assertEqual(conflicts, ['a.featured'])

    def test_new_upstream_items_are_added(self):
        base = [item('a')]
        ours = [item('a')]
        theirs = [item('a'), item('new-one')]
        merged, _ = cs.merge_catalog_items(base, ours, theirs)
        self.assertEqual([m['id'] for m in merged], ['a', 'new-one'])

    def test_local_additions_are_kept(self):
        base = [item('a')]
        ours = [item('a'), item('mine')]
        theirs = [item('a')]
        merged, _ = cs.merge_catalog_items(base, ours, theirs)
        self.assertEqual([m['id'] for m in merged], ['a', 'mine'])

    def test_upstream_removal_is_honored(self):
        base = [item('a'), item('gone')]
        ours = [item('a'), item('gone')]
        theirs = [item('a')]
        merged, _ = cs.merge_catalog_items(base, ours, theirs)
        self.assertEqual([m['id'] for m in merged], ['a'])

    def test_local_removal_is_honored(self):
        base = [item('a'), item('removed')]
        ours = [item('a')]
        theirs = [item('a'), item('removed')]
        merged, _ = cs.merge_catalog_items(base, ours, theirs)
        self.assertEqual([m['id'] for m in merged], ['a'])

    def test_no_base_means_union(self):
        merged, conflicts = cs.merge_catalog_items([], [item('a')], [item('b')])
        self.assertEqual(sorted(m['id'] for m in merged), ['a', 'b'])
        self.assertEqual(conflicts, [])

    def test_json_text_round_trip(self):
        base = json.dumps([item('a')])
        ours = json.dumps([item('a', featured=True)])
        theirs = json.dumps([item('a', downloads=99)])
        text, conflicts = cs.merge_catalog_json_text(base, ours, theirs)
        data = json.loads(text)
        self.assertEqual(data[0]['downloads'], 99)
        self.assertTrue(data[0]['featured'])
        self.assertEqual(conflicts, [])


if __name__ == '__main__':
    unittest.main()
