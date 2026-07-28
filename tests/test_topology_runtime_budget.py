#!/usr/bin/env python3
from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import tempfile
import time
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
STATUS = ROOT / "src" / "network_devices_status.sh"


def shell_path(path: Path) -> str:
    value = path.resolve().as_posix()
    if len(value) >= 3 and value[1:3] == ":/":
        return f"/{value[0].lower()}{value[2:]}"
    return value


def write_executable(path: Path, content: str) -> None:
    path.write_text(content, encoding="ascii", newline="\n")
    path.chmod(0o755)


def run_snapshot(
    shell: str,
    environment: dict[str, str],
) -> tuple[subprocess.CompletedProcess[str], float]:
    started = time.monotonic()
    result = subprocess.run(
        [shell, shell_path(STATUS), "topology-snapshot"],
        cwd=ROOT,
        env=environment,
        check=False,
        capture_output=True,
        text=True,
    )
    return result, time.monotonic() - started


def parse_snapshot(result: subprocess.CompletedProcess[str]) -> dict[str, object]:
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    assert payload.get("ok") is True
    assert payload.get("schema") == 1
    for key in (
        "neighbors",
        "bridge_fdb",
        "bridge_show",
        "wifi_assoc_all",
        "dhcp_config",
        "device_config",
        "local_addresses",
    ):
        assert key in payload, f"snapshot field is missing: {key}"
    return payload


def assert_private(path: Path, expected: int) -> None:
    if os.name == "nt":
        return
    actual = stat.S_IMODE(path.stat().st_mode)
    assert actual == expected, f"{path}: expected {oct(expected)}, got {oct(actual)}"


def main() -> int:
    shell = shutil.which("sh")
    if not shell:
        raise SystemExit("sh is required for the topology runtime budget test")

    with tempfile.TemporaryDirectory(prefix="network-devices-topology-test-") as temporary:
        base = Path(temporary)
        fixtures = base / "fixtures"
        cache = base / "cache"
        counter = base / "generations"
        fixtures.mkdir()

        context = fixtures / "context.sh"
        jshn = fixtures / "jshn.sh"
        credentials = fixtures / "credentials.sh"
        uci = fixtures / "uci"
        write_executable(
            context,
            """nd_context_prepare_snapshot() {
    printf 'generate\\n' >> "$NETWORK_DEVICES_TEST_COUNTER"
    sleep "${NETWORK_DEVICES_TEST_DELAY:-0}"
}
nd_neighbor_lines() { printf '192.0.2.2 dev br-lan lladdr 02:00:00:00:00:02 REACHABLE\\n'; }
nd_bridge_fdb() { printf '02:00:00:00:00:02 dev lan1 master br-lan\\n'; }
nd_bridge_show() { printf 'bridge name bridge id STP enabled interfaces\\n'; }
nd_wifi_assoc_dump() { printf 'radio0 ap0 02:00:00:00:00:03 -50 65000 65000\\n'; }
nd_local_addresses() { printf '192.0.2.1\\n'; }
""",
        )
        write_executable(
            jshn,
            """json_init() { JSON_BODY=''; }
json_emit() {
    if [ -n "$JSON_BODY" ]; then JSON_BODY="$JSON_BODY,$1"; else JSON_BODY="$1"; fi
}
json_add_boolean() {
    if [ "$2" = "1" ]; then json_emit "\\"$1\\":true"; else json_emit "\\"$1\\":false"; fi
}
json_add_int() { json_emit "\\"$1\\":$2"; }
json_add_string() { json_emit "\\"$1\\":\\"$2\\""; }
json_dump() { printf '{%s}\\n' "$JSON_BODY"; }
""",
        )
        write_executable(
            credentials,
            """#!/bin/sh
[ "${1:-}" = "status-config" ] || exit 1
printf "network_devices.sample=device_hint\\n"
""",
        )
        write_executable(
            uci,
            """#!/bin/sh
printf "dhcp.lan=dhcp\\n"
""",
        )

        environment = os.environ.copy()
        environment.update(
            {
                "PATH": shell_path(fixtures) + os.pathsep + environment.get("PATH", ""),
                "NETWORK_DEVICES_CONTEXT_HELPER": shell_path(context),
                "NETWORK_DEVICES_JSHN_HELPER": shell_path(jshn),
                "NETWORK_DEVICES_CREDENTIALS_HELPER": shell_path(credentials),
                "NETWORK_DEVICES_DISCOVERY_CACHE_DIR": shell_path(cache),
                "NETWORK_DEVICES_TEST_COUNTER": shell_path(counter),
                "NETWORK_DEVICES_TEST_DELAY": "1",
                "NETWORK_DEVICES_TOPOLOGY_SNAPSHOT_TTL": "60",
                "NETWORK_DEVICES_TOPOLOGY_SNAPSHOT_WAIT_TIMEOUT": "8",
            }
        )

        cold_result, cold_elapsed = run_snapshot(shell, environment)
        cold_payload = parse_snapshot(cold_result)
        assert cold_elapsed < 8, f"controlled cold snapshot took {cold_elapsed:.2f}s"
        assert counter.read_text(encoding="ascii").count("generate\n") == 1
        assert_private(cache, 0o700)
        assert_private(cache / "topology_snapshot.json", 0o600)

        warm_result, warm_elapsed = run_snapshot(shell, environment)
        warm_payload = parse_snapshot(warm_result)
        assert warm_elapsed < 2, f"warm snapshot took {warm_elapsed:.2f}s"
        assert warm_payload["generated_at"] == cold_payload["generated_at"]
        assert counter.read_text(encoding="ascii").count("generate\n") == 1

        shutil.rmtree(cache)
        counter.unlink()
        abandoned_lock = cache / "topology_snapshot.lock"
        abandoned_lock.mkdir(parents=True)
        abandoned_result, abandoned_elapsed = run_snapshot(shell, environment)
        parse_snapshot(abandoned_result)
        assert abandoned_elapsed < 5, (
            f"recovery from an empty lock took {abandoned_elapsed:.2f}s"
        )
        assert counter.read_text(encoding="ascii").count("generate\n") == 1
        assert not abandoned_lock.exists()

        concurrent_elapsed = 0.0
        for round_index in range(3):
            shutil.rmtree(cache)
            if counter.exists():
                counter.unlink()
            started = time.monotonic()
            workers = [
                subprocess.Popen(
                    [shell, shell_path(STATUS), "topology-snapshot"],
                    cwd=ROOT,
                    env=environment,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                )
                for _ in range(8)
            ]
            concurrent_payloads = []
            for worker in workers:
                stdout, stderr = worker.communicate(timeout=12)
                result = subprocess.CompletedProcess(worker.args, worker.returncode, stdout, stderr)
                concurrent_payloads.append(parse_snapshot(result))
            round_elapsed = time.monotonic() - started
            concurrent_elapsed = max(concurrent_elapsed, round_elapsed)
            assert round_elapsed < 10, (
                f"coalesced cold round {round_index + 1} took {round_elapsed:.2f}s"
            )
            generation_count = counter.read_text(encoding="ascii").count("generate\n")
            assert generation_count == 1, (
                f"concurrent cold round {round_index + 1} started "
                f"{generation_count} topology producers"
            )
            assert len({payload["generated_at"] for payload in concurrent_payloads}) == 1
            assert not (cache / "topology_snapshot.lock").exists()
            assert not (cache / "topology_snapshot.lock.cleanup").exists()
            assert not list(cache.glob(".topology_snapshot*.tmp"))

        started = time.monotonic()
        for _ in range(20):
            result, _ = run_snapshot(shell, environment)
            parse_snapshot(result)
        warm_stress_elapsed = time.monotonic() - started
        assert warm_stress_elapsed < 15, f"20 warm snapshots took {warm_stress_elapsed:.2f}s"
        assert counter.read_text(encoding="ascii").count("generate\n") == 1

    print(
        "topology runtime budget: PASS "
        f"(cold={cold_elapsed:.2f}s warm={warm_elapsed:.2f}s "
        f"concurrent={concurrent_elapsed:.2f}s warm20={warm_stress_elapsed:.2f}s)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
