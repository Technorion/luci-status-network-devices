#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import io
import sys
import tarfile
import time
from pathlib import Path

from export_sdk_package import main as export_sdk_package


PACKAGE = "luci-status-network-devices"
DEFAULT_VERSION = "1.0.4-r34"
REPO_ROOT = Path(__file__).resolve().parents[1]
DIST = REPO_ROOT / "dist"
SDK_DIR = REPO_ROOT / "sdk" / "luci-status-network-devices"
TEXT_SUFFIXES = {".js", ".json", ".sh", ".po", ".lua", ".init", ".svg"}
EXECUTABLE_SUFFIXES = {".sh", ".init"}

POSTINST = """#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0

OPTIONAL_DEPS_LOG="/tmp/network_devices_optional_deps.log"
CONFIG_FILE="/etc/config/network_devices"
CONFIG_PRESERVE="/etc/config/network_devices-opkg.preserve"

mkdir -p /usr/libexec/network-devices
mkdir -p /etc/config

if ! grep -q "config device_hint" "$CONFIG_FILE" 2>/dev/null; then
	for candidate in "$CONFIG_PRESERVE" /etc/config/network_devices-opkg.backup /etc/config/network_devices.bak-*; do
		[ -f "$candidate" ] || continue
		grep -q "config device_hint" "$candidate" 2>/dev/null || continue
		cp "$candidate" "$CONFIG_FILE"
		logger -t network-devices "restored network_devices config from $candidate"
		break
	done
fi

[ -f "$CONFIG_FILE" ] || touch "$CONFIG_FILE"

cleanup_obsolete_via_labels() {
	local sid label label_key keep mesh_sid mesh_name removed

	removed=0
	for sid in $(uci -q show network_devices | sed -n 's/^network_devices\\.\\([^.]*\\)=device_hint$/\\1/p'); do
		label="$(uci -q get "network_devices.${sid}.via_label" 2>/dev/null || true)"
		[ -n "$label" ] || continue

		label_key="$(printf '%s' "$label" | tr '[:upper:]' '[:lower:]')"
		case "$label_key" in
			repeater|mesh|downstream)
				continue
			;;
		esac

		keep=0
		for mesh_sid in $(uci -q show network_devices | sed -n 's/^network_devices\\.\\([^.]*\\)=mesh_node$/\\1/p'); do
			mesh_name="$(uci -q get "network_devices.${mesh_sid}.name" 2>/dev/null || true)"
			[ -n "$mesh_name" ] || continue
			[ "$label" = "$mesh_name" ] && {
				keep=1
				break
			}
		done

		[ "$keep" = "1" ] && continue
		uci -q delete "network_devices.${sid}.via_label" 2>/dev/null || true
		removed=$((removed + 1))
	done

	if [ "$removed" -gt 0 ]; then
		uci -q commit network_devices
		logger -t network-devices "removed obsolete saved via_label entries: $removed"
	fi
}

install_traffic_history_cron() {
	local tmp

	mkdir -p /etc/crontabs
	[ -f /etc/crontabs/root ] || touch /etc/crontabs/root

	tmp="/tmp/network_devices_cron.$$"
	grep -v '/usr/libexec/network-devices/traffic_history.sh sample' /etc/crontabs/root > "$tmp" 2>/dev/null || true
	cat "$tmp" > /etc/crontabs/root 2>/dev/null || true
	rm -f "$tmp"

	echo '*/10 * * * * /usr/libexec/network-devices/traffic_history.sh sample >/dev/null 2>&1 # luci-status-network-devices traffic history' >> /etc/crontabs/root
}

cleanup_obsolete_via_labels

chmod 755 /usr/libexec/network-devices/mesh_nodes.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/rename_host.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/route_device.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/priority_device.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/traffic_history.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/access_control.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/debug_log.sh 2>/dev/null || true
chmod 755 /usr/libexec/network-devices/asic_discovery.sh 2>/dev/null || true
chmod 755 /etc/init.d/network_devices_priority_sync 2>/dev/null || true

install_traffic_history_cron
mkdir -p /tmp/lib/network-devices-history/buckets

rm -f /tmp/luci-indexcache
rm -rf /tmp/luci-modulecache 2>/dev/null || true
rm -f /tmp/network_devices_mesh/probe_cache.json /tmp/network_devices_mesh/probe_cache.json.* 2>/dev/null || true

if [ ! -x /usr/sbin/qosify ]; then
	{
		echo "network-devices: optional runtime package qosify is not installed"
		echo "network-devices: traffic priority controls stay disabled until qosify is installed from a working feed"
		date
	} > "$OPTIONAL_DEPS_LOG"
	logger -t network-devices "optional qosify package is missing; traffic priority disabled"
fi

/etc/init.d/cron restart >/dev/null 2>&1 || true
/etc/init.d/network_devices_priority_sync enable >/dev/null 2>&1 || true
/etc/init.d/network_devices_priority_sync reload >/dev/null 2>&1 || true
logger -t network-devices "postinst completed without forced rpcd/uhttpd restart"

exit 0
"""

PRERM = """#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0

if [ -x /usr/libexec/network-devices/priority_device.sh ]; then
	/usr/libexec/network-devices/priority_device.sh cleanup >/dev/null 2>&1 || true
fi

if [ -x /etc/init.d/network_devices_priority_sync ]; then
	/etc/init.d/network_devices_priority_sync disable >/dev/null 2>&1 || true
	/etc/init.d/network_devices_priority_sync stop >/dev/null 2>&1 || true
fi

exit 0
"""

POSTRM = """#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0

remove_traffic_history_cron() {
	local tmp

	[ -f /etc/crontabs/root ] || return 0
	tmp="/tmp/network_devices_cron_rm.$$"
	grep -v '/usr/libexec/network-devices/traffic_history.sh sample' /etc/crontabs/root > "$tmp" 2>/dev/null || true
	cat "$tmp" > /etc/crontabs/root 2>/dev/null || true
	rm -f "$tmp"
}

set_or_delete_option() {
	local pkg="$1"
	local section="$2"
	local option="$3"
	local value="$4"

	if [ "$value" = "__unset__" ] || [ -z "$value" ]; then
		uci -q delete "${pkg}.${section}.${option}" 2>/dev/null || true
	else
		uci -q set "${pkg}.${section}.${option}=${value}" 2>/dev/null || true
	fi
}

restore_priority_state_fallback() {
	local state_section qsection created section

	if [ "$(uci -q get network_devices.state.firewall_saved 2>/dev/null || true)" = "1" ]; then
		set_or_delete_option firewall "@defaults[0]" flow_offloading "$(uci -q get network_devices.state.firewall_flow_offloading 2>/dev/null || true)"
		set_or_delete_option firewall "@defaults[0]" flow_offloading_hw "$(uci -q get network_devices.state.firewall_flow_offloading_hw 2>/dev/null || true)"
		uci -q commit firewall 2>/dev/null || true
	fi

	for state_section in $(uci -q show network_devices 2>/dev/null | sed -n 's/^network_devices\\.\\([^.=]*\\)=state_iface$/\\1/p'); do
		qsection="$(uci -q get "network_devices.${state_section}.qosify_section" 2>/dev/null || true)"
		created="$(uci -q get "network_devices.${state_section}.qosify_section_created" 2>/dev/null || true)"
		[ -n "$qsection" ] || continue

		if [ "$created" = "1" ]; then
			uci -q delete "qosify.${qsection}" 2>/dev/null || true
		else
			set_or_delete_option qosify "$qsection" disabled "$(uci -q get "network_devices.${state_section}.qosify_disabled" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" bandwidth_up "$(uci -q get "network_devices.${state_section}.qosify_bandwidth_up" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" bandwidth_down "$(uci -q get "network_devices.${state_section}.qosify_bandwidth_down" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" ingress "$(uci -q get "network_devices.${state_section}.qosify_ingress" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" egress "$(uci -q get "network_devices.${state_section}.qosify_egress" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" mode "$(uci -q get "network_devices.${state_section}.qosify_mode" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" nat "$(uci -q get "network_devices.${state_section}.qosify_nat" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" host_isolate "$(uci -q get "network_devices.${state_section}.qosify_host_isolate" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" autorate_ingress "$(uci -q get "network_devices.${state_section}.qosify_autorate_ingress" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" overhead_type "$(uci -q get "network_devices.${state_section}.qosify_overhead_type" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" ingress_options "$(uci -q get "network_devices.${state_section}.qosify_ingress_options" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" egress_options "$(uci -q get "network_devices.${state_section}.qosify_egress_options" 2>/dev/null || true)"
			set_or_delete_option qosify "$qsection" options "$(uci -q get "network_devices.${state_section}.qosify_options" 2>/dev/null || true)"
		fi
	done

	rm -f /etc/qosify/99-network-devices-priority.conf 2>/dev/null || true
	uci -q delete qosify.network_devices_high 2>/dev/null || true
	uci -q delete qosify.network_devices_very_high 2>/dev/null || true
	for section in $(uci -q show qosify 2>/dev/null | sed -n 's/^qosify\\.\\(network_devices_qos[^.=]*\\)=interface$/\\1/p'); do
		uci -q delete "qosify.${section}" 2>/dev/null || true
	done
	uci -q commit qosify 2>/dev/null || true
}

cleanup_zeroblock_priority_runtime() {
	local summary changed

	nft delete table inet network_devices_priority >/dev/null 2>&1 || true
	if [ -f /usr/libexec/network-devices/priority_zeroblock.lua ] && [ -f /tmp/zeroblock/sing-box.d/30-outbounds.json ] && [ -f /tmp/zeroblock/sing-box.d/40-route.json ]; then
		summary="$(
			NDP_HIGH_IPS="" \\
			NDP_VERY_HIGH_IPS="" \\
			lua /usr/libexec/network-devices/priority_zeroblock.lua 2>/dev/null || true
		)"
		changed="$(printf '%s' "$summary" | jsonfilter -e '@.changed' 2>/dev/null || printf 'false')"
		if [ "$changed" = "true" ]; then
			pid="$(pidof sing-box 2>/dev/null || true)"
			[ -n "$pid" ] && kill -HUP $pid >/dev/null 2>&1 || true
		fi
	fi
}

remove_traffic_history_cron
restore_priority_state_fallback
cleanup_zeroblock_priority_runtime

rm -rf /usr/libexec/network-devices 2>/dev/null || true
rm -f /etc/init.d/network_devices_priority_sync /etc/rc.d/*network_devices_priority_sync 2>/dev/null || true
rm -f /www/luci-static/resources/view/status/network_devices.js 2>/dev/null || true
rm -f /www/luci-static/resources/icons/tailscale.svg 2>/dev/null || true
rm -f /usr/share/luci/menu.d/luci-status-network-devices.json 2>/dev/null || true
rm -f /usr/share/rpcd/acl.d/luci-status-network-devices.json /usr/share/rpcd/acl.d/luci-status-network-devices.acl.json 2>/dev/null || true
rm -f /usr/lib/lua/luci/i18n/network-devices.ru.lmo 2>/dev/null || true
rm -f /etc/config/network_devices /etc/config/network_devices-opkg.preserve /etc/config/network_devices-opkg.backup /etc/config/network_devices.bak-* 2>/dev/null || true

rm -f /tmp/network_devices_optional_deps.log 2>/dev/null || true
rm -rf /tmp/network_devices_mesh /tmp/lib/network-devices-history /tmp/network-devices-debug 2>/dev/null || true
rm -rf /mnt/ROUTER-LOGS/network-devices-history /mnt/ROUTER-LOGS/network-devices-debug 2>/dev/null || true
rm -rf /mnt/OPKG/network-devices-history /mnt/OPKG/network-devices-debug 2>/dev/null || true

rm -f /tmp/luci-indexcache 2>/dev/null || true
rm -rf /tmp/luci-modulecache 2>/dev/null || true

/etc/init.d/cron restart >/dev/null 2>&1 || true
/etc/init.d/qosify reload >/dev/null 2>&1 || /etc/init.d/qosify restart >/dev/null 2>&1 || true
/etc/init.d/firewall reload >/dev/null 2>&1 || true
logger -t network-devices "postrm cleanup completed"

exit 0
"""

PREINST = """#!/bin/sh
[ -n "$IPKG_INSTROOT" ] && exit 0

mkdir -p /etc/config
CONFIG_FILE="/etc/config/network_devices"
CONFIG_PRESERVE="/etc/config/network_devices-opkg.preserve"

if [ -s "$CONFIG_FILE" ] && grep -q "config device_hint" "$CONFIG_FILE" 2>/dev/null; then
	cp "$CONFIG_FILE" "$CONFIG_PRESERVE" 2>/dev/null || true
fi

if [ ! -f "$CONFIG_FILE" ]; then
	printf '# network devices settings\n' > "$CONFIG_FILE"
fi

exit 0
"""

CONTROL_TEMPLATE = """Package: {package}
Version: {version}
Architecture: all
Section: luci
Priority: optional
Maintainer: Technorion <local@technorion>
Depends: luci-base, rpcd, rpcd-mod-file, iwinfo, uclient-fetch, lua
Description: LuCI device manager status page with routing, mesh and traffic helpers
"""

CONFFILES = ""


def load_po2lmo():
    search_roots = [
        REPO_ROOT / "tmp" / "pydeps",
        REPO_ROOT.parent / "tmp" / "pydeps",
        REPO_ROOT.parent.parent / "tmp" / "pydeps",
    ]

    for local_pydeps in search_roots:
        if local_pydeps.exists() and str(local_pydeps) not in sys.path:
            sys.path.insert(0, str(local_pydeps))

    spec = importlib.util.find_spec("po2lmo")
    if spec is None:
        raise SystemExit(
            "Missing Python dependency 'po2lmo'. Install it with: python -m pip install po2lmo"
        )

    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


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
    current: list[str] = []
    for part in parts:
        current.append(part)
        dirs.append("/".join(current))
    return dirs


def compile_lmo(po_path: Path, lmo_path: Path) -> None:
    po2lmo = load_po2lmo()
    entries = po2lmo.parse_po_file(str(po_path))
    lmo_path.parent.mkdir(parents=True, exist_ok=True)
    po2lmo.write_lmo_file(entries, str(lmo_path))


def build_data_files(staging_dir: Path) -> dict[str, Path]:
    export_sdk_package()

    po_path = SDK_DIR / "files" / "luci" / "i18n" / "network-devices.ru.po"
    lmo_path = staging_dir / "usr" / "lib" / "lua" / "luci" / "i18n" / "network-devices.ru.lmo"
    compile_lmo(po_path, lmo_path)

    return {
        "www/luci-static/resources/view/status/network_devices.js": SDK_DIR / "htdocs" / "luci-static" / "resources" / "view" / "status" / "network_devices.js",
        "www/luci-static/resources/icons/tailscale.svg": SDK_DIR / "htdocs" / "luci-static" / "resources" / "icons" / "tailscale.svg",
        "usr/libexec/network-devices/mesh_nodes.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "mesh_nodes.sh",
        "usr/libexec/network-devices/rename_host.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "rename_host.sh",
        "usr/libexec/network-devices/route_device.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "route_device.sh",
        "usr/libexec/network-devices/priority_device.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "priority_device.sh",
        "usr/libexec/network-devices/priority_zeroblock.lua": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "priority_zeroblock.lua",
        "usr/libexec/network-devices/traffic_history.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "traffic_history.sh",
        "usr/libexec/network-devices/access_control.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "access_control.sh",
        "usr/libexec/network-devices/debug_log.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "debug_log.sh",
        "usr/libexec/network-devices/asic_discovery.sh": SDK_DIR / "root" / "usr" / "libexec" / "network-devices" / "asic_discovery.sh",
        "etc/init.d/network_devices_priority_sync": SDK_DIR / "root" / "etc" / "init.d" / "network_devices_priority_sync",
        "usr/share/luci/menu.d/luci-status-network-devices.json": SDK_DIR / "root" / "usr" / "share" / "luci" / "menu.d" / "luci-status-network-devices.json",
        "usr/share/rpcd/acl.d/luci-status-network-devices.json": SDK_DIR / "root" / "usr" / "share" / "rpcd" / "acl.d" / "luci-status-network-devices.json",
        "usr/lib/lua/luci/i18n/network-devices.ru.lmo": lmo_path,
    }


def build_data_tar(files: dict[str, Path], mtime: int) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.GNU_FORMAT) as tf:
        seen_dirs: set[str] = set()
        for target, source in files.items():
            if not source.exists():
                raise SystemExit(f"Missing source file: {source}")
            for dirname in parent_dirs_for(target):
                if dirname not in seen_dirs:
                    tf.addfile(dirinfo_for(dirname, 0o755, mtime))
                    seen_dirs.add(dirname)
            data = normalize_bytes(source)
            mode = 0o755 if source.suffix.lower() in EXECUTABLE_SUFFIXES or target.startswith("etc/init.d/") else 0o644
            tf.addfile(tarinfo_for(target, data, mode, mtime), io.BytesIO(data))
    return buf.getvalue()


def build_control_tar(version: str, mtime: int) -> bytes:
    buf = io.BytesIO()
    control_data = CONTROL_TEMPLATE.format(package=PACKAGE, version=version).encode("utf-8")
    preinst_data = PREINST.encode("utf-8")
    postinst_data = POSTINST.encode("utf-8")
    prerm_data = PRERM.encode("utf-8")
    postrm_data = POSTRM.encode("utf-8")
    conffiles_data = CONFFILES.encode("utf-8")

    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.GNU_FORMAT) as tf:
        tf.addfile(tarinfo_for("control", control_data, 0o644, mtime), io.BytesIO(control_data))
        tf.addfile(tarinfo_for("preinst", preinst_data, 0o755, mtime), io.BytesIO(preinst_data))
        tf.addfile(tarinfo_for("postinst", postinst_data, 0o755, mtime), io.BytesIO(postinst_data))
        tf.addfile(tarinfo_for("prerm", prerm_data, 0o755, mtime), io.BytesIO(prerm_data))
        tf.addfile(tarinfo_for("postrm", postrm_data, 0o755, mtime), io.BytesIO(postrm_data))
        if conffiles_data:
            tf.addfile(tarinfo_for("conffiles", conffiles_data, 0o644, mtime), io.BytesIO(conffiles_data))
    return buf.getvalue()


def build_outer_ipk(path: Path, members: list[tuple[str, bytes]], mtime: int) -> None:
    with tarfile.open(path, mode="w:gz", format=tarfile.USTAR_FORMAT) as tf:
        for name, data in members:
            tf.addfile(tarinfo_for(f"./{name}", data, 0o644, mtime), io.BytesIO(data))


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
    parser = argparse.ArgumentParser(description="Build luci-status-network-devices .ipk from SDK layout")
    parser.add_argument("--version", default=DEFAULT_VERSION)
    parser.add_argument("--out-dir", default=str(DIST))
    args = parser.parse_args()

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    staging_dir = REPO_ROOT / "tmp" / "ipk_build"
    staging_dir.mkdir(parents=True, exist_ok=True)

    mtime = int(time.time())
    files = build_data_files(staging_dir)
    control_tar = build_control_tar(args.version, mtime)
    data_tar = build_data_tar(files, mtime)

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
