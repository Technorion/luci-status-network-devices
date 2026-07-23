#!/bin/sh

set -e

. /usr/share/libubox/jshn.sh

DHCP_CONFIG_PKG="dhcp"
HINT_CONFIG_PKG="network_devices"
QOSIFY_CONFIG_PKG="qosify"
FIREWALL_CONFIG_PKG="firewall"
ZEROBLOCK_PRIORITY_LUA="/usr/libexec/network-devices/priority_zeroblock.lua"
ZEROBLOCK_PRIORITY_NFT_TABLE="network_devices_priority"
ZEROBLOCK_PRIORITY_HIGH_MARK="0x40010000"
ZEROBLOCK_PRIORITY_VERY_HIGH_MARK="0x40020000"
ZEROBLOCK_PRIORITY_BASE_MARK="0x40000000"
QOSIFY_RULE_FILE="/etc/qosify/99-network-devices-priority.conf"
QOSIFY_FALLBACK_RATE="95mbit"
QOSIFY_HIGH_CLASS="network_devices_high"
QOSIFY_VERY_HIGH_CLASS="network_devices_very_high"
STATE_SECTION="state"
STATE_IFACE_PREFIX="state_iface"
QOSIFY_MANAGED_SECTION_PREFIX="network_devices_qos"

json_error() {
	local error="${1:-unknown_error}"

	json_init
	json_add_boolean ok 0
	json_add_string error "$error"
	json_dump
}

canon_mac() {
	local mac="${1:-}"
	local first rest canon_first

	mac="$(printf '%s' "$mac" | tr '[:upper:]' '[:lower:]')"
	[ -n "$mac" ] || return 1
	printf '%s' "$mac" | grep -Eq '^([0-9a-f]{2}:){5}[0-9a-f]{2}$' || return 1

	first="${mac%%:*}"
	rest="${mac#*:}"
	canon_first="$(printf '%02x' "$((0x$first & 0xfd))")"
	printf '%s:%s\n' "$canon_first" "$rest"
}

is_valid_priority() {
	case "${1:-}" in
	standard|high|very_high)
		return 0
	;;
	esac

	return 1
}

is_valid_ipv4() {
	local value="${1:-}"

	[ -n "$value" ] || return 1
	printf '%s' "$value" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$'
}

is_tailnet_ipv4() {
	local value="${1:-}"
	local first second

	is_valid_ipv4 "$value" || return 1
	first="${value%%.*}"
	second="${value#*.}"
	second="${second%%.*}"
	[ "$first" = "100" ] || return 1
	[ "$second" -ge 64 ] 2>/dev/null && [ "$second" -le 127 ] 2>/dev/null
}

is_valid_hostname_label() {
	local name="${1:-}"

	[ -n "$name" ] || return 1
	[ "${#name}" -le 63 ] || return 1
	printf '%s' "$name" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9_-]{0,61}[A-Za-z0-9])?$'
}

sanitize_key() {
	printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_]/_/g'
}

state_iface_section_name() {
	printf '%s_%s\n' "$STATE_IFACE_PREFIX" "$(sanitize_key "$1")"
}

managed_qosify_section_name() {
	printf '%s_%s\n' "$QOSIFY_MANAGED_SECTION_PREFIX" "$(sanitize_key "$1")"
}

is_excluded_uplink_name() {
	case "${1:-}" in
	lan|loopback|wan6)
		return 0
	;;
	esac

	return 1
}

is_excluded_uplink_proto() {
	case "${1:-}" in
	""|dhcpv6|none|unmanaged)
		return 0
	;;
	esac

	return 1
}

is_transport_uplink_proto() {
	case "${1:-}" in
	dhcp|static|pppoe|qmi|ncm|mbim|3g|4g|dhcpv4|wireguard|amneziawg|openvpn)
		return 0
	;;
	esac

	return 1
}

looks_like_uplink_name() {
	printf '%s' "${1:-}" | grep -Eqi '(^|_)(wan|wwan|modem|lte|mobile|cellular|internet|uplink|usbwan|awg|wg|vpn|ovpn|tun)($|_)'
}

list_default_route_devices() {
	{
		ip -4 route show default 2>/dev/null || true
		ip -6 route show default 2>/dev/null || true
	} | awk '
		{
			for (i = 1; i <= NF; i++) {
				if ($i == "dev" && $(i + 1) != "") {
					print $(i + 1)
				}
			}
		}
	' | sort -u
}

list_network_interface_sections() {
	uci -q show network 2>/dev/null | sed -n 's/^network\.\([^.=]*\)=interface$/\1/p'
}

list_candidate_uplink_interfaces() {
	local defaults section proto status_json l3_device device up available
	local tmp candidates_tmp

	defaults="$(list_default_route_devices)"
	tmp="$(mktemp)"

	for section in $(list_network_interface_sections); do
		is_excluded_uplink_name "$section" && continue

		proto="$(uci -q get "network.${section}.proto" 2>/dev/null || true)"
		is_excluded_uplink_proto "$proto" && continue

		status_json="$(ifstatus "$section" 2>/dev/null || true)"
		l3_device="$(printf '%s' "$status_json" | jsonfilter -e '@.l3_device' 2>/dev/null || true)"
		device="$(printf '%s' "$status_json" | jsonfilter -e '@.device' 2>/dev/null || true)"
		up="$(printf '%s' "$status_json" | jsonfilter -e '@.up' 2>/dev/null || true)"
		available="$(printf '%s' "$status_json" | jsonfilter -e '@.available' 2>/dev/null || true)"
		[ -n "$device" ] || device="$(uci -q get "network.${section}.device" 2>/dev/null || true)"
		[ -n "$device" ] || device="$(uci -q get "network.${section}.ifname" 2>/dev/null || true)"

		if printf '%s\n' "$defaults" | grep -Fxq "$l3_device" || printf '%s\n' "$defaults" | grep -Fxq "$device"; then
			printf '%s\n' "$section" >> "$tmp"
			continue
		fi

		if looks_like_uplink_name "$section" && is_transport_uplink_proto "$proto"; then
			printf '%s\n' "$section" >> "$tmp"
			continue
		fi

		if [ "$up" = "true" ] && [ "$available" = "true" ] && is_transport_uplink_proto "$proto" && { [ -n "$l3_device" ] || [ -n "$device" ]; }; then
			printf '%s\n' "$section" >> "$tmp"
		fi
	done

	candidates_tmp="$(sort -u "$tmp" 2>/dev/null || true)"
	rm -f "$tmp"
	printf '%s\n' "$candidates_tmp" | sed '/^$/d'
}

ensure_hint_package() {
	[ -f "/etc/config/${HINT_CONFIG_PKG}" ] || touch "/etc/config/${HINT_CONFIG_PKG}"
}

ensure_state_section() {
	ensure_hint_package
	if ! uci -q get "${HINT_CONFIG_PKG}.${STATE_SECTION}" >/dev/null 2>&1; then
		uci -q set "${HINT_CONFIG_PKG}.${STATE_SECTION}=state"
	fi
}

get_state_value() {
	uci -q get "${HINT_CONFIG_PKG}.${STATE_SECTION}.${1}" 2>/dev/null || true
}

set_state_value() {
	uci -q set "${HINT_CONFIG_PKG}.${STATE_SECTION}.${1}=${2}"
}

set_or_delete_option() {
	local pkg="$1"
	local section="$2"
	local option="$3"
	local value="$4"

	if [ "$value" = "__unset__" ] || [ -z "$value" ]; then
		uci -q delete "${pkg}.${section}.${option}" 2>/dev/null || true
	else
		uci -q set "${pkg}.${section}.${option}=${value}"
	fi
}

pick_hint_section() {
	local target_ip="$1"
	local target_mac="$2"
	local target_canon="$3"
	local section current_ip current_mac current_canon

	for section in $(uci -q show "$HINT_CONFIG_PKG" 2>/dev/null | sed -n "s/^${HINT_CONFIG_PKG}\.\([^.=]*\)=device_hint$/\1/p"); do
		current_ip="$(uci -q get "${HINT_CONFIG_PKG}.${section}.ip" 2>/dev/null || true)"
		current_mac="$(uci -q get "${HINT_CONFIG_PKG}.${section}.mac" 2>/dev/null | tr '[:upper:]' '[:lower:]' | awk '{print $1}' || true)"
		current_canon="$(canon_mac "$current_mac" 2>/dev/null || true)"

		if [ -n "$target_ip" ] && [ "$current_ip" = "$target_ip" ]; then
			printf '%s\n' "$section"
			return 0
		fi

		if [ -n "$target_mac" ] && [ "$current_mac" = "$target_mac" ]; then
			printf '%s\n' "$section"
			return 0
		fi

		if [ -n "$target_canon" ] && [ -n "$current_canon" ] && [ "$current_canon" = "$target_canon" ]; then
			printf '%s\n' "$section"
			return 0
		fi
	done

	return 1
}

pick_dhcp_section() {
	local target_ip="$1"
	local target_mac="$2"
	local target_canon="$3"
	local section current_ip current_mac current_canon

	for section in $(uci -q show "$DHCP_CONFIG_PKG" 2>/dev/null | sed -n "s/^${DHCP_CONFIG_PKG}\.\([^.=]*\)=host$/\1/p"); do
		current_ip="$(uci -q get "${DHCP_CONFIG_PKG}.${section}.ip" 2>/dev/null || true)"
		current_mac="$(uci -q get "${DHCP_CONFIG_PKG}.${section}.mac" 2>/dev/null | tr '[:upper:]' '[:lower:]' | awk '{print $1}' || true)"
		current_canon="$(canon_mac "$current_mac" 2>/dev/null || true)"

		if [ -n "$target_ip" ] && [ "$current_ip" = "$target_ip" ]; then
			printf '%s\n' "$section"
			return 0
		fi

		if [ -n "$target_mac" ] && [ "$current_mac" = "$target_mac" ]; then
			printf '%s\n' "$section"
			return 0
		fi

		if [ -n "$target_canon" ] && [ -n "$current_canon" ] && [ "$current_canon" = "$target_canon" ]; then
			printf '%s\n' "$section"
			return 0
		fi
	done

	return 1
}

find_qosify_interface_section() {
	local iface_name="$1"
	local section
	local name

	for section in $(uci -q show "$QOSIFY_CONFIG_PKG" 2>/dev/null | sed -n "s/^${QOSIFY_CONFIG_PKG}\.\([^.=]*\)=interface$/\1/p"); do
		name="$(uci -q get "${QOSIFY_CONFIG_PKG}.${section}.name" 2>/dev/null || true)"
		if [ "$name" = "$iface_name" ]; then
			printf '%s\n' "$section"
			return 0
		fi
	done

	return 1
}

ensure_qosify_interface_section() {
	local iface_name="$1"
	local section

	section="$(find_qosify_interface_section "$iface_name" || true)"
	if [ -n "$section" ]; then
		printf '%s\t0\n' "$section"
		return 0
	fi

	section="$(managed_qosify_section_name "$iface_name")"
	uci -q set "${QOSIFY_CONFIG_PKG}.${section}=interface"
	uci -q set "${QOSIFY_CONFIG_PKG}.${section}.name=${iface_name}"
	printf '%s\t1\n' "$section"
}

save_global_state() {
	ensure_state_section

	if [ "$(get_state_value firewall_saved)" = "1" ]; then
		return 0
	fi

	set_state_value firewall_saved 1
	set_state_value firewall_flow_offloading "$(uci -q get "${FIREWALL_CONFIG_PKG}.@defaults[0].flow_offloading" 2>/dev/null || printf '__unset__')"
	set_state_value firewall_flow_offloading_hw "$(uci -q get "${FIREWALL_CONFIG_PKG}.@defaults[0].flow_offloading_hw" 2>/dev/null || printf '__unset__')"
	uci -q commit "$HINT_CONFIG_PKG"
}

restore_global_state() {
	if [ "$(get_state_value firewall_saved)" != "1" ]; then
		return 0
	fi

	set_or_delete_option "$FIREWALL_CONFIG_PKG" "@defaults[0]" flow_offloading "$(get_state_value firewall_flow_offloading)"
	set_or_delete_option "$FIREWALL_CONFIG_PKG" "@defaults[0]" flow_offloading_hw "$(get_state_value firewall_flow_offloading_hw)"

	uci -q delete "${HINT_CONFIG_PKG}.${STATE_SECTION}" 2>/dev/null || true
	uci -q commit "$HINT_CONFIG_PKG" 2>/dev/null || true
	uci -q commit "$FIREWALL_CONFIG_PKG" 2>/dev/null || true
}

save_interface_state() {
	local iface_name="$1"
	local qsection="$2"
	local created="$3"
	local state_section

	state_section="$(state_iface_section_name "$iface_name")"
	ensure_hint_package

	if [ "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.saved" 2>/dev/null || true)" = "1" ]; then
		return 0
	fi

	uci -q set "${HINT_CONFIG_PKG}.${state_section}=state_iface"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.iface=${iface_name}"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.saved=1"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_section=${qsection}"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_section_created=${created}"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_disabled=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.disabled" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_bandwidth_up=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.bandwidth_up" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_bandwidth_down=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.bandwidth_down" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_ingress=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.ingress" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_egress=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.egress" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_mode=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.mode" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_nat=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.nat" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_host_isolate=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.host_isolate" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_autorate_ingress=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.autorate_ingress" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_overhead_type=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.overhead_type" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_ingress_options=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.ingress_options" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_egress_options=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.egress_options" 2>/dev/null || printf '__unset__')"
	uci -q set "${HINT_CONFIG_PKG}.${state_section}.qosify_options=$(uci -q get "${QOSIFY_CONFIG_PKG}.${qsection}.options" 2>/dev/null || printf '__unset__')"
	uci -q commit "$HINT_CONFIG_PKG"
}

list_saved_interface_state_sections() {
	uci -q show "$HINT_CONFIG_PKG" 2>/dev/null | sed -n "s/^${HINT_CONFIG_PKG}\.\([^.=]*\)=state_iface$/\1/p"
}

restore_interface_state_section() {
	local state_section="$1"
	local qsection created

	[ -n "$state_section" ] || return 0

	qsection="$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_section" 2>/dev/null || true)"
	created="$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_section_created" 2>/dev/null || true)"

	if [ -n "$qsection" ]; then
		if [ "$created" = "1" ]; then
			uci -q delete "${QOSIFY_CONFIG_PKG}.${qsection}" 2>/dev/null || true
		else
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" disabled "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_disabled" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" bandwidth_up "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_bandwidth_up" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" bandwidth_down "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_bandwidth_down" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" ingress "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_ingress" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" egress "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_egress" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" mode "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_mode" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" nat "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_nat" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" host_isolate "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_host_isolate" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" autorate_ingress "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_autorate_ingress" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" overhead_type "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_overhead_type" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" ingress_options "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_ingress_options" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" egress_options "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_egress_options" 2>/dev/null || true)"
			set_or_delete_option "$QOSIFY_CONFIG_PKG" "$qsection" options "$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.qosify_options" 2>/dev/null || true)"
		fi
	fi

	uci -q delete "${HINT_CONFIG_PKG}.${state_section}" 2>/dev/null || true
}

restore_all_interface_states() {
	local state_section

	for state_section in $(list_saved_interface_state_sections); do
		restore_interface_state_section "$state_section"
	done

	uci -q commit "$HINT_CONFIG_PKG" 2>/dev/null || true
	uci -q commit "$QOSIFY_CONFIG_PKG" 2>/dev/null || true
}

ensure_qosify_classes() {
	uci -q set "${QOSIFY_CONFIG_PKG}.${QOSIFY_HIGH_CLASS}=class"
	uci -q set "${QOSIFY_CONFIG_PKG}.${QOSIFY_HIGH_CLASS}.ingress=AF41"
	uci -q set "${QOSIFY_CONFIG_PKG}.${QOSIFY_HIGH_CLASS}.egress=AF41"

	uci -q set "${QOSIFY_CONFIG_PKG}.${QOSIFY_VERY_HIGH_CLASS}=class"
	uci -q set "${QOSIFY_CONFIG_PKG}.${QOSIFY_VERY_HIGH_CLASS}.ingress=CS5"
	uci -q set "${QOSIFY_CONFIG_PKG}.${QOSIFY_VERY_HIGH_CLASS}.egress=CS5"
}

write_qosify_rules() {
	local tmp
	local section priority ip count=0 class_name

	tmp="$(mktemp)"

	for section in $(uci -q show "$HINT_CONFIG_PKG" 2>/dev/null | sed -n "s/^${HINT_CONFIG_PKG}\.\([^.=]*\)=device_hint$/\1/p"); do
		priority="$(uci -q get "${HINT_CONFIG_PKG}.${section}.priority_level" 2>/dev/null || true)"
		ip="$(uci -q get "${HINT_CONFIG_PKG}.${section}.ip" 2>/dev/null || true)"

		is_valid_ipv4 "$ip" || continue

		case "$priority" in
			high)
				class_name="$QOSIFY_HIGH_CLASS"
			;;
			very_high)
				class_name="$QOSIFY_VERY_HIGH_CLASS"
			;;
			*)
				continue
			;;
		esac

		printf '%s\t%s\n' "$ip" "$class_name" >> "$tmp"
		count=$((count + 1))
	done

	if [ "$count" -gt 0 ]; then
		sort -u "$tmp" > "${tmp}.sorted"
		mv "${tmp}.sorted" "$QOSIFY_RULE_FILE"
	else
		rm -f "$QOSIFY_RULE_FILE"
	fi

	rm -f "$tmp"
	printf '%s\n' "$count"
}

reload_qos_stack() {
	/etc/init.d/firewall restart >/dev/null 2>&1 || /etc/init.d/firewall reload >/dev/null 2>&1 || true
	/etc/init.d/qosify restart >/dev/null 2>&1 || /etc/init.d/qosify reload >/dev/null 2>&1 || true
}

build_priority_ip_list() {
	local wanted="$1"
	local section priority ip

	for section in $(uci -q show "$HINT_CONFIG_PKG" 2>/dev/null | sed -n "s/^${HINT_CONFIG_PKG}\.\([^.=]*\)=device_hint$/\1/p"); do
		priority="$(uci -q get "${HINT_CONFIG_PKG}.${section}.priority_level" 2>/dev/null || true)"
		ip="$(uci -q get "${HINT_CONFIG_PKG}.${section}.ip" 2>/dev/null || true)"
		[ "$priority" = "$wanted" ] || continue
		is_valid_ipv4 "$ip" || continue
		printf '%s/32\n' "$ip"
	done | sort -u
}

clear_zeroblock_priority_nft() {
	nft delete table inet "$ZEROBLOCK_PRIORITY_NFT_TABLE" >/dev/null 2>&1 || true
}

apply_zeroblock_priority_nft() {
	local tmp

	tmp="$(mktemp)"
	cat > "$tmp" <<EOF
table inet $ZEROBLOCK_PRIORITY_NFT_TABLE {
	chain output {
		type route hook output priority -151; policy accept;
		meta mark $ZEROBLOCK_PRIORITY_HIGH_MARK meta nfproto ipv4 ip dscp set af41 meta mark set $ZEROBLOCK_PRIORITY_BASE_MARK
		meta mark $ZEROBLOCK_PRIORITY_HIGH_MARK meta nfproto ipv6 ip6 dscp set af41 meta mark set $ZEROBLOCK_PRIORITY_BASE_MARK
		meta mark $ZEROBLOCK_PRIORITY_VERY_HIGH_MARK meta nfproto ipv4 ip dscp set cs5 meta mark set $ZEROBLOCK_PRIORITY_BASE_MARK
		meta mark $ZEROBLOCK_PRIORITY_VERY_HIGH_MARK meta nfproto ipv6 ip6 dscp set cs5 meta mark set $ZEROBLOCK_PRIORITY_BASE_MARK
	}
}
EOF

	if ! nft -f "$tmp" >/dev/null 2>&1; then
		rm -f "$tmp"
		return 1
	fi

	rm -f "$tmp"
	return 0
}

reload_singbox_runtime() {
	local pid

	pid="$(pidof sing-box 2>/dev/null || true)"
	[ -n "$pid" ] || return 0

	kill -HUP $pid >/dev/null 2>&1 || true
}

apply_zeroblock_priority_runtime() {
	local high_ips very_high_ips summary changed patched_selectors

	if [ ! -f "$ZEROBLOCK_PRIORITY_LUA" ] || [ ! -f /tmp/zeroblock/sing-box.d/30-outbounds.json ] || [ ! -f /tmp/zeroblock/sing-box.d/40-route.json ]; then
		clear_zeroblock_priority_nft
		return 0
	fi

	high_ips="$(build_priority_ip_list high | tr '\n' ' ' | sed 's/[[:space:]]*$//')"
	very_high_ips="$(build_priority_ip_list very_high | tr '\n' ' ' | sed 's/[[:space:]]*$//')"
	summary="$(
		NDP_HIGH_IPS="$high_ips" \
		NDP_VERY_HIGH_IPS="$very_high_ips" \
		lua "$ZEROBLOCK_PRIORITY_LUA" 2>/dev/null || true
	)"

	changed="$(printf '%s' "$summary" | jsonfilter -e '@.changed' 2>/dev/null || printf 'false')"
	patched_selectors="$(printf '%s' "$summary" | jsonfilter -e '@.patched_selectors' 2>/dev/null || printf '0')"

	if [ "$patched_selectors" -gt 0 ] 2>/dev/null; then
		apply_zeroblock_priority_nft || true
	else
		clear_zeroblock_priority_nft
	fi

	if [ "$changed" = "true" ]; then
		reload_singbox_runtime
	fi
}

cleanup_zeroblock_priority_runtime() {
	local summary changed

	if [ -f "$ZEROBLOCK_PRIORITY_LUA" ] && [ -f /tmp/zeroblock/sing-box.d/30-outbounds.json ] && [ -f /tmp/zeroblock/sing-box.d/40-route.json ]; then
		summary="$(
			NDP_HIGH_IPS="" \
			NDP_VERY_HIGH_IPS="" \
			lua "$ZEROBLOCK_PRIORITY_LUA" 2>/dev/null || true
		)"
		changed="$(printf '%s' "$summary" | jsonfilter -e '@.changed' 2>/dev/null || printf 'false')"
		if [ "$changed" = "true" ]; then
			reload_singbox_runtime
		fi
	fi

	clear_zeroblock_priority_nft
}

configure_qosify_interface() {
	local iface_name="$1"
	local interface_info qsection created

	interface_info="$(ensure_qosify_interface_section "$iface_name")"
	qsection="${interface_info%%	*}"
	created="${interface_info##*	}"

	save_interface_state "$iface_name" "$qsection" "$created"

	uci -q set "${QOSIFY_CONFIG_PKG}.${qsection}.disabled=0"
	uci -q set "${QOSIFY_CONFIG_PKG}.${qsection}.name=${iface_name}"
	uci -q set "${QOSIFY_CONFIG_PKG}.${qsection}.bandwidth_up=${QOSIFY_FALLBACK_RATE}"
	uci -q set "${QOSIFY_CONFIG_PKG}.${qsection}.bandwidth_down=${QOSIFY_FALLBACK_RATE}"
	uci -q set "${QOSIFY_CONFIG_PKG}.${qsection}.overhead_type=none"
	uci -q set "${QOSIFY_CONFIG_PKG}.${qsection}.ingress=1"
	uci -q set "${QOSIFY_CONFIG_PKG}.${qsection}.egress=1"
	uci -q set "${QOSIFY_CONFIG_PKG}.${qsection}.mode=diffserv4"
	uci -q set "${QOSIFY_CONFIG_PKG}.${qsection}.nat=1"
	uci -q set "${QOSIFY_CONFIG_PKG}.${qsection}.host_isolate=1"
	uci -q set "${QOSIFY_CONFIG_PKG}.${qsection}.autorate_ingress=0"
}

reconcile_qosify_interfaces() {
	local candidates="$1"
	local iface_name state_section saved_iface found

	for iface_name in $candidates; do
		configure_qosify_interface "$iface_name"
	done

	for state_section in $(list_saved_interface_state_sections); do
		saved_iface="$(uci -q get "${HINT_CONFIG_PKG}.${state_section}.iface" 2>/dev/null || true)"
		found=0

		for iface_name in $candidates; do
			if [ "$iface_name" = "$saved_iface" ]; then
				found=1
				break
			fi
		done

		[ "$found" = "1" ] || restore_interface_state_section "$state_section"
	done
}

apply_priority_state() {
	local active_count candidates

	[ -x /usr/sbin/qosify ] || {
		json_error "qosify_missing"
		return 1
	}

	active_count="$(write_qosify_rules)"

	if [ "$active_count" -gt 0 ]; then
		candidates="$(list_candidate_uplink_interfaces)"
		[ -n "$candidates" ] || candidates="wan"

		save_global_state
		ensure_qosify_classes
		reconcile_qosify_interfaces "$candidates"
		uci -q commit "$QOSIFY_CONFIG_PKG"

		uci -q set "${FIREWALL_CONFIG_PKG}.@defaults[0].flow_offloading=0"
		uci -q set "${FIREWALL_CONFIG_PKG}.@defaults[0].flow_offloading_hw=0"
		uci -q commit "$FIREWALL_CONFIG_PKG"
	else
		restore_all_interface_states
		restore_global_state
	fi

	reload_qos_stack
	apply_zeroblock_priority_runtime
	printf '%s\n' "$active_count"
}

ensure_static_lease() {
	local ip="$1"
	local mac="$2"
	local host_name="$3"
	local canon section

	is_valid_ipv4 "$ip" || return 0
	canon="$(canon_mac "$mac" 2>/dev/null || true)"
	[ -n "$canon" ] || return 0

	section="$(pick_dhcp_section "$ip" "$mac" "$canon" || true)"
	if [ -z "$section" ]; then
		section="$(uci -q add "$DHCP_CONFIG_PKG" host)"
	fi

	uci -q set "${DHCP_CONFIG_PKG}.${section}.ip=${ip}"
	uci -q set "${DHCP_CONFIG_PKG}.${section}.mac=${mac}"
	if is_valid_hostname_label "$host_name"; then
		uci -q set "${DHCP_CONFIG_PKG}.${section}.name=${host_name}"
		uci -q set "${DHCP_CONFIG_PKG}.${section}.dns=1"
	fi
	uci -q commit "$DHCP_CONFIG_PKG"
	/etc/init.d/dnsmasq reload >/dev/null 2>&1 || true
}

prune_hint_section_if_empty() {
	local section="$1"
	local link_type via_label mesh_node_ip priority_level

	[ -n "$section" ] || return 0

	link_type="$(uci -q get "${HINT_CONFIG_PKG}.${section}.link_type" 2>/dev/null || true)"
	via_label="$(uci -q get "${HINT_CONFIG_PKG}.${section}.via_label" 2>/dev/null || true)"
	mesh_node_ip="$(uci -q get "${HINT_CONFIG_PKG}.${section}.mesh_node_ip" 2>/dev/null || true)"
	priority_level="$(uci -q get "${HINT_CONFIG_PKG}.${section}.priority_level" 2>/dev/null || true)"

	if [ -n "$link_type" ] || [ -n "$via_label" ] || [ -n "$mesh_node_ip" ] || [ -n "$priority_level" ]; then
		return 0
	fi

	uci -q delete "${HINT_CONFIG_PKG}.${section}" 2>/dev/null || true
}

set_priority() {
	local ip="${1:-}"
	local mac="${2:-}"
	local priority="${3:-standard}"
	local host_name="${4:-}"
	local canon section active_count tailnet_ip=0

	if ! is_valid_priority "$priority"; then
		json_error "invalid_priority"
		return 1
	fi

	if ! is_valid_ipv4 "$ip"; then
		json_error "invalid_ip"
		return 1
	fi

	if is_tailnet_ipv4 "$ip"; then
		tailnet_ip=1
	fi

	if [ -n "$mac" ]; then
		canon="$(canon_mac "$mac" 2>/dev/null || true)"
		if [ -z "$canon" ]; then
			json_error "invalid_mac"
			return 1
		fi
	elif [ "$tailnet_ip" != "1" ]; then
		json_error "invalid_mac"
		return 1
	fi

	ensure_hint_package
	section="$(pick_hint_section "$ip" "$mac" "$canon" || true)"
	if [ -z "$section" ]; then
		section="$(uci -q add "$HINT_CONFIG_PKG" device_hint)"
	fi

	uci -q set "${HINT_CONFIG_PKG}.${section}.ip=${ip}"
	if [ -n "$mac" ]; then
		uci -q set "${HINT_CONFIG_PKG}.${section}.mac=${mac}"
	else
		uci -q delete "${HINT_CONFIG_PKG}.${section}.mac" 2>/dev/null || true
	fi
	if [ "$tailnet_ip" = "1" ]; then
		uci -q set "${HINT_CONFIG_PKG}.${section}.link_type=tailscale"
	fi

	if [ "$priority" = "standard" ]; then
		uci -q delete "${HINT_CONFIG_PKG}.${section}.priority_level" 2>/dev/null || true
	else
		uci -q set "${HINT_CONFIG_PKG}.${section}.priority_level=${priority}"
		if [ -n "$mac" ]; then
			ensure_static_lease "$ip" "$mac" "$host_name"
		fi
	fi

	prune_hint_section_if_empty "$section"
	uci -q commit "$HINT_CONFIG_PKG"

	active_count="$(apply_priority_state)"

	json_init
	json_add_boolean ok 1
	json_add_string ip "$ip"
	json_add_string mac "$mac"
	json_add_string priority "$priority"
	json_add_int active_priorities "$active_count"
	json_dump
}

sync_priority() {
	local active_count

	active_count="$(apply_priority_state)"

	json_init
	json_add_boolean ok 1
	json_add_string action "sync"
	json_add_int active_priorities "$active_count"
	json_dump
}

cleanup_priority_state() {
	local section

	rm -f "$QOSIFY_RULE_FILE"
	restore_all_interface_states
	restore_global_state

	uci -q delete "${QOSIFY_CONFIG_PKG}.${QOSIFY_HIGH_CLASS}" 2>/dev/null || true
	uci -q delete "${QOSIFY_CONFIG_PKG}.${QOSIFY_VERY_HIGH_CLASS}" 2>/dev/null || true
	for section in $(uci -q show "$QOSIFY_CONFIG_PKG" 2>/dev/null | sed -n "s/^${QOSIFY_CONFIG_PKG}\.\(${QOSIFY_MANAGED_SECTION_PREFIX}[^.=]*\)=interface$/\1/p"); do
		uci -q delete "${QOSIFY_CONFIG_PKG}.${section}" 2>/dev/null || true
	done
	uci -q commit "$QOSIFY_CONFIG_PKG" 2>/dev/null || true

	reload_qos_stack
	cleanup_zeroblock_priority_runtime

	json_init
	json_add_boolean ok 1
	json_add_string action "cleanup"
	json_dump
}

cmd="${1:-set}"

case "$cmd" in
	set)
		set_priority "${2:-}" "$(printf '%s' "${3:-}" | tr '[:upper:]' '[:lower:]')" "${4:-}" "${5:-}"
	;;
	sync)
		sync_priority
	;;
	cleanup|clear)
		cleanup_priority_state
	;;
	*)
		json_error "unknown_command"
		exit 1
	;;
esac
