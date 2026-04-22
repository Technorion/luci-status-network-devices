#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import io
import tarfile
import time
from pathlib import Path


PACKAGE = "luci-status-network-devices"
DEFAULT_VERSION = "1.0.2-r1"
ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
DIST = ROOT / "dist"

SOURCE_MAP = {
    SRC / "network_devices.js": "www/luci-static/resources/view/status/network_devices.js",
    SRC / "network_devices_mesh.sh": "usr/libexec/network-devices/mesh_nodes.sh",
    SRC / "network_devices_rename.sh": "usr/libexec/network-devices/rename_host.sh",
    SRC / "network_devices_route.sh": "usr/libexec/network-devices/route_device.sh",
    SRC / "network_devices_traffic_history.sh": "usr/libexec/network-devices/traffic_history.sh",
    SRC / "luci-status-network-devices.json": "usr/share/luci/menu.d/luci-status-network-devices.json",
    SRC / "luci-status-network-devices.acl.json": "usr/share/rpcd/acl.d/luci-status-network-devices.json",
}

TEXT_SUFFIXES = {".js", ".json", ".sh"}
EXECUTABLE_SUFFIXES = {".sh"}

CONTROL_TEMPLATE = """Package: {package}
Version: {version}
Architecture: all
Section: luci
Priority: optional
Maintainer: Codex <codex@local>
Depends: luci-base, rpcd, rpcd-mod-file, iwinfo, uclient-fetch
Description: Custom LuCI status page for network devices with mesh and routing helpers
"""

POSTINST = """#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0

mkdir -p /usr/libexec/network-devices
mkdir -p /etc/config
[ -f /etc/config/network_devices ] || touch /etc/config/network_devices

chmod 755 /usr/libexec/network-devices/mesh_nodes.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/rename_host.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/route_device.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/traffic_history.sh 2>/dev/null || true

grep -q '/usr/libexec/network-devices/traffic_history.sh sample' /etc/crontabs/root 2>/dev/null || \
	echo '*/10 * * * * /usr/libexec/network-devices/traffic_history.sh sample >/dev/null 2>&1' >> /etc/crontabs/root
mkdir -p /tmp/lib/network-devices-history/buckets

rm -f /tmp/luci-indexcache
rm -rf /tmp/luci-modulecache 2>/dev/null || true

/etc/init.d/cron restart >/dev/null 2>&1 || true
/etc/init.d/rpcd restart >/dev/null 2>&1 || true
/etc/init.d/uhttpd reload >/dev/null 2>&1 || true

exit 0
"""

CONFFILES = "/etc/config/network_devices\n"
DEFAULT_CONFIG = "# network devices settings\n"


def normalize_bytes(path: Path) -> bytes:
    data = path.read_bytes()
    if path.suffix.lower() in TEXT_SUFFIXES:
        data = data.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
    return data


def tarinfo_for(name: str, data: bytes, mode: int, mtime: int) -> tarfile.TarInfo:
    info = tarfile.TarInfo(name=name)
    info.size = len(data)
    info.mode = mode
    info.mtime = mtime
    info.uid = 0
    info.gid = 0
    info.uname = "root"
    info.gname = "root"
    return info


def dirinfo_for(name: str, mode: int, mtime: int) -> tarfile.TarInfo:
    dirname = name.rstrip("/") + "/"
    info = tarfile.TarInfo(name=dirname)
    info.type = tarfile.DIRTYPE
    info.size = 0
    info.mode = mode
    info.mtime = mtime
    info.uid = 0
    info.gid = 0
    info.uname = "root"
    info.gname = "root"
    return info


def parent_dirs_for(target: str) -> list[str]:
    parts = Path(target).parts[:-1]
    dirs: list[str] = []
    current = []
    for part in parts:
        current.append(part)
        dirs.append("/".join(current))
    return dirs


def build_data_tar(mtime: int) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.GNU_FORMAT) as tf:
        seen_dirs: set[str] = set()
        for source, target in SOURCE_MAP.items():
            for dirname in parent_dirs_for(target):
                if dirname not in seen_dirs:
                    tf.addfile(dirinfo_for(dirname, 0o755, mtime))
                    seen_dirs.add(dirname)
            data = normalize_bytes(source)
            mode = 0o755 if source.suffix.lower() in EXECUTABLE_SUFFIXES else 0o644
            info = tarinfo_for(target, data, mode, mtime)
            tf.addfile(info, io.BytesIO(data))

        for dirname in parent_dirs_for("etc/config/network_devices"):
            if dirname not in seen_dirs:
                tf.addfile(dirinfo_for(dirname, 0o755, mtime))
                seen_dirs.add(dirname)
        config_data = DEFAULT_CONFIG.encode("utf-8")
        config_info = tarinfo_for("etc/config/network_devices", config_data, 0o600, mtime)
        tf.addfile(config_info, io.BytesIO(config_data))
    return buf.getvalue()


def build_control_tar(version: str, mtime: int) -> bytes:
    buf = io.BytesIO()
    control_data = CONTROL_TEMPLATE.format(package=PACKAGE, version=version).encode("utf-8")
    postinst_data = POSTINST.encode("utf-8")
    conffiles_data = CONFFILES.encode("utf-8")

    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.GNU_FORMAT) as tf:
        tf.addfile(tarinfo_for("control", control_data, 0o644, mtime), io.BytesIO(control_data))
        tf.addfile(tarinfo_for("postinst", postinst_data, 0o755, mtime), io.BytesIO(postinst_data))
        tf.addfile(tarinfo_for("conffiles", conffiles_data, 0o644, mtime), io.BytesIO(conffiles_data))
    return buf.getvalue()


def build_outer_ipk(path: Path, members: list[tuple[str, bytes]], mtime: int) -> None:
    with tarfile.open(path, mode="w:gz", format=tarfile.USTAR_FORMAT) as tf:
        for name, data in members:
            info = tarinfo_for(f"./{name}", data, 0o644, mtime)
            tf.addfile(info, io.BytesIO(data))


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description="Build luci-status-network-devices .ipk")
    parser.add_argument("--version", default=DEFAULT_VERSION)
    parser.add_argument("--out-dir", default=str(DIST))
    args = parser.parse_args()

    for source in SOURCE_MAP:
        if not source.exists():
            raise SystemExit(f"Missing source file: {source}")

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    mtime = int(time.time())
    control_tar = build_control_tar(args.version, mtime)
    data_tar = build_data_tar(mtime)

    ipk_path = out_dir / f"{PACKAGE}_{args.version}_all.ipk"
    build_outer_ipk(
        ipk_path,
        [
            ("debian-binary", b"2.0\n"),
            ("data.tar.gz", data_tar),
            ("control.tar.gz", control_tar),
        ],
        mtime,
    )

    sha_path = ipk_path.with_suffix(ipk_path.suffix + ".sha256")
    sha_path.write_text(f"{sha256_file(ipk_path)}  {ipk_path.name}\n", encoding="utf-8")

    print(ipk_path)
    print(sha_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
