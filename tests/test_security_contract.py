#!/usr/bin/env python3

from __future__ import annotations

import json
import re
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
SDK = ROOT / "sdk" / "luci-status-network-devices"


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> int:
    acl_path = SRC / "luci-status-network-devices.acl.json"
    acl = json.loads(acl_path.read_text(encoding="utf-8"))
    grant = acl["luci-status-network-devices"]
    read = grant["read"]
    write = grant["write"]
    read_files = read["file"]
    write_files = write["file"]

    require("/bin/sh" not in read_files, "ACL must not grant /bin/sh")
    require("/bin/sh *" not in read_files, "ACL must not grant /bin/sh with arguments")
    require("*" not in read["ubus"]["uci"], "read UCI methods must be explicit")
    require("*" not in write["ubus"]["uci"], "write UCI methods must be explicit")
    require("network_devices_credentials" not in read["uci"], "credential vault must not be browser-readable")
    require("network_devices_credentials" not in write["uci"], "credential vault must only be changed through its helper")
    require(
        "/usr/libexec/network-devices/status.sh *" in read_files,
        "read ACL must expose the fixed status helper",
    )
    require(
        "/usr/libexec/network-devices/credentials.sh *" in write_files,
        "write ACL must expose the write-only credential helper",
    )

    frontend = (SRC / "network_devices.js").read_text(encoding="utf-8")
    mesh = (SRC / "network_devices_mesh.sh").read_text(encoding="utf-8")
    credentials = (SRC / "network_devices_credentials.sh").read_text(encoding="utf-8")

    require("callExec('/bin/sh'" not in frontend, "frontend must not execute a shell")
    require("NETWORK_DEVICES_UCI_SAFE_CMD" not in frontend, "frontend must use the fixed status helper")
    require(
        "uci.set('network_devices', sid, 'password'" not in frontend,
        "frontend must not write secrets to the browser-readable UCI package",
    )
    loaded_uci_configs = set(re.findall(r"""uci\.load\(\s*['"]([^'"]+)['"]""", frontend))
    granted_uci_configs = set(read["uci"])
    require(
        loaded_uci_configs <= granted_uci_configs,
        "frontend UCI reads lack ACL grants: "
        + ", ".join(sorted(loaded_uci_configs - granted_uci_configs)),
    )
    require('CREDENTIALS_PKG="network_devices_credentials"' in mesh, "mesh probe must read the credential vault")
    require("\n\t\tsave)\n" not in mesh, "mesh helper must not expose the retired raw save action")
    require("\n\t\tget)\n" not in credentials, "credential helper must not expose a password read action")

    mapped_files = {
        SRC / "network_devices.js": SDK / "htdocs/luci-static/resources/view/status/network_devices.js",
        SRC / "network_devices_mesh.sh": SDK / "root/usr/libexec/network-devices/mesh_nodes.sh",
        SRC / "network_devices_status.sh": SDK / "root/usr/libexec/network-devices/status.sh",
        SRC / "network_devices_context.sh": SDK / "root/usr/libexec/network-devices/context.sh",
        SRC / "network_devices_credentials.sh": SDK / "root/usr/libexec/network-devices/credentials.sh",
        SRC / "luci-status-network-devices.acl.json": SDK / "root/usr/share/rpcd/acl.d/luci-status-network-devices.json",
    }
    for source, generated in mapped_files.items():
        require(generated.exists(), f"missing SDK export: {generated}")
        require(source.read_bytes() == generated.read_bytes(), f"SDK export differs from source: {generated}")

    print("security contract: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
