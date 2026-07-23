#!/bin/sh

set -e

. /usr/share/libubox/jshn.sh

FIREWALL_PKG="firewall"
ACCESS_PKG="access_control"
DAYS="Mon Tue Wed Thu Fri Sat Sun"

json_error() {
	local error="${1:-unknown_error}"

	json_init
	json_add_boolean ok 0
	json_add_string error "$error"
	json_dump
}

has_access_control() {
	[ -f /etc/config/access_control ] || return 1
	[ -f /etc/config/firewall ] || return 1
}

trim_value() {
	printf '%s' "${1:-}" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'
}

is_valid_mac() {
	local mac="${1:-}"

	printf '%s' "$mac" | grep -Eq '^([0-9a-f]{2}:){5}[0-9a-f]{2}$'
}

is_valid_section() {
	local section="${1:-}"

	[ -n "$section" ] || return 1
	printf '%s' "$section" | grep -Eq '^([A-Za-z0-9_]+|@rule\[[0-9]+\])$'
}

is_valid_time() {
	local value="${1:-}"
	local h m s

	[ -z "$value" ] && return 0
	printf '%s' "$value" | grep -Eq '^[0-9]{2}:[0-9]{2}:[0-9]{2}$' || return 1
	h="${value%%:*}"
	m="${value#*:}"
	m="${m%%:*}"
	s="${value##*:}"
	[ "$h" -ge 0 ] 2>/dev/null && [ "$h" -le 23 ] || return 1
	[ "$m" -ge 0 ] 2>/dev/null && [ "$m" -le 59 ] || return 1
	[ "$s" -ge 0 ] 2>/dev/null && [ "$s" -le 59 ] || return 1
}

normalize_time() {
	local value

	value="$(trim_value "${1:-}")"
	[ -z "$value" ] && return 0
	case "$value" in
		[0-9][0-9]:[0-9][0-9])
			value="${value}:00"
		;;
	esac
	is_valid_time "$value" || return 1
	printf '%s\n' "$value"
}

normalize_mac() {
	local mac

	mac="$(trim_value "${1:-}" | tr '[:upper:]' '[:lower:]')"
	is_valid_mac "$mac" || return 1
	printf '%s\n' "$mac"
}

normalize_enabled() {
	case "$(trim_value "${1:-}")" in
		1|true|yes|on|enabled)
			printf '1\n'
		;;
		*)
			printf '0\n'
		;;
	esac
}

valid_day() {
	local value="${1:-}"
	local day

	for day in $DAYS; do
		[ "$value" = "$day" ] && return 0
	done

	return 1
}

normalize_weekdays() {
	local raw item out=""

	raw="$(trim_value "${1:-}" | tr ',' ' ')"
	for item in $raw; do
		valid_day "$item" || return 1
		case " $out " in
			*" $item "*)
				:
			;;
			*)
				out="${out:+$out }$item"
			;;
		esac
	done

	printf '%s\n' "$out"
}

section_is_access_rule() {
	local section="${1:-}"

	is_valid_section "$section" || return 1
	uci -q get "${FIREWALL_PKG}.${section}.ac_enabled" >/dev/null 2>&1
}

rule_section_count() {
	uci -q show "$FIREWALL_PKG" 2>/dev/null | sed -n "s/^${FIREWALL_PKG}\.\([^=]*\)=rule$/\1/p" | wc -l | tr -d ' '
}

canonical_created_section() {
	local index="${1:-}"
	local section

	[ -n "$index" ] || return 1
	printf '%s' "$index" | grep -Eq '^[0-9]+$' || return 1
	section="@rule[$index]"
	section_is_access_rule "$section" || return 1
	printf '%s\n' "$section"
}

ticket_active() {
	local until="${1:-}"
	local now

	[ -n "$until" ] || return 1
	now="$(date +%s 2>/dev/null || printf '0')"
	[ "$until" -gt "$now" ] 2>/dev/null
}

compute_effective_enabled() {
	local ac_enabled="${1:-0}"
	local suspend="${2:-}"
	local global

	global="$(uci -q get "${ACCESS_PKG}.general.enabled" 2>/dev/null || true)"
	[ "$global" = "1" ] || {
		printf '0\n'
		return 0
	}
	[ "$ac_enabled" = "1" ] || {
		printf '0\n'
		return 0
	}
	if ticket_active "$suspend"; then
		printf '0\n'
		return 0
	fi
	printf '1\n'
}

apply_runtime() {
	/etc/init.d/firewall reload >/dev/null 2>&1 || /etc/init.d/firewall restart >/dev/null 2>&1 || true
	/etc/init.d/inetac restart >/dev/null 2>&1 || true
}

emit_rule() {
	local section="$1"
	local ac_enabled enabled name mac start stop weekdays suspend effective

	ac_enabled="$(uci -q get "${FIREWALL_PKG}.${section}.ac_enabled" 2>/dev/null || true)"
	enabled="$(uci -q get "${FIREWALL_PKG}.${section}.enabled" 2>/dev/null || true)"
	name="$(uci -q get "${FIREWALL_PKG}.${section}.name" 2>/dev/null || true)"
	mac="$(uci -q get "${FIREWALL_PKG}.${section}.src_mac" 2>/dev/null | tr '[:upper:]' '[:lower:]' || true)"
	start="$(uci -q get "${FIREWALL_PKG}.${section}.start_time" 2>/dev/null || true)"
	stop="$(uci -q get "${FIREWALL_PKG}.${section}.stop_time" 2>/dev/null || true)"
	weekdays="$(uci -q get "${FIREWALL_PKG}.${section}.weekdays" 2>/dev/null || true)"
	suspend="$(uci -q get "${FIREWALL_PKG}.${section}.ac_suspend" 2>/dev/null || true)"
	effective="$(compute_effective_enabled "$ac_enabled" "$suspend")"

	json_add_object ""
	json_add_string section "$section"
	json_add_string name "$name"
	json_add_string src_mac "$mac"
	json_add_string start_time "$start"
	json_add_string stop_time "$stop"
	json_add_string weekdays "$weekdays"
	json_add_boolean ac_enabled "$([ "$ac_enabled" = "1" ] && printf '1' || printf '0')"
	json_add_boolean enabled "$([ "$enabled" = "1" ] && printf '1' || printf '0')"
	json_add_boolean effective_enabled "$([ "$effective" = "1" ] && printf '1' || printf '0')"
	json_add_string ac_suspend "$suspend"
	json_add_boolean suspend_active "$(ticket_active "$suspend" && printf '1' || printf '0')"
	json_close_object
}

list_rules() {
	local section global ticket available=0

	json_init
	json_add_boolean ok 1

	if ! has_access_control; then
		json_add_boolean available 0
		json_add_string error "access_control_not_installed"
		json_add_array rules
		json_close_array
		json_dump
		return 0
	fi

	global="$(uci -q get "${ACCESS_PKG}.general.enabled" 2>/dev/null || true)"
	ticket="$(uci -q get "${ACCESS_PKG}.general.ticket" 2>/dev/null || true)"

	json_add_boolean available 1
	json_add_object general
	json_add_boolean enabled "$([ "$global" = "1" ] && printf '1' || printf '0')"
	json_add_int ticket "$([ -n "$ticket" ] && printf '%s' "$ticket" || printf '60')"
	json_close_object
	json_add_array rules

	for section in $(uci -q show "$FIREWALL_PKG" 2>/dev/null | sed -n "s/^${FIREWALL_PKG}\.\([^=]*\)=rule$/\1/p"); do
		section_is_access_rule "$section" || continue
		available=1
		emit_rule "$section"
	done

	json_close_array
	json_add_boolean has_rules "$available"
	json_dump
}

read_payload() {
	local b64="${1:-}"

	[ -n "$b64" ] || return 1
	if command -v base64 >/dev/null 2>&1; then
		printf '%s' "$b64" | base64 -d 2>/dev/null
	else
		return 1
	fi
}

json_get_lua() {
	local payload="$1"
	local field="$2"

	lua - "$payload" "$field" <<'LUA'
local payload, field = arg[1] or "{}", arg[2] or ""
local json = require "luci.jsonc"
local data = json.parse(payload) or {}
local value = data[field]
if type(value) == "table" then
	local out = {}
	for _, item in ipairs(value) do out[#out + 1] = tostring(item) end
	io.write(table.concat(out, " "))
elseif value ~= nil then
	io.write(tostring(value))
end
LUA
}

save_rule() {
	local payload section name mac start stop weekdays ac_enabled effective suspend created=0 created_index canonical
	local raw_mac raw_start raw_stop raw_weekdays

	has_access_control || {
		json_error "access_control_not_installed"
		return 1
	}

	payload="$(read_payload "${1:-}" || true)"
	[ -n "$payload" ] || {
		json_error "invalid_payload"
		return 1
	}

	section="$(trim_value "$(json_get_lua "$payload" section 2>/dev/null || true)")"
	name="$(trim_value "$(json_get_lua "$payload" name 2>/dev/null || true)")"
	raw_mac="$(json_get_lua "$payload" src_mac 2>/dev/null || true)"
	raw_start="$(json_get_lua "$payload" start_time 2>/dev/null || true)"
	raw_stop="$(json_get_lua "$payload" stop_time 2>/dev/null || true)"
	raw_weekdays="$(json_get_lua "$payload" weekdays 2>/dev/null || true)"
	mac="$(normalize_mac "$raw_mac" 2>/dev/null || true)"
	ac_enabled="$(normalize_enabled "$(json_get_lua "$payload" ac_enabled 2>/dev/null || true)")"

	[ -n "$mac" ] || {
		json_error "invalid_mac"
		return 1
	}
	if ! start="$(normalize_time "$raw_start" 2>/dev/null)"; then
		json_error "invalid_start_time"
		return 1
	fi
	if ! stop="$(normalize_time "$raw_stop" 2>/dev/null)"; then
		json_error "invalid_stop_time"
		return 1
	fi
	if ! weekdays="$(normalize_weekdays "$raw_weekdays" 2>/dev/null)"; then
		json_error "invalid_weekdays"
		return 1
	fi

	if [ -n "$section" ]; then
		section_is_access_rule "$section" || {
			json_error "section_not_found"
			return 1
		}
	else
		created_index="$(rule_section_count)"
		section="$(uci -q add "$FIREWALL_PKG" rule)"
		created=1
	fi

	suspend="$(uci -q get "${FIREWALL_PKG}.${section}.ac_suspend" 2>/dev/null || true)"
	effective="$(compute_effective_enabled "$ac_enabled" "$suspend")"

	uci -q set "${FIREWALL_PKG}.${section}.ac_enabled=${ac_enabled}"
	uci -q set "${FIREWALL_PKG}.${section}.enabled=${effective}"
	uci -q set "${FIREWALL_PKG}.${section}.src=*"
	uci -q set "${FIREWALL_PKG}.${section}.dest=*"
	uci -q set "${FIREWALL_PKG}.${section}.target=REJECT"
	uci -q set "${FIREWALL_PKG}.${section}.proto=all"
	uci -q set "${FIREWALL_PKG}.${section}.src_mac=${mac}"

	if [ -n "$name" ]; then
		uci -q set "${FIREWALL_PKG}.${section}.name=${name}"
	else
		uci -q delete "${FIREWALL_PKG}.${section}.name" 2>/dev/null || true
	fi
	if [ -n "$start" ]; then
		uci -q set "${FIREWALL_PKG}.${section}.start_time=${start}"
	else
		uci -q delete "${FIREWALL_PKG}.${section}.start_time" 2>/dev/null || true
	fi
	if [ -n "$stop" ]; then
		uci -q set "${FIREWALL_PKG}.${section}.stop_time=${stop}"
	else
		uci -q delete "${FIREWALL_PKG}.${section}.stop_time" 2>/dev/null || true
	fi
	if [ -n "$weekdays" ]; then
		uci -q set "${FIREWALL_PKG}.${section}.weekdays=${weekdays}"
	else
		uci -q delete "${FIREWALL_PKG}.${section}.weekdays" 2>/dev/null || true
	fi

	uci -q commit "$FIREWALL_PKG"
	apply_runtime
	if [ "$created" = "1" ]; then
		canonical="$(canonical_created_section "$created_index" 2>/dev/null || true)"
		[ -n "$canonical" ] && section="$canonical"
	fi

	json_init
	json_add_boolean ok 1
	json_add_string action "save"
	json_add_string section "$section"
	json_add_boolean created "$created"
	json_dump
}

delete_rule() {
	local section="${1:-}"

	has_access_control || {
		json_error "access_control_not_installed"
		return 1
	}
	section_is_access_rule "$section" || {
		json_error "section_not_found"
		return 1
	}

	uci -q delete "${FIREWALL_PKG}.${section}"
	uci -q commit "$FIREWALL_PKG"
	apply_runtime

	json_init
	json_add_boolean ok 1
	json_add_string action "delete"
	json_add_string section "$section"
	json_dump
}

ticket_rule() {
	local section="${1:-}"
	local state="${2:-issue}"
	local ticket_minutes suspend

	has_access_control || {
		json_error "access_control_not_installed"
		return 1
	}
	section_is_access_rule "$section" || {
		json_error "section_not_found"
		return 1
	}

	case "$state" in
		issue)
			ticket_minutes="$(uci -q get "${ACCESS_PKG}.general.ticket" 2>/dev/null || true)"
			[ -n "$ticket_minutes" ] || ticket_minutes=60
			suspend="$(($(date +%s) + (ticket_minutes * 60)))"
			uci -q set "${FIREWALL_PKG}.${section}.ac_suspend=${suspend}"
			uci -q set "${FIREWALL_PKG}.${section}.enabled=0"
		;;
		cancel)
			uci -q delete "${FIREWALL_PKG}.${section}.ac_suspend" 2>/dev/null || true
			uci -q set "${FIREWALL_PKG}.${section}.enabled=$(compute_effective_enabled "$(uci -q get "${FIREWALL_PKG}.${section}.ac_enabled" 2>/dev/null || true)" "")"
			suspend=""
		;;
		*)
			json_error "invalid_ticket_action"
			return 1
		;;
	esac

	uci -q commit "$FIREWALL_PKG"
	apply_runtime

	json_init
	json_add_boolean ok 1
	json_add_string action "$state"
	json_add_string section "$section"
	json_add_string ac_suspend "$suspend"
	json_dump
}

cmd="${1:-list}"

case "$cmd" in
	list)
		list_rules
	;;
	save)
		save_rule "${2:-}"
	;;
	delete)
		delete_rule "${2:-}"
	;;
	ticket)
		ticket_rule "${2:-}" "${3:-issue}"
	;;
	*)
		json_error "unknown_command"
		exit 1
	;;
esac
