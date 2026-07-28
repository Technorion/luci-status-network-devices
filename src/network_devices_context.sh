#!/bin/sh

# Shared runtime discovery for local client-facing networks.

ND_CONTEXT_UPLINK_NETWORKS_READY=0
ND_CONTEXT_UPLINK_NETWORKS=""
ND_CONTEXT_LOCAL_NETWORKS_READY=0
ND_CONTEXT_LOCAL_NETWORKS=""
ND_CONTEXT_LOCAL_DEVICES_READY=0
ND_CONTEXT_LOCAL_DEVICES=""
ND_CONTEXT_LOCAL_BRIDGES_READY=0
ND_CONTEXT_LOCAL_BRIDGES=""
ND_CONTEXT_WIFI_IFNAMES_READY=0
ND_CONTEXT_WIFI_IFNAMES=""

nd_unique_words() {
	tr ' ' '\n' | sed '/^[[:space:]]*$/d' | awk '!seen[$0]++'
}

nd_uplink_networks() {
	local section name masq networks

	if [ "$ND_CONTEXT_UPLINK_NETWORKS_READY" = "1" ]; then
		[ -z "$ND_CONTEXT_UPLINK_NETWORKS" ] || printf '%s\n' "$ND_CONTEXT_UPLINK_NETWORKS"
		return 0
	fi

	for section in $(uci -q show firewall 2>/dev/null | sed -n 's/^firewall\.\([^.=]*\)=zone$/\1/p'); do
		name="$(uci -q get "firewall.${section}.name" 2>/dev/null || true)"
		masq="$(uci -q get "firewall.${section}.masq" 2>/dev/null || true)"
		networks="$(uci -q get "firewall.${section}.network" 2>/dev/null || true)"

		case "$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')" in
			wan|wwan|uplink|internet|modem|tailscale|vpn|wg|wg[0-9]*|awg|awg[0-9]*)
				printf '%s\n' "$networks"
				continue
			;;
		esac

		[ "$masq" = "1" ] && printf '%s\n' "$networks"
	done | nd_unique_words
}

nd_is_uplink_network() {
	local lookup="${1:-}"

	[ -n "$lookup" ] || return 1
	nd_uplink_networks | grep -Fxq "$lookup"
}

nd_local_networks() {
	local section network ignore mode proto networks

	if [ "$ND_CONTEXT_LOCAL_NETWORKS_READY" = "1" ]; then
		[ -z "$ND_CONTEXT_LOCAL_NETWORKS" ] || printf '%s\n' "$ND_CONTEXT_LOCAL_NETWORKS"
		return 0
	fi

	{
		for section in $(uci -q show dhcp 2>/dev/null | sed -n 's/^dhcp\.\([^.=]*\)=dhcp$/\1/p'); do
			network="$(uci -q get "dhcp.${section}.interface" 2>/dev/null || true)"
			ignore="$(uci -q get "dhcp.${section}.ignore" 2>/dev/null || true)"
			[ "$ignore" = "1" ] && continue
			[ -n "$network" ] || continue
			nd_is_uplink_network "$network" || printf '%s\n' "$network"
		done

		for section in $(uci -q show firewall 2>/dev/null | sed -n 's/^firewall\.\([^.=]*\)=zone$/\1/p'); do
			networks="$(uci -q get "firewall.${section}.network" 2>/dev/null || true)"
			for network in $networks; do
				nd_is_uplink_network "$network" || printf '%s\n' "$network"
			done
		done

		for section in $(uci -q show wireless 2>/dev/null | sed -n 's/^wireless\.\([^.=]*\)=wifi-iface$/\1/p'); do
			mode="$(uci -q get "wireless.${section}.mode" 2>/dev/null || true)"
			case "$mode" in
				ap|mesh|adhoc) ;;
				*) continue ;;
			esac
			networks="$(uci -q get "wireless.${section}.network" 2>/dev/null || true)"
			for network in $networks; do
				nd_is_uplink_network "$network" || printf '%s\n' "$network"
			done
		done

		for section in $(uci -q show network 2>/dev/null | sed -n 's/^network\.\([^.=]*\)=interface$/\1/p'); do
			[ "$section" = "loopback" ] && continue
			nd_is_uplink_network "$section" && continue
			proto="$(uci -q get "network.${section}.proto" 2>/dev/null || true)"
			[ "$proto" = "static" ] && printf '%s\n' "$section"
		done

		uci -q get network.lan >/dev/null 2>&1 && printf 'lan\n'
	} | nd_unique_words
}

nd_network_devices() {
	local network="${1:-}"
	local status device

	[ -n "$network" ] || return 0
	status="$(ubus call "network.interface.${network}" status 2>/dev/null || true)"

	if [ -n "$status" ] && command -v jsonfilter >/dev/null 2>&1; then
		printf '%s' "$status" | jsonfilter -q -e '@.l3_device' -e '@.device' 2>/dev/null || true
	elif [ -n "$status" ]; then
		printf '%s\n' "$status" | sed -n 's/.*"l3_device"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p'
		printf '%s\n' "$status" | sed -n 's/.*"device"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p'
	fi

	uci -q get "network.${network}.device" 2>/dev/null || true
	uci -q get "network.${network}.ifname" 2>/dev/null || true
}

nd_local_devices() {
	local network device devices

	if [ "$ND_CONTEXT_LOCAL_DEVICES_READY" = "1" ]; then
		[ -z "$ND_CONTEXT_LOCAL_DEVICES" ] || printf '%s\n' "$ND_CONTEXT_LOCAL_DEVICES"
		return 0
	fi

	devices="$(
		for network in $(nd_local_networks); do
			nd_network_devices "$network"
		done | nd_unique_words
	)"

	for device in $devices; do
		case "$device" in
			""|lo|@*|*[!A-Za-z0-9_.:@-]*) continue ;;
		esac
		device="${device%%@*}"
		[ -d "/sys/class/net/${device}" ] || ip link show dev "$device" >/dev/null 2>&1 || continue
		printf '%s\n' "$device"
	done | awk '!seen[$0]++'
}

nd_local_bridges() {
	local device base master bridge

	if [ "$ND_CONTEXT_LOCAL_BRIDGES_READY" = "1" ]; then
		[ -z "$ND_CONTEXT_LOCAL_BRIDGES" ] || printf '%s\n' "$ND_CONTEXT_LOCAL_BRIDGES"
		return 0
	fi

	{
		for device in $(nd_local_devices); do
			if [ -d "/sys/class/net/${device}/bridge" ]; then
				printf '%s\n' "$device"
				continue
			fi

			base="${device%%.*}"
			[ -d "/sys/class/net/${base}/bridge" ] && printf '%s\n' "$base"

			if [ -L "/sys/class/net/${device}/master" ]; then
				master="$(readlink -f "/sys/class/net/${device}/master" 2>/dev/null || true)"
				bridge="${master##*/}"
				[ -d "/sys/class/net/${bridge}/bridge" ] && printf '%s\n' "$bridge"
			fi
		done
	} | awk '!seen[$0]++'
}

nd_neighbor_lines() {
	local device

	for device in $(nd_local_devices); do
		ip neigh show dev "$device" 2>/dev/null || true
	done | awk '!seen[$0]++'
}

nd_local_addresses() {
	local device

	for device in $(nd_local_devices); do
		ip -o -4 addr show dev "$device" 2>/dev/null | awk '{ sub(/\/.*/, "", $4); print $4 }'
	done | awk '!seen[$0]++'
}

nd_wifi_ifnames() {
	local status

	if [ "$ND_CONTEXT_WIFI_IFNAMES_READY" = "1" ]; then
		[ -z "$ND_CONTEXT_WIFI_IFNAMES" ] || printf '%s\n' "$ND_CONTEXT_WIFI_IFNAMES"
		return 0
	fi

	{
		status="$(ubus call iwinfo devices 2>/dev/null || true)"
		if [ -n "$status" ] && command -v jsonfilter >/dev/null 2>&1; then
			printf '%s' "$status" | jsonfilter -q -e '@.devices[*]' 2>/dev/null || true
		fi

		iwinfo 2>/dev/null | awk '/^[^[:space:]]+[[:space:]]+ESSID:/ { print $1 }'
		iw dev 2>/dev/null | awk '$1 == "Interface" { print $2 }'

		for status in /sys/class/net/*/wireless; do
			[ -d "$status" ] && basename "$(dirname "$status")"
		done

		uci -q show wireless 2>/dev/null | sed -n "s/^wireless\.[^.]*\.ifname='\([^']*\)'$/\1/p"
	} | nd_unique_words | while IFS= read -r status; do
		case "$status" in
			""|*[!A-Za-z0-9_.:@-]*) continue ;;
		esac
		printf '%s\n' "${status%%@*}"
	done
}

nd_wifi_assoc_dump() {
	local ifname info ssid mode role

	for ifname in $(nd_wifi_ifnames); do
		info="$(iwinfo "$ifname" info 2>/dev/null || true)"
		ssid="$(printf '%s\n' "$info" | sed -n 's/.*ESSID: "\(.*\)".*/\1/p' | head -n 1 | tr '\t\r\n' '   ')"
		mode="$(iw dev "$ifname" info 2>/dev/null | sed -n 's/^[[:space:]]*type[[:space:]]\+//p' | head -n 1)"
		[ -n "$mode" ] || mode="$(printf '%s\n' "$info" | sed -n 's/.*Mode: \([^[:space:]]*\).*/\1/p' | head -n 1)"
		role="client"
		case "$(printf '%s %s %s' "$ifname" "$ssid" "$mode" | tr '[:upper:]' '[:lower:]')" in
			*mesh*) role="mesh" ;;
		esac

		printf '@@NETWORK_DEVICES_WIFI\t%s\t%s\t%s\n' "$ifname" "$role" "$ssid"
		iwinfo "$ifname" assoclist 2>/dev/null || true
	done
}

nd_wifi_assoc_one() {
	local lookup="${1:-}"
	local ifname

	case "$lookup" in
		""|*[!A-Za-z0-9_.:@-]*) return 1 ;;
	esac

	for ifname in $(nd_wifi_ifnames); do
		[ "$lookup" = "$ifname" ] || continue
		iwinfo "$ifname" assoclist 2>/dev/null || true
		return 0
	done

	return 0
}

nd_bridge_port_ifname() {
	local bridge="${1:-}"
	local port="${2:-}"
	local path value

	for path in "/sys/class/net/${bridge}/brif/"*; do
		[ -f "${path}/port_no" ] || continue
		value="$(cat "${path}/port_no" 2>/dev/null || true)"
		value="$(printf '%d' "$value" 2>/dev/null || true)"
		[ "$value" = "$port" ] && {
			basename "$path"
			return 0
		}
	done
}

nd_bridge_fdb() {
	local bridge port mac local_flag age ifname fdb

	for bridge in $(nd_local_bridges); do
		if command -v bridge >/dev/null 2>&1; then
			bridge fdb show br "$bridge" 2>/dev/null | awk '
				{
					skip = 0
					for (i = 2; i <= NF; i++)
						if ($i == "self" || $i == "local")
							skip = 1
					if (!skip)
						print
				}
			'
			continue
		fi

		fdb="$(brctl showmacs "$bridge" 2>/dev/null || true)"
		printf '%s\n' "$fdb"
		printf '%s\n' "$fdb" | while read -r port mac local_flag age; do
			[ "$local_flag" = "no" ] || continue
			ifname="$(nd_bridge_port_ifname "$bridge" "$port")"
			[ -n "$ifname" ] || continue
			printf '@@NETWORK_DEVICES_FDB\t%s\t%s\t%s\n' "$bridge" "$ifname" "$(printf '%s' "$mac" | tr '[:upper:]' '[:lower:]')"
		done
	done
}

nd_bridge_show() {
	local bridge ifname

	for bridge in $(nd_local_bridges); do
		if command -v brctl >/dev/null 2>&1; then
			brctl show "$bridge" 2>/dev/null || true
			continue
		fi

		for ifname in "/sys/class/net/${bridge}/brif/"*; do
			[ -e "$ifname" ] || continue
			printf '@@NETWORK_DEVICES_BRIDGE\t%s\t%s\n' "$bridge" "$(basename "$ifname")"
		done
	done
}

nd_context_prepare_snapshot() {
	[ "$ND_CONTEXT_UPLINK_NETWORKS_READY" = "1" ] || {
		ND_CONTEXT_UPLINK_NETWORKS="$(nd_uplink_networks)"
		ND_CONTEXT_UPLINK_NETWORKS_READY=1
	}
	[ "$ND_CONTEXT_LOCAL_NETWORKS_READY" = "1" ] || {
		ND_CONTEXT_LOCAL_NETWORKS="$(nd_local_networks)"
		ND_CONTEXT_LOCAL_NETWORKS_READY=1
	}
	[ "$ND_CONTEXT_LOCAL_DEVICES_READY" = "1" ] || {
		ND_CONTEXT_LOCAL_DEVICES="$(nd_local_devices)"
		ND_CONTEXT_LOCAL_DEVICES_READY=1
	}
	[ "$ND_CONTEXT_LOCAL_BRIDGES_READY" = "1" ] || {
		ND_CONTEXT_LOCAL_BRIDGES="$(nd_local_bridges)"
		ND_CONTEXT_LOCAL_BRIDGES_READY=1
	}
	[ "$ND_CONTEXT_WIFI_IFNAMES_READY" = "1" ] || {
		ND_CONTEXT_WIFI_IFNAMES="$(nd_wifi_ifnames)"
		ND_CONTEXT_WIFI_IFNAMES_READY=1
	}
}

nd_arp_scan() {
	local device

	command -v arp-scan >/dev/null 2>&1 || return 0
	for device in $(nd_local_devices); do
		arp-scan --interface="$device" --localnet 2>/dev/null || true
	done
}
