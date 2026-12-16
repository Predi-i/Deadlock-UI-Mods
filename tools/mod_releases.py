"""Plan separate mod releases and retain publication checkpoints outside main."""
import argparse
import hashlib
import io
import json
import os
import pathlib
import re
import subprocess
import zipfile

from package_releases import CONTENT_ROOTS, release_plan, prepare_source

ROOT = pathlib.Path(__file__).resolve().parents[1]
CATALOG = json.loads((ROOT / "tools/release_catalog.json").read_text(encoding="utf-8"))
MARKER = re.compile(r"<!-- mod-release:(\{[^\n]+\}) -->")
TEXT_ASSETS = {".xml", ".css", ".js", ".svg", ".vsvg", ".json", ".html", ".txt",
               ".vtex", ".vsndevts", ".vmat", ".vmdl", ".vpcf", ".cfg", ".vdf", ".lua"}
DL_ARCADE = "DL-Arcade-Cloudflare"
ARCADE_VERSION = rb'\bconst MG_VERSION = "(\d+(?:\.\d+){1,2})";'
ARCADE_ENDPOINT = rb'\bconst BASE_URL = "(https://[^/"\s]+)";'


def gh(*args):
    result = subprocess.run(["gh", *args], capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError("GitHub " + args[0] + " failed: " + result.stderr.strip())
    return result.stdout


def asset_hash(mod, root=ROOT):
    digest = hashlib.sha256()
    for name in sorted(CONTENT_ROOTS):
        # Match one deterministic ordering on Linux planners and Windows builds.
        for path in sorted((root / mod / name).rglob("*"),
                           key=lambda value: tuple(part.casefold() for part in value.relative_to(root / mod).parts)):
            if not path.is_file():
                continue
            digest.update(path.relative_to(root / mod).as_posix().encode() + b"\0")
            data = path.read_bytes()
            if path.suffix.lower() in TEXT_ASSETS:
                data = data.replace(b"\r\n", b"\n")
            digest.update(data + b"\0")
    return digest.hexdigest()


def hashes(mod):
    return {source: asset_hash(source) for source in CATALOG[mod]["sources"]}


def read_releases(repository):
    pages = json.loads(gh("api", "--paginate", "--slurp", f"repos/{repository}/releases?per_page=100"))
    return [record for page in pages for record in page]


def latest(releases):
    result = {}
    for release in sorted(releases, key=lambda value: value.get("published_at") or "", reverse=True):
        if release.get("draft") or release.get("prerelease"):
            continue
        marker = MARKER.search(release.get("body") or "")
        if not marker:
            continue
        record = json.loads(marker[1])
        mod = record.get("mod")
        if mod in CATALOG and mod not in result and set(record.get("hashes", {})) == set(CATALOG[mod]["sources"]):
            result[mod] = {**record, "tag": release["tag_name"], "url": release["html_url"], "assets": release["assets"]}
    return result


def selection(releases, commit, chosen=None):
    previous = latest(releases)
    manifest = json.loads((ROOT / "tools/upstream.json").read_text(encoding="utf-8"))
    blocked = {entry["path"].split("/")[0] for entry in manifest["files"] if "pending" in entry}
    if chosen and chosen not in CATALOG:
        raise ValueError("Unknown release catalog mod")
    selected = []
    for mod in sorted([chosen] if chosen else CATALOG):
        if blocked.intersection(CATALOG[mod]["sources"]):
            continue
        current = hashes(mod)
        if mod in previous and previous[mod]["hashes"] == current:
            continue
        selected.append({"mod": mod, "commit": commit, "hashes": current, "tag": f"mods/{mod}/{commit}"})
    return selected


def next_version(current, override=""):
    value = override.strip()
    if value:
        if not re.fullmatch(r"\d+(?:\.\d+){1,2}", value):
            raise ValueError("Use a numeric GameBanana version such as 1.1 or 1.1.0")
        if re.fullmatch(r"\d{1,3}(?:\.\d+){1,2}", current or ""):
            previous = tuple(map(int, current.split(".")))
            proposed = tuple(map(int, value.split(".")))
            length = max(len(previous), len(proposed))
            if proposed + (0,) * (length - len(proposed)) <= previous + (0,) * (length - len(previous)):
                raise ValueError("The new GameBanana version must be greater than its current numeric version")
        return value
    if not re.fullmatch(r"\d{1,3}(?:\.\d+){1,2}", current or ""):
        # Older publications used calendar dates. Start the requested numeric series.
        return "1.1"
    parts = current.split(".")
    parts[-1] = str(int(parts[-1]) + 1)
    return ".".join(parts)


def arcade_release_config():
    source, = CATALOG[DL_ARCADE]["sources"]
    scripts = ROOT / source / "panorama/scripts"
    version = re.findall(ARCADE_VERSION, (scripts / "mg_ui.js").read_bytes())
    endpoint = re.findall(ARCADE_ENDPOINT, (scripts / "mg_net.js").read_bytes())
    if len(version) != 1 or len(endpoint) != 1:
        raise ValueError("DL Arcade release sources must specify MG_VERSION and an HTTPS BASE_URL")
    return version[0].decode("ascii"), endpoint[0]


def verify_arcade_archive(path, version, endpoint):
    import vpk

    with zipfile.ZipFile(path) as archive:
        name, = archive.namelist()
        if not name.lower().endswith(".vpk"):
            raise ValueError("DL Arcade release must contain one VPK")
        payload = archive.read(name)
    package = vpk.VPK(name, fopen=lambda *_: io.BytesIO(payload))
    for script, constant, pattern, expected in (
        ("mg_ui", "MG_VERSION", ARCADE_VERSION, version.encode("ascii")),
        ("mg_net", "BASE_URL", ARCADE_ENDPOINT, endpoint),
    ):
        resource = f"panorama/scripts/{script}.vjs_c"
        if package.get_file_meta(resource)["archive_index"] != 0x7fff:
            raise ValueError(f"DL Arcade release resource is not embedded: {resource}")
        with package[resource] as compiled:
            if re.findall(pattern, compiled.read()) != [expected]:
                raise ValueError(f"DL Arcade VPK {constant} does not match the release source")


def write_manifest(mod, commit, folder):
    records = []
    for item in release_plan(CATALOG[mod]["sources"]):
        file = folder / (item["name"] + ".zip")
        if not file.is_file() or not file.stat().st_size:
            raise ValueError("Missing release archive: " + file.name)
        if mod == DL_ARCADE:
            verify_arcade_archive(file, *arcade_release_config())
        records.append({"name": file.name, "sha256": hashlib.sha256(file.read_bytes()).hexdigest(),
                        "size": file.stat().st_size})
    record = {"mod": mod, "commit": commit, "hashes": hashes(mod), "files": records}
    (folder / "release.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    notes = (f"{mod}\n\nSource commit: `{commit}`.\n\n"
             "These archives contain only this mod and its supported variants.\n\n"
             f"<!-- mod-release:{json.dumps({key: record[key] for key in ('mod', 'commit', 'hashes')}, sort_keys=True)} -->\n")
    (folder / "release-notes.md").write_text(notes, encoding="utf-8")
    return record


def ensure_tag(repository, tag, commit):
    route = f"repos/{repository}/git/ref/tags/{tag}"
    try:
        existing = json.loads(gh("api", route))
    except RuntimeError as error:
        if "HTTP 404" not in str(error):
            raise
        try:
            gh("api", f"repos/{repository}/git/refs", "--method", "POST",
               "-f", "ref=refs/tags/" + tag, "-f", "sha=" + commit)
        except RuntimeError:
            # An overlapping plan may have created it. Read and verify its target.
            existing = json.loads(gh("api", route))
        else:
            return
    if existing.get("object", {}).get("sha") != commit or existing.get("object", {}).get("type") != "commit":
        raise ValueError("An existing release tag targets different source; it was preserved")


def publish(mod, commit, folder, repository):
    previous = latest(read_releases(repository)).get(mod)
    if previous and previous["hashes"] == hashes(mod):
        print("Matching compiled sources already published; no duplicate release created.")
        return
    record = write_manifest(mod, commit, folder)
    tag = f"mods/{mod}/{commit}"
    ensure_tag(repository, tag, commit)
    found = subprocess.run(["gh", "release", "view", tag, "--repo", repository], capture_output=True)
    if found.returncode == 0:
        existing = json.loads(gh("release", "view", tag, "--repo", repository, "--json", "isDraft,body"))
        marker = MARKER.search(existing.get("body") or "")
        expected = {key: record[key] for key in ("mod", "commit", "hashes")}
        if not marker or json.loads(marker[1]) != expected:
            raise ValueError("An existing tag has different release metadata; it was preserved")
        if not existing["isDraft"]:
            print("Release already published; immutable archives were preserved.")
            return
    else:
        gh("release", "create", tag, "--repo", repository, "--verify-tag", "--draft", "--latest=false",
           "--title", f"{mod} ({commit[:7]})", "--notes-file", str(folder / "release-notes.md"))
    gh("release", "upload", tag, "--repo", repository, "--clobber", str(folder / "release.json"),
       *[str(folder / file["name"]) for file in record["files"]])
    gh("release", "edit", tag, "--repo", repository, "--draft=false", "--latest=false",
       "--notes-file", str(folder / "release-notes.md"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("plan", "publish", "stage"))
    parser.add_argument("--repository", default=os.environ.get("GITHUB_REPOSITORY"))
    parser.add_argument("--mod")
    parser.add_argument("--output", type=pathlib.Path, default=ROOT / "builds")
    args = parser.parse_args()
    if not args.repository and args.operation != "stage":
        parser.error("Specify the GitHub repository")
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    if args.operation == "plan":
        result = {"include": selection(read_releases(args.repository), commit, args.mod)}
        for item in result["include"]:
            ensure_tag(args.repository, item["tag"], commit)
        args.output.mkdir(parents=True, exist_ok=True)
        (args.output / "selection.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as stream:
                stream.write("matrix=" + json.dumps(result) + "\n")
                stream.write(f"changed={str(bool(result['include'])).lower()}\n")
    elif args.operation == "stage" and args.mod in CATALOG:
        args.output.mkdir(parents=True, exist_ok=True)
        result = []
        for item in release_plan(CATALOG[args.mod]["sources"]):
            target = prepare_source(item, args.output)
            result.append({**item, "content": str(target)})
        (args.output / "build-plan.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    elif args.mod in CATALOG:
        publish(args.mod, commit, args.output, args.repository)
    else:
        parser.error("Select a catalog mod")


if __name__ == "__main__":
    main()
