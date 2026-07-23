#!/bin/sh

set -e

. /usr/share/libubox/jshn.sh
umask 077

CONFIG_PKG="network_devices"
TMPDIR_BASE="${TMPDIR:-/tmp}/network_devices_mesh"
CACHE_FILE="$TMPDIR_BASE/probe_cache.json"
CACHE_TTL="${NETWORK_DEVICES_MESH_CACHE_TTL:-60}"
IFNAMES_CACHE_FILE="$TMPDIR_BASE/ifname_cache.tsv"
IFNAMES_FULL_STAMP="$TMPDIR_BASE/ifname_full_scan.stamp"
IFNAMES_FULL_SCAN_INTERVAL="${NETWORK_DEVICES_MESH_IFNAME_FULL_SCAN_INTERVAL:-300}"
ASSOC_CANDIDATE_IFNAMES="${NETWORK_DEVICES_MESH_ASSOC_IFNAMES:-phy0-ap0 phy1-ap0 wlan0 wlan1 ra0 rai0 wl0-ap0 wl1-ap0}"
LOCK_DIR="$TMPDIR_BASE/probe.lock"
KEEP_PASSWORD_SENTINEL="__network_devices_keep_password__"
EXISTING_MESH_CONFIG=""
IFNAMES_CACHE_TMP=""
IFNAMES_FULL_REFRESH=0
PROTOCOL_CACHE_TMP=""
OPENWRT_SCHEME=""
KEENETIC_AUTH_STATUS=""
KEENETIC_AUTH_OK=0
KEENETIC_AUTH_ERROR=""

mkdir -p "$TMPDIR_BASE"

canon_mac() {
	local mac="${1:-}"
	local first rest canon_first

	mac="$(printf '%s' "$mac" | tr A-Z a-z)"
	[ -n "$mac" ] || return 1

	first="${mac%%:*}"
	rest="${mac#*:}"
	canon_first="$(printf '%02x' "$((0x$first & 0xfd))")"
	printf '%s:%s\n' "$canon_first" "$rest"
}

kbps_to_mbit() {
	local rate="${1:-0}"

	rate="${rate%%.*}"
	[ -n "$rate" ] || rate=0
	printf '%s' "$rate" | awk '{ printf "%.1f Mbit/s", ($1 / 1000) }'
}

hex_abs_diff() {
	local a b

	a="$(printf '%d' "0x${1:-0}" 2>/dev/null || printf '0')"
	b="$(printf '%d' "0x${2:-0}" 2>/dev/null || printf '0')"

	if [ "$a" -ge "$b" ]; then
		printf '%s\n' $((a - b))
	else
		printf '%s\n' $((b - a))
	fi
}

discover_ip_by_mesh_mac() {
	local mesh_mac="$1"
	local target ip mac line
	local target_first target_second target_third target_fourth target_fifth target_last
	local cand_first cand_second cand_third cand_fourth cand_fifth cand_last
	local score best_score best_ip

	target="$(canon_mac "$mesh_mac" 2>/dev/null || true)"
	[ -n "$target" ] || return 0
	best_score=-999
	best_ip=""

	target_first="${target%%:*}"
	target_second="$(printf '%s' "$target" | cut -d: -f2)"
	target_third="$(printf '%s' "$target" | cut -d: -f3)"
	target_fourth="$(printf '%s' "$target" | cut -d: -f4)"
	target_fifth="$(printf '%s' "$target" | cut -d: -f5)"
	target_last="$(printf '%s' "$target" | cut -d: -f6)"

	while IFS= read -r line; do
		ip="$(printf '%s\n' "$line" | awk '{ print $1 }')"
		mac="$(printf '%s\n' "$line" | awk '/lladdr/ { print tolower($3) }')"
		[ -n "$ip" ] || continue
		[ -n "$mac" ] || continue
		mac="$(canon_mac "$mac" 2>/dev/null || true)"
		[ -n "$mac" ] || continue

		cand_first="${mac%%:*}"
		cand_second="$(printf '%s' "$mac" | cut -d: -f2)"
		cand_third="$(printf '%s' "$mac" | cut -d: -f3)"
		cand_fourth="$(printf '%s' "$mac" | cut -d: -f4)"
		cand_fifth="$(printf '%s' "$mac" | cut -d: -f5)"
		cand_last="$(printf '%s' "$mac" | cut -d: -f6)"

		score=0
		[ "$cand_first" = "$target_first" ] && score=$((score + 50))
		[ "$cand_second" = "$target_second" ] && score=$((score + 10))
		[ "$cand_third" = "$target_third" ] && score=$((score + 10))
		[ "$cand_fourth" = "$target_fourth" ] && score=$((score + 10))
		[ "$cand_fifth" = "$target_fifth" ] && score=$((score + 10))
		score=$((score - $(hex_abs_diff "$cand_last" "$target_last")))

		if [ "$score" -gt "$best_score" ]; then
			best_score="$score"
			best_ip="$ip"
		fi
	done <<EOF
$(ip neigh show dev br-lan 2>/dev/null || true)
EOF

	[ "$best_score" -ge 30 ] && printf '%s\n' "$best_ip"
}

json_call_scheme() {
	local ip="$1"
	local body_file="$2"
	local scheme="${3:-https}"
	local resp

	case "$scheme" in
		http)
			resp="$(curl -fsS -L --connect-timeout 2 --max-time 6 \
				-H 'Content-Type: application/json' \
				--data @"$body_file" \
				"http://${ip}/ubus/" 2>/dev/null || true)"
		;;
		https|*)
			resp="$(curl -k -fsS --connect-timeout 2 --max-time 6 \
				-H 'Content-Type: application/json' \
				--data @"$body_file" \
				"https://${ip}/ubus/" 2>/dev/null || true)"
		;;
	esac

	printf '%s' "$resp"
}

json_call() {
	local ip="$1"
	local body_file="$2"
	local resp

	resp="$(json_call_scheme "$ip" "$body_file" https)"

	if [ -z "$resp" ]; then
		resp="$(curl -fsS -L --connect-timeout 2 --max-time 6 \
			-H 'Content-Type: application/json' \
			--data @"$body_file" \
			"http://${ip}/ubus/" 2>/dev/null || true)"
	fi

	printf '%s' "$resp"
}

curl_config_escape() {
	printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

md5_upper() {
	local value="$1"

	if command -v md5sum >/dev/null 2>&1; then
		printf '%s' "$value" | md5sum | awk '{ print toupper($1) }'
		return 0
	fi

	if command -v openssl >/dev/null 2>&1; then
		printf '%s' "$value" | openssl dgst -md5 2>/dev/null | awk '{ print toupper($NF) }'
		return 0
	fi

	return 1
}

tplink_http_get() {
	local ip="$1"
	local path="$2"
	local cookie_jar="$3"

	curl -fsS --connect-timeout 2 --max-time 6 \
		-b "$cookie_jar" \
		"http://${ip}${path}" 2>/dev/null || true
}

tplink_newui_login() {
	local ip="$1"
	local user="$2"
	local pass="$3"
	local cookie_jar="$4"
	local headers="$TMPDIR_BASE/tplink_headers.$$.txt"
	local root="$TMPDIR_BASE/tplink_root.$$.html"
	local type_resp="$TMPDIR_BASE/tplink_type.$$.json"
	local login_resp="$TMPDIR_BASE/tplink_login.$$.json"
	local nonce md1 encoded password_only is_setup server_marker

	TPLINK_LAST_ERROR="auth_failed"
	[ -n "$pass" ] || {
		TPLINK_LAST_ERROR="missing_credentials"
		return 1
	}

	rm -f "$cookie_jar" "$headers" "$root" "$type_resp" "$login_resp"
	curl -sS --connect-timeout 2 --max-time 6 \
		-c "$cookie_jar" \
		-D "$headers" \
		"http://${ip}/" \
		-o "$root" 2>/dev/null || {
		rm -f "$headers" "$root" "$type_resp" "$login_resp"
		return 1
	}

	server_marker="$(grep -i '^Server: TP-LINK HTTPD' "$headers" 2>/dev/null || true)"
	if [ -z "$server_marker" ] && ! grep -q 'data/login.type.json' "$root" 2>/dev/null; then
		rm -f "$headers" "$root" "$type_resp" "$login_resp"
		return 1
	fi

	curl -sS --connect-timeout 2 --max-time 6 \
		-X POST \
		--data 'operation=read' \
		"http://${ip}/data/login.type.json" \
		-o "$type_resp" 2>/dev/null || true

	if ! grep -q '"success"[[:space:]]*:[[:space:]]*true' "$type_resp" 2>/dev/null; then
		rm -f "$headers" "$root" "$type_resp" "$login_resp"
		return 1
	fi

	password_only=0
	grep -q '"passwordOnly"[[:space:]]*:[[:space:]]*true' "$type_resp" 2>/dev/null && password_only=1
	is_setup=0
	grep -q '"isSetup"[[:space:]]*:[[:space:]]*true' "$type_resp" 2>/dev/null && is_setup=1
	if [ "$is_setup" != "1" ]; then
		TPLINK_LAST_ERROR="setup_required"
		rm -f "$headers" "$root" "$type_resp" "$login_resp"
		return 1
	fi

	nonce="$(awk '/COOKIE/ { print $7; exit }' "$cookie_jar" 2>/dev/null || true)"
	[ -n "$nonce" ] || nonce="$(sed -n 's/^[Ss]et-[Cc]ookie:.*COOKIE=\([^;]*\).*/\1/p' "$headers" | head -1)"
	[ -n "$nonce" ] || {
		rm -f "$headers" "$root" "$type_resp" "$login_resp"
		return 1
	}

	md1="$(md5_upper "$pass" 2>/dev/null || true)"
	[ -n "$md1" ] || {
		TPLINK_LAST_ERROR="md5_unavailable"
		rm -f "$headers" "$root" "$type_resp" "$login_resp"
		return 1
	}
	encoded="$(md5_upper "${md1}:${nonce}" 2>/dev/null || true)"
	[ -n "$encoded" ] || {
		TPLINK_LAST_ERROR="md5_unavailable"
		rm -f "$headers" "$root" "$type_resp" "$login_resp"
		return 1
	}
	[ "$password_only" = "1" ] || encoded="${user}:${encoded}"

	curl -sS --connect-timeout 2 --max-time 6 \
		-b "$cookie_jar" \
		-c "$cookie_jar" \
		-X POST \
		--data "operation=login&encoded=${encoded}&nonce=${nonce}" \
		"http://${ip}/data/login.json" \
		-o "$login_resp" 2>/dev/null || true

	if grep -q '"success"[[:space:]]*:[[:space:]]*true' "$login_resp" 2>/dev/null; then
		TPLINK_LAST_ERROR=""
		rm -f "$headers" "$root" "$type_resp" "$login_resp"
		return 0
	fi

	grep -qi 'LOGIN FAILED' "$login_resp" 2>/dev/null && TPLINK_LAST_ERROR="auth_failed"
	rm -f "$headers" "$root" "$type_resp" "$login_resp"
	return 1
}

tplink_response_is_demo() {
	grep -qi 'TP-Link_Test_Device\|172\.29\.85\.\|192\.168\.1\.11[0-9]' "$1" 2>/dev/null
}

tplink_extract_macs() {
	local json_file="$1"

	grep -oE '"(macaddr|mac)"[[:space:]]*:[[:space:]]*"[0-9A-Fa-f:-]{17}"' "$json_file" 2>/dev/null |
		sed 's/.*"//; s/"$//; s/-/:/g' |
		tr A-Z a-z |
		grep -E '^([0-9a-f]{2}:){5}[0-9a-f]{2}$' |
		sort -u
}

http_fingerprint_repeater() {
	local ip="$1"
	local headers="$TMPDIR_BASE/fingerprint_headers.$$.txt"
	local body="$TMPDIR_BASE/fingerprint_body.$$.html"
	local server title sample vendor family model

	vendor="unknown"
	family="unknown"
	model=""

	[ -n "$ip" ] || {
		printf 'unknown|unknown|\n'
		return 0
	}

	curl -sS --connect-timeout 2 --max-time 5 \
		-D "$headers" \
		"http://${ip}/" \
		-o "$body" 2>/dev/null || true

	server="$(awk 'BEGIN{IGNORECASE=1} /^Server:/ { sub(/^[^:]*:[[:space:]]*/, ""); gsub(/\r/, ""); print; exit }' "$headers" 2>/dev/null || true)"
	title="$(sed -n 's/.*<[Tt][Ii][Tt][Ll][Ee]>\([^<]*\)<.*/\1/p' "$body" 2>/dev/null | head -1)"
	sample="$(cat "$headers" "$body" 2>/dev/null | tr A-Z a-z | head -c 20000)"

	case "$sample" in
		*tp-link*|*tplink*|*"tp-link httpd"*|*data/login.type.json*)
			vendor="TP-Link"
			case "$sample" in
				*data/login.type.json*) family="tplink-newui" ;;
				*userrpm*) family="tplink-userrpm" ;;
				*) family="tplink-http" ;;
			esac
		;;
		*luci*|*openwrt*|*'/ubus/'*)
			vendor="OpenWrt"
			family="openwrt"
		;;
		*keenetic*|*ndm*)
			vendor="Keenetic"
			family="keenetic"
		;;
		*asuswrt*|*asus*)
			vendor="ASUS"
			family="asuswrt"
		;;
		*miwifi*|*xiaomi*)
			vendor="Xiaomi"
			family="miwifi"
		;;
		*d-link*|*dlink*|*hnap*)
			vendor="D-Link"
			family="dlink-http"
		;;
		*mercusys*)
			vendor="Mercusys"
			family="mercusys-http"
		;;
	esac

	model="${title:-$server}"
	model="$(printf '%s' "$model" | tr '|' ' ' | tr -d '\r\n' | cut -c1-80)"
	rm -f "$headers" "$body"

	printf '%s|%s|%s\n' "$vendor" "$family" "$model"
}

keenetic_set_auth_result() {
	KEENETIC_AUTH_STATUS="$1"
	KEENETIC_AUTH_OK="$2"
	KEENETIC_AUTH_ERROR="$3"
}

keenetic_login_cookie() {
	local ip="$1"
	local user="$2"
	local pass="$3"
	local cookie_jar="$4"
	local headers="$TMPDIR_BASE/auth_headers.$$.txt"
	local body="$TMPDIR_BASE/auth_body.$$.json"
	local post_body="$TMPDIR_BASE/auth_post.$$.json"
	local http challenge realm md5 hash post_http auth_error

	keenetic_set_auth_result "unchecked" 0 "auth_not_checked"

	if [ -z "$user" ] || [ -z "$pass" ]; then
		keenetic_set_auth_result "missing" 0 "missing_credentials"
		return 1
	fi

	rm -f "$headers" "$body" "$post_body" "$cookie_jar"
	http="$(curl -sS -c "$cookie_jar" -D "$headers" --connect-timeout 2 --max-time 6 \
		-o "$body" "http://${ip}/auth" 2>/dev/null -w '%{http_code}' || true)"
	challenge="$(awk 'BEGIN{IGNORECASE=1} /^X-NDM-Challenge:/ { sub(/^[^:]*:[[:space:]]*/, ""); gsub(/\r/, ""); print; exit }' "$headers" 2>/dev/null || true)"
	realm="$(awk 'BEGIN{IGNORECASE=1} /^X-NDM-Realm:/ { sub(/^[^:]*:[[:space:]]*/, ""); gsub(/\r/, ""); print; exit }' "$headers" 2>/dev/null || true)"

	if [ -n "$challenge" ] && [ -n "$realm" ]; then
		md5="$(printf '%s' "${user}:${realm}:${pass}" | md5sum | awk '{ print $1 }')"
		hash="$(printf '%s' "${challenge}${md5}" | sha256sum | awk '{ print $1 }')"

		json_init
		json_add_string login "$user"
		json_add_string password "$hash"
		json_dump > "$post_body"

		post_http="$(curl -sS -b "$cookie_jar" -c "$cookie_jar" --connect-timeout 2 --max-time 6 \
			-H 'Content-Type: application/json' \
			--data @"$post_body" \
			-o "$body" \
			-w '%{http_code}' \
			"http://${ip}/auth" 2>/dev/null || true)"
		auth_error="$(jsonfilter -q -i "$body" -e '@.error' 2>/dev/null || true)"

		rm -f "$headers" "$body" "$post_body"

		if [ "$post_http" = "200" ] && [ -z "$auth_error" ]; then
			keenetic_set_auth_result "verified" 1 ""
			return 0
		fi

		keenetic_set_auth_result "invalid" 0 "auth_failed"
		return 1
	fi

	rm -f "$headers" "$body" "$post_body"

	case "$http" in
		200)
			keenetic_set_auth_result "open" 0 "auth_not_required"
			return 0
		;;
		401|403)
			keenetic_set_auth_result "invalid" 0 "auth_failed"
		;;
		000|"")
			keenetic_set_auth_result "unchecked" 0 "auth_unreachable"
		;;
		*)
			keenetic_set_auth_result "unchecked" 0 "auth_not_checked"
		;;
	esac

	return 1
}

keenetic_rci_call() {
	local ip="$1"
	local user="$2"
	local pass="$3"
	local body_file="$4"
	local cookie_jar="$TMPDIR_BASE/rci_cookie.$$.$(date +%s)"
	local resp

	if ! keenetic_login_cookie "$ip" "$user" "$pass" "$cookie_jar"; then
		rm -f "$cookie_jar"
		return 0
	fi

	resp="$(curl -sS -b "$cookie_jar" --connect-timeout 2 --max-time 8 \
		-H 'Content-Type: application/json' \
		--data @"$body_file" \
		"http://${ip}/rci/" 2>/dev/null || true)"
	rm -f "$cookie_jar"

	printf '%s' "$resp"
}

keenetic_rci_show_system() {
	local ip="$1"
	local user="$2"
	local pass="$3"
	local body_file="$TMPDIR_BASE/rci_system.$$.json"

	json_init
	json_add_object show
	json_add_object system
	json_close_object
	json_close_object
	json_dump > "$body_file"

	keenetic_rci_call "$ip" "$user" "$pass" "$body_file"
	rm -f "$body_file"
}

keenetic_rci_show_associations() {
	local ip="$1"
	local user="$2"
	local pass="$3"
	local body_file="$TMPDIR_BASE/rci_assoc.$$.json"

	json_init
	json_add_object show
	json_add_object associations
	json_close_object
	json_close_object
	json_dump > "$body_file"

	keenetic_rci_call "$ip" "$user" "$pass" "$body_file"
	rm -f "$body_file"
}

keenetic_rci_show_ip_arp() {
	local ip="$1"
	local user="$2"
	local pass="$3"
	local body_file="$TMPDIR_BASE/rci_arp.$$.json"

	json_init
	json_add_object show
	json_add_object ip
	json_add_object arp
	json_close_object
	json_close_object
	json_close_object
	json_dump > "$body_file"

	keenetic_rci_call "$ip" "$user" "$pass" "$body_file"
	rm -f "$body_file"
}

keenetic_auth_status() {
	local ip="$1"
	local user="$2"
	local pass="$3"
	local cookie_jar="$TMPDIR_BASE/auth_cookie.$$.$(date +%s)"

	keenetic_login_cookie "$ip" "$user" "$pass" "$cookie_jar" >/dev/null 2>&1 || true
	rm -f "$cookie_jar"
	printf '%s|%s|%s\n' "$KEENETIC_AUTH_STATUS" "$KEENETIC_AUTH_OK" "$KEENETIC_AUTH_ERROR"
}

json_add_credentials_status() {
	local status="$1"
	local ok="$2"
	local error="$3"

	json_add_string credentials_status "$status"
	json_add_boolean credentials_ok "$ok"
	json_add_string credentials_error "$error"
}

json_add_password_state() {
	local pass="${1:-}"

	if [ -n "$pass" ]; then
		json_add_boolean password_set 1
		json_add_int password_len "${#pass}"
	else
		json_add_boolean password_set 0
		json_add_int password_len 0
	fi
}

json_add_probe_capabilities() {
	local api="$1"
	local vendor="$2"
	local firmware_family="$3"
	local model="$4"
	local driver_status="$5"
	local topology_status="$6"
	local data_trust="$7"
	local can_auth="$8"
	local can_clients="$9"
	local can_wifi_assoc="${10}"
	local can_host_table="${11}"
	local data_source="${12}"

	json_add_string driver "$api"
	json_add_string vendor "$vendor"
	json_add_string firmware_family "$firmware_family"
	[ -n "$model" ] && json_add_string model "$model"
	json_add_string driver_status "$driver_status"
	json_add_string topology_status "$topology_status"
	json_add_string data_trust "$data_trust"
	[ -n "$data_source" ] && json_add_string data_source "$data_source"
	json_add_object capabilities
	json_add_boolean can_auth "${can_auth:-0}"
	json_add_boolean can_clients "${can_clients:-0}"
	json_add_boolean can_wifi_assoc "${can_wifi_assoc:-0}"
	json_add_boolean can_host_table "${can_host_table:-0}"
	json_close_object
}

api_vendor() {
	case "${1:-}" in
		openwrt-ubus) printf 'OpenWrt\n' ;;
		keenetic-rci) printf 'Keenetic\n' ;;
		tplink-newui) printf 'TP-Link\n' ;;
		*) printf 'unknown\n' ;;
	esac
}

api_family() {
	case "${1:-}" in
		openwrt-ubus) printf 'openwrt\n' ;;
		keenetic-rci) printf 'keenetic-rci\n' ;;
		tplink-newui) printf 'tplink-newui\n' ;;
		*) printf 'unknown\n' ;;
	esac
}

append_unique_word() {
	local list="$1"
	local word="$2"

	[ -n "$word" ] || {
		printf '%s\n' "$list"
		return 0
	}

	case " $list " in
		*" $word "*)
			printf '%s\n' "$list"
		;;
		*)
			printf '%s%s%s\n' "$list" "$([ -n "$list" ] && printf ' ')" "$word"
		;;
	esac
}

ifname_full_scan_due() {
	local now mtime age

	[ -s "$IFNAMES_CACHE_FILE" ] || return 0
	[ -f "$IFNAMES_FULL_STAMP" ] || return 0

	now="$(date +%s 2>/dev/null || printf '0')"
	mtime="$(file_mtime "$IFNAMES_FULL_STAMP")"
	age=$((now - mtime))
	[ "$age" -lt 0 ] && age="$IFNAMES_FULL_SCAN_INTERVAL"
	[ "$age" -ge "$IFNAMES_FULL_SCAN_INTERVAL" ]
}

cached_assoc_ifnames() {
	local lookup_key="${1:-}"
	local lookup_ip="${2:-}"

	[ -s "$IFNAMES_CACHE_FILE" ] || return 0

	awk -F '\t' -v key="$lookup_key" -v ip="$lookup_ip" '
		($1 == key && key != "") || ($2 == ip && ip != "") {
			print $3
			exit
		}
	' "$IFNAMES_CACHE_FILE" 2>/dev/null
}

assoc_ifnames_for_node() {
	local key="$1"
	local ip="$2"
	local cached

	if [ "$IFNAMES_FULL_REFRESH" != "1" ]; then
		cached="$(cached_assoc_ifnames "$key" "$ip")"
		if [ -n "$cached" ]; then
			printf '%s\n' "$cached"
			return 0
		fi
	fi

	printf '%s\n' "$ASSOC_CANDIDATE_IFNAMES"
}

record_assoc_ifnames() {
	local key="$1"
	local ip="$2"
	local ifnames="$3"

	[ -n "$IFNAMES_CACHE_TMP" ] || return 0
	[ -n "$ifnames" ] || return 0

	printf '%s\t%s\t%s\n' "$key" "$ip" "$ifnames" >> "$IFNAMES_CACHE_TMP"
}

valid_openwrt_scheme() {
	case "${1:-}" in
		https|http) return 0 ;;
		*) return 1 ;;
	esac
}

valid_probe_api() {
	case "${1:-}" in
		openwrt-ubus|keenetic-rci|tplink-newui) return 0 ;;
		*) return 1 ;;
	esac
}

record_probe_protocol() {
	local section="$1"
	local api="$2"
	local scheme="${3:-}"

	[ -n "$PROTOCOL_CACHE_TMP" ] || return 0
	valid_probe_api "$api" || return 0

	case "$api:$scheme" in
		openwrt-ubus:https|openwrt-ubus:http|keenetic-rci:http|keenetic-rci:|tplink-newui:http)
			:
		;;
		*)
			return 0
		;;
	esac

	printf '%s\t%s\t%s\n' "$section" "$api" "$scheme" >> "$PROTOCOL_CACHE_TMP"
}

apply_detected_protocols() {
	local section api scheme current_api current_scheme changed

	[ -s "$PROTOCOL_CACHE_TMP" ] || {
		rm -f "$PROTOCOL_CACHE_TMP" 2>/dev/null || true
		return 0
	}

	changed=0
	while IFS='	' read -r section api scheme; do
		[ -n "$section" ] || continue
		valid_probe_api "$api" || continue

		current_api="$(uci -q get "${CONFIG_PKG}.${section}.api" 2>/dev/null || true)"
		current_scheme="$(uci -q get "${CONFIG_PKG}.${section}.scheme" 2>/dev/null || true)"

		if [ "$current_api" != "$api" ]; then
			uci -q set "${CONFIG_PKG}.${section}.api=$api"
			changed=1
		fi
		if [ "$current_scheme" != "$scheme" ]; then
			if [ -n "$scheme" ]; then
				uci -q set "${CONFIG_PKG}.${section}.scheme=$scheme"
			else
				uci -q delete "${CONFIG_PKG}.${section}.scheme" 2>/dev/null || true
			fi
			changed=1
		fi
	done < "$PROTOCOL_CACHE_TMP"

	rm -f "$PROTOCOL_CACHE_TMP" 2>/dev/null || true

	if [ "$changed" = "1" ]; then
		uci -q commit "$CONFIG_PKG" 2>/dev/null || true
	fi
}

cleanup_probe_temps() {
	rm -f "$IFNAMES_CACHE_TMP" "$PROTOCOL_CACHE_TMP" 2>/dev/null || true
}

remote_login() {
	local ip="$1"
	local user="$2"
	local pass="$3"
	local preferred_scheme="${4:-}"
	local body_file="$TMPDIR_BASE/login.$$.json"
	local resp token scheme schemes

	json_init
	json_add_string jsonrpc "2.0"
	json_add_int id 1
	json_add_string method "call"
	json_add_array params
	json_add_string "" "00000000000000000000000000000000"
	json_add_string "" "session"
	json_add_string "" "login"
	json_add_object ""
	json_add_string username "$user"
	json_add_string password "$pass"
	json_close_object
	json_close_array
	json_dump > "$body_file"

	if valid_openwrt_scheme "$preferred_scheme"; then
		case "$preferred_scheme" in
			http)
				schemes="http https"
			;;
			https|*)
				schemes="https http"
			;;
		esac
	else
		schemes="https http"
	fi

	OPENWRT_SCHEME=""
	for scheme in $schemes; do
		resp="$(json_call_scheme "$ip" "$body_file" "$scheme")"
		[ -n "$resp" ] || continue

		token="$(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e '@.result[1].ubus_rpc_session' 2>/dev/null || true)"
		if [ -n "$token" ]; then
			OPENWRT_SCHEME="$scheme"
			rm -f "$body_file"
			printf '%s\t%s\n' "$scheme" "$token"
			return 0
		fi
	done

	rm -f "$body_file"

	return 1
}

remote_assoclist() {
	local ip="$1"
	local token="$2"
	local ifname="$3"
	local scheme="${4:-https}"
	local body_file="$TMPDIR_BASE/assoc.$$.$ifname.json"

	json_init
	json_add_string jsonrpc "2.0"
	json_add_int id 1
	json_add_string method "call"
	json_add_array params
	json_add_string "" "$token"
	json_add_string "" "iwinfo"
	json_add_string "" "assoclist"
	json_add_object ""
	json_add_string device "$ifname"
	json_close_object
	json_close_array
	json_dump > "$body_file"

	json_call_scheme "$ip" "$body_file" "$scheme"
	rm -f "$body_file"
}

remote_hosthints() {
	local ip="$1"
	local token="$2"
	local scheme="${3:-https}"
	local body_file="$TMPDIR_BASE/hosthints.$$.json"

	json_init
	json_add_string jsonrpc "2.0"
	json_add_int id 1
	json_add_string method "call"
	json_add_array params
	json_add_string "" "$token"
	json_add_string "" "luci-rpc"
	json_add_string "" "getHostHints"
	json_add_object ""
	json_close_object
	json_close_array
	json_dump > "$body_file"

	json_call_scheme "$ip" "$body_file" "$scheme"
	rm -f "$body_file"
}

remote_system_board() {
	local ip="$1"
	local token="$2"
	local scheme="${3:-https}"
	local body_file="$TMPDIR_BASE/board.$$.json"

	json_init
	json_add_string jsonrpc "2.0"
	json_add_int id 1
	json_add_string method "call"
	json_add_array params
	json_add_string "" "$token"
	json_add_string "" "system"
	json_add_string "" "board"
	json_add_object ""
	json_close_object
	json_close_array
	json_dump > "$body_file"

	json_call_scheme "$ip" "$body_file" "$scheme"
	rm -f "$body_file"
}

decode_save_payload() {
	local payload="$1"

	case "$payload" in
		\{*) printf '%s' "$payload"; return 0 ;;
	esac

	[ -n "$payload" ] || return 1

	if command -v base64 >/dev/null 2>&1; then
		printf '%s' "$payload" | base64 -d 2>/dev/null && return 0
	fi

	if command -v openssl >/dev/null 2>&1; then
		printf '%s' "$payload" | openssl base64 -d -A 2>/dev/null && return 0
	fi

	return 1
}

find_existing_mesh_option() {
	local lookup_key="${1:-}"
	local lookup_ip="${2:-}"
	local lookup_mac="${3:-}"
	local option_name="${4:-password}"

	lookup_key="$(printf '%s' "$lookup_key" | tr A-Z a-z)"
	lookup_mac="$(printf '%s' "$lookup_mac" | tr A-Z a-z)"

	printf '%s\n' "$EXISTING_MESH_CONFIG" | awk -v lookup_key="$lookup_key" -v lookup_ip="$lookup_ip" -v lookup_mac="$lookup_mac" -v option_name="$option_name" '
	function trimq(s) {
		sub(/^'\''/, "", s)
		sub(/'\''$/, "", s)
		return s
	}
	/^network_devices\.[^.]+=mesh_node$/ {
		sec = $0
		sub(/^network_devices\./, "", sec)
		sub(/=.*/, "", sec)
		mesh[sec] = 1
		next
	}
	/^network_devices\.[^.]+\.(key|mesh_mac|ip|password|api|scheme)=/ {
		lhs = $0
		val = $0
		sub(/=.*/, "", lhs)
		sub(/^[^=]*=/, "", val)
		sub(/^network_devices\./, "", lhs)
		split(lhs, parts, ".")
		sec = parts[1]
		opt = parts[2]
		data[sec, opt] = trimq(val)
		next
	}
	END {
		for (sec in mesh) {
			key = tolower(data[sec, "key"])
			mac = tolower(data[sec, "mesh_mac"])
			ip = data[sec, "ip"]
			if ((lookup_key != "" && (key == lookup_key || mac == lookup_key)) ||
				(lookup_mac != "" && mac == lookup_mac) ||
				(lookup_ip != "" && ip == lookup_ip)) {
				print data[sec, option_name]
				exit
			}
		}
	}'
}

find_existing_mesh_password() {
	find_existing_mesh_option "$1" "$2" "$3" password
}

pick_remote_name() {
	local fallback_name="$1"
	local remote_hostname="$2"
	local remote_model="$3"
	local chosen=""

	case "$(printf '%s' "$remote_hostname" | tr A-Z a-z)" in
		""|"openwrt"|"routerich")
			remote_hostname=""
		;;
	esac

	case "$(printf '%s' "$remote_model" | tr A-Z a-z)" in
		""|"openwrt"|"routerich")
			remote_model=""
		;;
	esac

	case "$(printf '%s' "$fallback_name" | tr A-Z a-z)" in
		""|mesh\ *|mac\ *|"без имени")
			fallback_name=""
		;;
	esac

	chosen="$remote_hostname"
	[ -n "$chosen" ] || chosen="$fallback_name"
	[ -n "$chosen" ] || chosen="$remote_model"
	[ -n "$chosen" ] || chosen="Mesh node"

	printf '%s\n' "$chosen"
}

probe_one_keenetic() {
	local key="$1"
	local ip="$2"
	local user="$3"
	local pass="$4"
	local name="$5"
	local mesh_mac="$6"
	local section="${7:-}"
	local system_resp assoc_resp remote_hostname remote_model client_count mac mac_upper node_canon mac_canon
	local rssi rx_rate tx_rate
	local credentials credentials_status credentials_ok credentials_error

	credentials="$(keenetic_auth_status "$ip" "$user" "$pass")"
	credentials_status="$(printf '%s' "$credentials" | cut -d'|' -f1)"
	credentials_ok="$(printf '%s' "$credentials" | cut -d'|' -f2)"
	credentials_error="$(printf '%s' "$credentials" | cut -d'|' -f3-)"
	system_resp="$(keenetic_rci_show_system "$ip" "$user" "$pass")"
	remote_hostname="$(printf '%s' "$system_resp" | jsonfilter -q -s "$system_resp" -e '@.show.system.hostname' 2>/dev/null || true)"
	if [ -z "$remote_hostname" ]; then
		[ "$credentials_ok" = "1" ] || return 1

		remote_model="Keenetic"
		json_add_object ""
		json_add_string key "$key"
		json_add_string ip "$ip"
		json_add_string name "$name"
		json_add_string mesh_mac "$mesh_mac"
		json_add_string username "$user"
		json_add_password_state "$pass"
		json_add_string api "keenetic-rci"
		json_add_string scheme "http"
		json_add_boolean auth_ok 1
		json_add_string error "topology_unavailable"
		json_add_credentials_status "$credentials_status" "$credentials_ok" "$credentials_error"
		json_add_probe_capabilities "keenetic-rci" "Keenetic" "keenetic-rci" "$remote_model" "detected" "unavailable" "none" 1 0 0 0 "web-auth"
		json_add_array clients
		json_close_array
		json_add_array host_macs
		json_close_array
		json_add_int client_count 0
		json_close_object
		return 0
	fi

	remote_model="Keenetic"
	name="$(pick_remote_name "$name" "$remote_hostname" "$remote_model")"
	client_count=0
	node_canon="$(canon_mac "$mesh_mac" 2>/dev/null || true)"
	assoc_resp="$(keenetic_rci_show_associations "$ip" "$user" "$pass")"

	json_add_object ""
	json_add_string key "$key"
	json_add_string ip "$ip"
	json_add_string name "$name"
	json_add_string mesh_mac "$mesh_mac"
	json_add_string username "$user"
	json_add_password_state "$pass"
	json_add_string api "keenetic-rci"
	json_add_string scheme "http"
	json_add_boolean auth_ok 1
	json_add_string error ""
	json_add_credentials_status "$credentials_status" "$credentials_ok" "$credentials_error"
	json_add_probe_capabilities "keenetic-rci" "Keenetic" "keenetic-rci" "$remote_model" "detected" "available" "real" 1 1 1 0 "rci associations"
	record_probe_protocol "$section" "keenetic-rci" "http"

	json_add_array clients
	for mac in $(printf '%s' "$assoc_resp" | jsonfilter -q -s "$assoc_resp" -e '@.show.associations.station[*].mac' 2>/dev/null | tr A-Z a-z | sort -u); do
		[ -n "$mac" ] || continue
		mac_canon="$(canon_mac "$mac" 2>/dev/null || true)"
		[ -n "$node_canon" ] && [ "$mac_canon" = "$node_canon" ] && continue
		mac_upper="$(printf '%s' "$mac" | tr a-z A-Z)"
		rssi="$(printf '%s' "$assoc_resp" | jsonfilter -q -s "$assoc_resp" -e "@.show.associations.station[@.mac='${mac}'].rssi" 2>/dev/null | head -n 1)"
		[ -n "$rssi" ] || rssi="$(printf '%s' "$assoc_resp" | jsonfilter -q -s "$assoc_resp" -e "@.show.associations.station[@.mac='${mac_upper}'].rssi" 2>/dev/null | head -n 1)"
		rx_rate="$(printf '%s' "$assoc_resp" | jsonfilter -q -s "$assoc_resp" -e "@.show.associations.station[@.mac='${mac}'].rxrate" 2>/dev/null | head -n 1)"
		[ -n "$rx_rate" ] || rx_rate="$(printf '%s' "$assoc_resp" | jsonfilter -q -s "$assoc_resp" -e "@.show.associations.station[@.mac='${mac_upper}'].rxrate" 2>/dev/null | head -n 1)"
		tx_rate="$(printf '%s' "$assoc_resp" | jsonfilter -q -s "$assoc_resp" -e "@.show.associations.station[@.mac='${mac}'].txrate" 2>/dev/null | head -n 1)"
		[ -n "$tx_rate" ] || tx_rate="$(printf '%s' "$assoc_resp" | jsonfilter -q -s "$assoc_resp" -e "@.show.associations.station[@.mac='${mac_upper}'].txrate" 2>/dev/null | head -n 1)"

		client_count=$((client_count + 1))
		json_add_object ""
		json_add_string mac "$mac"
		json_add_string ifname "keenetic-rci"
		[ -n "$rssi" ] && json_add_int signal "$rssi"
		[ -n "$rssi" ] && json_add_int noise 0
		[ -n "$rx_rate" ] && json_add_string rx_rate "${rx_rate} Mbit/s"
		[ -n "$tx_rate" ] && json_add_string tx_rate "${tx_rate} Mbit/s"
		json_close_object
	done
	json_close_array

	json_add_array host_macs
	json_close_array

	json_add_int client_count "$client_count"
	json_close_object
	return 0
}

probe_one_tplink_newui() {
	local key="$1"
	local ip="$2"
	local user="$3"
	local pass="$4"
	local name="$5"
	local mesh_mac="$6"
	local section="${7:-}"
	local cookie_jar="$TMPDIR_BASE/tplink_cookie.$$.$(date +%s)"
	local lang_resp="$TMPDIR_BASE/tplink_lang.$$.json"
	local clients_resp="$TMPDIR_BASE/tplink_clients.$$.json"
	local remote_model client_count mac data_warning can_clients data_trust topology_status

	if ! tplink_newui_login "$ip" "$user" "$pass" "$cookie_jar"; then
		rm -f "$cookie_jar" "$lang_resp" "$clients_resp"
		return 1
	fi

	curl -sS --connect-timeout 2 --max-time 6 \
		-X POST \
		--data 'operation=read' \
		"http://${ip}/data/lang.json" \
		-o "$lang_resp" 2>/dev/null || true
	remote_model="$(jsonfilter -q -i "$lang_resp" -e '@.data.model' 2>/dev/null || true)"
	[ -n "$remote_model" ] || remote_model="TP-Link"
	name="$(pick_remote_name "$name" "" "$remote_model")"

	tplink_http_get "$ip" "/data/status.wireless.clients.json" "$cookie_jar" > "$clients_resp"
	data_warning=""
	if tplink_response_is_demo "$clients_resp"; then
		data_warning="tplink_demo_data"
		: > "$clients_resp"
	fi
	if [ -n "$data_warning" ]; then
		can_clients=0
		data_trust="demo"
		topology_status="unavailable_demo_data"
	elif [ -s "$clients_resp" ]; then
		can_clients=1
		data_trust="real"
		topology_status="available"
	else
		can_clients=0
		data_trust="unknown"
		topology_status="unavailable"
	fi

	client_count=0
	json_add_object ""
	json_add_string key "$key"
	json_add_string ip "$ip"
	json_add_string name "$name"
	json_add_string mesh_mac "$mesh_mac"
	json_add_string username "$user"
	json_add_password_state "$pass"
	json_add_string api "tplink-newui"
	json_add_string scheme "http"
	json_add_boolean auth_ok 1
	json_add_string error ""
	[ -n "$data_warning" ] && json_add_string data_warning "$data_warning"
	json_add_credentials_status "verified" 1 ""
	json_add_probe_capabilities "tplink-newui" "TP-Link" "tplink-newui" "$remote_model" "detected" "$topology_status" "$data_trust" 1 "$can_clients" "$can_clients" 0 "status.wireless.clients"
	record_probe_protocol "$section" "tplink-newui" "http"

	json_add_array clients
	for mac in $(tplink_extract_macs "$clients_resp"); do
		[ -n "$mac" ] || continue
		client_count=$((client_count + 1))
		json_add_object ""
		json_add_string mac "$mac"
		json_add_string ifname "tplink-newui"
		json_close_object
	done
	json_close_array

	json_add_array host_macs
	json_close_array

	json_add_int client_count "$client_count"
	json_close_object

	rm -f "$cookie_jar" "$lang_resp" "$clients_resp"
	return 0
}

probe_one_node() {
	local section="$1"
	local key ip user pass name mesh_mac
	local token auth_ok error client_count
	local ifname resp mac signal noise rx_rate tx_rate mac_upper host_resp host_macs
	local board_resp remote_hostname remote_model
	local assoc_ifnames valid_ifnames assoc_status
	local saved_api saved_scheme locked_protocol
	local login_result detected_scheme
	local fingerprint fp_vendor fp_family fp_model

	key="$(uci -q get "${CONFIG_PKG}.${section}.key" 2>/dev/null || true)"
	ip="$(uci -q get "${CONFIG_PKG}.${section}.ip" 2>/dev/null || true)"
	user="$(uci -q get "${CONFIG_PKG}.${section}.username" 2>/dev/null || true)"
	pass="$(uci -q get "${CONFIG_PKG}.${section}.password" 2>/dev/null || true)"
	name="$(uci -q get "${CONFIG_PKG}.${section}.name" 2>/dev/null || true)"
	mesh_mac="$(uci -q get "${CONFIG_PKG}.${section}.mesh_mac" 2>/dev/null || true)"
	saved_api="$(uci -q get "${CONFIG_PKG}.${section}.api" 2>/dev/null || true)"
	saved_scheme="$(uci -q get "${CONFIG_PKG}.${section}.scheme" 2>/dev/null || true)"
	[ -n "$ip" ] || ip="$(discover_ip_by_mesh_mac "$mesh_mac")"
	auth_ok=0
	error=""
	client_count=0
	locked_protocol=0
	valid_probe_api "$saved_api" && locked_protocol=1

	if [ -z "$ip" ] || [ -z "$pass" ]; then
		fingerprint="$(http_fingerprint_repeater "$ip")"
		fp_vendor="$(printf '%s' "$fingerprint" | cut -d'|' -f1)"
		fp_family="$(printf '%s' "$fingerprint" | cut -d'|' -f2)"
		fp_model="$(printf '%s' "$fingerprint" | cut -d'|' -f3-)"
		json_add_object ""
		json_add_string key "$key"
		json_add_string ip "$ip"
		json_add_string name "$name"
		json_add_string mesh_mac "$mesh_mac"
		json_add_string username "$user"
		json_add_password_state "$pass"
		json_add_string api "$saved_api"
		json_add_string scheme "$saved_scheme"
		json_add_boolean auth_ok 0
		json_add_string error "missing_credentials"
		json_add_credentials_status "missing" 0 "missing_credentials"
		if [ "$fp_vendor" != "unknown" ]; then
			json_add_probe_capabilities "$saved_api" "$fp_vendor" "$fp_family" "$fp_model" "fingerprinted" "missing_credentials" "none" 0 0 0 0 "http fingerprint"
		else
			json_add_probe_capabilities "$saved_api" "$(api_vendor "$saved_api")" "$(api_family "$saved_api")" "" "not_checked" "missing_credentials" "none" 0 0 0 0 ""
		fi
		json_add_int client_count 0
		json_close_object
		return
	fi

	if [ -z "$user" ] && [ "$saved_api" != "tplink-newui" ]; then
		if probe_one_tplink_newui "$key" "$ip" "$user" "$pass" "$name" "$mesh_mac" "$section"; then
			return
		fi
		fingerprint="$(http_fingerprint_repeater "$ip")"
		fp_vendor="$(printf '%s' "$fingerprint" | cut -d'|' -f1)"
		fp_family="$(printf '%s' "$fingerprint" | cut -d'|' -f2)"
		fp_model="$(printf '%s' "$fingerprint" | cut -d'|' -f3-)"
		if [ "$fp_family" = "tplink-newui" ]; then
			saved_api="tplink-newui"
			saved_scheme="http"
			locked_protocol=0
		else
			json_add_object ""
			json_add_string key "$key"
			json_add_string ip "$ip"
			json_add_string name "$name"
			json_add_string mesh_mac "$mesh_mac"
			json_add_string username "$user"
			json_add_password_state "$pass"
			json_add_string api "$saved_api"
			json_add_string scheme "$saved_scheme"
			json_add_boolean auth_ok 0
			json_add_string error "missing_credentials"
			json_add_credentials_status "missing" 0 "missing_credentials"
			if [ "$fp_vendor" != "unknown" ]; then
				json_add_probe_capabilities "$saved_api" "$fp_vendor" "$fp_family" "$fp_model" "fingerprinted" "missing_credentials" "none" 0 0 0 0 "http fingerprint"
			else
				json_add_probe_capabilities "$saved_api" "$(api_vendor "$saved_api")" "$(api_family "$saved_api")" "" "not_checked" "missing_credentials" "none" 0 0 0 0 ""
			fi
			json_add_int client_count 0
			json_close_object
			return
		fi
	fi

	if [ "$saved_api" = "keenetic-rci" ]; then
		if probe_one_keenetic "$key" "$ip" "$user" "$pass" "$name" "$mesh_mac" "$section"; then
			return
		fi

		json_add_object ""
		json_add_string key "$key"
		json_add_string ip "$ip"
		json_add_string name "$name"
		json_add_string mesh_mac "$mesh_mac"
		json_add_string username "$user"
		json_add_password_state "$pass"
		json_add_string api "$saved_api"
		json_add_string scheme "$saved_scheme"
		json_add_boolean auth_ok 0
		json_add_string error "saved_api_failed"
		json_add_credentials_status "invalid" 0 "saved_api_failed"
		json_add_probe_capabilities "$saved_api" "$(api_vendor "$saved_api")" "$(api_family "$saved_api")" "" "saved_failed" "auth_failed" "none" 0 0 0 0 ""
		json_add_int client_count 0
		json_close_object
		return
	fi

	if [ "$saved_api" = "tplink-newui" ]; then
		if probe_one_tplink_newui "$key" "$ip" "$user" "$pass" "$name" "$mesh_mac" "$section"; then
			return
		fi

		json_add_object ""
		json_add_string key "$key"
		json_add_string ip "$ip"
		json_add_string name "$name"
		json_add_string mesh_mac "$mesh_mac"
		json_add_string username "$user"
		json_add_password_state "$pass"
		json_add_string api "$saved_api"
		json_add_string scheme "$saved_scheme"
		json_add_boolean auth_ok 0
		json_add_string error "saved_api_failed"
		json_add_credentials_status "invalid" 0 "${TPLINK_LAST_ERROR:-saved_api_failed}"
		json_add_probe_capabilities "$saved_api" "$(api_vendor "$saved_api")" "$(api_family "$saved_api")" "" "saved_failed" "${TPLINK_LAST_ERROR:-auth_failed}" "none" 0 0 0 0 ""
		json_add_int client_count 0
		json_close_object
		return
	fi

	if [ "$saved_api" = "openwrt-ubus" ]; then
		if ! valid_openwrt_scheme "$saved_scheme"; then
			saved_scheme="https"
		fi
		login_result="$(remote_login "$ip" "$user" "$pass" "$saved_scheme" || true)"
	else
		login_result="$(remote_login "$ip" "$user" "$pass" || true)"
	fi

	if [ -n "$login_result" ]; then
		detected_scheme="$(printf '%s' "$login_result" | cut -f1)"
		token="$(printf '%s' "$login_result" | cut -f2-)"
		if valid_openwrt_scheme "$detected_scheme"; then
			saved_scheme="$detected_scheme"
		fi
	fi

	if [ -z "$token" ]; then
		if [ "$locked_protocol" != "1" ] && probe_one_keenetic "$key" "$ip" "$user" "$pass" "$name" "$mesh_mac" "$section"; then
			return
		fi
		if [ "$locked_protocol" != "1" ] && probe_one_tplink_newui "$key" "$ip" "$user" "$pass" "$name" "$mesh_mac" "$section"; then
			return
		fi

		json_add_object ""
		json_add_string key "$key"
		json_add_string ip "$ip"
		json_add_string name "$name"
		json_add_string mesh_mac "$mesh_mac"
		json_add_string username "$user"
		json_add_password_state "$pass"
		json_add_string api "$saved_api"
		json_add_string scheme "$saved_scheme"
		json_add_boolean auth_ok 0
		if [ "$locked_protocol" = "1" ]; then
			json_add_string error "saved_api_failed"
			json_add_credentials_status "invalid" 0 "saved_api_failed"
			json_add_probe_capabilities "$saved_api" "$(api_vendor "$saved_api")" "$(api_family "$saved_api")" "" "saved_failed" "auth_failed" "none" 0 0 0 0 ""
		else
			fingerprint="$(http_fingerprint_repeater "$ip")"
			fp_vendor="$(printf '%s' "$fingerprint" | cut -d'|' -f1)"
			fp_family="$(printf '%s' "$fingerprint" | cut -d'|' -f2)"
			fp_model="$(printf '%s' "$fingerprint" | cut -d'|' -f3-)"
			json_add_string error "auth_failed"
			json_add_credentials_status "invalid" 0 "auth_failed"
			if [ "$fp_vendor" != "unknown" ]; then
				json_add_probe_capabilities "" "$fp_vendor" "$fp_family" "$fp_model" "fingerprinted" "driver_unsupported_or_auth_failed" "unknown" 0 0 0 0 "http fingerprint"
			else
				json_add_probe_capabilities "" "unknown" "unknown" "" "not_detected" "method_not_detected_or_auth_failed" "unknown" 0 0 0 0 ""
			fi
		fi
		json_add_int client_count 0
		json_close_object
		return
	fi

	[ -n "$saved_scheme" ] || saved_scheme="https"
	board_resp="$(remote_system_board "$ip" "$token" "$saved_scheme")"
	remote_hostname="$(printf '%s' "$board_resp" | jsonfilter -q -s "$board_resp" -e '@.result[1].hostname' 2>/dev/null || true)"
	remote_model="$(printf '%s' "$board_resp" | jsonfilter -q -s "$board_resp" -e '@.result[1].model' 2>/dev/null || true)"
	name="$(pick_remote_name "$name" "$remote_hostname" "$remote_model")"

	json_add_object ""
	json_add_string key "$key"
	json_add_string ip "$ip"
	json_add_string name "$name"
	json_add_string mesh_mac "$mesh_mac"
	json_add_string username "$user"
	json_add_password_state "$pass"
	json_add_string api "openwrt-ubus"
	json_add_string scheme "$saved_scheme"

	json_add_boolean auth_ok 1
	json_add_string error ""
	json_add_credentials_status "verified" 1 ""
	json_add_probe_capabilities "openwrt-ubus" "OpenWrt" "openwrt" "$remote_model" "detected" "available" "real" 1 1 1 0 "ubus iwinfo assoclist"
	record_probe_protocol "$section" "openwrt-ubus" "$saved_scheme"

	assoc_ifnames="$(assoc_ifnames_for_node "$key" "$ip")"
	valid_ifnames=""

	json_add_array clients
	for ifname in $assoc_ifnames; do
		resp="$(remote_assoclist "$ip" "$token" "$ifname" "$saved_scheme")"
		[ -n "$resp" ] || continue

		assoc_status="$(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e '@.result[0]' 2>/dev/null || true)"
		if [ "$assoc_status" = "0" ]; then
			valid_ifnames="$(append_unique_word "$valid_ifnames" "$ifname")"
		fi

		for mac in $(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e '@.result[1].results[*].mac' 2>/dev/null || true); do
	mac="$(printf '%s' "$mac" | tr A-Z a-z)"
			mac_upper="$(printf '%s' "$mac" | tr a-z A-Z)"
			[ -n "$mac" ] || continue

			signal="$(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e "@.result[1].results[@.mac='${mac_upper}'].signal" 2>/dev/null || true)"
			[ -n "$signal" ] || signal="$(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e "@.result[1].results[@.mac='${mac}'].signal" 2>/dev/null || true)"
			noise="$(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e "@.result[1].results[@.mac='${mac_upper}'].noise" 2>/dev/null || true)"
			[ -n "$noise" ] || noise="$(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e "@.result[1].results[@.mac='${mac}'].noise" 2>/dev/null || true)"
			rx_rate="$(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e "@.result[1].results[@.mac='${mac_upper}'].rx.rate" 2>/dev/null || true)"
			[ -n "$rx_rate" ] || rx_rate="$(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e "@.result[1].results[@.mac='${mac}'].rx.rate" 2>/dev/null || true)"
			tx_rate="$(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e "@.result[1].results[@.mac='${mac_upper}'].tx.rate" 2>/dev/null || true)"
			[ -n "$tx_rate" ] || tx_rate="$(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e "@.result[1].results[@.mac='${mac}'].tx.rate" 2>/dev/null || true)"

			client_count=$((client_count + 1))
			json_add_object ""
			json_add_string mac "$mac"
			json_add_string ifname "$ifname"
			json_add_int signal "${signal:-0}"
			json_add_int noise "${noise:-0}"
			json_add_string rx_rate "$(kbps_to_mbit "${rx_rate:-0}")"
			json_add_string tx_rate "$(kbps_to_mbit "${tx_rate:-0}")"
			json_close_object
		done
	done
	json_close_array

	json_add_array ifnames
	for ifname in $valid_ifnames; do
		json_add_string "" "$ifname"
	done
	json_close_array
	record_assoc_ifnames "$key" "$ip" "$valid_ifnames"

	json_add_array host_macs
	json_close_array

	json_add_int client_count "$client_count"
	json_close_object
}

save_nodes() {
	local payload_arg="$1"
	local payload_json
	local sections section
	local idxs idx section_name
	local key mesh_mac ip name username password keep_password canon_key api scheme
	local seen_keys=" "

	payload_json="$(decode_save_payload "$payload_arg" 2>/dev/null || true)"
	if [ -z "$payload_json" ]; then
		json_init
		json_add_boolean ok 0
		json_add_string error "payload_decode_failed"
		json_dump
		return 1
	fi

	json_load "$payload_json" 2>/dev/null || {
		json_init
		json_add_boolean ok 0
		json_add_string error "invalid_payload"
		json_dump
		return 1
	}
	json_select nodes 2>/dev/null || {
		json_init
		json_add_boolean ok 0
		json_add_string error "invalid_payload"
		json_dump
		return 1;
	}

	EXISTING_MESH_CONFIG="$(uci -q show "$CONFIG_PKG" 2>/dev/null || true)"
	while uci -q delete "${CONFIG_PKG}.@mesh_node[0]" 2>/dev/null; do :; done

	json_get_keys idxs
	for idx in $idxs; do
		json_select "$idx"
		key=""
		mesh_mac=""
		ip=""
		name=""
		username=""
		password=""
		keep_password=""
		api=""
		scheme=""
		json_get_var key key
		json_get_var mesh_mac meshMac
		json_get_var ip ip
		json_get_var name name
		json_get_var username username
		json_get_var password password
		json_get_var keep_password keepPassword
		json_select ..

		[ -n "$mesh_mac" ] || continue
		canon_key="$(canon_mac "$mesh_mac" 2>/dev/null || true)"
		[ -n "$canon_key" ] || canon_key="$key"
		case "$seen_keys" in
			*" ${canon_key} "*) continue ;;
		esac
		seen_keys="${seen_keys}${canon_key} "
		case "$keep_password:$password" in
			1:*|true:*|yes:*|*:"$KEEP_PASSWORD_SENTINEL")
				password="$(find_existing_mesh_password "$canon_key" "$ip" "$mesh_mac")"
			;;
		esac
		api="$(find_existing_mesh_option "$canon_key" "$ip" "$mesh_mac" api)"
		scheme="$(find_existing_mesh_option "$canon_key" "$ip" "$mesh_mac" scheme)"
		section_name="$(uci -q add "$CONFIG_PKG" mesh_node)"
		uci -q set "${CONFIG_PKG}.${section_name}.key=$canon_key"
		uci -q set "${CONFIG_PKG}.${section_name}.mesh_mac=$(printf '%s' "$mesh_mac" | tr A-Z a-z)"
		[ -n "$ip" ] && uci -q set "${CONFIG_PKG}.${section_name}.ip=$ip"
		[ -n "$name" ] && uci -q set "${CONFIG_PKG}.${section_name}.name=$name"
		[ -n "$username" ] && uci -q set "${CONFIG_PKG}.${section_name}.username=$username"
		[ -n "$password" ] && uci -q set "${CONFIG_PKG}.${section_name}.password=$password"
		if valid_probe_api "$api"; then
			uci -q set "${CONFIG_PKG}.${section_name}.api=$api"
			[ -n "$scheme" ] && uci -q set "${CONFIG_PKG}.${section_name}.scheme=$scheme"
		fi
	done

	uci -q commit "$CONFIG_PKG" 2>/dev/null || true
	EXISTING_MESH_CONFIG=""
	rm -f "$CACHE_FILE" "$IFNAMES_CACHE_FILE" "$IFNAMES_FULL_STAMP" 2>/dev/null || true
	start_probe_refresh >/dev/null 2>&1 || true

	json_init
	json_add_boolean ok 1
	json_dump
}

file_mtime() {
	local file="$1"

	date -r "$file" +%s 2>/dev/null && return 0
	stat -c %Y "$file" 2>/dev/null && return 0
	printf '0\n'
}

probe_cache_stale() {
	local now mtime age

	[ -s "$CACHE_FILE" ] || return 0
	now="$(date +%s 2>/dev/null || printf '0')"
	mtime="$(file_mtime "$CACHE_FILE")"
	age=$((now - mtime))
	[ "$age" -lt 0 ] && age="$CACHE_TTL"
	[ "$age" -ge "$CACHE_TTL" ]
}

empty_probe_json() {
	printf '{"probes":[],"generated_at":0,"cache_ttl":%s,"cache_status":"refreshing"}\n' "$CACHE_TTL"
}

emit_probe_cache() {
	local status="${1:-fresh}"

	[ -s "$CACHE_FILE" ] || {
		empty_probe_json
		return 0
	}

	awk -v status="$status" '
		{
			sub(/}[[:space:]]*$/, ",\"cache_status\":\"" status "\"}")
			print
		}
	' "$CACHE_FILE"
}

generate_probe_json() {
	local sections section

	if ifname_full_scan_due; then
		IFNAMES_FULL_REFRESH=1
	else
		IFNAMES_FULL_REFRESH=0
	fi

	IFNAMES_CACHE_TMP="$TMPDIR_BASE/ifname_cache.$$"
	PROTOCOL_CACHE_TMP="$TMPDIR_BASE/protocol_cache.$$"
	: > "$IFNAMES_CACHE_TMP"
	: > "$PROTOCOL_CACHE_TMP"

	json_init
	json_add_array probes

	sections="$(uci -q show "$CONFIG_PKG" 2>/dev/null | sed -n "s/^${CONFIG_PKG}\\.\\([^.=]*\\)=mesh_node$/\\1/p" || true)"
	for section in $sections; do
		probe_one_node "$section"
	done

	json_close_array
	json_add_int generated_at "$(date +%s 2>/dev/null || printf '0')"
	json_add_int cache_ttl "$CACHE_TTL"
	json_dump
	apply_detected_protocols

	if [ -s "$IFNAMES_CACHE_TMP" ]; then
		chmod 600 "$IFNAMES_CACHE_TMP" 2>/dev/null || true
		mv "$IFNAMES_CACHE_TMP" "$IFNAMES_CACHE_FILE"
		if [ "$IFNAMES_FULL_REFRESH" = "1" ]; then
			date +%s > "$IFNAMES_FULL_STAMP" 2>/dev/null || true
			chmod 600 "$IFNAMES_FULL_STAMP" 2>/dev/null || true
		fi
	else
		rm -f "$IFNAMES_CACHE_TMP" 2>/dev/null || true
	fi
}

cleanup_probe_lock() {
	cleanup_probe_temps
	rm -rf "$LOCK_DIR" 2>/dev/null || true
	trap - EXIT INT TERM
}

run_probe_refresh() {
	local json tmp

	if ! mkdir "$LOCK_DIR" 2>/dev/null; then
		if [ -s "$CACHE_FILE" ]; then
			emit_probe_cache refreshing
		else
			empty_probe_json
		fi
		return 0
	fi

	trap cleanup_probe_lock EXIT INT TERM
	json="$(generate_probe_json)"
	if [ -n "$json" ]; then
		tmp="$CACHE_FILE.$$"
		printf '%s\n' "$json" > "$tmp"
		chmod 600 "$tmp" 2>/dev/null || true
		mv "$tmp" "$CACHE_FILE"
	fi
	cleanup_probe_lock
	printf '%s\n' "$json"
}

start_probe_refresh() {
	[ ! -d "$LOCK_DIR" ] || return 0
	( "$0" probe-refresh >/dev/null 2>&1 </dev/null & )
	return 0
}

probe_cached() {
	local status="fresh"

	if probe_cache_stale; then
		status="stale_refreshing"
		start_probe_refresh >/dev/null 2>&1 || true
	elif [ -d "$LOCK_DIR" ]; then
		status="refreshing"
	fi

	if [ -s "$CACHE_FILE" ]; then
		emit_probe_cache "$status"
	else
		empty_probe_json
	fi
}

main() {
	local action="${1:-probe}"
	local payload_b64="${2:-}"

	case "$action" in
		save)
			save_nodes "$payload_b64"
		;;
		probe-refresh|probe-run|probe-sync)
			run_probe_refresh
		;;
		detect|probe-detect)
			run_probe_refresh
		;;
		probe-start)
			start_probe_refresh >/dev/null 2>&1 || true
			probe_cached
		;;
		probe|*)
			probe_cached
		;;
	esac
}

main "$@"
