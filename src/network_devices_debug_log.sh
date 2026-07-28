#!/bin/sh

set -e

LOG_CONFIGURED_DIR="${NETWORK_DEVICES_DEBUG_LOG_DIR:-}"
LOG_PRIMARY_DIR="${NETWORK_DEVICES_DEBUG_PRIMARY_DIR:-/mnt/ROUTER-LOGS/network-devices-debug}"
LOG_TMP_DIR="${NETWORK_DEVICES_DEBUG_TMP_DIR:-/tmp/network-devices-debug}"
MOUNTS_FILE="${NETWORK_DEVICES_MOUNTS_FILE:-/proc/mounts}"
MOUNT_PATTERN="${NETWORK_DEVICES_DEBUG_MOUNT_PATTERN:-^/(mnt|media)(/|$)}"
MIGRATION_LOCK="${NETWORK_DEVICES_DEBUG_MIGRATION_LOCK:-/tmp/network-devices-debug-migrate.lock}"
PATH_STATE_FILE="${NETWORK_DEVICES_DEBUG_PATH_STATE:-/tmp/network-devices-debug.path}"
PERSISTENT_SUBDIR="router-logs/network-devices-debug"
LOG_NAME="manager.log"
LOG_ROTATED_NAME="manager.log.1"
LOG_MAX_BYTES=524288

ensure_writable_dir() {
	local dir="$1"
	local probe

	[ -n "$dir" ] || return 1
	mkdir -p "$dir" 2>/dev/null || return 1
	chmod 700 "$dir" 2>/dev/null || true
	probe="$dir/.write-test.$$"
	: > "$probe" 2>/dev/null || return 1
	rm -f "$probe"
	return 0
}

find_persistent_log_dir() {
	local mountpoint candidate

	[ -r "$MOUNTS_FILE" ] || return 1

	awk -v mount_pattern="$MOUNT_PATTERN" '
		$2 ~ mount_pattern &&
		$4 ~ /(^|,)rw(,|$)/ &&
		$3 !~ /^(tmpfs|devtmpfs|ramfs|overlay|overlayfs|squashfs|proc|sysfs|cgroup|cgroup2|debugfs|bpffs|pstore|devpts)$/ {
			print $2
		}
	' "$MOUNTS_FILE" 2>/dev/null | while IFS= read -r mountpoint; do
		[ -n "$mountpoint" ] || continue
		candidate="$mountpoint/$PERSISTENT_SUBDIR"
		if ensure_writable_dir "$candidate"; then
			printf '%s\n' "$candidate"
			break
		fi
	done
}

migrate_tmp_logs() {
	local target="$1"
	local name source destination

	[ "$target" != "$LOG_TMP_DIR" ] || return 0
	[ -d "$LOG_TMP_DIR" ] || return 0
	mkdir "$MIGRATION_LOCK" 2>/dev/null || return 0

	for name in "$LOG_ROTATED_NAME" "$LOG_NAME"; do
		source="$LOG_TMP_DIR/$name"
		destination="$target/$name"
		[ -s "$source" ] || continue

		if [ -s "$destination" ]; then
			cat "$source" >> "$destination"
		else
			cp "$source" "$destination"
		fi
		chmod 600 "$destination" 2>/dev/null || true
		rm -f "$source"
	done

	rmdir "$MIGRATION_LOCK" 2>/dev/null || true
}

record_log_dir() {
	local dir="$1"
	local temporary="${PATH_STATE_FILE}.new.$$"

	printf '%s\n' "$dir" > "$temporary"
	chmod 600 "$temporary" 2>/dev/null || true
	mv "$temporary" "$PATH_STATE_FILE"
}

choose_log_dir() {
	local dir=""
	local primary_parent

	if [ -n "$LOG_CONFIGURED_DIR" ] && ensure_writable_dir "$LOG_CONFIGURED_DIR"; then
		dir="$LOG_CONFIGURED_DIR"
	fi

	if [ -z "$dir" ]; then
		primary_parent="${LOG_PRIMARY_DIR%/*}"
		if [ -d "$primary_parent" ] && ensure_writable_dir "$LOG_PRIMARY_DIR"; then
			dir="$LOG_PRIMARY_DIR"
		fi
	fi

	if [ -z "$dir" ]; then
		dir="$(find_persistent_log_dir || true)"
	fi

	if [ -z "$dir" ]; then
		ensure_writable_dir "$LOG_TMP_DIR"
		dir="$LOG_TMP_DIR"
	fi

	migrate_tmp_logs "$dir"
	record_log_dir "$dir"
	printf '%s\n' "$dir"
}

log_file() {
	local dir

	dir="$(choose_log_dir)"
	printf '%s/%s\n' "$dir" "$LOG_NAME"
}

rotated_file() {
	local dir

	dir="$(choose_log_dir)"
	printf '%s/%s\n' "$dir" "$LOG_ROTATED_NAME"
}

rotate_if_needed() {
	local file rotated size

	file="$(log_file)"
	rotated="$(rotated_file)"

	[ -f "$file" ] || return 0
	size="$(wc -c < "$file" 2>/dev/null || printf '0')"
	[ "${size:-0}" -lt "$LOG_MAX_BYTES" ] && return 0

	rm -f "$rotated"
	mv "$file" "$rotated"
}

json_escape() {
	lua - "$1" <<'LUA'
local s = arg[1] or ""
s = s:gsub("\\", "\\\\")
s = s:gsub('"', '\\"')
s = s:gsub("\r", "\\r")
s = s:gsub("\n", "\\n")
s = s:gsub("\t", "\\t")
io.write(s)
LUA
}

append_log() {
	local level="${1:-INFO}"
	local category="${2:-general}"
	shift 2 || true
	local message="$*"
	local file now

	file="$(log_file)"
	rotate_if_needed
	now="$(date '+%Y-%m-%d %H:%M:%S')"
	printf '%s [%s] [%s] %s\n' "$now" "$level" "$category" "$message" >> "$file"
	chmod 600 "$file" 2>/dev/null || true
}

read_log() {
	local lines="${1:-400}"
	local file rotated content path size

	file="$(log_file)"
	rotated="$(rotated_file)"
	path="$file"
	size="0"

	if ! printf '%s' "$lines" | grep -Eq '^[0-9]+$'; then
		lines=400
	fi

	if [ -f "$rotated" ] && [ -f "$file" ]; then
		content="$(
			{
				tail -n "$lines" "$rotated" 2>/dev/null || true
				tail -n "$lines" "$file" 2>/dev/null || true
			} | tail -n "$lines"
		)"
	elif [ -f "$file" ]; then
		content="$(tail -n "$lines" "$file" 2>/dev/null || true)"
	elif [ -f "$rotated" ]; then
		content="$(tail -n "$lines" "$rotated" 2>/dev/null || true)"
		path="$rotated"
	else
		content=""
	fi

	if [ -f "$file" ]; then
		size="$(wc -c < "$file" 2>/dev/null || printf '0')"
	elif [ -f "$rotated" ]; then
		size="$(wc -c < "$rotated" 2>/dev/null || printf '0')"
	fi

	printf '{'
	printf '"ok":true,'
	printf '"path":"%s",' "$(json_escape "$path")"
	printf '"size":%s,' "${size:-0}"
	printf '"lines":%s,' "$lines"
	printf '"content":"%s"' "$(json_escape "$content")"
	printf '}\n'
}

clear_log() {
	local file rotated

	file="$(log_file)"
	rotated="$(rotated_file)"
	rm -f "$file" "$rotated"
	append_log "INFO" "log" "debug log cleared"
	printf '{"ok":true}\n'
}

show_path() {
	printf '{"ok":true,"path":"%s"}\n' "$(json_escape "$(log_file)")"
}

cmd="${1:-read}"

case "$cmd" in
	append)
		shift || true
		level="${1:-INFO}"
		category="${2:-general}"
		shift 2 || true
		append_log "$level" "$category" "$@"
		printf '{"ok":true}\n'
	;;
	read)
		read_log "${2:-400}"
	;;
	clear)
		clear_log
	;;
	path)
		show_path
	;;
	*)
		printf '{"ok":false,"error":"unknown_command"}\n'
		exit 1
	;;
esac
