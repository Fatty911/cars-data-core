"""Read-only market diff triage. Reports contain identifiers and reasons, never source text."""
import argparse
import ast
from collections import defaultdict
from difflib import SequenceMatcher
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

from sync_core import BEGIN, END, metadata, release_files, split_styles, version_number


FIELDS = {
    "cn": ("scripts/cars_data_core.py", "docs/app.js"),
    "au": ("au_cars/cars_data_core.py", "site/app.js"),
}
LOCK = "cars-core.lock.json"
ALGORITHM = re.compile(
    r"enum|split|filter|sort|group|compar|dedup|merge|lineage|identit|normaliz|normalis|"
    r"observ|conflict|evidence|rank|reconcil|batch|checksum|digest|retr(y|ies)|"
    r"partition|bound|alias|column|tokeniz|parse|coverage|validat|manifest", re.I)
# Language, UI state and source configuration are hints, never exemptions.
LOCAL = re.compile(
    r"[^\W\d_a-zA-Z]|\b(?:document|window|state)\.|https?://|"
    r"\b(?:vendor|provider|currency|locale|price_basis|price_location)\b", re.I)
JS_FUNCTION = re.compile(
    r"^\s*(?:(?:export|async)\s+)*(?:function\s+([A-Za-z_$][\w$]*)\s*\("
    r"|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|[^;\n]*=>))")
JS_NONCODE = re.compile(
    r"//[^\n]*|/\*.*?(?:\*/|\Z)|"
    r"""'(?:\\.|[^'\\\n])*'?|"(?:\\.|[^"\\\n])*"?|`(?:\\.|[^`\\])*`?""", re.S)
CALL = re.compile(r"\b([a-zA-Z_$][\w$]*)\s*\(")
SHA = re.compile("[0-9a-f]{40}")
LIMIT = 2_000_000


def git(root, *args):
    return subprocess.check_output(
        ["git", "--no-replace-objects", "-C", str(root), *args], timeout=45,
        env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_OPTIONAL_LOCKS": "0"})


def resolve(root, ref):
    if ref not in ("HEAD", "HEAD^1", "origin/main") and not SHA.fullmatch(ref):
        raise ValueError("expected a full commit ID")
    if ref == "origin/main":
        ref = "refs/remotes/origin/main"
    return git(root, "rev-parse", "--verify", ref + "^{commit}").decode().strip()


def blob(root, commit, path):
    details = git(root, "ls-tree", "-zl", commit, "--", ":(literal)" + path)
    if not details:
        return ""
    if not details.startswith((b"100644 blob ", b"100755 blob ")):
        raise ValueError("non-regular file")
    _, _, oid, size = details.split(b"\t", 1)[0].split()
    if int(size) > LIMIT:
        raise ValueError("review large blob separately")
    return git(root, "cat-file", "blob", oid.decode()).decode("utf-8").replace("\r\n", "\n")


def market_part(text):
    if BEGIN not in text and END not in text:
        return text, ""
    if text.count(BEGIN) != 1 or text.count(END) != 1:
        raise ValueError("ambiguous generated section")
    before, section = text.split(BEGIN)
    core, after = section.split(END)
    if (before and not before.endswith("\n")) or not core.endswith("\n"):
        raise ValueError("generated markers must occupy separate lines")
    # Retain the insertion point. Moving the block can change execution order.
    return before + BEGIN + END + after, core


def installed_core(root, market, commit):
    module, app = FIELDS[market]
    lock = json.loads(blob(root, commit, LOCK))
    files = {"cars_data_core.py": blob(root, commit, module),
             "catalogue.js": market_part(blob(root, commit, app))[1]}
    _, styles = split_styles(blob(root, commit, app.replace("app.js", "styles.css")))
    if styles:
        files["catalogue.css"] = styles
    if (set(files) != set(release_files(lock["version"])) or not all(files.values())
            or metadata(lock["version"], files) != lock):
        raise ValueError("installed core differs from lock")
    return lock


def functions(path, lines):
    """Map owners and call sites by line. JS identifiers are heuristic hints."""
    names = ["<module>"] * len(lines)
    calls = defaultdict(set)
    source = "\n".join(lines)
    if path.endswith(".py"):
        for node in ast.walk(ast.parse(source)):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                names[node.lineno - 1:node.end_lineno] = [node.name] * (node.end_lineno - node.lineno + 1)
            elif isinstance(node, ast.Call):
                if isinstance(node.func, ast.Name):
                    calls[node.lineno - 1].add(node.func.id)
                elif isinstance(node.func, ast.Attribute):
                    calls[node.lineno - 1].add(node.func.attr)
    else:
        # Keep line offsets but avoid reporting apparent calls in comments or data.
        source = JS_NONCODE.sub(lambda m: " " + "\n" * m[0].count("\n"), source)
        scopes = []
        for i, line in enumerate(source.split("\n")):
            if not line.strip():
                continue
            if identifiers := CALL.findall(line):
                calls[i].update(identifiers)
            indent = len(line) - len(line.lstrip())
            while scopes and indent <= scopes[-1][0] and not line.lstrip().startswith("}"):
                scopes.pop()
            match = JS_FUNCTION.match(line)
            if match:
                scopes.append((indent, match[1] or match[2]))
            if scopes:
                names[i] = scopes[-1][1]
                if indent <= scopes[-1][0] and line.lstrip().startswith("}"):
                    scopes.pop()
    return names, calls


def code_changes(path, old, new):
    lines = [value.splitlines() for value in (old, new)]
    owners, calls = zip(*(functions(path, side) for side in lines))
    # A small edit can still depend on unchanged field or UI rules in its owner.
    local_owners = {owner for side, names in zip(lines, owners)
                    for line, owner in zip(side, names) if owner != "<module>" and LOCAL.search(line)}
    touched = defaultdict(list)
    dependencies = defaultdict(set)
    for tag, a, b, c, d in SequenceMatcher(None, *lines).get_opcodes():
        if tag == "equal":
            continue
        for side, start, end in ((0, a, b), (1, c, d)):
            for i in range(start, end):
                name = owners[side][i]
                touched[name].append(lines[side][i])
                dependencies[name].update(calls[side].get(i, ()))
    for name, changes in sorted(touched.items()):
        body = "\n".join(changes)
        identifiers = sorted(dependencies[name] - {name, "if", "for", "while", "function", "return"})
        generic = bool(ALGORITHM.search(name + " " + " ".join(identifiers)))
        market = name in local_owners or bool(LOCAL.search(body + " " + name))
        if generic:
            kind = "mixed" if market else "candidate"
        else:
            kind = "review"
        yield {"path": path, "symbol": name, "kind": kind, "calls": identifiers[:24], "market_signals": market}


def analyze(root, market, base, head):
    base, head = resolve(root, base), resolve(root, head)
    changed = git(root, "diff", "--no-ext-diff", "--no-textconv", "--no-renames",
                  "--ignore-submodules=none", "--name-only", "-z", base, head, "--")
    module, app = FIELDS[market]
    findings = []
    generated = set()
    for raw_path in sorted(filter(None, changed.split(b"\0"))):
        try:
            path = raw_path.decode("utf-8")
        except UnicodeDecodeError:
            findings.append({"path": raw_path.decode("utf-8", "backslashreplace"), "kind": "review"})
            continue
        if path in (LOCK, module):
            generated.add(path)
            continue
        if (path.startswith("tests/") or path.endswith((".md", ".csv", ".txt"))
                or (path.startswith("config/") and path.endswith((".json", ".toml", ".yaml", ".yml")))):
            findings.append({"path": path, "kind": "context"})
            continue
        if path == app.replace("app.js", "styles.css"):
            try:
                old, new = (split_styles(blob(root, rev, path)) for rev in (base, head))
                if old[0] == new[0] and old[1] != new[1]:
                    generated.add(path)
                    continue
            except ValueError:
                pass
        if not path.endswith((".py", ".js", ".mjs", ".ts")):
            findings.append({"path": path, "kind": "review"})
            continue
        try:
            old, new = (blob(root, rev, path) for rev in (base, head))
            if path == app:
                old, old_core = market_part(old)
                new, new_core = market_part(new)
                if old_core != new_core:
                    generated.add(path)
            if old != new:
                changes = list(code_changes(path, old, new))
                findings.extend(changes or [{"path": path, "kind": "review"}])
            elif path not in generated:
                findings.append({"path": path, "kind": "review"})
        except (SyntaxError, ValueError, RecursionError):
            findings.append({"path": path, "kind": "review"})
    if generated:
        kind = "review"
        if LOCK in generated and not findings:
            try:
                previous = installed_core(root, market, base)
                lock = installed_core(root, market, head)
                if version_number(lock["version"]) > version_number(previous["version"]):
                    kind = "core-refresh"
            except (ValueError, TypeError, KeyError, RecursionError):
                pass
        findings.extend({"path": path, "kind": kind} for path in sorted(generated))
    kinds = {item["kind"] for item in findings}
    if "mixed" in kinds or ("candidate" in kinds and "review" in kinds):
        decision = "mixed"
    elif "candidate" in kinds:
        decision = "candidate"
    elif "review" in kinds:
        decision = "review"
    elif kinds == {"core-refresh"}:
        decision = "core-refresh"
    elif kinds == {"context"}:
        decision = "market"
    else:
        decision = "review"
    report = {"schema": 1, "market": market, "base": base, "head": head, "decision": decision,
              "requires_review": decision in {"candidate", "mixed", "review"}, "findings": findings}
    if decision == "core-refresh":
        report["core"] = lock
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--market", choices=FIELDS, required=True)
    parser.add_argument("--base", default="HEAD^1")
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    report = analyze(args.repo, args.market, args.base, args.head)
    body = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if not args.output:
        print(body, end="")
        return
    args.output.write_text(body, encoding="utf-8", newline="\n")
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary, "a", encoding="utf-8") as out:
            print(f"### Shared code review · {args.market.upper()} · {report['decision']}", file=out)
            print(f"\n{report['base'][:10]} → {report['head'][:10]} · {len(report['findings'])} findings", file=out)
            print(f"\nReport SHA-256 · {hashlib.sha256(body.encode()).hexdigest()}", file=out)


if __name__ == "__main__":
    main()
