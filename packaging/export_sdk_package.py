#!/usr/bin/env python3
from __future__ import annotations

import shutil

from file_map import RUNTIME_FILES, SDK_DIR


def main() -> int:
    for runtime_file in RUNTIME_FILES:
        source = runtime_file.source_path
        target = runtime_file.sdk_path
        if not source.exists():
            raise SystemExit(f"Missing source file: {source}")

        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)

    config_path = SDK_DIR / "root" / "etc" / "config" / "network_devices"
    if config_path.exists():
        config_path.unlink()

    print(SDK_DIR)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
