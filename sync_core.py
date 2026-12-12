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


def version_number(version):
    if not re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)", version):
        raise ValueError("expected major.minor.patch")
    return tuple(map(int, version.split(".")))


def metadata(version, files):
    version_number(version)
    return {"version": version, "sha256": {
        name: hashlib.sha256(files[name].encode("utf-8")).hexdigest() for name in FILES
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
    for name in ("VERSION", *FILES):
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
    if current != metadata(current["version"], installed):
        raise ValueError("local shared code differs from the lock; update it in cars-data-core")
    if candidate is None:
        return current["version"]
    version, files = candidate
    desired = metadata(version, files)
    if desired == current:
        return version
    if version_number(version) <= version_number(current["version"]):
        raise ValueError("refusing a downgrade or a mutated release")
    browser = files["catalogue.js"]
    if BEGIN in browser or END in browser or not browser.endswith("\n"):
        raise ValueError("invalid browser module")
    # CI refreshes a disposable checkout. The lock is written last so a partial
    # refresh cannot pass verification or reach the main branch.
    module.write_text(files["cars_data_core.py"], encoding="utf-8", newline="\n")
    newline = "\r\n" if b"\r\n" in app.read_bytes() else "\n"
    app.write_text(prefix + BEGIN + browser + END + suffix, encoding="utf-8", newline=newline)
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
            candidate = ((args.source / "VERSION").read_text().strip(),
                         {name: (args.source / name).read_text(encoding="utf-8") for name in FILES})
        else:
            candidate = released_files()
    print(sync(Path.cwd(), candidate))


if __name__ == "__main__":
    main()
