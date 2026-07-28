#!/usr/bin/env python3
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "src" / "network_devices_debug_log.sh"


def shell_path(path: Path) -> str:
    value = path.resolve().as_posix()
    if len(value) >= 3 and value[1:3] == ":/":
        return f"/{value[0].lower()}{value[2:]}"
    return value


def run_script(shell: str, environment: dict[str, str], *arguments: str) -> str:
    result = subprocess.run(
        [shell, shell_path(SCRIPT), *arguments],
        cwd=ROOT,
        env=environment,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


def main() -> int:
    shell = shutil.which("sh")
    if not shell:
        raise SystemExit("sh is required for the debug-log storage test")
    source = SCRIPT.read_text(encoding="utf-8")
    assert 'chmod 700 "$dir"' in source
    assert 'chmod 600 "$file"' in source
    assert 'chmod 600 "$destination"' in source

    with tempfile.TemporaryDirectory(prefix="network-devices-debug-") as temporary:
        base = Path(temporary)
        persistent_mount = base / "persistent"
        fallback = base / "fallback"
        configured = base / "configured"
        fake_bin = base / "bin"
        mounts = base / "mounts"
        migration_lock = base / "migration.lock"
        path_state = base / "selected-path"

        persistent_mount.mkdir()
        fake_bin.mkdir()
        lua = fake_bin / "lua"
        lua.write_text("#!/bin/sh\nprintf '%s' \"$2\"\n", encoding="ascii")
        lua.chmod(0o755)

        mounts.write_text(
            "tmpfs /tmp tmpfs rw,nosuid,nodev 0 0\n"
            f"/dev/test {shell_path(persistent_mount)} ext4 rw,noatime 0 0\n",
            encoding="ascii",
        )

        environment = os.environ.copy()
        environment.update(
            {
                "PATH": f"{fake_bin}{os.pathsep}{environment.get('PATH', '')}",
                "NETWORK_DEVICES_DEBUG_PRIMARY_DIR": shell_path(base / "missing-primary" / "debug"),
                "NETWORK_DEVICES_DEBUG_TMP_DIR": shell_path(fallback),
                "NETWORK_DEVICES_MOUNTS_FILE": shell_path(mounts),
                "NETWORK_DEVICES_DEBUG_MOUNT_PATTERN": f"^{shell_path(persistent_mount)}$",
                "NETWORK_DEVICES_DEBUG_MIGRATION_LOCK": shell_path(migration_lock),
                "NETWORK_DEVICES_DEBUG_PATH_STATE": shell_path(path_state),
            }
        )
        environment.pop("NETWORK_DEVICES_DEBUG_LOG_DIR", None)

        selected = json.loads(run_script(shell, environment, "path"))["path"]
        expected_dir = persistent_mount / "router-logs" / "network-devices-debug"
        assert selected == f"{shell_path(expected_dir)}/manager.log", selected
        assert path_state.read_text(encoding="utf-8").strip() == shell_path(expected_dir)

        run_script(shell, environment, "append", "INFO", "test", "persistent entry")
        assert (expected_dir / "manager.log").read_text(encoding="utf-8").endswith(
            "[INFO] [test] persistent entry\n"
        )

        fallback.mkdir()
        (fallback / "manager.log").write_text("temporary entry\n", encoding="utf-8")
        selected = json.loads(run_script(shell, environment, "path"))["path"]
        assert selected == f"{shell_path(expected_dir)}/manager.log"
        assert "temporary entry" in (expected_dir / "manager.log").read_text(encoding="utf-8")
        assert not (fallback / "manager.log").exists()

        mounts.write_text("tmpfs /tmp tmpfs rw,nosuid,nodev 0 0\n", encoding="ascii")
        selected = json.loads(run_script(shell, environment, "path"))["path"]
        assert selected == f"{shell_path(fallback)}/manager.log", selected

        environment["NETWORK_DEVICES_DEBUG_LOG_DIR"] = shell_path(configured)
        selected = json.loads(run_script(shell, environment, "path"))["path"]
        assert selected == f"{shell_path(configured)}/manager.log", selected

    print("debug log storage scenarios: PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
