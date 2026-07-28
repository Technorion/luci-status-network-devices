#!/usr/bin/env python3
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
TESTS = ROOT / "tests"

PYTHON_TESTS = (
    "test_asic_discovery_lifecycle.py",
    "test_debug_log_storage.py",
    "test_hotfix_guard_contract.py",
    "test_initial_load_contract.py",
    "test_mesh_probe_cache_contract.py",
    "test_network_context_contract.py",
    "test_package_lifecycle_contract.py",
    "test_release_identity.py",
    "test_security_contract.py",
    "test_topology_snapshot_contract.py",
    "test_topology_runtime_budget.py",
    "test_traffic_history_contract.py",
)
NODE_TESTS = (
    "test_connection_classification.js",
    "test_luci_view_runtime.js",
    "test_network_context.js",
    "test_polling_budget.js",
    "test_poll_recovery.js",
    "test_presence_model.js",
    "test_refresh_transaction.js",
)


def run(command: list[str], label: str) -> None:
    print(f"\n== {label} ==", flush=True)
    subprocess.run(command, cwd=ROOT, check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the complete Device Manager verification suite")
    parser.add_argument(
        "--openwrt-traffic",
        action="store_true",
        help="run the traffic scenario when sh, lua and luci.jsonc are available on this host",
    )
    parser.add_argument(
        "--openwrt-runtime",
        action="store_true",
        help="run the real topology timing and concurrency scenario on an OpenWrt host",
    )
    args = parser.parse_args()

    for name in PYTHON_TESTS:
        run([sys.executable, str(TESTS / name)], name)

    node = shutil.which("node")
    if not node:
        raise SystemExit("node is required for Device Manager JavaScript tests")
    for name in NODE_TESTS:
        run([node, str(TESTS / name)], name)

    if args.openwrt_traffic:
        shell = shutil.which("sh")
        lua = shutil.which("lua")
        if not shell or not lua:
            raise SystemExit("--openwrt-traffic requires sh and lua")
        run(
            [
                shell,
                str(TESTS / "test_traffic_history_openwrt.sh"),
                str(ROOT / "src" / "network_devices_traffic_history.sh"),
            ],
            "test_traffic_history_openwrt.sh",
        )
    else:
        print("\nOpenWrt traffic scenario: not run locally (run its shell test on a router)")

    if args.openwrt_runtime:
        shell = shutil.which("sh")
        if not shell:
            raise SystemExit("--openwrt-runtime requires sh")
        run(
            [
                shell,
                str(TESTS / "test_topology_runtime_openwrt.sh"),
                str(ROOT / "src" / "network_devices_status.sh"),
            ],
            "test_topology_runtime_openwrt.sh",
        )
    else:
        print("OpenWrt topology timing scenario: not run locally (run its shell test on a router)")

    print("\nDevice Manager verification suite: PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
