#!/bin/sh

set -eu

STAGE="${1:-/tmp/network-devices-release-stage}"
BACKUP="${2:-/tmp/network-devices-release-backup}"
ROLLBACK="${3:-/tmp/network-devices-release-rollback.sh}"
FILES_LIST="$STAGE/root/usr/share/network-devices/release.files.sha256"
CONTROL_LIST="$STAGE/root/usr/share/network-devices/release.control.sha256"

[ -s "$FILES_LIST" ]
[ -s "$CONTROL_LIST" ]

verify_staged_file() {
	local expected="$1"
	local source="$2"
	local actual

	[ -f "$source" ]
	actual="$(sha256sum "$source")"
	actual="${actual%% *}"
	[ "$actual" = "$expected" ]
}

while read -r expected path; do
	[ -n "$expected" ] || continue
	verify_staged_file "$expected" "$STAGE/root$path"
done < "$FILES_LIST"

while read -r expected path; do
	[ -n "$expected" ] || continue
	name="${path##*.}"
	verify_staged_file "$expected" "$STAGE/control/$name"
done < "$CONTROL_LIST"

rm -rf "$BACKUP"
mkdir -m 700 -p "$BACKUP/root" "$BACKUP/config"

backup_path() {
	local target="$1"
	local backup="$BACKUP/root$target"

	[ -f "$target" ] || return 0
	mkdir -p "$(dirname "$backup")"
	cp -p "$target" "$backup"
}

install_path() {
	local source="$1"
	local target="$2"
	local mode="$3"
	local temporary="${target}.release.$$"

	[ -f "$source" ]
	mkdir -p "$(dirname "$target")"
	cp "$source" "$temporary"
	chown root:root "$temporary" 2>/dev/null || true
	chmod "$mode" "$temporary"
	mv -f "$temporary" "$target"
}

while read -r expected path; do
	[ -n "$expected" ] || continue
	backup_path "$path"
done < "$FILES_LIST"

while read -r expected path; do
	[ -n "$expected" ] || continue
	backup_path "$path"
done < "$CONTROL_LIST"

for name in network_devices network_devices_credentials; do
	[ ! -f "/etc/config/$name" ] || cp -p "/etc/config/$name" "$BACKUP/config/$name"
done

ok=0
trap '[ "$ok" = 1 ] || "$ROLLBACK" "$STAGE" "$BACKUP"' EXIT

while read -r expected path; do
	[ -n "$expected" ] || continue
	mode=644
	case "$path" in
		/etc/init.d/*|/usr/libexec/network-devices/*.sh)
			mode=755
			;;
	esac
	install_path "$STAGE/root$path" "$path" "$mode"
done < "$FILES_LIST"

while read -r expected path; do
	[ -n "$expected" ] || continue
	name="${path##*.}"
	install_path "$STAGE/control/$name" "$path" 755
done < "$CONTROL_LIST"

install_path "$STAGE/root/usr/share/network-devices/release.json" /usr/share/network-devices/release.json 644
install_path "$STAGE/root/usr/share/network-devices/release.files.sha256" /usr/share/network-devices/release.files.sha256 644
install_path "$STAGE/root/usr/share/network-devices/release.control.sha256" /usr/share/network-devices/release.control.sha256 644

rm -f /tmp/luci-indexcache 2>/dev/null || true
rm -rf /tmp/luci-modulecache 2>/dev/null || true

ok=1
trap - EXIT
logger -t network-devices "release hotfix applied"
