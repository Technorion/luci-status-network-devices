#!/usr/bin/env python3
from __future__ import annotations

import shutil
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]
SRC_DIR = REPO_ROOT / "src"
SDK_DIR = REPO_ROOT / "sdk" / "luci-status-network-devices"

FILE_MAP = {
    SRC_DIR / "network_devices.js": SDK_DIR / "htdocs" / "luci-static" / "resources" / "view" / "status" / "network_devices.js",
    SRC_DIR / "network_devices_mesh.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "mesh_nodes.sh",
    SRC_DIR / "network_devices_rename.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "rename_host.sh",
    SRC_DIR / "network_devices_route.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "route_device.sh",
    SRC_DIR / "network_devices_priority.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "priority_device.sh",
    SRC_DIR / "network_devices_priority_zb.lua": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "priority_zeroblock.lua",
    SRC_DIR / "network_devices_priority_sync.init": SDK_DIR / "root" / "etc" / "init.d" / "network_devices_priority_sync",
    SRC_DIR / "network_devices_traffic_history.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "traffic_history.sh",
    SRC_DIR / "network_devices_access_control.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "access_control.sh",
    SRC_DIR / "network_devices_debug_log.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "debug_log.sh",
    SRC_DIR / "network_devices_asic_discovery.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "asic_discovery.sh",
    SRC_DIR / "tailscale.svg": SDK_DIR / "htdocs" / "luci-static" / "resources" / "icons" / "tailscale.svg",
    SRC_DIR / "luci-status-network-devices.json": SDK_DIR / "root" / "usr" / "share" / "luci" / "menu.d" / "luci-status-network-devices.json",
    SRC_DIR / "luci-status-network-devices.acl.json": SDK_DIR / "root" / "usr" / "share" / "rpcd" / "acl.d" / "luci-status-network-devices.json",
}

def main() -> int:
    for source, target in FILE_MAP.items():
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
