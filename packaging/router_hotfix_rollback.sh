#!/bin/sh

set -u

STAGE="${1:-/tmp/network-devices-release-stage}"
BACKUP="${2:-/tmp/network-devices-release-backup}"
FILES_LIST="$STAGE/root/usr/share/network-devices/release.files.sha256"
CONTROL_LIST="$STAGE/root/usr/share/network-devices/release.control.sha256"

[ -d "$BACKUP" ] || exit 0

restore_path() {
	local target="$1"
	local backup="$BACKUP/root$target"

	if [ -f "$backup" ]; then
		mkdir -p "$(dirname "$target")"
		cp -p "$backup" "$target"
	else
		rm -f "$target"
	fi
}

if [ -f "$FILES_LIST" ]; then
	while read -r expected path; do
		[ -n "$expected" ] || continue
		restore_path "$path"
	done < "$FILES_LIST"
fi

if [ -f "$CONTROL_LIST" ]; then
	while read -r expected path; do
		[ -n "$expected" ] || continue
		restore_path "$path"
	done < "$CONTROL_LIST"
fi

for name in network_devices network_devices_credentials; do
	if [ -f "$BACKUP/config/$name" ]; then
		cp -p "$BACKUP/config/$name" "/etc/config/$name"
		chown root:root "/etc/config/$name" 2>/dev/null || true
		chmod 600 "/etc/config/$name"
	fi
done

rm -f /tmp/luci-indexcache 2>/dev/null || true
rm -rf /tmp/luci-modulecache 2>/dev/null || true
logger -t network-devices "release hotfix rolled back"
