#!/bin/sh

set -eu
umask 077

CREDENTIALS_HELPER="${NETWORK_DEVICES_CREDENTIALS_HELPER:-/usr/libexec/network-devices/credentials.sh}"
ASIC_HELPER="/usr/libexec/network-devices/asic_discovery.sh"
TRAFFIC_HISTORY_HELPER="/usr/libexec/network-devices/traffic_history.sh"
CONTEXT_HELPER="${NETWORK_DEVICES_CONTEXT_HELPER:-/usr/libexec/network-devices/context.sh}"
RELEASE_HELPER="/usr/libexec/network-devices/release.sh"
JSHN_HELPER="${NETWORK_DEVICES_JSHN_HELPER:-/usr/share/libubox/jshn.sh}"
PACKAGE_NAME="luci-status-network-devices"
DISCOVERY_CACHE_DIR="${NETWORK_DEVICES_DISCOVERY_CACHE_DIR:-/tmp/network_devices_discovery}"
LUCI_CANDIDATES_CACHE="$DISCOVERY_CACHE_DIR/luci_candidates.tsv"
LUCI_CANDIDATES_TIMESTAMP="$DISCOVERY_CACHE_DIR/luci_candidates.generated_at"
LUCI_CANDIDATES_LOCK="$DISCOVERY_CACHE_DIR/luci_candidates.lock"
LUCI_CANDIDATES_TTL="${NETWORK_DEVICES_LUCI_CANDIDATES_TTL:-300}"
LUCI_CANDIDATES_LOCK_TIMEOUT="${NETWORK_DEVICES_LUCI_CANDIDATES_LOCK_TIMEOUT:-90}"
LUCI_CANDIDATES_PARALLELISM="${NETWORK_DEVICES_LUCI_CANDIDATES_PARALLELISM:-8}"
TOPOLOGY_SNAPSHOT_CACHE="$DISCOVERY_CACHE_DIR/topology_snapshot.json"
TOPOLOGY_SNAPSHOT_TIMESTAMP="$DISCOVERY_CACHE_DIR/topology_snapshot.generated_at"
TOPOLOGY_SNAPSHOT_LOCK="$DISCOVERY_CACHE_DIR/topology_snapshot.lock"
TOPOLOGY_SNAPSHOT_TTL="${NETWORK_DEVICES_TOPOLOGY_SNAPSHOT_TTL:-5}"
TOPOLOGY_SNAPSHOT_LOCK_TIMEOUT="${NETWORK_DEVICES_TOPOLOGY_SNAPSHOT_LOCK_TIMEOUT:-30}"
TOPOLOGY_SNAPSHOT_WAIT_TIMEOUT="${NETWORK_DEVICES_TOPOLOGY_SNAPSHOT_WAIT_TIMEOUT:-15}"

. "$CONTEXT_HELPER"
set +u
. "$JSHN_HELPER"
JSON_PREFIX="${JSON_PREFIX:-}"
set -u

luci_cache_number() {
	local value="${1:-}"
	local fallback="${2:-0}"

	case "$value" in
		''|*[!0-9]*) printf '%s\n' "$fallback" ;;
		*) printf '%s\n' "$value" ;;
	esac
}

luci_cache_is_fresh() {
	local file="${1:-}"
	local timestamp_file="${2:-}"
	local ttl now generated_at age

	ttl="$(luci_cache_number "${3:-}" 300)"
	[ -f "$file" ] || return 1
	[ -f "$timestamp_file" ] || return 1
	generated_at="$(cat "$timestamp_file" 2>/dev/null || printf '0')"
	generated_at="$(luci_cache_number "$generated_at" 0)"
	now="$(date +%s)"
	age=$((now - generated_at))
	[ "$age" -ge 0 ] && [ "$age" -lt "$ttl" ]
}

luci_lock_is_stale() {
	local lock="${1:-}"
	local timeout now started_at age

	timeout="$(luci_cache_number "${2:-}" 90)"
	[ -d "$lock" ] || return 1
	started_at="$(cat "$lock/started_at" 2>/dev/null || true)"
	case "$started_at" in
		''|*[!0-9]*)
			sleep 1
			started_at="$(cat "$lock/started_at" 2>/dev/null || true)"
			case "$started_at" in
				''|*[!0-9]*) return 0 ;;
			esac
			;;
	esac
	started_at="$(luci_cache_number "$started_at" 0)"
	now="$(date +%s)"
	age=$((now - started_at))
	[ "$age" -lt 0 ] || [ "$age" -ge "$timeout" ]
}

luci_lock_cleanup_stale() (
	local lock="${1:-}"
	local timeout="${2:-90}"
	local cleanup_lock="${lock}.cleanup"

	[ -n "$lock" ] || return 1
	[ -d "$lock" ] || return 0
	mkdir "$cleanup_lock" 2>/dev/null || return 0
	trap 'rm -rf "$cleanup_lock"' EXIT HUP INT TERM

	if [ -d "$lock" ] && luci_lock_is_stale "$lock" "$timeout"; then
		rm -rf "$lock"
	fi
)

luci_lock_acquire() {
	local lock="${1:-}"

	[ -n "$lock" ] || return 1
	[ ! -d "${lock}.cleanup" ] || return 1
	mkdir "$lock" 2>/dev/null || return 1
	if [ -d "${lock}.cleanup" ]; then
		rmdir "$lock" 2>/dev/null || true
		return 1
	fi
	printf '%s\n' "$$" > "$lock/owner"
	printf '%s\n' "$(date +%s)" > "$lock/started_at"
}

luci_candidates() {
	local ip mac body title ip_file running parallelism
	local work_dir="$DISCOVERY_CACHE_DIR/luci_scan.$$"
	local pairs_file="$work_dir/pairs.tsv"

	parallelism="$(luci_cache_number "$LUCI_CANDIDATES_PARALLELISM" 8)"
	[ "$parallelism" -ge 1 ] || parallelism=1
	[ "$parallelism" -le 16 ] || parallelism=16

	rm -rf "$work_dir"
	mkdir -p "$work_dir"
	nd_neighbor_lines | awk '
		/^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+ .*lladdr/ && $1 !~ /^169\./ {
			mac = "";
			for (i = 1; i <= NF; i++) {
				if ($i == "lladdr" && (i + 1) <= NF) {
					mac = tolower($(i + 1));
					break;
				}
			}
			if (mac != "")
				print $1 "\t" mac;
		}
	' | sort -u > "$pairs_file"

	running=0
	while IFS='	' read -r ip mac; do
		[ -n "$ip" ] || continue
		[ -n "$mac" ] || continue
		ip_file="$work_dir/$(printf '%s' "$ip" | tr '.' '_').result"
		(
			body="$(uclient-fetch -q -T 2 -O - "http://${ip}/" 2>/dev/null | head -n 40 || true)"
			printf '%s' "$body" | grep -qi "LuCI" || exit 0
			title="$(printf '%s' "$body" | sed -n 's:.*<title>\([^<]*\)</title>.*:\1:p' | head -n 1 | tr -d '\r\n\t')"
			printf '%s\t%s\t%s\n' "$ip" "$mac" "$title"
		) > "$ip_file" 2>/dev/null &
		running=$((running + 1))
		if [ "$running" -ge "$parallelism" ]; then
			wait
			running=0
		fi
	done < "$pairs_file"
	wait
	cat "$work_dir"/*.result 2>/dev/null | sort -u || true
	rm -rf "$work_dir"
}

luci_candidates_refresh() {
	local owner="${1:-}"
	local saved_owner tmp timestamp_tmp

	[ -n "$owner" ] || return 1
	[ -d "$LUCI_CANDIDATES_LOCK" ] || return 1
	saved_owner="$(cat "$LUCI_CANDIDATES_LOCK/owner" 2>/dev/null || true)"
	[ "$saved_owner" = "$owner" ] || return 1

	tmp="$DISCOVERY_CACHE_DIR/.luci_candidates.${owner}.tmp"
	timestamp_tmp="$DISCOVERY_CACHE_DIR/.luci_candidates_timestamp.${owner}.tmp"
	trap 'rm -f "$tmp" "$timestamp_tmp"; rm -rf "$DISCOVERY_CACHE_DIR"/luci_scan.* "$LUCI_CANDIDATES_LOCK"' EXIT HUP INT TERM
	luci_candidates > "$tmp"
	printf '%s\n' "$(date +%s)" > "$timestamp_tmp"
	mv -f "$tmp" "$LUCI_CANDIDATES_CACHE"
	mv -f "$timestamp_tmp" "$LUCI_CANDIDATES_TIMESTAMP"
	trap - EXIT HUP INT TERM
	rm -rf "$LUCI_CANDIDATES_LOCK"
}

start_luci_candidates_refresh() {
	local owner

	mkdir -p "$DISCOVERY_CACHE_DIR"
	chmod 700 "$DISCOVERY_CACHE_DIR"
	luci_cache_is_fresh "$LUCI_CANDIDATES_CACHE" "$LUCI_CANDIDATES_TIMESTAMP" "$LUCI_CANDIDATES_TTL" && return 0

	luci_lock_cleanup_stale "$LUCI_CANDIDATES_LOCK" "$LUCI_CANDIDATES_LOCK_TIMEOUT"

	luci_lock_acquire "$LUCI_CANDIDATES_LOCK" || return 0
	owner="$$"
	if ! start-stop-daemon -S -b -x "$0" -- luci-candidates-refresh "$owner"; then
		rm -rf "$LUCI_CANDIDATES_LOCK"
		return 1
	fi
}

cached_luci_candidates() {
	mkdir -p "$DISCOVERY_CACHE_DIR"
	chmod 700 "$DISCOVERY_CACHE_DIR"
	[ -f "$LUCI_CANDIDATES_CACHE" ] && cat "$LUCI_CANDIDATES_CACHE"
	start_luci_candidates_refresh
}

topology_snapshot_generate() {
	local started_at finished_at
	local neighbors bridge_fdb bridge_show wifi_assoc_all
	local dhcp_config device_config local_addresses

	started_at="$(date +%s)"
	nd_context_prepare_snapshot
	neighbors="$(nd_neighbor_lines)"
	bridge_fdb="$(nd_bridge_fdb)"
	bridge_show="$(nd_bridge_show)"
	wifi_assoc_all="$(nd_wifi_assoc_dump)"
	dhcp_config="$(uci -q show dhcp 2>/dev/null || true)"
	device_config="$("$CREDENTIALS_HELPER" status-config)"
	local_addresses="$(nd_local_addresses)"
	finished_at="$(date +%s)"

	set +u
	json_init
	json_add_boolean ok 1
	json_add_int schema 1
	json_add_int generated_at "$finished_at"
	json_add_int duration_seconds "$((finished_at - started_at))"
	json_add_string neighbors "$neighbors"
	json_add_string bridge_fdb "$bridge_fdb"
	json_add_string bridge_show "$bridge_show"
	json_add_string wifi_assoc_all "$wifi_assoc_all"
	json_add_string dhcp_config "$dhcp_config"
	json_add_string device_config "$device_config"
	json_add_string local_addresses "$local_addresses"
	json_dump
	set -u
}

topology_snapshot_refresh() (
	TOPOLOGY_SNAPSHOT_TMP="$DISCOVERY_CACHE_DIR/.topology_snapshot.$$.tmp"
	TOPOLOGY_SNAPSHOT_TIMESTAMP_TMP="$DISCOVERY_CACHE_DIR/.topology_snapshot_timestamp.$$.tmp"
	trap 'rm -f "$TOPOLOGY_SNAPSHOT_TMP" "$TOPOLOGY_SNAPSHOT_TIMESTAMP_TMP"; rm -rf "$TOPOLOGY_SNAPSHOT_LOCK"' EXIT
	trap 'exit 1' HUP INT TERM

	topology_snapshot_generate > "$TOPOLOGY_SNAPSHOT_TMP"
	[ -s "$TOPOLOGY_SNAPSHOT_TMP" ]
	printf '%s\n' "$(date +%s)" > "$TOPOLOGY_SNAPSHOT_TIMESTAMP_TMP"
	chmod 600 "$TOPOLOGY_SNAPSHOT_TMP" "$TOPOLOGY_SNAPSHOT_TIMESTAMP_TMP"
	mv -f "$TOPOLOGY_SNAPSHOT_TMP" "$TOPOLOGY_SNAPSHOT_CACHE"
	mv -f "$TOPOLOGY_SNAPSHOT_TIMESTAMP_TMP" "$TOPOLOGY_SNAPSHOT_TIMESTAMP"
	rm -rf "$TOPOLOGY_SNAPSHOT_LOCK"
	trap - EXIT HUP INT TERM
	cat "$TOPOLOGY_SNAPSHOT_CACHE"
)

cached_topology_snapshot() {
	local now deadline wait_timeout

	mkdir -p "$DISCOVERY_CACHE_DIR"
	chmod 700 "$DISCOVERY_CACHE_DIR"

	if luci_cache_is_fresh "$TOPOLOGY_SNAPSHOT_CACHE" "$TOPOLOGY_SNAPSHOT_TIMESTAMP" "$TOPOLOGY_SNAPSHOT_TTL"; then
		cat "$TOPOLOGY_SNAPSHOT_CACHE"
		return 0
	fi

	luci_lock_cleanup_stale "$TOPOLOGY_SNAPSHOT_LOCK" "$TOPOLOGY_SNAPSHOT_LOCK_TIMEOUT"

	if luci_lock_acquire "$TOPOLOGY_SNAPSHOT_LOCK"; then
		topology_snapshot_refresh
		return
	fi

	if [ -s "$TOPOLOGY_SNAPSHOT_CACHE" ]; then
		cat "$TOPOLOGY_SNAPSHOT_CACHE"
		return 0
	fi

	wait_timeout="$(luci_cache_number "$TOPOLOGY_SNAPSHOT_WAIT_TIMEOUT" 15)"
	[ "$wait_timeout" -ge 1 ] || wait_timeout=1
	[ "$wait_timeout" -le 60 ] || wait_timeout=60
	now="$(date +%s)"
	deadline=$((now + wait_timeout))

	while [ -d "$TOPOLOGY_SNAPSHOT_LOCK" ]; do
		if [ -s "$TOPOLOGY_SNAPSHOT_CACHE" ]; then
			cat "$TOPOLOGY_SNAPSHOT_CACHE"
			return 0
		fi
		now="$(date +%s)"
		[ "$now" -lt "$deadline" ] || return 1
		sleep 1
	done

	if [ -s "$TOPOLOGY_SNAPSHOT_CACHE" ]; then
		cat "$TOPOLOGY_SNAPSHOT_CACHE"
		return 0
	fi

	if luci_lock_acquire "$TOPOLOGY_SNAPSHOT_LOCK"; then
		topology_snapshot_refresh
		return
	fi

	return 1
}

main() {
	local action="${1:-}"

	case "$action" in
		neighbors)
			nd_neighbor_lines
			;;
		bridge-fdb)
			nd_bridge_fdb
			;;
		bridge-show)
			nd_bridge_show
			;;
		wifi-assoc-all)
			nd_wifi_assoc_dump
			;;
		wifi-assoc)
			nd_wifi_assoc_one "${2:-}"
			;;
		luci-candidates)
			cached_luci_candidates
			;;
		luci-candidates-refresh)
			luci_candidates_refresh "${2:-}"
			;;
		dhcp-config)
			uci -q show dhcp 2>/dev/null || true
			;;
		device-config)
			"$CREDENTIALS_HELPER" status-config
			;;
		local-addresses)
			nd_local_addresses
			;;
		topology-snapshot)
			cached_topology_snapshot
			;;
		lan-ip)
			nd_local_addresses | head -n 1
			;;
		tailscale)
			if command -v tailscale >/dev/null 2>&1; then
				tailscale status --json 2>/dev/null || true
			elif [ -x /usr/sbin/tailscale ]; then
				/usr/sbin/tailscale status --json 2>/dev/null || true
			fi
			;;
		package-version)
			if [ -x "$RELEASE_HELPER" ]; then
				"$RELEASE_HELPER" version
			else
				opkg list-installed 2>/dev/null | sed -n "s/^${PACKAGE_NAME} - //p" | head -n 1
			fi
			;;
		release-status)
			if [ -x "$RELEASE_HELPER" ]; then
				"$RELEASE_HELPER" status
			else
				printf '{"ok":false,"error":"release_manifest_missing"}\n'
			fi
			;;
		arp-scan)
			nd_arp_scan
			;;
		asic-scan)
			"$ASIC_HELPER" cache 2>/dev/null || printf '{"ok":true,"devices":[]}\n'
			;;
		traffic-stats)
			"$TRAFFIC_HISTORY_HELPER" stats 2>/dev/null || printf '{"ok":true,"periods":{}}\n'
			;;
		*)
			printf '{"ok":false,"error":"unknown_action"}\n'
			return 1
			;;
	esac
}

main "$@"
