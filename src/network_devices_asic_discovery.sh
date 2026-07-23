#!/bin/sh

set -e

. /usr/share/libubox/jshn.sh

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
		ip neigh show dev br-lan 2>/dev/null || ip neigh show 2>/dev/null || true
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
		(ip neigh show dev br-lan 2>/dev/null || ip neigh show 2>/dev/null || true) | awk '/^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/ && / lladdr / { print $1 }'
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

scan() {
	local ip tmp_dir rows_file running ip_out mac name model source confidence firmware ip_file

	tmp_dir="/tmp/network-devices-asic.$$"
	rows_file="$tmp_dir/.rows.tsv"
	mkdir -p "$tmp_dir"
	trap 'rm -rf "$tmp_dir"' EXIT HUP INT TERM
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
}

case "${1:-scan}" in
	scan|"")
		scan
	;;
	*)
		json_init
		json_add_boolean ok 0
		json_add_string error "unknown_action"
		json_dump
		exit 1
	;;
esac
