#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import io
import json
import tarfile
from pathlib import Path

from release_manifest import PACKAGE, verify_release


RELEASE_TARGETS = {
    "usr/share/network-devices/release.json",
    "usr/share/network-devices/release.files.sha256",
    "usr/share/network-devices/release.control.sha256",
}


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def tar_members(data: bytes) -> tuple[dict[str, bytes], dict[str, int]]:
    files: dict[str, bytes] = {}
    modes: dict[str, int] = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:*") as archive:
        for member in archive.getmembers():
            if not member.isfile():
                continue
            name = member.name.removeprefix("./").lstrip("/")
            extracted = archive.extractfile(member)
            assert extracted is not None
            files[name] = extracted.read()
            modes[name] = member.mode & 0o7777
    return files, modes


def read_ipk(path: Path) -> tuple[dict[str, bytes], dict[str, int], dict[str, bytes], dict[str, int]]:
    members: dict[str, bytes] = {}
    with tarfile.open(path, mode="r:*") as outer:
        for member in outer.getmembers():
            if not member.isfile():
                continue
            extracted = outer.extractfile(member)
            if extracted is not None:
                members[member.name.removeprefix("./")] = extracted.read()
    if "data.tar.gz" not in members or "control.tar.gz" not in members:
        raise SystemExit(f"{path} is not a supported gzip-tar IPK")
    data_files, data_modes = tar_members(members["data.tar.gz"])
    control_files, control_modes = tar_members(members["control.tar.gz"])
    return data_files, data_modes, control_files, control_modes


def control_version(control: bytes) -> str:
    for line in control.decode("utf-8").splitlines():
        if line.startswith("Version: "):
            return line.split(": ", 1)[1]
    raise SystemExit("IPK control file has no Version field")


def verify_ipk(path: Path) -> dict[str, object]:
    source_manifest = verify_release()
    data_files, data_modes, control_files, control_modes = read_ipk(path)
    manifest_path = "usr/share/network-devices/release.json"
    if manifest_path not in data_files:
        raise SystemExit("IPK has no release manifest and cannot be matched to source")
    package_manifest = json.loads(data_files[manifest_path].decode("utf-8"))

    if package_manifest.get("package") != PACKAGE:
        raise SystemExit("IPK release manifest names another package")
    if package_manifest.get("version") != control_version(control_files["control"]):
        raise SystemExit("IPK control version differs from its release manifest")
    if package_manifest.get("content_id") != source_manifest.get("content_id"):
        raise SystemExit("IPK file set differs from the current source revision")
    if package_manifest != source_manifest:
        raise SystemExit("IPK release manifest differs from the current source manifest")

    expected_data = set(RELEASE_TARGETS)
    for absolute_path, expected in package_manifest["files"].items():
        target = absolute_path.lstrip("/")
        expected_data.add(target)
        if target not in data_files:
            raise SystemExit(f"IPK is missing managed file: {absolute_path}")
        if sha256(data_files[target]) != expected["sha256"]:
            raise SystemExit(f"IPK file hash mismatch: {absolute_path}")
        if data_modes[target] != int(expected["mode"], 8):
            raise SystemExit(f"IPK file mode mismatch: {absolute_path}")

    unexpected = set(data_files) - expected_data
    missing = expected_data - set(data_files)
    if unexpected or missing:
        raise SystemExit(f"IPK data set mismatch; unexpected={sorted(unexpected)}, missing={sorted(missing)}")

    for script, expected in package_manifest["control"].items():
        if script not in control_files:
            raise SystemExit(f"IPK is missing lifecycle script: {script}")
        if sha256(control_files[script]) != expected["sha256"]:
            raise SystemExit(f"IPK lifecycle hash mismatch: {script}")
        if control_modes[script] != int(expected["mode"], 8):
            raise SystemExit(f"IPK lifecycle mode mismatch: {script}")

    print(f"{path.name}: {package_manifest['version']} {package_manifest['content_id']} VERIFIED")
    return package_manifest


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify Device Manager source identity or an existing IPK")
    parser.add_argument("--ipk", type=Path, help="verify an IPK against the current source revision")
    args = parser.parse_args()
    if args.ipk:
        verify_ipk(args.ipk.resolve())
    else:
        manifest = verify_release()
        print(f"SOURCE: {manifest['version']} {manifest['content_id']} VERIFIED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
