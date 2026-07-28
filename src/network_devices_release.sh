#!/bin/sh

set -eu

PACKAGE="luci-status-network-devices"
RELEASE_DIR="/usr/share/network-devices"
MANIFEST="$RELEASE_DIR/release.json"
FILES_LIST="$RELEASE_DIR/release.files.sha256"
CONTROL_LIST="$RELEASE_DIR/release.control.sha256"

json_string() {
	printf '%s' "${1:-}" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

manifest_value() {
	local key="$1"

	jsonfilter -i "$MANIFEST" -e "@.${key}" 2>/dev/null || true
}

file_sha256() {
	local line

	line="$(sha256sum "$1" 2>/dev/null || true)"
	printf '%s\n' "${line%% *}"
}

verify_list() {
	local list="$1"
	local expected path actual

	[ -s "$list" ] || return 1
	while read -r expected path; do
		[ -n "$expected" ] || continue
		[ -n "$path" ] || return 1
		[ -f "$path" ] || return 1
		actual="$(file_sha256 "$path")"
		[ "$actual" = "$expected" ] || return 1
	done < "$list"
}

emit_version() {
	local version

	version="$(manifest_value version)"
	if [ -n "$version" ]; then
		printf '%s\n' "$version"
	else
		opkg list-installed 2>/dev/null | sed -n "s/^${PACKAGE} - //p" | head -n 1
	fi
}

emit_status() {
	local version content_id package_version files_list_hash control_list_hash
	local actual_files_list_hash actual_control_list_hash files_ok control_ok package_matches verified

	version="$(manifest_value version)"
	content_id="$(manifest_value content_id)"
	files_list_hash="$(manifest_value files_list_sha256)"
	control_list_hash="$(manifest_value control_list_sha256)"
	package_version="$(opkg list-installed 2>/dev/null | sed -n "s/^${PACKAGE} - //p" | head -n 1)"
	actual_files_list_hash="$(file_sha256 "$FILES_LIST")"
	actual_control_list_hash="$(file_sha256 "$CONTROL_LIST")"

	files_ok=false
	control_ok=false
	package_matches=false
	verified=false

	[ -n "$files_list_hash" ] && [ "$actual_files_list_hash" = "$files_list_hash" ] && verify_list "$FILES_LIST" && files_ok=true
	[ -n "$control_list_hash" ] && [ "$actual_control_list_hash" = "$control_list_hash" ] && verify_list "$CONTROL_LIST" && control_ok=true
	[ -n "$version" ] && [ "$version" = "$package_version" ] && package_matches=true
	[ "$files_ok" = true ] && [ "$control_ok" = true ] && [ "$package_matches" = true ] && verified=true

	printf '{"ok":true,"version":"%s","package_version":"%s","content_id":"%s","files_verified":%s,"control_verified":%s,"package_matches":%s,"verified":%s}\n' \
		"$(json_string "$version")" \
		"$(json_string "$package_version")" \
		"$(json_string "$content_id")" \
		"$files_ok" \
		"$control_ok" \
		"$package_matches" \
		"$verified"
}

case "${1:-status}" in
	version)
		emit_version
		;;
	status)
		emit_status
		;;
	*)
		printf '{"ok":false,"error":"unknown_action"}\n'
		exit 1
		;;
esac
