#!/usr/bin/env python3

from __future__ import annotations

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
SDK_MESH = (
    ROOT
    / "sdk"
    / "luci-status-network-devices"
    / "root"
    / "usr"
    / "libexec"
    / "network-devices"
    / "mesh_nodes.sh"
)


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> int:
    mesh_path = SRC / "network_devices_mesh.sh"
    mesh = mesh_path.read_text(encoding="utf-8")

    require(
        'NODE_CACHE_DIR="$TMPDIR_BASE/node_cache"' in mesh,
        "repeater probes must use persistent per-node caches",
    )
    require(
        'NODE_PROBE_PARALLELISM="${NETWORK_DEVICES_MESH_PARALLELISM:-2}"' in mesh,
        "parallel probing must have a conservative default limit",
    )
    require(
        'NODE_PROBE_TIMEOUT="${NETWORK_DEVICES_MESH_NODE_TIMEOUT:-35}"' in mesh,
        "each node worker must have an independent timeout",
    )
    require(
        '"$NODE_PROBE_PARALLELISM" -le 4' in mesh,
        "configured parallelism must be capped",
    )
    require(
        "wait_for_probe_slot" in mesh and "wait_for_all_probe_workers" in mesh,
        "the parent must enforce and drain the worker limit",
    )
    require(
        "probe_node_worker" in mesh and "probe_worker_failed" in mesh,
        "a failed node worker must become an isolated probe result",
    )
    require(
        'kill -0 "$owner_pid"' in mesh and '"$PROBE_WORK_DIR/owner"' in mesh,
        "the internal worker action must be tied to an active parent refresh",
    )
    require(
        '"node_cache":[' in mesh,
        "the aggregate response must expose per-node cache metadata",
    )
    require(
        "prune_node_caches" in mesh,
        "removed repeaters must not leave active node caches",
    )
    require(
        "TP-Link_Test_Device" in mesh,
        "TP-Link fixture responses must be rejected explicitly",
    )
    require(
        r"192\.168\.1\.11[0-9]" not in mesh,
        "ordinary client addresses must not be treated as demo data",
    )

    require(SDK_MESH.exists(), "SDK mesh helper is missing")
    require(
        mesh_path.read_bytes() == SDK_MESH.read_bytes(),
        "SDK mesh helper differs from canonical source",
    )

    print("mesh probe cache contract: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
