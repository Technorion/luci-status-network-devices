#!/bin/sh

set -e

. /usr/share/libubox/jshn.sh

CONFIG_PKG="network_devices"
TMPDIR_BASE="${TMPDIR:-/tmp}/network_devices_mesh"

mkdir -p "$TMPDIR_BASE"

canon_mac() {
	local mac="${1:-}"
	local first rest canon_first

	mac="$(printf '%s' "$mac" | tr '[:upper:]' '[:lower:]')"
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

json_call() {
	local ip="$1"
	local body_file="$2"
	curl -fsS --max-time 5 \
		-H 'Content-Type: application/json' \
		--data @"$body_file" \
		"http://${ip}/ubus/" 2>/dev/null || true
}

remote_login() {
	local ip="$1"
	local user="$2"
	local pass="$3"
	local body_file="$TMPDIR_BASE/login.$$.json"
	local resp token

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

	resp="$(json_call "$ip" "$body_file")"
	rm -f "$body_file"

	[ -n "$resp" ] || return 1
	token="$(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e '@.result[1].ubus_rpc_session' 2>/dev/null || true)"
	[ -n "$token" ] || return 1

	printf '%s\n' "$token"
}

remote_assoclist() {
	local ip="$1"
	local token="$2"
	local ifname="$3"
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

	json_call "$ip" "$body_file"
	rm -f "$body_file"
}

remote_hosthints() {
	local ip="$1"
	local token="$2"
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

	json_call "$ip" "$body_file"
	rm -f "$body_file"
}

remote_system_board() {
	local ip="$1"
	local token="$2"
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

	json_call "$ip" "$body_file"
	rm -f "$body_file"
}

pick_remote_name() {
	local fallback_name="$1"
	local remote_hostname="$2"
	local remote_model="$3"
	local chosen=""

	case "$(printf '%s' "$remote_hostname" | tr '[:upper:]' '[:lower:]')" in
		""|"openwrt"|"routerich")
			remote_hostname=""
		;;
	esac

	case "$(printf '%s' "$fallback_name" | tr '[:upper:]' '[:lower:]')" in
		""|mesh\ *|mac\ *|"без имени")
			fallback_name=""
		;;
	esac

	chosen="$remote_hostname"
	[ -n "$chosen" ] || chosen="$remote_model"
	[ -n "$chosen" ] || chosen="$fallback_name"
	[ -n "$chosen" ] || chosen="Mesh node"

	printf '%s\n' "$chosen"
}

probe_one_node() {
	local section="$1"
	local key ip user pass name mesh_mac
	local token auth_ok error client_count
	local ifname resp mac signal noise rx_rate tx_rate mac_upper host_resp host_macs
	local board_resp remote_hostname remote_model

	key="$(uci -q get "${CONFIG_PKG}.${section}.key" 2>/dev/null || true)"
	ip="$(uci -q get "${CONFIG_PKG}.${section}.ip" 2>/dev/null || true)"
	user="$(uci -q get "${CONFIG_PKG}.${section}.username" 2>/dev/null || true)"
	pass="$(uci -q get "${CONFIG_PKG}.${section}.password" 2>/dev/null || true)"
	name="$(uci -q get "${CONFIG_PKG}.${section}.name" 2>/dev/null || true)"
	mesh_mac="$(uci -q get "${CONFIG_PKG}.${section}.mesh_mac" 2>/dev/null || true)"
	[ -n "$ip" ] || ip="$(discover_ip_by_mesh_mac "$mesh_mac")"
	auth_ok=0
	error=""
	client_count=0

	if [ -z "$ip" ] || [ -z "$user" ] || [ -z "$pass" ]; then
		json_add_object ""
		json_add_string key "$key"
		json_add_string ip "$ip"
		json_add_string name "$name"
		json_add_string mesh_mac "$mesh_mac"
		json_add_string username "$user"
		json_add_string password "$pass"
		json_add_boolean auth_ok 0
		json_add_string error "missing_credentials"
		json_add_int client_count 0
		json_close_object
		return
	fi

	token="$(remote_login "$ip" "$user" "$pass" || true)"

	if [ -z "$token" ]; then
		json_add_object ""
		json_add_string key "$key"
		json_add_string ip "$ip"
		json_add_string name "$name"
		json_add_string mesh_mac "$mesh_mac"
		json_add_string username "$user"
		json_add_string password "$pass"
		json_add_boolean auth_ok 0
		json_add_string error "auth_failed"
		json_add_int client_count 0
		json_close_object
		return
	fi

	board_resp="$(remote_system_board "$ip" "$token")"
	remote_hostname="$(printf '%s' "$board_resp" | jsonfilter -q -s "$board_resp" -e '@.result[1].hostname' 2>/dev/null || true)"
	remote_model="$(printf '%s' "$board_resp" | jsonfilter -q -s "$board_resp" -e '@.result[1].model' 2>/dev/null || true)"
	name="$(pick_remote_name "$name" "$remote_hostname" "$remote_model")"

	json_add_object ""
	json_add_string key "$key"
	json_add_string ip "$ip"
	json_add_string name "$name"
	json_add_string mesh_mac "$mesh_mac"
	json_add_string username "$user"
	json_add_string password "$pass"

	json_add_boolean auth_ok 1
	json_add_string error ""

	json_add_array clients
	for ifname in phy0-ap0 phy1-ap0 wlan0 wlan1 ra0 rai0 wl0-ap0 wl1-ap0; do
		resp="$(remote_assoclist "$ip" "$token" "$ifname")"
		[ -n "$resp" ] || continue

		for mac in $(printf '%s' "$resp" | jsonfilter -q -s "$resp" -e '@.result[1].results[*].mac' 2>/dev/null || true); do
			mac="$(printf '%s' "$mac" | tr '[:upper:]' '[:lower:]')"
			mac_upper="$(printf '%s' "$mac" | tr '[:lower:]' '[:upper:]')"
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

	host_resp="$(remote_hosthints "$ip" "$token")"
	json_add_array host_macs
	for mac in $(printf '%s' "$host_resp" | grep -oE '"([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}"' | tr -d '"' | tr '[:upper:]' '[:lower:]' | sort -u); do
		[ -n "$mac" ] || continue
		json_add_string "" "$mac"
	done
	json_close_array

	json_add_int client_count "$client_count"
	json_close_object
}

save_nodes() {
	local payload_b64="$1"
	local payload_json
	local sections section
	local idxs idx section_name
	local key mesh_mac ip name username password canon_key
	local seen_keys=" "

	payload_json="$(printf '%s' "$payload_b64" | base64 -d 2>/dev/null || true)"
	[ -n "$payload_json" ] || payload_json='{"nodes":[]}'

	while uci -q delete "${CONFIG_PKG}.@mesh_node[0]" 2>/dev/null; do :; done

	json_load "$payload_json"
	json_select nodes 2>/dev/null || {
		uci -q commit "$CONFIG_PKG" 2>/dev/null || true
		json_init
		json_add_boolean ok 0
		json_add_string error "invalid_payload"
		json_dump
		return 1;
	}

	json_get_keys idxs
	for idx in $idxs; do
		json_select "$idx"
		json_get_var key key
		json_get_var mesh_mac meshMac
		json_get_var ip ip
		json_get_var name name
		json_get_var username username
		json_get_var password password
		json_select ..

		[ -n "$mesh_mac" ] || continue
		canon_key="$(canon_mac "$mesh_mac" 2>/dev/null || true)"
		[ -n "$canon_key" ] || canon_key="$key"
		case "$seen_keys" in
			*" ${canon_key} "*) continue ;;
		esac
		seen_keys="${seen_keys}${canon_key} "
		section_name="$(uci -q add "$CONFIG_PKG" mesh_node)"
		uci -q set "${CONFIG_PKG}.${section_name}.key=$canon_key"
		uci -q set "${CONFIG_PKG}.${section_name}.mesh_mac=$(printf '%s' "$mesh_mac" | tr '[:upper:]' '[:lower:]')"
		[ -n "$ip" ] && uci -q set "${CONFIG_PKG}.${section_name}.ip=$ip"
		[ -n "$name" ] && uci -q set "${CONFIG_PKG}.${section_name}.name=$name"
		[ -n "$username" ] && uci -q set "${CONFIG_PKG}.${section_name}.username=$username"
		[ -n "$password" ] && uci -q set "${CONFIG_PKG}.${section_name}.password=$password"
	done

	uci -q commit "$CONFIG_PKG" 2>/dev/null || true

	json_init
	json_add_boolean ok 1
	json_dump
}

main() {
	local sections section
	local action="${1:-probe}"
	local payload_b64="${2:-}"

	if [ "$action" = "save" ]; then
		save_nodes "$payload_b64"
		return
	fi

	json_init
	json_add_array probes

	sections="$(uci -q show "$CONFIG_PKG" 2>/dev/null | sed -n "s/^${CONFIG_PKG}\\.\\([^.=]*\\)=mesh_node$/\\1/p" || true)"
	for section in $sections; do
		probe_one_node "$section"
	done

	json_close_array
	json_dump
}

main "$@"
