#!/bin/sh

set -eu

USB_BASE="${NETWORK_DEVICES_HISTORY_USB_BASE:-/mnt/ROUTER-LOGS/network-devices-history}"
TMP_BASE="${NETWORK_DEVICES_HISTORY_BASE:-/tmp/lib/network-devices-history}"
LOCK_DIR="${NETWORK_DEVICES_TRAFFIC_LOCK_DIR:-/tmp/lock/network-devices-traffic-history}"
SOURCE_FILE="${NETWORK_DEVICES_TRAFFIC_SOURCE_FILE:-}"
NOW_OVERRIDE="${NETWORK_DEVICES_TRAFFIC_NOW:-}"
BUCKET_SECONDS=300
RETENTION_SECONDS=691200
MIN_SAMPLE_GAP=30
LOCK_STALE_SECONDS=300
STATE_VERSION=3
LOCK_HELD=0

choose_state_dir() {
	local dir=""

	if [ -n "${NETWORK_DEVICES_HISTORY_BASE:-}" ]; then
		mkdir -p "$TMP_BASE"
		dir="$TMP_BASE"
	elif [ -d /mnt/ROUTER-LOGS ] && mkdir -p "$USB_BASE" 2>/dev/null; then
		dir="$USB_BASE"
	else
		mkdir -p "$TMP_BASE"
		dir="$TMP_BASE"
	fi

	mkdir -p "$dir/buckets"
	printf '%s\n' "$dir"
}

bucket_file() {
	local dir="$1"
	local ts="$2"
	printf '%s/buckets/%s.tsv\n' "$dir" "$ts"
}

state_file() {
	local dir="$1"
	printf '%s/last_sample_ts\n' "$dir"
}

raw_sample_file() {
	local dir="$1"
	printf '%s/last_source.tsv\n' "$dir"
}

state_version_file() {
	local dir="$1"
	printf '%s/schema_version\n' "$dir"
}

stats_cache_file() {
	local dir="$1"
	printf '%s/stats.json\n' "$dir"
}

write_atomic_line() {
	local value="$1"
	local path="$2"
	local tmp="${path}.new.$$"

	printf '%s\n' "$value" > "$tmp"
	mv "$tmp" "$path"
}

ensure_state_version() {
	local dir="$1"
	local version_path current_version

	version_path="$(state_version_file "$dir")"
	current_version="$(cat "$version_path" 2>/dev/null || true)"

	if [ "$current_version" = "$STATE_VERSION" ]; then
		mkdir -p "$dir/buckets"
		return 0
	fi

	rm -rf "$dir/buckets"
	mkdir -p "$dir/buckets"
	rm -f "$(state_file "$dir")" "$(raw_sample_file "$dir")" "$(stats_cache_file "$dir")"
	write_atomic_line "$STATE_VERSION" "$version_path"
	logger -t network-devices "traffic history reset for real-counter schema ${STATE_VERSION}" 2>/dev/null || true
}

current_epoch() {
	if [ -n "$NOW_OVERRIDE" ]; then
		printf '%s\n' "$NOW_OVERRIDE"
	else
		date +%s
	fi
}

release_writer_lock() {
	if [ "$LOCK_HELD" = "1" ]; then
		rm -rf "$LOCK_DIR"
		LOCK_HELD=0
	fi
}

acquire_writer_lock() {
	local now="$1"
	local started=0

	mkdir -p "$(dirname "$LOCK_DIR")"
	if ! mkdir "$LOCK_DIR" 2>/dev/null; then
		started="$(cat "$LOCK_DIR/started" 2>/dev/null || printf '0')"
		case "$started" in
			*[!0-9]*|'') started=0 ;;
		esac

		if [ "$started" -eq 0 ] || [ $((now - started)) -le "$LOCK_STALE_SECONDS" ]; then
			return 1
		fi

		rm -rf "$LOCK_DIR"
		mkdir "$LOCK_DIR" 2>/dev/null || return 1
	fi

	LOCK_HELD=1
	printf '%s\n' "$$" > "$LOCK_DIR/pid"
	printf '%s\n' "$now" > "$LOCK_DIR/started"
	trap release_writer_lock EXIT HUP INT TERM
	return 0
}

collect_current_tsv() {
	local json_file

	json_file="$(mktemp)"
	if [ -n "$SOURCE_FILE" ]; then
		cp "$SOURCE_FILE" "$json_file"
	else
		ubus call luci.blockusers get_users > "$json_file" 2>/dev/null || : > "$json_file"
	fi

	lua - "$json_file" <<'LUA'
local json_file = arg[1]
local f = io.open(json_file, "r")
local stdin = ""
local json

if f then
	stdin = f:read("*a") or ""
	f:close()
end

do
	local ok, mod = pcall(require, "luci.jsonc")
	if ok and mod then
		json = mod
	end
end

if not json then
	os.exit(0)
end

local payload = json.parse(stdin) or {}
local rows = type(payload.result) == "table" and payload.result or {}
local acc = {}
local device_ips = {}

local function is_ipv4(ip)
	return type(ip) == "string" and ip:match("^%d+%.%d+%.%d+%.%d+$") ~= nil
end

for _, row in ipairs(rows) do
	local mac = tostring(row.mac or ""):lower()
	local ip = tostring(row.ip or "")
	local rx = tonumber(row.rx_bytes) or 0
	local tx = tonumber(row.tx_bytes) or 0
	local device_key
	local source_key

	if mac ~= "" and mac ~= "00:00:00:00:00:00" then
		device_key = "mac:" .. mac
	elseif is_ipv4(ip) then
		device_key = "ip:" .. ip
	end

	if device_key then
		source_key = device_key .. "|" .. ip
		if is_ipv4(ip) then
			device_ips[device_key] = ip
		end

		local item = acc[source_key]
		if not item then
			item = {
				source_key = source_key,
				device_key = device_key,
				mac = mac,
				rx = 0,
				tx = 0
			}
			acc[source_key] = item
		end

		item.rx = item.rx + rx
		item.tx = item.tx + tx
	end
end

local keys = {}
for source_key in pairs(acc) do
	keys[#keys + 1] = source_key
end
table.sort(keys)

for _, source_key in ipairs(keys) do
	local item = acc[source_key]
	io.write(string.format("%s\t%s\t%s\t%s\t%.0f\t%.0f\n",
		item.source_key,
		item.device_key,
		item.mac or "",
		device_ips[item.device_key] or "",
		item.rx or 0,
		item.tx or 0
	))
end
LUA

	rm -f "$json_file"
}

build_delta_tsv() {
	local current_file="$1"
	local previous_file="$2"
	local delta_file="$3"

	lua - "$current_file" "$previous_file" "$delta_file" <<'LUA'
local current_file = arg[1]
local previous_file = arg[2]
local delta_file = arg[3]

local function split_tsv(line)
	local fields = {}
	for field in (line .. "\t"):gmatch("([^\t]*)\t") do
		fields[#fields + 1] = field
	end
	return fields
end

local function read_tsv(path)
	local rows = {}
	local f = io.open(path, "r")
	if not f then
		return rows
	end

	for line in f:lines() do
		local fields = split_tsv(line)
		local source_key = fields[1] or ""
		if source_key ~= "" then
			rows[source_key] = {
				source_key = source_key,
				device_key = fields[2] or "",
				mac = fields[3] or "",
				ip = fields[4] or "",
				rx = tonumber(fields[5]) or 0,
				tx = tonumber(fields[6]) or 0
			}
		end
	end

	f:close()
	return rows
end

local function delta_for(current, previous)
	current = tonumber(current) or 0
	previous = tonumber(previous)

	if previous == nil or current < previous then
		return 0
	end

	return current - previous
end

local current = read_tsv(current_file)
local previous = read_tsv(previous_file)
local keys = {}
local deltas = {}

for source_key in pairs(current) do
	keys[#keys + 1] = source_key
end

table.sort(keys)

for _, source_key in ipairs(keys) do
	local item = current[source_key]
	local prev = previous[source_key]
	local rx_delta = delta_for(item.rx, prev and prev.rx)
	local tx_delta = delta_for(item.tx, prev and prev.tx)
	local device_key = item.device_key

	rx_delta = math.floor(rx_delta or 0)
	tx_delta = math.floor(tx_delta or 0)

	if device_key ~= "" and (rx_delta > 0 or tx_delta > 0) then
		local delta = deltas[device_key]
		if not delta then
			delta = {
				key = device_key,
				mac = item.mac or "",
				ip = item.ip or "",
				rx = 0,
				tx = 0
			}
			deltas[device_key] = delta
		end
		if delta.ip == "" and item.ip ~= "" then
			delta.ip = item.ip
		end
		delta.rx = delta.rx + rx_delta
		delta.tx = delta.tx + tx_delta
	end
end

local device_keys = {}
for device_key in pairs(deltas) do
	device_keys[#device_keys + 1] = device_key
end
table.sort(device_keys)

local out = io.open(delta_file, "w")
if not out then
	os.exit(1)
end

for _, device_key in ipairs(device_keys) do
	local item = deltas[device_key]
	out:write(string.format("%s\t%s\t%s\t%.0f\t%.0f\n",
		item.key,
		item.mac or "",
		item.ip or "",
		item.rx or 0,
		item.tx or 0
	))
end

out:close()
LUA
}

merge_tsv_into_bucket() {
	local current_file="$1"
	local bucket_path="$2"
	local merged_file="${bucket_path}.new"

	lua - "$current_file" "$bucket_path" "$merged_file" <<'LUA'
local current_file = arg[1]
local bucket_file = arg[2]
local merged_file = arg[3]

local function read_tsv(path)
	local rows = {}
	local f = io.open(path, "r")
	if not f then
		return rows
	end

	for line in f:lines() do
		local key, mac, ip, rx, tx = line:match("^([^\t]*)\t([^\t]*)\t([^\t]*)\t([^\t]*)\t([^\t]*)$")
		if key and key ~= "" then
			rows[key] = {
				key = key,
				mac = mac or "",
				ip = ip or "",
				rx = tonumber(rx) or 0,
				tx = tonumber(tx) or 0
			}
		end
	end

	f:close()
	return rows
end

local merged = read_tsv(bucket_file)
local current = read_tsv(current_file)

for key, item in pairs(current) do
	local row = merged[key]
	if not row then
		row = {
			key = key,
			mac = item.mac or "",
			ip = item.ip or "",
			rx = 0,
			tx = 0
		}
		merged[key] = row
	end

	if row.ip == "" and item.ip ~= "" then
		row.ip = item.ip
	end

	row.rx = (row.rx or 0) + (item.rx or 0)
	row.tx = (row.tx or 0) + (item.tx or 0)
end

local keys = {}
for key in pairs(merged) do
	keys[#keys + 1] = key
end
table.sort(keys)

local out = io.open(merged_file, "w")
if not out then
	os.exit(1)
end

for _, key in ipairs(keys) do
	local item = merged[key]
	out:write(string.format("%s\t%s\t%s\t%.0f\t%.0f\n",
		item.key,
		item.mac or "",
		item.ip or "",
		item.rx or 0,
		item.tx or 0
	))
end

out:close()
LUA

	mv "$merged_file" "$bucket_path"
}

prune_buckets() {
	local dir="$1"
	local now="$2"
	local path base

	for path in "$dir"/buckets/*.tsv; do
		[ -f "$path" ] || continue
		base="$(basename "$path" .tsv)"
		case "$base" in
			*[!0-9]*|'') continue ;;
		esac
		if [ $((now - base)) -gt "$RETENTION_SECONDS" ]; then
			rm -f "$path"
		fi
	done
}

update_bucket() {
	local dir="$1"
	local now="$2"
	local state_path current_file delta_file raw_path last_ts bucket_ts bucket_path

	state_path="$(state_file "$dir")"
	raw_path="$(raw_sample_file "$dir")"
	last_ts=0
	if [ -f "$state_path" ]; then
		last_ts="$(cat "$state_path" 2>/dev/null || printf '0')"
	fi
	case "$last_ts" in
		*[!0-9]*|'') last_ts=0 ;;
	esac

	if [ "$last_ts" -gt "$now" ]; then
		last_ts=0
		rm -f "$raw_path"
	fi

	if [ "$last_ts" -gt 0 ] && [ $((now - last_ts)) -lt "$MIN_SAMPLE_GAP" ]; then
		return 2
	fi

	current_file="${dir}/.current.$$"
	delta_file="${dir}/.delta.$$"
	collect_current_tsv > "$current_file"

	if [ ! -s "$current_file" ]; then
		rm -f "$current_file" "$delta_file"
		return 3
	fi

	build_delta_tsv "$current_file" "$raw_path" "$delta_file"

	bucket_ts=$((now - (now % BUCKET_SECONDS)))
	bucket_path="$(bucket_file "$dir" "$bucket_ts")"
	if [ -s "$delta_file" ]; then
		merge_tsv_into_bucket "$delta_file" "$bucket_path"
	fi

	mv "$current_file" "$raw_path"
	rm -f "$delta_file"
	write_atomic_line "$now" "$state_path"
	return 0
}

emit_stats_json() {
	local dir="$1"
	local now="$2"

	lua - "$dir" "$now" <<'LUA'
local dir = arg[1]
local now = tonumber(arg[2]) or 0

local periods = {
	{ key = "1h", seconds = 3600, rows = {}, earliest = 0 },
	{ key = "24h", seconds = 86400, rows = {}, earliest = 0 },
	{ key = "7d", seconds = 604800, rows = {}, earliest = 0 }
}

local function read_tsv(path)
	local rows = {}
	local f = io.open(path, "r")
	if not f then
		return rows
	end

	for line in f:lines() do
		local key, mac, ip, rx, tx = line:match("^([^\t]*)\t([^\t]*)\t([^\t]*)\t([^\t]*)\t([^\t]*)$")
		if key and key ~= "" then
			rows[key] = {
				key = key,
				mac = mac or "",
				ip = ip or "",
				rx = tonumber(rx) or 0,
				tx = tonumber(tx) or 0
			}
		end
	end

	f:close()
	return rows
end

local function list_bucket_files()
	local files = {}
	local pipe = io.popen('ls -1 "' .. dir .. '/buckets"/*.tsv 2>/dev/null')
	if not pipe then
		return files
	end

	for path in pipe:lines() do
		local ts = tonumber(path:match("(%d+)%.tsv$"))
		if ts then
			files[#files + 1] = { path = path, ts = ts }
		end
	end

	pipe:close()
	table.sort(files, function(a, b) return a.ts < b.ts end)
	return files
end

local function add_rows(acc, rows)
	for key, item in pairs(rows) do
		local row = acc[key]
		if not row then
			row = {
				key = key,
				mac = item.mac or "",
				ip = item.ip or "",
				rx = 0,
				tx = 0
			}
			acc[key] = row
		end

		if row.ip == "" and item.ip ~= "" then
			row.ip = item.ip
		end

		row.rx = (row.rx or 0) + (item.rx or 0)
		row.tx = (row.tx or 0) + (item.tx or 0)
	end
end

local files = list_bucket_files()
for _, file in ipairs(files) do
	local matching = {}
	for _, period in ipairs(periods) do
		if file.ts >= now - period.seconds then
			matching[#matching + 1] = period
			if period.earliest == 0 or file.ts < period.earliest then
				period.earliest = file.ts
			end
		end
	end

	if #matching > 0 then
		local rows = read_tsv(file.path)
		for _, period in ipairs(matching) do
			add_rows(period.rows, rows)
		end
	end
end

local function build_items(period)
	local items = {}
	for _, item in pairs(period.rows) do
		items[#items + 1] = {
			key = item.key,
			mac = item.mac or "",
			ip = item.ip or "",
			rx = math.floor(item.rx or 0),
			tx = math.floor(item.tx or 0)
		}
	end

	table.sort(items, function(a, b)
		local at = (a.rx or 0) + (a.tx or 0)
		local bt = (b.rx or 0) + (b.tx or 0)
		if at ~= bt then
			return at > bt
		end
		return (a.key or "") < (b.key or "")
	end)

	local coverage = 0
	if period.earliest > 0 and now >= period.earliest then
		coverage = now - period.earliest
	end

	return items, coverage
end

local function json_escape(s)
	s = tostring(s or "")
	s = s:gsub("\\", "\\\\")
	s = s:gsub("\"", "\\\"")
	s = s:gsub("\n", "\\n")
	s = s:gsub("\r", "\\r")
	s = s:gsub("\t", "\\t")
	return s
end

local function emit_items(items)
	for i, item in ipairs(items) do
		if i > 1 then io.write(",") end
		io.write("{")
		io.write("\"key\":\"", json_escape(item.key), "\",")
		io.write("\"mac\":\"", json_escape(item.mac), "\",")
		io.write("\"ip\":\"", json_escape(item.ip), "\",")
		io.write("\"rx_bytes\":", tostring(item.rx or 0), ",")
		io.write("\"tx_bytes\":", tostring(item.tx or 0))
		io.write("}")
	end
end

local p1_items, p1_cov = build_items(periods[1])
local p24_items, p24_cov = build_items(periods[2])
local p7_items, p7_cov = build_items(periods[3])

io.write("{\"ok\":true,\"generated_at\":", tostring(now), ",\"periods\":{")
io.write("\"1h\":{\"coverage\":", tostring(p1_cov), ",\"items\":["); emit_items(p1_items); io.write("]},")
io.write("\"24h\":{\"coverage\":", tostring(p24_cov), ",\"items\":["); emit_items(p24_items); io.write("]},")
io.write("\"7d\":{\"coverage\":", tostring(p7_cov), ",\"items\":["); emit_items(p7_items); io.write("]}")
io.write("}}")
LUA
}

refresh_stats_cache() {
	local dir="$1"
	local now="$2"
	local cache_path tmp

	cache_path="$(stats_cache_file "$dir")"
	tmp="${cache_path}.new.$$"
	emit_stats_json "$dir" "$now" > "$tmp"
	mv "$tmp" "$cache_path"
}

emit_empty_stats_json() {
	local now="$1"

	printf '{"ok":true,"generated_at":%s,"periods":{"1h":{"coverage":0,"items":[]},"24h":{"coverage":0,"items":[]},"7d":{"coverage":0,"items":[]}}}' "$now"
}

cmd_sample() {
	local dir now update_status

	dir="$(choose_state_dir)"
	now="$(current_epoch)"

	if ! acquire_writer_lock "$now"; then
		printf '{"ok":true,"sampled_at":%s,"skipped":true,"reason":"writer_busy"}\n' "$now"
		return 0
	fi

	ensure_state_version "$dir"
	update_status=0
	update_bucket "$dir" "$now" || update_status=$?
	prune_buckets "$dir" "$now"
	refresh_stats_cache "$dir" "$now"

	case "$update_status" in
		0)
			printf '{"ok":true,"sampled_at":%s}\n' "$now"
			;;
		2)
			printf '{"ok":true,"sampled_at":%s,"skipped":true,"reason":"sample_gap"}\n' "$now"
			;;
		*)
			printf '{"ok":false,"sampled_at":%s,"error":"source_unavailable"}\n' "$now"
			return 1
			;;
	esac
}

cmd_stats() {
	local dir now version cache_path

	dir="$(choose_state_dir)"
	now="$(current_epoch)"
	version="$(cat "$(state_version_file "$dir")" 2>/dev/null || true)"
	cache_path="$(stats_cache_file "$dir")"

	if [ "$version" != "$STATE_VERSION" ]; then
		emit_empty_stats_json "$now"
	elif [ -s "$cache_path" ]; then
		cat "$cache_path"
	else
		emit_stats_json "$dir" "$now"
	fi
}

case "${1:-stats}" in
	sample)
		cmd_sample
		;;
	stats)
		cmd_stats
		;;
	*)
		echo "Usage: $0 {sample|stats}" >&2
		exit 1
		;;
esac
