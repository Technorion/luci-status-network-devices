#!/usr/bin/env python3

from __future__ import annotations

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
SDK = ROOT / "sdk" / "luci-status-network-devices"


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> int:
    frontend = (SRC / "network_devices.js").read_text(encoding="utf-8")
    status = (SRC / "network_devices_status.sh").read_text(encoding="utf-8")
    mesh = (SRC / "network_devices_mesh.sh").read_text(encoding="utf-8")
    asic = (SRC / "network_devices_asic_discovery.sh").read_text(encoding="utf-8")
    context = (SRC / "network_devices_context.sh").read_text(encoding="utf-8")
    export = (ROOT / "packaging" / "export_sdk_package.py").read_text(encoding="utf-8")
    file_map = (ROOT / "packaging" / "file_map.py").read_text(encoding="utf-8")

    banned = ("br-lan", "phy0-ap0", "phy0-mesh0", "phy1-mesh0", "192.168.8.")
    for path, content in {
        "frontend": frontend,
        "status": status,
        "mesh": mesh,
        "asic": asic,
        "context": context,
    }.items():
        for literal in banned:
            require(literal not in content, f"{path} contains fixed topology literal {literal}")

    require("callTopologySnapshot()" in frontend, "frontend must request the aggregate runtime topology")
    require("topology-snapshot)" in status, "status helper must expose the aggregate runtime topology")
    require("parseWifiAssocDump" in frontend, "frontend must parse the dynamic Wi-Fi stream")
    require("/^192\\.168\\.8\\./" not in frontend, "display filtering must not hide a fixed subnet")

    for name, content in {"status": status, "mesh": mesh, "asic": asic}.items():
        require('. "$CONTEXT_HELPER"' in content, f"{name} must use the shared network context")

    require("nd_local_networks()" in context, "shared context must discover client-facing networks")
    require("nd_local_devices()" in context, "shared context must resolve runtime devices")
    require("nd_wifi_ifnames()" in context, "shared context must discover runtime Wi-Fi interfaces")
    require("nd_wifi_assoc_one()" in context, "cached frontends must retain a compatible Wi-Fi action")
    require("nd_context_prepare_snapshot()" in context, "shared context must cache one topology pass")
    require("ND_CONTEXT_LOCAL_DEVICES_READY" in context, "local device discovery must be reusable inside a snapshot")
    require("ubus call iwinfo devices" in context, "local Wi-Fi discovery must prefer ubus")
    require("\n\t\twifi-assoc)\n" in status, "status helper must accept the previous Wi-Fi action during rollout")
    require("\n\t\tlan-ip)\n" in status, "status helper must accept the previous router-address action during rollout")
    require("remote_iwinfo_devices" in mesh, "OpenWrt repeater probing must discover remote interfaces")
    require("@.result[1].devices[*]" in mesh, "remote interface list must come from iwinfo devices")
    require('ASSOC_FALLBACK_IFNAMES="${NETWORK_DEVICES_MESH_ASSOC_IFNAMES:-}"' in mesh,
            "fallback interface names must be explicit configuration, not built-in topology")

    require("RUNTIME_FILES" in export, "SDK export must use the canonical runtime file map")
    require("network_devices_context.sh" in file_map, "canonical runtime file map must include the shared context helper")
    mapped = {
        SRC / "network_devices.js": SDK / "htdocs/luci-static/resources/view/status/network_devices.js",
        SRC / "network_devices_status.sh": SDK / "root/usr/libexec/network-devices/status.sh",
        SRC / "network_devices_context.sh": SDK / "root/usr/libexec/network-devices/context.sh",
        SRC / "network_devices_mesh.sh": SDK / "root/usr/libexec/network-devices/mesh_nodes.sh",
        SRC / "network_devices_asic_discovery.sh": SDK / "root/usr/libexec/network-devices/asic_discovery.sh",
    }
    for source, generated in mapped.items():
        require(generated.exists(), f"missing SDK export: {generated}")
        require(source.read_bytes() == generated.read_bytes(), f"SDK export differs from source: {generated}")

    print("network context contract: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
