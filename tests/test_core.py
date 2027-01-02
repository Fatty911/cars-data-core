import hashlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import cars_data_core as core
import sync_core as sync


ROOT = Path(__file__).resolve().parents[1]


class CatalogueProcessing(unittest.TestCase):
    def test_disputed_candidates_do_not_consume_a_second_choice(self):
        values = {('a', 1): 9, ('a', 2): 9, ('b', 2): 7, ('b', 1): 9,
                  ('c', 2): 6, ('c', 3): 8}
        for left in ('abc', 'cba'):
            self.assertEqual(core.reciprocal_matches(
                left, [1, 2, 3], threshold=7, max_pairs=9, score=lambda x, y: values.get((x, y))),
                [('c', 3)])
        self.assertEqual(core.reciprocal_matches(
            'abc', [1, 2, 3], threshold=7, max_pairs=8, score=lambda x, y: self.fail()), [])

    def test_old_missing_ids_use_only_unreserved_successors(self):
        old = [dict(key=k, parent=p) for k, p in [(None,1),('lost',3),('A',4),(None,2),(None,5)]]
        new = [dict(key=k, parent=p) for k, p in [('A',1),('B',2),('C',9)]]
        passes = lambda a,b: [(lambda r:r['parent'], lambda x,y:True),
                              (lambda r:1,lambda x,y:y['parent']==5)]
        policy = dict(key=lambda r:r['key'], legacy_passes=passes)
        result = core.retained_observations(old, new, **policy)
        self.assertEqual(result, [(old[1],None),(old[2],new[0]),(old[3],new[1]),
                                  (old[0],None),(old[4],new[2])])
        with self.assertRaises(ValueError):
            core.retained_observations(old, new+new[:1], **policy)
        with self.assertRaises(ValueError):
            core.retained_observations(old+old[1:2], new, **policy)

    def test_source_shares_count_each_row_and_flag_once(self):
        fields = core.source_coverage(['aa','ab','b'], ['ab'], ['a','b','c'],
                                      includes=lambda row,src:src in row,
                                      reason=lambda row:'valid' if row=='ab' else 'check')
        self.assertEqual(fields['a'], dict(rows=2, kept=1, share_before=0.6667,
                         share_after=1.0, first_blocked_by_condition={'check':1,'valid':1}))
        self.assertEqual(fields['c']['rows'], 0)
        self.assertEqual(core.source_coverage([], [], ['c'], includes=None, reason=None)['c']['share_after'], 0)

    def test_readings_preserve_absence_conflict_and_provider_order(self):
        observations = [('one', {'weight': '20', 'a': 0}), ('two', {'weight': '20.0', 'a': 1})]
        fields = dict(core.field_readings(observations, read=dict.get, normalize=str,
                                          missing=lambda v: v == 'None'))
        self.assertEqual(fields['a'][0], core.Reading('one', 0, '0'))
        rules = dict(compare=float, preferred=lambda rows: rows[-1].raw, disputed=tuple)
        self.assertEqual(core.resolve_readings(fields['weight'], **rules), '20.0')
        self.assertEqual(core.resolve_readings(fields['a'], **rules), tuple(fields['a']))
        self.assertEqual(core.resolve_readings(fields['a'], equivalent=lambda a, b: True, **rules), 1)
        with self.assertRaises(ValueError):
            core.resolve_readings([], **rules)

    def test_resolve_evidence_precedence(self):
        oem_rule = dict(is_oem=lambda r: r.source == "oem")
        # 1. OEM + >=1 agreeing media overrides dissenting media
        res = core.resolve_evidence([
            core.Reading("portalA", "yes", True),
            core.Reading("portalB", "yes", True),
            core.Reading("oem", "yes", True),
            core.Reading("portalC", "no", False),
        ], **oem_rule)
        self.assertEqual((res.status, res.resolved, res.key), ("oem_media", True, True))
        self.assertEqual(res.oem_sources, ("oem",))
        self.assertEqual(res.media_sources, ("portalA", "portalB"))
        self.assertEqual(res.dissenting_media, ("portalC",))
        self.assertEqual(len(res.winning), 3)
        self.assertEqual(len(res.rejected), 1)
        self.assertIsNone(res.single_source)

        # 1b. Even 1 agreeing media + OEM beats 2 dissenting media sites
        res = core.resolve_evidence([
            core.Reading("oem", "0", 0),
            core.Reading("portalA", "0", 0),
            core.Reading("portalB", "1", 1),
            core.Reading("portalC", "1", 1),
        ], **oem_rule)
        self.assertEqual((res.status, res.resolved, res.key), ("oem_media", True, 0))
        self.assertEqual(res.media_sources, ("portalA",))
        self.assertEqual(res.dissenting_media, ("portalB", "portalC"))

        # 2. OEM only
        res = core.resolve_evidence([core.Reading("oem", "no", False)], **oem_rule)
        self.assertEqual((res.status, res.resolved, res.key), ("oem_only", True, False))

        # 3. Exactly 1 media site conflicts with OEM -> OEM wins (repeated rows from same portal count once)
        res = core.resolve_evidence([
            core.Reading("oem", "AWD", "AWD"),
            core.Reading("portalA", "FWD", "FWD"),
            core.Reading("portalA", "FWD", "FWD"),
        ], **oem_rule)
        self.assertEqual((res.status, res.resolved, res.key), ("oem_override", True, "AWD"))
        self.assertEqual(res.dissenting_media, ("portalA",))
        self.assertEqual(len(res.rejected), 2)

        # 4. No OEM, 1 media site -> keep single_source label
        res = core.resolve_evidence([
            core.Reading("portalA", "5.4", "5.4"),
            core.Reading("portalA", "5.4", "5.4"),
        ], **oem_rule)
        self.assertEqual((res.status, res.resolved, res.key, res.single_source),
                         ("single_media", True, "5.4", "portalA"))

        # 5. No OEM, >=2 media sites all agreeing -> multi_media
        res = core.resolve_evidence([
            core.Reading("portalA", "5.4", "5.4"),
            core.Reading("portalB", "5.4", "5.4"),
        ], **oem_rule)
        self.assertEqual((res.status, res.resolved, res.key, res.media_sources, res.single_source),
                         ("multi_media", True, "5.4", ("portalA", "portalB"), None))

        # 6. No OEM, >=2 media sites conflicting -> conflict
        res = core.resolve_evidence([
            core.Reading("portalA", "yes", True),
            core.Reading("portalB", "no", False),
        ], **oem_rule)
        self.assertEqual((res.status, res.resolved, res.key), ("conflict", False, None))

        # 7. >=2 media sites agreeing with each other but conflicting with OEM -> conflict
        res = core.resolve_evidence([
            core.Reading("oem", "yes", True),
            core.Reading("portalA", "no", False),
            core.Reading("portalB", "no", False),
        ], **oem_rule)
        self.assertEqual((res.status, res.resolved, res.dissenting_media),
                         ("conflict", False, ("portalA", "portalB")))

        # Edge cases: split media vs OEM, OEM self-conflict, self-contradicting portal,
        # unnamed disagreement, missing, and separate scopes.
        self.assertEqual(core.resolve_evidence([
            core.Reading("oem", "A", "A"),
            core.Reading("portalA", "B", "B"),
            core.Reading("portalB", "C", "C"),
        ], **oem_rule).status, "conflict")
        self.assertEqual(core.resolve_evidence([
            core.Reading("oem", "A", "A"),
            core.Reading("oem", "B", "B"),
            core.Reading("portalA", "A", "A"),
        ], **oem_rule).status, "conflict")
        self.assertEqual(core.resolve_evidence([
            core.Reading("oem", "A", "A"),
            core.Reading("portalA", "A", "A"),
            core.Reading("portalA", "B", "B"),
            core.Reading("portalB", "B", "B"),
        ], **oem_rule).status, "conflict")
        self.assertEqual(core.resolve_evidence([
            core.Reading("oem", "A", "A"),
            core.Reading("", "B", "B"),
        ], **oem_rule).status, "conflict")
        self.assertEqual(core.resolve_evidence([], **oem_rule).status, "missing")
        scoped = core.resolve_evidence([
            {"src": "oem", "val": 500, "cycle": "CLTC"},
            {"src": "portalA", "val": 450, "cycle": "WLTC"},
        ], key=lambda r: r["val"], source=lambda r: r["src"],
           is_oem=lambda r: r["src"] == "oem", scope=lambda r: r["cycle"])
        self.assertEqual(scoped.status, "pending")
        self.assertEqual(scoped.by_scope["CLTC"].status, "oem_only")
        self.assertEqual(scoped.by_scope["WLTC"].status, "single_media")

    def test_cross_market_normalizers_and_refinement_resolution(self):
        # Exact rounding precision refinement with relative error guard.
        self.assertTrue(core.precision_refines("66.5", "66.45"))
        self.assertTrue(core.precision_refines("5.79", "5.785"))
        self.assertTrue(core.precision_refines("114", "113.7"))
        self.assertTrue(core.precision_refines("4", "4.02"))
        self.assertTrue(core.precision_refines("130.1", "130.15"))
        self.assertTrue(core.precision_refines("4", "4.0"))
        self.assertFalse(core.precision_refines("66.5", "66.5"))
        self.assertFalse(core.precision_refines("66.45", "66.5"))
        self.assertFalse(core.precision_refines("7", "6.72"))  # >1% gap (0-60mph vs 0-100km/h)
        self.assertFalse(core.precision_refines("0", "0.01"))
        self.assertFalse(core.precision_refines(True, "1.0"))

        # Mechanical gearbox canonicalization & generic-to-specific refinement.
        self.assertEqual(core.normalize_transmission("AT8"), "8AT")
        self.assertEqual(core.normalize_transmission("10-speed auto"), "10AT")
        self.assertEqual(core.normalize_transmission("DCT7"), "7DCT")
        self.assertEqual(core.normalize_transmission("6-speed manual"), "6MT")
        self.assertEqual(core.normalize_transmission("1-speed Auto"), "1-speed")
        self.assertEqual(core.normalize_transmission("Single-speed"), "1-speed")
        self.assertTrue(core.transmission_refines("Automatic", "AT8"))
        self.assertTrue(core.transmission_refines("Automatic", "1-speed Auto"))
        self.assertTrue(core.transmission_refines("Manual", "6MT"))
        self.assertFalse(core.transmission_refines("8AT", "7DCT"))
        self.assertFalse(core.transmission_refines("8AT", "AT8"))

        # Metric PS vs mechanical bhp from identical integer kW.
        self.assertTrue(core.same_horsepower_unit(204, 201))   # 150 kW
        self.assertTrue(core.same_horsepower_unit(95, 94))     # 70 kW
        self.assertFalse(core.same_horsepower_unit(200, 190))
        self.assertFalse(core.same_horsepower_unit(150, 151))

        # Range spacing normalization without altering non-numeric hyphens.
        self.assertEqual(core.normalize_range_spacing("711 - 1580"), "711-1580")
        self.assertEqual(core.normalize_range_spacing("E - CVT"), "E - CVT")

        # resolve_evidence with refines: precision & transmission collapse to unique finest value,
        # while competing incompatible maximals remain conflict.
        res_prec = core.resolve_evidence([
            core.Reading("portalA", "66.45", "66.45"),
            core.Reading("portalB", "66.5", "66.5"),
        ], refines=core.precision_refines)
        self.assertEqual((res_prec.status, res_prec.resolved, res_prec.key), ("multi_media", True, "66.45"))

        res_ambig = core.resolve_evidence([
            core.Reading("portalA", "66.45", "66.45"),
            core.Reading("portalB", "66.5", "66.5"),
            core.Reading("portalC", "66.52", "66.52"),
        ], refines=core.precision_refines)
        self.assertEqual(res_ambig.status, "conflict")

        res_tx = core.resolve_evidence([
            core.Reading("portalA", "AT8", "AT8"),
            core.Reading("portalB", "8-speed auto", "8-speed auto"),
            core.Reading("portalC", "Automatic", "Automatic"),
        ], key=lambda r: core.normalize_transmission(r.value), refines=core.transmission_refines)
        self.assertEqual((res_tx.status, res_tx.resolved, res_tx.key), ("multi_media", True, "8AT"))

        # Legacy/unattributed records never block OEM or unanimous >=2 attributed media.
        is_legacy = lambda r: r.source in ("legacy", "history")
        res_oem_legacy = core.resolve_evidence([
            core.Reading("oem", "16", "16"),
            core.Reading("history", "20", "20"),
        ], is_oem=lambda r: r.source == "oem", is_legacy=is_legacy)
        self.assertEqual((res_oem_legacy.status, res_oem_legacy.resolved, res_oem_legacy.key), ("oem_only", True, "16"))
        self.assertEqual(len(res_oem_legacy.rejected), 1)

        res_media_legacy = core.resolve_evidence([
            core.Reading("portalA", "13.2", "13.2"),
            core.Reading("portalB", "13.2", "13.2"),
            core.Reading("legacy", "13.1", "13.1"),
        ], is_legacy=is_legacy)
        self.assertEqual((res_media_legacy.status, res_media_legacy.resolved, res_media_legacy.key), ("multi_media", True, "13.2"))
        self.assertEqual(len(res_media_legacy.rejected), 1)

        # Conservative: 1 attributed media vs disagreeing legacy record still remains conflict.
        res_one_legacy = core.resolve_evidence([
            core.Reading("portalA", "170", "170"),
            core.Reading("legacy", "176", "176"),
        ], is_legacy=is_legacy)
        self.assertEqual(res_one_legacy.status, "conflict")

        # Exact same multi-value set across >=2 attributed media agrees.
        res_multiset = core.resolve_evidence([
            core.Reading("portalA", "112", "112"),
            core.Reading("portalA", "82", "82"),
            core.Reading("portalB", "82", "82"),
            core.Reading("portalB", "112", "112"),
        ])
        self.assertEqual((res_multiset.status, res_multiset.resolved, res_multiset.key),
                         ("multi_media", True, ("112", "82")))

        # Clean >=2 media consensus contained inside a noisy source's duplicate set resolves;
        # a cleanly dissenting 3rd source still stays conflict.
        res_noisy = core.resolve_evidence([
            core.Reading("portalA", "1417", "1417"),
            core.Reading("portalA", "1449", "1449"),
            core.Reading("portalB", "1417", "1417"),
            core.Reading("portalC", "1417", "1417"),
        ])
        self.assertEqual((res_noisy.status, res_noisy.resolved, res_noisy.key), ("multi_media", True, "1417"))
        self.assertEqual(len(res_noisy.rejected), 1)

        res_clean_dissent = core.resolve_evidence([
            core.Reading("portalA", "1449", "1449"),
            core.Reading("portalB", "1417", "1417"),
            core.Reading("portalC", "1417", "1417"),
        ])
        self.assertEqual(res_clean_dissent.status, "conflict")

    def test_partition_is_checked_after_multiple_rounds(self):
        rows = [{'id': i, 'obs': [i]} for i in range(4)]

        def combine(items, accept):
            def attach(base, peer):
                base['obs'].extend(peer['obs'])
                accept([base, peer], base)
            rest = core.match_rounds(items[:1], items[1:], bucket=lambda row: 'series',
                                     identity=lambda row: row['id'], attach=attach,
                                     passes=[lambda a, b: b['id'] == 1,
                                             lambda a, b: b['id'] == 2 and 1 in a['obs']])
            return items[:1] + rest

        result, groups = core.merge_with_origins(rows, combine)
        self.assertEqual(groups, [{0, 1, 2}, {3}])
        self.assertEqual(result[0]['obs'], [0, 1, 2])
        self.assertEqual(rows[0]['obs'], [0])
        for broken in [lambda items, accept: items[:-1],
                       lambda items, accept: items + items[:1],
                       lambda items, accept: [dict(row) for row in items],
                       lambda items, accept: accept(items[:2], items[-1])]:
            with self.assertRaisesRegex(ValueError, 'lineage'):
                core.merge_with_origins(rows, broken)
        with self.assertRaisesRegex(ValueError, 'identity'):
            core.match_rounds(rows[:1], rows[1:2], bucket=lambda r: 1, identity=lambda r: r['id'],
                              passes=[lambda a, b: True], attach=lambda a, b: a.update(id=42))


class StateAndStreams(unittest.TestCase):
    def test_replacement_preserves_bytes_and_failure_keeps_the_last_file(self):
        with TemporaryDirectory() as folder:
            target = Path(folder) / "record"
            core.atomic_write_bytes(target, b"v1\n", durable=False)
            with patch.object(core.os, "replace", side_effect=OSError("busy")):
                with self.assertRaises(OSError):
                    core.atomic_write_bytes(target, b"unpublished")
            self.assertEqual(target.read_bytes(), b"v1\n")
            self.assertEqual(list(target.parent.iterdir()), [target])
            core.atomic_write_bytes(target, b"\x00v2\xff")
            self.assertEqual(target.read_bytes(), b"\x00v2\xff")
            with self.assertRaises(ValueError):
                core.atomic_write_bytes(target, b"bad", prefix="../escape-")

    def test_size_guard_survives_short_reads_and_bounded_overflow(self):
        class Short(io.BytesIO):
            def read(self, n):
                return super().read(min(n, 2))
        for body in [b"", b"value", b"abcdef"]:
            self.assertEqual(core.stream_digest(Short(body), max_bytes=len(body), chunk_size=3),
                             (hashlib.sha256(body).hexdigest(), len(body)))
        stream = Short(b"0123456789")
        with self.assertRaises(ValueError):
            core.stream_digest(stream, max_bytes=4)
        self.assertEqual(stream.tell(), 5)
        for opts in (dict(max_bytes=-1), dict(chunk_size=0)):
            with self.assertRaises(ValueError):
                core.stream_digest(stream, **opts)


class SpecificationSheets(unittest.TestCase):
    def test_matrix_and_archive_preserve_each_column(self):
        cars = [("A", [("Width", "1800"), ("Pack", "1"), ("Pack", "2")]),
                ("B", [("Width", "1800"), ("Seat", "3")])]
        matrix = core.specification_matrix(cars, "a"*64, identity=lambda r: [r[0]], cells=lambda r: r[1])
        self.assertEqual(matrix[2], [["Width", "1800"], ["Pack", ["1", ""]], ["Pack", ["2", ""]],
                                     ["Seat", ["", "3"]]])
        limits = dict(max_bytes=1000, max_compressed=500)
        packed = core.pack_sheets({"series": matrix}, **limits)
        self.assertEqual(core.unpack_sheets(packed, **limits), {"series": matrix})
        self.assertFalse(core.unpack_sheets({**packed, "sha256": "f"*64}, **limits))
        self.assertFalse(core.unpack_sheets(packed, max_bytes=12, max_compressed=500))
        with self.assertRaises(ValueError):
            core.pack_sheets({"series": matrix}, max_bytes=1000, max_compressed=12)
        self.assertTrue(core.matches_fields({"x": 12, "y": 13}, {"x": 12}))
        self.assertFalse(core.matches_fields({"x": 12}, {"x": "12"}))


class GroupCounts(unittest.TestCase):
    def test_unit_counts_keep_groups_and_members_distinct(self):
        rows = [("a", "x"), ("b", "x"), ("a", "y"), ("a", "x"), ("b", 0)]
        groups = core.group_counts(iter(rows), classify=lambda row: row)
        self.assertEqual(groups, {"a": {"x": 2, "y": 1}, "b": {"x": 1, 0: 1}})
        self.assertEqual(groups["a"].most_common(1), [("x", 2)])

    def test_weighted_groups_use_only_eligible_rows_and_exact_keys(self):
        rows = [
            {"key": ("a", "x"), "kind": "p", "n": 2},
            {"key": ("A", "x"), "kind": "p", "n": 3},
            {"key": ("b", "x"), "kind": "p", "n": 4},
            {"key": ("a", "x"), "kind": "q", "n": 1},
            {"key": ("b", "x"), "kind": "p", "n": -1},
            {"key": ("a", "y"), "kind": "p", "n": 0},
            {},
        ]

        def classify(row):
            if "key" in row:
                name, band = row["key"]
                return (name.lower(), band), row["kind"]

        groups = core.group_counts(iter(rows), classify=classify, weight=lambda row: row["n"])
        self.assertEqual(groups, {("a", "x"): {"p": 5, "q": 1}, ("b", "x"): {"p": 4}})

    def test_invalid_weights_are_not_coerced(self):
        for invalid in (True, 1.5, "2", None):
            with self.subTest(invalid), self.assertRaisesRegex(ValueError, "integer count"):
                core.group_counts([invalid], classify=lambda row: ("a", "x"), weight=lambda row: row)

    def test_partitioned_counts_reconcile_in_one_pass(self):
        rows = [
            ("A", "x", "p", 2), ("a", "y", "q", 4), ("a", "x", "p", 3),
            ("a", "x", "q", 1), ("b", "x", "p", 7),
            ("c", "x", None, 0), ("a", "y", None, -1), (),
        ]

        def partition(row):
            self.assertIsNotNone(row[2])
            return row[2]

        totals, parts = core.group_counts(
            iter(rows), classify=lambda r: (r[0].lower(), r[1]) if r else None,
            weight=lambda r: r[3], partition=partition)
        self.assertEqual(totals, {"a": {"x": 6, "y": 4}, "b": {"x": 7}})
        self.assertEqual(parts, {
            "a": {"p": {"x": 5}, "q": {"y": 4, "x": 1}},
            "b": {"p": {"x": 7}},
        })
        self.assertEqual(totals["a"], parts["a"]["p"] + parts["a"]["q"])

    def test_unit_counts_keep_exact_partition_keys(self):
        rows = [(0, "x"), ("0", "y"), (0, "x")]
        totals, parts = core.group_counts(
            rows, classify=lambda r: ("g", r[1]), partition=lambda r: r[0])
        self.assertEqual(totals, {"g": {"x": 2, "y": 1}})
        self.assertEqual(parts, {"g": {0: {"x": 2}, "0": {"y": 1}}})


class Availability(unittest.TestCase):
    def test_only_member_evidence_or_a_group_denial_applies(self):
        def classify(fact):
            if fact is not None:
                key, state = fact
                return (key.lower() if key is not None else None), state

        facts = [(None, "standard"), ("B", "absent"), ("A", "unknown"), None]

        def resolve(key):
            return core.resolve_availability(iter(facts), key, classify=classify)

        self.assertIsNone(resolve("a"))
        facts.append(("A", "optional"))
        self.assertEqual(resolve("a"), "optional")
        self.assertEqual(resolve("b"), "absent")
        self.assertIsNone(resolve("c"))
        facts.append((None, "absent"))
        self.assertEqual(resolve("a"), "absent")

    def test_optional_qualifies_standard_and_denial_takes_precedence(self):
        def resolve(states):
            return core.resolve_availability(states, 0, classify=lambda state: (0, state))

        self.assertIsNone(resolve([]))
        self.assertEqual(resolve(["unknown", "standard"]), "standard")
        for states in (["standard", "optional"], ["optional", "standard"]):
            self.assertEqual(resolve(states), "optional")
            self.assertEqual(resolve([*states, "absent"]), "absent")
            self.assertEqual(resolve(["absent", *states]), "absent")


class AgreedIndex(unittest.TestCase):
    def test_alias_collisions_cannot_be_undone_by_a_repeat(self):
        entries = [("x", 1), ("x", 2), ("x", 1), ("y", 0), ("y", 0),
                   ("z", None), ("z", 3), (None, 4), ("", 5)]
        for pairs in (iter(entries), reversed(entries)):
            self.assertEqual(core.agreed_index(pairs), {"x": None, "y": 0, "z": None})

    def test_equivalent_captures_keep_the_first_record_and_source_scope(self):
        first = {"data": {"x": 1}, "capture": "one"}
        repeat = {"data": {"x": 1}, "capture": "two"}
        different = {"data": {"x": 2}, "capture": "three"}
        a, b = ("a", 0), ("b", 0)
        pairs = [(a, first), (a, repeat), (b, first), (b, different), (b, first)]
        index = core.agreed_index(pairs, equivalent=lambda x, y: x["data"] == y["data"])
        self.assertIs(index[a], first)
        self.assertIsNone(index[b])
        self.assertIsNone(core.agreed_index(pairs)[a])


class DatedObservations(unittest.TestCase):
    def merge(self, history, rows, batch="r-20240301T230000Z", day="2024-03-02"):
        return core.merge_dated_observations(
            history, rows, batch=batch, prefix="r-", batch_day=day,
            identity=lambda row: row[0], observations=lambda row: row[1])

    def test_update_only_unambiguous_fields_and_identities(self):
        old = ["2024-02-27", "r-20240228T090000Z", "old"]
        history = {"x": {"mode": old, "other": old}, "y": {"mode": old}}
        rows = [
            ("y", [("mode", None, "one")]),
            (None, [("mode", None, "unknown")]),
            ("x", [("mode", "2024-02-29", "new"), ("mode", "2024-02-29", "new"),
                   ("other", None, "a"), ("other", None, "b"), ("other", None, "a"),
                   ("count", None, 0), ("invalid", "2024-02-30", "x"),
                   ("future", "2024-03-03", "x"), ("empty", None, "  ")]),
            ("y", [("mode", None, "two")]),
            ("y", [("mode", None, "three")]),
        ]
        result = self.merge(history, iter(rows))
        self.assertEqual(result, {
            "x": {"mode": ["2024-02-29", "r-20240301T230000Z", "new"],
                  "count": ["2024-03-02", "r-20240301T230000Z", 0], "other": old},
            "y": {"mode": old},
        })
        self.assertEqual(history, {"x": {"mode": old, "other": old}, "y": {"mode": old}})
        self.assertEqual(self.merge(result, reversed(rows)), result)

    def test_batch_order_and_observation_day_are_independent(self):
        history = self.merge({}, [("x", [("mode", "2024-02-29", "a")])])
        later = "r-20240302T010000Z"
        stale = [("x", [("mode", "2024-02-28", "b")])]
        self.assertEqual(self.merge(history, stale, later), history)
        early = [("x", [("mode", "2024-03-01", "c")])]
        self.assertEqual(self.merge(history, early, "r-20240301T010000Z"), history)
        fresh = [("x", [("mode", "2024-02-29", "d")])]
        self.assertEqual(self.merge(history, fresh, later)["x"]["mode"], ["2024-02-29", later, "d"])
        for changed in (early, fresh):
            with self.assertRaisesRegex(ValueError, "same batch"):
                self.merge(history, [("new", [("mode", None, "b")]), *changed])
            self.assertNotIn("new", history)

    def test_source_snapshots_can_be_atomic(self):
        old = ["2024-03-01", "20240301T090000Z", {"level": 1, "context": "old"}]
        history = {1: {"a": old, "b": old}}
        result = core.merge_dated_observations(
            history, [{"id": 1, "reports": {"a": {"level": 2}}}],
            batch="20240302T090000Z", batch_day="2024-03-02",
            identity=lambda row: row["id"],
            observations=lambda row: ((source, None, specs) for source, specs in row["reports"].items()))
        self.assertEqual(result[1], {"a": ["2024-03-02", "20240302T090000Z", {"level": 2}], "b": old})

    def test_reconfirmed_values_advance_only_their_own_provenance(self):
        old = ["2024-02-28", "r-20240228T090000Z", "a"]
        history = {"x": {"first": old, "second": old, "third": old}}
        rows = [("x", [("first", None, "a"), ("second", "2024-02-29", "a")])]
        with patch.object(core, "validate_batch", wraps=core.validate_batch) as validate:
            result = self.merge(history, rows)
        self.assertEqual(validate.call_count, 2)
        self.assertEqual(result["x"], {"first": ["2024-03-02", "r-20240301T230000Z", "a"],
                                       "second": ["2024-02-29", "r-20240301T230000Z", "a"],
                                       "third": old})

    def test_invalid_provenance_cannot_be_ordered(self):
        with self.assertRaises(ValueError):
            self.merge({}, [], day="2024-02-30")
        with self.assertRaises(ValueError):
            self.merge({}, [], batch="20240301T230000Z")
        with self.assertRaises(ValueError):
            self.merge({"x": {"mode": ["2024-02-29", "bad", "a"]}}, [("x", [("mode", None, "b")])])


class UniqueMatches(unittest.TestCase):
    def test_match_original_rows_in_order_without_combining_reports(self):
        base = {"key": "a", "group": "A", "reports": ["x"]}
        other = {"key": "b", "group": "B", "reports": ["x"]}
        rows = [{"group": "a", "report": name} for name in ("x", "y")]
        rows.extend([{"group": "c", "report": "z"}, {"group": "C", "report": "w"}])

        def compatible(old, new):
            self.assertEqual(old["group"], new["group"].upper())
            return new["report"] not in old["reports"]

        matches = core.match_unique_rows(
            iter([base, other]), iter(rows), bucket=lambda r: r["group"].lower(),
            identity=lambda r: r["key"], compatible=compatible)
        self.assertEqual(matches, [(rows[0], None), (rows[1], base), (rows[2], None), (rows[3], None)])
        self.assertIs(matches[1][0], rows[1])
        self.assertIs(matches[1][1], base)
        self.assertEqual(base["reports"], ["x"])

    def test_ambiguous_rows_block_every_competing_match_in_either_order(self):
        # The adapter decides which scores qualify. Even a lower qualifying
        # score prevents a match if the same row also has a stronger option.
        baseline = [(0, key) for key in "abcd"]
        rows = [(0, {"a": 4}), (0, {"a": 2, "b": 3, "c": 4}),
                (0, {"c": 3}), (0, {"b": 1, "d": 2})]
        for batch in (rows, rows[::-1]):
            matches = core.match_unique_rows(
                baseline, iter(batch), bucket=lambda r: r[0], identity=lambda r: r[1],
                compatible=lambda old, new: new[1].get(old[1], 0) >= 2)
            self.assertEqual(matches, [(row, baseline[3] if row is rows[3] else None)
                                       for row in batch])

    def test_claims_use_baseline_identity_and_preserve_repeated_inputs(self):
        baseline = [("a", 1), ("b", 1), ("c", 2), ("d", 0)]
        rows = ["a", "b", "c", "c", "c", "d"]
        matches = core.match_unique_rows(
            baseline, rows, bucket=lambda r: r[0], identity=lambda r: r[1],
            compatible=lambda old, new: True)
        self.assertEqual(matches, [(row, None) for row in rows[:-1]] + [("d", baseline[-1])])

    def test_empty_batches_and_missing_keys_do_not_create_matches(self):
        def match(baseline, rows):
            return core.match_unique_rows(
                baseline, rows, bucket=lambda r: r[0], identity=lambda r: r[1],
                compatible=lambda old, new: self.fail("ineligible pair"))

        rows = [(None, 1), ("", 2), ("a", None), ("b", "")]
        self.assertEqual(match(rows, []), [])
        self.assertEqual(match([], rows), [(row, None) for row in rows])
        self.assertEqual(match(rows, rows), [(row, None) for row in rows])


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

    def test_regular_file_digest_verifies_both_manifest_constraints(self):
        from cars_data_core import file_digest
        with TemporaryDirectory() as temp:
            path = Path(temp) / "sample"
            path.write_bytes(b"a\nb")
            digest, size = file_digest(path)
            self.assertEqual(size, 3)
            self.assertEqual(file_digest(path, metadata={"sha256": digest, "size": 3}), (digest, size))
            for wrong in ({"sha256": "bad"}, {"size": 2}):
                with self.assertRaisesRegex(ValueError, "mismatch"):
                    file_digest(path, metadata=wrong)
            with self.assertRaises(ValueError):
                file_digest(path.parent)

    def test_static_styles_preserve_local_overrides_and_fail_closed(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            (root / "docs").mkdir()
            (root / "scripts").mkdir()
            css = root / "docs/styles.css"
            local = ".local { color: red; }\n"
            css.write_text(local)
            js = root / "docs/app.js"
            files = {"catalogue.js": "example();\n", "cars_data_core.py": "pass\n"}
            js.write_text(sync.BEGIN + files["catalogue.js"] + sync.END)
            (root / "scripts/cars_data_core.py").write_text(files["cars_data_core.py"])
            (root / "cars-core.lock.json").write_text(json.dumps(sync.metadata("1.14.0", files)))
            with self.assertRaisesRegex(ValueError, "incomplete"):
                sync.sync(root, ("1.15.0", files))
            shared = ".common { padding: 2px; }\n"
            for invalid in ["", shared.rstrip(), shared + sync.CSS_END]:
                with self.assertRaises(ValueError):
                    sync.sync(root, ("1.15.0", files | {"catalogue.css": invalid}))
                self.assertEqual(css.read_text(), local)
            for version in ("1.15.0", "1.15.1"):
                shared += ".next { color: blue; }\n"
                sync.sync(root, (version, files | {"catalogue.css": shared}))
                self.assertEqual(sync.split_styles(css.read_text()), (local, shared))
            css.write_text(css.read_text().replace("blue", "green"))
            with self.assertRaisesRegex(ValueError, "differs"):
                sync.sync(root)

    def test_independent_upgrade_repeat_and_local_drift(self):
        version = (ROOT / "VERSION").read_text().strip()
        files = {name: (ROOT / name).read_text(encoding="utf-8") for name in sync.release_files(version)}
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
