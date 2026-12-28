"""Portable first-parent inbox for cross-market review."""
import argparse
import base64
from contextlib import closing
import json
from pathlib import Path
import sqlite3

from review_changes import FIELDS, SHA, analyze, git, resolve
from sync_core import api, metadata, release_files, version_number


def initialize(db):
    db.execute("CREATE TABLE IF NOT EXISTS cursors (market TEXT PRIMARY KEY, tip TEXT)")
    db.execute("""CREATE TABLE IF NOT EXISTS decisions (
        market TEXT, head TEXT, action TEXT, reason TEXT, release TEXT, report TEXT,
        PRIMARY KEY(market, head))""")


def next_commit(root, base):
    if not SHA.fullmatch(base):
        raise ValueError("invalid review cursor")
    tip = resolve(root, "origin/main")
    if tip == base:
        return None
    history = git(root, "rev-list", "--first-parent", "--parents", "--reverse", f"{base}..{tip}")
    first = history.partition(b"\n")[0].decode().split()
    if len(first) < 2 or first[1] != base:
        raise ValueError("first-parent history incomplete or rewritten; recover the cursor before continuing")
    return first[0]


def pending(db, root, market):
    row = db.execute("SELECT tip FROM cursors WHERE market=?", (market,)).fetchone()
    if not row:
        raise ValueError("initialize this market with a verified starting commit")
    base = row[0]
    head = next_commit(root, base)
    return analyze(root, market, base, head) if head else None


def released_text(commit, name):
    item = api(f"contents/{name}?ref={commit}")
    if item["type"] != "file" or item["encoding"] != "base64" or not 0 < item["size"] < 512000:
        raise ValueError("invalid released file")
    data = base64.b64decode("".join(item["content"].split()), validate=True)
    if len(data) != item["size"]:
        raise ValueError("truncated released file")
    return data.decode("utf-8").replace("\r\n", "\n")


def verify_release(commit=None, lock=None):
    # A deferred change may correspond to a release older than the latest one.
    version = lock["version"] if lock else released_text(commit, "VERSION").strip()
    version_number(version)
    tag = f"v{version}"
    release = api(f"releases/tags/{tag}")
    target = release["target_commitish"]
    if (release["draft"] or release["prerelease"] or release["tag_name"] != tag
            or not SHA.fullmatch(target) or (commit is not None and target != commit)):
        raise ValueError("published core does not match the reviewed commit")
    ref = api(f"git/ref/tags/{tag}")["object"]
    if ref["type"] != "commit" or ref["sha"] != target:
        raise ValueError("release and tag refer to different commits")
    if lock:
        files = {name: released_text(target, name) for name in release_files(version)}
        if released_text(target, "VERSION").strip() != version or metadata(version, files) != lock:
            raise ValueError("installed code differs from the published release")
    return target


def disposition(report, action, reason, release):
    if not reason or not reason.strip():
        raise ValueError("record the disposition and its evidence")
    if action == "shared":
        if not release or not SHA.fullmatch(release):
            raise ValueError("expected a released core commit")
        return verify_release(commit=release)
    if release is not None:
        raise ValueError("--release applies only to shared changes")
    if action == "refresh":
        if report.get("decision") != "core-refresh" or not report.get("core"):
            raise ValueError("only a pure core refresh may be acknowledged as a refresh")
        return verify_release(lock=report["core"])
    if action not in ("local", "deferred"):
        raise ValueError("unknown disposition")
    return None


def record(db, report, action, reason, release=None):
    market, base, head = (report[key] for key in ("market", "base", "head"))
    release = disposition(report, action, reason, release)
    with db:
        moved = db.execute("UPDATE cursors SET tip=? WHERE market=? AND tip=?", (head, market, base))
        if moved.rowcount != 1:
            raise ValueError("review cursor changed; re-read the next change")
        db.execute("INSERT INTO decisions VALUES (?,?,?,?,?,?)",
                   (market, head, action, reason, release, json.dumps(report)))


def resolve_deferred(db, market, head, action, reason, release=None):
    row = db.execute("SELECT report FROM decisions WHERE market=? AND head=? AND action='deferred'",
                     (market, head)).fetchone()
    if not row or action == "deferred":
        raise ValueError("expected an unresolved decision and a final disposition")
    report = json.loads(row[0])
    if (report["market"], report["head"]) != (market, head):
        raise ValueError("deferred report does not match this decision")
    release = disposition(report, action, reason, release)
    with db:
        changed = db.execute("""UPDATE decisions SET action=?, reason=reason || char(10) || ?, release=?
                                WHERE market=? AND head=? AND action='deferred'""",
                             (action, reason, release, market, head))
        if changed.rowcount != 1:
            raise ValueError("deferred decision already resolved")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--market", choices=FIELDS, required=True)
    parser.add_argument("--state", type=Path, required=True)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("init").add_argument("base")
    commands.add_parser("next")
    commands.add_parser("deferred")
    for command in ("record", "resolve"):
        ack = commands.add_parser(command)
        ack.add_argument("head")
        actions = ["local", "refresh", "shared"]
        if command == "record":
            actions.append("deferred")
        ack.add_argument("action", choices=actions)
        ack.add_argument("--reason", required=True)
        ack.add_argument("--release")
    args = parser.parse_args()
    if args.command == "init":
        base = resolve(args.repo, args.base)
        next_commit(args.repo, base)
        args.state.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with closing(sqlite3.connect(args.state)) as db, db:
            initialize(db)
            db.execute("INSERT INTO cursors VALUES (?,?)", (args.market, base))
        return
    # A wrong state path after a move must not create a fresh, empty inbox.
    with closing(sqlite3.connect(args.state.resolve().as_uri() + "?mode=rw", uri=True)) as db:
        if args.command == "deferred":
            query = "SELECT head, reason FROM decisions WHERE market=? AND action='deferred'"
            print(json.dumps(db.execute(query, (args.market,)).fetchall(), ensure_ascii=False))
        elif args.command == "resolve":
            resolve_deferred(db, args.market, args.head, args.action, args.reason, args.release)
        else:
            report = pending(db, args.repo, args.market)
            if args.command == "next":
                print(json.dumps(report, ensure_ascii=False))
            elif not report or report["head"] != args.head:
                parser.error("the requested commit is not next in the queue")
            else:
                record(db, report, args.action, args.reason, args.release)


if __name__ == "__main__":
    main()
