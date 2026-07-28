#!/bin/sh

set -e
umask 077

JSHN_HELPER="${NETWORK_DEVICES_JSHN_HELPER:-/usr/share/libubox/jshn.sh}"
. "$JSHN_HELPER"

CONTEXT_HELPER="${NETWORK_DEVICES_CONTEXT_HELPER:-/usr/libexec/network-devices/context.sh}"
. "$CONTEXT_HELPER"

CACHE_DIR="${NETWORK_DEVICES_ASIC_CACHE_DIR:-/tmp/network_devices_asic}"
CACHE_FILE="$CACHE_DIR/discovery.json"
CACHE_TIMESTAMP="$CACHE_DIR/discovery.generated_at"
CACHE_LOCK="$CACHE_DIR/discovery.lock"
CACHE_TTL="${NETWORK_DEVICES_ASIC_CACHE_TTL:-300}"
CACHE_LOCK_TIMEOUT="${NETWORK_DEVICES_ASIC_LOCK_TIMEOUT:-120}"
SCAN_TMP_ROOT="${NETWORK_DEVICES_ASIC_SCAN_TMP_ROOT:-/tmp}"

cache_number() {
	local value="${1:-}"
	local fallback="${2:-0}"

	case "$value" in
		''|*[!0-9]*) printf '%s\n' "$fallback" ;;
		*) printf '%s\n' "$value" ;;
	esac
}

cache_is_fresh() {
	local file="${1:-}"
	local timestamp_file="${2:-}"
	local ttl now generated_at age

	ttl="$(cache_number "${3:-}" 300)"
	[ -f "$file" ] || return 1
	[ -f "$timestamp_file" ] || return 1
	generated_at="$(cat "$timestamp_file" 2>/dev/null || printf '0')"
	generated_at="$(cache_number "$generated_at" 0)"
	now="$(date +%s)"
	age=$((now - generated_at))
	[ "$age" -ge 0 ] && [ "$age" -lt "$ttl" ]
}

cache_lock_is_stale() {
	local lock="${1:-}"
	local timeout now started_at age

	timeout="$(cache_number "${2:-}" 120)"
	[ -d "$lock" ] || return 1
	started_at="$(cat "$lock/started_at" 2>/dev/null || printf '0')"
	started_at="$(cache_number "$started_at" 0)"
	now="$(date +%s)"
	age=$((now - started_at))
	[ "$age" -lt 0 ] || [ "$age" -ge "$timeout" ]
}

http_get() {
	local url="${1:-}"

	[ -n "$url" ] || return 0
	if command -v curl >/dev/null 2>&1; then
		curl -fsS --connect-timeout 1 --max-time 2 "$url" 2>/dev/null || true
	elif command -v uclient-fetch >/dev/null 2>&1; then
		uclient-fetch -q -T 2 -O - "$url" 2>/dev/null || true
	elif command -v wget >/dev/null 2>&1; then
		wget -q -T 2 -O - "$url" 2>/dev/null || true
	fi
}

http_headers() {
	local url="${1:-}"

	[ -n "$url" ] || return 0
	if command -v curl >/dev/null 2>&1; then
		curl -sS -I --connect-timeout 1 --max-time 2 "$url" 2>/dev/null || true
	elif command -v uclient-fetch >/dev/null 2>&1; then
		uclient-fetch -S -q -T 2 -O - "$url" 2>&1 >/dev/null || true
	elif command -v wget >/dev/null 2>&1; then
		wget -S -q -T 2 -O /dev/null "$url" 2>&1 || true
	fi
}

http_digest_get_default() {
	local url="${1:-}"
	local credentials="${ASIC_DISCOVERY_ANTMINER_CREDENTIALS:-root:root}"

	[ -n "$url" ] || return 0
	command -v curl >/dev/null 2>&1 || return 0
	curl --digest -u "$credentials" -fsS --connect-timeout 1 --max-time 3 "$url" 2>/dev/null || true
}

json_get() {
	local body="${1:-}"
	local expr="${2:-}"

	[ -n "$body" ] || return 0
	[ -n "$expr" ] || return 0
	if command -v jsonfilter >/dev/null 2>&1; then
		jsonfilter -q -s "$body" -e "$expr" 2>/dev/null || true
	fi
}

first_model_token() {
	printf '%s' "${1:-}" | tr '\r\n' '  ' | grep -Eoi 'Antminer[[:space:]_-]*[A-Z]{1,3}[0-9][A-Z0-9.+_-]*|[A-Z]{1,3}[0-9][0-9A-Z0-9.+_-]*' | head -n 1 | sed 's/^[Aa]nt[Mm]iner[[:space:]_-]*//'
}

antminer_name() {
	local value model

	value="$(printf '%s' "$*" | tr '\r\n' '  ')"
	model="$(first_model_token "$value" | tr '[:lower:]' '[:upper:]')"

	if [ -n "$model" ]; then
		printf 'Antminer %s\n' "$model"
		return 0
	fi

	printf '%s' "$value" | grep -qi 'antminer' && {
		printf 'Antminer\n'
		return 0
	}

	return 1
}

mac_for_ip() {
	local ip="${1:-}"

	[ -n "$ip" ] || return 0
	{
		nd_neighbor_lines
	} | awk -v target="$ip" '
		$1 == target {
			for (i = 1; i <= NF; i++) {
				if ($i == "lladdr" && (i + 1) <= NF) {
					print tolower($(i + 1));
					exit;
				}
			}
		}
	'
	awk -v target="$ip" '$3 == target { print tolower($2); exit }' /tmp/dhcp.leases 2>/dev/null || true
}

candidate_ips() {
	{
		nd_neighbor_lines | awk '/^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/ && / lladdr / { print $1 }'
		awk '{ print $3 }' /tmp/dhcp.leases 2>/dev/null || true
	} | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | grep -Ev '^(0|127|169)\.' | sort -u
}

emit_device_line() {
	local ip="${1:-}"
	local mac="${2:-}"
	local name="${3:-Antminer}"
	local model="${4:-}"
	local source="${5:-unknown}"
	local confidence="${6:-50}"
	local firmware="${7:-}"

	printf '%s|%s|%s|%s|%s|%s|%s\n' "$ip" "$mac" "$name" "$model" "$source" "$confidence" "$firmware"
}

emit_device_json() {
	local ip="${1:-}"
	local mac="${2:-}"
	local name="${3:-Antminer}"
	local model="${4:-}"
	local source="${5:-unknown}"
	local confidence="${6:-50}"
	local firmware="${7:-}"

	json_add_object ""
	json_add_string ip "$ip"
	[ -n "$mac" ] && json_add_string mac "$mac"
	json_add_string vendor "Antminer"
	json_add_string name "$name"
	json_add_boolean wired_only 1
	[ -n "$model" ] && json_add_string model "$model"
	[ -n "$firmware" ] && json_add_string firmware "$firmware"
	json_add_string source "$source"
	json_add_int confidence "$confidence"
	json_close_object
}

probe_api_info() {
	local ip="${1:-}"
	local mac="${2:-}"
	local body miner model fw_name fw_version name firmware

	body="$(http_get "http://${ip}/api/v1/info")"
	[ -n "$body" ] || return 1
	miner="$(json_get "$body" '@.miner')"
	model="$(json_get "$body" '@.model')"
	fw_name="$(json_get "$body" '@.fw_name')"
	fw_version="$(json_get "$body" '@.fw_version')"
	name="$(antminer_name "$miner $model" 2>/dev/null || true)"
	[ -n "$name" ] || return 1

	firmware="$(printf '%s %s' "$fw_name" "$fw_version" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
	emit_device_line "$ip" "$mac" "$name" "$model" "anthillos-api" 95 "$firmware"
	return 0
}

probe_api_summary() {
	local ip="${1:-}"
	local mac="${2:-}"
	local body miner_type name

	body="$(http_get "http://${ip}/api/v1/summary")"
	[ -n "$body" ] || return 1
	miner_type="$(json_get "$body" '@.miner.miner_type')"
	name="$(antminer_name "$miner_type" 2>/dev/null || true)"
	[ -n "$name" ] || return 1

	emit_device_line "$ip" "$mac" "$name" "" "anthillos-summary" 90 ""
	return 0
}

probe_antminer_realm() {
	local ip="${1:-}"
	local mac="${2:-}"
	local headers

	headers="$(http_headers "http://${ip}/")"
	printf '%s' "$headers" | grep -qi 'realm="antMiner Configuration"' || return 1
	emit_device_line "$ip" "$mac" "Antminer" "" "antminer-http-realm" 60 ""
	return 0
}

probe_antminer_digest_info() {
	local ip="${1:-}"
	local mac="${2:-}"
	local headers body miner_type stats_type name model

	headers="$(http_headers "http://${ip}/")"
	printf '%s' "$headers" | grep -qi 'realm="antMiner Configuration"' || return 1

	body="$(http_digest_get_default "http://${ip}/cgi-bin/get_system_info.cgi")"
	miner_type="$(json_get "$body" '@.minertype')"

	if [ -z "$miner_type" ]; then
		body="$(http_digest_get_default "http://${ip}/cgi-bin/stats.cgi")"
		stats_type="$(json_get "$body" '@.INFO.type')"
		miner_type="$stats_type"
	fi

	name="$(antminer_name "$miner_type" 2>/dev/null || true)"
	[ -n "$name" ] || return 1
	model="$(first_model_token "$miner_type" | tr 'A-Z' 'a-z')"

	emit_device_line "$ip" "$mac" "$name" "$model" "antminer-digest-info" 92 ""
	return 0
}

probe_one() {
	local ip="${1:-}"
	local mac

	[ -n "$ip" ] || return 0
	mac="$(mac_for_ip "$ip" | head -n 1)"

	probe_api_info "$ip" "$mac" && return 0
	probe_antminer_digest_info "$ip" "$mac" && return 0
	probe_antminer_realm "$ip" "$mac" && return 0
	return 0
}

prune_stale_scan_dirs() {
	local candidate owner

	for candidate in "$SCAN_TMP_ROOT"/network-devices-asic.*; do
		[ -d "$candidate" ] || continue
		owner="$(cat "$candidate/.owner" 2>/dev/null || true)"
		case "$owner" in
			''|*[!0-9]*) ;;
			*)
				kill -0 "$owner" 2>/dev/null && continue
				;;
		esac
		rm -rf "$candidate"
	done
}

scan() (
	local ip tmp_dir rows_file running ip_out mac name model source confidence firmware ip_file

	mkdir -p "$SCAN_TMP_ROOT"
	chmod 700 "$SCAN_TMP_ROOT" 2>/dev/null || true
	prune_stale_scan_dirs
	tmp_dir="$(mktemp -d "$SCAN_TMP_ROOT/network-devices-asic.XXXXXX")"
	chmod 700 "$tmp_dir"
	printf '%s\n' "$$" > "$tmp_dir/.owner"
	rows_file="$tmp_dir/.rows.tsv"
	SCAN_ACTIVE_TMP="$tmp_dir"
	trap 'rm -rf "$SCAN_ACTIVE_TMP"' EXIT
	trap 'exit 1' HUP INT TERM
	: > "$rows_file"

	running=0
	for ip in $(candidate_ips); do
		ip_file="$tmp_dir/$(printf '%s' "$ip" | tr '.' '_').tsv"
		(
			probe_one "$ip"
		) > "$ip_file" 2>/dev/null &
		running=$((running + 1))
		if [ "$running" -ge 32 ]; then
			wait
			running=0
		fi
	done
	wait
	cat "$tmp_dir"/*.tsv > "$rows_file" 2>/dev/null || true

	json_init
	json_add_boolean ok 1
	json_add_array devices
	while IFS='|' read -r ip_out mac name model source confidence firmware; do
		[ -n "$ip_out" ] || continue
		[ -n "$name" ] || continue
		emit_device_json "$ip_out" "$mac" "$name" "$model" "$source" "$confidence" "$firmware"
	done < "$rows_file"
	json_close_array
	json_dump
)

refresh_cache() (
	local owner="${1:-}"
	local saved_owner

	[ -n "$owner" ] || return 1
	[ -d "$CACHE_LOCK" ] || return 1
	saved_owner="$(cat "$CACHE_LOCK/owner" 2>/dev/null || true)"
	[ "$saved_owner" = "$owner" ] || return 1

	ASIC_REFRESH_TMP="$CACHE_DIR/.discovery.${owner}.tmp"
	ASIC_REFRESH_TIMESTAMP_TMP="$CACHE_DIR/.discovery_timestamp.${owner}.tmp"
	trap 'rm -f "$ASIC_REFRESH_TMP" "$ASIC_REFRESH_TIMESTAMP_TMP"; rm -rf "$CACHE_LOCK"' EXIT
	trap 'exit 1' HUP INT TERM
	scan > "$ASIC_REFRESH_TMP"
	[ -s "$ASIC_REFRESH_TMP" ]
	printf '%s\n' "$(date +%s)" > "$ASIC_REFRESH_TIMESTAMP_TMP"
	mv -f "$ASIC_REFRESH_TMP" "$CACHE_FILE"
	mv -f "$ASIC_REFRESH_TIMESTAMP_TMP" "$CACHE_TIMESTAMP"
	trap - EXIT HUP INT TERM
	rm -rf "$CACHE_LOCK"
)

start_cache_refresh() {
	local owner

	mkdir -p "$CACHE_DIR"
	chmod 700 "$CACHE_DIR"
	cache_is_fresh "$CACHE_FILE" "$CACHE_TIMESTAMP" "$CACHE_TTL" && return 0

	if [ -d "$CACHE_LOCK" ] && cache_lock_is_stale "$CACHE_LOCK" "$CACHE_LOCK_TIMEOUT"; then
		rm -rf "$CACHE_LOCK"
	fi

	mkdir "$CACHE_LOCK" 2>/dev/null || return 0
	owner="$$"
	printf '%s\n' "$owner" > "$CACHE_LOCK/owner"
	printf '%s\n' "$(date +%s)" > "$CACHE_LOCK/started_at"
	if ! start-stop-daemon -S -b -x "$0" -- cache-refresh "$owner"; then
		rm -rf "$CACHE_LOCK"
		return 1
	fi
}

read_cache() {
	mkdir -p "$CACHE_DIR"
	chmod 700 "$CACHE_DIR"
	if [ -s "$CACHE_FILE" ]; then
		cat "$CACHE_FILE"
	else
		printf '{"ok":true,"devices":[]}\n'
	fi
	start_cache_refresh
}

case "${1:-scan}" in
	scan|"")
		scan
	;;
	cache)
		read_cache
	;;
	cache-refresh)
		refresh_cache "${2:-}"
	;;
	*)
		json_init
		json_add_boolean ok 0
		json_add_string error "unknown_action"
		json_dump
		exit 1
	;;
esac
