#!/usr/bin/env python3
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]
SDK_DIR = REPO_ROOT / "sdk" / "luci-status-network-devices"


@dataclass(frozen=True)
class RuntimeFile:
    source: str
    sdk: str
    target: str
    mode: int = 0o644

    @property
    def source_path(self) -> Path:
        return REPO_ROOT / self.source

    @property
    def sdk_path(self) -> Path:
        return SDK_DIR / self.sdk


RUNTIME_FILES = (
    RuntimeFile("src/network_devices.js", "htdocs/luci-static/resources/view/status/network_devices.js", "www/luci-static/resources/view/status/network_devices.js"),
    RuntimeFile("src/tailscale.svg", "htdocs/luci-static/resources/icons/tailscale.svg", "www/luci-static/resources/icons/tailscale.svg"),
    RuntimeFile("src/network_devices_mesh.sh", "root/usr/libexec/network-devices/mesh_nodes.sh", "usr/libexec/network-devices/mesh_nodes.sh", 0o755),
    RuntimeFile("src/network_devices_rename.sh", "root/usr/libexec/network-devices/rename_host.sh", "usr/libexec/network-devices/rename_host.sh", 0o755),
    RuntimeFile("src/network_devices_route.sh", "root/usr/libexec/network-devices/route_device.sh", "usr/libexec/network-devices/route_device.sh", 0o755),
    RuntimeFile("src/network_devices_priority.sh", "root/usr/libexec/network-devices/priority_device.sh", "usr/libexec/network-devices/priority_device.sh", 0o755),
    RuntimeFile("src/network_devices_priority_zb.lua", "root/usr/libexec/network-devices/priority_zeroblock.lua", "usr/libexec/network-devices/priority_zeroblock.lua"),
    RuntimeFile("src/network_devices_priority_sync.init", "root/etc/init.d/network_devices_priority_sync", "etc/init.d/network_devices_priority_sync", 0o755),
    RuntimeFile("src/network_devices_traffic_history.sh", "root/usr/libexec/network-devices/traffic_history.sh", "usr/libexec/network-devices/traffic_history.sh", 0o755),
    RuntimeFile("src/network_devices_access_control.sh", "root/usr/libexec/network-devices/access_control.sh", "usr/libexec/network-devices/access_control.sh", 0o755),
    RuntimeFile("src/network_devices_debug_log.sh", "root/usr/libexec/network-devices/debug_log.sh", "usr/libexec/network-devices/debug_log.sh", 0o755),
    RuntimeFile("src/network_devices_asic_discovery.sh", "root/usr/libexec/network-devices/asic_discovery.sh", "usr/libexec/network-devices/asic_discovery.sh", 0o755),
    RuntimeFile("src/network_devices_status.sh", "root/usr/libexec/network-devices/status.sh", "usr/libexec/network-devices/status.sh", 0o755),
    RuntimeFile("src/network_devices_context.sh", "root/usr/libexec/network-devices/context.sh", "usr/libexec/network-devices/context.sh", 0o755),
    RuntimeFile("src/network_devices_credentials.sh", "root/usr/libexec/network-devices/credentials.sh", "usr/libexec/network-devices/credentials.sh", 0o755),
    RuntimeFile("src/network_devices_release.sh", "root/usr/libexec/network-devices/release.sh", "usr/libexec/network-devices/release.sh", 0o755),
    RuntimeFile("src/luci-status-network-devices.json", "root/usr/share/luci/menu.d/luci-status-network-devices.json", "usr/share/luci/menu.d/luci-status-network-devices.json"),
    RuntimeFile("src/luci-status-network-devices.acl.json", "root/usr/share/rpcd/acl.d/luci-status-network-devices.json", "usr/share/rpcd/acl.d/luci-status-network-devices.json"),
    RuntimeFile("release/generated/network-devices.ru.lmo", "root/usr/lib/lua/luci/i18n/network-devices.ru.lmo", "usr/lib/lua/luci/i18n/network-devices.ru.lmo"),
)


TEXT_SUFFIXES = {".js", ".json", ".sh", ".po", ".lua", ".init", ".svg", ".mk"}


def normalized_bytes(path: Path) -> bytes:
    data = path.read_bytes()
    if path.suffix.lower() in TEXT_SUFFIXES:
        data = data.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
    return data
