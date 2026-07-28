#!/usr/bin/env python3
from __future__ import annotations

import argparse
import shutil
from pathlib import Path

from file_map import RUNTIME_FILES, normalized_bytes
from release_manifest import (
    CONTROL_LIST_FILE,
    FILES_LIST_FILE,
    MANIFEST_FILE,
    load_control_scripts,
    verify_release,
)


def stage_release(out_dir: Path) -> None:
    manifest = verify_release()
    if out_dir.exists():
        shutil.rmtree(out_dir)
    root = out_dir / "root"
    control = out_dir / "control"

    for runtime_file in RUNTIME_FILES:
        target = root / runtime_file.target
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(normalized_bytes(runtime_file.source_path))
        target.chmod(runtime_file.mode)

    release_dir = root / "usr" / "share" / "network-devices"
    release_dir.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(MANIFEST_FILE, release_dir / "release.json")
    shutil.copyfile(FILES_LIST_FILE, release_dir / "release.files.sha256")
    shutil.copyfile(CONTROL_LIST_FILE, release_dir / "release.control.sha256")

    control.mkdir(parents=True, exist_ok=True)
    for name, data in load_control_scripts().items():
        target = control / name
        target.write_bytes(data)
        target.chmod(0o755)

    print(f"{out_dir} {manifest['version']} {manifest['content_id']}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Stage the verified Device Manager release without building an IPK")
    parser.add_argument("--out-dir", type=Path, required=True)
    args = parser.parse_args()
    stage_release(args.out_dir.resolve())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
