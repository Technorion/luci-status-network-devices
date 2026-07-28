#!/usr/bin/env python3
from __future__ import annotations

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
SDK = ROOT / "sdk" / "luci-status-network-devices"


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def method(source: str, name: str, next_name: str) -> str:
    start = source.index(f"\t{name}: function(")
    end = source.index(f"\n\t}},\n\n\t{next_name}:", start)
    return source[start:end]


def main() -> int:
    frontend_path = SRC / "network_devices.js"
    status_path = SRC / "network_devices_status.sh"
    context_path = SRC / "network_devices_context.sh"
    frontend = frontend_path.read_text(encoding="utf-8")
    status = status_path.read_text(encoding="utf-8")
    context = context_path.read_text(encoding="utf-8")

    require(
        'TOPOLOGY_SNAPSHOT_TTL="${NETWORK_DEVICES_TOPOLOGY_SNAPSHOT_TTL:-5}"'
        in status,
        "topology snapshots must have a short bounded cache",
    )
    require(
        "topology_snapshot_generate()" in status
        and "cached_topology_snapshot()" in status
        and "topology_snapshot_refresh()" in status,
        "status helper must generate and atomically cache topology snapshots",
    )
    require(
        'TOPOLOGY_SNAPSHOT_WAIT_TIMEOUT="${NETWORK_DEVICES_TOPOLOGY_SNAPSHOT_WAIT_TIMEOUT:-15}"'
        in status,
        "concurrent cold requests must have a bounded snapshot wait",
    )
    require(
        'while [ -d "$TOPOLOGY_SNAPSHOT_LOCK" ]; do' in status
        and status.count("topology_snapshot_generate") == 2,
        "cold snapshot waiters must reuse one producer instead of generating in parallel",
    )
    require(
        'sleep 1\n\t\t\tstarted_at="$(cat "$lock/started_at" 2>/dev/null || true)"' in status,
        "a new lock without metadata must receive a grace period before stale cleanup",
    )
    require(
        "luci_lock_cleanup_stale()" in status
        and "luci_lock_acquire()" in status
        and status.count('luci_lock_acquire "$TOPOLOGY_SNAPSHOT_LOCK"') == 2,
        "snapshot locking must serialize stale cleanup and new ownership",
    )
    require(
        status.index("nd_context_prepare_snapshot")
        < status.index('neighbors="$(nd_neighbor_lines)"'),
        "the shared network context must be prepared before snapshot collection",
    )
    require(
        'chmod 600 "$TOPOLOGY_SNAPSHOT_TMP" "$TOPOLOGY_SNAPSHOT_TIMESTAMP_TMP"'
        in status,
        "snapshot cache files must be private",
    )

    for ready_flag in (
        "ND_CONTEXT_UPLINK_NETWORKS_READY",
        "ND_CONTEXT_LOCAL_NETWORKS_READY",
        "ND_CONTEXT_LOCAL_DEVICES_READY",
        "ND_CONTEXT_LOCAL_BRIDGES_READY",
        "ND_CONTEXT_WIFI_IFNAMES_READY",
    ):
        require(ready_flag in context, f"missing context cache flag: {ready_flag}")

    load = method(frontend, "load", "renderLinkInfo")
    full = method(frontend, "refreshData", "makeExecResult")
    lite = method(frontend, "refreshDataLite", "applyLocalRenameState")
    for name, code in (("load", load), ("refreshData", full), ("refreshDataLite", lite)):
        require(
            "var topologySnapshot = callTopologySnapshot();" in code,
            f"{name} must create one aggregate topology promise",
        )
        for action in (
            "neighbors",
            "bridge-fdb",
            "bridge-show",
            "wifi-assoc-all",
            "dhcp-config",
            "device-config",
            "local-addresses",
        ):
            require(
                f"callStatus('{action}')" not in code,
                f"{name} still requests {action} separately",
            )

    pairs = {
        frontend_path:
            SDK / "htdocs/luci-static/resources/view/status/network_devices.js",
        status_path: SDK / "root/usr/libexec/network-devices/status.sh",
        context_path: SDK / "root/usr/libexec/network-devices/context.sh",
    }
    for source, exported in pairs.items():
        require(exported.exists(), f"SDK file is missing: {exported}")
        require(
            source.read_bytes() == exported.read_bytes(),
            f"SDK file differs from canonical source: {exported}",
        )

    print("topology snapshot contract: PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
