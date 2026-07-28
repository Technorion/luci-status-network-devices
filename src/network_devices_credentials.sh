#!/bin/sh

set -eu

CONFIG_PKG="network_devices"
VAULT_PKG="network_devices_credentials"
CONFIG_DIR="${NETWORK_DEVICES_CONFIG_DIR:-/etc/config}"
VAULT_FILE="${CONFIG_DIR}/${VAULT_PKG}"
CACHE_DIR="${TMPDIR:-/tmp}/network_devices_mesh"

umask 077

json_ok() {
	printf '{"ok":true}\n'
}

json_error() {
	printf '{"ok":false,"error":"%s"}\n' "$1"
}

normalize_mac() {
	local mac first rest canon_first

	mac="$(printf '%s' "${1:-}" | tr 'A-F' 'a-f')"
	case "$mac" in
		[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]) ;;
		*) return 1 ;;
	esac

	first="${mac%%:*}"
	rest="${mac#*:}"
	canon_first="$(printf '%02x' "$((0x$first & 0xfd))")"
	printf '%s:%s\n' "$canon_first" "$rest"
}

is_ipv4() {
	printf '%s\n' "${1:-}" | awk -F. '
		NF != 4 { exit 1 }
		{
			for (i = 1; i <= 4; i++) {
				if ($i !~ /^[0-9]+$/ || $i < 0 || $i > 255)
					exit 1
			}
		}
	'
}

credential_id() {
	local key="${1:-}"
	local mesh_mac="${2:-}"
	local ip="${3:-}"
	local mac compact

	mac="$(normalize_mac "$key" 2>/dev/null || true)"
	[ -n "$mac" ] || mac="$(normalize_mac "$mesh_mac" 2>/dev/null || true)"
	if [ -n "$mac" ]; then
		compact="$(printf '%s' "$mac" | tr -d ':')"
		printf 'node_%s\n' "$compact"
		return 0
	fi

	if is_ipv4 "$ip"; then
		printf 'ip_%s\n' "$(printf '%s' "$ip" | tr '.' '_')"
		return 0
	fi

	return 1
}

ensure_vault_permissions() {
	[ -f "$VAULT_FILE" ] || return 0
	chown root:root "$VAULT_FILE" 2>/dev/null || true
	chmod 600 "$VAULT_FILE" 2>/dev/null || true
}

ensure_vault_file() {
	mkdir -p "$CONFIG_DIR"
	[ -f "$VAULT_FILE" ] || : > "$VAULT_FILE"
	ensure_vault_permissions
}

clear_probe_cache() {
	rm -f "$CACHE_DIR/probe_cache.json" "$CACHE_DIR"/probe_cache.json.* 2>/dev/null || true
}

store_credential() {
	local key="${1:-}"
	local mesh_mac="${2:-}"
	local ip="${3:-}"
	local password="${4-}"
	local sid canon_key canon_mac

	sid="$(credential_id "$key" "$mesh_mac" "$ip" 2>/dev/null || true)"
	[ -n "$sid" ] || {
		json_error "invalid_repeater_identity"
		return 1
	}

	canon_key="$(normalize_mac "$key" 2>/dev/null || true)"
	canon_mac="$(normalize_mac "$mesh_mac" 2>/dev/null || true)"

	ensure_vault_file
	uci -q set "${VAULT_PKG}.${sid}=credential"
	[ -n "$canon_key" ] && uci -q set "${VAULT_PKG}.${sid}.key=${canon_key}" || uci -q delete "${VAULT_PKG}.${sid}.key" 2>/dev/null || true
	[ -n "$canon_mac" ] && uci -q set "${VAULT_PKG}.${sid}.mesh_mac=${canon_mac}" || uci -q delete "${VAULT_PKG}.${sid}.mesh_mac" 2>/dev/null || true
	if is_ipv4 "$ip"; then
		uci -q set "${VAULT_PKG}.${sid}.ip=${ip}"
	else
		uci -q delete "${VAULT_PKG}.${sid}.ip" 2>/dev/null || true
	fi
	uci -q set "${VAULT_PKG}.${sid}.password=${password}"
	uci -q commit "$VAULT_PKG"
	ensure_vault_permissions
	clear_probe_cache
	json_ok
}

remove_credential() {
	local key="${1:-}"
	local mesh_mac="${2:-}"
	local ip="${3:-}"
	local sid

	sid="$(credential_id "$key" "$mesh_mac" "$ip" 2>/dev/null || true)"
	[ -n "$sid" ] || {
		json_error "invalid_repeater_identity"
		return 1
	}

	ensure_vault_file
	uci -q delete "${VAULT_PKG}.${sid}" 2>/dev/null || true
	uci -q commit "$VAULT_PKG" 2>/dev/null || true
	ensure_vault_permissions
	clear_probe_cache
	json_ok
}

read_credential() {
	local key="${1:-}"
	local mesh_mac="${2:-}"
	local ip="${3:-}"
	local sid

	sid="$(credential_id "$key" "$mesh_mac" "$ip" 2>/dev/null || true)"
	[ -n "$sid" ] || return 1
	uci -q get "${VAULT_PKG}.${sid}.password" 2>/dev/null
}

migrate_legacy_passwords() {
	local sections section key mesh_mac ip password migrated

	migrated=0
	sections="$(uci -q show "$CONFIG_PKG" 2>/dev/null | sed -n "s/^${CONFIG_PKG}\\.\\([^.]*\\)=mesh_node$/\\1/p" || true)"
	for section in $sections; do
		key="$(uci -q get "${CONFIG_PKG}.${section}.key" 2>/dev/null || true)"
		mesh_mac="$(uci -q get "${CONFIG_PKG}.${section}.mesh_mac" 2>/dev/null || true)"
		ip="$(uci -q get "${CONFIG_PKG}.${section}.ip" 2>/dev/null || true)"
		password="$(uci -q get "${CONFIG_PKG}.${section}.password" 2>/dev/null || true)"

		if [ -n "$password" ]; then
			store_credential "$key" "$mesh_mac" "$ip" "$password" >/dev/null
			migrated=$((migrated + 1))
		fi

		uci -q delete "${CONFIG_PKG}.${section}.password" 2>/dev/null || true
	done

	uci -q commit "$CONFIG_PKG" 2>/dev/null || true
	chown root:root "${CONFIG_DIR}/${CONFIG_PKG}" 2>/dev/null || true
	chmod 600 "${CONFIG_DIR}/${CONFIG_PKG}" 2>/dev/null || true
	ensure_vault_permissions
	clear_probe_cache
	printf '{"ok":true,"migrated":%s}\n' "$migrated"
}

emit_safe_config() {
	local sections section key mesh_mac ip password

	uci -q show "$CONFIG_PKG" 2>/dev/null | sed "/^${CONFIG_PKG}\\.[^.]*\\.password=/d" || true

	sections="$(uci -q show "$CONFIG_PKG" 2>/dev/null | sed -n "s/^${CONFIG_PKG}\\.\\([^.]*\\)=mesh_node$/\\1/p" || true)"
	for section in $sections; do
		key="$(uci -q get "${CONFIG_PKG}.${section}.key" 2>/dev/null || true)"
		mesh_mac="$(uci -q get "${CONFIG_PKG}.${section}.mesh_mac" 2>/dev/null || true)"
		ip="$(uci -q get "${CONFIG_PKG}.${section}.ip" 2>/dev/null || true)"
		password="$(read_credential "$key" "$mesh_mac" "$ip" 2>/dev/null || true)"
		[ -n "$password" ] || password="$(uci -q get "${CONFIG_PKG}.${section}.password" 2>/dev/null || true)"

		if [ -n "$password" ]; then
			printf '%s.%s.password_set=1\n' "$CONFIG_PKG" "$section"
			printf '%s.%s.password_len=%s\n' "$CONFIG_PKG" "$section" "${#password}"
		else
			printf '%s.%s.password_set=0\n' "$CONFIG_PKG" "$section"
			printf '%s.%s.password_len=0\n' "$CONFIG_PKG" "$section"
		fi
	done
}

prune_credentials() {
	local sections section keep key mesh_mac ip sid

	ensure_vault_file
	sections="$(uci -q show "$VAULT_PKG" 2>/dev/null | sed -n "s/^${VAULT_PKG}\\.\\([^.]*\\)=credential$/\\1/p" || true)"
	for section in $sections; do
		keep=0
		for sid in $(uci -q show "$CONFIG_PKG" 2>/dev/null | sed -n "s/^${CONFIG_PKG}\\.\\([^.]*\\)=mesh_node$/\\1/p" || true); do
			key="$(uci -q get "${CONFIG_PKG}.${sid}.key" 2>/dev/null || true)"
			mesh_mac="$(uci -q get "${CONFIG_PKG}.${sid}.mesh_mac" 2>/dev/null || true)"
			ip="$(uci -q get "${CONFIG_PKG}.${sid}.ip" 2>/dev/null || true)"
			[ "$(credential_id "$key" "$mesh_mac" "$ip" 2>/dev/null || true)" = "$section" ] && {
				keep=1
				break
			}
		done
		[ "$keep" = "1" ] || uci -q delete "${VAULT_PKG}.${section}" 2>/dev/null || true
	done

	uci -q commit "$VAULT_PKG" 2>/dev/null || true
	ensure_vault_permissions
	json_ok
}

main() {
	local action="${1:-}"

	case "$action" in
		set)
			store_credential "${2:-}" "${3:-}" "${4:-}" "${5-}"
			;;
		clear)
			remove_credential "${2:-}" "${3:-}" "${4:-}"
			;;
		migrate)
			migrate_legacy_passwords
			;;
		status-config)
			emit_safe_config
			;;
		prune)
			prune_credentials
			;;
		*)
			json_error "unknown_action"
			return 1
			;;
	esac
}

main "$@"
