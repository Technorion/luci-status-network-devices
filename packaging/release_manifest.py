#!/usr/bin/env python3
from __future__ import annotations

import argparse
import ast
import hashlib
import importlib.util
import json
import re
import shutil
import sys
import tempfile
from pathlib import Path

from file_map import REPO_ROOT, RUNTIME_FILES, SDK_DIR, normalized_bytes


PACKAGE = "luci-status-network-devices"
RELEASE_DIR = REPO_ROOT / "release"
REVISION_FILE = RELEASE_DIR / "revision.json"
REGISTRY_FILE = RELEASE_DIR / "revisions.json"
MANIFEST_FILE = RELEASE_DIR / "manifest.json"
FILES_LIST_FILE = RELEASE_DIR / "files.sha256"
CONTROL_LIST_FILE = RELEASE_DIR / "control.sha256"
GENERATED_LMO = RELEASE_DIR / "generated" / "network-devices.ru.lmo"
PO_FILE = SDK_DIR / "files" / "luci" / "i18n" / "network-devices.ru.po"
SDK_RELEASE_DIR = SDK_DIR / "root" / "usr" / "share" / "network-devices"
SDK_RELEASE_MK = SDK_DIR / "release.mk"
BUILD_SCRIPT = REPO_ROOT / "packaging" / "build_ipk.py"
VERSION_RE = re.compile(r"^(\d+\.\d+\.\d+)-r([1-9][0-9]*)$")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def json_bytes(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


def atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f"{path.name}.tmp")
    temporary.write_bytes(data)
    temporary.replace(path)


def load_revision() -> dict[str, str]:
    revision = json.loads(REVISION_FILE.read_text(encoding="utf-8"))
    package = str(revision.get("package", ""))
    version = str(revision.get("version", ""))
    if package != PACKAGE:
        raise SystemExit(f"Release package must be {PACKAGE}, got {package or '<empty>'}")
    if not VERSION_RE.fullmatch(version):
        raise SystemExit(f"Release version must match X.Y.Z-rN, got {version or '<empty>'}")
    return {"package": package, "version": version}


def load_control_scripts() -> dict[str, bytes]:
    tree = ast.parse(BUILD_SCRIPT.read_text(encoding="utf-8"), filename=str(BUILD_SCRIPT))
    scripts: dict[str, bytes] = {}
    names = {"PREINST": "preinst", "POSTINST": "postinst", "PRERM": "prerm", "POSTRM": "postrm"}
    for node in tree.body:
        if not isinstance(node, ast.Assign) or len(node.targets) != 1:
            continue
        target = node.targets[0]
        if not isinstance(target, ast.Name) or target.id not in names:
            continue
        value = ast.literal_eval(node.value)
        scripts[names[target.id]] = value.replace("\r\n", "\n").replace("\r", "\n").encode("utf-8")
    if set(scripts) != set(names.values()):
        raise SystemExit("Unable to load all package lifecycle scripts")
    return scripts


def load_po2lmo():
    search_roots = [
        REPO_ROOT / "tmp" / "pydeps",
        REPO_ROOT.parent / "tmp" / "pydeps",
        REPO_ROOT.parent.parent / "tmp" / "pydeps",
    ]
    for local_pydeps in search_roots:
        if local_pydeps.exists() and str(local_pydeps) not in sys.path:
            sys.path.insert(0, str(local_pydeps))
    spec = importlib.util.find_spec("po2lmo")
    if spec is None:
        raise SystemExit(
            "Missing Python build dependency. Install it with: "
            "python -m pip install --target tmp/pydeps -r requirements-build.txt"
        )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def compile_lmo(target: Path) -> None:
    po2lmo = load_po2lmo()
    entries = po2lmo.parse_po_file(str(PO_FILE))
    target.parent.mkdir(parents=True, exist_ok=True)
    po2lmo.write_lmo_file(entries, str(target))


def verify_generated_lmo() -> None:
    if not GENERATED_LMO.exists():
        raise SystemExit("Generated LMO is missing; bump the revision and run release_manifest.py --write")
    with tempfile.TemporaryDirectory() as tmp:
        expected = Path(tmp) / GENERATED_LMO.name
        compile_lmo(expected)
        if expected.read_bytes() != GENERATED_LMO.read_bytes():
            raise SystemExit("Generated LMO differs from the canonical PO; bump the revision and regenerate the manifest")


def build_release_data() -> tuple[dict[str, object], bytes, bytes]:
    revision = load_revision()
    files: dict[str, dict[str, object]] = {}
    for runtime_file in RUNTIME_FILES:
        if not runtime_file.source_path.exists():
            raise SystemExit(f"Missing release source file: {runtime_file.source_path}")
        data = normalized_bytes(runtime_file.source_path)
        files[f"/{runtime_file.target}"] = {
            "mode": f"{runtime_file.mode:04o}",
            "sha256": sha256_bytes(data),
        }

    controls = {
        name: {"mode": "0755", "sha256": sha256_bytes(data)}
        for name, data in sorted(load_control_scripts().items())
    }
    identity = {"files": files, "control": controls}
    content_id = sha256_bytes(json.dumps(identity, sort_keys=True, separators=(",", ":")).encode("utf-8"))

    files_list = "".join(
        f"{entry['sha256']}  {path}\n"
        for path, entry in sorted(files.items())
    ).encode("utf-8")
    control_list = "".join(
        f"{entry['sha256']}  /usr/lib/opkg/info/{PACKAGE}.{name}\n"
        for name, entry in sorted(controls.items())
    ).encode("utf-8")
    manifest: dict[str, object] = {
        "schema": 1,
        "package": revision["package"],
        "version": revision["version"],
        "content_id": content_id,
        "files": files,
        "control": controls,
        "files_list_sha256": sha256_bytes(files_list),
        "control_list_sha256": sha256_bytes(control_list),
    }
    return manifest, files_list, control_list


def release_mk(version: str) -> bytes:
    match = VERSION_RE.fullmatch(version)
    assert match is not None
    return f"PKG_VERSION:={match.group(1)}\nPKG_RELEASE:={match.group(2)}\n".encode("ascii")


def sync_sdk_lifecycle() -> None:
    makefile_path = SDK_DIR / "Makefile"
    makefile = makefile_path.read_text(encoding="utf-8")
    scripts = load_control_scripts()
    for name, script_bytes in scripts.items():
        marker = f"define Package/$(PKG_NAME)/{name}\n"
        if marker not in makefile:
            raise SystemExit(f"SDK Makefile is missing lifecycle block: {name}")
        before, remainder = makefile.split(marker, 1)
        _, after = remainder.split("\nendef", 1)
        script = script_bytes.decode("utf-8").rstrip("\n").replace("$", "$$")
        makefile = f"{before}{marker}{script}\nendef{after}"
    atomic_write(makefile_path, makefile.encode("utf-8"))


def validate_registry(manifest: dict[str, object], update: bool) -> dict[str, object]:
    registry = json.loads(REGISTRY_FILE.read_text(encoding="utf-8"))
    revisions = registry.setdefault("revisions", {})
    if not isinstance(revisions, dict):
        raise SystemExit("Invalid release revision registry")
    version = str(manifest["version"])
    content_id = str(manifest["content_id"])
    existing = revisions.get(version)
    if existing is not None and existing != content_id:
        raise SystemExit(f"{version} is already assigned to another file set; bump revision.json")
    for registered_version, registered_id in revisions.items():
        if registered_id == content_id and registered_version != version:
            raise SystemExit(f"File set is already assigned to {registered_version}; do not create duplicate revisions")
    if update:
        revisions[version] = content_id
    elif existing != content_id:
        raise SystemExit(f"{version} is not registered for the current file set; run release_manifest.py --write")
    return registry


def write_release() -> None:
    sync_sdk_lifecycle()
    compile_lmo(GENERATED_LMO)
    manifest, files_list, control_list = build_release_data()
    registry = validate_registry(manifest, update=True)

    atomic_write(MANIFEST_FILE, json_bytes(manifest))
    atomic_write(FILES_LIST_FILE, files_list)
    atomic_write(CONTROL_LIST_FILE, control_list)
    atomic_write(REGISTRY_FILE, json_bytes(registry))
    atomic_write(SDK_RELEASE_MK, release_mk(str(manifest["version"])))

    SDK_RELEASE_DIR.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(MANIFEST_FILE, SDK_RELEASE_DIR / "release.json")
    shutil.copyfile(FILES_LIST_FILE, SDK_RELEASE_DIR / "release.files.sha256")
    shutil.copyfile(CONTROL_LIST_FILE, SDK_RELEASE_DIR / "release.control.sha256")
    print(f"{manifest['version']} {manifest['content_id']}")


def verify_release() -> dict[str, object]:
    verify_generated_lmo()
    manifest, files_list, control_list = build_release_data()
    validate_registry(manifest, update=False)

    expected_files = {
        MANIFEST_FILE: json_bytes(manifest),
        FILES_LIST_FILE: files_list,
        CONTROL_LIST_FILE: control_list,
        SDK_RELEASE_MK: release_mk(str(manifest["version"])),
        SDK_RELEASE_DIR / "release.json": json_bytes(manifest),
        SDK_RELEASE_DIR / "release.files.sha256": files_list,
        SDK_RELEASE_DIR / "release.control.sha256": control_list,
    }
    for path, expected in expected_files.items():
        if not path.exists() or path.read_bytes() != expected:
            raise SystemExit(f"Stale release file: {path}; bump revision.json and run release_manifest.py --write")
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate or verify the Device Manager release identity")
    parser.add_argument("--write", action="store_true", help="register the revision and update generated manifests")
    args = parser.parse_args()
    if args.write:
        write_release()
    else:
        manifest = verify_release()
        print(f"{manifest['version']} {manifest['content_id']} VERIFIED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
