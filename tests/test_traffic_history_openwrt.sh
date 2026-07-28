#!/bin/sh
set -eu

HELPER="${1:-/usr/libexec/network-devices/traffic_history.sh}"
TEST_ROOT="/tmp/network-devices-traffic-test.$$"
STATE_DIR="$TEST_ROOT/state"
LOCK_DIR="$TEST_ROOT/lock"
SOURCE_FILE="$TEST_ROOT/source.json"

cleanup() {
	rm -rf "$TEST_ROOT"
}
trap cleanup EXIT HUP INT TERM

mkdir -p "$STATE_DIR/buckets"
printf '%s\n' '2' > "$STATE_DIR/schema_version"
printf '%s\n' 'mac:old	00:00:00:00:00:01	192.0.2.1	999999999	999999999' \
	> "$STATE_DIR/buckets/900.tsv"

write_source() {
	local rx="$1"
	local tx="$2"
	local speed="${3:-0}"

	printf '{"result":[{"mac":"aa:bb:cc:dd:ee:ff","ip":"192.0.2.10","rx_bytes":%s,"tx_bytes":%s,"rx_speed_bytes":%s,"tx_speed_bytes":%s}]}\n' \
		"$rx" "$tx" "$speed" "$speed" > "$SOURCE_FILE"
}

write_dual_source() {
	local ipv4_rx="$1"
	local ipv4_tx="$2"
	local ipv6_rx="$3"
	local ipv6_tx="$4"

	printf '{"result":[{"mac":"aa:bb:cc:dd:ee:ff","ip":"192.0.2.10","rx_bytes":%s,"tx_bytes":%s},{"mac":"aa:bb:cc:dd:ee:ff","ip":"2001:db8::10","rx_bytes":%s,"tx_bytes":%s}]}\n' \
		"$ipv4_rx" "$ipv4_tx" "$ipv6_rx" "$ipv6_tx" > "$SOURCE_FILE"
}

run_history() {
	local now="$1"
	local action="$2"

	NETWORK_DEVICES_HISTORY_BASE="$STATE_DIR" \
	NETWORK_DEVICES_TRAFFIC_LOCK_DIR="$LOCK_DIR" \
	NETWORK_DEVICES_TRAFFIC_SOURCE_FILE="$SOURCE_FILE" \
	NETWORK_DEVICES_TRAFFIC_NOW="$now" \
		sh "$HELPER" "$action"
}

write_source 1000 2000
run_history 1000 sample >/dev/null
test "$(cat "$STATE_DIR/schema_version")" = "3"
test ! -e "$STATE_DIR/buckets/900.tsv"

write_source 1300 2600
run_history 1060 sample >/dev/null

write_source 1300 2600 999999
run_history 1120 sample >/dev/null

write_source 100 200
run_history 1180 sample >/dev/null

write_source 150 250
run_history 1240 sample >/dev/null

write_dual_source 200 300 1000 2000
run_history 1300 sample >/dev/null

write_source 260 390
run_history 1360 sample >/dev/null

stats="$(run_history 1360 stats)"
printf '%s' "$stats" > "$TEST_ROOT/stats.json"
set -- $(lua - "$TEST_ROOT/stats.json" <<'LUA'
local json = require "luci.jsonc"
local path = arg[1]
local file = assert(io.open(path, "r"))
local payload = json.parse(file:read("*a") or "{}") or {}
file:close()
for _, key in ipairs({ "1h", "24h", "7d" }) do
	local period = payload.periods and payload.periods[key] or {}
	local first = period.items and period.items[1] or {}
	io.write(tostring(first.rx_bytes or 0), " ", tostring(first.tx_bytes or 0), " ", tostring(period.coverage or 0), " ")
end
LUA
)
test "$1" = "460"
test "$2" = "790"
test "$3" = "460"
test "$4" = "460"
test "$5" = "790"
test "$6" = "460"
test "$7" = "460"
test "$8" = "790"
test "$9" = "460"

before="$(find "$STATE_DIR" -type f -exec md5sum {} \; | sort | md5sum)"
run_history 1360 stats >/dev/null
after="$(find "$STATE_DIR" -type f -exec md5sum {} \; | sort | md5sum)"
test "$before" = "$after"

mkdir -p "$LOCK_DIR"
printf '%s\n' '1420' > "$LOCK_DIR/started"
write_source 999999 999999
busy="$(run_history 1420 sample)"
printf '%s' "$busy" | grep -q '"reason":"writer_busy"'

after_busy="$(find "$STATE_DIR" -type f -exec md5sum {} \; | sort | md5sum)"
test "$after" = "$after_busy"

printf '%s\n' '1000' > "$LOCK_DIR/started"
write_source 300 500
recovered="$(run_history 2000 sample)"
printf '%s' "$recovered" | grep -q '"sampled_at":2000'
printf '%s' "$recovered" | grep -vq '"reason":"writer_busy"'
test ! -e "$LOCK_DIR"

printf '%s\n' 'traffic history OpenWrt scenarios: OK'
