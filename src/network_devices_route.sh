#!/bin/sh

set -e

. /usr/share/libubox/jshn.sh

CONFIG_PKG="zeroblock"
INIT_SCRIPT="/etc/init.d/zeroblock"

json_error() {
	local error="${1:-unknown_error}"

	json_init
	json_add_boolean ok 0
	json_add_string error "$error"
	json_dump
}

is_valid_ipmask() {
	local value="${1:-}"

	[ -n "$value" ] || return 1
	printf '%s' "$value" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}(/[0-9]{1,2})?$'
}

list_sections() {
	local sections section enabled conn_type ips ip count available=0

	json_init
	json_add_boolean ok 1
	json_add_array sections

	sections="$(uci -q show "$CONFIG_PKG" 2>/dev/null | sed -n "s/^${CONFIG_PKG}\.\([^.=]*\)=section$/\1/p")"

	for section in $sections; do
		conn_type="$(uci -q get "${CONFIG_PKG}.${section}.connection_type" 2>/dev/null || true)"

		case "$conn_type" in
			vpn|proxy)
				:
			;;
			*)
				continue
			;;
		esac

		available=1
		enabled="$(uci -q get "${CONFIG_PKG}.${section}.enabled" 2>/dev/null || true)"
		ips="$(uci -q get "${CONFIG_PKG}.${section}.fully_routed_ips" 2>/dev/null || true)"
		count=0

		json_add_object ""
		json_add_string name "$section"
		json_add_string connection_type "$conn_type"
		json_add_boolean enabled "$([ "$enabled" = "1" ] && printf '1' || printf '0')"
		json_add_array fully_routed_ips
		for ip in $ips; do
			[ -n "$ip" ] || continue
			json_add_string "" "$ip"
			count=$((count + 1))
		done
		json_close_array
		json_add_int fully_routed_count "$count"
		json_close_object
	done

	json_close_array
	json_add_boolean available "$available"
	json_dump
}

apply_reload() {
	[ -x "$INIT_SCRIPT" ] || return 0
	"$INIT_SCRIPT" reload >/dev/null 2>&1 || "$INIT_SCRIPT" restart >/dev/null 2>&1 || true
}

set_route() {
	local ip="${1:-}"
	local section="${2:-}"
	local state="${3:-}"
	local conn_type current has_ip=0 item

	is_valid_ipmask "$ip" || {
		json_error "invalid_ip"
		return 1
	}

	[ -n "$section" ] || {
		json_error "missing_section"
		return 1
	}

	conn_type="$(uci -q get "${CONFIG_PKG}.${section}.connection_type" 2>/dev/null || true)"
	case "$conn_type" in
		vpn|proxy)
			:
		;;
		*)
			json_error "section_not_found"
			return 1
		;;
	esac

	current="$(uci -q get "${CONFIG_PKG}.${section}.fully_routed_ips" 2>/dev/null || true)"
	for item in $current; do
		if [ "$item" = "$ip" ]; then
			has_ip=1
			break
		fi
	done

	case "$state" in
		on)
			if [ "$has_ip" -ne 1 ]; then
				uci -q add_list "${CONFIG_PKG}.${section}.fully_routed_ips=${ip}"
				uci -q commit "$CONFIG_PKG"
				apply_reload
			fi
		;;
		off)
			if [ "$has_ip" -eq 1 ]; then
				uci -q del_list "${CONFIG_PKG}.${section}.fully_routed_ips=${ip}" 2>/dev/null || true
				uci -q commit "$CONFIG_PKG"
				apply_reload
			fi
		;;
		*)
			json_error "invalid_state"
			return 1
		;;
	esac

	json_init
	json_add_boolean ok 1
	json_add_string ip "$ip"
	json_add_string section "$section"
	json_add_string state "$state"
	json_add_boolean active "$([ "$state" = "on" ] && printf '1' || printf '0')"
	json_dump
}

cmd="${1:-list}"

case "$cmd" in
	list)
		list_sections
	;;
	set)
		set_route "${2:-}" "${3:-}" "${4:-}"
	;;
	*)
		json_error "unknown_command"
		exit 1
	;;
esac
