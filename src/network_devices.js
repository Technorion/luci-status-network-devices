'use strict';
'require view';
'require rpc';
'require network';
'require dom';
'require ui';
'require poll';

var callLuciDHCPLeases = rpc.declare({
	object: 'luci-rpc',
	method: 'getDHCPLeases',
	expect: { '': {} }
});

var callLuciHostHints = rpc.declare({
	object: 'luci-rpc',
	method: 'getHostHints',
	expect: { '': {} }
});

var callExec = rpc.declare({
	object: 'file',
	method: 'exec',
	params: [ 'command', 'params' ],
	expect: { stdout: '' }
});

var callBlockUsersGetUsers = rpc.declare({
	object: 'luci.blockusers',
	method: 'get_users',
	expect: { result: [] }
});

var MESH_HELPER_PATH = '/usr/libexec/network-devices/mesh_nodes.sh';
var RENAME_HELPER_PATH = '/usr/libexec/network-devices/rename_host.sh';
var ROUTE_HELPER_PATH = '/usr/libexec/network-devices/route_device.sh';
var TRAFFIC_HISTORY_HELPER_PATH = '/usr/libexec/network-devices/traffic_history.sh';
var TRAFFIC_PERIOD_CHOICES = [
	{ key: '1h', label: '1 час' },
	{ key: '24h', label: '24 часа' },
	{ key: '7d', label: '7 дней' }
];

function formatMacDisplay(mac) {
	mac = String(mac || '').trim().toLowerCase();
	if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac))
		return '-';
	return mac.toUpperCase();
}

function isValidHostLabel(name) {
	name = String(name || '').trim();
	return /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9])?$/.test(name);
}

function hostNameValidationMessage(name) {
	name = String(name || '').trim();

	if (!name)
		return 'Имя не должно быть пустым.';

	if (!isValidHostLabel(name))
		return 'Допустимы только латиница, цифры, дефис и подчёркивание, без пробелов. Имя должно начинаться и заканчиваться буквой или цифрой.';

	return '';
}

function describeHostActionError(err) {
	var text = String(err || '');

	if (/invalid_name/.test(text))
		return 'Недопустимое имя хоста. Разрешены только латиница, цифры, дефис и подчёркивание, без пробелов.';
	if (/empty_name/.test(text))
		return 'Имя не должно быть пустым.';
	if (/unknown_action/.test(text))
		return 'Неизвестное действие для записи устройства.';

	return text;
}

function execStdout(result) {
	if (typeof result === 'string')
		return result;
	if (result && typeof result.stdout === 'string')
		return result.stdout;
	return '';
}

function parseJsonSafe(text) {
	try {
		return JSON.parse(String(text || '').trim() || '{}');
	}
	catch (e) {
		return null;
	}
}

function parseRouteSectionsData(value) {
	var parsed = parseJsonSafe(execStdout(value));
	var sections;

	if (!parsed || parsed.ok !== true)
		return { available: false, sections: [] };

	sections = Array.isArray(parsed.sections) ? parsed.sections.map(function(section) {
		return {
			name: String(section && section.name || ''),
			connectionType: String(section && section.connection_type || ''),
			enabled: section && section.enabled === true,
			fullyRoutedIps: Array.isArray(section && section.fully_routed_ips) ? section.fully_routed_ips.map(function(ip) {
				return String(ip || '').trim();
			}).filter(function(ip) {
				return !!ip;
			}) : []
		};
	}).filter(function(section) {
		return !!section.name;
	}) : [];

	return {
		available: parsed.available === true && sections.length > 0,
		sections: sections
	};
}

function parseTrafficHistoryData(value) {
	var parsed = parseJsonSafe(execStdout(value));
	var out = {
		available: false,
		periods: {
			'1h': { coverage: 0, byMac: Object.create(null), byIp: Object.create(null) },
			'24h': { coverage: 0, byMac: Object.create(null), byIp: Object.create(null) },
			'7d': { coverage: 0, byMac: Object.create(null), byIp: Object.create(null) }
		}
	};

	function applyItems(periodKey, items, coverage) {
		var period = out.periods[periodKey];

		period.coverage = +coverage || 0;

		(items || []).forEach(function(item) {
			var mac = String(item && item.mac || '').trim().toLowerCase();
			var ip = String(item && item.ip || '').trim();
			var stats = {
				rxBytes: +item.rx_bytes || 0,
				txBytes: +item.tx_bytes || 0
			};

			if (mac && mac !== '00:00:00:00:00:00')
				period.byMac[mac] = stats;
			if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip))
				period.byIp[ip] = stats;
		});
	}

	if (!parsed || parsed.ok !== true || !parsed.periods)
		return out;

	applyItems('1h', parsed.periods['1h'] && parsed.periods['1h'].items, parsed.periods['1h'] && parsed.periods['1h'].coverage);
	applyItems('24h', parsed.periods['24h'] && parsed.periods['24h'].items, parsed.periods['24h'] && parsed.periods['24h'].coverage);
	applyItems('7d', parsed.periods['7d'] && parsed.periods['7d'].items, parsed.periods['7d'] && parsed.periods['7d'].coverage);

	out.available = true;
	return out;
}

function normalizeHostname(name) {
	name = String(name || '').trim();
	if (!name || name === '*' || name === '(none)')
		return '';
	return name.replace(/\.lan$/i, '');
}

function normalizeVendor(vendor) {
	vendor = String(vendor || '').trim();
	if (!vendor)
		return '';
	if (/unknown/i.test(vendor) || /locally administered/i.test(vendor))
		return '';
	return vendor;
}

function displayNameOrDefault(name) {
	name = normalizeHostname(name);
	return name || 'Без имени';
}

function hasMeaningfulName(name) {
	name = normalizeHostname(name);
	return !!name;
}

function looksLikeRouterIdentity(name) {
	name = String(name || '').toLowerCase();
	return /(routerich|openwrt|keenetic|tl-wa|repeater|extender|router|ap\b|mesh|wifi)/.test(name);
}

function isTailnetAddress(ip) {
	var m = String(ip || '').match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
	var a, b;

	if (!m)
		return false;

	a = +m[1];
	b = +m[2];
	return a === 100 && b >= 64 && b <= 127;
}

function ipToSortKey(ip) {
	var m = String(ip || '').match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
	if (!m)
		return Number.MAX_SAFE_INTEGER;
	return ((+m[1]) * 16777216) + ((+m[2]) * 65536) + ((+m[3]) * 256) + (+m[4]);
}

function formatBytesShort(value) {
	value = +value || 0;

	if (value >= 1073741824)
		return (value / 1073741824).toFixed(1) + ' GB';
	if (value >= 1048576)
		return (value / 1048576).toFixed(1) + ' MB';
	if (value >= 1024)
		return (value / 1024).toFixed(1) + ' KB';

	return value + ' B';
}

function formatSpeedShort(value) {
	value = +value || 0;

	if (value >= 1048576)
		return (value / 1048576).toFixed(1) + ' MB/s';
	if (value >= 1024)
		return (value / 1024).toFixed(1) + ' KB/s';

	return value + ' B/s';
}

function keyFor(ip, mac) {
	if (mac)
		return 'mac:' + mac.toLowerCase();
	if (ip)
		return 'ip:' + ip;
	return null;
}

function canonicalizeMac(mac) {
	var parts, first;

	mac = String(mac || '').trim().toLowerCase();
	if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac))
		return '';

	parts = mac.split(':');
	first = parseInt(parts[0], 16);
	if (isNaN(first))
		return mac;

	parts[0] = ('0' + (first & 0xfd).toString(16)).slice(-2);
	return parts.join(':');
}

function isRealtimeSource(source) {
	return source === 'neigh' || source === 'bridge' ||
		source === 'wifi' || source === 'scan';
}

function markSource(entry, source) {
	if (!source)
		return;

	if (!entry.sources)
		entry.sources = Object.create(null);

	entry.sources[source] = true;
}

function hasAnyRealtimeSource(entry) {
	var sources = entry.sources || {};

	return Object.keys(sources).some(function(source) {
		return !!sources[source] && isRealtimeSource(source);
	});
}

function hasAnyKnownSource(entry) {
	var sources = entry.sources || {};

	return Object.keys(sources).some(function(source) {
		return !!sources[source];
	});
}

function parseArpScan(stdout) {
	var out = [];

	String(stdout || '').split(/\r?\n/).forEach(function(line) {
		var trimmed = line.trim();
		var parts, ip, mac, vendor;

		if (!trimmed || /^Interface:/.test(trimmed) || /^Starting arp-scan/.test(trimmed) || /^Ending arp-scan/.test(trimmed))
			return;

		parts = trimmed.split(/\t+/);
		if (parts.length < 2)
			return;

		ip = String(parts[0] || '').trim();
		mac = String(parts[1] || '').trim().toLowerCase();
		vendor = normalizeVendor(parts.slice(2).join(' '));

		if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip) || !mac)
			return;

		out.push({ ip: ip, mac: mac, vendor: vendor, source: 'scan' });
	});

	return out;
}

function parseIpNeigh(stdout) {
	var out = [];

	String(stdout || '').split(/\r?\n/).forEach(function(line) {
		var trimmed = line.trim();
		var m;

		if (!trimmed || trimmed.indexOf('FAILED') >= 0)
			return;

		m = trimmed.match(/^(\d+\.\d+\.\d+\.\d+)\s+.*?\slladdr\s+([0-9a-f:]{17})\s+/i);
		if (!m)
			return;

		out.push({ ip: m[1], mac: m[2].toLowerCase(), source: 'neigh' });
	});

	return out;
}

function parseLuciCandidates(stdout) {
	var out = [];

	String(stdout || '').split(/\r?\n/).forEach(function(line) {
		var parts = String(line || '').trim().split(/\t+/);

		if (parts.length < 2)
			return;

		if (!/^\d+\.\d+\.\d+\.\d+$/.test(parts[0]))
			return;

		out.push({
			ip: parts[0],
			mac: String(parts[1] || '').trim().toLowerCase(),
			name: normalizeHostname(parts.slice(2).join(' '))
		});
	});

	return out;
}

function parseStaticHostsConfig(stdout) {
	var rows = [];
	var acc = Object.create(null);

	String(stdout || '').split(/\r?\n/).forEach(function(line) {
		var m = String(line || '').trim().match(/^dhcp\.@host\[(\d+)\]\.(name|ip|mac)='([^']*)'$/);
		var idx;

		if (!m)
			return;

		idx = m[1];
		if (!acc[idx])
			acc[idx] = { ip: '', mac: '', name: '' };

		acc[idx][m[2]] = m[3];
	});

	Object.keys(acc).forEach(function(idx) {
		rows.push({
			ip: String(acc[idx].ip || '').trim(),
			mac: String(acc[idx].mac || '').trim().toLowerCase(),
			name: normalizeHostname(acc[idx].name),
			saved: true
		});
	});

	return rows;
}

function parseDeviceHintsConfig(stdout) {
	var rows = [];
	var acc = Object.create(null);

	String(stdout || '').split(/\r?\n/).forEach(function(line) {
		var sectionMatch = String(line || '').trim().match(/^network_devices\.([^.=]+)=device_hint$/);
		var valueMatch;
		var idx;

		if (sectionMatch) {
			idx = sectionMatch[1];
			if (!acc[idx]) {
				acc[idx] = {
					ip: '',
					mac: '',
					linkType: '',
					meshNodeIp: '',
					viaLabel: ''
				};
			}
			return;
		}

		valueMatch = String(line || '').trim().match(/^network_devices\.([^.=]+)\.(ip|mac|link_type|mesh_node_ip|via_label)='([^']*)'$/);
		if (!valueMatch)
			return;

		idx = valueMatch[1];
		if (!acc[idx]) {
			acc[idx] = {
				ip: '',
				mac: '',
				linkType: '',
				meshNodeIp: '',
				viaLabel: ''
			};
		}

		switch (valueMatch[2]) {
		case 'ip':
			acc[idx].ip = String(valueMatch[3] || '').trim();
			break;
		case 'mac':
			acc[idx].mac = String(valueMatch[3] || '').trim().toLowerCase();
			break;
		case 'link_type':
			acc[idx].linkType = String(valueMatch[3] || '').trim();
			break;
		case 'mesh_node_ip':
			acc[idx].meshNodeIp = String(valueMatch[3] || '').trim();
			break;
		case 'via_label':
			acc[idx].viaLabel = String(valueMatch[3] || '').trim();
			break;
		}
	});

	Object.keys(acc).forEach(function(idx) {
		if (!acc[idx].linkType)
			return;

		rows.push({
			ip: acc[idx].ip,
			mac: acc[idx].mac,
			linkType: acc[idx].linkType,
			meshNodeIp: acc[idx].meshNodeIp,
			viaLabel: acc[idx].viaLabel
		});
	});

	return rows;
}

function parseBridgeMacs(stdout, portMap) {
	var out = [];

	String(stdout || '').split(/\r?\n/).forEach(function(line) {
		var trimmed = line.trim();
		var m;

		if (!trimmed || /^port no/i.test(trimmed))
			return;

		m = trimmed.match(/^(\d+)\s+([0-9a-f:]{17})\s+(yes|no)\s+/i);
		if (m) {
			if (String(m[3]).toLowerCase() === 'yes')
				return;

			out.push({
				mac: m[2].toLowerCase(),
				linkType: 'wired',
				source: 'bridge',
				bridgePort: String(m[1]),
				bridgeIfname: portMap ? String(portMap[String(m[1])] || '') : ''
			});
			return;
		}

		m = trimmed.match(/^([0-9a-f:]{17})\s+dev\s+(\S+)(?:\s+master\s+\S+)?(.*)$/i);
		if (!m || /\b(self|permanent)\b/i.test(m[3] || ''))
			return;

		out.push({ mac: m[1].toLowerCase(), linkType: 'wired', source: 'bridge' });
	});

	return out;
}

function parseBridgePortMap(stdout) {
	var map = Object.create(null);
	var lines = String(stdout || '').split(/\r?\n/);
	var portNo = 0;
	var seenBridge = false;

	lines.forEach(function(line) {
		var trimmed = line.trim();
		var iface = '';
		var m;

		if (!trimmed)
			return;

		if (/^bridge name\s+/i.test(trimmed))
			return;

		if (!seenBridge) {
			m = trimmed.match(/^br-lan\s+\S+\s+\S+\s+(\S+)$/);
			if (!m)
				return;

			iface = String(m[1] || '').trim();
			seenBridge = true;
		}
		else {
			iface = trimmed;
		}

		if (!iface)
			return;

		portNo++;
		map[String(portNo)] = iface;
	});

	return map;
}

function looksLikeWifiBridgeDevice(name) {
	name = String(name || '').toLowerCase();

	return /(tl-wa|repeater|extender|keenetic|openwrt|mesh|router|ap\b|wifi)/.test(name);
}

function looksLikeWifiOnlyClient(name) {
	name = String(name || '').toLowerCase();

	return /(android|galaxy|realme|iphone|ipad|pixel|redmi|xiaomi|espressif|bouffalolab|bl602|^esp[-_a-z0-9]*|tl-wa\d+re|sonoff|yandex-station|^npi[a-z0-9]*)/.test(name);
}

function formatWifiRate(rate) {
	var value = rate;

	if (rate && typeof rate === 'object')
		value = rate.rate;

	value = +value;
	if (!(value > 0))
		return '';

	return (value / 1000).toFixed(1) + ' Mbit/s';
}

function parseIwinfoAssocBlock(stdout, ifname, ssid) {
	var rows = [];
	var blocks = String(stdout || '').split(/\n\s*\n/).map(function(block) {
		return block.trim();
	}).filter(function(block) {
		return !!block;
	});

	blocks.forEach(function(block) {
		var lines = block.split(/\r?\n/);
		var head = lines[0] || '';
		var macMatch = head.match(/^([0-9a-f:]{17})\s+(-?\d+)\s+dBm\s+\/\s+(-?\d+)\s+dBm/i);
		var rxMatch = (lines[1] || '').match(/RX:\s+([0-9.]+)\s+MBit\/s/i);
		var txMatch = (lines[2] || '').match(/TX:\s+([0-9.]+)\s+MBit\/s/i);

		if (!macMatch)
			return;

		rows.push({
			mac: String(macMatch[1] || '').trim().toLowerCase(),
			linkType: 'wifi',
			source: 'wifi',
			ifname: ifname,
			ssid: ssid || '',
			signal: +macMatch[2],
			noise: +macMatch[3],
			rxRate: rxMatch ? (String(rxMatch[1]) + ' Mbit/s') : '',
			txRate: txMatch ? (String(txMatch[1]) + ' Mbit/s') : ''
		});
	});

	return rows;
}

function wifiSignalIcon(signal) {
	var quality;

	signal = +signal;
	if (!(signal <= 0))
		return L.resource('icons/signal-none.svg');

	quality = Math.max(0, Math.min(100, ((signal + 110) / 70) * 100));

	if (quality === 0)
		return L.resource('icons/signal-000-000.svg');
	if (quality < 25)
		return L.resource('icons/signal-000-025.svg');
	if (quality < 50)
		return L.resource('icons/signal-025-050.svg');
	if (quality < 75)
		return L.resource('icons/signal-050-075.svg');

	return L.resource('icons/signal-075-100.svg');
}

function chooseName(entry) {
	return normalizeHostname(entry.savedName) ||
		normalizeHostname(entry.hostname) ||
		normalizeHostname(entry.hintName) ||
		normalizeVendor(entry.vendor) ||
		'';
}

function getClassificationIdentity(row) {
	return String(
		(row && row.hostname) ||
		(row && row.hintName) ||
		(row && row.vendor) ||
		''
	);
}

function hasDirectWifiEvidence(row) {
	var sources = row && row.sources ? row.sources : {};

	return !!(
		(sources && sources.wifi) ||
		(row && row.signal != null) ||
		(row && row.noise != null) ||
		(row && row.rxRate) ||
		(row && row.txRate) ||
		(row && row.ssid) ||
		(/(phy\d+-ap\d*|wlan|wifi)/i.test(String(row && row.ifname || '')))
	);
}

function canInferDirectWifi(row) {
	if (!row)
		return false;

	if (row.bridgePort || row.bridgeIfname)
		return false;

	if (!row.online && !row.trafficActive && !hasAnyRealtimeSource(row))
		return false;

	return looksLikeWifiOnlyClient(getClassificationIdentity(row));
}

function collectLeaseRows(leasesData) {
	return Array.isArray(leasesData && leasesData.dhcp_leases) ? leasesData.dhcp_leases.map(function(lease) {
		return {
			ip: String(lease.ipaddr || lease.ip || '').trim(),
			mac: String(lease.macaddr || lease.mac || '').trim().toLowerCase(),
			hostname: normalizeHostname(lease.hostname),
			source: 'lease'
		};
	}) : [];
}

function collectHintRows(hostHints) {
	var rows = [];

	Object.keys(hostHints || {}).forEach(function(macKey) {
		var item = hostHints[macKey] || {};
		var mac = String(macKey || '').trim().toLowerCase();
		var ip = '';
		var name = normalizeHostname(item.name);

		if (!mac)
			return;

		if (Array.isArray(item.ipaddrs)) {
			ip = item.ipaddrs.find(function(addr) {
				return /^\d+\.\d+\.\d+\.\d+$/.test(String(addr || '').trim());
			}) || '';
		}

		rows.push({
			ip: String(ip || '').trim(),
			mac: mac,
			hintName: name,
			source: 'hint'
		});
	});

	return rows;
}

function mergeRows(rows) {
	var map = Object.create(null);

	rows.forEach(function(row) {
		var ip = String(row.ip || '').trim();
		var mac = String(row.mac || '').trim().toLowerCase();
		var key = keyFor(ip, mac);

		if (!key)
			return;

		if (!map[key]) {
			map[key] = {
				ip: ip,
				mac: mac,
				hostname: '',
				hintName: '',
				vendor: '',
				linkType: '',
				ifname: '',
				ssid: '',
				signal: null,
				noise: null,
				rxRate: '',
				txRate: '',
				bridgePort: '',
				bridgeIfname: '',
				wifiBridgeName: '',
				sources: Object.create(null)
			};
		}

		markSource(map[key], row.source);

		if (ip && !map[key].ip)
			map[key].ip = ip;
		if (mac && !map[key].mac)
			map[key].mac = mac;
		if (normalizeHostname(row.hostname))
			map[key].hostname = normalizeHostname(row.hostname);
		if (normalizeHostname(row.hintName))
			map[key].hintName = normalizeHostname(row.hintName);
		if (normalizeVendor(row.vendor))
			map[key].vendor = normalizeVendor(row.vendor);
		if (row.linkType === 'wifi')
			map[key].linkType = 'wifi';
		else if (!map[key].linkType && row.linkType === 'wired')
			map[key].linkType = 'wired';
		if (row.ifname && !map[key].ifname)
			map[key].ifname = row.ifname;
		if (row.ssid && !map[key].ssid)
			map[key].ssid = row.ssid;
		if (row.signal != null)
			map[key].signal = row.signal;
		if (row.noise != null)
			map[key].noise = row.noise;
		if (row.rxRate)
			map[key].rxRate = row.rxRate;
		if (row.txRate)
			map[key].txRate = row.txRate;
		if (row.bridgePort && !map[key].bridgePort)
			map[key].bridgePort = row.bridgePort;
		if (row.bridgeIfname && !map[key].bridgeIfname)
			map[key].bridgeIfname = row.bridgeIfname;
	});

	return Object.keys(map).map(function(key) {
		var item = map[key];

		item.name = chooseName(item);

		if (!item.linkType && item.mac && hasAnyRealtimeSource(item))
			item.linkType = 'wired';

		return item;
	}).filter(function(item) {
		return hasAnyKnownSource(item);
	});
}

function applyBridgeWifiInference(rows) {
	var byPort = Object.create(null);

	(rows || []).forEach(function(row) {
		if (!row.bridgePort)
			return;

		if (!byPort[row.bridgePort])
			byPort[row.bridgePort] = [];

		byPort[row.bridgePort].push(row);
	});

	Object.keys(byPort).forEach(function(port) {
		var group = byPort[port];
		var bridgeDevice = group.find(function(row) {
			return (
				row.linkType === 'wifi' &&
				(
					/(mesh|phy\d+-mesh\d*|phy\d+-ap\d*|wlan|wifi)/i.test(String(row.ifname || '')) ||
					/routerich-mesh/i.test(String(row.ssid || ''))
				) &&
				(
					looksLikeWifiBridgeDevice(row.name) ||
					looksLikeWifiBridgeDevice(row.hostname) ||
					looksLikeWifiBridgeDevice(row.hintName) ||
					looksLikeWifiBridgeDevice(row.vendor)
				)
			);
		});

		if (!bridgeDevice)
			return;

		group.forEach(function(row) {
			if (row.linkType === 'wifi')
				return;

			row.linkType = 'wifi-bridge';
			row.wifiBridgeName = bridgeDevice.name || bridgeDevice.hostname || bridgeDevice.hintName || '';
		});
	});

	return (rows || []).sort(function(a, b) {
		var byIp = ipToSortKey(a.ip) - ipToSortKey(b.ip);
		if (byIp !== 0)
			return byIp;
		return String(a.name).localeCompare(String(b.name));
	});
}

function applyBridgePortHints(rows, bridgeOut, bridgeShowOut) {
	var portMap = parseBridgePortMap(bridgeShowOut);
	var macToPort = Object.create(null);

	String(bridgeOut || '').split(/\r?\n/).forEach(function(line) {
		var m = String(line || '').trim().match(/^(\d+)\s+([0-9a-f:]{17})\s+(yes|no)\s+/i);

		if (!m || String(m[3]).toLowerCase() === 'yes')
			return;

		macToPort[String(m[2]).toLowerCase()] = {
			port: String(m[1]),
			ifname: String(portMap[String(m[1])] || '')
		};
	});

	(rows || []).forEach(function(row) {
		var hint = row.mac ? macToPort[String(row.mac).toLowerCase()] : null;

		if (!hint)
			return;

		if (!row.bridgePort)
			row.bridgePort = hint.port;
		if (!row.bridgeIfname)
			row.bridgeIfname = hint.ifname;
	});

	return rows;
}

function linkTypeRank(linkType) {
	if (linkType === 'wifi')
		return 3;
	if (linkType === 'wifi-bridge')
		return 2;
	if (linkType === 'wired')
		return 1;
	return 0;
}

function dedupeRows(rows) {
	var map = Object.create(null);

	(rows || []).forEach(function(row) {
		var key = row.ip ? ('ipname:' + row.ip + '|' + String(row.name || '').toLowerCase()) : '';
		var existing;

		if (!key) {
			key = 'mac:' + String(row.mac || '').toLowerCase();
			if (!key || key === 'mac:')
				key = 'row:' + Math.random();
		}

		existing = map[key];
		if (!existing) {
			map[key] = row;
			return;
		}

		if (linkTypeRank(row.linkType) > linkTypeRank(existing.linkType))
			existing.linkType = row.linkType;

		if (!existing.mac && row.mac)
			existing.mac = row.mac;
		if (!existing.ip && row.ip)
			existing.ip = row.ip;
		if (!existing.hintName && row.hintName)
			existing.hintName = row.hintName;
		if (!existing.hostname && row.hostname)
			existing.hostname = row.hostname;
		if (!existing.vendor && row.vendor)
			existing.vendor = row.vendor;
		if (!existing.ifname && row.ifname)
			existing.ifname = row.ifname;
		if (!existing.ssid && row.ssid)
			existing.ssid = row.ssid;
		if (existing.signal == null && row.signal != null)
			existing.signal = row.signal;
		if (existing.noise == null && row.noise != null)
			existing.noise = row.noise;
		if (!existing.rxRate && row.rxRate)
			existing.rxRate = row.rxRate;
		if (!existing.txRate && row.txRate)
			existing.txRate = row.txRate;
		if (!existing.bridgePort && row.bridgePort)
			existing.bridgePort = row.bridgePort;
		if (!existing.bridgeIfname && row.bridgeIfname)
			existing.bridgeIfname = row.bridgeIfname;
		if (!existing.wifiBridgeName && row.wifiBridgeName)
			existing.wifiBridgeName = row.wifiBridgeName;
		Object.keys(row.sources || {}).forEach(function(source) {
			markSource(existing, source);
		});
	});

	return Object.keys(map).map(function(key) {
		return map[key];
	}).sort(function(a, b) {
		var byIp = ipToSortKey(a.ip) - ipToSortKey(b.ip);
		if (byIp !== 0)
			return byIp;
		return String(a.name).localeCompare(String(b.name));
	});
}

function collectWifiRows(wifiNetworks) {
	return Promise.all((wifiNetworks || []).map(function(net) {
		return L.resolveDefault(net.getAssocList(), []).then(function(list) {
			return (list || []).map(function(sta) {
				return {
					mac: String(sta.mac || '').trim().toLowerCase(),
					linkType: 'wifi',
					source: 'wifi',
					ifname: String(net.getIfname() || '').trim(),
					ssid: String(net.getActiveSSID() || '').trim(),
					signal: sta.signal,
					noise: sta.noise,
					rxRate: formatWifiRate(sta.rx),
					txRate: formatWifiRate(sta.tx)
				};
			});
		});
	})).then(function(chunks) {
		return [].concat.apply([], chunks);
	});
}

function collectRawWifiRows(rawApOut, rawMesh24Out, rawMesh5Out) {
	return [].concat(
		parseIwinfoAssocBlock(rawApOut, 'phy0-ap0', ''),
		parseIwinfoAssocBlock(rawMesh24Out, 'phy0-mesh0', 'Routerich-Mesh'),
		parseIwinfoAssocBlock(rawMesh5Out, 'phy1-mesh0', 'Routerich-Mesh')
	);
}

function collectPassiveRows(leasesData, hostHints, ipNeighOut, bridgeOut, bridgeShowOut, wifiRows, arpScanOut) {
	return dedupeRows(applyBridgeWifiInference(applyBridgePortHints(mergeRows([].concat(
		collectLeaseRows(leasesData),
		collectHintRows(hostHints),
		parseIpNeigh(ipNeighOut),
		parseBridgeMacs(bridgeOut, parseBridgePortMap(bridgeShowOut)),
		wifiRows || [],
		parseArpScan(arpScanOut)
	)), bridgeOut, bridgeShowOut)));
}

function buildMeshSavedMaps(meshProbeData) {
	var byKey = Object.create(null);
	var byIp = Object.create(null);

	((meshProbeData && meshProbeData.probes) || []).forEach(function(section) {
		var item = {
			key: canonicalizeMac(section.key || section.mesh_mac),
			meshMac: String(section.mesh_mac || '').trim().toLowerCase(),
			ip: String(section.ip || '').trim(),
			name: normalizeHostname(section.name),
			username: String(section.username || '').trim(),
			password: String(section.password || '')
		};

		if (item.key)
			byKey[item.key] = item;
		if (item.ip)
			byIp[item.ip] = item;
	});

	return { byKey: byKey, byIp: byIp };
}

function buildHostHintMaps(leasesData, hostHints, ipNeighOut) {
	var byExact = Object.create(null);
	var byCanon = Object.create(null);
	var ipByExact = Object.create(null);
	var ipByCanon = Object.create(null);

	function putHost(mac, payload) {
		var canon = canonicalizeMac(mac);

		if (!mac)
			return;

		if (!byExact[mac])
			byExact[mac] = payload;
		if (canon && !byCanon[canon])
			byCanon[canon] = payload;
	}

	function putIp(mac, ip) {
		var canon = canonicalizeMac(mac);

		if (!mac || !ip)
			return;

		if (!ipByExact[mac])
			ipByExact[mac] = ip;
		if (canon && !ipByCanon[canon])
			ipByCanon[canon] = ip;
	}

	collectHintRows(hostHints).forEach(function(row) {
		putHost(row.mac, {
			name: normalizeHostname(row.hintName),
			ip: row.ip || ''
		});
		if (row.ip)
			putIp(row.mac, row.ip);
	});

	collectLeaseRows(leasesData).forEach(function(row) {
		putHost(row.mac, {
			name: normalizeHostname(row.hostname),
			ip: row.ip || ''
		});
		if (row.ip)
			putIp(row.mac, row.ip);
	});

	parseIpNeigh(ipNeighOut).forEach(function(row) {
		putIp(row.mac, row.ip);
	});

	return {
		byExact: byExact,
		byCanon: byCanon,
		ipByExact: ipByExact,
		ipByCanon: ipByCanon
	};
}

function scoreMeshCandidate(meshMac, candidateMac) {
	var mesh = String(meshMac || '').toLowerCase().split(':');
	var cand = String(candidateMac || '').toLowerCase().split(':');
	var score = 0;
	var i, meshLast, candLast;

	if (mesh.length !== 6 || cand.length !== 6)
		return -1;

	if (canonicalizeMac(meshMac) === canonicalizeMac(candidateMac))
		score += 50;

	for (i = 1; i < 5; i++) {
		if (mesh[i] === cand[i])
			score += 10;
	}

	meshLast = parseInt(mesh[5], 16);
	candLast = parseInt(cand[5], 16);
	if (!isNaN(meshLast) && !isNaN(candLast))
		score -= Math.abs(meshLast - candLast);

	return score;
}

function parseMeshNodeRows(rawMesh24Out, rawMesh5Out) {
	return [].concat(
		parseIwinfoAssocBlock(rawMesh24Out, 'phy0-mesh0', 'Routerich-Mesh'),
		parseIwinfoAssocBlock(rawMesh5Out, 'phy1-mesh0', 'Routerich-Mesh')
	).map(function(row) {
		row.linkType = 'mesh-node';
		row.meshKey = canonicalizeMac(row.mac);
		return row;
	});
}

function parseMeshProbeData(execResult) {
	var parsed = {};
	var stdout = execStdout(execResult);

	try {
		parsed = JSON.parse(String(stdout || '{}'));
	}
	catch (e) {
		parsed = {};
	}

	return parsed && typeof parsed === 'object' ? parsed : {};
}

function buildMeshProbeMaps(meshProbeData) {
	var byKey = Object.create(null);
	var byIp = Object.create(null);
	var clientByMac = Object.create(null);
	var hostNodesByMac = Object.create(null);

	(meshProbeData.probes || []).forEach(function(probe) {
		var item = {
			key: canonicalizeMac(probe.key || probe.mesh_mac),
			ip: String(probe.ip || '').trim(),
			name: normalizeHostname(probe.name),
			username: String(probe.username || '').trim(),
			password: String(probe.password || ''),
			authOk: !!probe.auth_ok,
			error: String(probe.error || '').trim(),
			clientCount: +probe.client_count || 0
		};

		if (item.key)
			byKey[item.key] = item;
		if (item.ip)
			byIp[item.ip] = item;

		(probe.clients || []).forEach(function(client) {
			var mac = String(client.mac || '').trim().toLowerCase();

			if (!mac)
				return;

			clientByMac[mac] = {
				nodeKey: item.key,
				nodeIp: item.ip,
				nodeName: item.name,
				signal: client.signal,
				noise: client.noise,
				rxRate: String(client.rx_rate || '').trim(),
				txRate: String(client.tx_rate || '').trim(),
				ifname: String(client.ifname || '').trim()
			};
		});

		(probe.host_macs || []).forEach(function(hostMac) {
			var mac = String(hostMac || '').trim().toLowerCase();

			if (!mac)
				return;

			if (!hostNodesByMac[mac])
				hostNodesByMac[mac] = [];

			hostNodesByMac[mac].push({
				nodeKey: item.key,
				nodeIp: item.ip,
				nodeName: item.name
			});
		});
	});

	return {
		byKey: byKey,
		byIp: byIp,
		clientByMac: clientByMac,
		hostNodesByMac: hostNodesByMac
	};
}

function collectMeshNodes(leasesData, hostHints, ipNeighOut, rawMeshRows, savedMaps, probeMaps, luciCandidatesOut) {
	var maps = buildHostHintMaps(leasesData, hostHints, ipNeighOut);
	var luciCandidates = parseLuciCandidates(luciCandidatesOut);

	return (rawMeshRows || []).map(function(row) {
		var exact = String(row.mac || '').trim().toLowerCase();
		var canon = canonicalizeMac(exact);
		var host = maps.byExact[exact] || maps.byCanon[canon] || {};
		var ip = maps.ipByExact[exact] || maps.ipByCanon[canon] || host.ip || '';
		var saved = savedMaps.byKey[canon] || savedMaps.byIp[ip] || {};
		var probe = probeMaps.byKey[canon] || probeMaps.byIp[ip] || {};
		var name = normalizeHostname(host.name) || normalizeHostname(saved.name) || ('Mesh ' + exact.toUpperCase());

		ip = ip || saved.ip || probe.ip || '';

		if (!ip && luciCandidates.length) {
			luciCandidates.sort(function(a, b) {
				return scoreMeshCandidate(exact, b.mac) - scoreMeshCandidate(exact, a.mac);
			});

			if (scoreMeshCandidate(exact, luciCandidates[0].mac) >= 30)
				ip = luciCandidates[0].ip || '';
		}

		return {
			meshKey: canon,
			meshMac: exact,
			name: name,
			ip: ip,
			signal: row.signal,
			noise: row.noise,
			rxRate: row.rxRate,
			txRate: row.txRate,
			ssid: row.ssid || 'Routerich-Mesh',
			username: saved.username || probe.username || '',
			password: saved.password || probe.password || '',
			authOk: !!probe.authOk,
			authError: probe.error || '',
			clientCount: +probe.clientCount || 0
		};
	}).sort(function(a, b) {
		var byIp = ipToSortKey(a.ip) - ipToSortKey(b.ip);
		if (byIp !== 0)
			return byIp;
		return String(a.name).localeCompare(String(b.name));
	});
}

function applyMeshNodeMetadata(rows, meshNodes) {
	var byIp = Object.create(null);
	var byCanon = Object.create(null);

	(meshNodes || []).forEach(function(node) {
		var canon = canonicalizeMac(node.meshMac);

		if (node.ip)
			byIp[node.ip] = node;
		if (canon)
			byCanon[canon] = node;
	});

	(rows || []).forEach(function(row) {
		var canon = canonicalizeMac(row.mac);
		var node = (row.ip && byIp[row.ip]) || (canon && byCanon[canon]) || null;

		if (!node)
			return;

		if (!hasMeaningfulName(row.hostname) && !hasMeaningfulName(row.hintName))
			row.hintName = node.name;

		row.name = displayNameOrDefault(chooseName(row));
	});

	return rows;
}

function applyMeshDownstreamWiredRows(rows, meshNodes) {
	var nodeByPort = Object.create(null);

	(rows || []).forEach(function(row) {
		var node = (meshNodes || []).find(function(item) {
			var rowMac = String(row && row.mac || '').trim().toLowerCase();
			var nodeMac = String(item && item.meshMac || '').trim().toLowerCase();

			return (row.ip && item.ip && row.ip === item.ip) ||
				(rowMac && nodeMac && rowMac === nodeMac);
		});

		if (!node || !row.bridgePort)
			return;

		nodeByPort[row.bridgePort] = {
			ip: node.ip || '',
			mac: String(node.meshMac || '').toLowerCase(),
			name: node.name || ''
		};
	});

	(rows || []).forEach(function(row) {
		var node;
		var rowMac;

		if (row.linkType === 'wifi' || row.linkType === 'wifi-bridge' || !row.bridgePort)
			return;

		node = nodeByPort[row.bridgePort];
		if (!node)
			return;

		rowMac = String(row.mac || '').toLowerCase();
		if ((row.ip && node.ip && row.ip === node.ip) || (rowMac && node.mac && rowMac === node.mac))
			return;

		row.meshNodeIp = row.meshNodeIp || node.ip || '';
		row.wifiBridgeName = row.wifiBridgeName || node.name || '';
	});

	return rows;
}

function applyMeshClientRows(rows, probeMaps) {
	(rows || []).forEach(function(row) {
		var client = row && row.mac ? probeMaps.clientByMac[String(row.mac).toLowerCase()] : null;

		if (!client)
			return;

		row.linkType = 'wifi-bridge';
		row.wifiBridgeName = client.nodeName || row.wifiBridgeName || row.bridgeIfname || 'mesh';
		row.signal = client.signal;
		row.noise = client.noise;
		row.rxRate = client.rxRate;
		row.txRate = client.txRate;
		row.meshNodeIp = client.nodeIp;
		row.meshIfname = client.ifname;
	});

	return rows;
}

function applyDirectWifiRows(rows, rawApRows) {
	var directByMac = Object.create(null);

	(rawApRows || []).forEach(function(row) {
		var mac = String(row && row.mac || '').trim().toLowerCase();

		if (!mac)
			return;

		directByMac[mac] = row;
	});

	(rows || []).forEach(function(row) {
		var mac = String(row && row.mac || '').trim().toLowerCase();
		var direct = directByMac[mac];

		if (!direct)
			return;

		row.linkType = 'wifi';
		row.ifname = direct.ifname || row.ifname;
		row.ssid = direct.ssid || row.ssid;
		row.signal = direct.signal;
		row.noise = direct.noise;
		row.rxRate = direct.rxRate || row.rxRate;
		row.txRate = direct.txRate || row.txRate;
		row.wifiBridgeName = '';
		row.meshNodeIp = '';
		row.meshIfname = '';
	});

	return rows;
}

function applyMeshHostHintRows(rows, probeMaps) {
	(rows || []).forEach(function(row) {
		var mac = String(row && row.mac || '').trim().toLowerCase();
		var hostNodes = mac ? (probeMaps.hostNodesByMac[mac] || []) : [];

		if (!mac || row.linkType === 'wifi' || row.linkType === 'wifi-bridge')
			return;

		if (hostNodes.length !== 1)
			return;

		if (!looksLikeWifiOnlyClient(getClassificationIdentity(row)))
			return;

		row.linkType = 'wifi-bridge';
		row.wifiBridgeName = hostNodes[0].nodeName || row.wifiBridgeName || 'mesh';
		row.meshNodeIp = hostNodes[0].nodeIp || row.meshNodeIp || '';
	});

	return rows;
}

function fallbackMeshNodesFromRows(rows, savedMaps, probeMaps, luciCandidatesOut) {
	var luciCandidates = parseLuciCandidates(luciCandidatesOut);

	return (rows || []).filter(function(row) {
		return /routerich-mesh/i.test(String(row.ssid || '')) || /mesh/i.test(String(row.ifname || ''));
	}).map(function(row) {
		var exact = String(row.mac || '').trim().toLowerCase();
		var canon = canonicalizeMac(exact);
		var saved = savedMaps.byKey[canon] || {};
		var probe = probeMaps.byKey[canon] || {};
		var ip = saved.ip || probe.ip || '';

		if (!ip && luciCandidates.length) {
			luciCandidates.sort(function(a, b) {
				return scoreMeshCandidate(exact, b.mac) - scoreMeshCandidate(exact, a.mac);
			});

			if (scoreMeshCandidate(exact, luciCandidates[0].mac) >= 30)
				ip = luciCandidates[0].ip || '';
		}

		return {
			meshKey: canon,
			meshMac: exact,
			name: normalizeHostname(saved.name) || ('Mesh ' + exact.toUpperCase()),
			ip: ip,
			signal: row.signal,
			noise: row.noise,
			rxRate: row.rxRate,
			txRate: row.txRate,
			ssid: row.ssid || 'Routerich-Mesh',
			username: saved.username || probe.username || '',
			password: saved.password || probe.password || '',
			authOk: !!probe.authOk,
			authError: probe.error || '',
			clientCount: +probe.clientCount || 0
		};
	});
}

function buildTrafficMaps(users) {
	var byMac = Object.create(null);
	var byIp = Object.create(null);

	(users || []).forEach(function(user) {
		var mac = String(user && user.mac || '').trim().toLowerCase();
		var ip = String(user && user.ip || '').trim();

		if (mac) {
			if (!byMac[mac]) {
				byMac[mac] = { rxBytes: 0, txBytes: 0, rxSpeed: 0, txSpeed: 0, active: false };
			}

			byMac[mac].rxBytes += (+user.rx_bytes || 0);
			byMac[mac].txBytes += (+user.tx_bytes || 0);
			byMac[mac].rxSpeed += (+user.rx_speed_bytes || 0);
			byMac[mac].txSpeed += (+user.tx_speed_bytes || 0);
			byMac[mac].active = byMac[mac].active || (+user.status === 1);
		}

		if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
			if (!byIp[ip]) {
				byIp[ip] = { rxBytes: 0, txBytes: 0, rxSpeed: 0, txSpeed: 0, active: false };
			}

			byIp[ip].rxBytes += (+user.rx_bytes || 0);
			byIp[ip].txBytes += (+user.tx_bytes || 0);
			byIp[ip].rxSpeed += (+user.rx_speed_bytes || 0);
			byIp[ip].txSpeed += (+user.tx_speed_bytes || 0);
			byIp[ip].active = byIp[ip].active || (+user.status === 1);
		}
	});

	return { byMac: byMac, byIp: byIp };
}

function applyTrafficRows(rows, trafficMaps) {
	(rows || []).forEach(function(row) {
		var traffic = null;

		if (row.mac && trafficMaps.byMac[row.mac])
			traffic = trafficMaps.byMac[row.mac];
		else if (row.ip && trafficMaps.byIp[row.ip])
			traffic = trafficMaps.byIp[row.ip];

		row.rxBytes = traffic ? traffic.rxBytes : 0;
		row.txBytes = traffic ? traffic.txBytes : 0;
		row.liveRxBytes = row.rxBytes;
		row.liveTxBytes = row.txBytes;
		row.rxSpeed = traffic ? traffic.rxSpeed : 0;
		row.txSpeed = traffic ? traffic.txSpeed : 0;
		row.trafficActive = traffic ? !!traffic.active : false;
	});

	return rows;
}

function applyTrafficHistoryRows(rows, historyState) {
	var periods = historyState && historyState.periods ? historyState.periods : {};

	(rows || []).forEach(function(row) {
		var mac = String(row && row.mac || '').trim().toLowerCase();
		var ip = String(row && row.ip || '').trim();

		row.trafficHistory = Object.create(null);

		[ '1h', '24h', '7d' ].forEach(function(periodKey) {
			var period = periods[periodKey] || {};
			var stats = null;

			if (mac && period.byMac && period.byMac[mac])
				stats = period.byMac[mac];
			else if (ip && period.byIp && period.byIp[ip])
				stats = period.byIp[ip];

			row.trafficHistory[periodKey] = {
				rxBytes: stats ? (+stats.rxBytes || 0) : 0,
				txBytes: stats ? (+stats.txBytes || 0) : 0,
				coverage: +period.coverage || 0
			};
		});
	});

	return rows;
}

function applyRealtimeStatusRows(rows) {
	(rows || []).forEach(function(row) {
		var confirmedMeshWifi = row.linkType === 'wifi-bridge' && row.signal != null;
		var confirmedDirectWifi = row.linkType === 'wifi' && hasDirectWifiEvidence(row);

		row.online = !!(confirmedDirectWifi || confirmedMeshWifi || row.trafficActive || hasAnyRealtimeSource(row));
	});

	return rows;
}

function applyRouteTargets(rows, routeState) {
	var sections = routeState && Array.isArray(routeState.sections) ? routeState.sections : [];

	(rows || []).forEach(function(row) {
		var ip = String(row && row.ip || '').trim();

		row.routeTargets = [];

		if (!ip)
			return;

		sections.forEach(function(section) {
			if ((section.fullyRoutedIps || []).indexOf(ip) !== -1)
				row.routeTargets.push(section.name);
		});
	});

	return rows;
}

function applyDownstreamWifiInference(rows) {
	var byPort = Object.create(null);

	(rows || []).forEach(function(row) {
		if (!row.bridgePort)
			return;

		if (!byPort[row.bridgePort])
			byPort[row.bridgePort] = [];

		byPort[row.bridgePort].push(row);
	});

	Object.keys(byPort).forEach(function(port) {
		var group = byPort[port];
		var hasDownstreamInfra = group.some(function(row) {
			var name = String(row.name || row.hostname || row.hintName || row.vendor || '');
			return /keenetic|tl-wa|repeater|extender|router|ap\b|wifi/i.test(name);
		});

		if (!hasDownstreamInfra)
			return;

		group.forEach(function(row) {
			var identity = getClassificationIdentity(row);

			if (!row.online || row.linkType === 'wifi' || row.linkType === 'wifi-bridge')
				return;

			if (/keenetic|tl-wa|repeater|extender|router|ap\b|wifi/i.test(identity))
				return;

			if (!looksLikeWifiOnlyClient(identity))
				return;

			row.linkType = 'wifi-bridge';
			row.wifiBridgeName = 'downstream';
			row.signal = row.signal != null ? row.signal : null;
			row.noise = row.noise != null ? row.noise : null;
		});
	});

	return rows;
}

function applySavedDeviceMetadata(rows, staticHostsOut, luciCandidatesOut) {
	var savedByIp = Object.create(null);
	var savedByMac = Object.create(null);
	var savedByCanon = Object.create(null);
	var luciByIp = Object.create(null);
	var luciByMac = Object.create(null);
	var luciByCanon = Object.create(null);
	var canonicalNames = Object.create(null);

	parseStaticHostsConfig(staticHostsOut).forEach(function(row) {
		var canon = canonicalizeMac(row.mac);

		if (row.ip)
			savedByIp[row.ip] = row;
		if (row.mac)
			savedByMac[row.mac] = row;
		if (canon)
			savedByCanon[canon] = row;
	});

	parseLuciCandidates(luciCandidatesOut).forEach(function(row) {
		var canon = canonicalizeMac(row.mac);

		if (row.ip)
			luciByIp[row.ip] = row;
		if (row.mac)
			luciByMac[row.mac] = row;
		if (canon)
			luciByCanon[canon] = row;
	});

	(rows || []).forEach(function(row) {
		var canon = canonicalizeMac(row.mac);
		var saved = (row.ip && savedByIp[row.ip]) || (row.mac && savedByMac[row.mac]) || (canon && savedByCanon[canon]) || null;
		var luci = (row.ip && luciByIp[row.ip]) || (row.mac && luciByMac[row.mac]) || (canon && luciByCanon[canon]) || null;

		row.isSavedDevice = !!saved;

		if (saved) {
			if (saved.mac && !row.mac)
				row.mac = saved.mac;
			if (saved.ip && !row.ip)
				row.ip = saved.ip;
			if (saved.name)
				row.savedName = saved.name;
		}

		if (luci && !hasMeaningfulName(row.hostname) && !hasMeaningfulName(row.hintName))
			row.hintName = hasMeaningfulName(luci.name) ? luci.name : 'RouteRich';

		row.name = chooseName(row);

		if (canon && hasMeaningfulName(row.name))
			canonicalNames[canon] = row.name;
	});

	(rows || []).forEach(function(row) {
		var canon = canonicalizeMac(row.mac);

		if (!hasMeaningfulName(row.name) && canon && hasMeaningfulName(canonicalNames[canon]))
			row.name = canonicalNames[canon];

		row.name = displayNameOrDefault(row.name);
	});

	return rows;
}

function applySavedMeshNames(rows, meshNodes, staticHostsOut) {
	var savedByIp = Object.create(null);
	var savedByMac = Object.create(null);
	var savedByCanon = Object.create(null);

	parseStaticHostsConfig(staticHostsOut).forEach(function(row) {
		var canon = canonicalizeMac(row.mac);

		if (row.ip)
			savedByIp[row.ip] = row;
		if (row.mac)
			savedByMac[row.mac] = row;
		if (canon)
			savedByCanon[canon] = row;
	});

	(meshNodes || []).forEach(function(node) {
		var canon = canonicalizeMac(node.meshMac);
		var saved = (node.ip && savedByIp[node.ip]) || (node.meshMac && savedByMac[String(node.meshMac).toLowerCase()]) || (canon && savedByCanon[canon]) || null;

		if (saved && hasMeaningfulName(saved.name))
			node.name = saved.name;
	});

	(rows || []).forEach(function(row) {
		var savedNode = row.meshNodeIp ? savedByIp[row.meshNodeIp] : null;

		if (savedNode && hasMeaningfulName(savedNode.name))
			row.wifiBridgeName = savedNode.name;
	});

	return {
		rows: rows,
		meshNodes: meshNodes
	};
}

function applySavedConnectionHints(rows, meshNodes, deviceHintsOut) {
	var byIp = Object.create(null);
	var byMac = Object.create(null);
	var byCanon = Object.create(null);
	var meshNameByIp = Object.create(null);

	parseDeviceHintsConfig(deviceHintsOut).forEach(function(row) {
		var canon = canonicalizeMac(row.mac);

		if (row.ip)
			byIp[row.ip] = row;
		if (row.mac)
			byMac[row.mac] = row;
		if (canon)
			byCanon[canon] = row;
	});

	(meshNodes || []).forEach(function(node) {
		var ip = String(node && node.ip || '').trim();
		var name = String(node && node.name || '').trim();

		if (ip && name)
			meshNameByIp[ip] = name;
	});

	(rows || []).forEach(function(row) {
		var canon = canonicalizeMac(row.mac);
		var hint = (row.ip && byIp[row.ip]) || (row.mac && byMac[String(row.mac).toLowerCase()]) || (canon && byCanon[canon]) || null;

		if (!hint || row.linkType === 'wifi')
			return;

		if (hint.linkType === 'wifi') {
			if (!hasDirectWifiEvidence(row) && !canInferDirectWifi(row))
				return;

			row.linkType = 'wifi';
			row.wifiInferred = !hasDirectWifiEvidence(row);
			row.wifiBridgeName = '';
			row.meshNodeIp = '';
			row.meshIfname = '';
			return;
		}

		if (hint.linkType !== 'wifi-bridge')
			return;

		row.linkType = 'wifi-bridge';

		if (hint.meshNodeIp)
			row.meshNodeIp = hint.meshNodeIp;

		if (row.meshNodeIp && meshNameByIp[row.meshNodeIp])
			row.wifiBridgeName = meshNameByIp[row.meshNodeIp];
		else if (!row.wifiBridgeName)
			row.wifiBridgeName = hint.viaLabel || 'downstream';
	});

	return rows;
}

function applyLinkTypeFallbacks(rows) {
	(rows || []).forEach(function(row) {
		var identity = getClassificationIdentity(row);

		if (!row.online || row.linkType)
			return;

		if (looksLikeWifiOnlyClient(identity)) {
			if (row.bridgePort || row.bridgeIfname) {
				row.linkType = 'wifi-bridge';
				row.wifiBridgeName = 'downstream';
			}
			else if (hasDirectWifiEvidence(row)) {
				row.linkType = 'wifi';
				row.wifiInferred = false;
			}
			else if (canInferDirectWifi(row)) {
				row.linkType = 'wifi';
				row.wifiInferred = true;
			}
			return;
		}

		row.linkType = 'wired';
	});

	return rows;
}

function filterDisplayRows(rows, selfIp) {
	return (rows || []).filter(function(row) {
		var name = String(row.name || row.hostname || row.hintName || '');
		var ip = String(row.ip || '');

		if (!ip)
			return false;

		if (!row.online && !row.isSavedDevice)
			return false;

		if (/home\.arpa$/i.test(name))
			return false;

		if (selfIp && ip === selfIp)
			return false;

		if (isTailnetAddress(ip))
			return false;

		if (/^169\.254\./.test(ip))
			return false;

		if (/^192\.168\.8\./.test(ip))
			return false;

		return true;
	});
}

function arrangeVisibleRows(rows, showOfflineSaved) {
	var onlineRows = [];
	var offlineRows = [];

	(rows || []).forEach(function(row) {
		if (row.online) {
			onlineRows.push(row);
			return;
		}

		if (showOfflineSaved && row.isSavedDevice)
			offlineRows.push(row);
	});

	function sortRows(list) {
		return list.sort(function(a, b) {
			var byIp = ipToSortKey(a.ip) - ipToSortKey(b.ip);
			if (byIp !== 0)
				return byIp;
			return String(a.name).localeCompare(String(b.name));
		});
	}

	return sortRows(onlineRows).concat(sortRows(offlineRows));
}

function duplicateRowScore(row) {
	var score = 0;

	if (row.online)
		score += 100;

	if (row.linkType === 'wifi')
		score += 40;
	else if (row.linkType === 'wifi-bridge')
		score += 30;
	else if (row.linkType === 'wired')
		score += 20;

	if (row.signal != null)
		score += 5;
	if (row.rxRate || row.txRate)
		score += 3;
	if (row.ssid)
		score += 2;
	if (hasMeaningfulName(row.name))
		score += 2;
	if (row.isSavedDevice)
		score += 1;

	return score;
}

function dedupeDisplayRows(rows) {
	var byIp = Object.create(null);

	(rows || []).forEach(function(row) {
		var ip = String(row && row.ip || '').trim();

		if (!ip)
			return;

		if (!byIp[ip] || duplicateRowScore(row) > duplicateRowScore(byIp[ip]))
			byIp[ip] = row;
	});

	return Object.keys(byIp).map(function(ip) {
		return byIp[ip];
	}).sort(function(a, b) {
		var byIp = ipToSortKey(a.ip) - ipToSortKey(b.ip);
		if (byIp !== 0)
			return byIp;
		return String(a.name).localeCompare(String(b.name));
	});
}

return view.extend({
	title: '\u0423\u0441\u0442\u0440\u043e\u0439\u0441\u0442\u0432\u0430 \u0432 \u0441\u0435\u0442\u0438',
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load: function() {
		return Promise.all([
			L.resolveDefault(callLuciDHCPLeases(), {}),
			L.resolveDefault(callLuciHostHints(), {}),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'ip neigh show dev br-lan 2>/dev/null || ip neigh show 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'brctl showmacs br-lan 2>/dev/null || bridge fdb show br br-lan 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'brctl show 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(network.getWifiNetworks(), []),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'iwinfo phy0-ap0 assoclist 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'iwinfo phy0-mesh0 assoclist 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'iwinfo phy1-mesh0 assoclist 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callBlockUsersGetUsers(), []),
			L.resolveDefault(callExec(MESH_HELPER_PATH, []), { stdout: '{}' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'for ip in $(ip neigh show dev br-lan 2>/dev/null | awk \'/^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+ .*lladdr/ && $1 !~ /^169\\./ {print $1}\'); do mac=$(ip neigh show dev br-lan 2>/dev/null | awk -v ip=\"$ip\" \'$1==ip {print tolower($5); exit}\'); [ -n \"$mac\" ] || continue; body=$(uclient-fetch -q -T 2 -O - \"http://$ip/\" 2>/dev/null | head -n 40); printf \"%s\" \"$body\" | grep -qi \"LuCI\" || continue; title=$(printf \"%s\" \"$body\" | sed -n \"s:.*<title>\\([^<]*\\)</title>.*:\\1:p\" | head -n 1 | tr -d \"\\r\\n\\t\"); printf \"%s\\t%s\\t%s\\n\" \"$ip\" \"$mac\" \"$title\"; done' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'uci -q show dhcp 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'uci -q show network_devices 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'uci -q get network.lan.ipaddr 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec(ROUTE_HELPER_PATH, [ 'list' ]), { stdout: '{}' }),
			L.resolveDefault(callExec(TRAFFIC_HISTORY_HELPER_PATH, [ 'stats' ]), { stdout: '{}' })
		]).then(function(res) {
			return collectWifiRows(res[5] || []).then(function(wifiRows) {
				var rawApRows = parseIwinfoAssocBlock(execStdout(res[6]), 'phy0-ap0', '');
				var rawMeshRows = parseMeshNodeRows(execStdout(res[7]), execStdout(res[8]));
				return res.concat([ rawApRows, rawMeshRows, rawApRows.concat(rawMeshRows, wifiRows) ]);
			});
		});
	},

	renderLinkInfo: function(row) {
		var parts = [];
		var nodes = [];
		var trafficStats = this.getSelectedTrafficStats(row);

		if (!row.online) {
			nodes.push(E('div', { 'style': 'color:#666;' }, 'Отключено'));
			nodes.push(E('div', {
				'style': 'margin-top: 2px; color: #666; font-size: 0.92em;'
			}, 'Трафик RX ' + formatBytesShort(trafficStats.rxBytes) + ' / TX ' + formatBytesShort(trafficStats.txBytes)));
			nodes.push(E('div', {
				'style': 'color: #666; font-size: 0.92em;'
			}, 'Скорость RX ' + formatSpeedShort(row.rxSpeed) + ' / TX ' + formatSpeedShort(row.txSpeed)));
			return E('div', nodes);
		}
		else if (row.linkType === 'wifi') {
			parts.push(E('span', [
				E('img', {
					'src': wifiSignalIcon(row.signal),
					'style': 'vertical-align: middle; margin-right: 6px;'
				}),
				E('span', 'Wi-Fi')
			]));

			if (row.signal != null)
				parts.push(E('span', String(row.signal) + ' dBm'));

			if (row.rxRate || row.txRate)
				parts.push(E('span', 'RX ' + (row.rxRate || '-') + ' / TX ' + (row.txRate || '-')));

			if (row.ssid)
				parts.push(E('span', 'SSID ' + row.ssid));

			if (row.wifiInferred && row.signal == null && !row.rxRate && !row.txRate)
				parts.push(E('span', 'метрики недоступны'));

			nodes.push(E('div', parts.reduce(function(acc, part, idx) {
				if (idx > 0)
					acc.push(E('span', ' | '));
				acc.push(part);
				return acc;
			}, [])));
		}
		else if (row.linkType === 'wired') {
			nodes.push(E('div', row.wifiBridgeName ? ('LAN | via ' + row.wifiBridgeName) : 'LAN'));
		}
		else if (row.linkType === 'wifi-bridge') {
			parts.push(E('span', [
				E('img', {
					'src': wifiSignalIcon(row.signal),
					'style': 'vertical-align: middle; margin-right: 6px;'
				}),
				E('span', 'Wi-Fi')
			]));
			parts.push(E('span', 'via ' + (row.wifiBridgeName || row.bridgeIfname || 'mesh')));

			if (row.signal != null)
				parts.push(E('span', String(row.signal) + ' dBm'));

			if (row.rxRate || row.txRate)
				parts.push(E('span', 'RX ' + (row.rxRate || '-') + ' / TX ' + (row.txRate || '-')));

			nodes.push(E('div', parts.reduce(function(acc, part, idx) {
				if (idx > 0)
					acc.push(E('span', ' | '));
				acc.push(part);
				return acc;
			}, [])));
		}
		else {
			nodes.push(E('div', '-'));
		}

		nodes.push(E('div', {
			'style': 'margin-top: 2px; color: #666; font-size: 0.92em;'
		}, 'Трафик RX ' + formatBytesShort(trafficStats.rxBytes) + ' / TX ' + formatBytesShort(trafficStats.txBytes)));

		nodes.push(E('div', {
			'style': 'color: #666; font-size: 0.92em;'
		}, 'Скорость RX ' + formatSpeedShort(row.rxSpeed) + ' / TX ' + formatSpeedShort(row.txSpeed)));

		return E('div', nodes);
	},

	renderTable: function(rows) {
		var self = this;
		var visibleRows = arrangeVisibleRows(rows, !!this.currentShowOfflineSaved);
		var body = visibleRows.map(function(row) {
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, self.renderNameCell(row)),
				E('td', { 'class': 'td' }, row.ip || '-'),
				E('td', { 'class': 'td' }, formatMacDisplay(row.mac)),
				E('td', { 'class': 'td' }, self.renderLinkInfo(row)),
				E('td', { 'class': 'td' }, self.renderRouteCell(row))
			]);
		});

		if (!body.length) {
			body = [
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'colspan': '5' }, '\u0421\u043f\u0438\u0441\u043e\u043a \u043f\u0443\u0441\u0442')
				])
			];
		}

		return E('div', [
			this.renderOfflineToggle(),
			E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, '\u0418\u043c\u044f'),
					E('th', { 'class': 'th' }, 'IPv4-\u0430\u0434\u0440\u0435\u0441'),
					E('th', { 'class': 'th' }, 'MAC-\u0430\u0434\u0440\u0435\u0441'),
					E('th', { 'class': 'th' }, this.renderConnectionHeader()),
					E('th', { 'class': 'th' }, '\u041c\u0430\u0440\u0448\u0440\u0443\u0442')
				])
			].concat(body))
		]);
	},

	renderRouteCell: function(row) {
		var self = this;
		var available = !!(this.currentRouteState && this.currentRouteState.available);
		var targets = Array.isArray(row && row.routeTargets) ? row.routeTargets : [];
		var button;

		if (!row || !row.ip || !available)
			return 'Direct';

		button = E('button', {
			'class': 'cbi-button cbi-button-action',
			'style': 'padding:0 8px; min-height:26px;',
			'click': ui.createHandlerFn(this, function(ev) {
				if (ev) {
					ev.preventDefault();
					ev.stopPropagation();
				}

				return self.openRouteDialog(row);
			})
		}, 'Маршрут');

		return E('div', { 'style': 'display:flex; flex-direction:column; gap:6px;' }, [
			targets.length ? E('span', targets.join(', ')) : E('span', { 'style': 'color:#666;' }, 'Direct'),
			button
		]);
	},

	getSelectedTrafficStats: function(row) {
		var periodKey = this.currentTrafficPeriod || '24h';
		var history = row && row.trafficHistory ? row.trafficHistory[periodKey] : null;

		return {
			rxBytes: history ? (+history.rxBytes || 0) : 0,
			txBytes: history ? (+history.txBytes || 0) : 0
		};
	},

	setTrafficPeriod: function(periodKey) {
		this.currentTrafficPeriod = periodKey;

		if (this.deviceWrap)
			dom.content(this.deviceWrap, [ this.renderTable(this.currentRows || []) ]);
	},

	setShowOfflineSaved: function(nextValue) {
		this.currentShowOfflineSaved = !!nextValue;

		if (this.deviceWrap)
			dom.content(this.deviceWrap, [ this.renderTable(this.currentRows || []) ]);
	},

	renderConnectionHeader: function() {
		var self = this;

		return E('div', {
			'style': 'display:flex; align-items:center; justify-content:flex-start; gap:8px; flex-wrap:wrap;'
		}, [
			E('span', 'Подключение'),
			E('div', {
				'style': 'display:flex; gap:4px;'
			}, TRAFFIC_PERIOD_CHOICES.map(function(choice) {
				var active = (self.currentTrafficPeriod || '24h') === choice.key;

				return E('button', {
					'class': active ? 'cbi-button cbi-button-action' : 'cbi-button',
					'style': 'padding:0 8px; min-height:24px; line-height:24px;',
					'click': ui.createHandlerFn(self, function(ev) {
						if (ev) {
							ev.preventDefault();
							ev.stopPropagation();
						}

						self.setTrafficPeriod(choice.key);
					})
				}, choice.label);
			}))
		]);
	},

	renderOfflineToggle: function() {
		var self = this;
		var input = E('input', {
			'type': 'checkbox',
			'id': 'network-devices-show-offline',
			'style': 'margin:0;'
		});

		input.checked = !!this.currentShowOfflineSaved;
		input.addEventListener('change', function(ev) {
			self.setShowOfflineSaved(!!ev.target.checked);
		});

		return E('div', {
			'style': 'display:flex; justify-content:flex-end; margin:0 0 8px 0;'
		}, [
			E('label', {
				'for': 'network-devices-show-offline',
				'style': 'display:flex; align-items:center; gap:6px; font-weight:normal; cursor:pointer; white-space:nowrap; user-select:none;'
			}, [
				input,
				E('span', 'Показать отключенные')
			])
		]);
	},

	renderNameCell: function(row) {
		var self = this;
		var canManage = !!(row && (row.ip || row.mac));
		var renameButton, deleteButton;

		if (!canManage)
			return row.name;

		renameButton = E('button', {
			'class': 'cbi-button cbi-button-edit',
			'style': 'padding:0 8px; min-height:26px;',
			'click': ui.createHandlerFn(this, function(ev) {
				if (ev) {
					ev.preventDefault();
					ev.stopPropagation();
				}

				return self.promptRename(row, renameButton);
			})
		}, 'Изменить');

		deleteButton = E('button', {
			'class': 'cbi-button cbi-button-remove',
			'style': 'padding:0 8px; min-height:26px;',
			'click': ui.createHandlerFn(this, function(ev) {
				if (ev) {
					ev.preventDefault();
					ev.stopPropagation();
				}

				return self.confirmDelete(row, deleteButton);
			})
		}, 'Удалить');

		return E('div', { 'style': 'display:flex; flex-direction:column; gap:6px;' }, [
			E('span', row.name),
			E('div', { 'style': 'display:flex; gap:8px; align-items:center;' }, [
				renameButton,
				deleteButton
			])
		]);
	},

	renderInfoText: function(infoText) {
		return E('span', {
			'style': 'margin-left: 12px; color: #666; font-size: 0.95em;'
		}, infoText);
	},

	composeState: function(data, arpScanOut) {
		var probeData = parseMeshProbeData(data[10]);
		var savedMaps = buildMeshSavedMaps(probeData);
		var probeMaps = buildMeshProbeMaps(probeData);
		var luciCandidatesOut = execStdout(data[11]);
		var staticHostsOut = execStdout(data[12]);
		var deviceHintsOut = execStdout(data[13]);
		var selfIp = String(execStdout(data[14]) || '').trim();
		var routeState = parseRouteSectionsData(data[15]);
		var historyState = parseTrafficHistoryData(data[16]);
		var rawApRows = data[data.length - 3] || [];
		var rawMeshRows = data[data.length - 2] || [];
		var wifiRows = data[data.length - 1] || [];
		var passiveRows = collectPassiveRows(
			data[0] || {},
			data[1],
			execStdout(data[2]),
			execStdout(data[3]),
			execStdout(data[4]),
			wifiRows,
			arpScanOut || ''
		);
		var rows = applyMeshHostHintRows(
			applyDirectWifiRows(
				applyMeshClientRows(passiveRows, probeMaps),
				rawApRows
			),
			probeMaps
		);
		var trafficMaps = buildTrafficMaps(data[9] || []);
		var meshNodes = collectMeshNodes(
			data[0] || {},
			data[1],
			execStdout(data[2]),
			rawMeshRows,
			savedMaps,
			probeMaps,
			luciCandidatesOut
		);
		var savedMeshState;
		rows = applySavedDeviceMetadata(rows, staticHostsOut, luciCandidatesOut);
		savedMeshState = applySavedMeshNames(rows, meshNodes, staticHostsOut);
		rows = savedMeshState.rows;
		meshNodes = savedMeshState.meshNodes;
		rows = applySavedConnectionHints(rows, meshNodes, deviceHintsOut);
		rows = applyMeshNodeMetadata(rows, meshNodes);
		rows = applyMeshDownstreamWiredRows(rows, meshNodes);

		if (!meshNodes.length)
			meshNodes = fallbackMeshNodesFromRows(rows, savedMaps, probeMaps, luciCandidatesOut);

		return {
			rows: dedupeDisplayRows(filterDisplayRows(
				applyRouteTargets(
					applyTrafficHistoryRows(
						applyLinkTypeFallbacks(
							applyDownstreamWifiInference(
								applyRealtimeStatusRows(
									applyTrafficRows(rows, trafficMaps)
								)
							)
						),
						historyState
					)
				, routeState),
				selfIp
			)),
			meshNodes: meshNodes,
			routeState: routeState,
			historyState: historyState
		};
	},

	refreshData: function(withArpScan) {
		return Promise.all([
			L.resolveDefault(callLuciDHCPLeases(), {}),
			L.resolveDefault(callLuciHostHints(), {}),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'ip neigh show dev br-lan 2>/dev/null || ip neigh show 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'brctl showmacs br-lan 2>/dev/null || bridge fdb show br br-lan 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'brctl show 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(network.getWifiNetworks(), []),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'iwinfo phy0-ap0 assoclist 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'iwinfo phy0-mesh0 assoclist 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'iwinfo phy1-mesh0 assoclist 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callBlockUsersGetUsers(), []),
			L.resolveDefault(callExec(MESH_HELPER_PATH, []), { stdout: '{}' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'for ip in $(ip neigh show dev br-lan 2>/dev/null | awk \'/^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+ .*lladdr/ && $1 !~ /^169\\./ {print $1}\'); do mac=$(ip neigh show dev br-lan 2>/dev/null | awk -v ip=\"$ip\" \'$1==ip {print tolower($5); exit}\'); [ -n \"$mac\" ] || continue; body=$(uclient-fetch -q -T 2 -O - \"http://$ip/\" 2>/dev/null | head -n 40); printf \"%s\" \"$body\" | grep -qi \"LuCI\" || continue; title=$(printf \"%s\" \"$body\" | sed -n \"s:.*<title>\\([^<]*\\)</title>.*:\\1:p\" | head -n 1 | tr -d \"\\r\\n\\t\"); printf \"%s\\t%s\\t%s\\n\" \"$ip\" \"$mac\" \"$title\"; done' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'uci -q show dhcp 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'uci -q show network_devices 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', 'uci -q get network.lan.ipaddr 2>/dev/null || true' ]), { stdout: '' }),
			L.resolveDefault(callExec(ROUTE_HELPER_PATH, [ 'list' ]), { stdout: '{}' }),
			L.resolveDefault(callExec(TRAFFIC_HISTORY_HELPER_PATH, [ 'stats' ]), { stdout: '{}' }),
			L.resolveDefault(callExec('/bin/sh', [ '-c', withArpScan ? 'arp-scan --interface=br-lan --localnet 2>/dev/null || true' : 'true' ]), { stdout: '' })
		]).then(function(res) {
			return collectWifiRows(res[5] || []).then(function(wifiRows) {
				var rawApRows = parseIwinfoAssocBlock(execStdout(res[6]), 'phy0-ap0', '');
				var rawMeshRows = parseMeshNodeRows(execStdout(res[7]), execStdout(res[8]));
				return res.concat([ rawApRows, rawMeshRows, rawApRows.concat(rawMeshRows, wifiRows) ]);
			});
		});
	},

	saveMeshCredentials: function(meshNodes) {
		var byKey = Object.create(null);
		var payload;
		var b64;

		(meshNodes || []).forEach(function(node) {
			var key = canonicalizeMac(node.meshKey || node.meshMac);

			if (!key)
				return;

			byKey[key] = {
				meshMac: String(node.meshMac || '').toLowerCase(),
				key: key,
				ip: String(node.ip || ''),
				name: String(node.name || ''),
				username: String(node.username || '').trim(),
				password: String(node.password || '')
			};
		});

		payload = JSON.stringify({
			nodes: Object.keys(byKey).map(function(key) {
				return byKey[key];
			})
		});
		b64 = window.btoa(unescape(encodeURIComponent(payload)));

		return callExec(MESH_HELPER_PATH, [ 'save', b64 ]);
	},

	applyFreshState: function(freshData, infoText, deviceWrap, meshInnerWrap, infoWrap) {
		var nextState = this.composeState(freshData, '');
		var freshProbeData = parseMeshProbeData(freshData[10]);

		this.currentRows = nextState.rows;
		this.currentHistoryState = nextState.historyState;
		this.currentMeshNodes = nextState.meshNodes.length ? nextState.meshNodes : fallbackMeshNodesFromRows(
			nextState.rows,
			buildMeshSavedMaps(freshProbeData),
			buildMeshProbeMaps(freshProbeData),
			execStdout(freshData[11])
		);
		this.currentRouteState = nextState.routeState;

		dom.content(deviceWrap, [ this.renderTable(this.currentRows || []) ]);
		dom.content(meshInnerWrap, [ this.renderMeshNodesTable(this.currentMeshNodes || []) ]);
		dom.content(infoWrap, [ this.renderInfoText(infoText) ]); 
	},

	execHostAction: function(action, row, nextName) {
		return callExec(RENAME_HELPER_PATH, [
			String(action || 'rename'),
			String((row && row.ip) || ''),
			String((row && row.mac) || '').toLowerCase(),
			String(nextName || ''),
			String((row && row.linkType) || ''),
			String((row && row.wifiBridgeName) || ''),
			String((row && row.meshNodeIp) || '')
		]).then(function(res) {
			var parsed = parseJsonSafe(execStdout(res));

			if (!parsed || parsed.ok !== true)
				throw new Error(parsed && parsed.error ? parsed.error : 'rename_failed');

			return parsed;
		});
	},

	renameHost: function(row, nextName) {
		return this.execHostAction('rename', row, nextName);
	},

	deleteHost: function(row) {
		return this.execHostAction('delete', row, '');
	},

	execRouteAction: function(ip, section, state) {
		return callExec(ROUTE_HELPER_PATH, [
			'set',
			String(ip || ''),
			String(section || ''),
			String(state || '')
		]).then(function(res) {
			var parsed = parseJsonSafe(execStdout(res));

			if (!parsed || parsed.ok !== true)
				throw new Error(parsed && parsed.error ? parsed.error : 'route_update_failed');

			return parsed;
		});
	},

	openRouteDialog: function(row) {
		var self = this;
		var routeState = this.currentRouteState || { available: false, sections: [] };
		var sections = Array.isArray(routeState.sections) ? routeState.sections : [];
		var list;
		var currentLabel = normalizeHostname(row && row.name) || row.ip || row.mac || 'устройство';

		if (!row || !row.ip || !routeState.available || !sections.length) {
			ui.addNotification(null, E('p', 'Доступные секции маршрутизации не найдены.'));
			return Promise.resolve();
		}

		list = E('div', { 'style': 'display:flex; flex-direction:column; gap:10px;' }, sections.map(function(section) {
			var active = (row.routeTargets || []).indexOf(section.name) !== -1;
			var button = E('button', {
				'class': 'cbi-button ' + (active ? 'cbi-button-remove' : 'cbi-button-apply'),
				'style': 'padding:0 10px; min-height:26px;'
			}, active ? 'Выключить' : 'Включить');

			button.addEventListener('click', function(ev) {
				ev.preventDefault();
				ev.stopPropagation();
				button.disabled = true;
				button.classList.add('spinning');

				self.execRouteAction(row.ip, section.name, active ? 'off' : 'on').then(function() {
					ui.hideModal();
					dom.content(self.infoWrap, [ self.renderInfoText('Обновляется маршрутизация устройства...') ]);
					return self.refreshData(false);
				}).then(function(freshData) {
					self.applyFreshState(
						freshData,
						'Маршрутизация устройства обновлена.',
						self.deviceWrap,
						self.meshInnerWrap,
						self.infoWrap
					);
				}).catch(function(err) {
					ui.addNotification(null, E('p', 'Не удалось обновить маршрутизацию: ' + describeHostActionError(err)));
					dom.content(self.infoWrap, [ self.renderInfoText('Не удалось обновить маршрутизацию устройства.') ]);
				}).finally(function() {
					button.disabled = false;
					button.classList.remove('spinning');
				});
			});

			return E('div', {
				'style': 'display:flex; justify-content:space-between; gap:12px; align-items:center; border:1px solid #e5e5e5; border-radius:4px; padding:10px;'
			}, [
				E('div', { 'style': 'display:flex; flex-direction:column; gap:4px;' }, [
					E('strong', section.name),
					E('span', { 'style': 'color:#666; font-size:0.95em;' }, [
						'Тип: ' + (section.connectionType === 'proxy' ? 'Proxy' : 'VPN'),
						section.enabled ? '' : ' | выключена'
					].join(''))
				]),
				button
			]);
		}));

		ui.showModal('Маршрут: ' + currentLabel, [
			E('p', { 'style': 'margin-bottom:12px;' }, 'Здесь меняется только существующее поле Fully Routed IPs в секциях ZeroBlock для IP ' + row.ip + '.'),
			list,
			E('div', { 'class': 'right', 'style': 'margin-top:14px;' }, [
				E('button', {
					'class': 'btn cbi-button',
					'click': function(ev) {
						if (ev) {
							ev.preventDefault();
							ev.stopPropagation();
						}
						ui.hideModal();
					}
				}, 'Закрыть')
			])
		]);

		return Promise.resolve();
	},

	promptRename: function(row, button) {
		var self = this;
		var currentName = normalizeHostname(row && row.name) || '';
		var nextName = window.prompt('Новое имя хоста', currentName);
		var validationMessage = '';

		if (nextName == null)
			return Promise.resolve();

		nextName = String(nextName || '').trim();
		validationMessage = hostNameValidationMessage(nextName);
		if (validationMessage) {
			ui.addNotification(null, E('p', validationMessage));
			return Promise.resolve();
		}

		button.disabled = true;
		button.classList.add('spinning');
		dom.content(this.infoWrap, [ this.renderInfoText('Сохраняется имя устройства...') ]);

		return this.renameHost(row, nextName).then(function() {
			return self.refreshData(false);
		}).then(function(freshData) {
			self.applyFreshState(
				freshData,
				'Имя устройства сохранено.',
				self.deviceWrap,
				self.meshInnerWrap,
				self.infoWrap
			);
		}).catch(function(err) {
			ui.addNotification(null, E('p', describeHostActionError(err)));
			dom.content(self.infoWrap, [ self.renderInfoText('Не удалось сохранить имя устройства.') ]);
		}).finally(function() {
			button.disabled = false;
			button.classList.remove('spinning');
		});
	},

	confirmDelete: function(row, button) {
		var self = this;
		var label = normalizeHostname(row && row.name) || (row && row.ip) || (row && row.mac) || 'устройство';

		if (!window.confirm('Удалить постоянную аренду и сохранённое имя для устройства "' + label + '"?'))
			return Promise.resolve();

		button.disabled = true;
		button.classList.add('spinning');
		dom.content(this.infoWrap, [ this.renderInfoText('Удаляется постоянная аренда устройства...') ]);

		return this.deleteHost(row).then(function() {
			return self.refreshData(false);
		}).then(function(freshData) {
			self.applyFreshState(
				freshData,
				'Постоянная аренда устройства удалена.',
				self.deviceWrap,
				self.meshInnerWrap,
				self.infoWrap
			);
		}).catch(function(err) {
			ui.addNotification(null, E('p', describeHostActionError(err)));
			dom.content(self.infoWrap, [ self.renderInfoText('Не удалось удалить постоянную аренду устройства.') ]);
		}).finally(function() {
			button.disabled = false;
			button.classList.remove('spinning');
		});
	},

	renderMeshNodesTable: function(meshNodes) {
		var self = this;
		var body = (meshNodes || []).map(function(node) {
			var loginInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'value': node.username || '',
				'style': 'width: 100%;'
			});
			var passwordInput = E('input', {
				'type': 'password',
				'class': 'cbi-input-password',
				'value': node.password || '',
				'style': 'width: 100%;'
			});
			var statusParts = [];

			loginInput.addEventListener('input', function(ev) {
				node.username = ev.target.value;
			});
			passwordInput.addEventListener('input', function(ev) {
				node.password = ev.target.value;
			});

			statusParts.push(E('span', [
				E('img', {
					'src': wifiSignalIcon(node.signal),
					'style': 'vertical-align: middle; margin-right: 6px;'
				}),
				E('span', 'Mesh')
			]));

			if (node.signal != null)
				statusParts.push(E('span', String(node.signal) + ' dBm'));

			if (node.rxRate || node.txRate)
				statusParts.push(E('span', 'RX ' + (node.rxRate || '-') + ' / TX ' + (node.txRate || '-')));

			if (node.ssid)
				statusParts.push(E('span', 'SSID ' + node.ssid));

			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [
					E('div', node.name),
					E('div', {
						'style': 'color:#666; font-size:0.92em;'
					}, (node.ip || '-') + ' | ' + String(node.meshMac || '').toUpperCase())
				]),
				E('td', { 'class': 'td' }, E('div', statusParts.reduce(function(acc, part, idx) {
					if (idx > 0)
						acc.push(E('span', ' | '));
					acc.push(part);
					return acc;
				}, []))),
				E('td', { 'class': 'td' }, node.authOk ? ('OK | клиентов: ' + node.clientCount) : (node.authError ? ('Ошибка: ' + node.authError) : 'Нет данных')),
				E('td', { 'class': 'td' }, loginInput),
				E('td', { 'class': 'td' }, passwordInput)
			]);
		});

		if (!body.length) {
			body = [
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'colspan': '5' }, 'Активных узлов mesh-сети не найдено')
				])
			];
		}

		return E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, 'Узел'),
				E('th', { 'class': 'th' }, 'Подключение'),
				E('th', { 'class': 'th' }, 'Опрос'),
				E('th', { 'class': 'th' }, 'Логин'),
				E('th', { 'class': 'th' }, 'Пароль')
			])
		].concat(body));
	},

	startTrafficPoll: function(tableWrap) {
		var self = this;

		poll.add(function() {
			return Promise.all([
				L.resolveDefault(callBlockUsersGetUsers(), []),
				L.resolveDefault(callExec(TRAFFIC_HISTORY_HELPER_PATH, [ 'stats' ]), { stdout: '{}' })
			]).then(function(results) {
				var trafficRows = results[0] || [];
				var historyState = parseTrafficHistoryData(results[1]);
				var trafficMaps = buildTrafficMaps(trafficRows || []);

				self.currentRows = applyTrafficRows(self.currentRows || [], trafficMaps);
				self.currentRows = applyTrafficHistoryRows(self.currentRows || [], historyState);
				self.currentHistoryState = historyState;
				dom.content(tableWrap, [ self.renderTable(self.currentRows || []) ]);
			});
		}, 2);
	},

	render: function(data) {
		var self = this;
		var state = this.composeState(data, '');
		var container = E('div', { 'class': 'cbi-map' });
		var infoWrap = E('span');
		var deviceWrap = E('div');
		var meshWrap = E('div', { 'style': 'display:none;' });
		var tabDevices = E('button', { 'class': 'cbi-button cbi-button-action' }, 'Список устройств');
		var tabMesh = E('button', { 'class': 'cbi-button' }, 'Узлы mesh-сети');
		var saveMeshBtn = E('button', { 'class': 'cbi-button cbi-button-save', 'style': 'margin-bottom: 12px;' }, 'Сохранить учётные данные узлов');
		var meshInnerWrap = E('div');
		var refreshBtn = E('button', {
			'class': 'cbi-button cbi-button-action',
			'click': ui.createHandlerFn(this, function() {
				refreshBtn.disabled = true;
				refreshBtn.classList.add('spinning');
				dom.content(infoWrap, [ self.renderInfoText('\u0418\u0434\u0451\u0442 \u0440\u0443\u0447\u043d\u043e\u0435 \u043e\u0431\u043d\u043e\u0432\u043b\u0435\u043d\u0438\u0435...') ]);

				return self.refreshData(true).then(function(freshData) {
					self.applyFreshState(freshData, '\u0421\u043f\u0438\u0441\u043e\u043a \u043e\u0431\u043d\u043e\u0432\u043b\u0451\u043d.', deviceWrap, meshInnerWrap, infoWrap);
				}).catch(function(err) {
					ui.addNotification(null, E('p', String(err)));
					dom.content(infoWrap, [ self.renderInfoText('\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u043e\u0431\u043d\u043e\u0432\u0438\u0442\u044c \u0441\u043f\u0438\u0441\u043e\u043a.') ]);
				}).finally(function() {
					refreshBtn.disabled = false;
					refreshBtn.classList.remove('spinning');
				});
			})
		});

		refreshBtn.appendChild(document.createTextNode('\u041e\u0431\u043d\u043e\u0432\u0438\u0442\u044c \u0441\u043f\u0438\u0441\u043e\u043a \u0443\u0441\u0442\u0440\u043e\u0439\u0441\u0442\u0432'));

		container.appendChild(E('h2', '\u0423\u0441\u0442\u0440\u043e\u0439\u0441\u0442\u0432\u0430 \u0432 \u0441\u0435\u0442\u0438'));
		container.appendChild(E('div', {
			'class': 'cbi-section-descr'
		}, '\u041f\u043e\u043a\u0430\u0437\u044b\u0432\u0430\u0435\u0442 \u0432\u0441\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u043d\u044b\u0435 \u0443\u0441\u0442\u0440\u043e\u0439\u0441\u0442\u0432\u0430 \u0432 LAN \u0438 Wi-Fi, \u0430 \u0442\u0430\u043a\u0436\u0435 \u043f\u043e\u0434\u043a\u043b\u044e\u0447\u0451\u043d\u043d\u044b\u0435 \u0443\u0437\u043b\u044b mesh-\u0441\u0435\u0442\u0438.'));
		container.appendChild(E('div', {
			'style': 'display:flex; align-items:center; margin: 1em 0; gap: 0;'
		}, [
			refreshBtn,
			infoWrap
		]));
		container.appendChild(E('div', {
			'style': 'display:flex; gap:8px; margin: 0 0 12px 0;'
		}, [
			tabDevices,
			tabMesh
		]));
		dom.content(infoWrap, [ this.renderInfoText('\u041f\u043e\u043a\u0430\u0437\u0430\u043d \u0442\u0435\u043a\u0443\u0449\u0438\u0439 \u0441\u043f\u0438\u0441\u043e\u043a.') ]);
		this.currentTrafficPeriod = this.currentTrafficPeriod || '24h';
		this.currentShowOfflineSaved = !!this.currentShowOfflineSaved;
		this.currentRows = state.rows;
		this.currentHistoryState = state.historyState;
		this.currentMeshNodes = state.meshNodes.length ? state.meshNodes : fallbackMeshNodesFromRows(
			state.rows,
			buildMeshSavedMaps(parseMeshProbeData(data[10])),
			buildMeshProbeMaps(parseMeshProbeData(data[10])),
			execStdout(data[11])
		);
		this.currentRouteState = state.routeState;
		this.infoWrap = infoWrap;
		this.deviceWrap = deviceWrap;
		this.meshInnerWrap = meshInnerWrap;
		dom.content(deviceWrap, [ this.renderTable(this.currentRows) ]);
		dom.content(meshInnerWrap, [ this.renderMeshNodesTable(this.currentMeshNodes) ]);
		meshWrap.appendChild(saveMeshBtn);
		meshWrap.appendChild(meshInnerWrap);
		container.appendChild(deviceWrap);
		container.appendChild(meshWrap);

		tabDevices.addEventListener('click', function() {
			tabDevices.className = 'cbi-button cbi-button-action';
			tabMesh.className = 'cbi-button';
			deviceWrap.style.display = '';
			meshWrap.style.display = 'none';
		});
		tabMesh.addEventListener('click', function() {
			tabDevices.className = 'cbi-button';
			tabMesh.className = 'cbi-button cbi-button-action';
			deviceWrap.style.display = 'none';
			meshWrap.style.display = '';
		});
		saveMeshBtn.addEventListener('click', ui.createHandlerFn(this, function() {
			saveMeshBtn.disabled = true;
			saveMeshBtn.classList.add('spinning');
			dom.content(infoWrap, [ self.renderInfoText('Сохраняются учётные данные узлов mesh-сети...') ]);

			return self.saveMeshCredentials(self.currentMeshNodes || []).then(function() {
				return self.refreshData(false);
			}).then(function(freshData) {
				var nextState = self.composeState(freshData, '');
				var freshProbeData = parseMeshProbeData(freshData[10]);

				self.currentRows = nextState.rows;
				self.currentHistoryState = nextState.historyState;
				self.currentMeshNodes = nextState.meshNodes.length ? nextState.meshNodes : fallbackMeshNodesFromRows(
					nextState.rows,
					buildMeshSavedMaps(freshProbeData),
					buildMeshProbeMaps(freshProbeData),
					execStdout(freshData[11])
				);
				self.currentRouteState = nextState.routeState;
				dom.content(deviceWrap, [ self.renderTable(self.currentRows || []) ]);
				dom.content(meshInnerWrap, [ self.renderMeshNodesTable(self.currentMeshNodes || []) ]);
				dom.content(infoWrap, [ self.renderInfoText('Учётные данные узлов mesh-сети сохранены.') ]);
			}).catch(function(err) {
				ui.addNotification(null, E('p', String(err)));
				dom.content(infoWrap, [ self.renderInfoText('Не удалось сохранить учётные данные узлов mesh-сети.') ]);
			}).finally(function() {
				saveMeshBtn.disabled = false;
				saveMeshBtn.classList.remove('spinning');
			});
		}));

		this.startTrafficPoll(deviceWrap);

		return container;
	}
});
