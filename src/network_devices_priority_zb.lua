local json = require("luci.jsonc")

local outbounds_path = "/tmp/zeroblock/sing-box.d/30-outbounds.json"
local route_path = "/tmp/zeroblock/sing-box.d/40-route.json"
local priority_suffix = {
	high = "__ndp_high",
	very_high = "__ndp_very_high"
}
local priority_order = { "very_high", "high" }
local clone_marks = {
	high = 0x40010000,
	very_high = 0x40020000
}

local function read_text(path)
	local fh = io.open(path, "r")
	if not fh then
		return nil
	end

	local data = fh:read("*a")
	fh:close()
	return data
end

local function write_text(path, data)
	local fh = io.open(path, "w")
	if not fh then
		return false
	end

	fh:write(data)
	fh:write("\n")
	fh:close()
	return true
end

local function read_json(path)
	local text = read_text(path)
	if not text or text == "" then
		return nil, text
	end

	return json.parse(text), text
end

local function stringify(value)
	local encoded = json.stringify(value, true)
	if encoded and encoded:sub(-1) == "\n" then
		return encoded:sub(1, -2)
	end
	return encoded
end

local function deepcopy(value)
	if type(value) ~= "table" then
		return value
	end

	local copy = {}
	for key, inner in pairs(value) do
		copy[key] = deepcopy(inner)
	end
	return copy
end

local function is_array(tbl)
	if type(tbl) ~= "table" then
		return false
	end

	local max = 0
	local count = 0
	for key, _ in pairs(tbl) do
		if type(key) ~= "number" then
			return false
		end
		if key > max then
			max = key
		end
		count = count + 1
	end

	return max == count
end

local function append_unique(list, seen, value)
	if type(value) ~= "string" or value == "" then
		return
	end

	if not seen[value] then
		list[#list + 1] = value
		seen[value] = true
	end
end

local function split_words(value)
	local items = {}
	if type(value) ~= "string" then
		return items
	end

	for token in value:gmatch("%S+") do
		items[#items + 1] = token
	end
	return items
end

local function env_set(name)
	local set = {}
	for _, token in ipairs(split_words(os.getenv(name) or "")) do
		set[token] = true
	end
	return set
end

local function is_ndp_tag(tag)
	if type(tag) ~= "string" then
		return false
	end

	return tag:find("__ndp_", 1, true) ~= nil
end

local function clone_tag(tag, level)
	return tostring(tag) .. priority_suffix[level]
end

local function base_tag(tag)
	if type(tag) ~= "string" then
		return tag
	end

	for _, suffix in pairs(priority_suffix) do
		if tag:sub(-#suffix) == suffix then
			return tag:sub(1, #tag - #suffix)
		end
	end

	return tag
end

local function build_outbound_maps(outbounds)
	local by_tag = {}
	local selectors = {}

	for _, outbound in ipairs(outbounds) do
		if type(outbound) == "table" and type(outbound.tag) == "string" then
			by_tag[outbound.tag] = outbound
			if outbound.type == "selector" then
				selectors[outbound.tag] = outbound
			end
		end
	end

	return by_tag, selectors
end

local function clean_outbounds(outbounds)
	local cleaned = {}

	for _, outbound in ipairs(outbounds or {}) do
		if type(outbound) ~= "table" or not is_ndp_tag(outbound.tag) then
			cleaned[#cleaned + 1] = outbound
		end
	end

	return cleaned
end

local function find_source_holder(rule)
	if type(rule) ~= "table" then
		return nil
	end

	if is_array(rule.source_ip_cidr) then
		return rule
	end

	if is_array(rule.rules) then
		for _, subrule in ipairs(rule.rules) do
			if type(subrule) == "table" and is_array(subrule.source_ip_cidr) then
				return subrule
			end
		end
	end

	return nil
end

local function clone_with_ips(rule, outbound_tag, ip_list)
	local cloned = deepcopy(rule)
	local holder = find_source_holder(cloned)

	if holder then
		holder.source_ip_cidr = deepcopy(ip_list)
	end
	cloned.outbound = outbound_tag
	return cloned
end

local function normalize_ip_list(list, merged)
	local result = {}
	local seen = {}

	for _, value in ipairs(list or {}) do
		append_unique(result, seen, value)
	end
	for _, value in ipairs(merged or {}) do
		append_unique(result, seen, value)
	end

	return result
end

local function partition_ips(ip_list, high_set, very_high_set)
	local very_high = {}
	local high = {}
	local rest = {}

	for _, value in ipairs(ip_list or {}) do
		if very_high_set[value] then
			very_high[#very_high + 1] = value
		elseif high_set[value] then
			high[#high + 1] = value
		else
			rest[#rest + 1] = value
		end
	end

	return very_high, high, rest
end

local function remove_ndp_rules(route_rules)
	local cleaned = {}
	local merged = {}

	for _, rule in ipairs(route_rules or {}) do
		if type(rule) == "table" and is_ndp_tag(rule.outbound) then
			local holder = find_source_holder(rule)
			local base = base_tag(rule.outbound)
			if holder and is_array(holder.source_ip_cidr) and type(base) == "string" then
				merged[base] = merged[base] or {}
				for _, value in ipairs(holder.source_ip_cidr) do
					merged[base][#merged[base] + 1] = value
				end
			end
		else
			cleaned[#cleaned + 1] = rule
		end
	end

	return cleaned, merged
end

local function make_tag_set(list)
	local result = {}
	for _, value in ipairs(list or {}) do
		result[value] = true
	end
	return result
end

local out_data, out_text = read_json(outbounds_path)
local route_data, route_text = read_json(route_path)

if not out_data or not route_data or type(out_data.outbounds) ~= "table" or type(route_data.route) ~= "table" or type(route_data.route.rules) ~= "table" then
	io.write(json.stringify({
		ok = true,
		changed = false,
		patched_selectors = 0
	}))
	os.exit(0)
end

local high_set = env_set("NDP_HIGH_IPS")
local very_high_set = env_set("NDP_VERY_HIGH_IPS")
local clean_out = clean_outbounds(out_data.outbounds)
local out_by_tag, selectors = build_outbound_maps(clean_out)
local clean_rules, merged_ips = remove_ndp_rules(route_data.route.rules)
local new_rules = {}
local selectors_to_patch = {}

for _, rule in ipairs(clean_rules) do
	if type(rule) ~= "table" or type(rule.outbound) ~= "string" or not selectors[rule.outbound] then
		new_rules[#new_rules + 1] = rule
	else
		local holder = find_source_holder(rule)
		if not holder then
			new_rules[#new_rules + 1] = rule
		else
			local merged_list = normalize_ip_list(holder.source_ip_cidr or {}, merged_ips[rule.outbound])
			local very_high_ips, high_ips, rest_ips = partition_ips(merged_list, high_set, very_high_set)

			if #very_high_ips > 0 then
				new_rules[#new_rules + 1] = clone_with_ips(rule, clone_tag(rule.outbound, "very_high"), very_high_ips)
				selectors_to_patch[rule.outbound] = true
			end

			if #high_ips > 0 then
				new_rules[#new_rules + 1] = clone_with_ips(rule, clone_tag(rule.outbound, "high"), high_ips)
				selectors_to_patch[rule.outbound] = true
			end

			if #rest_ips > 0 then
				local base_rule = deepcopy(rule)
				local base_holder = find_source_holder(base_rule)
				base_holder.source_ip_cidr = rest_ips
				new_rules[#new_rules + 1] = base_rule
			end
		end
	end
end

route_data.route.rules = new_rules
out_data.outbounds = clean_out

local appended = {}

for selector_tag, _ in pairs(selectors_to_patch) do
	local selector = out_by_tag[selector_tag]
	if selector then
		local selector_outbounds = {}
		local selector_outbound_set = {}
		for _, tag in ipairs(selector.outbounds or {}) do
			append_unique(selector_outbounds, selector_outbound_set, tag)
		end

		local auto_tag
		local auto_obj
		for _, child_tag in ipairs(selector_outbounds) do
			local child = out_by_tag[child_tag]
			if child and child.type == "urltest" then
				auto_tag = child_tag
				auto_obj = child
				break
			end
		end

		local node_tags = {}
		if auto_obj and is_array(auto_obj.outbounds) then
			for _, child_tag in ipairs(auto_obj.outbounds) do
				node_tags[#node_tags + 1] = child_tag
			end
		else
			for _, child_tag in ipairs(selector_outbounds) do
				if child_tag ~= auto_tag then
					node_tags[#node_tags + 1] = child_tag
				end
			end
		end

		local node_tag_set = make_tag_set(node_tags)

		local required_levels = {}
		for _, rule in ipairs(new_rules) do
			if type(rule) == "table" and type(rule.outbound) == "string" then
				if rule.outbound == clone_tag(selector_tag, "very_high") then
					required_levels.very_high = true
				elseif rule.outbound == clone_tag(selector_tag, "high") then
					required_levels.high = true
				end
			end
		end

		for _, level in ipairs(priority_order) do
			if required_levels[level] then
			local cloned_node_tags = {}
			for _, node_tag in ipairs(node_tags) do
				local outbound = out_by_tag[node_tag]
				if outbound then
					local clone_outbound = deepcopy(outbound)
					clone_outbound.tag = clone_tag(node_tag, level)
					clone_outbound.routing_mark = clone_marks[level]
					appended[#appended + 1] = clone_outbound
					cloned_node_tags[#cloned_node_tags + 1] = clone_outbound.tag
				end
			end

			local cloned_auto_tag
			if auto_obj then
				local auto_clone = deepcopy(auto_obj)
				cloned_auto_tag = clone_tag(auto_tag, level)
				auto_clone.tag = cloned_auto_tag
				auto_clone.outbounds = cloned_node_tags
				appended[#appended + 1] = auto_clone
			end

			local selector_clone = deepcopy(selector)
			selector_clone.tag = clone_tag(selector_tag, level)
			selector_clone.outbounds = {}
			for _, child_tag in ipairs(selector_outbounds) do
				if child_tag == auto_tag and cloned_auto_tag then
					selector_clone.outbounds[#selector_clone.outbounds + 1] = cloned_auto_tag
				elseif node_tag_set[child_tag] then
					selector_clone.outbounds[#selector_clone.outbounds + 1] = clone_tag(child_tag, level)
				else
					selector_clone.outbounds[#selector_clone.outbounds + 1] = child_tag
				end
			end
			if type(selector_clone.default) == "string" then
				if selector_clone.default == auto_tag and cloned_auto_tag then
					selector_clone.default = cloned_auto_tag
				elseif node_tag_set[selector_clone.default] then
					selector_clone.default = clone_tag(selector_clone.default, level)
				end
			end
			appended[#appended + 1] = selector_clone
			end
		end
	end
end

for _, outbound in ipairs(appended) do
	out_data.outbounds[#out_data.outbounds + 1] = outbound
end

local new_out_text = stringify(out_data)
local new_route_text = stringify(route_data)
local changed = (new_out_text ~= (out_text or "")) or (new_route_text ~= (route_text or ""))

if changed then
	assert(write_text(outbounds_path, new_out_text))
	assert(write_text(route_path, new_route_text))
end

io.write(json.stringify({
	ok = true,
	changed = changed,
	patched_selectors = (function()
		local count = 0
		for _, _ in pairs(selectors_to_patch) do
			count = count + 1
		end
		return count
	end)()
}))
