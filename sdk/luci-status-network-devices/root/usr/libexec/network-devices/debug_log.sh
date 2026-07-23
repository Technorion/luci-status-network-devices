#!/bin/sh

set -e

LOG_USB_DIR="/mnt/ROUTER-LOGS/network-devices-debug"
LOG_TMP_DIR="/tmp/network-devices-debug"
LOG_NAME="manager.log"
LOG_ROTATED_NAME="manager.log.1"
LOG_MAX_BYTES=524288

choose_log_dir() {
	local dir=""

	if [ -d /mnt/ROUTER-LOGS ] && mkdir -p "$LOG_USB_DIR" 2>/dev/null; then
		dir="$LOG_USB_DIR"
	else
		mkdir -p "$LOG_TMP_DIR"
		dir="$LOG_TMP_DIR"
	fi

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
