"""Portable, dependency-free primitives for independently released vehicle catalogues."""

from collections import Counter
from datetime import datetime
import hashlib
import re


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


def stream_digest(source):
    digest = hashlib.sha256()
    size = 0
    while block := source.read(1024 * 1024):
        digest.update(block)
        size += len(block)
    return digest.hexdigest(), size


def pending_batches(batches, current):
    """Order immutable batch IDs by collection time. Require an observed anchor."""
    if current not in batches:
        raise ValueError("published baseline missing from batch inventory")
    return [batch for batch in sorted(batches) if batch > current]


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
