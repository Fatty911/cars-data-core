"""Verify or refresh a consumer's offline Python and browser code from cars-data-core."""

import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import subprocess


REPO = "Fatty911/cars-data-core"
BEGIN = "// BEGIN cars-data-core (generated)\n"
END = "// END cars-data-core\n"
FILES = ("cars_data_core.py", "catalogue.js")
CSS_BEGIN = "/* BEGIN cars-data-core (generated) */\n"
CSS_END = "/* END cars-data-core */\n"


def release_files(version):
    """Old releases predate the static styles contract and must remain verifiable."""
    return FILES + (("catalogue.css",) if version_number(version) >= (1, 15, 0) else ())


def split_styles(text):
    """The shared sheet always precedes the site's overrides."""
    if CSS_BEGIN not in text and CSS_END not in text:
        return text, ""
    if (not text.startswith(CSS_BEGIN) or text.count(CSS_BEGIN) != 1
            or text.count(CSS_END) != 1):
        raise ValueError("ambiguous generated stylesheet")
    shared, local = text[len(CSS_BEGIN):].split(CSS_END)
    if not shared.strip() or not shared.endswith("\n"):
        raise ValueError("invalid generated stylesheet")
    return local, shared


def version_number(version):
    if not re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)", version):
        raise ValueError("expected major.minor.patch")
    return tuple(map(int, version.split(".")))


def metadata(version, files):
    version_number(version)
    return {"version": version, "sha256": {
        name: hashlib.sha256(files[name].encode("utf-8")).hexdigest() for name in release_files(version)
    }}


def api(resource):
    data = subprocess.check_output(["gh", "api", "--hostname", "github.com", f"repos/{REPO}/{resource}"],
                                   timeout=45)
    return json.loads(data)


def released_files():
    release = api("releases/latest")
    commit = release["target_commitish"]
    if release["draft"] or release["prerelease"] or not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("expected a published release bound to a full Git commit")
    version = release["tag_name"].removeprefix("v")
    version_number(version)
    ref = api(f"git/ref/tags/v{version}")["object"]
    if ref["type"] != "commit" or ref["sha"] != commit:
        raise ValueError("release and tag refer to different commits")
    files = {}
    for name in ("VERSION", *release_files(version)):
        item = api(f"contents/{name}?ref={commit}")
        if item["type"] != "file" or item["encoding"] != "base64" or not 0 < item["size"] < 512000:
            raise ValueError(f"unexpected core file: {name}")
        files[name] = base64.b64decode(item["content"]).decode("utf-8").replace("\r\n", "\n")
    if files.pop("VERSION").strip() != version:
        raise ValueError("release version mismatch")
    return version, files


def sync(root, candidate=None):
    lock = root / "cars-core.lock.json"
    if (root / "au_cars").is_dir():
        module, app = root / "au_cars/cars_data_core.py", root / "site/app.js"
    else:
        module, app = root / "scripts/cars_data_core.py", root / "docs/app.js"
    script = app.read_text(encoding="utf-8")
    if script.count(BEGIN) != 1 or script.count(END) != 1:
        raise ValueError("expected a single embedded core block")
    prefix, section = script.split(BEGIN)
    browser, suffix = section.split(END)
    current = json.loads(lock.read_text(encoding="utf-8"))
    installed = {"cars_data_core.py": module.read_text(encoding="utf-8"), "catalogue.js": browser}
    css = app.with_name("styles.css")
    styles = css.read_text(encoding="utf-8") if css.exists() else ""
    local, shared = split_styles(styles)
    if shared:
        installed["catalogue.css"] = shared
    if set(installed) != set(release_files(current["version"])) or current != metadata(current["version"], installed):
        raise ValueError("local shared code differs from the lock; update it in cars-data-core")
    if candidate is None:
        return current["version"]
    version, files = candidate
    if set(files) != set(release_files(version)):
        raise ValueError("incomplete release assets")
    desired = metadata(version, files)
    if desired == current:
        return version
    if version_number(version) <= version_number(current["version"]):
        raise ValueError("refusing a downgrade or a mutated release")
    browser = files["catalogue.js"]
    if BEGIN in browser or END in browser or not browser.endswith("\n"):
        raise ValueError("invalid browser module")
    if "catalogue.css" in files:
        expected = files["catalogue.css"]
        styles = CSS_BEGIN + expected + CSS_END + local
        if split_styles(styles) != (local, expected):
            raise ValueError("invalid release stylesheet")
    # CI refreshes a disposable checkout. The lock is written last so a partial
    # refresh cannot pass verification or reach the main branch.
    module.write_text(files["cars_data_core.py"], encoding="utf-8", newline="\n")
    newline = "\r\n" if b"\r\n" in app.read_bytes() else "\n"
    app.write_text(prefix + BEGIN + browser + END + suffix, encoding="utf-8", newline=newline)
    if "catalogue.css" in files:
        css.write_text(styles, encoding="utf-8", newline="\n")
    lock.write_text(json.dumps(desired, indent=2) + "\n", encoding="utf-8", newline="\n")
    return sync(root)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("check", "update"))
    parser.add_argument("--source", type=Path, help="test a local core checkout instead of the latest release")
    args = parser.parse_args()
    candidate = None
    if args.action == "update":
        if args.source:
            version = (args.source / "VERSION").read_text().strip()
            candidate = (version, {name: (args.source / name).read_text(encoding="utf-8")
                                   for name in release_files(version)})
        else:
            candidate = released_files()
    print(sync(Path.cwd(), candidate))


if __name__ == "__main__":
    main()
