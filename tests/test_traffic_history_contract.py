#!/usr/bin/env python3
from __future__ import annotations

import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
SDK = ROOT / "sdk" / "luci-status-network-devices"


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> int:
    history_path = SRC / "network_devices_traffic_history.sh"
    history = history_path.read_text(encoding="utf-8")
    frontend = (SRC / "network_devices.js").read_text(encoding="utf-8")
    status = (SRC / "network_devices_status.sh").read_text(encoding="utf-8")
    acl = json.loads((SRC / "luci-status-network-devices.acl.json").read_text(encoding="utf-8"))
    build = (ROOT / "packaging" / "build_ipk.py").read_text(encoding="utf-8")
    makefile = (SDK / "Makefile").read_text(encoding="utf-8")

    require("STATE_VERSION=3" in history, "real-counter history must use schema 3")
    require("speed_delta" not in history, "history must not extrapolate bytes from speed")
    require("speed * elapsed" not in history, "history must use counter deltas only")
    require("current < previous" in history, "counter resets must be handled explicitly")
    require(
        "source_key = device_key .. \"|\" .. ip" in history,
        "IPv4 and IPv6 counters must be differenced independently",
    )
    require("local deltas = {}" in history, "source deltas must be merged by device after calculation")
    require("acquire_writer_lock" in history, "sample writer must be locked")
    require("LOCK_STALE_SECONDS" in history, "writer lock must recover after a stale process")
    require("refresh_stats_cache" in history, "writer must publish an atomic stats cache")
    require(
        "for _, file in ipairs(list_bucket_files())" not in history,
        "stats must not relist bucket files for every period",
    )

    cmd_stats = history.split("cmd_stats() {", 1)[1].split("\n}\n\ncase ", 1)[0]
    require("update_bucket" not in cmd_stats, "stats action must never write a sample")
    require("prune_buckets" not in cmd_stats, "stats action must be read-only")
    require("ensure_state_version" not in cmd_stats, "stats action must not migrate state")

    read_files = acl["luci-status-network-devices"]["read"]["file"]
    require(
        not any("traffic_history.sh" in path for path in read_files),
        "browser ACL must not expose the sample writer",
    )
    require(
        "callStatus('traffic-stats')" in frontend,
        "frontend must read history through the fixed status helper",
    )
    require("traffic-stats)" in status, "status helper must expose read-only traffic stats")
    require(
        "'* * * * * /usr/libexec/network-devices/traffic_history.sh sample" in build,
        "package cron must have one minute sampling",
    )
    require(
        "echo '* * * * * /usr/libexec/network-devices/traffic_history.sh sample" in makefile,
        "SDK cron must match direct packaging",
    )

    generated = SDK / "root/usr/libexec/network-devices/traffic_history.sh"
    require(generated.exists(), f"missing SDK export: {generated}")
    require(history_path.read_bytes() == generated.read_bytes(), "SDK traffic helper differs from source")

    print("traffic history contract: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
