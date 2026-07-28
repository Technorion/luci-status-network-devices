#!/usr/bin/env python3
from __future__ import annotations

import os
import shutil
import stat
import subprocess
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "src" / "network_devices_asic_discovery.sh"


def shell_path(path: Path) -> str:
    value = path.resolve().as_posix()
    if len(value) >= 3 and value[1:3] == ":/":
        return f"/{value[0].lower()}{value[2:]}"
    return value


def write_fixture(path: Path, content: str) -> None:
    path.write_text(content, encoding="ascii", newline="\n")
    path.chmod(0o755)


def prepare_lock(cache: Path, owner: str) -> None:
    lock = cache / "discovery.lock"
    lock.mkdir(parents=True)
    (lock / "owner").write_text(f"{owner}\n", encoding="ascii")
    (lock / "started_at").write_text("1\n", encoding="ascii")


def run_refresh(
    shell: str,
    environment: dict[str, str],
    cache: Path,
    scans: Path,
    owner: str,
) -> subprocess.CompletedProcess[str]:
    prepare_lock(cache, owner)
    return subprocess.run(
        [shell, shell_path(SCRIPT), "cache-refresh", owner],
        cwd=ROOT,
        env=environment,
        check=False,
        capture_output=True,
        text=True,
    )


def assert_private(path: Path, expected: int) -> None:
    if os.name == "nt":
        return
    actual = stat.S_IMODE(path.stat().st_mode)
    assert actual == expected, f"{path}: expected {oct(expected)}, got {oct(actual)}"


def main() -> int:
    shell = shutil.which("sh")
    if not shell:
        raise SystemExit("sh is required for the ASIC discovery lifecycle test")

    source = SCRIPT.read_text(encoding="utf-8")
    assert "scan() (" in source, "scan must own an isolated trap scope"
    assert 'mktemp -d "$SCAN_TMP_ROOT/network-devices-asic.XXXXXX"' in source
    assert "prune_stale_scan_dirs" in source
    assert "umask 077" in source

    with tempfile.TemporaryDirectory(prefix="network-devices-asic-test-") as temporary:
        base = Path(temporary)
        cache = base / "cache"
        scans = base / "scans"
        fixtures = base / "fixtures"
        cache.mkdir()
        scans.mkdir()
        fixtures.mkdir()

        jshn = fixtures / "jshn.sh"
        context = fixtures / "context.sh"
        write_fixture(
            jshn,
            """json_init() { :; }
json_add_boolean() { :; }
json_add_array() { :; }
json_close_array() { :; }
json_dump() {
    [ "${NETWORK_DEVICES_ASIC_TEST_JSON_FAIL:-0}" != "1" ] || return 1
    printf '{"ok":true,"devices":[]}\\n'
}
""",
        )
        write_fixture(context, "nd_neighbor_lines() { :; }\n")

        environment = os.environ.copy()
        environment.update(
            {
                "NETWORK_DEVICES_JSHN_HELPER": shell_path(jshn),
                "NETWORK_DEVICES_CONTEXT_HELPER": shell_path(context),
                "NETWORK_DEVICES_ASIC_CACHE_DIR": shell_path(cache),
                "NETWORK_DEVICES_ASIC_SCAN_TMP_ROOT": shell_path(scans),
            }
        )

        legacy = scans / "network-devices-asic.legacy"
        legacy.mkdir()

        for index in range(25):
            result = run_refresh(shell, environment, cache, scans, f"success-{index}")
            assert result.returncode == 0, result.stderr
            assert not list(scans.glob("network-devices-asic.*"))
            assert not (cache / "discovery.lock").exists()
            assert (cache / "discovery.json").is_file()
            assert_private(cache, 0o700)
            assert_private(cache / "discovery.json", 0o600)
        assert not any(scans.iterdir()), "successful polling grew the ASIC scan directory"

        (cache / "discovery.json").unlink()
        (cache / "discovery.generated_at").unlink()
        failing_environment = environment.copy()
        failing_environment["NETWORK_DEVICES_ASIC_TEST_JSON_FAIL"] = "1"
        result = run_refresh(shell, failing_environment, cache, scans, "failure")
        assert result.returncode != 0, "failed JSON generation must fail the refresh"
        assert not list(scans.glob("network-devices-asic.*"))
        assert not (cache / "discovery.lock").exists()
        assert not list(cache.glob(".discovery*.tmp"))
        assert not any(scans.iterdir()), "failed polling grew the ASIC scan directory"

    print("ASIC discovery lifecycle scenarios: PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
