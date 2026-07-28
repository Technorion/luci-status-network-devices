#!/usr/bin/env python3
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
PACKAGING = ROOT / "packaging"
sys.path.insert(0, str(PACKAGING))

from file_map import RUNTIME_FILES, SDK_DIR, normalized_bytes  # noqa: E402
from release_manifest import (  # noqa: E402
    BUILD_SCRIPT,
    CONTROL_LIST_FILE,
    FILES_LIST_FILE,
    MANIFEST_FILE,
    REGISTRY_FILE,
    SDK_RELEASE_MK,
    load_control_scripts,
    verify_release,
)


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def sdk_script(makefile: str, name: str) -> bytes:
    marker = f"define Package/$(PKG_NAME)/{name}\n"
    require(marker in makefile, f"SDK lifecycle script is missing: {name}")
    body = makefile.split(marker, 1)[1].split("\nendef", 1)[0]
    return (body + "\n").replace("$$", "$").replace("\r\n", "\n").replace("\r", "\n").encode("utf-8")


def main() -> None:
    build_requirements = (ROOT / "requirements-build.txt").read_text(encoding="ascii").splitlines()
    require(
        build_requirements == ["po2lmo==1.0.0"],
        "po2lmo must remain an explicitly pinned build dependency",
    )
    manifest = verify_release()
    registry = json.loads(REGISTRY_FILE.read_text(encoding="utf-8"))
    version = str(manifest["version"])
    content_id = str(manifest["content_id"])
    require(registry["revisions"].get(version) == content_id, "revision registry does not bind version to content")
    require(
        list(registry["revisions"].values()).count(content_id) == 1,
        "one file set must not be assigned to multiple revisions",
    )

    for runtime_file in RUNTIME_FILES:
        require(runtime_file.sdk_path.exists(), f"missing SDK runtime file: {runtime_file.sdk}")
        require(
            normalized_bytes(runtime_file.source_path) == normalized_bytes(runtime_file.sdk_path),
            f"source/SDK drift: {runtime_file.target}",
        )
        entry = manifest["files"].get(f"/{runtime_file.target}")
        require(entry is not None, f"runtime file is absent from release manifest: {runtime_file.target}")
        require(
            entry["sha256"] == hashlib.sha256(normalized_bytes(runtime_file.source_path)).hexdigest(),
            f"manifest hash mismatch: {runtime_file.target}",
        )

    makefile = (SDK_DIR / "Makefile").read_text(encoding="utf-8")
    require("include $(CURDIR)/release.mk" in makefile, "SDK must load its version from generated release.mk")
    require("PKG_VERSION:=1.0.4" not in makefile, "SDK Makefile must not duplicate the release version")
    require(
        SDK_RELEASE_MK.read_text(encoding="ascii").strip().endswith(f"PKG_RELEASE:={version.rsplit('r', 1)[1]}"),
        "SDK release.mk is stale",
    )

    direct_controls = load_control_scripts()
    for name, direct in direct_controls.items():
        generated = sdk_script(makefile, name)
        require(generated == direct, f"direct/SDK lifecycle drift: {name}")
        require(
            manifest["control"][name]["sha256"] == hashlib.sha256(direct).hexdigest(),
            f"release manifest lifecycle hash mismatch: {name}",
        )

    build = BUILD_SCRIPT.read_text(encoding="utf-8")
    require("DEFAULT_VERSION" not in build, "direct builder must not carry an independent default version")
    require("RUNTIME_FILES" in build, "direct builder must use the canonical runtime file map")
    status = (ROOT / "src" / "network_devices_status.sh").read_text(encoding="utf-8")
    require('"$RELEASE_HELPER" version' in status, "UI version must come from the active release manifest")
    require("release-status)" in status, "status helper must expose release verification")
    subprocess.run(["sh", "-n", str(ROOT / "src" / "network_devices_release.sh")], check=True)

    require(MANIFEST_FILE.exists() and FILES_LIST_FILE.exists() and CONTROL_LIST_FILE.exists(), "release files missing")
    old_ipk = ROOT / "dist" / "luci-status-network-devices_1.0.4-r34_all.ipk"
    if old_ipk.exists():
        result = subprocess.run(
            [sys.executable, str(PACKAGING / "verify_release.py"), "--ipk", str(old_ipk)],
            text=True,
            capture_output=True,
        )
        require(result.returncode != 0, "legacy R34 artifact must not verify as the current source revision")

    print(f"release identity contract: PASS ({version} {content_id})")


if __name__ == "__main__":
    main()
