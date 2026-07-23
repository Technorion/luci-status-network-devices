#!/bin/sh

set -e

USB_BASE="/mnt/ROUTER-LOGS/network-devices-history"
TMP_BASE="/tmp/lib/network-devices-history"
BUCKET_SECONDS=60
RETENTION_SECONDS=691200
MIN_SAMPLE_GAP=2
STATE_VERSION=2

choose_state_dir() {
	local dir=""

	if [ -d /mnt/ROUTER-LOGS ] && mkdir -p "$USB_BASE" 2>/dev/null; then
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

ensure_state_version() {
	local dir="$1"
	local version_path current_version stamp backup suffix

	version_path="$(state_version_file "$dir")"
	current_version="$(cat "$version_path" 2>/dev/null || true)"

	if [ "$current_version" = "$STATE_VERSION" ]; then
		mkdir -p "$dir/buckets"
		return 0
	fi

	stamp="$(date +%Y%m%d%H%M%S 2>/dev/null || date +%s)"
	backup="$dir/buckets.pre-delta-$stamp"
	suffix=0
	while [ -e "$backup" ]; do
		suffix=$((suffix + 1))
		backup="$dir/buckets.pre-delta-$stamp-$suffix"
	done

	if [ -d "$dir/buckets" ]; then
		mv "$dir/buckets" "$backup" 2>/dev/null || true
	fi

	mkdir -p "$dir/buckets"
	rm -f "$(state_file "$dir")" "$(raw_sample_file "$dir")"
	printf '%s\n' "$STATE_VERSION" > "$version_path"
}

current_epoch() {
	date +%s
}

collect_current_tsv() {
	local json_file

	json_file="$(mktemp)"
	ubus call luci.blockusers get_users > "$json_file" 2>/dev/null || : > "$json_file"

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

local function is_ipv4(ip)
	return type(ip) == "string" and ip:match("^%d+%.%d+%.%d+%.%d+$") ~= nil
end

for _, row in ipairs(rows) do
	local mac = tostring(row.mac or ""):lower()
	local ip = tostring(row.ip or "")
	local rx = tonumber(row.rx_bytes) or 0
	local tx = tonumber(row.tx_bytes) or 0
	local key

	if mac ~= "" and mac ~= "00:00:00:00:00:00" then
		key = "mac:" .. mac
	elseif is_ipv4(ip) then
		key = "ip:" .. ip
	end

	if key then
		local item = acc[key]
		if not item then
			item = {
				key = key,
				mac = mac,
				ip = is_ipv4(ip) and ip or "",
				rx = 0,
				tx = 0,
				rx_speed = 0,
				tx_speed = 0
			}
			acc[key] = item
		end

		if item.ip == "" and is_ipv4(ip) then
			item.ip = ip
		end

		item.rx = item.rx + rx
		item.tx = item.tx + tx
		item.rx_speed = item.rx_speed + (tonumber(row.rx_speed_bytes) or 0)
		item.tx_speed = item.tx_speed + (tonumber(row.tx_speed_bytes) or 0)
	end
end

local keys = {}
for key in pairs(acc) do
	keys[#keys + 1] = key
end
table.sort(keys)

for _, key in ipairs(keys) do
	local item = acc[key]
	io.write(string.format("%s\t%s\t%s\t%.0f\t%.0f\t%.0f\t%.0f\n",
		item.key,
		item.mac or "",
		item.ip or "",
		item.rx or 0,
		item.tx or 0,
		item.rx_speed or 0,
		item.tx_speed or 0
	))
end
LUA

	rm -f "$json_file"
}

build_delta_tsv() {
	local current_file="$1"
	local previous_file="$2"
	local delta_file="$3"
	local elapsed="$4"

	lua - "$current_file" "$previous_file" "$delta_file" "$elapsed" <<'LUA'
local current_file = arg[1]
local previous_file = arg[2]
local delta_file = arg[3]
local elapsed = tonumber(arg[4]) or 0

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
		local key = fields[1] or ""
		if key ~= "" then
			rows[key] = {
				key = key,
				mac = fields[2] or "",
				ip = fields[3] or "",
				rx = tonumber(fields[4]) or 0,
				tx = tonumber(fields[5]) or 0,
				rx_speed = tonumber(fields[6]) or 0,
				tx_speed = tonumber(fields[7]) or 0
			}
		end
	end

	f:close()
	return rows
end

local function delta_for(current, previous, speed)
	current = tonumber(current) or 0
	previous = tonumber(previous)
	speed = tonumber(speed) or 0

	local raw_delta = previous and (current - previous) or nil
	local speed_delta = 0

	if elapsed > 0 and speed > 0 then
		speed_delta = speed * elapsed
	end

	if raw_delta and raw_delta >= 0 then
		if speed_delta > 0 then
			if raw_delta == 0 or raw_delta < speed_delta * 0.35 or raw_delta > speed_delta * 3 then
				return speed_delta
			end
		end
		return raw_delta
	end

	if speed_delta > 0 then
		return speed_delta
	end

	if previous then
		return current
	end

	return 0
end

local current = read_tsv(current_file)
local previous = read_tsv(previous_file)
local keys = {}

for key in pairs(current) do
	keys[#keys + 1] = key
end

table.sort(keys)

local out = io.open(delta_file, "w")
if not out then
	os.exit(1)
end

for _, key in ipairs(keys) do
	local item = current[key]
	local prev = previous[key]
	local rx_delta = delta_for(item.rx, prev and prev.rx, item.rx_speed)
	local tx_delta = delta_for(item.tx, prev and prev.tx, item.tx_speed)

	rx_delta = math.floor(rx_delta or 0)
	tx_delta = math.floor(tx_delta or 0)

	if rx_delta > 0 or tx_delta > 0 then
		out:write(string.format("%s\t%s\t%s\t%.0f\t%.0f\n",
			item.key,
			item.mac or "",
			item.ip or "",
			rx_delta,
			tx_delta
		))
	end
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
	local state_path current_file delta_file raw_path last_ts elapsed bucket_ts bucket_path

	state_path="$(state_file "$dir")"
	raw_path="$(raw_sample_file "$dir")"
	last_ts=0
	if [ -f "$state_path" ]; then
		last_ts="$(cat "$state_path" 2>/dev/null || printf '0')"
	fi
	case "$last_ts" in
		*[!0-9]*|'') last_ts=0 ;;
	esac

	if [ "$last_ts" -gt 0 ] && [ $((now - last_ts)) -lt "$MIN_SAMPLE_GAP" ]; then
		return 0
	fi

	elapsed=0
	if [ "$last_ts" -gt 0 ] && [ "$now" -ge "$last_ts" ]; then
		elapsed=$((now - last_ts))
	fi

	current_file="${dir}/.current.$$"
	delta_file="${dir}/.delta.$$"
	collect_current_tsv > "$current_file"

	if [ ! -s "$current_file" ]; then
		rm -f "$current_file" "$delta_file"
		return 0
	fi

	build_delta_tsv "$current_file" "$raw_path" "$delta_file" "$elapsed"

	bucket_ts=$((now - (now % BUCKET_SECONDS)))
	bucket_path="$(bucket_file "$dir" "$bucket_ts")"
	if [ -s "$delta_file" ]; then
		merge_tsv_into_bucket "$delta_file" "$bucket_path"
	fi

	mv "$current_file" "$raw_path"
	rm -f "$delta_file"
	printf '%s\n' "$now" > "$state_path"
}

emit_stats_json() {
	local dir="$1"
	local now="$2"

	lua - "$dir" "$now" <<'LUA'
local dir = arg[1]
local now = tonumber(arg[2]) or 0

local periods = {
	["1h"] = 3600,
	["24h"] = 86400,
	["7d"] = 604800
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

local function build_period(window)
	local cutoff = now - window
	local acc = {}
	local earliest = 0

	for _, file in ipairs(list_bucket_files()) do
		if file.ts >= cutoff then
			if earliest == 0 or file.ts < earliest then
				earliest = file.ts
			end

			local rows = read_tsv(file.path)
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
	end

	local items = {}
	for _, item in pairs(acc) do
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
	if earliest > 0 and now >= earliest then
		coverage = now - earliest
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

local p1_items, p1_cov = build_period(periods["1h"])
local p24_items, p24_cov = build_period(periods["24h"])
local p7_items, p7_cov = build_period(periods["7d"])

io.write("{\"ok\":true,\"periods\":{")
io.write("\"1h\":{\"coverage\":", tostring(p1_cov), ",\"items\":["); emit_items(p1_items); io.write("]},")
io.write("\"24h\":{\"coverage\":", tostring(p24_cov), ",\"items\":["); emit_items(p24_items); io.write("]},")
io.write("\"7d\":{\"coverage\":", tostring(p7_cov), ",\"items\":["); emit_items(p7_items); io.write("]}")
io.write("}}")
LUA
}

cmd_sample() {
	local dir now

	dir="$(choose_state_dir)"
	ensure_state_version "$dir"
	now="$(current_epoch)"
	update_bucket "$dir" "$now"
	prune_buckets "$dir" "$now"
	printf '{"ok":true,"sampled_at":%s}\n' "$now"
}

cmd_stats() {
	local dir now

	dir="$(choose_state_dir)"
	ensure_state_version "$dir"
	now="$(current_epoch)"
	update_bucket "$dir" "$now"
	prune_buckets "$dir" "$now"
	emit_stats_json "$dir" "$now"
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
