#!/bin/sh

set -e

. /usr/share/libubox/jshn.sh

CONFIG_PKG="dhcp"
HINT_CONFIG_PKG="network_devices"

json_error() {
	local error="${1:-unknown_error}"

	json_init
	json_add_boolean ok 0
	json_add_string error "$error"
	json_dump
}

is_valid_hostname_label() {
	local name="${1:-}"

	[ -n "$name" ] || return 1
	[ "${#name}" -le 63 ] || return 1
	printf '%s' "$name" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9_-]{0,61}[A-Za-z0-9])?$'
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

pick_section() {
	local target_ip="$1"
	local target_mac="$2"
	local target_canon="$3"
	local section current_ip current_mac current_canon current_mac_first

	for section in $(uci -q show "$CONFIG_PKG" 2>/dev/null | sed -n "s/^${CONFIG_PKG}\.\([^.=]*\)=host$/\1/p"); do
		current_ip="$(uci -q get "${CONFIG_PKG}.${section}.ip" 2>/dev/null || true)"
		current_mac="$(uci -q get "${CONFIG_PKG}.${section}.mac" 2>/dev/null | tr '[:upper:]' '[:lower:]' | awk '{print $1}' || true)"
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

ensure_hint_package() {
	[ -f "/etc/config/${HINT_CONFIG_PKG}" ] || touch "/etc/config/${HINT_CONFIG_PKG}"
}

main() {
	local action="${1:-rename}"
	local ip="${2:-}"
	local mac="${3:-}"
	local name="${4:-}"
	local link_type="${5:-}"
	local via_label="${6:-}"
	local mesh_node_ip="${7:-}"
	local canon section hint_section created=0 deleted=0

	name="$(printf '%s' "$name" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
	link_type="$(printf '%s' "$link_type" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
	via_label="$(printf '%s' "$via_label" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
	mesh_node_ip="$(printf '%s' "$mesh_node_ip" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
	mac="$(printf '%s' "$mac" | tr '[:upper:]' '[:lower:]')"
	canon="$(canon_mac "$mac" 2>/dev/null || true)"

	case "$action" in
	rename)
		if [ -z "$name" ]; then
			json_error "empty_name"
			return 1
		fi

		if ! is_valid_hostname_label "$name"; then
			json_error "invalid_name"
			return 1
		fi
		;;
	delete)
		:
		;;
	*)
		json_error "unknown_action"
		return 1
		;;
	esac

	section="$(pick_section "$ip" "$mac" "$canon" || true)"

	if [ "$action" = "delete" ]; then
		if [ -n "$section" ]; then
			uci -q delete "${CONFIG_PKG}.${section}"
			uci -q commit "$CONFIG_PKG"
			/etc/init.d/dnsmasq reload >/dev/null 2>&1 || true
			deleted=1
		fi

		json_init
		json_add_boolean ok 1
		json_add_string action "$action"
		json_add_string section "$section"
		json_add_string ip "$ip"
		json_add_string mac "$mac"
		json_add_boolean deleted "$deleted"
		json_dump
		return 0
	fi

	if [ -z "$section" ]; then
		section="$(uci -q add "$CONFIG_PKG" host)"
		created=1
	fi

	[ -n "$ip" ] && uci -q set "${CONFIG_PKG}.${section}.ip=${ip}"
	[ -n "$mac" ] && uci -q set "${CONFIG_PKG}.${section}.mac=${mac}"
	uci -q set "${CONFIG_PKG}.${section}.name=${name}"
	uci -q set "${CONFIG_PKG}.${section}.dns=1"
	uci -q commit "$CONFIG_PKG"

	if [ "$link_type" = "wifi" ] || [ "$link_type" = "wifi-bridge" ]; then
		ensure_hint_package
		hint_section="$(pick_hint_section "$ip" "$mac" "$canon" || true)"
		[ -n "$hint_section" ] || hint_section="$(uci -q add "$HINT_CONFIG_PKG" device_hint)"
		[ -n "$ip" ] && uci -q set "${HINT_CONFIG_PKG}.${hint_section}.ip=${ip}"
		[ -n "$mac" ] && uci -q set "${HINT_CONFIG_PKG}.${hint_section}.mac=${mac}"
		uci -q set "${HINT_CONFIG_PKG}.${hint_section}.link_type=${link_type}"
		if [ "$link_type" = "wifi-bridge" ]; then
			[ -n "$mesh_node_ip" ] && uci -q set "${HINT_CONFIG_PKG}.${hint_section}.mesh_node_ip=${mesh_node_ip}"
			[ -n "$via_label" ] && uci -q set "${HINT_CONFIG_PKG}.${hint_section}.via_label=${via_label}"
		else
			uci -q delete "${HINT_CONFIG_PKG}.${hint_section}.mesh_node_ip" 2>/dev/null || true
			uci -q delete "${HINT_CONFIG_PKG}.${hint_section}.via_label" 2>/dev/null || true
		fi
		uci -q commit "$HINT_CONFIG_PKG" 2>/dev/null || true
	fi

	/etc/init.d/dnsmasq reload >/dev/null 2>&1 || true

	json_init
	json_add_boolean ok 1
	json_add_string action "$action"
	json_add_string section "$section"
	json_add_string ip "$ip"
	json_add_string mac "$mac"
	json_add_string name "$name"
	json_add_boolean created "$created"
	json_dump
}

main "$@"
