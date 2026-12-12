import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import cars_data_core as core
import sync_core as sync


ROOT = Path(__file__).resolve().parents[1]


class Contracts(unittest.TestCase):
    def test_batch_order_requires_a_verified_anchor(self):
        core.validate_batch("raw-20240229T010203Z", prefix="raw-")
        with self.assertRaises(ValueError):
            core.validate_batch("20250229T010203Z")
        self.assertEqual(core.pending_batches(["a", "c", "b"], "a"), ["b", "c"])
        with self.assertRaises(ValueError):
            core.pending_batches(["c"], "a")

    def test_merge_preserves_ambiguous_rows_and_rejects_drift(self):
        before = [(1, "a"), (1, "b"), (2, "c")]
        fresh = [(1, "new"), (3, "added")]
        merged, stats = core.merge_partial(before, fresh, identity=lambda r: r[0],
                                           enrich=lambda a, b: (b, True))
        self.assertEqual(merged, before + [fresh[1]])
        self.assertEqual(stats["ambiguous_baseline_matches"], 1)
        with self.assertRaisesRegex(ValueError, "changed"):
            core.merge_partial(before, [(2, "d")], identity=lambda r: r[0],
                               enrich=lambda a, b: ((4, "e"), True))
        with self.assertRaisesRegex(ValueError, "duplicate"):
            core.merge_partial(before, fresh + fresh, identity=lambda r: r[0], enrich=None)

    def test_exact_lineage(self):
        core.check_partition([{0, 2}, {1}], 3)
        for bad in ([[0, 0], [1, 2]], [[0, 2]], [[0], [1, 3]]):
            with self.assertRaises(ValueError):
                core.check_partition(bad, 3)
        for bad in ([-1, 0], [False, 1], [0, 1.0]):
            with self.assertRaises(ValueError):
                core.check_partition([bad], 2)

    def test_moved_tag_fails_before_download(self):
        release = dict(target_commitish="a" * 40, tag_name="v1.0.1", draft=False, prerelease=False)
        with patch.object(sync, "api", side_effect=[release, {"object": {"type": "commit", "sha": "b" * 40}}]):
            with self.assertRaisesRegex(ValueError, "different commits"):
                sync.released_files()

    def test_independent_upgrade_repeat_and_local_drift(self):
        version = (ROOT / "VERSION").read_text().strip()
        files = {name: (ROOT / name).read_text(encoding="utf-8") for name in sync.FILES}
        for module_dir, site_dir in (("scripts", "docs"), ("au_cars", "site")):
            with self.subTest(module_dir), TemporaryDirectory() as temp:
                root = Path(temp)
                module = root / module_dir / "cars_data_core.py"
                app = root / site_dir / "app.js"
                module.parent.mkdir()
                app.parent.mkdir()
                old = {"cars_data_core.py": "# old\n", "catalogue.js": "// old\n"}
                module.write_text(old["cars_data_core.py"])
                app.write_text("before\n" + sync.BEGIN + old["catalogue.js"] + sync.END + "after\n")
                lock = root / "cars-core.lock.json"
                lock.write_text(json.dumps(sync.metadata("0.0.0", old)))
                self.assertEqual(sync.sync(root, (version, files)), version)
                self.assertEqual(sync.sync(root, (version, files)), version)
                self.assertTrue(app.read_text(encoding="utf-8").endswith(sync.END + "after\n"))
                with self.assertRaisesRegex(ValueError, "downgrade"):
                    sync.sync(root, ("0.0.0", old))
                module.write_text("# local\n")
                with self.assertRaisesRegex(ValueError, "differs"):
                    sync.sync(root, (version, files))
