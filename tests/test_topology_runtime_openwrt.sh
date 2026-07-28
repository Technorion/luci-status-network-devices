#!/bin/sh
set -eu

HELPER="${1:-/usr/libexec/network-devices/status.sh}"
MAX_COLD_SECONDS="${NETWORK_DEVICES_TEST_MAX_COLD_SECONDS:-15}"
MAX_WARM_SECONDS="${NETWORK_DEVICES_TEST_MAX_WARM_SECONDS:-3}"
MAX_CONCURRENT_SECONDS="${NETWORK_DEVICES_TEST_MAX_CONCURRENT_SECONDS:-20}"
CONCURRENT_REQUESTS="${NETWORK_DEVICES_TEST_CONCURRENT_REQUESTS:-8}"
TEST_ROOT="/tmp/network-devices-topology-test.$$"
CACHE_DIR="$TEST_ROOT/cache"

cleanup() {
	rm -rf "$TEST_ROOT"
}
trap cleanup EXIT HUP INT TERM

require_snapshot() {
	local file="$1"
	local field

	jsonfilter -i "$file" -e '@.ok' | grep -qx 'true'
	test "$(jsonfilter -i "$file" -e '@.schema')" = "1"
	for field in neighbors bridge_fdb bridge_show wifi_assoc_all dhcp_config device_config local_addresses; do
		grep -q "\"${field}\":" "$file"
	done
}

run_snapshot() {
	NETWORK_DEVICES_DISCOVERY_CACHE_DIR="$CACHE_DIR" \
	NETWORK_DEVICES_TOPOLOGY_SNAPSHOT_TTL=60 \
	NETWORK_DEVICES_TOPOLOGY_SNAPSHOT_WAIT_TIMEOUT="$MAX_COLD_SECONDS" \
		sh "$HELPER" topology-snapshot
}

mkdir -p "$TEST_ROOT"
start="$(date +%s)"
run_snapshot > "$TEST_ROOT/cold.json"
cold_elapsed=$(( $(date +%s) - start ))
require_snapshot "$TEST_ROOT/cold.json"
test "$cold_elapsed" -le "$MAX_COLD_SECONDS"
cold_generated_at="$(jsonfilter -i "$TEST_ROOT/cold.json" -e '@.generated_at')"

start="$(date +%s)"
run_snapshot > "$TEST_ROOT/warm.json"
warm_elapsed=$(( $(date +%s) - start ))
require_snapshot "$TEST_ROOT/warm.json"
test "$warm_elapsed" -le "$MAX_WARM_SECONDS"
test "$(jsonfilter -i "$TEST_ROOT/warm.json" -e '@.generated_at')" = "$cold_generated_at"

rm -rf "$CACHE_DIR"
start="$(date +%s)"
index=1
pids=""
while [ "$index" -le "$CONCURRENT_REQUESTS" ]; do
	run_snapshot > "$TEST_ROOT/concurrent.$index.json" &
	pids="$pids $!"
	index=$((index + 1))
done
for pid in $pids; do
	wait "$pid"
done
concurrent_elapsed=$(( $(date +%s) - start ))
test "$concurrent_elapsed" -le "$MAX_CONCURRENT_SECONDS"

index=1
generated_values=""
while [ "$index" -le "$CONCURRENT_REQUESTS" ]; do
	file="$TEST_ROOT/concurrent.$index.json"
	require_snapshot "$file"
	generated_values="$generated_values
$(jsonfilter -i "$file" -e '@.generated_at')"
	index=$((index + 1))
done
test "$(printf '%s\n' "$generated_values" | sed '/^$/d' | sort -u | wc -l)" -eq 1
test ! -e "$CACHE_DIR/topology_snapshot.lock"
test ! -e "$CACHE_DIR/topology_snapshot.lock.cleanup"
test -z "$(find "$CACHE_DIR" -maxdepth 1 -name '.topology_snapshot*.tmp' -print)"

printf 'topology runtime OpenWrt: PASS cold=%ss warm=%ss concurrent=%ss requests=%s\n' \
	"$cold_elapsed" "$warm_elapsed" "$concurrent_elapsed" "$CONCURRENT_REQUESTS"
