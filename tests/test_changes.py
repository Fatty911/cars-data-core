import base64
import json
from pathlib import Path
import sqlite3
import unittest
from unittest.mock import patch

import review_changes as scan
import review_queue as queue


FILES = {"catalogue.js": "const shared = 1;\n", "cars_data_core.py": "value = 3\n"}
VERSION = "1.2.3"


def installed(market, version, files):
    module, app = scan.FIELDS[market]
    return {app: scan.BEGIN + files["catalogue.js"] + scan.END + "run();\n",
            module: files["cars_data_core.py"],
            scan.LOCK: json.dumps(scan.metadata(version, files))}


class ChangeClassification(unittest.TestCase):
    def compare(self, before, after, market="cn"):
        left, right = "1" * 40, "2" * 40
        changed = {p for p in before.keys() | after.keys() if before.get(p) != after.get(p)}
        with patch.object(scan, "resolve", side_effect=[left, right]), \
             patch.object(scan, "git", return_value="\0".join(sorted(changed)).encode()), \
             patch.object(scan, "blob", side_effect=lambda _, rev, p: (before if rev == left else after).get(p, "")):
            return scan.analyze(Path.cwd(), market, left, right)

    def test_style_refresh_never_swallows_a_local_override(self):
        from sync_core import CSS_BEGIN, CSS_END
        for market, path in (("cn", "docs/styles.css"), ("au", "site/styles.css")):
            old = installed(market, "1.14.0", FILES)
            old[path] = ".local {}\n"
            shared = ".shared {}\n"
            earlier = installed(market, "1.13.0", FILES) | {path: old[path]}
            extra = old | {path: CSS_BEGIN + shared + CSS_END + old[path]}
            self.assertTrue(self.compare(earlier, extra, market)["requires_review"])
            self.assertTrue(self.compare(earlier | {path: extra[path]}, old, market)["requires_review"])
            new = installed(market, "1.15.0", FILES | {"catalogue.css": shared})
            new[path] = CSS_BEGIN + shared + CSS_END + old[path]
            self.assertEqual(self.compare(old, new, market)["decision"], "core-refresh")
            for bad in (new[path] + ".extra {}\n", new[path].replace(".shared", ".changed"),
                        new[path] + CSS_END, ".override {}\n" + new[path]):
                self.assertNotEqual(self.compare(old, new | {path: bad}, market)["decision"], "core-refresh")

    def test_market_config_and_generic_changes(self):
        report = self.compare({}, {"config/sources.json": '{"key":"secret"}'}, "au")
        self.assertEqual(report["decision"], "market")
        self.assertFalse(report["requires_review"])
        self.assertNotIn("secret", json.dumps(report))
        generic = self.compare({}, {"au_cars/process.py": "def merge_rows(rows):\n    return sorted(rows)"}, "au")
        self.assertEqual(generic["decision"], "candidate")
        self.assertIn("sorted", generic["findings"][0]["calls"])

    def test_enum_hunk_is_mixed_and_private_values_stay_local(self):
        change = 'function splitEnumList(value) {\n  return state.rows.map(normalize, "private text");\n}'
        report = self.compare({}, {"docs/app.js": change, "tests/check.js": ""})
        self.assertEqual(report["decision"], "mixed")
        self.assertTrue(report["requires_review"])
        self.assertNotIn("private text", json.dumps(report))
        self.assertEqual(report["findings"][0]["symbol"], "splitEnumList")

    def test_call_like_text_in_literals_and_comments_is_not_a_dependency(self):
        for path, code in {
            "docs/app.js": '/*\nfunction ignored() {}\n*/\nfunction parse(v) {\n'
                           '  return clean(v, "hidden()"); // skipped()\n}',
            "scripts/parse.py": 'def parse(v):\n    return clean(v, "hidden()")  # skipped()',
        }.items():
            report = self.compare({}, {path: code})
            self.assertEqual([f["calls"] for f in report["findings"] if f["symbol"] == "parse"], [["clean"]])
            for value in ("ignored", "hidden", "skipped"):
                self.assertNotIn(value, json.dumps(report))

    def test_changed_facet_retains_unchanged_local_dependency(self):
        change = "function enumFacets(value) {\n  const field = state.field;\n  return [value];\n}"
        before = {"site/app.js": change}
        after = {"site/app.js": change.replace("[value]", "[field, value]")}
        self.assertEqual(self.compare(before, after, "au")["decision"], "mixed")

    def test_new_unrecognized_code_stays_in_review(self):
        for body in ("def bad(:", "def custom(value):\n    return value"):
            self.assertEqual(self.compare({}, {"scripts/custom.py": body})["decision"], "review")
        report = self.compare({}, {"config/rules.py": "def normalize(v): return v"})
        self.assertEqual(report["decision"], "candidate")
        self.assertTrue(self.compare({}, {"tools/sync_cars_core.py": ""})["requires_review"])

    def test_non_utf8_git_path_remains_reviewable(self):
        with patch.object(scan, "resolve", side_effect=["1" * 40, "2" * 40]), \
             patch.object(scan, "git", return_value=b"config/\xff.json\0"):
            report = scan.analyze(Path.cwd(), "cn", "HEAD^1", "HEAD")
        self.assertEqual(report["decision"], "review")
        self.assertEqual(report["findings"][0]["path"], r"config/\xff.json")

    def test_refresh_never_masks_a_market_edit(self):
        for market, (module, app) in scan.FIELDS.items():
            old_files = {name: "old\n" for name in FILES}
            before = installed(market, "1.2.2", old_files)
            after = installed(market, VERSION, FILES)
            report = self.compare(before, after, market)
            self.assertEqual(report["decision"], "core-refresh")
            self.assertEqual(report["core"], scan.metadata(VERSION, FILES))
            for edits in ({app: after[app] + "function sortVehicles(rows) { return rows; }"},
                          {app: "run();\n" + after[app].removesuffix("run();\n")},
                          {app: after[app].replace("shared", "changed")},
                          {app: scan.BEGIN + after[app]},
                          {module: "modified\n"}, {scan.LOCK: "{}"},
                          {"tests/check.js": "test();"}, {"tools/sync_cars_core.py": "run()"}):
                with self.subTest(market=market, edits=list(edits)):
                    self.assertTrue(self.compare(before, after | edits, market)["requires_review"])
            for old in ({}, before | {module: "drift\n"}, installed(market, VERSION, old_files),
                        installed(market, "1.2.4", FILES)):
                self.assertTrue(self.compare(old, after, market)["requires_review"])


class Inbox(unittest.TestCase):
    base, head, tip, release = (digit * 40 for digit in "1234")

    def database(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        queue.initialize(db)
        return db

    def setUp(self):
        self.db = self.database()
        with self.db:
            self.db.executemany("INSERT INTO cursors VALUES (?,?)", [(m, self.base) for m in scan.FIELDS])
        self.report = dict(market="cn", base=self.base, head=self.head, decision="mixed")
        self.release_info = dict(target_commitish=self.release, draft=False, prerelease=False,
                                 tag_name="v" + VERSION)
        self.tag = {"object": {"type": "commit", "sha": self.release}}
        # No test may contact a provider, including negative cases.
        self.api = self.enterContext(patch.object(queue, "api", side_effect=self.published))

    def published(self, resource):
        if resource == f"releases/tags/v{VERSION}":
            return self.release_info
        if resource == f"git/ref/tags/v{VERSION}":
            return self.tag
        for name, value in (FILES | {"VERSION": VERSION + "\n"}).items():
            if resource == f"contents/{name}?ref={self.release}":
                data = value.encode()
                return dict(type="file", encoding="base64", size=len(data),
                            content=base64.b64encode(data).decode())
        self.fail("unexpected release lookup")

    def test_queue_checks_the_actual_parent_and_advances_once(self):
        for history in (b"", self.head.encode(), f"{self.head} {self.tip} {self.base}".encode()):
            with patch.object(queue, "resolve", return_value=self.tip), \
                 patch.object(queue, "git", return_value=history), self.assertRaisesRegex(ValueError, "history"):
                queue.pending(self.db, Path.cwd(), "cn")
        with self.assertRaisesRegex(ValueError, "released core"):
            queue.record(self.db, self.report, "shared", "not released")
        for action, reason, release in (("refresh", "mixed", None), ("local", " ", None),
                                        ("local", "unverified", self.release)):
            with self.assertRaises(ValueError):
                queue.record(self.db, self.report, action, reason, release)
        queue.record(self.db, self.report, "deferred", "unclear")
        with self.assertRaisesRegex(ValueError, "cursor changed"):
            queue.record(self.db, self.report, "local", "duplicate")
        self.api.assert_not_called()
        self.assertEqual(self.db.execute("SELECT head,action FROM decisions").fetchall(),
                         [(self.head, "deferred")])

    def test_move_inbox_then_close_historical_release_without_rewinding(self):
        queue.record(self.db, self.report, "deferred", "awaiting release")
        moved = self.database()
        self.db.backup(moved)
        self.assertEqual(moved.execute("PRAGMA quick_check").fetchone(), ("ok",))
        checkout = Path("different-checkout")
        following = dict(market="cn", base=self.head, head=self.tip, decision="market")
        with patch.object(queue, "resolve", return_value=self.tip), \
             patch.object(queue, "git", return_value=f"{self.tip} {self.head}\n".encode()), \
             patch.object(queue, "analyze", return_value=following) as analyze:
            queue.record(moved, queue.pending(moved, checkout, "cn"), "local", "context")
            analyze.assert_called_once_with(checkout, "cn", self.head, self.tip)
        self.tag["object"]["sha"] = self.tip
        with self.assertRaisesRegex(ValueError, "tag"):
            queue.resolve_deferred(moved, "cn", self.head, "shared", "check", self.release)
        self.tag["object"]["sha"] = self.release
        queue.resolve_deferred(moved, "cn", self.head, "shared", "published", self.release)
        self.assertEqual(dict(moved.execute("SELECT * FROM cursors")), {"cn": self.tip, "au": self.base})
        result = moved.execute("SELECT action,reason,release,report FROM decisions WHERE head=?",
                               (self.head,)).fetchone()
        self.assertEqual(result[:3], ("shared", "awaiting release\npublished", self.release))
        self.assertEqual(json.loads(result[3]), self.report)
        with self.assertRaises(ValueError):
            queue.resolve_deferred(moved, "cn", self.head, "local", "duplicate")

    def test_failed_publication_checks_preserve_cursor(self):
        for invalid in (dict(draft=True), dict(prerelease=True), dict(target_commitish=self.tip),
                        dict(tag_name="v0.1.0")):
            with patch.dict(self.release_info, invalid), self.assertRaises(ValueError):
                queue.record(self.db, self.report, "shared", "check", self.release)
        self.assertEqual(self.db.execute("SELECT count(*) FROM decisions").fetchone(), (0,))
        queue.record(self.db, self.report, "shared", "published", self.release)
        self.assertEqual(self.db.execute("SELECT release FROM decisions").fetchone(), (self.release,))

    def test_refresh_needs_both_published_digests(self):
        report = dict(self.report, decision="core-refresh", core=scan.metadata(VERSION, FILES))
        for name in FILES:
            altered = scan.metadata(VERSION, FILES | {name: "other\n"})
            with self.assertRaisesRegex(ValueError, "published release"):
                queue.record(self.db, report | {"core": altered}, "refresh", "changed bytes")
        queue.record(self.db, report, "refresh", "verified")
        self.assertEqual(self.db.execute("SELECT release FROM decisions").fetchone(), (self.release,))
