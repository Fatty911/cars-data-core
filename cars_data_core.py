"""Portable, dependency-free primitives for independently released vehicle catalogues."""

import base64
from collections import Counter
from copy import deepcopy
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
import gzip
import hashlib
import io
import json
import os
from operator import eq
import re
import tempfile
import unicodedata
import zlib
from typing import NamedTuple


class Reading(NamedTuple):
    """A single supplier's original and comparable representations of a field."""

    source: str
    raw: object
    value: object


def field_readings(reports, *, read, normalize, missing):
    """Collect observations once per field. Keep source order, including disagreements."""
    reports = list(reports)
    fields = dict.fromkeys(field for _, record in reports for field in record)
    for field in fields:
        readings = []
        for source, record in reports:
            raw = read(record, field)
            value = normalize(raw)
            if not missing(value):
                readings.append(Reading(source, raw, value))
        yield field, readings


def resolve_readings(readings, *, compare, preferred, disputed, equivalent=None):
    """Keep an exact consensus, a preferred equivalent, or the complete disagreement."""
    if not readings:
        raise ValueError("cannot resolve an empty field")
    first = readings[0].value
    if all(item.value == first for item in readings):
        return first
    if equivalent and all(equivalent(a.raw, b.raw) for i, a in enumerate(readings)
                          for b in readings[i + 1:]):
        return preferred(readings)
    if len({compare(item.raw) for item in readings}) == 1:
        return preferred(readings)
    return disputed(readings)


_DECIMAL_RE = re.compile(r"^-?\d+(?:\.\d+)?$")
_RANGE_SPACE_RE = re.compile(r"(?<=\d)\s*([-~～])\s*(?=\d)")
_TX_PREFIX_RE = re.compile(r"^(AT|MT|DCT|AMT|CVT)\s*([1-9]\d?)$", re.IGNORECASE)
_TX_SPEED_RE = re.compile(
    r"^([1-9]\d?)\s*(?:-?\s*speed)?\s*(auto(?:matic)?|at|dct|dual[\s-]*clutch|mt|manual|amt|reduction|fixed[\s-]*gear|direct[\s-]*drive)$",
    re.IGNORECASE,
)
_TX_SINGLE_RE = re.compile(r"^single[\s-]*speed(?:\s+(?:auto(?:matic)?|reduction|direct[\s-]*drive))?$", re.IGNORECASE)
_TX_ECVT_RE = re.compile(r"^e[\s-]*cvt$", re.IGNORECASE)
_TX_CVT_RE = re.compile(r"^cvt$", re.IGNORECASE)
_TX_AUTO_SPECIFIC_RE = re.compile(
    r"^(?:[2-9]\d?(?:AT|DCT|AMT)|1-speed|E-CVT|CVT|S[\s-]*tronic|DSG|PDK|Tiptronic|Steptronic|Geartronic)$",
    re.IGNORECASE,
)
_TX_MANUAL_SPECIFIC_RE = re.compile(r"^[1-9]\d?MT$", re.IGNORECASE)
_TX_DCT_SPECIFIC_RE = re.compile(r"^[1-9]\d?DCT$", re.IGNORECASE)
_PS_PER_KW = 1.359621617
_HP_PER_KW = 1.34102209


def _parse_decimal(value):
    if isinstance(value, bool) or value is None:
        return None
    text = str(value).strip()
    if not _DECIMAL_RE.fullmatch(text):
        return None
    try:
        dec = Decimal(text)
    except InvalidOperation:
        return None
    if not dec.is_finite():
        return None
    frac = len(text.split(".", 1)[1]) if "." in text else 0
    return dec, frac


def precision_refines(coarse, fine, *, max_relative=0.01):
    """True when `fine` is a strictly higher-precision reading whose rounding matches `coarse`."""
    pc, pf = _parse_decimal(coarse), _parse_decimal(fine)
    if pc is None or pf is None:
        return False
    (dc, fc), (df, ff) = pc, pf
    if df == dc:
        return ff > fc
    if ff <= fc:
        return False
    step = Decimal(10) ** (-fc)
    diff = abs(df - dc)
    denom = max(abs(df), abs(dc))
    if denom == 0:
        return False
    return diff <= step / 2 and (diff / denom) <= Decimal(str(max_relative))


def normalize_range_spacing(value):
    """NFKC-normalize text and collapse stray whitespace around numeric range separators."""
    if not isinstance(value, str):
        return value
    text = unicodedata.normalize("NFKC", value).strip()
    text = _RANGE_SPACE_RE.sub(r"\1", text)
    return re.sub(r"\s+", " ", text)


def normalize_transmission(value):
    """Canonicalize equivalent mechanical gearbox notations (e.g. AT8 / 8AT / 8-speed auto -> 8AT)."""
    if not isinstance(value, str):
        return value
    text = unicodedata.normalize("NFKC", value).strip()
    if not text:
        return text
    match = _TX_PREFIX_RE.fullmatch(text)
    if match:
        return f"{match.group(2)}{match.group(1).upper()}"
    match = _TX_SPEED_RE.fullmatch(text)
    if match:
        gears, kind = match.group(1), match.group(2).lower()
        if kind.startswith("auto") or kind == "at":
            return "1-speed" if gears == "1" else f"{gears}AT"
        if "dct" in kind or "dual" in kind:
            return f"{gears}DCT"
        if kind.startswith("man") or kind == "mt":
            return f"{gears}MT"
        if kind == "amt":
            return f"{gears}AMT"
        return "1-speed" if gears == "1" else f"{gears}-speed"
    if _TX_SINGLE_RE.fullmatch(text):
        return "1-speed"
    if _TX_ECVT_RE.fullmatch(text):
        return "E-CVT"
    if _TX_CVT_RE.fullmatch(text):
        return "CVT"
    return re.sub(r"\s+", " ", text)


def transmission_refines(general, specific):
    """True when `specific` is a strictly more specific gearbox than `general` (e.g. Automatic -> 8AT)."""
    if not isinstance(general, str) or not isinstance(specific, str):
        return False
    cg = normalize_transmission(general)
    cs = normalize_transmission(specific)
    if cg.lower() == cs.lower():
        return False
    gl = cg.lower()
    if gl in ("automatic", "auto"):
        return bool(_TX_AUTO_SPECIFIC_RE.fullmatch(cs))
    if gl == "manual":
        return bool(_TX_MANUAL_SPECIFIC_RE.fullmatch(cs))
    if gl in ("dct", "dual-clutch", "dual clutch"):
        return bool(_TX_DCT_SPECIFIC_RE.fullmatch(cs))
    return False


def same_horsepower_unit(first, second):
    """True when two horsepower readings are metric PS vs mechanical bhp from the same integer kW."""
    pa, pb = _parse_decimal(first), _parse_decimal(second)
    if pa is None or pb is None:
        return False
    a, b = float(pa[0]), float(pb[0])
    if a == b:
        return True
    hi, lo = (a, b) if a > b else (b, a)
    if lo <= 0:
        return False
    kw_ps = round(hi / _PS_PER_KW)
    kw_hp = round(lo / _HP_PER_KW)
    return (
        kw_ps > 0
        and kw_ps == kw_hp
        and abs(hi - kw_ps * _PS_PER_KW) <= 0.6
        and abs(lo - kw_hp * _HP_PER_KW) <= 0.6
    )


def _apply_refinements(entries, refines):
    if refines is None or len(entries) < 2:
        return entries
    non_legacy_keys = list(dict.fromkeys(e[1] for e in entries if not e[5]))
    pool = non_legacy_keys if non_legacy_keys else list(dict.fromkeys(e[1] for e in entries))
    if len(pool) < 2:
        return entries
    maximals = [
        k for k in pool
        if not any(other != k and refines(k, other) for other in pool)
    ]
    if not maximals:
        return entries
    mapping = {}
    for k in dict.fromkeys(e[1] for e in entries):
        if k in maximals:
            continue
        targets = [m for m in maximals if refines(k, m)]
        if len(targets) == 1:
            mapping[k] = targets[0]
    if not mapping:
        return entries
    return [
        (item, mapping.get(item_key, item_key), raw_source, named, oem, legacy)
        for item, item_key, raw_source, named, oem, legacy in entries
    ]


class EvidenceResolution(NamedTuple):
    """Resolved field status under shared OEM and media-source precedence."""

    status: str
    resolved: bool
    key: object
    winning: tuple
    rejected: tuple
    oem_sources: tuple
    media_sources: tuple
    dissenting_media: tuple
    single_source: object
    by_scope: dict | None = None


def _resolve_scope_evidence(items, *, key, source, is_oem, is_legacy=None, refines=None):
    raw_entries = []
    for item in items:
        item_key = key(item)
        raw_source = source(item)
        named = raw_source is not None and str(raw_source).strip() != ""
        oem = bool(is_oem(item))
        legacy = False if oem else bool(is_legacy(item)) if is_legacy is not None else False
        raw_entries.append((item, item_key, raw_source, named, oem, legacy))

    if not raw_entries:
        return EvidenceResolution("missing", False, None, (), (), (), (), (), None)

    entries = _apply_refinements(raw_entries, refines)

    oem_keys = set()
    oem_sources = []
    oem_seen = set()
    media_by_source = {}
    unnamed_media = []
    legacy_facts = []
    oem_count = 0
    for item, item_key, raw_source, named, oem, legacy in entries:
        if oem:
            oem_count += 1
            oem_keys.add(item_key)
            if named and raw_source not in oem_seen:
                oem_seen.add(raw_source)
                oem_sources.append(raw_source)
        elif legacy:
            legacy_facts.append((item, item_key))
        elif named:
            bucket = media_by_source.setdefault(raw_source, [])
            if item_key not in bucket:
                bucket.append(item_key)
        else:
            unnamed_media.append((item, item_key))

    oem_tuple = tuple(oem_sources)
    if oem_count:
        if len(oem_keys) > 1:
            return EvidenceResolution("conflict", False, None, (), (), oem_tuple, (), (), None)
        oem_key = next(iter(oem_keys))
        agreeing_media = []
        dissenting_media = []
        for name, keys in media_by_source.items():
            if len(keys) == 1 and keys[0] == oem_key:
                agreeing_media.append(name)
            else:
                dissenting_media.append(name)
        agreeing_set = set(agreeing_media)
        unnamed_all_agree = all(item_key == oem_key for _, item_key in unnamed_media)
        winning = []
        rejected = []
        for item, item_key, raw_source, named, oem, legacy in entries:
            if (
                oem
                or (not legacy and named and raw_source in agreeing_set)
                or (not legacy and not named and item_key == oem_key)
                or (legacy and item_key == oem_key)
            ):
                winning.append(item)
            else:
                rejected.append(item)
        if agreeing_media:
            return EvidenceResolution(
                "oem_media", True, oem_key, tuple(winning), tuple(rejected),
                oem_tuple, tuple(agreeing_media), tuple(dissenting_media), None,
            )
        if not media_by_source and unnamed_all_agree:
            return EvidenceResolution(
                "oem_only", True, oem_key, tuple(winning), tuple(rejected),
                oem_tuple, (), (), None,
            )
        if len(media_by_source) == 1 and unnamed_all_agree:
            return EvidenceResolution(
                "oem_override", True, oem_key, tuple(winning), tuple(rejected),
                oem_tuple, (), tuple(dissenting_media), None,
            )
        return EvidenceResolution(
            "conflict", False, None, (), (), oem_tuple, (), tuple(dissenting_media), None,
        )

    media_sources = tuple(media_by_source.keys())
    if len(media_by_source) >= 2 and not unnamed_media:
        key_sets = [frozenset(keys) for keys in media_by_source.values()]
        # 1. Exact unanimous scalar or exact same multi-value set across all attributed media.
        if len(set(key_sets)) == 1:
            shared_set = key_sets[0]
            first_keys = next(iter(media_by_source.values()))
            winning = [item for item, k, _, _, _, legacy in entries if (not legacy) or k in shared_set]
            rejected = [item for item, k, _, _, _, legacy in entries if legacy and k not in shared_set]
            resolved_key = first_keys[0] if len(first_keys) == 1 else tuple(first_keys)
            return EvidenceResolution(
                "multi_media", True, resolved_key, tuple(winning), tuple(rejected),
                (), media_sources, (), None,
            )
        # 2. Clean consensus (>=2 single-value sources agree) contained inside every multi-value source.
        clean_keys = [keys[0] for keys in media_by_source.values() if len(keys) == 1]
        noisy_buckets = [keys for keys in media_by_source.values() if len(keys) > 1]
        if len(clean_keys) >= 2 and len(set(clean_keys)) == 1 and noisy_buckets:
            consensus = clean_keys[0]
            if all(consensus in bucket for bucket in noisy_buckets):
                winning = [item for item, k, *_ in entries if k == consensus]
                rejected = [item for item, k, *_ in entries if k != consensus]
                return EvidenceResolution(
                    "multi_media", True, consensus, tuple(winning), tuple(rejected),
                    (), media_sources, (), None,
                )

    all_keys = (
        {k for keys in media_by_source.values() for k in keys}
        | {k for _, k in unnamed_media}
        | {k for _, k in legacy_facts}
    )
    if len(all_keys) > 1:
        return EvidenceResolution("conflict", False, None, (), (), (), (), (), None)
    only_key = next(iter(all_keys))
    if len(media_sources) >= 2:
        return EvidenceResolution(
            "multi_media", True, only_key, tuple(items), (), (), media_sources, (), None,
        )
    return EvidenceResolution(
        "single_media", True, only_key, tuple(items), (), (), media_sources, (),
        media_sources[0] if len(media_sources) == 1 else None,
    )


def resolve_evidence(
    readings,
    *,
    key=lambda item: item.value,
    source=lambda item: item.source,
    is_oem=lambda item: False,
    is_legacy=None,
    refines=None,
    scope=None,
):
    """Resolve OEM vs media-source observations using shared market precedence."""
    items = list(readings)
    if not items:
        return EvidenceResolution("missing", False, None, (), (), (), (), (), None)
    if scope is None:
        return _resolve_scope_evidence(
            items, key=key, source=source, is_oem=is_oem, is_legacy=is_legacy, refines=refines,
        )
    scoped = {}
    for item in items:
        scoped.setdefault(scope(item), []).append(item)
    if len(scoped) == 1 and "" not in scoped:
        return _resolve_scope_evidence(
            items, key=key, source=source, is_oem=is_oem, is_legacy=is_legacy, refines=refines,
        )
    by_scope = {
        ctx: _resolve_scope_evidence(
            group, key=key, source=source, is_oem=is_oem, is_legacy=is_legacy, refines=refines,
        )
        for ctx, group in scoped.items()
    }
    empty_group = scoped.get("")
    empty_conflict = bool(empty_group and len({key(item) for item in empty_group}) > 1)
    has_conflict = any(ctx != "" and res.status == "conflict" for ctx, res in by_scope.items())
    status = "pending" if empty_conflict else ("conflict" if has_conflict else "pending")
    return EvidenceResolution(status, False, None, (), (), (), (), (), None, by_scope=by_scope)


def matches_fields(actual, expected):
    """Exact local anchors. The adapter chooses fields, units and comparisons."""
    return all(actual.get(key) == value for key, value in expected.items())


def specification_matrix(variants, digest, *, identity, cells, max_rows=1600):
    """Preserve ordered headers and repeated labels without moving sparse values."""
    shape, lines = [], {}
    for index, item in enumerate(variants):
        shape.append(list(identity(item)))
        occurrences = Counter()
        for label, value in cells(item):
            occurrences[label] += 1
            key = (label, occurrences[label])
            if key not in lines:
                if len(lines) >= max_rows:
                    raise ValueError("too many specification headings")
                lines[key] = [""] * len(variants)
            lines[key][index] = value
    if not lines:
        return None
    return [digest, shape, [[k, row[0] if len(set(row)) == 1 else row]
                            for (k, _), row in lines.items()]]


def pack_sheets(records, *, max_bytes, max_compressed):
    body = json.dumps(records, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()
    if len(body) > max_bytes:
        raise ValueError("specification data exceeds decompression budget")
    data = gzip.compress(body, compresslevel=6, mtime=0)
    if len(data) > max_compressed:
        raise ValueError("specification archive too large")
    return {"sha256": hashlib.sha256(body).hexdigest(), "gzip": base64.b64encode(data).decode()}


def unpack_sheets(archive, *, max_bytes, max_compressed):
    """A damaged supplementary archive is ineligible for reuse."""
    try:
        encoded = archive["gzip"]
        if not isinstance(encoded, str) or len(encoded) > ((max_compressed+2)//3)*4:
            return {}
        compressed = base64.b64decode(encoded, validate=True)
        if len(compressed) > max_compressed:
            return {}
        with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as stream:
            body = stream.read(max_bytes + 1)
        if len(body) > max_bytes or hashlib.sha256(body).hexdigest() != archive["sha256"]:
            return {}
        result = json.loads(body)
        return result if isinstance(result, dict) else {}
    except (KeyError, OSError, EOFError, ValueError, TypeError, RecursionError, zlib.error):
        return {}


def validate_batch(value, *, prefix=""):
    if not isinstance(value, str) or not value.startswith(prefix):
        raise ValueError("invalid batch prefix")
    timestamp = value.removeprefix(prefix)
    if not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z", timestamp):
        raise ValueError("expected UTC batch YYYYMMDDTHHMMSSZ")
    datetime.strptime(timestamp, "%Y%m%dT%H%M%SZ")


def validate_producer(commit):
    if not isinstance(commit, str) or not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("producer commit must be a full Git SHA")


def asset_info(body, max_bytes):
    if not 0 < len(body) <= max_bytes:
        raise ValueError("asset empty or exceeds size limit")
    return {"size": len(body), "sha256": hashlib.sha256(body).hexdigest()}


def atomic_write_bytes(path, data, *, prefix=".asset-", durable=True):
    """Replace a state file from a unique temporary file on its filesystem."""
    if not isinstance(data, bytes):
        raise TypeError("expected bytes")
    if not isinstance(prefix, str) or "/" in prefix or "\\" in prefix or ":" in prefix:
        raise ValueError("invalid temporary file prefix")
    parent = os.path.dirname(os.fspath(path)) or "."
    fd, staging = tempfile.mkstemp(dir=parent, prefix=prefix)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            if durable:
                stream.flush()
                os.fsync(stream.fileno())
        os.replace(staging, path)
        if durable and hasattr(os, "O_DIRECTORY"):
            directory = os.open(parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
    finally:
        try:
            os.unlink(staging)
        except FileNotFoundError:
            pass


def stream_digest(source, *, max_bytes=None, chunk_size=1024 * 1024):
    """Read through EOF, consuming at most one extra byte on an oversized stream."""
    if type(chunk_size) is not int or chunk_size < 1:
        raise ValueError("invalid read window")
    if max_bytes is not None and (type(max_bytes) is not int or max_bytes < 0):
        raise ValueError("invalid byte limit")
    digest = hashlib.sha256()
    size = 0
    while True:
        window = chunk_size if max_bytes is None else min(chunk_size, max_bytes - size + 1)
        block = source.read(window)
        if not block:
            break
        size += len(block)
        if max_bytes is not None and size > max_bytes:
            raise ValueError("stream exceeds size limit")
        digest.update(block)
    return digest.hexdigest(), size


def file_digest(path, *, metadata=None, reference=None):
    """Stream a regular site asset, checking any declared size and checksum."""
    if path.is_symlink() or not path.is_file():
        raise ValueError("expected a regular publication asset")
    with path.open("rb") as source:
        digest, size = stream_digest(source)
    if metadata is not None:
        if "sha256" in metadata and metadata["sha256"] != digest:
            raise ValueError(f"manifest checksum mismatch: {reference or path.name}")
        if "size" in metadata and metadata["size"] != size:
            raise ValueError(f"manifest size mismatch: {reference or path.name}")
    return digest, size


def pending_batches(batches, current):
    """Order immutable batch IDs by collection time. Require an observed anchor."""
    if current not in batches:
        raise ValueError("published baseline missing from batch inventory")
    return [batch for batch in sorted(batches) if batch > current]


def group_counts(rows, *, classify, weight=None, partition=None):
    """Count members within exact groups in one pass.

    classify(row) returns a normalized (group, member) pair or None to skip.
    Only eligible rows need a weight. Each contributes one by default, or a
    positive integer from weight(row). Nonpositive counts create no groups.

    Return a member Counter per group. With partition(row), return a pair
    (groups, breakdown) where breakdown[group][partition_key] counts the
    same members using only contributing rows with that key.
    """
    groups = {}
    breakdown = {}
    for row in rows:
        pair = classify(row)
        if pair is None:
            continue
        group, member = pair
        count = 1 if weight is None else weight(row)
        if type(count) is not int:
            raise ValueError("expected an integer count")
        if count <= 0:
            continue
        if group not in groups:
            groups[group] = Counter()
        groups[group][member] += count
        if partition is not None:
            key = partition(row)
            parts = breakdown.setdefault(group, {})
            if key not in parts:
                parts[key] = Counter()
            parts[key][member] += count
    return groups if partition is None else (groups, breakdown)


def resolve_availability(facts, target, *, classify):
    """Resolve one member of a group from adapter-classified facts.

    classify(fact) returns (key, state) or None to skip. A None key denotes
    the whole group and can only veto. An applicable 'absent' wins, followed
    by 'optional' and then 'standard'. No recognized evidence returns None.
    """
    result = None
    for fact in facts:
        evidence = classify(fact)
        if evidence is None:
            continue
        key, state = evidence
        if state == "absent" and (key is None or key == target):
            return "absent"
        if key is None or key != target:
            continue
        if state == "optional" or (state == "standard" and result is None):
            result = state
    return result


def _valid_day(day):
    try:
        return isinstance(day, str) and date.fromisoformat(day).isoformat() == day
    except ValueError:
        return False


def agreed_index(pairs, *, equivalent=eq):
    """Index (key, record) pairs, retaining the first of equivalent reports.

    Scope keys in the adapter and skip missing keys. None marks an ambiguous
    record permanently, even if a later report repeats the first one.
    """
    index = {}
    for key, record in pairs:
        if key is None or key == "":
            continue
        if key not in index:
            index[key] = record
        elif index[key] is not None and (record is None or not equivalent(index[key], record)):
            index[key] = None
    return index


def _dated_records(items, batch, batch_day):
    for field, day, value in items:
        if not isinstance(field, str) or not field.strip() or value is None:
            continue
        if isinstance(value, str) and not value.strip():
            continue
        if day is None:
            day = batch_day
        elif not _valid_day(day) or day > batch_day:
            continue
        yield field, [day, batch, value]


def merge_dated_observations(history, rows, *, batch, batch_day, identity, observations, prefix=""):
    """Return an updated identity -> field -> [day, batch, value] mapping.

    Adapters supply the batch's local ISO day, a source-scoped identity (None
    to skip), and observations(row) yielding (field, ISO day or None, value).
    None dates explicitly use the batch day. Emit only normalized, eligible
    facts and keep dependent values together as one field. Treat inputs and
    unchanged records as immutable.

    Skip repeated identities and conflicting aliases. Replacement requires a
    newer batch and a nondecreasing day. A changed same-batch replay fails.
    """
    validate_batch(batch, prefix=prefix)
    if not _valid_day(batch_day):
        raise ValueError("invalid batch day")

    unique = {}
    for row in rows:
        key = identity(row)
        if key is None or key == "":
            continue
        unique[key] = None if key in unique else row

    result = dict(history)
    validated_batches = {batch}
    for key, row in unique.items():
        if row is None:
            continue
        previous = history.get(key, {})
        updates = {}
        records = _dated_records(observations(row), batch, batch_day)
        for field, record in agreed_index(records).items():
            if record is None:
                continue
            if field in previous:
                prior = previous[field]
                if (not isinstance(prior, list) or len(prior) != 3
                        or not _valid_day(prior[0]) or not isinstance(prior[1], str)):
                    raise ValueError("invalid observation history")
                prior_day, prior_batch, _ = prior
                if prior_batch not in validated_batches:
                    validate_batch(prior_batch, prefix=prefix)
                    validated_batches.add(prior_batch)
                if batch == prior_batch and record != prior:
                    raise ValueError("inconsistent observation in same batch")
                if batch <= prior_batch or record[0] < prior_day:
                    continue
            updates[field] = record
        if updates:
            result[key] = {**previous, **updates}
    return result


def check_partition(groups, count):
    """Every source observation must survive in exactly one published group."""
    error = "merge lineage is not an exact partition of original observations"
    if type(count) is not int or count < 0:
        raise ValueError(error)
    # Dense input positions need one byte each, even for large vehicle catalogues.
    seen = bytearray(count)
    for group in groups:
        for index in group:
            if type(index) is not int or not 0 <= index < count or seen[index]:
                raise ValueError(error)
            seen[index] = 1
    if 0 in seen:
        raise ValueError(error)


def merge_with_origins(rows, merge):
    """Audit the actual groups selected by merge(copies, accept) without publishing indexes.

    A contributor is consumed once. The keeper, either a contributor or a new
    record, may participate in a later merge. Even equal input objects occupy
    distinct positions. Registry entries keep their live objects reachable.
    """
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise ValueError("lineage requires a list of JSON object observations")
    copies = [deepcopy(row) for row in rows]
    registry = {id(row): (row, frozenset([index])) for index, row in enumerate(copies)}

    def accept(group, keeper):
        group = list(group)
        if not group or not isinstance(keeper, dict):
            raise ValueError("invalid merge lineage group")
        origins = set()
        for row in group:
            entry = registry.pop(id(row), None)
            if entry is None or entry[0] is not row:
                raise ValueError("unobserved or repeated merge lineage contributor")
            origins.update(entry[1])
        if id(keeper) in registry:
            raise ValueError("merge lineage overwrites another group")
        registry[id(keeper)] = (keeper, frozenset(origins))

    result = merge(copies, accept)
    if not isinstance(result, list):
        raise ValueError("merge lineage requires a row list")
    groups = []
    for row in result:
        entry = registry.get(id(row))
        if entry is None or entry[0] is not row:
            raise ValueError("surviving row has no actual merge lineage")
        groups.append(entry[1])
    check_partition(groups, len(rows))
    return result, groups


def match_unique_rows(baseline, incoming, *, bucket, compatible, identity):
    """Return (incoming row, baseline row or None) in incoming order.

    The adapter supplies a bucket for either row, a stable baseline identity
    and compatible(base, row) for pairs in the same bucket. Both keys must
    be hashable. None or an empty string makes a row ineligible.

    A match requires one compatible base and no other claim on its identity,
    including claims by rows with several choices. Decide the whole batch
    before the caller enriches any base or appends unmatched rows.
    """
    groups = {}
    for base in baseline:
        key = bucket(base)
        if key is None or key == "":
            continue
        target = identity(base)
        if target is not None and target != "":
            groups.setdefault(key, []).append((target, base))

    unique = {}
    choices = []
    for row in incoming:
        choice = None
        count = 0
        for target, base in groups.get(bucket(row), ()):
            if compatible(base, row):
                unique[target] = None if target in unique else base
                count += 1
                choice = target
        choices.append((row, choice if count == 1 else None))

    return [(row, unique.get(choice)) for row, choice in choices]


def match_rounds(baseline, incoming, *, bucket, identity, passes, attach):
    """Apply each policy to the remaining pool. Never match peers in that pool.

    Resolve the entire pass before attaching. Eligibility is re-evaluated on
    the enriched baseline next round. The market owns compatibility rules,
    including exclusion of already represented suppliers.
    """
    bases = list(baseline)
    remaining = list(incoming)
    for compatible in passes:
        if not remaining:
            break
        pairs = match_unique_rows(bases, remaining, bucket=bucket, identity=identity,
                                  compatible=compatible)
        remaining = []
        for row, target in pairs:
            if target is None:
                remaining.append(row)
            else:
                key = identity(target)
                attach(target, row)
                if identity(target) != key:
                    raise ValueError("attachment changed a published identity")
    return remaining


def reciprocal_matches(left, right, *, score, threshold, max_pairs):
    """Return only untied, mutually best pairs within the caller's comparison budget."""
    if not left or not right or len(left) * len(right) > max_pairs:
        return []
    forward, reverse = {}, {}

    def rank(index, key, other, value):
        current = index.get(key)
        if current is None or value > current[0]:
            index[key] = (value, other)
        elif value == current[0]:
            index[key] = (value, None)

    for i, base in enumerate(left):
        for j, candidate in enumerate(right):
            value = score(base, candidate)
            if value is not None and value >= threshold:
                rank(forward, i, j, value)
                rank(reverse, j, i, value)
    return [(left[i], right[j]) for i, (_, j) in forward.items()
            if j is not None and reverse[j][1] == i]


def retained_observations(previous, current, *, key, legacy_passes):
    """Reserve exact supplier identities, then reconcile only anonymous old records.

    The adapter builds its ordered (bucket, compatible) rules once from the
    remaining records. Each successor can be consumed only once, even when
    several legacy records share the same page. Preserve the order of passes.
    """
    previous, current = list(previous), list(current)
    by_key = {}
    for row in current:
        token = key(row)
        if token is not None:
            if token in by_key:
                raise ValueError("duplicate current observation identity")
            by_key[token] = row
    seen, used, pending, result = set(), set(), [], []
    for row in previous:
        token = key(row)
        if token is None:
            pending.append(row)
            continue
        if token in seen:
            raise ValueError("duplicate previous observation identity")
        seen.add(token)
        target = by_key.get(token)
        if target is not None:
            used.add(id(target))
        result.append((row, target))
    candidates = [row for row in current if id(row) not in used]
    passes = list(legacy_passes(pending, candidates)) if pending else []
    for step, (bucket, compatible) in enumerate(passes):
        if not pending:
            break
        pairs = match_unique_rows(candidates, pending, bucket=bucket,
                                  compatible=compatible, identity=id)
        if step + 1 == len(passes):
            return result + pairs
        pending = []
        for row, target in pairs:
            if target is None:
                pending.append(row)
            else:
                result.append((row, target))
                used.add(id(target))
        candidates = [row for row in candidates if id(row) not in used]
    result.extend((row, None) for row in pending)
    return result


def source_coverage(rows, selected, sources, *, includes, reason):
    """Report population shares and the first decision per contributing source."""
    result = {}
    for source in sources:
        decisions = Counter(reason(row) for row in rows if includes(row, source))
        count = sum(decisions.values())
        kept = sum(1 for row in selected if includes(row, source))
        result[source] = {
            "rows": count,
            "kept": kept,
            "share_before": round(count / len(rows), 4) if rows else 0.0,
            "share_after": round(kept / len(selected), 4) if selected else 0.0,
            "first_blocked_by_condition": dict(decisions.most_common()),
        }
    return result


def merge_partial(baseline, incoming, *, identity, enrich):
    """Preserve order and multiplicity. Market adapters decide whether a match is safe.

    The caller supplies immutable inputs. An enrichment returns a replacement and
    whether it changed, or None for a conflict. Missing keys never imply deletion.
    """
    if not baseline or not incoming:
        raise ValueError("partial publication needs a nonempty baseline and observations")
    baseline_keys = [identity(row) for row in baseline]
    counts = Counter(baseline_keys)
    positions = {key: index for index, key in enumerate(baseline_keys)}
    incoming_keys = [identity(row) for row in incoming]
    if len(set(incoming_keys)) != len(incoming_keys):
        raise ValueError("candidate input contains duplicate identities")
    result = list(baseline)
    stats = {
        "baseline_rows": len(result),
        "candidate_input_rows": len(incoming),
        "candidate_added": 0,
        "candidate_enriched": 0,
        "ambiguous_baseline_matches": 0,
    }
    for key, row in zip(incoming_keys, incoming):
        if key not in positions:
            result.append(row)
            stats["candidate_added"] += 1
            continue
        index = positions[key]
        replacement = enrich(result[index], row) if counts[key] == 1 else None
        if replacement is None:
            stats["ambiguous_baseline_matches"] += 1
            continue
        updated, changed = replacement
        if identity(updated) != key:
            raise ValueError("partial enrichment changed a published identity")
        result[index] = updated
        stats["candidate_enriched"] += int(changed)
    stats["candidate_output_rows"] = len(result)
    return result, stats
