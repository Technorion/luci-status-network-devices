'use strict';
'require view';
'require rpc';
'require network';
'require dom';
'require ui';
'require uci';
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
var PRIORITY_HELPER_PATH = '/usr/libexec/network-devices/priority_device.sh';
var ACCESS_CONTROL_HELPER_PATH = '/usr/libexec/network-devices/access_control.sh';
var DEBUG_LOG_HELPER_PATH = '/usr/libexec/network-devices/debug_log.sh';
var STATUS_HELPER_PATH = '/usr/libexec/network-devices/status.sh';
var CREDENTIALS_HELPER_PATH = '/usr/libexec/network-devices/credentials.sh';
var PACKAGE_NAME = 'luci-status-network-devices';
var ACTIVE_TAB_STORAGE_KEY = 'luci-status-network-devices.active-tab';
var BACKGROUND_POLL_OWNER_KEY = 'luci-status-network-devices.poll-owner';
var INITIAL_LOAD_STATUS_ID = 'network-devices-initial-load-status';
var INITIAL_LOAD_STATUS_TEXT = '\u041e\u043f\u0440\u043e\u0441 \u0443\u0441\u0442\u0440\u043e\u0439\u0441\u0442\u0432...';
var DEVICE_LIST_READY_TEXT = '\u0421\u043f\u0438\u0441\u043e\u043a \u0443\u0441\u0442\u0440\u043e\u0439\u0441\u0442\u0432 \u0437\u0430\u0433\u0440\u0443\u0436\u0435\u043d.';
var REPEATER_TOPOLOGY_LOADING_TEXT = '\u0421\u043f\u0438\u0441\u043e\u043a \u0437\u0430\u0433\u0440\u0443\u0436\u0435\u043d, \u0443\u0442\u043e\u0447\u043d\u044f\u0435\u0442\u0441\u044f \u0442\u043e\u043f\u043e\u043b\u043e\u0433\u0438\u044f \u0440\u0435\u043f\u0438\u0442\u0435\u0440\u043e\u0432...';
var REPEATER_TOPOLOGY_READY_TEXT = '\u0422\u043e\u043f\u043e\u043b\u043e\u0433\u0438\u044f \u0440\u0435\u043f\u0438\u0442\u0435\u0440\u043e\u0432 \u043e\u0431\u043d\u043e\u0432\u043b\u0435\u043d\u0430.';
var DEBUG_LOG_LINES = 800;
var LIVE_SPEED_POLL_INTERVAL = 2;
var HISTORY_POLL_INTERVAL = 5;
var TOPOLOGY_POLL_INTERVAL = 10;
var TOPOLOGY_POLL_MAX_BACKOFF = 60;
var TAILSCALE_POLL_INTERVAL = 15;
var BACKGROUND_POLL_LEASE_MS = 8000;
var ACCESS_WEEKDAY_CHOICES = [
	{ key: 'Mon', label: 'Пн' },
	{ key: 'Tue', label: 'Вт' },
	{ key: 'Wed', label: 'Ср' },
	{ key: 'Thu', label: 'Чт' },
	{ key: 'Fri', label: 'Пт' },
	{ key: 'Sat', label: 'Сб' },
	{ key: 'Sun', label: 'Вс' }
];
var TRAFFIC_PERIOD_CHOICES = [
	{ key: '1h', label: '1 час' },
	{ key: '24h', label: '24 часа' },
	{ key: '7d', label: '7 дней' }
];

var PRIORITY_CHOICES = [
	{ key: 'standard', label: 'Стандарт' },
	{ key: 'high', label: 'Высокий' },
	{ key: 'very_high', label: 'Очень высокий' }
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

function isValidIpv4Address(ip) {
	var parts = String(ip || '').trim().split('.');

	if (parts.length !== 4)
		return false;

	return parts.every(function(part) {
		return /^(0|[1-9][0-9]{0,2})$/.test(part) && +part >= 0 && +part <= 255;
	});
}

function registrationStatusLabel(isRegistered) {
	return isRegistered ? 'Зарегистрирован' : 'Не зарегистрирован';
}

function passwordMask(length) {
	length = Math.max(0, +length || 0);
	return length ? new Array(length + 1).join('*') : '';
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

function parsePackageVersion(result) {
	return String(execStdout(result) || '').trim().split(/\s+/)[0] || '';
}

function parseJsonSafe(text) {
	try {
		return JSON.parse(String(text || '').trim() || '{}');
	}
	catch (e) {
		return null;
	}
}

function shouldRefreshTailscaleStatus(showTailscale, fetchedAt, now, intervalSeconds) {
	var intervalMs = Math.max(1, +intervalSeconds || 1) * 1000;

	return !!showTailscale && (!(+fetchedAt > 0) || (+now - +fetchedAt) >= intervalMs);
}

function makeBackgroundPollOwnerId() {
	return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

function makeBackgroundPollingLease(ownerId, now, leaseMs) {
	return {
		owner_id: String(ownerId || ''),
		expires_at: +now + Math.max(1000, +leaseMs || 1000)
	};
}

function backgroundPollingLeaseCanBeClaimed(rawLease, ownerId, now) {
	var lease = typeof rawLease === 'string' ? parseJsonSafe(rawLease) : rawLease;

	if (!lease || !lease.owner_id || !(+lease.expires_at > 0))
		return true;

	if (String(lease.owner_id) === String(ownerId || ''))
		return true;

	return +lease.expires_at <= +now;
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

function parseAccessControlData(value) {
	var parsed = parseJsonSafe(execStdout(value));
	var out = {
		available: false,
		general: {
			enabled: false,
			ticket: 60
		},
		rules: [],
		byMac: Object.create(null),
		byCanon: Object.create(null)
	};

	function normalizeRule(rule) {
		var mac = String(rule && rule.src_mac || '').trim().toLowerCase();
		var weekdays = rule && rule.weekdays;
		var normalizedWeekdays;

		if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac))
			return null;

		if (Array.isArray(weekdays))
			normalizedWeekdays = weekdays.map(function(day) {
				return String(day || '').trim();
			});
		else
			normalizedWeekdays = String(weekdays || '').split(/\s+/);

		normalizedWeekdays = normalizedWeekdays.filter(function(day) {
			return ACCESS_WEEKDAY_CHOICES.some(function(choice) {
				return choice.key === day;
			});
		});

		return {
			section: String(rule && rule.section || ''),
			name: String(rule && rule.name || ''),
			srcMac: mac,
			canonMac: canonicalizeMac(mac),
			startTime: String(rule && rule.start_time || ''),
			stopTime: String(rule && rule.stop_time || ''),
			weekdays: normalizedWeekdays,
			acEnabled: !!(rule && rule.ac_enabled === true),
			enabled: !!(rule && rule.enabled === true),
			effectiveEnabled: !!(rule && rule.effective_enabled === true),
			acSuspend: String(rule && rule.ac_suspend || ''),
			suspendActive: !!(rule && rule.suspend_active === true)
		};
	}

	if (!parsed || parsed.ok !== true || parsed.available !== true)
		return out;

	out.available = true;
	out.general.enabled = !!(parsed.general && parsed.general.enabled === true);
	out.general.ticket = +((parsed.general && parsed.general.ticket) || 60) || 60;
	out.rules = Array.isArray(parsed.rules) ? parsed.rules.map(normalizeRule).filter(function(rule) {
		return !!rule;
	}) : [];

	out.rules.forEach(function(rule) {
		if (!out.byMac[rule.srcMac])
			out.byMac[rule.srcMac] = [];
		out.byMac[rule.srcMac].push(rule);

		if (rule.canonMac) {
			if (!out.byCanon[rule.canonMac])
				out.byCanon[rule.canonMac] = [];
			out.byCanon[rule.canonMac].push(rule);
		}
	});

	return out;
}

function callAsicDiscoveryScan() {
	return callExec(STATUS_HELPER_PATH, [ 'asic-scan' ]);
}

function callStatus(action, params) {
	return callExec(STATUS_HELPER_PATH, [ String(action || '') ].concat(params || []));
}

function callTopologySnapshot() {
	return callStatus('topology-snapshot').then(function(result) {
		var parsed = parseJsonSafe(execStdout(result));
		var fields = [
			'neighbors',
			'bridge_fdb',
			'bridge_show',
			'wifi_assoc_all',
			'dhcp_config',
			'device_config',
			'local_addresses'
		];

		if (!parsed || parsed.ok !== true || +parsed.schema !== 1)
			throw new Error('topology_snapshot_invalid');

		fields.forEach(function(field) {
			if (typeof parsed[field] !== 'string')
				throw new Error('topology_snapshot_missing_' + field);
		});

		return parsed;
	});
}

function topologySnapshotField(snapshot, field) {
	return snapshot.then(function(value) {
		return { stdout: String(value && value[field] || '') };
	});
}

function topologyPollBackoffSeconds(failureCount, randomValue) {
	var count = Math.max(1, +failureCount || 1);
	var base = Math.min(TOPOLOGY_POLL_MAX_BACKOFF, TOPOLOGY_POLL_INTERVAL * Math.pow(2, count - 1));
	var jitter = Math.floor(base * 0.2 * Math.max(0, Math.min(1, +randomValue || 0)));

	return Math.min(TOPOLOGY_POLL_MAX_BACKOFF, base + jitter);
}

function recordPollFailure(owner, errorKey, category, message, err) {
	var text = String(err || 'unknown');

	if (owner[errorKey] !== text)
		owner.recordDebugEvent('WARN', category, message + ': ' + text);

	owner[errorKey] = text;
}

function recordPollRecovery(owner, errorKey, category, message) {
	if (!owner[errorKey])
		return;

	owner.recordDebugEvent('INFO', category, message);
	owner[errorKey] = '';
}

function refreshSource(name, promise, fallback, required) {
	return {
		name: String(name || 'unknown'),
		promise: promise,
		fallback: fallback,
		required: !!required
	};
}

function collectRefreshSources(sources) {
	return Promise.all((sources || []).map(function(source) {
		return Promise.resolve(source.promise).then(function(value) {
			return {
				name: source.name,
				required: source.required,
				ok: true,
				value: value
			};
		}, function(err) {
			return {
				name: source.name,
				required: source.required,
				ok: false,
				value: source.fallback,
				error: String(err || 'unknown')
			};
		});
	})).then(function(results) {
		var failures = results.filter(function(result) {
			return !result.ok;
		});
		var requiredFailures = failures.filter(function(result) {
			return result.required;
		});
		var values;
		var error;

		if (requiredFailures.length) {
			error = new Error('refresh_incomplete: ' + requiredFailures.map(function(result) {
				return result.name;
			}).join(','));
			error.code = 'refresh_incomplete';
			error.refreshFailures = requiredFailures.map(function(result) {
				return result.name;
			});
			throw error;
		}

		values = results.map(function(result) {
			return result.value;
		});
		values.refreshFailures = failures.map(function(result) {
			return result.name;
		});
		return values;
	});
}

function normalizeAsicDiscoveryName(value) {
	var match;

	value = normalizeHostname(value).replace(/\s*\([^)]*\)\s*$/, '');
	if (!value)
		return '';

	match = value.match(/(?:antminer\s*)?([a-z]{1,3}[0-9][a-z0-9.+_-]*)/i);
	if (match)
		return 'Antminer ' + String(match[1] || '').toUpperCase();

	if (/antminer/i.test(value))
		return 'Antminer';

	return value;
}

function parseAsicDiscoveryData(value) {
	var parsed = parseJsonSafe(execStdout(value));
	var out = {
		devices: [],
		byIp: Object.create(null),
		byMac: Object.create(null),
		byCanon: Object.create(null)
	};

	if (!parsed || !Array.isArray(parsed.devices))
		return out;

	parsed.devices.forEach(function(item) {
		var ip = String(item && item.ip || '').trim();
		var mac = String(item && item.mac || '').trim().toLowerCase();
		var canon = canonicalizeMac(mac);
		var modelName = normalizeAsicDiscoveryName(item && (item.name || item.miner || item.model));
		var device;

		if (!modelName)
			return;

		device = {
			ip: ip,
			mac: mac,
			canon: canon,
			name: modelName,
			model: String(item && item.model || '').trim(),
			source: String(item && item.source || ''),
			confidence: +((item && item.confidence) || 0) || 0,
			wiredOnly: item && item.wired_only !== false
		};

		out.devices.push(device);
		if (ip)
			out.byIp[ip] = device;
		if (mac)
			out.byMac[mac] = device;
		if (canon)
			out.byCanon[canon] = device;
	});

	return out;
}

function findAsicDiscoveryForRow(row, discovery) {
	var ip = String(row && row.ip || '').trim();
	var mac = String(row && row.mac || '').trim().toLowerCase();
	var canon = canonicalizeMac(mac);
	var exact;
	var canonical;

	if (!row || !discovery)
		return null;

	if (ip && discovery.byIp[ip])
		return discovery.byIp[ip];

	function matchesRowIp(device) {
		return !!(device && (!ip || !device.ip || device.ip === ip));
	}

	exact = mac ? discovery.byMac[mac] : null;
	if (matchesRowIp(exact))
		return exact;

	canonical = canon ? discovery.byCanon[canon] : null;
	if (matchesRowIp(canonical))
		return canonical;

	return null;
}

function isGenericDeviceName(name) {
	var normalized = normalizeHostname(name);
	var lower = normalized.toLowerCase();

	if (!normalized)
		return true;
	if (lower === String(displayNameOrDefault('')).toLowerCase())
		return true;
	return /^(unknown|unnamed|noname|no name|device|host|miner|asic|antminer)$/i.test(normalized);
}

function shouldApplyAsicName(row, asic) {
	var current = normalizeHostname(row && (row.name || row.savedName || row.hostname || row.hintName || row.vendor));

	if (!asic || !asic.name)
		return false;
	if (row && !row.hasStaticSavedDevice)
		return true;
	if (isGenericDeviceName(current))
		return true;
	if (/^antminer$/i.test(current) && /^antminer\s+\S+/i.test(asic.name))
		return true;
	return false;
}

function applyAsicDiscoveryMetadata(rows, discovery) {
	discovery = discovery || parseAsicDiscoveryData('');

	(rows || []).forEach(function(row) {
		var asic = findAsicDiscoveryForRow(row, discovery);

		if (!asic)
			return;

		row.asicDiscoveryName = asic.name;
		row.asicDiscoverySource = asic.source;
		row.asicDiscoveryConfidence = asic.confidence;
		row.asicWiredOnly = asic.wiredOnly !== false;
		row.vendor = 'Antminer';

		if (shouldApplyAsicName(row, asic))
			row.name = asic.name;

		if (row.asicWiredOnly) {
			if (row.linkType === 'wifi' || row.linkType === 'wifi-bridge' || row.linkType === 'downstream')
				row.linkType = 'wired';
			if (row.bridgePortParentWeak || normalizeViaLabel(row.wifiBridgeName) === 'repeater' || normalizeViaLabel(row.wifiBridgeName) === 'mesh')
				row.wifiBridgeName = '';
		}
	});

	return rows;
}

function parseTrafficHistoryData(value) {
	var parsed = parseJsonSafe(execStdout(value));
	var out = {
		available: false,
		live: {
			byMac: Object.create(null),
			byIp: Object.create(null)
		},
		periods: {
			'1h': { coverage: 0, byMac: Object.create(null), byIp: Object.create(null) },
			'24h': { coverage: 0, byMac: Object.create(null), byIp: Object.create(null) },
			'7d': { coverage: 0, byMac: Object.create(null), byIp: Object.create(null) }
		}
	};

	function applyItems(target, items, coverage) {
		var period = target;

		if (Object.prototype.hasOwnProperty.call(period, 'coverage'))
			period.coverage = +coverage || 0;

		(items || []).forEach(function(item) {
			var mac = String(item && item.mac || '').trim().toLowerCase();
			var ip = String(item && item.ip || '').trim();
			var stats = {
				rxBytes: +item.rx_bytes || 0,
				txBytes: +item.tx_bytes || 0,
				rxSpeed: +item.rx_speed_bytes || 0,
				txSpeed: +item.tx_speed_bytes || 0
			};
			var macBucket = null;
			var ipBucket = null;

			if (mac && mac !== '00:00:00:00:00:00') {
				macBucket = period.byMac[mac];
				if (!macBucket)
					macBucket = period.byMac[mac] = { rxBytes: 0, txBytes: 0, rxSpeed: 0, txSpeed: 0 };

				macBucket.rxBytes += stats.rxBytes;
				macBucket.txBytes += stats.txBytes;
				macBucket.rxSpeed += stats.rxSpeed;
				macBucket.txSpeed += stats.txSpeed;
			}

			if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
				ipBucket = period.byIp[ip];
				if (!ipBucket)
					ipBucket = period.byIp[ip] = { rxBytes: 0, txBytes: 0, rxSpeed: 0, txSpeed: 0 };

				ipBucket.rxBytes += stats.rxBytes;
				ipBucket.txBytes += stats.txBytes;
				ipBucket.rxSpeed += stats.rxSpeed;
				ipBucket.txSpeed += stats.txSpeed;
			}
		});
	}

	if (!parsed || parsed.ok !== true || !parsed.periods)
		return out;

	applyItems(out.live, parsed.live && parsed.live.items, 0);
	applyItems(out.periods['1h'], parsed.periods['1h'] && parsed.periods['1h'].items, parsed.periods['1h'] && parsed.periods['1h'].coverage);
	applyItems(out.periods['24h'], parsed.periods['24h'] && parsed.periods['24h'].items, parsed.periods['24h'] && parsed.periods['24h'].coverage);
	applyItems(out.periods['7d'], parsed.periods['7d'] && parsed.periods['7d'].items, parsed.periods['7d'] && parsed.periods['7d'].coverage);

	out.available = true;
	return out;
}

function parseDebugLogData(value) {
	var parsed = parseJsonSafe(execStdout(value));

	if (!parsed || parsed.ok !== true) {
		return {
			available: false,
			path: '',
			size: 0,
			lines: 0,
			content: ''
		};
	}

	return {
		available: true,
		path: String(parsed.path || ''),
		size: +parsed.size || 0,
		lines: +parsed.lines || 0,
		content: String(parsed.content || '')
	};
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

function encodeJsonBase64(value) {
	return window.btoa(unescape(encodeURIComponent(JSON.stringify(value || {}))));
}

function normalizeAccessTimeInput(value) {
	value = String(value || '').trim();
	if (/^[0-9]{2}:[0-9]{2}$/.test(value))
		return value + ':00';
	return value;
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

function formatMetricNumber(value) {
	value = Math.round((+value || 0) * 10) / 10;
	if (Math.abs(value - Math.round(value)) < 0.0001)
		return String(Math.round(value));
	return value.toFixed(1);
}

function formatBytesShort(value) {
	value = +value || 0;

	if (value >= 1073741824)
		return formatMetricNumber(value / 1073741824) + ' GB';
	if (value >= 1048576)
		return formatMetricNumber(value / 1048576) + ' MB';
	if (value >= 1024)
		return formatMetricNumber(value / 1024) + ' KB';

	return formatMetricNumber(value) + ' B';
}

function formatSpeedShort(value) {
	value = +value || 0;

	if (value >= 1048576)
		return formatMetricNumber(value / 1048576) + ' MB/s';
	if (value >= 1024)
		return formatMetricNumber(value / 1024) + ' KB/s';

	return formatMetricNumber(value) + ' B/s';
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

function macSuffixKey(mac) {
	var parts;

	mac = String(mac || '').trim().toLowerCase();
	if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac))
		return '';

	parts = mac.split(':');
	return parts.slice(3).join(':');
}

function macParts(mac) {
	mac = String(mac || '').trim().toLowerCase();
	if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac))
		return null;

	return mac.split(':').map(function(part) {
		return parseInt(part, 16);
	});
}

function isAdjacentInterfaceMac(mac, baseMac, maxDistance) {
	var parts = macParts(mac);
	var baseParts = macParts(baseMac);
	var diff;
	var i;

	if (!parts || !baseParts)
		return false;
	if (mac === baseMac)
		return false;

	for (i = 0; i < 5; i++) {
		if (parts[i] !== baseParts[i])
			return false;
	}

	diff = Math.abs(parts[5] - baseParts[5]);
	return diff > 0 && diff <= (+maxDistance || 1);
}

function isLocallyAdministeredMac(mac) {
	var first;

	mac = String(mac || '').trim().toLowerCase();
	if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac))
		return false;

	first = parseInt(mac.slice(0, 2), 16);
	return !!(first & 0x02);
}

function isRealtimeSource(source) {
	return source === 'neigh' || source === 'wifi' ||
		source === 'scan' || source === 'relay' ||
		source === 'mesh-client';
}

function classifyPresenceEvidence(entry) {
	var sources = entry && entry.sources ? entry.sources : {};
	var confirmed = [];
	var recent = [];
	var historical = [];

	Object.keys(sources).forEach(function(source) {
		if (!sources[source])
			return;

		if (isRealtimeSource(source))
			confirmed.push(source);
		else if (source === 'neigh-stale')
			recent.push(source);
		else
			historical.push(source);
	});

	if (entry && entry.tailscaleOnline)
		confirmed.push('tailscale-online');

	if (entry && entry.isMeshNode && entry.meshNodeProbeFresh &&
	    (entry.meshNodeAuthOk || entry.meshNodeCredentialsOk))
		confirmed.push('repeater-probe');

	if (confirmed.length)
		return { state: 'confirmed', online: true, reasons: confirmed };
	if (recent.length)
		return { state: 'recent', online: false, reasons: recent };
	if (historical.length)
		return { state: 'historical', online: false, reasons: historical };

	return { state: 'none', online: false, reasons: [] };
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

function hasIpLayerRealtimeSource(entry) {
	var sources = entry && entry.sources ? entry.sources : {};

	return !!(
		hasAddressRealtimeSource(entry) ||
		sources.wifi
	);
}

function hasAddressRealtimeSource(entry) {
	var sources = entry && entry.sources ? entry.sources : {};

	return !!(
		sources.neigh ||
		sources.scan ||
		sources.relay ||
		entry && (entry.isTailnetPeer || entry.tailscaleOnline)
	);
}

function hasWeakBridgeOnlyEvidence(entry) {
	var sources = entry && entry.sources ? entry.sources : {};

	return !!(
		sources.bridge &&
		!hasIpLayerRealtimeSource(entry)
	);
}

function hasConfiguredMeshNodePresence(entry) {
	var sources = entry && entry.sources ? entry.sources : {};

	return !!(entry && entry.isMeshNode && (
		(entry.meshNodeProbeFresh && (
			entry.meshNodeAuthOk ||
			entry.meshNodeCredentialsOk ||
			(+entry.meshNodeClientCount > 0)
		)) ||
		sources.neigh ||
		sources.scan ||
		sources.relay ||
		sources.wifi
	));
}

function hasAnyKnownSource(entry) {
	var sources = entry.sources || {};

	return Object.keys(sources).some(function(source) {
		return !!sources[source];
	});
}

function isTailnetRow(row) {
	var sources = row && row.sources ? row.sources : {};

	return !!(row && (
		row.isTailnetPeer ||
		row.linkType === 'tailscale' ||
		(!!sources.tailscale && isTailnetAddress(row.ip))
	));
}

function normalizeTailnetRow(row) {
	if (!isTailnetRow(row))
		return row;

	row.isTailnetPeer = true;
	row.linkType = 'tailscale';
	row.ifname = row.ifname || 'tailscale0';
	row.bridgePort = '';
	row.bridgeIfname = '';
	row.wifiBridgeName = '';
	row.meshNodeIp = '';
	row.meshIfname = '';
	row.ssid = '';
	row.signal = null;
	row.noise = null;
	row.rxRate = '';
	row.txRate = '';
	row.wifiInferred = false;

	return row;
}

function normalizeTailnetRows(rows) {
	(rows || []).forEach(normalizeTailnetRow);
	return rows;
}

function mergeTailnetState(target, source) {
	if (!target || !source)
		return target;

	if (source.isTailnetPeer)
		target.isTailnetPeer = true;
	if (source.tailscaleOnline)
		target.tailscaleOnline = true;
	if (source.linkType === 'tailscale' && !target.linkType)
		target.linkType = 'tailscale';
	if (isTailnetRow(target) || isTailnetRow(source))
		normalizeTailnetRow(target);

	return target;
}

function canAdoptSavedIp(row) {
	var sources = row && row.sources ? row.sources : {};

	return !!(row && (
		sources.lease ||
		sources.neigh ||
		sources.scan ||
		sources.relay ||
		sources.wifi ||
		sources['mesh-client'] ||
		row.isTailnetPeer ||
		row.tailscaleOnline
	));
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

		m = trimmed.match(/^(\d+\.\d+\.\d+\.\d+)\s+(?:(?:dev\s+\S+|.*?\s)\s+)?lladdr\s+([0-9a-f:]{17})(?:\s+.*?\s+|\s+)?([A-Z]+)?$/i);
		if (!m)
			return;

		out.push({
			ip: m[1],
			mac: m[2].toLowerCase(),
			source: String(m[3] || '').toUpperCase() === 'STALE' ? 'neigh-stale' : 'neigh'
		});
	});

	return out;
}

function isStrongNeighborEvidence(item) {
	return !!(item && item.source === 'neigh');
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
	var sections = Object.create(null);

	String(stdout || '').split(/\r?\n/).forEach(function(line) {
		var sectionMatch = String(line || '').trim().match(/^network_devices\.([^.=]+)=device_hint$/);
		var valueMatch;
		var idx;

		if (sectionMatch) {
			idx = sectionMatch[1];
			sections[idx] = true;
			if (!acc[idx]) {
				acc[idx] = {
					ip: '',
					mac: '',
					name: '',
					linkType: '',
					meshNodeIp: '',
					viaLabel: '',
					priorityLevel: ''
				};
			}
			return;
		}

		valueMatch = String(line || '').trim().match(/^network_devices\.([^.=]+)\.(ip|mac|name|link_type|mesh_node_ip|via_label|priority_level)='([^']*)'$/);
		if (!valueMatch)
			return;

		idx = valueMatch[1];
		if (!sections[idx])
			return;

		if (!acc[idx]) {
			acc[idx] = {
				ip: '',
				mac: '',
				name: '',
				linkType: '',
				meshNodeIp: '',
				viaLabel: '',
				priorityLevel: ''
			};
		}

		switch (valueMatch[2]) {
		case 'ip':
			acc[idx].ip = String(valueMatch[3] || '').trim();
			break;
		case 'mac':
			acc[idx].mac = String(valueMatch[3] || '').trim().toLowerCase();
			break;
		case 'name':
			acc[idx].name = normalizeHostname(valueMatch[3]);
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
		case 'priority_level':
			acc[idx].priorityLevel = String(valueMatch[3] || '').trim();
			break;
		}
	});

	Object.keys(acc).forEach(function(idx) {
		if (!acc[idx].linkType && !acc[idx].priorityLevel && !acc[idx].name)
			return;

		rows.push({
			ip: acc[idx].ip,
			mac: acc[idx].mac,
			name: acc[idx].name,
			linkType: acc[idx].linkType,
			meshNodeIp: acc[idx].meshNodeIp,
			viaLabel: acc[idx].viaLabel,
			priorityLevel: acc[idx].priorityLevel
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

		m = trimmed.match(/^@@NETWORK_DEVICES_FDB\t([^\t]+)\t([^\t]+)\t([0-9a-f:]{17})$/i);
		if (m) {
			out.push({
				mac: m[3].toLowerCase(),
				linkType: 'wired',
				source: 'bridge',
				bridgePort: String(m[1]) + ':' + String(m[2]),
				bridgeIfname: String(m[2])
			});
			return;
		}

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

		m = trimmed.match(/^([0-9a-f:]{17})\s+dev\s+(\S+)(.*)$/i);
		if (!m || /\b(self|permanent)\b/i.test(m[3] || ''))
			return;

		var masterMatch = String(m[3] || '').match(/\bmaster\s+(\S+)/i);
		var bridgeName = masterMatch ? String(masterMatch[1]) : '';
		var ifname = String(m[2] || '');

		out.push({
			mac: m[1].toLowerCase(),
			linkType: 'wired',
			source: 'bridge',
			bridgePort: (bridgeName ? bridgeName + ':' : '') + ifname,
			bridgeIfname: ifname
		});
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

		m = trimmed.match(/^@@NETWORK_DEVICES_BRIDGE\t([^\t]+)\t([^\t]+)$/);
		if (m) {
			portNo++;
			map[String(portNo)] = String(m[2] || '').trim();
			return;
		}

		if (!seenBridge) {
			m = trimmed.match(/^\S+\s+\S+\s+\S+\s+(\S+)$/);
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

	return /(tl-wa|repeater|extender|keenetic|openwrt|mesh|router|archer|c20|asus|rt-g|ap\b|wifi)/.test(name);
}

function vendorNameFromMac(mac) {
	var prefix = String(mac || '').trim().toLowerCase().slice(0, 8);

	return {
		'08:60:6e': 'ASUS'
	}[prefix] || '';
}

function looksLikeWifiOnlyClient(name) {
	name = String(name || '').toLowerCase();

	return /(android|galaxy|realme|iphone|ipad|pixel|redmi|xiaomi|espressif|bouffalolab|bl602|^esp[-_a-z0-9]*|tl-wa\d+re|sonoff|yandex|alisa|^npi[a-z0-9]*)/.test(name);
}

function looksLikeWifiOnlyMac(mac) {
	var prefix = String(mac || '').trim().toLowerCase().slice(0, 8);

	return {
		'0c:52:03': true,
		'5c:01:3b': true,
		'b8:3d:fb': true,
		'ec:94:cb': true
	}[prefix] || false;
}

function normalizeViaLabel(label) {
	label = String(label || '').trim();

	if (!label)
		return '';

	if (label.toLowerCase() === 'downstream')
		return 'repeater';

	return label;
}

function normalizeTopologyNameKey(name) {
	return normalizeViaLabel(name).toLowerCase().replace(/\s+/g, ' ');
}

function isGenericViaLabel(label) {
	var key = normalizeTopologyNameKey(label);

	return !key || key === 'repeater' || key === 'mesh';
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

function parseWifiAssocDump(stdout) {
	var groups = [];
	var current = null;
	var result = {
		clientRows: [],
		meshRows: [],
		allRows: []
	};

	function flush() {
		var rows;

		if (!current)
			return;

		rows = parseIwinfoAssocBlock(current.lines.join('\n'), current.ifname, current.ssid);
		if (current.role === 'mesh') {
			rows.forEach(function(row) {
				row.linkType = 'mesh-node';
				row.meshKey = canonicalizeMac(row.mac);
			});
			result.meshRows = result.meshRows.concat(rows);
		}
		else {
			result.clientRows = result.clientRows.concat(rows);
		}

		result.allRows = result.allRows.concat(rows);
		current = null;
	}

	String(stdout || '').split(/\r?\n/).forEach(function(line) {
		var marker = String(line || '').match(/^@@NETWORK_DEVICES_WIFI\t([^\t]+)\t([^\t]+)\t(.*)$/);

		if (marker) {
			flush();
			current = {
				ifname: String(marker[1] || '').trim(),
				role: String(marker[2] || '').trim().toLowerCase(),
				ssid: String(marker[3] || '').trim(),
				lines: []
			};
			groups.push(current);
			return;
		}

		if (current)
			current.lines.push(line);
	});
	flush();

	return result;
}

function wifiSignalIcon(signal) {
	var quality;

	signal = +signal;
	if (!isFinite(signal))
		return L.resource('icons/signal-000-000.svg');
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
		vendorNameFromMac(entry.mac) ||
		'';
}

function getClassificationIdentity(row) {
	var identity = String(
		(row && row.hostname) ||
		(row && row.hintName) ||
		(row && row.vendor) ||
		''
	);

	if (looksLikeWifiOnlyMac(row && row.mac))
		identity += ' espressif';
	if (vendorNameFromMac(row && row.mac))
		identity += ' ' + vendorNameFromMac(row && row.mac);

	return identity;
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

function hasRepeaterCandidatePresence(row) {
	return !!(
		row &&
		row.online &&
		(
			hasIpLayerRealtimeSource(row) ||
			hasDirectWifiEvidence(row) ||
			hasConfiguredMeshNodePresence(row)
		)
	);
}

function hasBridgeBackhaulPortEvidence(row) {
	return !!(
		row && (
			row.signal != null ||
			row.noise != null ||
			row.rxRate ||
			row.txRate ||
			/(routerich-mesh|mesh|802\.11)/i.test(String(row.ssid || '')) ||
			/(phy\d+-mesh\d*|mesh|wlan|wifi)/i.test(String(row.ifname || ''))
		)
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

function collectTailscaleRows(statusJson) {
	var parsed = parseJsonSafe(execStdout(statusJson));
	var rows = [];
	var peers = parsed && parsed.Peer ? parsed.Peer : {};

	Object.keys(peers).forEach(function(key) {
		var peer = peers[key] || {};
		var ips = Array.isArray(peer.TailscaleIPs) ? peer.TailscaleIPs : [];
		var ip = ips.filter(function(value) {
			return /^\d+\.\d+\.\d+\.\d+$/.test(String(value || ''));
		})[0];
		var hostname = normalizeHostname(String(peer.DNSName || '').replace(/\.$/, '').split('.')[0]) ||
			normalizeHostname(peer.HostName) ||
			normalizeHostname(key);

		if (!ip)
			return;

		rows.push({
			ip: ip,
			mac: '',
			hostname: hostname || ip,
			linkType: 'tailscale',
			ifname: 'tailscale0',
			source: 'tailscale',
			isTailnetPeer: true,
			tailscaleOnline: peer.Online === true || peer.Active === true
		});
	});

	return rows;
}

function collectTailscaleTrafficRows(statusJson, previousSnapshot) {
	var parsed = parseJsonSafe(execStdout(statusJson));
	var rows = [];
	var peers = parsed && parsed.Peer ? parsed.Peer : {};
	var now = Date.now();
	var previousByIp = previousSnapshot && previousSnapshot.byIp ? previousSnapshot.byIp : {};
	var previousTs = previousSnapshot && previousSnapshot.ts ? +previousSnapshot.ts : 0;
	var elapsed = previousTs > 0 ? Math.max(1, (now - previousTs) / 1000) : 0;
	var snapshot = {
		ts: now,
		byIp: Object.create(null)
	};

	Object.keys(peers).forEach(function(key) {
		var peer = peers[key] || {};
		var ips = Array.isArray(peer.TailscaleIPs) ? peer.TailscaleIPs : [];
		var ip = ips.filter(function(value) {
			return /^\d+\.\d+\.\d+\.\d+$/.test(String(value || ''));
		})[0];
		var rxBytes = +peer.RxBytes || 0;
		var txBytes = +peer.TxBytes || 0;
		var prev;
		var rxSpeed = 0;
		var txSpeed = 0;

		if (!ip)
			return;

		snapshot.byIp[ip] = {
			rxBytes: rxBytes,
			txBytes: txBytes
		};

		prev = previousByIp[ip];
		if (prev && elapsed > 0) {
			if (rxBytes >= (+prev.rxBytes || 0))
				rxSpeed = (rxBytes - (+prev.rxBytes || 0)) / elapsed;
			if (txBytes >= (+prev.txBytes || 0))
				txSpeed = (txBytes - (+prev.txBytes || 0)) / elapsed;
		}

		rows.push({
			ip: ip,
			mac: '',
			rx_bytes: rxBytes,
			tx_bytes: txBytes,
			rx_speed_bytes: rxSpeed,
			tx_speed_bytes: txSpeed,
			status: (peer.Online === true || peer.Active === true) ? 1 : 0,
			source: 'tailscale'
		});
	});

	return {
		rows: rows,
		snapshot: snapshot
	};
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

function buildLeaseMacsByIp(leaseRows) {
	var byIp = Object.create(null);

	(leaseRows || []).forEach(function(row) {
		var ip = String(row && row.ip || '').trim();
		var mac = String(row && row.mac || '').trim().toLowerCase();

		if (!ip || !mac)
			return;

		if (!byIp[ip])
			byIp[ip] = Object.create(null);

		byIp[ip][mac] = true;
	});

	return byIp;
}

function buildWifiMacSet(wifiRows) {
	var out = Object.create(null);

	(wifiRows || []).forEach(function(row) {
		var mac = String(row && row.mac || '').trim().toLowerCase();

		if (mac)
			out[mac] = true;
	});

	return out;
}

function hasDifferentLeaseMac(ip, mac, leaseMacsByIp) {
	var leaseMacs = leaseMacsByIp && leaseMacsByIp[ip];
	var canon = canonicalizeMac(mac);

	if (!leaseMacs || !mac)
		return false;

	return Object.keys(leaseMacs).some(function(leaseMac) {
		return leaseMac !== mac && canonicalizeMac(leaseMac) !== canon;
	});
}

function splitConflictingWifiStationIdentity(rows, leaseRows, wifiRows) {
	var leaseMacsByIp = buildLeaseMacsByIp(leaseRows);
	var wifiMacs = buildWifiMacSet(wifiRows);

	return (rows || []).map(function(row) {
		var ip = String(row && row.ip || '').trim();
		var mac = String(row && row.mac || '').trim().toLowerCase();
		var copy;

		if (!ip || !mac || !wifiMacs[mac] || row.source === 'lease')
			return row;

		if (!hasDifferentLeaseMac(ip, mac, leaseMacsByIp))
			return row;

		copy = Object.assign({}, row);
		copy.ipConflict = ip;
		copy.ip = '';
		copy.hostname = '';
		copy.hintName = '';
		copy.name = '';

		return copy;
	});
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
				ipConflict: '',
				isTailnetPeer: false,
				tailscaleOnline: false,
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
		else if (row.linkType === 'tailscale')
			map[key].linkType = 'tailscale';
		else if (!map[key].linkType && row.linkType === 'wired')
			map[key].linkType = 'wired';
		if (row.isTailnetPeer)
			map[key].isTailnetPeer = true;
		if (row.tailscaleOnline)
			map[key].tailscaleOnline = true;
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
		if (row.ipConflict && !map[key].ipConflict)
			map[key].ipConflict = row.ipConflict;

		mergeTailnetState(map[key], row);
	});

	return Object.keys(map).map(function(key) {
		var item = map[key];

		normalizeTailnetRow(item);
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
			var identity = getClassificationIdentity(row);

			if (isTailnetRow(row))
				return;

			if (row.linkType === 'wifi')
				return;

			if (looksLikeWifiOnlyClient(identity) || isInfrastructureDevice(row))
				row.linkType = 'wifi-bridge';
			else
				row.linkType = 'downstream';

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
	if (linkType === 'tailscale')
		return 4;
	if (linkType === 'wifi')
		return 3;
	if (linkType === 'wifi-bridge')
		return 2;
	if (linkType === 'downstream')
		return 1.5;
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
		if (!existing.ipConflict && row.ipConflict)
			existing.ipConflict = row.ipConflict;
		Object.keys(row.sources || {}).forEach(function(source) {
			markSource(existing, source);
		});
		mergeTailnetState(existing, row);
	});

	return Object.keys(map).map(function(key) {
		return normalizeTailnetRow(map[key]);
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

function collectPassiveRows(leasesData, hostHints, ipNeighOut, bridgeOut, bridgeShowOut, wifiRows, arpScanOut, tailscaleStatusOut) {
	var leaseRows = collectLeaseRows(leasesData);
	var sourceRows = splitConflictingWifiStationIdentity([].concat(
		leaseRows,
		collectHintRows(hostHints),
		parseIpNeigh(ipNeighOut),
		parseBridgeMacs(bridgeOut, parseBridgePortMap(bridgeShowOut)),
		wifiRows || [],
		parseArpScan(arpScanOut),
		collectTailscaleRows(tailscaleStatusOut)
	), leaseRows, wifiRows);

	return dedupeRows(applyBridgeWifiInference(applyBridgePortHints(mergeRows(sourceRows), bridgeOut, bridgeShowOut)));
}

function parseSavedMeshNodesConfig(stdout) {
	var rows = [];
	var acc = Object.create(null);
	var sections = Object.create(null);

	String(stdout || '').split(/\r?\n/).forEach(function(line) {
		var sectionMatch = String(line || '').trim().match(/^network_devices\.([^.=]+)=mesh_node$/);
		var valueMatch;
		var idx;

		if (sectionMatch) {
			idx = sectionMatch[1];
			sections[idx] = true;
			if (!acc[idx])
				acc[idx] = {};
			return;
		}

		valueMatch = String(line || '').trim().match(/^network_devices\.([^.=]+)\.(key|mesh_mac|ip|name|username|password_set|password_len|api|scheme)=(?:'([^']*)'|([^\s]*))$/);
		if (!valueMatch)
			return;

		idx = valueMatch[1];
		if (!sections[idx])
			return;

		if (!acc[idx])
			acc[idx] = {};

		acc[idx][valueMatch[2]] = String(valueMatch[3] != null ? valueMatch[3] : valueMatch[4] || '').trim();
	});

	Object.keys(acc).forEach(function(idx) {
		var item = acc[idx] || {};
		var meshMac = String(item.mesh_mac || '').trim().toLowerCase();
		var key = canonicalizeMac(item.key || meshMac);
		var ip = String(item.ip || '').trim();

		if (!key && !meshMac && !ip)
			return;

		rows.push({
			key: key,
			meshMac: meshMac,
			mesh_mac: meshMac,
			ip: ip,
			name: normalizeHostname(item.name),
			username: String(item.username || '').trim(),
			password: '',
			passwordSet: String(item.password_set || '') === '1',
			passwordLength: +item.password_len || 0,
			api: String(item.api || '').trim(),
			scheme: String(item.scheme || '').trim()
		});
	});

	return rows;
}

function parseIgnoredMeshNodesConfig(stdout) {
	var rows = [];
	var acc = Object.create(null);
	var sections = Object.create(null);

	String(stdout || '').split(/\r?\n/).forEach(function(line) {
		var sectionMatch = String(line || '').trim().match(/^network_devices\.([^.=]+)=mesh_node_ignore$/);
		var valueMatch;
		var idx;

		if (sectionMatch) {
			idx = sectionMatch[1];
			sections[idx] = true;
			if (!acc[idx])
				acc[idx] = {};
			return;
		}

		valueMatch = String(line || '').trim().match(/^network_devices\.([^.=]+)\.(key|mesh_mac|ip|name)=(?:'([^']*)'|([^\s]*))$/);
		if (!valueMatch)
			return;

		idx = valueMatch[1];
		if (!sections[idx])
			return;

		if (!acc[idx])
			acc[idx] = {};

		acc[idx][valueMatch[2]] = String(valueMatch[3] != null ? valueMatch[3] : valueMatch[4] || '').trim();
	});

	Object.keys(acc).forEach(function(idx) {
		var item = acc[idx] || {};
		var meshMac = String(item.mesh_mac || '').trim().toLowerCase();
		var key = canonicalizeMac(item.key || meshMac);
		var ip = String(item.ip || '').trim();

		if (!key && !meshMac && !ip)
			return;

		rows.push({
			key: key,
			meshMac: meshMac,
			mesh_mac: meshMac,
			ip: ip,
			name: normalizeHostname(item.name)
		});
	});

	return rows;
}

function buildMeshSavedMaps(meshProbeData, savedConfigOut) {
	var byKey = Object.create(null);
	var byIp = Object.create(null);
	var ignoredByKey = Object.create(null);
	var ignoredByIp = Object.create(null);
	var probeFresh = isMeshProbeDataFresh(meshProbeData);

	function normalizeSavedItem(section, fromProbe) {
		return {
			key: canonicalizeMac(section.key || section.meshMac || section.mesh_mac),
			meshMac: String(section.meshMac || section.mesh_mac || '').trim().toLowerCase(),
			ip: String(section.ip || '').trim(),
			name: normalizeHostname(section.name),
			username: String(section.username || '').trim(),
			password: '',
			passwordSet: !!(section.passwordSet || section.password_set || section.hasPassword || section.password),
			passwordLength: +((section.passwordLength != null ? section.passwordLength : section.password_len) || 0) || 0,
			api: String(section.api || '').trim(),
			scheme: String(section.scheme || '').trim(),
			authOk: !!section.auth_ok,
			error: String(section.error || '').trim(),
			clientCount: +section.client_count || 0,
			credentialsStatus: String(section.credentials_status || '').trim(),
			credentialsOk: !!section.credentials_ok,
			credentialsError: String(section.credentials_error || '').trim(),
			vendor: String(section.vendor || '').trim(),
			model: String(section.model || '').trim(),
			firmwareFamily: String(section.firmwareFamily || section.firmware_family || '').trim(),
			driverStatus: String(section.driverStatus || section.driver_status || '').trim(),
			topologyStatus: String(section.topologyStatus || section.topology_status || '').trim(),
			dataTrust: String(section.dataTrust || section.data_trust || '').trim(),
			dataWarning: String(section.dataWarning || section.data_warning || '').trim(),
			dataSource: String(section.dataSource || section.data_source || '').trim(),
			capabilities: normalizeProbeCapabilities(section.capabilities),
			probeFresh: !!(fromProbe && probeFresh)
		};
	}

	function putSavedItem(item) {
		if (item.key) {
			byKey[item.key] = item;
			delete ignoredByKey[item.key];
		}
		if (item.ip) {
			byIp[item.ip] = item;
			delete ignoredByIp[item.ip];
		}
	}

	function putIgnoredItem(section) {
		var item = {
			key: canonicalizeMac(section.key || section.meshMac || section.mesh_mac),
			meshMac: String(section.meshMac || section.mesh_mac || '').trim().toLowerCase(),
			ip: String(section.ip || '').trim(),
			name: normalizeHostname(section.name)
		};

		if (item.key && !byKey[item.key])
			ignoredByKey[item.key] = item;
		if (item.ip && !byIp[item.ip])
			ignoredByIp[item.ip] = item;
	}

	function addSavedItem(section) {
		putSavedItem(normalizeSavedItem(section, false));
	}

	function enrichSavedItem(section) {
		var item = normalizeSavedItem(section, true);
		var target = (item.key && byKey[item.key]) || (item.ip && byIp[item.ip]);

		if (!target) {
			if (savedConfigOut == null)
				putSavedItem(item);
			return;
		}

		target.key = target.key || item.key;
		target.meshMac = target.meshMac || item.meshMac;
		target.ip = target.ip || item.ip;
		target.name = target.name || item.name;
		target.username = target.username || item.username;
		target.passwordSet = target.passwordSet || item.passwordSet;
		target.passwordLength = target.passwordLength || item.passwordLength;
		target.api = item.api;
		target.scheme = item.scheme;
		target.authOk = item.authOk;
		target.error = item.error;
		target.clientCount = item.clientCount;
		target.credentialsStatus = item.credentialsStatus;
		target.credentialsOk = item.credentialsOk;
		target.credentialsError = item.credentialsError;
		target.vendor = item.vendor;
		target.model = item.model;
		target.firmwareFamily = item.firmwareFamily;
		target.driverStatus = item.driverStatus;
		target.topologyStatus = item.topologyStatus;
		target.dataTrust = item.dataTrust;
		target.dataWarning = item.dataWarning;
		target.dataSource = item.dataSource;
		target.capabilities = item.capabilities;
		target.probeFresh = item.probeFresh;
		putSavedItem(target);
	}

	if (savedConfigOut != null) {
		parseIgnoredMeshNodesConfig(savedConfigOut).forEach(putIgnoredItem);
		parseSavedMeshNodesConfig(savedConfigOut).forEach(addSavedItem);
	}

	((meshProbeData && meshProbeData.probes) || []).forEach(enrichSavedItem);

	return { byKey: byKey, byIp: byIp, ignoredByKey: ignoredByKey, ignoredByIp: ignoredByIp };
}

function isIgnoredMeshNode(savedMaps, key, ip) {
	savedMaps = savedMaps || {};
	key = canonicalizeMac(key);
	ip = String(ip || '').trim();

	if ((key && savedMaps.byKey && savedMaps.byKey[key]) || (ip && savedMaps.byIp && savedMaps.byIp[ip]))
		return false;

	return !!(
		(key && savedMaps.ignoredByKey && savedMaps.ignoredByKey[key]) ||
		(ip && savedMaps.ignoredByIp && savedMaps.ignoredByIp[ip])
	);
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

function isMeshProbeDataFresh(meshProbeData) {
	var status = String(meshProbeData && meshProbeData.cache_status || '').trim().toLowerCase();

	if (status)
		return status === 'fresh';

	// Direct refresh output is generated before the cache wrapper adds a status.
	return +((meshProbeData && meshProbeData.generated_at) || 0) > 0;
}

function normalizeProbeCapabilities(raw) {
	raw = raw && typeof raw === 'object' ? raw : {};

	return {
		canAuth: !!raw.can_auth,
		canClients: !!raw.can_clients,
		canWifiAssoc: !!raw.can_wifi_assoc,
		canHostTable: !!raw.can_host_table
	};
}

function buildMeshProbeMaps(meshProbeData) {
	var byKey = Object.create(null);
	var byIp = Object.create(null);
	var byName = Object.create(null);
	var clientByMac = Object.create(null);
	var clientsBySuffix = Object.create(null);
	var hostNodesByMac = Object.create(null);
	var cacheFresh = isMeshProbeDataFresh(meshProbeData);

	function addClientAlias(mac, info) {
		var suffix = macSuffixKey(mac);

		if (!suffix)
			return;

		if (!clientsBySuffix[suffix])
			clientsBySuffix[suffix] = [];

		clientsBySuffix[suffix].push(info);
	}

	(meshProbeData.probes || []).forEach(function(probe) {
		var item = {
			key: canonicalizeMac(probe.key || probe.mesh_mac),
			meshMac: String(probe.mesh_mac || '').trim().toLowerCase(),
			ip: String(probe.ip || '').trim(),
			name: normalizeHostname(probe.name),
			username: String(probe.username || '').trim(),
			password: '',
			passwordSet: !!(probe.password_set || probe.passwordSet || probe.hasPassword || probe.password),
			passwordLength: +((probe.password_len != null ? probe.password_len : probe.passwordLength) || 0) || 0,
			api: String(probe.api || '').trim(),
			scheme: String(probe.scheme || '').trim(),
			authOk: !!probe.auth_ok,
			error: String(probe.error || '').trim(),
			clientCount: +probe.client_count || 0,
			credentialsStatus: String(probe.credentials_status || '').trim(),
			credentialsOk: !!probe.credentials_ok,
			credentialsError: String(probe.credentials_error || '').trim(),
			vendor: String(probe.vendor || '').trim(),
			model: String(probe.model || '').trim(),
			firmwareFamily: String(probe.firmware_family || '').trim(),
			driverStatus: String(probe.driver_status || '').trim(),
			topologyStatus: String(probe.topology_status || '').trim(),
			dataTrust: String(probe.data_trust || '').trim(),
			dataWarning: String(probe.data_warning || '').trim(),
			dataSource: String(probe.data_source || '').trim(),
			capabilities: normalizeProbeCapabilities(probe.capabilities),
			probeFresh: cacheFresh
		};

		if (item.key)
			byKey[item.key] = item;
		if (item.ip)
			byIp[item.ip] = item;
		if (item.name)
			byName[normalizeTopologyNameKey(item.name)] = item;

		(probe.clients || []).forEach(function(client) {
			var mac = String(client.mac || '').trim().toLowerCase();
			var clientInfo;

			if (!mac)
				return;

			clientInfo = {
				mac: mac,
				nodeKey: item.key,
				nodeIp: item.ip,
				nodeName: item.name,
				signal: client.signal,
				noise: client.noise,
				rxRate: String(client.rx_rate || '').trim(),
				txRate: String(client.tx_rate || '').trim(),
				ifname: String(client.ifname || '').trim(),
				probeFresh: cacheFresh
			};

			clientByMac[mac] = clientInfo;
			addClientAlias(mac, clientInfo);
		});

		if (item.api === 'openwrt-ubus' || !item.capabilities.canHostTable)
			return;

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
		byName: byName,
		clientByMac: clientByMac,
		clientsBySuffix: clientsBySuffix,
		hostNodesByMac: hostNodesByMac,
		cacheFresh: cacheFresh
	};
}

function collectMeshNodes(leasesData, hostHints, ipNeighOut, rawMeshRows, savedMaps, probeMaps, luciCandidatesOut) {
	var maps = buildHostHintMaps(leasesData, hostHints, ipNeighOut);
	var luciCandidates = parseLuciCandidates(luciCandidatesOut);
	var nodes;
	var seenKeys = Object.create(null);
	var seenIps = Object.create(null);

	function rememberNode(node) {
		var key = canonicalizeMac(node && (node.meshKey || node.meshMac));
		var ip = String(node && node.ip || '').trim();

		if (key)
			seenKeys[key] = true;
		if (ip)
			seenIps[ip] = true;
	}

	function addConfiguredNode(item) {
		var key = canonicalizeMac(item && (item.key || item.meshMac));
		var exact = String(item && item.meshMac || '').trim().toLowerCase();
		var ip = String(item && item.ip || '').trim();
		var host = (exact && (maps.byExact[exact] || maps.byCanon[key])) || {};
		var name = normalizeHostname(item && item.name) ||
			normalizeHostname(host.name) ||
			(ip ? ('Repeater ' + ip) : '') ||
			(exact ? ('Repeater ' + exact.toUpperCase()) : 'Repeater');

		if ((!key && !ip) || (key && seenKeys[key]) || (!key && ip && seenIps[ip]))
			return;
		if (isIgnoredMeshNode(savedMaps, key, ip))
			return;

		nodes.push({
			meshKey: key,
			meshMac: exact,
			name: name,
			ip: ip,
			signal: null,
			noise: null,
			rxRate: '',
			txRate: '',
			ssid: '',
			username: String(item && item.username || '').trim(),
			password: String(item && item.password || ''),
			passwordSet: !!(item && item.passwordSet),
			passwordLength: +((item && item.passwordLength) || 0) || 0,
			api: String(item && item.api || ''),
			scheme: String(item && item.scheme || ''),
			authOk: !!(item && item.authOk),
			authError: String(item && item.error || ''),
			clientCount: +((item && item.clientCount) || 0) || 0,
			credentialsStatus: String(item && item.credentialsStatus || ''),
			credentialsOk: !!(item && item.credentialsOk),
			credentialsError: String(item && item.credentialsError || ''),
			vendor: String(item && item.vendor || ''),
			model: String(item && item.model || ''),
			firmwareFamily: String(item && item.firmwareFamily || ''),
			driverStatus: String(item && item.driverStatus || ''),
			topologyStatus: String(item && item.topologyStatus || ''),
			dataTrust: String(item && item.dataTrust || ''),
			dataWarning: String(item && item.dataWarning || ''),
			dataSource: String(item && item.dataSource || ''),
			capabilities: item && item.capabilities || normalizeProbeCapabilities(null),
			probeFresh: !!(item && item.probeFresh),
			manual: true
		});
		rememberNode(nodes[nodes.length - 1]);
	}

	nodes = (rawMeshRows || []).map(function(row) {
		var exact = String(row.mac || '').trim().toLowerCase();
		var canon = canonicalizeMac(exact);
		var host = maps.byExact[exact] || maps.byCanon[canon] || {};
		var ip = maps.ipByExact[exact] || maps.ipByCanon[canon] || host.ip || '';
		var saved = savedMaps.byKey[canon] || savedMaps.byIp[ip] || {};
		var probe = probeMaps.byKey[canon] || probeMaps.byIp[ip] || {};
		var savedName = normalizeHostname(saved.name);
		var hostName = normalizeHostname(host.name);
		var probeName = normalizeHostname(probe.name);
		var name = savedName ||
			(hostName && !looksLikeRouterIdentity(hostName) ? hostName : '') ||
			(probeName && !looksLikeRouterIdentity(probeName) ? probeName : '') ||
			hostName || probeName || ('Mesh ' + exact.toUpperCase());

		ip = ip || saved.ip || probe.ip || '';

		if (!ip && luciCandidates.length) {
			luciCandidates.sort(function(a, b) {
				return scoreMeshCandidate(exact, b.mac) - scoreMeshCandidate(exact, a.mac);
			});

			if (scoreMeshCandidate(exact, luciCandidates[0].mac) >= 30)
				ip = luciCandidates[0].ip || '';
		}

		if (isIgnoredMeshNode(savedMaps, canon, ip))
			return null;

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
			passwordSet: !!(saved.passwordSet || probe.passwordSet || saved.password || probe.password),
			passwordLength: saved.passwordLength || probe.passwordLength || String(saved.password || probe.password || '').length || 0,
			api: probe.api || '',
			scheme: probe.scheme || saved.scheme || '',
			authOk: !!probe.authOk,
			authError: probe.error || '',
			clientCount: +probe.clientCount || 0,
			credentialsStatus: probe.credentialsStatus || '',
			credentialsOk: !!probe.credentialsOk,
			credentialsError: probe.credentialsError || '',
			vendor: probe.vendor || '',
			model: probe.model || '',
			firmwareFamily: probe.firmwareFamily || '',
			driverStatus: probe.driverStatus || '',
			topologyStatus: probe.topologyStatus || '',
			dataTrust: probe.dataTrust || '',
			dataWarning: probe.dataWarning || '',
			dataSource: probe.dataSource || '',
			capabilities: probe.capabilities || normalizeProbeCapabilities(null),
			probeFresh: !!probe.probeFresh
		};
	}).filter(function(node) {
		return !!node;
	});

	nodes.forEach(rememberNode);
	Object.keys(savedMaps.byKey || {}).forEach(function(key) {
		addConfiguredNode(savedMaps.byKey[key]);
	});
	Object.keys(probeMaps.byKey || {}).forEach(function(key) {
		addConfiguredNode(probeMaps.byKey[key]);
	});

	return nodes.sort(function(a, b) {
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

		row.isMeshNode = true;
		row.meshNodeIp = row.meshNodeIp || node.ip || '';
		row.meshNodeAuthOk = !!node.authOk;
		row.meshNodeCredentialsOk = !!node.credentialsOk;
		row.meshNodeClientCount = +node.clientCount || 0;
		row.meshNodeProbeFresh = !!node.probeFresh;
		row.name = displayNameOrDefault(chooseName(row));
	});

	return rows;
}

function collectRepeaterBaseMacs(rows, meshNodes) {
	var out = [];
	var seen = Object.create(null);

	function add(mac) {
		mac = String(mac || '').trim().toLowerCase();
		if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) || seen[mac])
			return;

		seen[mac] = true;
		out.push(mac);
	}

	(meshNodes || []).forEach(function(node) {
		add(node && node.meshMac);
		add(node && node.mesh_mac);
		add(node && node.mac);
		add(node && node.key);
	});

	(rows || []).forEach(function(row) {
		if (!row)
			return;

		if (row.isMeshNode || hasConfiguredMeshNodePresence(row))
			add(row.mac);
	});

	return out;
}

function hasExplicitDeviceIdentity(row) {
	return !!(row && (
		String(row.ip || '').trim() ||
		row.isSavedDevice ||
		row.hasStaticSavedDevice ||
		hasMeaningfulName(row.savedName) ||
		hasMeaningfulName(row.staticSavedName) ||
		hasMeaningfulName(row.hostname) ||
		hasMeaningfulName(row.hintName)
	));
}

function isAuxiliaryRepeaterInterfaceRow(row, repeaterBaseMacs) {
	var mac = String(row && row.mac || '').trim().toLowerCase();
	var sources = row && row.sources ? row.sources : {};

	if (!mac || !repeaterBaseMacs || !repeaterBaseMacs.length)
		return false;
	if (hasExplicitDeviceIdentity(row))
		return false;
	if (row.linkType && row.linkType !== 'wifi')
		return false;
	if (!hasDirectWifiEvidence(row))
		return false;
	if (hasAddressRealtimeSource(row) || sources['mesh-client'])
		return false;

	return repeaterBaseMacs.some(function(baseMac) {
		return isAdjacentInterfaceMac(mac, baseMac, 3);
	});
}

function filterAuxiliaryRepeaterInterfaceRows(rows, meshNodes) {
	var repeaterBaseMacs = collectRepeaterBaseMacs(rows, meshNodes);

	if (!repeaterBaseMacs.length)
		return rows;

	return (rows || []).filter(function(row) {
		return !isAuxiliaryRepeaterInterfaceRow(row, repeaterBaseMacs);
	});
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
		var confirmedWiredNode;

		if (!node || !row.bridgePort)
			return;

		confirmedWiredNode = row.linkType === 'wired' && hasConfiguredMeshNodePresence(row);
		if (!confirmedWiredNode &&
		    !hasBridgeBackhaulPortEvidence(node) &&
		    !hasBridgeBackhaulPortEvidence(row))
			return;
		if ((row.linkType === 'wifi-bridge' || row.linkType === 'downstream') &&
		    !hasDirectWifiEvidence(row))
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

		if (isTailnetRow(row) || row.isMeshNode)
			return;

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
		if (!row.linkType || row.linkType === 'wired')
			row.linkType = 'downstream';
	});

	return rows;
}

function applyObservedRelayDownstreamRows(rows, ipNeighOut, staticHostsOut) {
	var observedByIp = Object.create(null);
	var ipsByObservedMac = Object.create(null);
	var savedByIp = Object.create(null);
	var savedParentByObservedMac = Object.create(null);
	var candidateByObservedMac = Object.create(null);
	var rowByCanonMac = Object.create(null);

	parseIpNeigh(ipNeighOut).forEach(function(item) {
		var ip = String(item && item.ip || '').trim();
		var mac = String(item && item.mac || '').trim().toLowerCase();

		if (!isStrongNeighborEvidence(item))
			return;

		if (!ip || !mac)
			return;

		observedByIp[ip] = mac;

		if (!ipsByObservedMac[mac])
			ipsByObservedMac[mac] = [];

		if (ipsByObservedMac[mac].indexOf(ip) < 0)
			ipsByObservedMac[mac].push(ip);
	});

	parseStaticHostsConfig(staticHostsOut).forEach(function(item) {
		var ip = String(item && item.ip || '').trim();
		var mac = String(item && item.mac || '').trim().toLowerCase();
		var canon = canonicalizeMac(mac);

		if (!ip)
			return;

		savedByIp[ip] = item;

		Object.keys(ipsByObservedMac).forEach(function(observedMac) {
			if (canon && canon === canonicalizeMac(observedMac))
				savedParentByObservedMac[observedMac] = item;
		});
	});

	(rows || []).forEach(function(row) {
		var canon = canonicalizeMac(row && row.mac);

		if (canon && !rowByCanonMac[canon])
			rowByCanonMac[canon] = row;
	});

	Object.keys(ipsByObservedMac).forEach(function(observedMac) {
		var canon = canonicalizeMac(observedMac);
		var candidate = canon ? rowByCanonMac[canon] : null;

		if (candidate && (
			ipsByObservedMac[observedMac].length >= 2 ||
			(hasDirectWifiEvidence(candidate) && isInfrastructureDevice(candidate))
		))
			candidateByObservedMac[observedMac] = candidate;
	});

	(rows || []).forEach(function(row) {
		var ip = String(row && row.ip || '').trim();
		var observedMac = observedByIp[ip];
		var rowMac = String(row && row.mac || '').trim().toLowerCase();

		if (!ip || !observedMac || !ipsByObservedMac[observedMac] || ipsByObservedMac[observedMac].length < 2)
			return;

		if (row.linkType !== 'wifi' && row.linkType !== 'wifi-bridge')
			return;

		if (rowMac && rowMac !== observedMac)
			return;

		if (!candidateByObservedMac[observedMac])
			candidateByObservedMac[observedMac] = row;
	});

	(rows || []).forEach(function(row) {
		var ip = String(row && row.ip || '').trim();
		var observedMac = observedByIp[ip];
		var candidate = observedMac ? candidateByObservedMac[observedMac] : null;
		var savedParent = observedMac ? savedParentByObservedMac[observedMac] : null;
		var rowMac = String(row && row.mac || '').trim().toLowerCase();
		var saved = savedByIp[ip] || null;
		var explicitMac = String((saved && saved.mac) || rowMac || '').trim().toLowerCase();
		var explicitCanon = canonicalizeMac(explicitMac);
		var observedCanon = canonicalizeMac(observedMac);
		var parentName = savedParent ? displayNameOrDefault(savedParent.name || savedParent.hostname || savedParent.hintName || savedParent.vendor || savedParent.ip) : '';

		if (isTailnetRow(row) || row.isMeshNode)
			return;

		if (!ip)
			return;

		if (!observedMac || !observedCanon || !ipsByObservedMac[observedMac])
			return;

		if (ipsByObservedMac[observedMac].length < 2 && !(candidate && hasDirectWifiEvidence(candidate) && isInfrastructureDevice(candidate)))
			return;

		if (row.linkType === 'wifi' || row.linkType === 'wifi-bridge')
			return;

		if (explicitCanon && observedCanon && explicitCanon === observedCanon)
			return;

		if (candidate && (row === candidate || row.ip === candidate.ip))
			return;

		row.linkType = 'wired';
		row.wifiBridgeName = parentName || (candidate && (candidate.name || candidate.hostname || candidate.hintName || candidate.vendor)) || row.wifiBridgeName || 'repeater';
		row.observedRelayMac = observedMac;
		row.relayDownstream = true;
		markSource(row, 'relay');
	});

	return rows;
}

function applyObservedRelayParentInfraRows(rows, ipNeighOut, staticHostsOut) {
	var observedByIp = Object.create(null);
	var ipsByObservedCanon = Object.create(null);
	var savedByIp = Object.create(null);
	var rowByIp = Object.create(null);

	parseIpNeigh(ipNeighOut).forEach(function(item) {
		var ip = String(item && item.ip || '').trim();
		var mac = String(item && item.mac || '').trim().toLowerCase();
		var canon = canonicalizeMac(mac);

		if (!isStrongNeighborEvidence(item))
			return;

		if (!ip || !canon)
			return;

		observedByIp[ip] = mac;

		if (!ipsByObservedCanon[canon])
			ipsByObservedCanon[canon] = [];

		if (ipsByObservedCanon[canon].indexOf(ip) < 0)
			ipsByObservedCanon[canon].push(ip);
	});

	parseStaticHostsConfig(staticHostsOut).forEach(function(item) {
		if (item && item.ip)
			savedByIp[item.ip] = item;
	});

	(rows || []).forEach(function(row) {
		var ip = String(row && row.ip || '').trim();

		if (ip && !rowByIp[ip])
			rowByIp[ip] = row;
	});

	Object.keys(ipsByObservedCanon).forEach(function(observedCanon) {
		var ips = ipsByObservedCanon[observedCanon] || [];

		if (ips.length < 2)
			return;

		ips.forEach(function(ip) {
			var row = rowByIp[ip];
			var saved = savedByIp[ip] || null;
			var explicitCanon = canonicalizeMac((saved && saved.mac) || (row && row.mac));
			var hasDownstreamClient = false;

			if (isTailnetRow(row) || row.isMeshNode)
				return;

			if (!row || !explicitCanon || explicitCanon !== observedCanon)
				return;

			ips.forEach(function(otherIp) {
				var otherSaved = savedByIp[otherIp] || null;
				var otherRow = rowByIp[otherIp] || null;
				var otherCanon = canonicalizeMac((otherSaved && otherSaved.mac) || (otherRow && otherRow.mac));

				if (otherIp !== ip && otherCanon && otherCanon !== observedCanon)
					hasDownstreamClient = true;
			});

			if (!hasDownstreamClient)
				return;

			row.linkType = 'wifi-bridge';
			if (!row.wifiBridgeName)
				row.wifiBridgeName = 'repeater';
		});
	});

	return rows;
}

function applyObservedRelayParentRows(rows, ipNeighOut, staticHostsOut) {
	var observedByIp = Object.create(null);
	var ipsByObservedMac = Object.create(null);
	var savedByIp = Object.create(null);
	var savedParentByObservedMac = Object.create(null);

	parseIpNeigh(ipNeighOut).forEach(function(item) {
		var ip = String(item && item.ip || '').trim();
		var mac = String(item && item.mac || '').trim().toLowerCase();

		if (!isStrongNeighborEvidence(item))
			return;

		if (!ip || !mac)
			return;

		observedByIp[ip] = mac;

		if (!ipsByObservedMac[mac])
			ipsByObservedMac[mac] = [];

		if (ipsByObservedMac[mac].indexOf(ip) < 0)
			ipsByObservedMac[mac].push(ip);
	});

	parseStaticHostsConfig(staticHostsOut).forEach(function(item) {
		var ip = String(item && item.ip || '').trim();
		var canon = canonicalizeMac(item && item.mac);

		if (!ip)
			return;

		savedByIp[ip] = item;

		Object.keys(ipsByObservedMac).forEach(function(observedMac) {
			if (canon && canon === canonicalizeMac(observedMac))
				savedParentByObservedMac[observedMac] = item;
		});
	});

	(rows || []).forEach(function(row) {
		var ip = String(row && row.ip || '').trim();
		var observedMac = observedByIp[ip];
		var parent = observedMac ? savedParentByObservedMac[observedMac] : null;
		var saved = ip ? savedByIp[ip] : null;
		var explicitCanon = canonicalizeMac((saved && saved.mac) || (row && row.mac));
		var observedCanon = canonicalizeMac(observedMac);
		var parentName = parent ? displayNameOrDefault(parent.name || parent.hostname || parent.hintName || parent.vendor || parent.ip) : '';

		if (isTailnetRow(row) || row.isMeshNode)
			return;

		if (!ip || !parent || !parentName)
			return;

		if (explicitCanon && observedCanon && explicitCanon === observedCanon)
			return;

		if (row.linkType === 'wifi' || row.linkType === 'wifi-bridge')
			return;

		row.linkType = 'wired';
		row.wifiBridgeName = parentName;
	});

	return rows;
}

function applyMeshClientRows(rows, probeMaps) {
	var knownRowMacs = Object.create(null);

	(rows || []).forEach(function(row) {
		var mac = String(row && row.mac || '').trim().toLowerCase();

		if (mac)
			knownRowMacs[mac] = true;
	});

	function clientForRow(row) {
		var mac = String(row && row.mac || '').trim().toLowerCase();
		var suffix;
		var candidates;
		var selected = null;
		var selectedNodeKey = '';
		var conflict = false;

		if (!mac)
			return null;

		if (probeMaps.clientByMac[mac])
			return probeMaps.clientByMac[mac];

		suffix = macSuffixKey(mac);
		candidates = suffix ? (probeMaps.clientsBySuffix[suffix] || []) : [];
		candidates.forEach(function(candidate) {
			var nodeKey = String(candidate && (candidate.nodeKey || candidate.nodeIp || candidate.nodeName) || '');

			if (!candidate || candidate.mac === mac)
				return;

			if (candidate.mac && knownRowMacs[candidate.mac])
				return;

			if (conflict)
				return;

			if (!selected) {
				selected = candidate;
				selectedNodeKey = nodeKey;
				return;
			}

			if (nodeKey && selectedNodeKey && nodeKey !== selectedNodeKey) {
				selected = null;
				conflict = true;
			}
		});

		return conflict ? null : (selected || null);
	}

	(rows || []).forEach(function(row) {
		var client = clientForRow(row);

		if (isTailnetRow(row))
			return;

		if (!client)
			return;

		row.linkType = 'wifi-bridge';
		row.wifiBridgeName = client.nodeName || row.wifiBridgeName || row.bridgeIfname || 'mesh';
		row.meshNodeIp = client.nodeIp;
		row.meshIfname = client.ifname;
		if (client.probeFresh) {
			row.signal = client.signal;
			row.noise = client.noise;
			row.rxRate = client.rxRate;
			row.txRate = client.txRate;
			markSource(row, 'mesh-client');
		}
		else {
			row.signal = null;
			row.noise = null;
			row.rxRate = '';
			row.txRate = '';
			markSource(row, 'mesh-client-stale');
		}
	});

	return rows;
}

function applyProxyRepeaterClientRows(rows, meshNodes, probeMaps) {
	var candidates = [];

	if (!probeMaps || !probeMaps.cacheFresh)
		return rows;

	(meshNodes || []).forEach(function(node) {
		var baseMac = String(node && (node.meshMac || node.mesh_mac || node.mac) || '').trim().toLowerCase();
		var nodeKey = canonicalizeMac(baseMac);
		var probe = (node && node.ip && probeMaps.byIp[node.ip]) ||
			(nodeKey && probeMaps.byKey[nodeKey]) || null;
		var upstream = baseMac && probeMaps.clientByMac[baseMac];
		var topologyUnavailable;

		if (!node || !probe || !probe.authOk || !upstream || !upstream.probeFresh)
			return;
		if (!isLocallyAdministeredMac(baseMac))
			return;

		topologyUnavailable = probe.topologyStatus === 'unavailable_demo_data' ||
			probe.dataTrust === 'demo' ||
			probe.dataWarning === 'tplink_demo_data';
		if (!topologyUnavailable)
			return;

		candidates.push({
			node: node,
			baseMac: baseMac,
			prefix: macPrefix(baseMac),
			upstream: upstream,
			matches: 0
		});
	});

	(rows || []).forEach(function(row) {
		var mac = String(row && row.mac || '').trim().toLowerCase();
		var sources = row && row.sources ? row.sources : {};
		var client = mac && probeMaps.clientByMac[mac];
		var matches;
		var selected;

		if (!row || !row.ip || !mac || row.isMeshNode || isTailnetRow(row))
			return;
		if (sources.wifi || !sources['mesh-client'] || !client || !client.probeFresh)
			return;

		matches = candidates.filter(function(candidate) {
			var sameParent = false;

			if (!candidate.prefix || macPrefix(mac) !== candidate.prefix)
				return false;
			if (mac === candidate.baseMac || isAdjacentInterfaceMac(mac, candidate.baseMac, 4))
				return false;

			if (client.nodeKey && candidate.upstream.nodeKey)
				sameParent = client.nodeKey === candidate.upstream.nodeKey;
			else if (client.nodeIp && candidate.upstream.nodeIp)
				sameParent = client.nodeIp === candidate.upstream.nodeIp;

			return sameParent;
		});

		// More than one matching repeater means that the topology is ambiguous.
		if (matches.length !== 1)
			return;

		selected = matches[0];
		selected.matches++;
		row.linkType = 'wifi-bridge';
		row.wifiBridgeName = displayNameOrDefault(
			selected.node.name ||
			selected.node.model ||
			selected.node.vendor ||
			selected.node.ip
		);
		row.meshNodeIp = selected.node.ip || '';
		row.meshIfname = client.ifname || row.meshIfname || '';
		row.signal = null;
		row.noise = null;
		row.rxRate = '';
		row.txRate = '';
		row.topologyPending = false;
		row.topologyPendingVia = '';
		row.proxyTopologyInferred = true;
		markSource(row, 'repeater-proxy');
	});

	candidates.forEach(function(candidate) {
		if (!candidate.matches)
			return;

		candidate.node.clientCount = candidate.matches;
		candidate.node.proxyClientCount = candidate.matches;
		candidate.node.topologyStatus = 'available_proxy_inferred';
		candidate.node.dataTrust = 'derived';
		candidate.node.dataSource = 'upstream AP proxy associations';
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

		if (isTailnetRow(row))
			return;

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

		if (isTailnetRow(row))
			return;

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

		if (isIgnoredMeshNode(savedMaps, canon, ip))
			return null;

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
			passwordSet: !!(saved.passwordSet || probe.passwordSet || saved.password || probe.password),
			passwordLength: saved.passwordLength || probe.passwordLength || String(saved.password || probe.password || '').length || 0,
			api: probe.api || '',
			scheme: probe.scheme || saved.scheme || '',
			authOk: !!probe.authOk,
			authError: probe.error || '',
			clientCount: +probe.clientCount || 0,
			credentialsStatus: probe.credentialsStatus || '',
			credentialsOk: !!probe.credentialsOk,
			credentialsError: probe.credentialsError || '',
			vendor: probe.vendor || '',
			model: probe.model || '',
			firmwareFamily: probe.firmwareFamily || '',
			driverStatus: probe.driverStatus || '',
			topologyStatus: probe.topologyStatus || '',
			dataTrust: probe.dataTrust || '',
			dataWarning: probe.dataWarning || '',
			dataSource: probe.dataSource || '',
			capabilities: probe.capabilities || normalizeProbeCapabilities(null)
		};
	}).filter(function(node) {
		return !!node;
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
	var live = historyState && historyState.live ? historyState.live : {};
	var periods = historyState && historyState.periods ? historyState.periods : {};

	(rows || []).forEach(function(row) {
		var mac = String(row && row.mac || '').trim().toLowerCase();
		var ip = String(row && row.ip || '').trim();
		var liveStats = null;
		var liveIpStats = null;

		row.trafficHistory = Object.create(null);
		row.trafficHistoryAvailable = !!(historyState && historyState.available);

		[ '1h', '24h', '7d' ].forEach(function(periodKey) {
			var period = periods[periodKey] || {};
			var macStats = null;
			var ipStats = null;
			var resolvedStats = null;

			if (mac && period.byMac && period.byMac[mac])
				macStats = period.byMac[mac];
			if (ip && period.byIp && period.byIp[ip])
				ipStats = period.byIp[ip];

			resolvedStats = macStats || ipStats;

			row.trafficHistory[periodKey] = {
				rxBytes: resolvedStats ? (+resolvedStats.rxBytes || 0) : 0,
				txBytes: resolvedStats ? (+resolvedStats.txBytes || 0) : 0,
				coverage: +period.coverage || 0
			};
		});

		if (mac && live.byMac && live.byMac[mac])
			liveStats = live.byMac[mac];
		if (ip && live.byIp && live.byIp[ip])
			liveIpStats = live.byIp[ip];

		if (!(+row.rxSpeed > 0) && !(+row.txSpeed > 0)) {
			var resolvedLive = liveStats || liveIpStats;
			row.rxSpeed = resolvedLive ? (+resolvedLive.rxSpeed || 0) : 0;
			row.txSpeed = resolvedLive ? (+resolvedLive.txSpeed || 0) : 0;
		}
	});

	return rows;
}

function applyRealtimeStatusRows(rows) {
	(rows || []).forEach(function(row) {
		var presence;

		if (isTailnetRow(row)) {
			normalizeTailnetRow(row);
		}

		presence = classifyPresenceEvidence(row);
		row.presenceState = presence.state;
		row.presenceReasons = presence.reasons;
		row.online = presence.online;
	});

	return rows;
}

function privateMacIdentityName(row) {
	return normalizeHostname(row && (row.savedName || row.name || row.hostname || row.hintName || row.vendor));
}

function normalizePrivateMacIdentityName(name) {
	return normalizeHostname(name).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function hasStrongPrivateMacPresence(row) {
	var sources = row && row.sources ? row.sources : {};

	return !!(row && row.online && (
		hasDirectWifiEvidence(row) ||
		sources.neigh ||
		sources.scan ||
		sources.relay ||
		sources.wifi ||
		sources['mesh-client'] ||
		row.trafficActive ||
		row.isSavedDevice ||
		row.hasStaticSavedDevice ||
		row.tailscaleOnline
	));
}

function isWeakPrivateMacDuplicateCandidate(row) {
	var sources = row && row.sources ? row.sources : {};

	return !!(
		row &&
		isLocallyAdministeredMac(row.mac) &&
		!row.isSavedDevice &&
		!row.hasStaticSavedDevice &&
		!isTailnetRow(row) &&
		!hasDirectWifiEvidence(row) &&
		!sources.neigh &&
		!sources.scan &&
		!sources.relay &&
		!sources.wifi &&
		!sources['mesh-client'] &&
		!row.trafficActive
	);
}

function privateMacNamesCompatible(a, b) {
	var left = normalizePrivateMacIdentityName(a);
	var right = normalizePrivateMacIdentityName(b);
	var shorter;
	var longer;

	if (!left || !right)
		return false;
	if (left === right)
		return true;

	shorter = left.length < right.length ? left : right;
	longer = left.length < right.length ? right : left;

	return shorter.length >= 8 && longer.indexOf(shorter) >= 0;
}

function applyDuplicatePrivateMacRows(rows) {
	var strongByName = Object.create(null);
	var strongBySuffix = Object.create(null);

	(rows || []).forEach(function(row) {
		var name = privateMacIdentityName(row);
		var suffix = macSuffixKey(row && row.mac);

		if (!name)
			return;
		if (!isLocallyAdministeredMac(row && row.mac) || !hasStrongPrivateMacPresence(row))
			return;
		if (!strongByName[name])
			strongByName[name] = [];

		strongByName[name].push(row);

		if (suffix) {
			if (!strongBySuffix[suffix])
				strongBySuffix[suffix] = [];
			strongBySuffix[suffix].push(row);
		}
	});

	(rows || []).forEach(function(row) {
		var name = privateMacIdentityName(row);
		var suffix = macSuffixKey(row && row.mac);
		var strongRows = name ? (strongByName[name] || []) : [];
		var weakDuplicate;

		if (!row || !name)
			return;
		if (!isWeakPrivateMacDuplicateCandidate(row))
			return;

		if (suffix && strongBySuffix[suffix])
			strongRows = strongRows.concat(strongBySuffix[suffix]);

		weakDuplicate = strongRows.some(function(other) {
			return other !== row &&
				canonicalizeMac(other.mac) !== canonicalizeMac(row.mac) &&
				privateMacNamesCompatible(name, privateMacIdentityName(other));
		});

		if (!weakDuplicate)
			return;

		row.online = false;
		row.privateMacDuplicate = true;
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

function applyAccessControlRows(rows, accessState) {
	var byMac = accessState && accessState.byMac ? accessState.byMac : {};
	var byCanon = accessState && accessState.byCanon ? accessState.byCanon : {};

	(rows || []).forEach(function(row) {
		var mac = String(row && row.mac || '').trim().toLowerCase();
		var canon = canonicalizeMac(mac);
		var rules = [];

		if (mac && byMac[mac])
			rules = rules.concat(byMac[mac]);
		if (canon && byCanon[canon])
			rules = rules.concat(byCanon[canon].filter(function(rule) {
				return rules.indexOf(rule) === -1;
			}));

		row.accessControlAvailable = !!(accessState && accessState.available);
		row.accessRules = rules;
		row.accessRuleCount = rules.length;
		row.accessBlockedActive = rules.some(function(rule) {
			return !!(rule && rule.effectiveEnabled);
		});
		row.accessTicketActive = rules.some(function(rule) {
			return !!(rule && rule.suspendActive);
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

			if (isTailnetRow(row))
				return;

			if (!row.online || row.linkType === 'wifi' || row.linkType === 'wifi-bridge')
				return;

			if (/keenetic|tl-wa|repeater|extender|router|ap\b|wifi/i.test(identity))
				return;

			if (!looksLikeWifiOnlyClient(identity))
				return;

			row.linkType = 'wifi-bridge';
			row.wifiBridgeName = 'repeater';
			row.signal = row.signal != null ? row.signal : null;
			row.noise = row.noise != null ? row.noise : null;
		});
	});

	return rows;
}

function getTopologyIdentity(row) {
	return String(
		(row && row.hostname) ||
		(row && row.hintName) ||
		(row && row.vendor) ||
		(row && row.savedName) ||
		(row && row.name) ||
		''
	);
}

function isInfrastructureDevice(row) {
	return looksLikeWifiBridgeDevice(getTopologyIdentity(row));
}

function macPrefix(mac) {
	mac = String(mac || '').trim().toLowerCase().split(':');
	if (mac.length < 3)
		return '';
	return mac.slice(0, 3).join(':');
}

function bridgePortInfraScore(row) {
	var identity = getTopologyIdentity(row).toLowerCase();
	var mac = String(row && row.mac || '').trim().toLowerCase();
	var firstOctet = parseInt(mac.split(':')[0], 16);
	var score = 0;

	if (!isInfrastructureDevice(row))
		return -1;

	if (/(keenetic|router|openwrt|mesh|ap\b)/.test(identity))
		score += 80;
	if (/(archer|c20)/.test(identity))
		score += 70;
	if (/(tl-wa|repeater|extender)/.test(identity))
		score += 50;
	if (/(wifi)/.test(identity))
		score += 20;
	if (!isNaN(firstOctet) && (firstOctet & 2) === 0)
		score += 10;
	if (row.ip)
		score += 1;

	return score;
}

function chooseBridgePortParent(group) {
	var candidates = (group || []).filter(function(row) {
		return row && row.bridgePort && isInfrastructureDevice(row);
	});

	if (!candidates.length)
		return null;

	candidates.sort(function(a, b) {
		var diff = bridgePortInfraScore(b) - bridgePortInfraScore(a);
		if (diff)
			return diff;
		return String(a.ip || '').localeCompare(String(b.ip || ''));
	});

	return candidates[0];
}

function bridgePortParentNameForRow(row, rows) {
	var port = String(row && row.bridgePort || '').trim();
	var group;
	var parent;

	if (!port)
		return '';

	group = (rows || []).filter(function(item) {
		return item && item.bridgePort === port;
	});
	parent = chooseBridgePortParent(group);

	if (!parent || parent === row)
		return '';
	if (!hasAnyRealtimeSource(parent) && !hasDirectWifiEvidence(parent))
		return '';

	return displayNameOrDefault(parent.name || parent.savedName || parent.hostname || parent.hintName || parent.vendor);
}

function buildCurrentTopologyParentNames(rows, meshNodes) {
	var names = Object.create(null);

	function add(name) {
		var label = normalizeViaLabel(name);
		var key = normalizeTopologyNameKey(label);

		if (key && label)
			names[key] = label;
	}

	(meshNodes || []).forEach(function(node) {
		if (node && hasMeaningfulName(node.name) && (node.api || node.auth_ok || node.client_count > 0 || node.signal != null))
			add(node.name);
	});

	(rows || []).forEach(function(row) {
		if (!row || !isInfrastructureDevice(row))
			return;
		if (!hasAnyRealtimeSource(row) && !hasDirectWifiEvidence(row))
			return;

		add(row.name || row.savedName || row.hostname || row.hintName || row.vendor);
	});

	return names;
}

function resolveCurrentViaLabel(label, currentParentNames) {
	var key = normalizeTopologyNameKey(label);

	return key && currentParentNames ? (currentParentNames[key] || '') : '';
}

function findSamePrefixExtender(row, group, parent) {
	var prefix = macPrefix(row && row.mac);

	if (!prefix)
		return null;

	return (group || []).filter(function(item) {
		return item && item !== row && item !== parent && isInfrastructureDevice(item) && macPrefix(item.mac) === prefix;
	}).sort(function(a, b) {
		return bridgePortInfraScore(b) - bridgePortInfraScore(a);
	})[0] || null;
}

function applyBridgePortTopologyRows(rows) {
	var byPort = Object.create(null);

	(rows || []).forEach(function(row) {
		if (!row || !row.bridgePort)
			return;

		if (!byPort[row.bridgePort])
			byPort[row.bridgePort] = [];

		byPort[row.bridgePort].push(row);
	});

	Object.keys(byPort).forEach(function(port) {
		var group = byPort[port];
		var parent = chooseBridgePortParent(group);
		var parentName = parent ? displayNameOrDefault(parent.name || parent.savedName || parent.hostname || parent.hintName || parent.vendor) : '';

		if (!parent || group.length < 2 || !parentName)
			return;

		if (!hasBridgeBackhaulPortEvidence(parent))
			return;

		group.forEach(function(row) {
			var identity = getClassificationIdentity(row);
			var samePrefixExtender = findSamePrefixExtender(row, group, parent);

			if (isTailnetRow(row))
				return;

			if (!row || row === parent || row.isMeshNode || hasDirectWifiEvidence(row))
				return;

			if (samePrefixExtender && /^bridge$/i.test(String(row.name || row.hostname || row.hintName || '').trim())) {
				row.linkType = 'wifi-bridge';
				row.wifiBridgeName = displayNameOrDefault(samePrefixExtender.name || samePrefixExtender.savedName || samePrefixExtender.hostname || samePrefixExtender.hintName || samePrefixExtender.vendor);
				return;
			}

			if (row.linkType === 'wifi-bridge' && (!row.wifiBridgeName || normalizeViaLabel(row.wifiBridgeName) === 'repeater')) {
				row.wifiBridgeName = parentName;
				return;
			}

			if (isInfrastructureDevice(row)) {
				row.linkType = 'wifi-bridge';
				if (!row.wifiBridgeName || normalizeViaLabel(row.wifiBridgeName) === 'repeater')
					row.wifiBridgeName = parentName;
				return;
			}

			if (looksLikeWifiOnlyClient(identity)) {
				row.linkType = 'wifi-bridge';
				if (!row.wifiBridgeName || normalizeViaLabel(row.wifiBridgeName) === 'repeater')
					row.wifiBridgeName = parentName;
				return;
			}

			if ((row.linkType === 'wired' || row.linkType === 'downstream') && (!row.wifiBridgeName || normalizeViaLabel(row.wifiBridgeName) === 'repeater' || normalizeViaLabel(row.wifiBridgeName) === 'mesh')) {
				row.linkType = 'downstream';
				row.wifiBridgeName = parentName;
				row.bridgePortParentWeak = true;
			}
		});
	});

	return rows;
}

function applyCurrentBridgePortParentHints(rows) {
	(rows || []).forEach(function(row) {
		var parentName;

		if (!row || isTailnetRow(row) || row.isMeshNode || hasDirectWifiEvidence(row))
			return;
		if (row.linkType !== 'wifi-bridge')
			return;
		if (!isGenericViaLabel(row.wifiBridgeName))
			return;

		parentName = bridgePortParentNameForRow(row, rows);
		if (parentName)
			row.wifiBridgeName = parentName;
	});

	return rows;
}

function applyRepeaterTopologyConfidenceRows(rows, meshNodes, probeMaps, meshProbeData) {
	var cacheFresh = isMeshProbeDataFresh(meshProbeData);
	var nodeByIp = Object.create(null);
	var nodeByName = Object.create(null);

	(meshNodes || []).forEach(function(node) {
		var ip = String(node && node.ip || '').trim();
		var nameKey = normalizeTopologyNameKey(node && node.name);

		if (ip)
			nodeByIp[ip] = node;
		if (nameKey)
			nodeByName[nameKey] = node;
	});

	(rows || []).forEach(function(row) {
		var sources = row && row.sources ? row.sources : {};
		var parentIp = String(row && row.meshNodeIp || '').trim();
		var parentName = normalizeViaLabel(row && row.wifiBridgeName);
		var parentNameKey = normalizeTopologyNameKey(parentName);
		var configuredNode;
		var probeNode;
		var topologyAuthoritative;

		if (!row || isTailnetRow(row))
			return;

		if (sources['repeater-proxy']) {
			row.topologyPending = false;
			row.topologyPendingVia = '';
			return;
		}

		if (isInfrastructureDevice(row) || row.asicWiredOnly || sources.wifi)
			return;

		if (row.linkType !== 'wifi-bridge' && row.linkType !== 'downstream' &&
		    !(row.linkType === 'wired' && parentName))
			return;

		configuredNode = (parentIp && nodeByIp[parentIp]) ||
			(parentNameKey && nodeByName[parentNameKey]) || null;
		if (!configuredNode && !sources['mesh-client'])
			return;

		parentIp = parentIp || String(configuredNode && configuredNode.ip || '').trim();
		parentName = parentName || normalizeViaLabel(configuredNode && configuredNode.name);
		parentNameKey = normalizeTopologyNameKey(parentName);
		probeNode = (parentIp && probeMaps.byIp[parentIp]) ||
			(parentNameKey && probeMaps.byName[parentNameKey]) || null;
		topologyAuthoritative = !!(
			cacheFresh &&
			probeNode &&
			probeNode.authOk &&
			probeNode.topologyStatus === 'available' &&
			probeNode.dataTrust !== 'demo' &&
			probeNode.capabilities &&
			probeNode.capabilities.canClients
		);

		if (sources['mesh-client-stale']) {
			row.topologyPending = true;
			row.topologyPendingVia = parentName || String(row.bridgeIfname || '').trim();
			return;
		}

		if (topologyAuthoritative) {
			row.topologyPending = false;
			row.topologyPendingVia = '';
			return;
		}

		row.topologyPending = true;
		row.topologyPendingVia = parentName || String(row.bridgeIfname || '').trim();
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
		row.hasStaticSavedDevice = !!(saved && hasMeaningfulName(saved.name));

		if (saved) {
			if (saved.mac && !row.mac)
				row.mac = saved.mac;
			if (saved.ip && !row.ip)
				row.ip = saved.ip;
			if (saved.ip)
				row.savedIp = saved.ip;
			if (saved.name) {
				row.savedName = saved.name;
				row.staticSavedName = saved.name;
			}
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

function addMissingSavedDeviceRows(rows, staticHosts) {
	var byIp = Object.create(null);
	var byMac = Object.create(null);
	var byCanon = Object.create(null);

	rows = rows || [];

	rows.forEach(function(row) {
		var ip = String(row && row.ip || '').trim();
		var mac = String(row && row.mac || '').trim().toLowerCase();
		var canon = canonicalizeMac(mac);

		if (ip)
			byIp[ip] = true;
		if (mac)
			byMac[mac] = true;
		if (canon)
			byCanon[canon] = true;
	});

	(staticHosts || []).forEach(function(saved) {
		var ip = String(saved && saved.ip || '').trim();
		var mac = String(saved && saved.mac || '').trim().toLowerCase();
		var canon = canonicalizeMac(mac);
		var row;

		if (!ip && !mac)
			return;
		if ((ip && byIp[ip]) || (mac && byMac[mac]) || (canon && byCanon[canon]))
			return;

		row = {
			ip: ip,
			mac: mac,
			hostname: '',
			hintName: '',
			savedName: normalizeHostname(saved && saved.name),
			staticSavedName: normalizeHostname(saved && saved.name),
			name: displayNameOrDefault(normalizeHostname(saved && saved.name)),
			vendor: '',
			linkType: isTailnetAddress(ip) ? 'tailscale' : '',
			ifname: isTailnetAddress(ip) ? 'tailscale0' : '',
			ssid: '',
			signal: null,
			noise: null,
			rxRate: '',
			txRate: '',
			bridgePort: '',
			bridgeIfname: '',
			wifiBridgeName: '',
			meshNodeIp: '',
			meshIfname: '',
			isTailnetPeer: isTailnetAddress(ip),
			tailscaleOnline: false,
			sources: Object.create(null),
			isSavedDevice: true,
			hasStaticSavedDevice: hasMeaningfulName(saved && saved.name),
			savedIp: ip,
			online: false
		};

		markSource(row, 'static');
		if (row.isTailnetPeer)
			markSource(row, 'tailscale');

		rows.push(row);
		if (ip)
			byIp[ip] = true;
		if (mac)
			byMac[mac] = true;
		if (canon)
			byCanon[canon] = true;
	});

	return rows;
}

function applySavedMeshNames(rows, meshNodes, staticHostsOut) {
	var savedByIp = Object.create(null);
	var savedByMac = Object.create(null);
	var savedByCanon = Object.create(null);
	var meshNameByIp = Object.create(null);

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

	(meshNodes || []).forEach(function(node) {
		if (node.ip && hasMeaningfulName(node.name))
			meshNameByIp[node.ip] = node.name;
	});

	(rows || []).forEach(function(row) {
		var savedNode = row.meshNodeIp ? savedByIp[row.meshNodeIp] : null;
		var meshNodeName = row.meshNodeIp ? meshNameByIp[row.meshNodeIp] : '';

		if (savedNode && hasMeaningfulName(savedNode.name))
			row.wifiBridgeName = savedNode.name;
		else if (meshNodeName && (!row.wifiBridgeName || looksLikeRouterIdentity(row.wifiBridgeName) || normalizeViaLabel(row.wifiBridgeName) === 'repeater' || normalizeViaLabel(row.wifiBridgeName) === 'mesh'))
			row.wifiBridgeName = meshNodeName;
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
	var currentParentNames = buildCurrentTopologyParentNames(rows, meshNodes);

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
		var currentViaLabel;

		if (!hint)
			return;

		currentViaLabel = resolveCurrentViaLabel(hint.viaLabel, currentParentNames) || bridgePortParentNameForRow(row, rows);

		if (hasMeaningfulName(hint.name)) {
			row.savedName = hint.name;
			row.isSavedDevice = true;
			row.name = hint.name;
		}

		if (isTailnetRow(row)) {
			normalizeTailnetRow(row);
			return;
		}

		if (row.linkType === 'wifi')
			return;

		if (hint.linkType === 'wifi') {
			if (hasDirectWifiEvidence(row) || canInferDirectWifi(row)) {
				row.linkType = 'wifi';
				row.wifiInferred = !hasDirectWifiEvidence(row);
				row.wifiBridgeName = '';
				row.meshNodeIp = '';
				row.meshIfname = '';
			}
			else if (row.bridgePort || row.bridgeIfname || row.meshNodeIp) {
				row.linkType = 'wifi-bridge';
				if (!row.wifiBridgeName)
					row.wifiBridgeName = currentViaLabel || 'repeater';
			}
			else if (!row.bridgePort && !row.bridgeIfname && !row.meshNodeIp) {
				row.linkType = 'wifi';
				row.wifiInferred = true;
				row.wifiBridgeName = '';
				row.meshNodeIp = '';
				row.meshIfname = '';
			}
			return;
		}

		if (hint.linkType === 'wired') {
			if (row.linkType === 'wifi' || row.linkType === 'wifi-bridge' || row.linkType === 'downstream') {
				if (row.meshNodeIp && meshNameByIp[row.meshNodeIp])
					row.wifiBridgeName = meshNameByIp[row.meshNodeIp];
				return;
			}

			row.linkType = 'wired';

			if (row.meshNodeIp && meshNameByIp[row.meshNodeIp])
				row.wifiBridgeName = meshNameByIp[row.meshNodeIp];
			else if (!row.wifiBridgeName && currentViaLabel)
				row.wifiBridgeName = currentViaLabel;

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
			row.wifiBridgeName = currentViaLabel || 'repeater';
	});

	return rows;
}

function applySavedPriorityLevels(rows, deviceHintsOut) {
	var byIp = Object.create(null);
	var byMac = Object.create(null);
	var byCanon = Object.create(null);

	parseDeviceHintsConfig(deviceHintsOut).forEach(function(row) {
		var canon = canonicalizeMac(row.mac);

		if (!row.priorityLevel)
			return;

		if (row.ip)
			byIp[row.ip] = row;
		if (row.mac)
			byMac[row.mac] = row;
		if (canon)
			byCanon[canon] = row;
	});

	(rows || []).forEach(function(row) {
		var canon = canonicalizeMac(row.mac);
		var hint = (row.ip && byIp[row.ip]) || (row.mac && byMac[String(row.mac).toLowerCase()]) || (canon && byCanon[canon]) || null;

		row.priorityLevel = hint && hint.priorityLevel ? hint.priorityLevel : 'standard';
	});

	return rows;
}

function applyLinkTypeFallbacks(rows) {
	(rows || []).forEach(function(row) {
		var identity = getClassificationIdentity(row);

		if (isTailnetRow(row)) {
			normalizeTailnetRow(row);
			return;
		}

		if (row.linkType && !(row.linkType === 'wired' && looksLikeWifiOnlyClient(identity)))
			return;

		if (looksLikeWifiOnlyClient(identity)) {
			if (row.bridgePort || row.bridgeIfname) {
				row.linkType = 'wifi-bridge';
				row.wifiBridgeName = 'repeater';
			}
			else if (hasDirectWifiEvidence(row)) {
				row.linkType = 'wifi';
				row.wifiInferred = false;
			}
			else if (canInferDirectWifi(row)) {
				row.linkType = 'wifi';
				row.wifiInferred = true;
			}
			else if (row.isSavedDevice) {
				row.linkType = 'wifi';
				row.wifiInferred = true;
			}
			return;
		}

		row.linkType = 'wired';
	});

	return rows;
}

function parseLocalAddresses(value) {
	var addresses = Object.create(null);

	String(value || '').split(/\s+/).forEach(function(ip) {
		ip = String(ip || '').trim();
		if (isValidIpv4Address(ip))
			addresses[ip] = true;
	});

	return addresses;
}

function isLocalRouterAddress(ip, value) {
	return !!parseLocalAddresses(value)[String(ip || '').trim()];
}

function filterDisplayRows(rows, selfAddresses) {
	return (rows || []).filter(function(row) {
		var name = String(row.name || row.hostname || row.hintName || '');
		var ip = String(row.ip || '');

		if (!ip && !hasDirectWifiEvidence(row))
			return false;

		if (!row.online && !row.isSavedDevice && !row.isTailnetPeer)
			return false;

		if (/home\.arpa$/i.test(name))
			return false;

		if (isLocalRouterAddress(ip, selfAddresses))
			return false;

		if (isTailnetAddress(ip) && !row.isTailnetPeer)
			return false;

		if (/^169\.254\./.test(ip))
			return false;

		return true;
	});
}

function arrangeVisibleRows(rows, showOfflineSaved, showTailscale) {
	var onlineRows = [];
	var offlineRows = [];

	(rows || []).forEach(function(row) {
		if (isTailnetRow(row) && !showTailscale)
			return;

		if (row.online) {
			onlineRows.push(row);
			return;
		}

		if (showOfflineSaved && (row.isSavedDevice || row.isTailnetPeer))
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

	if (isTailnetRow(row))
		score += 80;

	if (row.linkType === 'tailscale')
		score += 50;
	else if (row.linkType === 'wifi')
		score += 40;
	else if (row.linkType === 'wifi-bridge')
		score += 30;
	else if (row.linkType === 'downstream')
		score += 25;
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

function mergeDisplayRowDetails(target, source) {
	var sourceSources = source && source.sources ? source.sources : {};
	var targetSources = target && target.sources ? target.sources : {};
	var sourceHasProxyTopology = !!(source && sourceSources['repeater-proxy']);
	var sourceHasMeshMetrics = !!(
		source &&
		source.linkType === 'wifi-bridge' &&
		sourceSources['mesh-client'] &&
		(source.signal != null || source.noise != null || source.rxRate || source.txRate)
	);
	var targetHasDirectWifi = !!(targetSources.wifi && hasDirectWifiEvidence(target));

	if (!target || !source)
		return target;

	Object.keys(source.sources || {}).forEach(function(sourceName) {
		markSource(target, sourceName);
	});

	if (!target.mac && source.mac)
		target.mac = source.mac;
	if (!target.hintName && source.hintName)
		target.hintName = source.hintName;
	if (!target.hostname && source.hostname)
		target.hostname = source.hostname;
	if (!target.vendor && source.vendor)
		target.vendor = source.vendor;
	if (!target.ifname && source.ifname)
		target.ifname = source.ifname;
	if (!target.ssid && source.ssid)
		target.ssid = source.ssid;
	if (target.signal == null && source.signal != null)
		target.signal = source.signal;
	if (target.noise == null && source.noise != null)
		target.noise = source.noise;
	if (!target.rxRate && source.rxRate)
		target.rxRate = source.rxRate;
	if (!target.txRate && source.txRate)
		target.txRate = source.txRate;
	if (!target.bridgePort && source.bridgePort)
		target.bridgePort = source.bridgePort;
	if (!target.bridgeIfname && source.bridgeIfname)
		target.bridgeIfname = source.bridgeIfname;
	if (!target.wifiBridgeName && source.wifiBridgeName)
		target.wifiBridgeName = source.wifiBridgeName;
	if (!target.meshNodeIp && source.meshNodeIp)
		target.meshNodeIp = source.meshNodeIp;
	if (!target.meshIfname && source.meshIfname)
		target.meshIfname = source.meshIfname;
	if (!target.ipConflict && source.ipConflict)
		target.ipConflict = source.ipConflict;
	if (source.topologyPending) {
		target.topologyPending = true;
		target.topologyPendingVia = source.topologyPendingVia || target.topologyPendingVia || '';
	}
	if ((target.sources || {})['mesh-client']) {
		target.topologyPending = false;
		target.topologyPendingVia = '';
	}

	if (sourceHasProxyTopology) {
		target.linkType = 'wifi-bridge';
		target.wifiBridgeName = source.wifiBridgeName || target.wifiBridgeName;
		target.meshNodeIp = source.meshNodeIp || target.meshNodeIp;
		target.meshIfname = source.meshIfname || target.meshIfname;
		target.signal = null;
		target.noise = null;
		target.rxRate = '';
		target.txRate = '';
		target.topologyPending = false;
		target.topologyPendingVia = '';
		target.proxyTopologyInferred = true;
	}

	if (sourceHasMeshMetrics && !targetHasDirectWifi && !(target.sources || {})['repeater-proxy']) {
		target.linkType = 'wifi-bridge';
		target.wifiBridgeName = source.wifiBridgeName || target.wifiBridgeName;
		target.meshNodeIp = source.meshNodeIp || target.meshNodeIp;
		target.meshIfname = source.meshIfname || target.meshIfname;
	}

	return mergeTailnetState(target, source);
}

function dedupeDisplayRows(rows) {
	var byIp = Object.create(null);
	var byMac = Object.create(null);

	(rows || []).forEach(function(row) {
		var ip = String(row && row.ip || '').trim();
		var mac = String(row && row.mac || '').trim().toLowerCase();
		var key;

		if (!ip) {
			key = mac ? ('mac:' + mac) : ('row:' + Math.random());
			if (!byMac[key]) {
				byMac[key] = row;
				return;
			}
			if (duplicateRowScore(row) > duplicateRowScore(byMac[key]))
				byMac[key] = mergeDisplayRowDetails(row, byMac[key]);
			else
				mergeDisplayRowDetails(byMac[key], row);
			return;
		}

		if (!byIp[ip]) {
			byIp[ip] = row;
			return;
		}

		if (duplicateRowScore(row) > duplicateRowScore(byIp[ip]))
			byIp[ip] = mergeDisplayRowDetails(row, byIp[ip]);
		else
			mergeDisplayRowDetails(byIp[ip], row);
	});

	return Object.keys(byIp).map(function(ip) {
		return normalizeTailnetRow(byIp[ip]);
	}).concat(Object.keys(byMac).map(function(key) {
		return normalizeTailnetRow(byMac[key]);
	})).sort(function(a, b) {
		var byIp = ipToSortKey(a.ip) - ipToSortKey(b.ip);
		if (byIp !== 0)
			return byIp;
		return String(a.name).localeCompare(String(b.name));
	});
}

return view.extend({
	showInitialLoadStatus: function() {
		var target;
		var node;

		if (typeof document === 'undefined')
			return;

		target = document.getElementById('maincontent') ||
			document.querySelector('main') ||
			document.querySelector('.main') ||
			document.body;

		if (!target)
			return;

		node = document.getElementById(INITIAL_LOAD_STATUS_ID);
		if (!node) {
			node = document.createElement('div');
			node.id = INITIAL_LOAD_STATUS_ID;
			node.style.cssText = 'margin:12px 0; color:#666; font-size:0.95em;';
			target.appendChild(node);
		}

		node.textContent = INITIAL_LOAD_STATUS_TEXT;
	},

	hideInitialLoadStatus: function() {
		var node;

		if (typeof document === 'undefined')
			return;

		node = document.getElementById(INITIAL_LOAD_STATUS_ID);
		if (node && node.parentNode)
			node.parentNode.removeChild(node);
	},

	title: 'Менеджер устройств',

	load: function() {
		var self = this;
		var topologySnapshot = callTopologySnapshot();

		this.showInitialLoadStatus();

		return Promise.all([
			L.resolveDefault(callLuciDHCPLeases(), {}),
			L.resolveDefault(callLuciHostHints(), {}),
			L.resolveDefault(topologySnapshotField(topologySnapshot, 'neighbors'), { stdout: '' }),
			L.resolveDefault(topologySnapshotField(topologySnapshot, 'bridge_fdb'), { stdout: '' }),
			L.resolveDefault(topologySnapshotField(topologySnapshot, 'bridge_show'), { stdout: '' }),
			L.resolveDefault(network.getWifiNetworks(), []),
			L.resolveDefault(topologySnapshotField(topologySnapshot, 'wifi_assoc_all'), { stdout: '' }),
			L.resolveDefault(Promise.resolve({ stdout: '' }), { stdout: '' }),
			L.resolveDefault(Promise.resolve({ stdout: '' }), { stdout: '' }),
			L.resolveDefault(callBlockUsersGetUsers(), []),
			L.resolveDefault(callExec(MESH_HELPER_PATH, [ 'probe' ]), { stdout: '{"probes":[]}' }),
			L.resolveDefault(callStatus('luci-candidates'), { stdout: '' }),
			L.resolveDefault(topologySnapshotField(topologySnapshot, 'dhcp_config'), { stdout: '' }),
			L.resolveDefault(topologySnapshotField(topologySnapshot, 'device_config'), { stdout: '' }),
			L.resolveDefault(topologySnapshotField(topologySnapshot, 'local_addresses'), { stdout: '' }),
			L.resolveDefault(callExec(ROUTE_HELPER_PATH, [ 'list' ]), { stdout: '{}' }),
			L.resolveDefault(Promise.resolve({ stdout: '{}' }), { stdout: '{}' }),
			L.resolveDefault(callStatus('tailscale'), { stdout: '{}' }),
			L.resolveDefault(callExec(ACCESS_CONTROL_HELPER_PATH, [ 'list' ]), { stdout: '{}' }),
			L.resolveDefault(callAsicDiscoveryScan(), { stdout: '{"ok":true,"devices":[]}' }),
			L.resolveDefault(callStatus('package-version'), { stdout: '' })
		]).then(function(res) {
			return collectWifiRows(res[5] || []).then(function(wifiRows) {
				var rawWifi = parseWifiAssocDump(execStdout(res[6]));
				return res.concat([ rawWifi.clientRows, rawWifi.meshRows, rawWifi.allRows.concat(wifiRows) ]);
			});
		}).finally(function() {
			self.hideInitialLoadStatus();
		});
	},

	renderLinkInfo: function(row) {
		var parts = [];
		var nodes = [];
		var trafficStats = this.getSelectedTrafficStats(row);
		var trafficText = 'Трафик: входящий ' + formatBytesShort(trafficStats.rxBytes) + ' / исходящий ' + formatBytesShort(trafficStats.txBytes);
		var speedText = 'Скорость: входящая ' + formatSpeedShort(row.rxSpeed) + ' / исходящая ' + formatSpeedShort(row.txSpeed);

		if (!row.online) {
			nodes.push(E('div', { 'style': 'color:#666;' }, 'Отключено'));
			nodes.push(E('div', {
				'style': 'margin-top: 2px; color: #666; font-size: 0.92em;',
				'data-role': 'traffic-stats'
			}, trafficText));
			nodes.push(E('div', {
				'style': 'color: #666; font-size: 0.92em;',
				'data-role': 'speed-stats'
			}, speedText));
			return E('div', nodes);
		}
		else if (row.topologyPending) {
			nodes.push(E('div', [
				E('span', 'Подключение уточняется'),
				row.topologyPendingVia
					? E('span', ' | via ' + normalizeViaLabel(row.topologyPendingVia))
					: ''
			]));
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

			if (row.online && row.wifiInferred && row.signal == null && !row.rxRate && !row.txRate)
				parts.push(E('span', 'метрики недоступны'));

			nodes.push(E('div', parts.reduce(function(acc, part, idx) {
				if (idx > 0)
					acc.push(E('span', ' | '));
				acc.push(part);
				return acc;
			}, [])));
		}
		else if (row.linkType === 'tailscale' || row.isTailnetPeer) {
			nodes.push(E('div', [
				E('img', {
					'src': L.resource('icons/tailscale.svg'),
					'style': 'width:18px; height:18px; vertical-align:-4px; margin-right:6px; border-radius:4px;'
				}),
				E('span', 'via Tailscale')
			]));
		}
		else if (row.linkType === 'wired') {
			nodes.push(E('div', row.wifiBridgeName ? ('LAN | via ' + normalizeViaLabel(row.wifiBridgeName)) : 'LAN'));
		}
		else if (row.linkType === 'downstream') {
			nodes.push(E('div', 'LAN | via ' + (normalizeViaLabel(row.wifiBridgeName) || row.bridgeIfname || 'repeater')));
		}
		else if (row.linkType === 'wifi-bridge') {
			parts.push(E('span', [
				E('img', {
					'src': wifiSignalIcon(row.signal),
					'style': 'vertical-align: middle; margin-right: 6px;'
				}),
				E('span', 'Wi-Fi')
			]));
			parts.push(E('span', 'via ' + (normalizeViaLabel(row.wifiBridgeName) || row.bridgeIfname || 'mesh')));

			if (row.signal != null)
				parts.push(E('span', String(row.signal) + ' dBm'));

			if (row.rxRate || row.txRate)
				parts.push(E('span', 'RX ' + (row.rxRate || '-') + ' / TX ' + (row.txRate || '-')));

			if (row.online && row.signal == null && !row.rxRate && !row.txRate)
				parts.push(E('span', 'метрики недоступны'));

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
			'style': 'margin-top: 2px; color: #666; font-size: 0.92em;',
			'data-role': 'traffic-stats'
		}, trafficText));

		nodes.push(E('div', {
			'style': 'color: #666; font-size: 0.92em;',
			'data-role': 'speed-stats'
		}, speedText));

		return E('div', nodes);
	},

	renderTable: function(rows) {
		var self = this;
		var visibleRows = arrangeVisibleRows(rows, !!this.currentShowOfflineSaved, !!this.currentShowTailscale);
		var body = [];

		visibleRows.forEach(function(row) {
			var attrs = { 'class': 'tr' };
			var rowKey = self.makeRowKey(row);

			if (rowKey)
				attrs['data-row-key'] = rowKey;

			body.push(E('tr', attrs, [
				E('td', { 'class': 'td' }, self.renderNameCell(row)),
				E('td', { 'class': 'td' }, self.renderAddressCell(row)),
				E('td', { 'class': 'td', 'data-cell': 'connection' }, self.renderLinkInfo(row)),
				E('td', { 'class': 'td' }, self.renderPriorityCell(row)),
				E('td', { 'class': 'td' }, self.renderRouteCell(row))
			]));

			if (rowKey && self.expandedAccessRowKey === rowKey) {
				body.push(E('tr', { 'class': 'tr', 'data-access-row-key': rowKey }, [
					E('td', { 'class': 'td', 'colspan': '5' }, self.renderAccessControlPanel(row))
				]));
			}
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
					E('th', { 'class': 'th' }, 'Адрес'),
					E('th', { 'class': 'th' }, this.renderConnectionHeader()),
					E('th', { 'class': 'th' }, 'Приоритет трафика'),
					E('th', { 'class': 'th' }, 'Маршрутизация')
				])
			].concat(body))
		]);
	},

	renderPriorityCell: function(row) {
		var self = this;
		var currentValue = String(row && row.priorityLevel || 'standard');
		var select;

		if (!row || !row.ip || (!row.mac && !row.isTailnetPeer))
			return 'Стандарт';

		select = E('select', {
			'class': 'cbi-input-select',
			'style': 'min-width: 150px;'
		}, PRIORITY_CHOICES.map(function(choice) {
			return E('option', { 'value': choice.key }, choice.label);
		}));

		select.value = currentValue;
		select.addEventListener('mousedown', function() {
			self.suspendTableRerenderUntil = Date.now() + 5000;
		});
		select.addEventListener('focus', function() {
			self.suspendTableRerenderUntil = Date.now() + 5000;
		});
		select.addEventListener('change', function(ev) {
			var nextValue = String(ev.target.value || 'standard');

			self.suspendTableRerenderUntil = Date.now() + 3000;
			self.recordPendingPriority(row, nextValue);
			row.priorityLevel = nextValue;
			self.recordDebugEvent('INFO', 'priority', 'priority staged: ip=' + String(row.ip || '') + ', mac=' + String(row.mac || '') + ', link_type=' + String(row.linkType || '') + ', level=' + nextValue);
			self.renderCurrentState('Изменение приоритета трафика подготовлено. Нажмите «Сохранить».');
		});

		return E('div', { 'style': 'display:flex; flex-direction:column; gap:6px;' }, [ select ]);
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
		var historyRx = history ? (+history.rxBytes || 0) : 0;
		var historyTx = history ? (+history.txBytes || 0) : 0;
		var liveRx = row ? (+row.liveRxBytes || +row.rxBytes || 0) : 0;
		var liveTx = row ? (+row.liveTxBytes || +row.txBytes || 0) : 0;

		if (row && row.trafficHistoryAvailable) {
			return {
				rxBytes: historyRx,
				txBytes: historyTx
			};
		}

		if (historyRx > 0 || historyTx > 0) {
			return {
				rxBytes: historyRx,
				txBytes: historyTx
			};
		}

		return {
			rxBytes: liveRx,
			txBytes: liveTx
		};
	},

	patchRenderedTrafficCells: function(updateTrafficTotals) {
		var self = this;
		var rowMap = Object.create(null);
		var tableRows;

		if (!this.deviceWrap)
			return;

		arrangeVisibleRows(this.currentRows || [], !!this.currentShowOfflineSaved, !!this.currentShowTailscale).forEach(function(row) {
			var key = self.makeRowKey(row);
			if (key)
				rowMap[key] = row;
		});

		tableRows = this.deviceWrap.querySelectorAll('tr[data-row-key]');
		Array.prototype.forEach.call(tableRows, function(tr) {
			var key = String(tr.getAttribute('data-row-key') || '');
			var row = rowMap[key];
			var connectionCell;

			if (!row)
				return;

			connectionCell = tr.querySelector('td[data-cell="connection"]');
			if (!connectionCell)
				return;

			if (!updateTrafficTotals && !row.online && !(+row.rxSpeed > 0) && !(+row.txSpeed > 0))
				return;

			dom.content(connectionCell, [ self.renderLinkInfo(row) ]);
		});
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

	setShowTailscale: function(nextValue) {
		this.currentShowTailscale = !!nextValue;
		if (this.currentShowTailscale)
			this.tailscaleStatusFetchedAt = 0;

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
		var buttonStyle = 'padding:0 8px; min-height:24px; line-height:24px; font-size:0.92em; font-weight:normal;';
		var tailscaleLabel = this.currentShowTailscale ? 'Скрыть Tailscale' : 'Показать Tailscale';
		var offlineLabel = this.currentShowOfflineSaved ? 'Скрыть отключенные' : 'Показать отключенные';
		var tailscaleButton = E('button', {
			'type': 'button',
			'class': 'cbi-button',
			'style': buttonStyle,
			'click': ui.createHandlerFn(this, function(ev) {
				if (ev) {
					ev.preventDefault();
					ev.stopPropagation();
				}
				self.setShowTailscale(!self.currentShowTailscale);
			})
		}, tailscaleLabel);
		var offlineButton = E('button', {
			'type': 'button',
			'class': 'cbi-button',
			'style': buttonStyle,
			'click': ui.createHandlerFn(this, function(ev) {
				if (ev) {
					ev.preventDefault();
					ev.stopPropagation();
				}
				self.setShowOfflineSaved(!self.currentShowOfflineSaved);
			})
		}, offlineLabel);

		return E('div', {
			'style': 'display:flex; justify-content:flex-end; align-items:center; gap:6px; margin:0 0 8px 0; flex-wrap:wrap;'
		}, [ tailscaleButton, offlineButton ]);
	},

	renderRegistrationBadge: function(isRegistered) {
		return E('span', {
			'style': [
				'display:inline-flex',
				'align-items:center',
				'align-self:flex-start',
				'width:auto',
				'padding:2px 10px',
				'border-radius:999px',
				'font-size:0.85em',
				'line-height:1.4',
				isRegistered
					? 'background:#1a3d26; color:#d2ead9; border:1px solid #295836'
					: 'background:#433616; color:#ead8a7; border:1px solid #6a5320'
			].join('; ')
		}, registrationStatusLabel(!!isRegistered));
	},

	renderAddressCell: function(row) {
		var currentIp = String(row && row.ip || '').trim();
		var savedIp = String(row && row.savedIp || '').trim();
		var displayIp = currentIp || savedIp || '-';
		var displayMac = formatMacDisplay(row && row.mac);
		var isRegistered = !!(row && row.isSavedDevice);
		var children = [
			E('span', [
				E('span', { 'style': 'font-weight:600;' }, 'IP:'),
				' ' + displayIp
			]),
			E('span', [
				E('span', { 'style': 'font-weight:600;' }, 'MAC:'),
				' ' + displayMac
			]),
			this.renderRegistrationBadge(isRegistered)
		];

		if (isRegistered && savedIp && currentIp && savedIp !== currentIp)
			children.push(E('span', { 'style': 'color:#666; font-size:0.92em;' }, 'Резерв: ' + savedIp));

		return E('div', { 'style': 'display:flex; flex-direction:column; gap:6px;' }, children);
	},

	renderNameCell: function(row) {
		var self = this;
		var canManage = !!(row && ((row.mac && (row.ip || row.savedIp)) || (row.isTailnetPeer && row.ip)));
		var canAccess = !!(row && row.mac && !row.isTailnetPeer);
		var editButton, deleteButton, accessButton, actionLabel;
		var actionChildren;

		if (!canManage)
			return row.name;

		actionLabel = row && row.isSavedDevice ? 'Изменить' : 'Зарегистрировать';
		editButton = E('button', {
			'class': row && row.isSavedDevice ? 'cbi-button cbi-button-edit' : 'cbi-button cbi-button-action',
			'style': 'padding:0 8px; min-height:26px;',
			'click': ui.createHandlerFn(this, function(ev) {
				if (ev) {
					ev.preventDefault();
					ev.stopPropagation();
				}

				return self.openRegistrationDialog(row, editButton);
			})
		}, actionLabel);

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

		if (canAccess) {
			accessButton = E('button', {
				'class': row.accessBlockedActive ? 'cbi-button cbi-button-negative' : 'cbi-button',
				'style': 'padding:0 8px; min-height:26px;',
				'click': ui.createHandlerFn(this, function(ev) {
					var rowKey = self.makeRowKey(row);
					if (ev) {
						ev.preventDefault();
						ev.stopPropagation();
					}

					self.expandedAccessRowKey = self.expandedAccessRowKey === rowKey ? '' : rowKey;
					self.suspendTableRerenderUntil = Date.now() + 30000;
					self.renderCurrentState(null);
				})
			}, 'Доступ' + (row.accessRuleCount ? ' (' + row.accessRuleCount + ')' : ''));
		}

		actionChildren = [ editButton ];
		if (row && row.isSavedDevice)
			actionChildren.push(deleteButton);
		if (accessButton)
			actionChildren.push(accessButton);

		return E('div', { 'style': 'display:flex; flex-direction:column; gap:6px;' }, [
			E('span', row.name),
			E('div', { 'style': 'display:flex; gap:6px; align-items:center; flex-wrap:wrap;' }, actionChildren)
		]);
	},

	renderAccessControlPanel: function(row) {
		var self = this;
		var accessState = this.currentAccessState || { available: false, general: { enabled: false, ticket: 60 } };
		var rules = Array.isArray(row && row.accessRules) ? row.accessRules : [];
		var forms;
		var draft;

		if (!row || !row.mac) {
			return E('div', { 'style': 'color:#666;' }, 'Для правила доступа нужен MAC-адрес устройства.');
		}

		if (!accessState.available) {
			return E('div', {
				'style': 'padding:10px; border:1px solid rgba(0,0,0,0.12); border-radius:4px;'
			}, 'luci-app-access-control не найден или конфигурация контроля доступа недоступна.');
		}

		forms = rules.map(function(rule, index) {
			return self.renderAccessRuleForm(row, rule, false, index);
		});

		draft = {
			section: '',
			name: normalizeHostname(row.name) || row.ip || formatMacDisplay(row.mac),
			srcMac: String(row.mac || '').toLowerCase(),
			startTime: '',
			stopTime: '',
			weekdays: [],
			acEnabled: true,
			suspendActive: false
		};
		forms.push(this.renderAccessRuleForm(row, draft, true, rules.length));

		return E('div', {
			'style': 'display:flex; flex-direction:column; gap:10px; padding:10px 0;'
		}, [
			E('div', { 'style': 'display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;' }, [
				E('strong', 'Контроль доступа'),
				E('span', { 'style': 'color:#666; font-size:0.95em;' },
					'Глобально: ' + (accessState.general.enabled ? 'включено' : 'выключено') +
					' | временный доступ: ' + String(accessState.general.ticket || 60) + ' мин.'
				)
			]),
			E('div', { 'style': 'display:flex; flex-direction:column; gap:10px;' }, forms)
		]);
	},

	renderAccessRuleForm: function(row, rule, isNew, index) {
		var self = this;
		var mac = String((rule && rule.srcMac) || (row && row.mac) || '').toLowerCase();
		var nameInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'style': 'width:100%; min-width:0;',
			'value': String(rule && rule.name || '')
		});
		var enabledInput = E('input', { 'type': 'checkbox' });
		var startInput = E('input', {
			'type': 'time',
			'step': '1',
			'class': 'cbi-input-text',
			'style': 'width:100%; min-width:0;',
			'value': String(rule && rule.startTime || '')
		});
		var stopInput = E('input', {
			'type': 'time',
			'step': '1',
			'class': 'cbi-input-text',
			'style': 'width:100%; min-width:0;',
			'value': String(rule && rule.stopTime || '')
		});
		var selectedDays = Array.isArray(rule && rule.weekdays) ? rule.weekdays : [];
		var dayInputs = [];
		var saveButton;
		var deleteButton;
		var ticketButton;
		var formKey = String(rule && rule.section || 'new-' + index);

		enabledInput.checked = !!(rule && rule.acEnabled);

		function markActiveEdit() {
			self.suspendTableRerenderUntil = Date.now() + 30000;
		}

		[ nameInput, startInput, stopInput, enabledInput ].forEach(function(input) {
			input.addEventListener('focus', markActiveEdit);
			input.addEventListener('mousedown', markActiveEdit);
			input.addEventListener('input', markActiveEdit);
			input.addEventListener('change', markActiveEdit);
		});

		function collectPayload() {
			var weekdays = dayInputs.filter(function(item) {
				return item.input.checked;
			}).map(function(item) {
				return item.key;
			});

			if (weekdays.length === ACCESS_WEEKDAY_CHOICES.length)
				weekdays = [];

			return {
				section: isNew ? '' : String(rule && rule.section || ''),
				name: String(nameInput.value || '').trim(),
				src_mac: mac,
				start_time: normalizeAccessTimeInput(startInput.value),
				stop_time: normalizeAccessTimeInput(stopInput.value),
				weekdays: weekdays,
				ac_enabled: enabledInput.checked ? '1' : '0'
			};
		}

		saveButton = E('button', {
			'class': 'cbi-button cbi-button-save',
			'style': 'padding:0 10px; min-height:28px;',
			'click': ui.createHandlerFn(this, function(ev) {
				if (ev) {
					ev.preventDefault();
					ev.stopPropagation();
				}
				return self.saveAccessRule(collectPayload(), saveButton);
			})
		}, isNew ? 'Создать правило' : 'Сохранить');

		deleteButton = E('button', {
			'class': 'cbi-button cbi-button-remove',
			'style': 'padding:0 10px; min-height:28px;',
			'disabled': isNew ? 'disabled' : null,
			'click': ui.createHandlerFn(this, function(ev) {
				if (ev) {
					ev.preventDefault();
					ev.stopPropagation();
				}
				if (!window.confirm('Удалить правило контроля доступа для ' + formatMacDisplay(mac) + '?'))
					return Promise.resolve();
				return self.deleteAccessRule(rule.section, deleteButton);
			})
		}, 'Удалить');

		ticketButton = E('button', {
			'class': 'cbi-button',
			'style': 'padding:0 10px; min-height:28px;',
			'disabled': isNew ? 'disabled' : null,
			'click': ui.createHandlerFn(this, function(ev) {
				if (ev) {
					ev.preventDefault();
					ev.stopPropagation();
				}
				return self.ticketAccessRule(rule.section, rule.suspendActive ? 'cancel' : 'issue', ticketButton);
			})
		}, rule && rule.suspendActive ? 'Отменить доступ' : 'Временный доступ');

		return E('div', {
			'data-access-form-key': formKey,
			'style': 'display:flex; flex-direction:column; gap:8px; border:1px solid rgba(0,0,0,0.12); border-radius:4px; padding:10px;'
		}, [
			E('div', { 'style': 'display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;' }, [
				E('strong', isNew ? 'Новое правило' : ('Правило ' + (index + 1))),
				E('span', { 'style': 'color:#666; font-size:0.95em;' }, [
					formatMacDisplay(mac),
					rule && rule.effectiveEnabled ? ' | блокировка активна' : '',
					rule && rule.suspendActive ? ' | временный доступ активен' : ''
				].join(''))
			]),
			E('div', {
				'style': 'display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:8px; align-items:end;'
			}, [
				E('label', { 'style': 'display:flex; flex-direction:column; gap:4px;' }, [
					E('span', 'Описание'),
					nameInput
				]),
				E('label', { 'style': 'display:flex; flex-direction:column; gap:4px;' }, [
					E('span', 'Начало'),
					startInput
				]),
				E('label', { 'style': 'display:flex; flex-direction:column; gap:4px;' }, [
					E('span', 'Конец'),
					stopInput
				]),
				E('label', { 'style': 'display:flex; align-items:center; gap:6px; min-height:28px;' }, [
					enabledInput,
					E('span', 'Блокировать')
				])
			]),
			E('div', { 'style': 'display:flex; gap:8px; flex-wrap:wrap; align-items:center;' },
				ACCESS_WEEKDAY_CHOICES.map(function(choice) {
					var input = E('input', { 'type': 'checkbox' });
					var checked = !selectedDays.length || selectedDays.indexOf(choice.key) !== -1;
					input.checked = checked;
					input.addEventListener('change', markActiveEdit);
					input.addEventListener('focus', markActiveEdit);
					dayInputs.push({ key: choice.key, input: input });
					return E('label', { 'style': 'display:flex; align-items:center; gap:4px;' }, [
						input,
						E('span', choice.label)
					]);
				})
			),
			E('div', { 'style': 'display:flex; gap:8px; flex-wrap:wrap; justify-content:flex-end;' }, [
				ticketButton,
				deleteButton,
				saveButton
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
		var luciCandidatesOut = execStdout(data[11]);
		var staticHostsOut = execStdout(data[12]);
		var staticHosts = parseStaticHostsConfig(staticHostsOut);
		var deviceHintsOut = execStdout(data[13]);
		var savedMaps = buildMeshSavedMaps(probeData, deviceHintsOut);
		var probeMaps = buildMeshProbeMaps(probeData);
		var selfAddresses = String(execStdout(data[14]) || '').trim();
		var routeState = parseRouteSectionsData(data[15]);
		var parsedHistoryState = parseTrafficHistoryData(data[16]);
		var historyState = parsedHistoryState.available ? parsedHistoryState :
			((this.currentHistoryState && this.currentHistoryState.available) ? this.currentHistoryState : parsedHistoryState);
		var tailscaleStatusOut = execStdout(data[17]);
		var accessState = parseAccessControlData(data[18]);
		var asicDiscovery = parseAsicDiscoveryData(data[19]);
		var tailscaleTraffic = collectTailscaleTrafficRows(tailscaleStatusOut, this.tailscaleTrafficSnapshot);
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
			arpScanOut || '',
			tailscaleStatusOut
		);
		var rows = applyMeshHostHintRows(
			applyDirectWifiRows(
				applyMeshClientRows(passiveRows, probeMaps),
				rawApRows
			),
			probeMaps
		);
		this.tailscaleTrafficSnapshot = tailscaleTraffic.snapshot;
		var trafficMaps = buildTrafficMaps((data[9] || []).concat(tailscaleTraffic.rows || []));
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
		rows = addMissingSavedDeviceRows(rows, staticHosts);
		rows = applyAsicDiscoveryMetadata(rows, asicDiscovery);
		savedMeshState = applySavedMeshNames(rows, meshNodes, staticHostsOut);
		rows = savedMeshState.rows;
		meshNodes = savedMeshState.meshNodes;
		rows = applySavedConnectionHints(rows, meshNodes, deviceHintsOut);
		rows = applySavedPriorityLevels(rows, deviceHintsOut);
		rows = applyMeshNodeMetadata(rows, meshNodes);
		rows = filterAuxiliaryRepeaterInterfaceRows(rows, meshNodes);
		rows = applyProxyRepeaterClientRows(rows, meshNodes, probeMaps);
		rows = applyMeshDownstreamWiredRows(rows, meshNodes);
		rows = applyObservedRelayParentInfraRows(rows, execStdout(data[2]), staticHostsOut);
		rows = applyObservedRelayDownstreamRows(rows, execStdout(data[2]), staticHostsOut);
		rows = applyBridgePortTopologyRows(rows);
		rows = applyCurrentBridgePortParentHints(rows);
		rows = applyRepeaterTopologyConfidenceRows(rows, meshNodes, probeMaps, probeData);
		rows = applyAsicDiscoveryMetadata(rows, asicDiscovery);
		rows = normalizeTailnetRows(rows);

		if (!meshNodes.length)
			meshNodes = fallbackMeshNodesFromRows(rows, savedMaps, probeMaps, luciCandidatesOut);

		return {
			rows: normalizeTailnetRows(applyAsicDiscoveryMetadata(applyObservedRelayParentRows(dedupeDisplayRows(filterDisplayRows(
				applyRouteTargets(
					applyAccessControlRows(
						applyTrafficHistoryRows(
							applyLinkTypeFallbacks(
								applyCurrentBridgePortParentHints(
									applyDownstreamWifiInference(
										applyDuplicatePrivateMacRows(
											applyRealtimeStatusRows(
												applyTrafficRows(rows, trafficMaps)
											)
										)
									)
								)
							),
							historyState
						),
						accessState
					)
				, routeState),
				selfAddresses
			)), execStdout(data[2]), staticHostsOut), asicDiscovery)),
			meshNodes: meshNodes,
			routeState: routeState,
			accessState: accessState,
			historyState: historyState,
			selfIp: selfAddresses,
			staticHosts: staticHosts
		};
	},

	refreshData: function(withArpScan) {
		var topologySnapshot = callTopologySnapshot();

		return collectRefreshSources([
			refreshSource('dhcp-leases', callLuciDHCPLeases(), {}, true),
			refreshSource('host-hints', callLuciHostHints(), {}, true),
			refreshSource('neighbors', topologySnapshotField(topologySnapshot, 'neighbors'), { stdout: '' }, true),
			refreshSource('bridge-fdb', topologySnapshotField(topologySnapshot, 'bridge_fdb'), { stdout: '' }, true),
			refreshSource('bridge-show', topologySnapshotField(topologySnapshot, 'bridge_show'), { stdout: '' }, true),
			refreshSource('wifi-networks', network.getWifiNetworks(), [], false),
			refreshSource('wifi-assoc-all', topologySnapshotField(topologySnapshot, 'wifi_assoc_all'), { stdout: '' }, true),
			refreshSource('wifi-mesh-2g-unused', Promise.resolve({ stdout: '' }), { stdout: '' }, false),
			refreshSource('wifi-mesh-5g-unused', Promise.resolve({ stdout: '' }), { stdout: '' }, false),
			refreshSource('traffic-live', callBlockUsersGetUsers(), [], false),
			refreshSource('mesh-probe', callExec(MESH_HELPER_PATH, [ 'probe' ]), { stdout: '{"probes":[]}' }, true),
			refreshSource('luci-candidates', callStatus('luci-candidates'), { stdout: '' }, false),
			refreshSource('dhcp-config', topologySnapshotField(topologySnapshot, 'dhcp_config'), { stdout: '' }, true),
			refreshSource('device-config', topologySnapshotField(topologySnapshot, 'device_config'), { stdout: '' }, true),
			refreshSource('local-addresses', topologySnapshotField(topologySnapshot, 'local_addresses'), { stdout: '' }, true),
			refreshSource('routes', callExec(ROUTE_HELPER_PATH, [ 'list' ]), { stdout: '{}' }, false),
			refreshSource('traffic-history-unused', Promise.resolve({ stdout: '{}' }), { stdout: '{}' }, false),
			refreshSource('tailscale', callStatus('tailscale'), { stdout: '{}' }, true),
			refreshSource('access-control', callExec(ACCESS_CONTROL_HELPER_PATH, [ 'list' ]), { stdout: '{}' }, false),
			refreshSource('asic-discovery', callAsicDiscoveryScan(), { stdout: '{"ok":true,"devices":[]}' }, false),
			refreshSource('arp-scan', withArpScan ? callStatus('arp-scan') : Promise.resolve({ stdout: '' }), { stdout: '' }, false)
		]).then(function(res) {
			return collectWifiRows(res[5] || []).then(function(wifiRows) {
				var rawWifi = parseWifiAssocDump(execStdout(res[6]));
				var out = res.concat([ rawWifi.clientRows, rawWifi.meshRows, rawWifi.allRows.concat(wifiRows) ]);
				out.refreshFailures = res.refreshFailures || [];
				out.tailscaleFetchedAt = Date.now();
				return out;
			});
		});
	},

	makeExecResult: function(stdout) {
		return { stdout: String(stdout || '') };
	},

	claimBackgroundPollingLease: function() {
		var ownerId = this.backgroundPollOwnerId || (this.backgroundPollOwnerId = makeBackgroundPollOwnerId());
		var now = Date.now();
		var stored;
		var lease;

		if (document.hidden)
			return false;

		try {
			if (!window.localStorage)
				return true;

			stored = window.localStorage.getItem(BACKGROUND_POLL_OWNER_KEY);
			if (!backgroundPollingLeaseCanBeClaimed(stored, ownerId, now))
				return false;

			lease = makeBackgroundPollingLease(ownerId, now, BACKGROUND_POLL_LEASE_MS);
			window.localStorage.setItem(BACKGROUND_POLL_OWNER_KEY, JSON.stringify(lease));
			stored = parseJsonSafe(window.localStorage.getItem(BACKGROUND_POLL_OWNER_KEY));
			return !!stored && String(stored.owner_id || '') === ownerId;
		}
		catch (e) {
			return true;
		}
	},

	releaseBackgroundPollingLease: function() {
		var stored;

		try {
			if (!window.localStorage)
				return;

			stored = parseJsonSafe(window.localStorage.getItem(BACKGROUND_POLL_OWNER_KEY));
			if (stored && String(stored.owner_id || '') === String(this.backgroundPollOwnerId || ''))
				window.localStorage.removeItem(BACKGROUND_POLL_OWNER_KEY);
		}
		catch (e) {}
	},

	installBackgroundPollingLeaseLifecycle: function() {
		var self = this;

		if (this.backgroundPollingLeaseLifecycleInstalled)
			return;

		this.backgroundPollingLeaseLifecycleInstalled = true;
		window.addEventListener('pagehide', function() {
			self.releaseBackgroundPollingLease();
		});
		document.addEventListener('visibilitychange', function() {
			if (document.hidden)
				self.releaseBackgroundPollingLease();
		});
	},

	refreshTailscaleStatusIfDue: function() {
		var self = this;
		var cached = this.makeExecResult(this.currentTailscaleStatusOut || '{}');

		if (!shouldRefreshTailscaleStatus(
			this.currentShowTailscale,
			this.tailscaleStatusFetchedAt,
			Date.now(),
			TAILSCALE_POLL_INTERVAL
		))
			return Promise.resolve(cached);

		return L.resolveDefault(callStatus('tailscale'), cached).then(function(result) {
			var stdout = execStdout(result);

			if (stdout) {
				self.currentTailscaleStatusOut = stdout;
				self.tailscaleStatusFetchedAt = Date.now();
			}

			return self.makeExecResult(self.currentTailscaleStatusOut || '{}');
		});
	},

	parseThemeColor: function(value) {
		var match = String(value || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);

		if (!match)
			return null;

		return {
			r: +match[1],
			g: +match[2],
			b: +match[3]
		};
	},

	isDarkThemeColor: function(value) {
		var rgb = this.parseThemeColor(value);
		var luminance;

		if (!rgb)
			return false;

		luminance = (rgb.r * 299 + rgb.g * 587 + rgb.b * 114) / 1000;
		return luminance < 140;
	},

	applyDebugLogTheme: function() {
		var bodyStyle;
		var dark;
		var textColor;
		var statusColor;
		var backgroundColor;
		var borderColor;

		if (!this.debugLogScrollWrap || !this.debugLogPre)
			return;

		bodyStyle = window.getComputedStyle(document.body || document.documentElement);
		dark = this.isDarkThemeColor(bodyStyle.backgroundColor);
		textColor = dark ? '#f2f2f2' : '#111111';
		statusColor = dark ? '#b8b8b8' : '#666666';
		backgroundColor = dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.025)';
		borderColor = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)';

		this.debugLogScrollWrap.style.border = '1px solid ' + borderColor;
		this.debugLogScrollWrap.style.background = backgroundColor;
		this.debugLogScrollWrap.style.color = textColor;
		this.debugLogPre.style.color = textColor;

		if (this.debugLogStatus)
			this.debugLogStatus.style.color = statusColor;
	},

	recordDebugEvent: function(level, category, message) {
		return L.resolveDefault(callExec(DEBUG_LOG_HELPER_PATH, [
			'append',
			String(level || 'INFO'),
			String(category || 'ui'),
			String(message || '')
		]), { stdout: '{"ok":false}' });
	},

	refreshDebugLog: function(forceScroll) {
		var self = this;

		if (!this.debugLogWrap || !this.debugLogStatus || !this.debugLogPre || !this.debugLogScrollWrap)
			return Promise.resolve();

		return callExec(DEBUG_LOG_HELPER_PATH, [ 'read', String(DEBUG_LOG_LINES) ]).then(function(res) {
			var parsed = parseDebugLogData(res);
			var content = parsed && parsed.available ? String(parsed.content || '') : '';
			var shouldScroll = !!forceScroll || !!(self.debugLogAutoscroll && self.debugLogAutoscroll.checked);

			self.currentDebugLogContent = content;
			self.currentDebugLogPath = parsed && parsed.available ? String(parsed.path || '') : '';
			self.debugLogPre.textContent = content || 'Лог пуст.';
			self.debugLogStatus.textContent = parsed && parsed.available
				? ('Путь: ' + self.currentDebugLogPath + ' | показаны последние ' + String(parsed.lines || DEBUG_LOG_LINES) + ' строк')
				: 'Лог недоступен.';

			if (shouldScroll)
				self.debugLogScrollWrap.scrollTop = self.debugLogScrollWrap.scrollHeight;
		}).catch(function(err) {
			self.debugLogStatus.textContent = 'Не удалось прочитать лог: ' + String(err || '');
		});
	},

	setDebugLogVisible: function(visible) {
		this.debugLogVisible = !!visible;

		if (this.debugLogWrap)
			this.debugLogWrap.style.display = this.debugLogVisible ? '' : 'none';
		if (this.debugLogToggleBtn)
			this.debugLogToggleBtn.textContent = this.debugLogVisible ? 'Скрыть лог' : 'Показать лог';

		this.applyDebugLogTheme();

		if (this.debugLogVisible)
			return this.refreshDebugLog(true);

		return Promise.resolve();
	},

	clearDebugLog: function() {
		var self = this;

		if (!window.confirm('Очистить отладочный лог Менеджера устройств?'))
			return Promise.resolve();

		return callExec(DEBUG_LOG_HELPER_PATH, [ 'clear' ]).then(function() {
			self.currentDebugLogContent = '';
			self.recordDebugEvent('INFO', 'ui', 'debug log cleared from UI');
			return self.refreshDebugLog(true);
		});
	},

	saveDebugLogToFile: function() {
		var blob;
		var href;
		var link;
		var content = String(this.currentDebugLogContent || '');
		var stamp = new Date().toISOString().replace(/[:T]/g, '-').replace(/\..+$/, '');

		blob = new Blob([ content ], { type: 'text/plain;charset=utf-8' });
		href = window.URL.createObjectURL(blob);
		link = E('a', {
			'href': href,
			'download': 'network-devices-debug-' + stamp + '.log'
		});

		document.body.appendChild(link);
		link.click();
		document.body.removeChild(link);
		window.setTimeout(function() {
			window.URL.revokeObjectURL(href);
		}, 1000);
	},

	startDebugLogPoll: function() {
		var self = this;

		poll.add(function() {
			if (!self.debugLogVisible)
				return;
			return self.refreshDebugLog(false);
		}, 3);
	},

	refreshDataLite: function() {
		var self = this;
		var cachedMeshProbe = this.currentMeshProbeOut || '{"probes":[]}';
		var cachedTailscale = this.currentTailscaleStatusOut || '{}';
		var topologySnapshot = callTopologySnapshot();

		return collectRefreshSources([
			refreshSource('dhcp-leases', callLuciDHCPLeases(), {}, true),
			refreshSource('host-hints', callLuciHostHints(), {}, true),
			refreshSource('neighbors', topologySnapshotField(topologySnapshot, 'neighbors'), { stdout: '' }, true),
			refreshSource('bridge-fdb', topologySnapshotField(topologySnapshot, 'bridge_fdb'), { stdout: '' }, true),
			refreshSource('bridge-show', topologySnapshotField(topologySnapshot, 'bridge_show'), { stdout: '' }, true),
			refreshSource('wifi-networks', network.getWifiNetworks(), [], false),
			refreshSource('wifi-assoc-all', topologySnapshotField(topologySnapshot, 'wifi_assoc_all'), { stdout: '' }, true),
			refreshSource('wifi-mesh-2g-unused', Promise.resolve({ stdout: '' }), { stdout: '' }, false),
			refreshSource('wifi-mesh-5g-unused', Promise.resolve({ stdout: '' }), { stdout: '' }, false),
			refreshSource('traffic-live', callBlockUsersGetUsers(), [], false),
			refreshSource('mesh-probe-cache', Promise.resolve(this.makeExecResult(cachedMeshProbe)), { stdout: '{"probes":[]}' }, true),
			refreshSource('luci-candidates', callStatus('luci-candidates'), { stdout: '' }, false),
			refreshSource('dhcp-config', topologySnapshotField(topologySnapshot, 'dhcp_config'), { stdout: '' }, true),
			refreshSource('device-config', topologySnapshotField(topologySnapshot, 'device_config'), { stdout: '' }, true),
			refreshSource('local-addresses', topologySnapshotField(topologySnapshot, 'local_addresses'), { stdout: '' }, true),
			refreshSource('routes', callExec(ROUTE_HELPER_PATH, [ 'list' ]), { stdout: '{}' }, false),
			refreshSource('traffic-history-unused', Promise.resolve(self.makeExecResult('{}')), { stdout: '{}' }, false),
			refreshSource('tailscale-cache', Promise.resolve(this.makeExecResult(cachedTailscale)), { stdout: '{}' }, true),
			refreshSource('access-control', callExec(ACCESS_CONTROL_HELPER_PATH, [ 'list' ]), { stdout: '{}' }, false),
			refreshSource('asic-discovery', callAsicDiscoveryScan(), { stdout: '{"ok":true,"devices":[]}' }, false),
			refreshSource('arp-scan-unused', Promise.resolve(this.makeExecResult('')), { stdout: '' }, false)
		]).then(function(res) {
			return collectWifiRows(res[5] || []).then(function(wifiRows) {
				var rawWifi = parseWifiAssocDump(execStdout(res[6]));
				var out = res.concat([ rawWifi.clientRows, rawWifi.meshRows, rawWifi.allRows.concat(wifiRows) ]);
				out.isLightRefresh = true;
				out.refreshFailures = res.refreshFailures || [];
				return out;
			});
		});
	},

	applyLocalRenameState: function(row, nextName, nextIp) {
		var targetIp = String(row && row.ip || '').trim();
		var targetCanon = canonicalizeMac(row && row.mac);
		var normalized = displayNameOrDefault(nextName);
		var savedIp = String(nextIp || row && row.savedIp || row && row.ip || '').trim();

		(this.currentRows || []).forEach(function(item) {
			var itemCanon = canonicalizeMac(item && item.mac);

			if ((targetIp && String(item && item.ip || '').trim() === targetIp) || (targetCanon && itemCanon === targetCanon)) {
				item.savedName = String(nextName || '').trim();
				item.savedIp = savedIp;
				item.isSavedDevice = true;
				item.name = normalized;
			}

			if (targetIp && String(item && item.meshNodeIp || '').trim() === targetIp)
				item.wifiBridgeName = normalized;
		});

		(this.currentMeshNodes || []).forEach(function(node) {
			var nodeCanon = canonicalizeMac(node && node.meshMac);

			if ((targetIp && String(node && node.ip || '').trim() === targetIp) || (targetCanon && nodeCanon === targetCanon))
				node.name = normalized;
		});

		this.upsertCurrentStaticHost(row, String(nextName || '').trim(), savedIp);

		dom.content(this.deviceWrap, [ this.renderTable(this.currentRows || []) ]);
		this.renderRepeaterTableFromState(this.meshInnerWrap, { force: true });
	},

	makeEmptyPendingState: function() {
		return {
			rename: Object.create(null),
			delete: Object.create(null),
			priority: Object.create(null),
			route: Object.create(null)
		};
	},

	ensurePendingState: function() {
		if (!this.pendingLocal)
			this.pendingLocal = this.makeEmptyPendingState();
		if (!this.pendingSaved)
			this.pendingSaved = this.makeEmptyPendingState();
	},

	makeRowKey: function(row) {
		var ip = String(row && row.ip || '').trim();
		var canon = canonicalizeMac(row && row.mac);

		if (ip)
			return 'ip:' + ip;
		if (canon)
			return 'mac:' + canon;

		return '';
	},

	makeRouteKey: function(ip, section) {
		return String(ip || '').trim() + '\t' + String(section || '').trim();
	},

	countPendingState: function(state) {
		state = state || this.makeEmptyPendingState();
		return Object.keys(state.rename || {}).length +
			Object.keys(state.delete || {}).length +
			Object.keys(state.priority || {}).length +
			Object.keys(state.route || {}).length;
	},

	hasPendingRouteChanges: function(state) {
		state = state || this.makeEmptyPendingState();
		return Object.keys(state.route || {}).length > 0;
	},

	hasLocalPendingChanges: function() {
		this.syncRepeaterEditorValuesFromDom();
		this.ensurePendingState();
		return this.countPendingState(this.pendingLocal) > 0 || this.hasRepeaterConfigChanged();
	},

	getCombinedPendingState: function() {
		var self = this;
		var combined;

		this.ensurePendingState();
		combined = this.makeEmptyPendingState();

		[ this.pendingSaved, this.pendingLocal ].forEach(function(source) {
			Object.keys(source.rename || {}).forEach(function(key) {
				combined.rename[key] = Object.assign({}, source.rename[key]);
				delete combined.delete[key];
			});
			Object.keys(source.delete || {}).forEach(function(key) {
				combined.delete[key] = Object.assign({}, source.delete[key]);
				delete combined.rename[key];
			});
			Object.keys(source.priority || {}).forEach(function(key) {
				combined.priority[key] = Object.assign({}, source.priority[key]);
			});
			Object.keys(source.route || {}).forEach(function(key) {
				combined.route[key] = Object.assign({}, source.route[key]);
			});
		});

		return combined;
	},

	promoteLocalPendingToSaved: function() {
		var self = this;

		this.ensurePendingState();

		Object.keys(this.pendingLocal.rename).forEach(function(key) {
			self.pendingSaved.rename[key] = Object.assign({}, self.pendingLocal.rename[key]);
			delete self.pendingSaved.delete[key];
		});
		Object.keys(this.pendingLocal.delete).forEach(function(key) {
			self.pendingSaved.delete[key] = Object.assign({}, self.pendingLocal.delete[key]);
			delete self.pendingSaved.rename[key];
		});
		Object.keys(this.pendingLocal.priority).forEach(function(key) {
			self.pendingSaved.priority[key] = Object.assign({}, self.pendingLocal.priority[key]);
		});
		Object.keys(this.pendingLocal.route).forEach(function(key) {
			self.pendingSaved.route[key] = Object.assign({}, self.pendingLocal.route[key]);
		});

		this.pendingLocal = this.makeEmptyPendingState();
	},

	clearLocalPending: function() {
		this.ensurePendingState();
		this.pendingLocal = this.makeEmptyPendingState();
	},

	normalizeActiveTab: function(tab) {
		tab = String(tab || '').replace(/^#/, '').trim().toLowerCase();

		if (tab === 'mesh' || tab === 'repeater' || tab === 'repeaters')
			return 'repeaters';

		return 'devices';
	},

	readActiveTabPreference: function() {
		var hash = '';
		var stored = '';

		try {
			hash = String(window.location.hash || '').replace(/^#/, '');
		}
		catch (e) {}

		if (hash === 'repeaters' || hash === 'devices' || hash === 'mesh')
			return this.normalizeActiveTab(hash);

		try {
			stored = window.localStorage ? window.localStorage.getItem(ACTIVE_TAB_STORAGE_KEY) : '';
		}
		catch (e) {}

		return this.normalizeActiveTab(stored);
	},

	storeActiveTabPreference: function(tab) {
		var activeTab = this.normalizeActiveTab(tab);
		var hash = activeTab === 'repeaters' ? '#repeaters' : '#devices';

		this.currentActiveTab = activeTab;

		try {
			if (window.localStorage)
				window.localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, activeTab);
		}
		catch (e) {}

		try {
			if (window.history && window.history.replaceState)
				window.history.replaceState(null, document.title, window.location.pathname + window.location.search + hash);
			else
				window.location.hash = hash;
		}
		catch (e) {}

		return activeTab;
	},

	syncActiveTabPreferenceFromDom: function() {
		var meshWrap = this.meshInnerWrap && this.meshInnerWrap.parentNode;

		if (meshWrap && meshWrap.style.display !== 'none')
			return this.storeActiveTabPreference('repeaters');

		return this.storeActiveTabPreference('devices');
	},

	clearSavedPending: function() {
		this.ensurePendingState();
		this.pendingSaved = this.makeEmptyPendingState();
	},

	repeaterPasswordSignature: function(node) {
		var password = String(node && node.password || '');

		if (node && node.passwordEdited)
			return 'value:' + password;

		return node && node.passwordSet ? ('keep:' + (+node.passwordLength || 0)) : 'none';
	},

	repeaterConfigRows: function(nodes) {
		var self = this;

		return this.deduplicateRepeaterNodes(nodes || []).map(function(node) {
			var key = canonicalizeMac(node && (node.meshKey || node.meshMac));
			var meshMac = String(node && node.meshMac || key || '').trim().toLowerCase();

			if (!key && meshMac)
				key = canonicalizeMac(meshMac);

			if (!key)
				return null;

			return {
				key: key,
				meshMac: meshMac || key,
				ip: String(node && node.ip || '').trim(),
				name: String(node && node.name || '').trim(),
				username: String(node && node.username || '').trim(),
				password: self.repeaterPasswordSignature(node),
				api: String(node && node.api || '').trim(),
				scheme: String(node && node.scheme || '').trim()
			};
		}).filter(function(row) {
			return !!row;
		}).sort(function(a, b) {
			return String(a.key).localeCompare(String(b.key)) || String(a.ip).localeCompare(String(b.ip));
		});
	},

	makeRepeaterConfigSignature: function(nodes) {
		return JSON.stringify(this.repeaterConfigRows(nodes || []));
	},

	setSavedRepeaterBaseline: function(nodes) {
		this.savedRepeaterSnapshot = this.makeRepeaterConfigSignature(nodes || []);
		this.lastSavedRepeaterNodes = (nodes || []).map(this.cloneRepeaterNode);
	},

	hasRepeaterConfigChanged: function() {
		if (this.savedRepeaterSnapshot == null)
			return this.hasRepeaterDraftRows();

		return this.makeRepeaterConfigSignature(this.currentMeshNodes || []) !== this.savedRepeaterSnapshot;
	},

	isRepeaterEditorActive: function(meshInnerWrap) {
		var root = meshInnerWrap || this.meshInnerWrap;
		var active = document.activeElement;
		var tag;

		if (!root || !active || !root.contains(active))
			return false;

		tag = String(active.tagName || '').toUpperCase();
		return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || !!active.isContentEditable;
	},

	hasRepeaterDraftRows: function() {
		return (this.currentMeshNodes || []).some(function(node) {
			return !!(node && node.repeaterDraft);
		});
	},

	shouldDeferRepeaterTableRefresh: function(meshInnerWrap) {
		return this.isRepeaterEditorActive(meshInnerWrap) || this.hasRepeaterDraftRows();
	},

	renderRepeaterTableFromState: function(meshInnerWrap, options) {
		var force = !!(options && options.force);

		if (!meshInnerWrap)
			return false;

		if (!force && this.shouldDeferRepeaterTableRefresh(meshInnerWrap)) {
			if (!this.repeaterRefreshDeferred)
				this.recordDebugEvent('INFO', 'mesh', 'repeater table refresh deferred while editing');
			this.repeaterRefreshDeferred = true;
			return false;
		}

		this.repeaterRefreshDeferred = false;
		dom.content(meshInnerWrap, [ this.renderMeshNodesTable(this.currentMeshNodes || []) ]);
		return true;
	},

	renderCurrentState: function(infoText) {
		if (this.deviceWrap)
			dom.content(this.deviceWrap, [ this.renderTable(this.currentRows || []) ]);
		if (this.meshInnerWrap)
			this.renderRepeaterTableFromState(this.meshInnerWrap, { force: true });
		if (this.infoWrap && infoText)
			dom.content(this.infoWrap, [ this.renderInfoText(infoText) ]);
	},

	makeRepeaterDraftId: function() {
		return 'draft-' + String(Date.now()) + '-' + String(Math.random()).slice(2);
	},

	markRepeaterDraft: function(node) {
		if (!node)
			return node;

		node.repeaterDraft = true;
		if (!node.draftId)
			node.draftId = this.makeRepeaterDraftId();

		return node;
	},

	resetRepeaterCredentialState: function(node) {
		if (!node)
			return;

		node.authOk = false;
		node.authError = '';
		node.clientCount = 0;
		node.credentialsStatus = '';
		node.credentialsOk = false;
		node.credentialsError = '';
		node.vendor = '';
		node.model = '';
		node.firmwareFamily = '';
		node.driverStatus = '';
		node.topologyStatus = '';
		node.dataTrust = '';
		node.dataWarning = '';
		node.dataSource = '';
		node.capabilities = normalizeProbeCapabilities(null);
	},

	syncRepeaterEditorValuesFromDom: function() {
		var self = this;
		var nodes = this.currentMeshNodes || [];
		var candidates = null;
		var byValue = Object.create(null);
		var repeaterRows;

		if (!this.meshInnerWrap || !nodes.length)
			return;

		nodes.forEach(function(node, idx) {
			var key = canonicalizeMac(node && (node.meshKey || node.meshMac));
			var value = self.repeaterCandidateValue(String(node && node.ip || '').trim(), key);

			if (value)
				byValue[value] = { node: node, idx: idx };
		});

		repeaterRows = Array.prototype.filter.call(this.meshInnerWrap.querySelectorAll('tr'), function(row) {
			var select = row.querySelector('select');

			return !!(select && Array.prototype.some.call(select.options || [], function(option) {
				return String(option.text || '').indexOf('| IP: ') >= 0;
			}));
		});

		repeaterRows.forEach(function(row, idx) {
			var select = row.querySelector('select');
			var loginInput = row.querySelector('input[type="text"]');
			var passwordInput = row.querySelector('input[type="password"]');
			var selectedValue = select ? String(select.value || '') : '';
			var found = selectedValue ? byValue[selectedValue] : null;
			var node = found ? found.node : nodes[idx];
			var key;
			var currentValue;
			var loginValue;
			var passwordValue;
			var maskedPassword;
			var candidate;

			if (!node)
				return;

			key = canonicalizeMac(node.meshKey || node.meshMac);
			currentValue = self.repeaterCandidateValue(String(node.ip || '').trim(), key);
			if (selectedValue && selectedValue !== currentValue) {
				candidates = candidates || self.buildRepeaterCandidates();
				candidate = candidates.filter(function(item) {
					return item.value === selectedValue;
				})[0] || null;

				if (candidate)
					self.applyRepeaterCandidate(node, candidate);
			}

			if (loginInput) {
				loginValue = String(loginInput.value || '');
				if (String(node.username || '') !== loginValue) {
					self.markRepeaterDraft(node);
					node.username = loginValue;
					self.resetRepeaterCredentialState(node);
				}
			}

			if (passwordInput) {
				passwordValue = String(passwordInput.value || '');
				maskedPassword = node.passwordSet && !node.passwordEdited
					? passwordMask((+node.passwordLength || 0) || 8)
					: '';

				if (maskedPassword && passwordValue === maskedPassword)
					return;

				if (!node.passwordEdited && !node.passwordSet && !passwordValue)
					return;

				if (!node.passwordEdited || String(node.password || '') !== passwordValue) {
					self.markRepeaterDraft(node);
					node.passwordEdited = true;
					node.password = passwordValue;
					node.passwordSet = !!passwordValue;
					node.passwordLength = passwordValue.length;
					self.resetRepeaterCredentialState(node);
				}
			}
		});
	},

	clearRepeaterDraftFlags: function() {
		(this.currentMeshNodes || []).forEach(function(node) {
			if (!node)
				return;

			if (node.passwordEdited) {
				node.passwordLength = String(node.password || '').length;
				node.passwordSet = node.passwordLength > 0;
			}
			node.password = '';
			node.repeaterDraft = false;
			node.passwordEdited = false;
		});
	},

	cloneRepeaterNode: function(node) {
		var out = {};

		Object.keys(node || {}).forEach(function(key) {
			out[key] = node[key];
		});

		return out;
	},

	deduplicateRepeaterNodes: function(nodes) {
		var self = this;
		var out = [];
		var byKey = Object.create(null);

		(nodes || []).forEach(function(node) {
			var key = canonicalizeMac(node && (node.meshKey || node.meshMac));
			var clone;
			var existing;

			if (!node)
				return;

			if (!key)
				return;

			clone = self.cloneRepeaterNode(node);
			existing = byKey[key];

			if (existing) {
				self.copyRepeaterDraftFields(existing, clone);
				return;
			}

			out.push(clone);
			byKey[key] = clone;
		});

		return out;
	},

	copyRepeaterDraftFields: function(target, draft) {
		[
			'meshKey',
			'meshMac',
			'ip',
			'name',
			'username',
			'password',
			'passwordSet',
			'passwordLength',
			'passwordEdited',
			'authOk',
			'authError',
			'clientCount',
			'credentialsStatus',
			'credentialsOk',
			'credentialsError',
			'api',
			'scheme',
			'vendor',
			'model',
			'firmwareFamily',
			'driverStatus',
			'topologyStatus',
			'dataTrust',
			'dataWarning',
			'dataSource',
			'capabilities',
			'manual',
			'repeaterDraft',
			'draftId'
		].forEach(function(key) {
			target[key] = draft[key];
		});

		return target;
	},

	mergeRepeaterDraftNodes: function(freshNodes) {
		var self = this;
		var removedKeys = this.removedRepeaterKeys || Object.create(null);
		var out = [];
		var byKey = Object.create(null);
		var byDraftId = Object.create(null);

		(freshNodes || []).forEach(function(node) {
			var key = canonicalizeMac(node && (node.meshKey || node.meshMac));

			if (key && removedKeys[key])
				return;

			out.push(self.cloneRepeaterNode(node));
		});

		out.forEach(function(node) {
			var key = canonicalizeMac(node && (node.meshKey || node.meshMac));

			if (key)
				byKey[key] = node;
			if (node && node.draftId)
				byDraftId[node.draftId] = node;
		});

		(this.currentMeshNodes || []).forEach(function(draft) {
			var key;
			var existing;
			var clone;

			if (!draft || !draft.repeaterDraft)
				return;

			key = canonicalizeMac(draft.meshKey || draft.meshMac);
			existing = (key && byKey[key]) || (draft.draftId && byDraftId[draft.draftId]) || null;

			if (existing) {
				self.copyRepeaterDraftFields(existing, draft);
				return;
			}

			clone = self.cloneRepeaterNode(draft);
			out.push(clone);
			if (key)
				byKey[key] = clone;
			if (clone.draftId)
				byDraftId[clone.draftId] = clone;
		});

		return out;
	},

	upsertCurrentStaticHost: function(row, name, ip) {
		var targetIp = String(row && row.ip || '').trim();
		var targetSavedIp = String(row && row.savedIp || '').trim();
		var targetCanon = canonicalizeMac(row && row.mac);
		var list = Array.isArray(this.currentStaticHosts) ? this.currentStaticHosts.slice() : [];
		var next = {
			ip: String(ip || '').trim(),
			mac: String(row && row.mac || '').trim().toLowerCase(),
			name: normalizeHostname(name),
			saved: true
		};

		list = list.filter(function(item) {
			var itemCanon = canonicalizeMac(item && item.mac);
			var itemIp = String(item && item.ip || '').trim();
			return !((targetCanon && itemCanon === targetCanon) || (targetSavedIp && itemIp === targetSavedIp) || (targetIp && itemIp === targetIp));
		});

		if (next.ip && next.mac)
			list.push(next);

		this.currentStaticHosts = list;
	},

	removeCurrentStaticHost: function(row) {
		var targetIp = String(row && row.ip || '').trim();
		var targetSavedIp = String(row && row.savedIp || '').trim();
		var targetCanon = canonicalizeMac(row && row.mac);
		var list = Array.isArray(this.currentStaticHosts) ? this.currentStaticHosts.slice() : [];

		this.currentStaticHosts = list.filter(function(item) {
			var itemCanon = canonicalizeMac(item && item.mac);
			var itemIp = String(item && item.ip || '').trim();
			return !((targetCanon && itemCanon === targetCanon) || (targetSavedIp && itemIp === targetSavedIp) || (targetIp && itemIp === targetIp));
		});
	},

	validateRegistrationForm: function(row, nextName, nextIp) {
		var nameMessage = hostNameValidationMessage(nextName);
		var targetCanon = canonicalizeMac(row && row.mac);
		var targetIp = String(row && row.ip || '').trim();
		var targetSavedIp = String(row && row.savedIp || '').trim();
		var selfAddresses = String(this.currentSelfIp || '').trim();
		var staticHosts = Array.isArray(this.currentStaticHosts) ? this.currentStaticHosts : [];
		var conflict = null;

		if (nameMessage)
			return nameMessage;

		nextIp = String(nextIp || '').trim();
		if (!nextIp)
			return 'IPv4-адрес не должен быть пустым.';
		if (!isValidIpv4Address(nextIp))
			return 'Укажите корректный IPv4-адрес.';
		if (isLocalRouterAddress(nextIp, selfAddresses))
			return 'Нельзя закрепить IP-адрес самого роутера.';

		staticHosts.some(function(item) {
			var itemCanon = canonicalizeMac(item && item.mac);
			var itemIp = String(item && item.ip || '').trim();

			if (itemIp !== nextIp)
				return false;
			if ((targetCanon && itemCanon === targetCanon) || (targetSavedIp && itemIp === targetSavedIp) || (targetIp && itemIp === targetIp))
				return false;

			conflict = item;
			return true;
		});

		if (conflict)
			return 'Этот IPv4 уже закреплён за устройством ' + (normalizeHostname(conflict.name) || formatMacDisplay(conflict.mac) || nextIp) + '.';

		return '';
	},

	applyLocalDeleteState: function(row) {
		var targetIp = String(row && row.ip || '').trim();
		var targetCanon = canonicalizeMac(row && row.mac);

		(this.currentRows || []).forEach(function(item) {
			var itemCanon = canonicalizeMac(item && item.mac);

			if ((targetIp && String(item && item.ip || '').trim() === targetIp) || (targetCanon && itemCanon === targetCanon)) {
				item.savedName = '';
				item.savedIp = '';
				item.isSavedDevice = false;
				item.name = displayNameOrDefault(chooseName(item));
			}

			if (targetIp && String(item && item.meshNodeIp || '').trim() === targetIp)
				item.wifiBridgeName = displayNameOrDefault(chooseName(row));
		});

		(this.currentMeshNodes || []).forEach(function(node) {
			var nodeCanon = canonicalizeMac(node && node.meshMac);

			if ((targetIp && String(node && node.ip || '').trim() === targetIp) || (targetCanon && nodeCanon === targetCanon))
				node.name = displayNameOrDefault(chooseName(node));
		});

		this.removeCurrentStaticHost(row);

		this.renderCurrentState();
	},

	recordPendingRename: function(row, nextName, nextIp) {
		var key;

		this.ensurePendingState();
		key = this.makeRowKey(row);
		if (!key)
			return;

		this.pendingLocal.rename[key] = {
			matchIp: String(row && row.ip || '').trim(),
			ip: String(nextIp || row && row.savedIp || row && row.ip || '').trim(),
			mac: String(row && row.mac || '').trim().toLowerCase(),
			name: String(nextName || '').trim()
		};
		delete this.pendingLocal.delete[key];
	},

	recordPendingDelete: function(row) {
		var key;

		this.ensurePendingState();
		key = this.makeRowKey(row);
		if (!key)
			return;

		this.pendingLocal.delete[key] = {
			ip: String(row && row.ip || '').trim(),
			mac: String(row && row.mac || '').trim().toLowerCase()
		};
		delete this.pendingLocal.rename[key];
	},

	recordPendingPriority: function(row, priorityLevel) {
		var key;

		this.ensurePendingState();
		key = this.makeRowKey(row);
		if (!key)
			return;

		this.pendingLocal.priority[key] = {
			ip: String(row && row.ip || '').trim(),
			mac: String(row && row.mac || '').trim().toLowerCase(),
			linkType: row && row.isTailnetPeer ? 'tailscale' : String(row && row.linkType || '').trim(),
			priorityLevel: String(priorityLevel || 'standard'),
			name: normalizeHostname((row && row.name) || '')
		};
	},

	recordPendingRoute: function(row, section, active) {
		var key;

		this.ensurePendingState();
		key = this.makeRouteKey(row && row.ip, section);
		if (!key)
			return;

		this.pendingLocal.route[key] = {
			ip: String(row && row.ip || '').trim(),
			section: String(section || '').trim(),
			active: !!active
		};
	},

	applyPendingOverlay: function(nextState) {
		var pending = this.getCombinedPendingState();
		var rowByKey = Object.create(null);
		var rowByIp = Object.create(null);
		var sectionByName = Object.create(null);
		var self = this;

		nextState = nextState || {};
		nextState.rows = nextState.rows || [];
		nextState.meshNodes = nextState.meshNodes || [];
		nextState.routeState = nextState.routeState || { sections: [] };

		nextState.rows.forEach(function(row) {
			var key = self.makeRowKey(row);
			if (key)
				rowByKey[key] = row;
			if (row && row.ip)
				rowByIp[String(row.ip)] = row;
		});

		(nextState.routeState.sections || []).forEach(function(section) {
			sectionByName[String(section && section.name || '')] = section;
		});

		Object.keys(pending.delete).forEach(function(key) {
			var item = rowByKey[key];

			if (!item)
				return;

			item.savedName = '';
			item.savedIp = '';
			item.isSavedDevice = false;
			item.name = displayNameOrDefault(chooseName(item));
		});

		Object.keys(pending.rename).forEach(function(key) {
			var op = pending.rename[key];
			var item = rowByKey[key];
			var ip = String(op && op.ip || '').trim();
			var canon = canonicalizeMac(op && op.mac);
			var normalized = displayNameOrDefault(op && op.name);

			if (item) {
				item.savedName = String(op && op.name || '').trim();
				item.savedIp = String(op && op.ip || '').trim();
				item.isSavedDevice = true;
				item.name = normalized;
			}

			(nextState.rows || []).forEach(function(row) {
				var rowCanon = canonicalizeMac(row && row.mac);
				if ((ip && String(row && row.meshNodeIp || '').trim() === ip) || (canon && rowCanon === canon && row !== item))
					row.wifiBridgeName = normalized;
			});

			(nextState.meshNodes || []).forEach(function(node) {
				var nodeCanon = canonicalizeMac(node && node.meshMac);
				if ((ip && String(node && node.ip || '').trim() === ip) || (canon && nodeCanon === canon))
					node.name = normalized;
			});
		});

		Object.keys(pending.priority).forEach(function(key) {
			var op = pending.priority[key];
			var item = rowByKey[key];
			if (item)
				item.priorityLevel = String(op && op.priorityLevel || 'standard');
		});

		Object.keys(pending.route).forEach(function(key) {
			var op = pending.route[key];
			var item = rowByIp[String(op && op.ip || '').trim()];
			var section = sectionByName[String(op && op.section || '').trim()];
			var list;

			if (section) {
				list = Array.isArray(section.fullyRoutedIps) ? section.fullyRoutedIps.slice() : [];
				if (op.active && list.indexOf(op.ip) === -1)
					list.push(op.ip);
				if (!op.active)
					list = list.filter(function(value) { return value !== op.ip; });
				section.fullyRoutedIps = list;
			}

			if (item) {
				list = Array.isArray(item.routeTargets) ? item.routeTargets.slice() : [];
				if (op.active && list.indexOf(op.section) === -1)
					list.push(op.section);
				if (!op.active)
					list = list.filter(function(value) { return value !== op.section; });
				item.routeTargets = list;
			}
		});

		return nextState;
	},

	ensureConfigsLoaded: function(includeZeroBlock) {
		var loads = [
			L.resolveDefault(uci.load('dhcp'), null),
			L.resolveDefault(uci.load('network_devices'), null)
		];

		if (includeZeroBlock)
			loads.push(L.resolveDefault(uci.load('zeroblock'), null));

		return Promise.all(loads);
	},

	findDhcpHostSection: function(ip, mac) {
		var canon = canonicalizeMac(mac);
		var sections = uci.sections('dhcp', 'host');

		for (var i = 0; i < sections.length; i++) {
			var section = sections[i];
			var sectionMacs = L.toArray(section.mac).map(function(value) {
				return String(value || '').trim().toLowerCase();
			});
			var matchesIp = ip && String(section.ip || '').trim() === ip;
			var matchesMac = mac && sectionMacs.indexOf(String(mac || '').trim().toLowerCase()) !== -1;
			var matchesCanon = canon && sectionMacs.some(function(value) {
				return canonicalizeMac(value) === canon;
			});

			if (matchesIp || matchesMac || matchesCanon)
				return section['.name'];
		}

		return null;
	},

	ensureDhcpHostSection: function(ip, mac) {
		return this.findDhcpHostSection(ip, mac) || uci.add('dhcp', 'host');
	},

	findHintSection: function(ip, mac) {
		var canon = canonicalizeMac(mac);
		var sections = uci.sections('network_devices', 'device_hint');

		for (var i = 0; i < sections.length; i++) {
			var section = sections[i];
			var sectionMac = String(section.mac || '').trim().toLowerCase();
			if ((ip && String(section.ip || '').trim() === ip) || (mac && sectionMac === String(mac || '').trim().toLowerCase()) || (canon && canonicalizeMac(sectionMac) === canon))
				return section['.name'];
		}

		return null;
	},

	ensureHintSection: function(ip, mac) {
		return this.findHintSection(ip, mac) || uci.add('network_devices', 'device_hint');
	},

	findRepeaterSection: function(node, usedSections) {
		var key = canonicalizeMac(node && node.key);
		var meshMac = canonicalizeMac(node && node.meshMac);
		var ip = String(node && node.ip || '').trim();
		var sections = uci.sections('network_devices', 'mesh_node');
		var fallback = null;

		for (var i = 0; i < sections.length; i++) {
			var section = sections[i];
			var sid = section['.name'];
			var sectionKey = canonicalizeMac(section.key || section.mesh_mac);
			var sectionMac = canonicalizeMac(section.mesh_mac || section.key);
			var sectionIp = String(section.ip || '').trim();

			if (usedSections && usedSections[sid])
				continue;

			if (key && sectionKey === key)
				return sid;
			if (meshMac && sectionMac === meshMac)
				return sid;
			if (!fallback && ip && sectionIp === ip)
				fallback = sid;
		}

		return fallback;
	},

	findIgnoredRepeaterSection: function(node, usedSections) {
		var key = canonicalizeMac(node && (node.key || node.meshKey));
		var meshMac = canonicalizeMac(node && (node.meshMac || node.mesh_mac || node.mac));
		var ip = String(node && node.ip || '').trim();
		var sections = uci.sections('network_devices', 'mesh_node_ignore');
		var fallback = null;

		for (var i = 0; i < sections.length; i++) {
			var section = sections[i];
			var sid = section['.name'];
			var sectionKey = canonicalizeMac(section.key || section.mesh_mac);
			var sectionMac = canonicalizeMac(section.mesh_mac || section.key);
			var sectionIp = String(section.ip || '').trim();

			if (usedSections && usedSections[sid])
				continue;

			if (key && sectionKey === key)
				return sid;
			if (meshMac && sectionMac === meshMac)
				return sid;
			if (!fallback && ip && sectionIp === ip)
				fallback = sid;
		}

		return fallback;
	},

	setUciStringOrUnset: function(config, sid, option, value) {
		value = String(value || '').trim();

		if (value)
			uci.set(config, sid, option, value);
		else
			uci.unset(config, sid, option);
	},

	collectRepeaterCredentialOps: function() {
		var activeKeys = Object.create(null);
		var ops = [];

		this.deduplicateRepeaterNodes(this.currentMeshNodes || []).forEach(function(node) {
			var key = canonicalizeMac(node && (node.meshKey || node.meshMac));
			var meshMac = String(node && node.meshMac || key || '').trim().toLowerCase();
			var ip = String(node && node.ip || '').trim();
			var password;

			if (key)
				activeKeys[key] = true;
			if (!node || !node.passwordEdited || (!key && !meshMac && !ip))
				return;

			password = String(node.password || '');
			ops.push({
				action: password ? 'set' : 'clear',
				key: key,
				meshMac: meshMac,
				ip: ip,
				password: password
			});
		});

		Object.keys(this.removedRepeaterKeys || {}).forEach(function(itemKey) {
			var item = this.removedRepeaterKeys[itemKey] || {};
			var key = canonicalizeMac(item.key || itemKey);
			var meshMac = String(item.meshMac || item.mesh_mac || item.mac || item.key || itemKey || '').trim().toLowerCase();
			var ip = String(item.ip || '').trim();

			if ((key && activeKeys[key]) || (!key && !meshMac && !ip))
				return;

			ops.push({
				action: 'clear',
				key: key,
				meshMac: meshMac,
				ip: ip,
				password: ''
			});
		}, this);

		return ops;
	},

	applyRepeaterCredentialOps: function(ops) {
		return (ops || []).reduce(function(chain, op) {
			return chain.then(function() {
				var params = [
					String(op.action || 'clear'),
					String(op.key || ''),
					String(op.meshMac || ''),
					String(op.ip || '')
				];

				if (op.action === 'set')
					params.push(String(op.password || ''));

				return callExec(CREDENTIALS_HELPER_PATH, params).then(function(result) {
					var parsed = parseJsonSafe(execStdout(result));

					if (!parsed || parsed.ok !== true)
						throw new Error('repeater_credentials_' + String(parsed && parsed.error || 'save_failed'));
				});
			});
		}, Promise.resolve());
	},

	stageRepeaterChangesToUci: function() {
		var self = this;
		var rows = this.repeaterConfigRows(this.currentMeshNodes || []);
		var usedSections = Object.create(null);
		var usedIgnoredSections = Object.create(null);
		var activeRepeaterKeys = Object.create(null);
		var activeRepeaterIps = Object.create(null);
		var credentialRevision = String(Date.now());
		var existingSections = uci.sections('network_devices', 'mesh_node').map(function(section) {
			return section['.name'];
		});

		rows.forEach(function(row) {
			var sid = self.findRepeaterSection(row, usedSections) || uci.add('network_devices', 'mesh_node');
			var passwordValue = String(row.password || '');

			usedSections[sid] = true;
			if (row.key)
				activeRepeaterKeys[row.key] = true;
			if (row.ip)
				activeRepeaterIps[row.ip] = true;
			uci.set('network_devices', sid, 'key', row.key);
			uci.set('network_devices', sid, 'mesh_mac', row.meshMac || row.key);
			self.setUciStringOrUnset('network_devices', sid, 'ip', row.ip);
			self.setUciStringOrUnset('network_devices', sid, 'name', row.name);
			self.setUciStringOrUnset('network_devices', sid, 'username', row.username);
			self.setUciStringOrUnset('network_devices', sid, 'api', row.api);
			self.setUciStringOrUnset('network_devices', sid, 'scheme', row.scheme);
			uci.unset('network_devices', sid, 'password');

			if (passwordValue.indexOf('value:') === 0) {
				passwordValue = passwordValue.slice(6);
				uci.set('network_devices', sid, 'credential_present', passwordValue ? '1' : '0');
				uci.set('network_devices', sid, 'credential_length', String(passwordValue.length));
				uci.set('network_devices', sid, 'credential_revision', credentialRevision);
			}
		});

		existingSections.forEach(function(sid) {
			if (!usedSections[sid])
				uci.remove('network_devices', sid);
		});

		uci.sections('network_devices', 'mesh_node_ignore').forEach(function(section) {
			var sectionKey = canonicalizeMac(section.key || section.mesh_mac);
			var sectionIp = String(section.ip || '').trim();

			if ((sectionKey && activeRepeaterKeys[sectionKey]) || (sectionIp && activeRepeaterIps[sectionIp]))
				uci.remove('network_devices', section['.name']);
		});

		Object.keys(this.removedRepeaterKeys || {}).forEach(function(key) {
			var item = self.removedRepeaterKeys[key] || {};
			var row = {
				key: canonicalizeMac(item.key || key),
				meshMac: String(item.meshMac || item.mesh_mac || item.mac || item.key || key || '').trim().toLowerCase(),
				ip: String(item.ip || '').trim(),
				name: String(item.name || '').trim()
			};
			var sid;

			if (!row.key && !row.ip)
				return;
			if ((row.key && activeRepeaterKeys[row.key]) || (row.ip && activeRepeaterIps[row.ip]))
				return;

			sid = self.findIgnoredRepeaterSection(row, usedIgnoredSections) || uci.add('network_devices', 'mesh_node_ignore');
			usedIgnoredSections[sid] = true;
			if (row.key)
				uci.set('network_devices', sid, 'key', row.key);
			else
				uci.unset('network_devices', sid, 'key');
			self.setUciStringOrUnset('network_devices', sid, 'mesh_mac', row.meshMac || row.key);
			self.setUciStringOrUnset('network_devices', sid, 'ip', row.ip);
			self.setUciStringOrUnset('network_devices', sid, 'name', row.name);
		});
	},

	stagePendingChangesToUci: function(state) {
		var self = this;
		var routeBySection = Object.create(null);

		Object.keys(state.delete).forEach(function(key) {
			var op = state.delete[key];
			var sid = self.findDhcpHostSection(op.ip, op.mac);
			if (sid)
				uci.remove('dhcp', sid);
		});

		Object.keys(state.rename).forEach(function(key) {
			var op = state.rename[key];
			var sid = self.findDhcpHostSection(op.matchIp || op.ip, op.mac) || self.ensureDhcpHostSection(op.ip, op.mac);

			uci.set('dhcp', sid, 'ip', op.ip);
			uci.set('dhcp', sid, 'mac', [ String(op.mac || '').toUpperCase() ]);
			uci.set('dhcp', sid, 'name', op.name);
			uci.set('dhcp', sid, 'dns', '1');
		});

		Object.keys(state.priority).forEach(function(key) {
			var op = state.priority[key];
			var sid = self.ensureHintSection(op.ip, op.mac);
			var section;
			var tailnetPriority = String(op.linkType || '') === 'tailscale' || isTailnetAddress(op.ip);

			uci.set('network_devices', sid, 'ip', op.ip);
			if (op.mac)
				uci.set('network_devices', sid, 'mac', String(op.mac || '').toLowerCase());
			else
				uci.unset('network_devices', sid, 'mac');

			if (tailnetPriority)
				uci.set('network_devices', sid, 'link_type', 'tailscale');

			if (op.priorityLevel === 'standard')
				uci.unset('network_devices', sid, 'priority_level');
			else
				uci.set('network_devices', sid, 'priority_level', op.priorityLevel);

			section = uci.sections('network_devices', 'device_hint').filter(function(item) {
				return item['.name'] === sid;
			})[0];
			if (section && !section.link_type && !section.via_label && !section.mesh_node_ip && op.priorityLevel === 'standard')
				uci.remove('network_devices', sid);

			if (op.priorityLevel !== 'standard' && op.mac) {
				sid = self.ensureDhcpHostSection(op.ip, op.mac);
				uci.set('dhcp', sid, 'ip', op.ip);
				uci.set('dhcp', sid, 'mac', [ String(op.mac || '').toUpperCase() ]);
				if (isValidHostLabel(op.name || '')) {
					uci.set('dhcp', sid, 'name', op.name);
					uci.set('dhcp', sid, 'dns', '1');
				}
			}
		});

		Object.keys(state.route).forEach(function(key) {
			var op = state.route[key];
			if (!routeBySection[op.section])
				routeBySection[op.section] = Object.create(null);
			routeBySection[op.section][op.ip] = !!op.active;
		});

		Object.keys(routeBySection).forEach(function(sectionName) {
			var section = uci.sections('zeroblock').filter(function(item) {
				return item['.name'] === sectionName;
			})[0];
			var ips;

			if (!section)
				return;

			ips = L.toArray(section.fully_routed_ips).map(function(value) {
				return String(value || '').trim();
			}).filter(function(value) {
				return !!value;
			});

			Object.keys(routeBySection[sectionName]).forEach(function(ip) {
				var active = routeBySection[sectionName][ip];
				if (active && ips.indexOf(ip) === -1)
					ips.push(ip);
				if (!active)
					ips = ips.filter(function(value) { return value !== ip; });
			});

			uci.set('zeroblock', sectionName, 'fully_routed_ips', ips.length ? ips : null);
		});

		if (this.hasRepeaterConfigChanged())
			this.stageRepeaterChangesToUci();
	},

	handleReset: function() {
		var self = this;

		if (!this.hasLocalPendingChanges()) {
			dom.content(this.infoWrap, [ this.renderInfoText('Локальных изменений для сброса нет.') ]);
			return Promise.resolve();
		}

		this.clearLocalPending();
		this.removedRepeaterKeys = Object.create(null);
		dom.content(this.infoWrap, [ this.renderInfoText('Локальные изменения сброшены, обновляются данные страницы...') ]);

		return this.refreshDataLite().then(function(freshData) {
			self.applyFreshState(
				freshData,
				'Локальные изменения сброшены.',
				self.deviceWrap,
				self.meshInnerWrap,
				self.infoWrap
			);
		});
	},

	handleSave: function() {
		var self = this;
		var pending;
		var hasRouteChanges;
		var hasRepeaterChanges;
		var credentialOps;
		var summary;

		this.ensurePendingState();
		if (!this.hasLocalPendingChanges()) {
			dom.content(this.infoWrap, [ this.renderInfoText('Новых изменений для сохранения нет.') ]);
			return Promise.resolve();
		}

		pending = this.pendingLocal;
		hasRouteChanges = this.hasPendingRouteChanges(pending);
		hasRepeaterChanges = this.hasRepeaterConfigChanged();
		credentialOps = hasRepeaterChanges ? this.collectRepeaterCredentialOps() : [];
		summary = 'delete=' + Object.keys(pending.delete || {}).length +
			', rename=' + Object.keys(pending.rename || {}).length +
			', priority=' + Object.keys(pending.priority || {}).length +
			', route=' + Object.keys(pending.route || {}).length +
			', repeaters=' + (hasRepeaterChanges ? '1' : '0');
		dom.content(this.infoWrap, [ this.renderInfoText('Сохраняются подготовленные изменения...') ]);

		this.recordDebugEvent('INFO', 'save', 'save started: ' + summary + (hasRouteChanges ? ', route_apply_pending=1' : ''));
		return this.ensureConfigsLoaded(hasRouteChanges).then(function() {
			self.stagePendingChangesToUci(pending);
			return uci.save();
		}).then(function() {
			return self.applyRepeaterCredentialOps(credentialOps);
		}).then(L.bind(ui.changes.init, ui.changes)).then(function() {
			self.promoteLocalPendingToSaved();
			if (hasRepeaterChanges) {
				self.clearRepeaterDraftFlags();
				self.setSavedRepeaterBaseline(self.currentMeshNodes || []);
			}
			self.recordDebugEvent('INFO', 'save', 'save completed: ' + summary);
			dom.content(self.infoWrap, [ self.renderInfoText(hasRouteChanges
				? 'Изменения сохранены. Примените их через Save & Apply. Маршрутизация ZeroBlock записывается в конфиг без немедленного runtime-перезапуска.'
				: 'Изменения сохранены. Примените их через Save & Apply.') ]);
		}).catch(function(err) {
			self.recordDebugEvent('ERROR', 'save', 'save failed: ' + String(err || 'unknown'));
			throw err;
		});
	},

	handleSaveApply: function(ev, mode) {
		var self = this;
		var hadRepeaterChanges;

		this.syncActiveTabPreferenceFromDom();
		this.syncRepeaterEditorValuesFromDom();
		hadRepeaterChanges = this.hasRepeaterConfigChanged();
		this.recordDebugEvent('INFO', 'save', 'save & apply requested, rollback=' + (mode === '0' ? '1' : '0'));
		return Promise.resolve(this.handleSave(ev)).then(function() {
			return ui.changes.apply(mode === '0');
		}).then(function() {
			if (!hadRepeaterChanges)
				return null;

			return L.resolveDefault(callExec(CREDENTIALS_HELPER_PATH, [ 'prune' ]), { stdout: '{"ok":false}' }).then(function() {
				return self.refreshMeshProbeState('Репитеры применены.');
			});
		});
	},

	refreshMeshProbeCache: function() {
		var self = this;
		var cachedProbe = this.currentMeshProbeOut || '{"probes":[]}';

		return L.resolveDefault(
			callExec(MESH_HELPER_PATH, [ 'probe' ]),
			this.makeExecResult(cachedProbe)
		).then(function(res) {
			var probeOut = execStdout(res);

			if (probeOut)
				self.currentMeshProbeOut = probeOut;

			return self.currentMeshProbeOut;
		});
	},

	refreshMeshProbeState: function(infoText) {
		var self = this;

		if (!this.meshInnerWrap)
			return Promise.resolve();

		return this.refreshMeshProbeCache().then(function() {
			return self.refreshDataLite();
		}).then(function(freshData) {
			self.applyFreshState(
				freshData,
				infoText == null ? null : infoText,
				self.deviceWrap,
				self.meshInnerWrap,
				self.infoWrap
			);
		}).catch(function(err) {
			self.recordDebugEvent('WARN', 'mesh', 'mesh probe refresh failed: ' + String(err || 'unknown'));
			throw err;
		});
	},

	applyFreshState: function(freshData, infoText, deviceWrap, meshInnerWrap, infoWrap) {
		var nextState = this.applyPendingOverlay(this.composeState(freshData, ''));
		var freshProbeData = parseMeshProbeData(freshData[10]);
		var freshMeshNodes;
		var hadRepeaterDraftRows = this.hasRepeaterDraftRows();
		var hadRepeaterChanges = this.hasRepeaterConfigChanged();

		this.currentMeshProbeOut = execStdout(freshData[10]);
		this.currentLuciCandidatesOut = execStdout(freshData[11]);
		this.currentAsicDiscoveryOut = execStdout(freshData[19]);
		if (+freshData.tailscaleFetchedAt > 0) {
			this.currentTailscaleStatusOut = execStdout(freshData[17]) || this.currentTailscaleStatusOut || '{}';
			this.tailscaleStatusFetchedAt = +freshData.tailscaleFetchedAt;
		}
		this.currentSelfIp = nextState.selfIp || this.currentSelfIp || '';
		this.currentRows = nextState.rows;
		this.currentStaticHosts = nextState.staticHosts || [];
		this.currentHistoryState = nextState.historyState;
		this.currentAccessState = nextState.accessState;
		freshMeshNodes = nextState.meshNodes.length ? nextState.meshNodes : fallbackMeshNodesFromRows(
			nextState.rows,
			buildMeshSavedMaps(freshProbeData, execStdout(freshData[13])),
			buildMeshProbeMaps(freshProbeData),
			execStdout(freshData[11])
		);
		this.currentMeshNodes = this.mergeRepeaterDraftNodes(freshMeshNodes);
		if (!hadRepeaterChanges && !hadRepeaterDraftRows)
			this.setSavedRepeaterBaseline(this.currentMeshNodes || []);
		this.currentRouteState = nextState.routeState;

		if (!(this.suspendTableRerenderUntil && Date.now() < this.suspendTableRerenderUntil))
			dom.content(deviceWrap, [ this.renderTable(this.currentRows || []) ]);
		this.renderRepeaterTableFromState(meshInnerWrap);

		if (infoText != null)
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

	execPriorityAction: function(row, priorityLevel) {
		return callExec(PRIORITY_HELPER_PATH, [
			'set',
			String((row && row.ip) || ''),
			String((row && row.mac) || '').toLowerCase(),
			String(priorityLevel || 'standard'),
			String(normalizeHostname((row && row.name) || '') || '')
		]).then(function(res) {
			var parsed = parseJsonSafe(execStdout(res));

			if (!parsed || parsed.ok !== true)
				throw new Error(parsed && parsed.error ? parsed.error : 'priority_update_failed');

			return parsed;
		});
	},

	refreshAccessControlState: function(infoText) {
		var self = this;

		return L.resolveDefault(callExec(ACCESS_CONTROL_HELPER_PATH, [ 'list' ]), { stdout: '{}' }).then(function(res) {
			var accessState = parseAccessControlData(res);

			self.currentAccessState = accessState;
			self.currentRows = applyAccessControlRows(self.currentRows || [], accessState);

			if (self.deviceWrap)
				dom.content(self.deviceWrap, [ self.renderTable(self.currentRows || []) ]);
			if (self.infoWrap && infoText != null)
				dom.content(self.infoWrap, [ self.renderInfoText(infoText) ]);
		});
	},

	parseAccessActionResult: function(res, fallbackError) {
		var parsed = parseJsonSafe(execStdout(res));

		if (!parsed || parsed.ok !== true)
			throw new Error(parsed && parsed.error ? parsed.error : fallbackError);

		return parsed;
	},

	saveAccessRule: function(payload, button) {
		var self = this;

		if (button) {
			button.disabled = true;
			button.classList.add('spinning');
		}

		return callExec(ACCESS_CONTROL_HELPER_PATH, [ 'save', encodeJsonBase64(payload) ]).then(function(res) {
			self.parseAccessActionResult(res, 'access_save_failed');
			self.recordDebugEvent('INFO', 'access', 'access rule saved for mac=' + String(payload && payload.src_mac || ''));
			return self.refreshAccessControlState('Правило контроля доступа сохранено.');
		}).catch(function(err) {
			ui.addNotification(null, E('p', String(err)));
			if (self.infoWrap)
				dom.content(self.infoWrap, [ self.renderInfoText('Не удалось сохранить правило контроля доступа.') ]);
		}).finally(function() {
			if (button) {
				button.disabled = false;
				button.classList.remove('spinning');
			}
		});
	},

	deleteAccessRule: function(section, button) {
		var self = this;

		if (button) {
			button.disabled = true;
			button.classList.add('spinning');
		}

		return callExec(ACCESS_CONTROL_HELPER_PATH, [ 'delete', String(section || '') ]).then(function(res) {
			self.parseAccessActionResult(res, 'access_delete_failed');
			self.recordDebugEvent('INFO', 'access', 'access rule deleted: section=' + String(section || ''));
			return self.refreshAccessControlState('Правило контроля доступа удалено.');
		}).catch(function(err) {
			ui.addNotification(null, E('p', String(err)));
			if (self.infoWrap)
				dom.content(self.infoWrap, [ self.renderInfoText('Не удалось удалить правило контроля доступа.') ]);
		}).finally(function() {
			if (button) {
				button.disabled = false;
				button.classList.remove('spinning');
			}
		});
	},

	ticketAccessRule: function(section, state, button) {
		var self = this;

		if (button) {
			button.disabled = true;
			button.classList.add('spinning');
		}

		return callExec(ACCESS_CONTROL_HELPER_PATH, [ 'ticket', String(section || ''), String(state || 'issue') ]).then(function(res) {
			self.parseAccessActionResult(res, 'access_ticket_failed');
			self.recordDebugEvent('INFO', 'access', 'access ticket changed: section=' + String(section || '') + ', state=' + String(state || ''));
			return self.refreshAccessControlState(state === 'cancel' ? 'Временный доступ отменён.' : 'Временный доступ выдан.');
		}).catch(function(err) {
			ui.addNotification(null, E('p', String(err)));
			if (self.infoWrap)
				dom.content(self.infoWrap, [ self.renderInfoText('Не удалось изменить временный доступ.') ]);
		}).finally(function() {
			if (button) {
				button.disabled = false;
				button.classList.remove('spinning');
			}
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

				self.recordPendingRoute(row, section.name, !active);
				row.routeTargets = (row.routeTargets || []).filter(function(value) {
					return value !== section.name;
				});
				if (!active)
					row.routeTargets.push(section.name);
				self.recordDebugEvent('INFO', 'route', 'route staged: ip=' + String(row.ip || '') + ', section=' + section.name + ', active=' + (!active ? '1' : '0'));
				ui.hideModal();
				self.renderCurrentState('Изменение маршрутизации подготовлено. Нажмите «Сохранить». Runtime ZeroBlock с этой страницы не перезапускается.');
				button.disabled = false;
				button.classList.remove('spinning');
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
		this.recordPendingRename(row, nextName);
		this.applyLocalRenameState(row, nextName);
		this.recordDebugEvent('INFO', 'rename', 'rename staged: ip=' + String((row && row.ip) || '') + ', mac=' + String((row && row.mac) || '') + ', name=' + nextName);
		dom.content(this.infoWrap, [ this.renderInfoText('Изменение имени подготовлено. Нажмите «Сохранить».') ]);
		button.disabled = false;
		button.classList.remove('spinning');
		return Promise.resolve();
	},

	openRegistrationDialog: function(row, button) {
		var self = this;
		var currentName = normalizeHostname(row && (row.savedName || row.name)) || '';
		var currentIp = String(row && (row.savedIp || row.ip) || '').trim();
		var title = row && row.isSavedDevice ? 'Изменить устройство' : 'Зарегистрировать устройство';
		var saveLabel = row && row.isSavedDevice ? 'Сохранить' : 'Зарегистрировать';
		var tailnetPeer = !!(row && row.isTailnetPeer);
		var nameInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'value': currentName,
			'style': 'width:100%;'
		});
		var ipInput = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'value': currentIp,
			'readonly': tailnetPeer ? 'readonly' : null,
			'style': 'width:100%;'
		});

		if (!isValidHostLabel(currentName))
			currentName = '';

		ui.showModal(title, [
			E('div', { 'style': 'display:flex; flex-direction:column; gap:12px; min-width:360px;' }, [
				E('label', { 'style': 'display:flex; flex-direction:column; gap:6px;' }, [
					E('span', 'Имя'),
					nameInput
				]),
				E('label', { 'style': 'display:flex; flex-direction:column; gap:6px;' }, [
					E('span', 'IPv4-адрес'),
					ipInput
				]),
				E('div', { 'style': 'color:#666; font-size:0.95em;' }, tailnetPeer
					? 'Имя Tailscale-устройства будет сохранено в менеджере устройств по tailnet IP.'
					: (row && row.isSavedDevice
						? 'Измените имя и закреплённый IPv4. Применение произойдёт после Save / Save & Apply.'
						: 'Устройство будет зарегистрировано в постоянной аренде. Применение произойдёт после Save / Save & Apply.'))
			]),
			E('div', { 'class': 'right', 'style': 'margin-top:14px; display:flex; gap:8px;' }, [
				E('button', {
					'class': 'btn cbi-button',
					'click': function(ev) {
						if (ev) {
							ev.preventDefault();
							ev.stopPropagation();
						}
						ui.hideModal();
					}
				}, 'Отмена'),
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': function(ev) {
						var nextName;
						var nextIp;
						var validationMessage;

						if (ev) {
							ev.preventDefault();
							ev.stopPropagation();
						}

						nextName = String(nameInput.value || '').trim();
						nextIp = String(ipInput.value || '').trim();
						validationMessage = self.validateRegistrationForm(row, nextName, nextIp);

						if (validationMessage) {
							ui.addNotification(null, E('p', validationMessage));
							return;
						}

						button.disabled = true;
						button.classList.add('spinning');
						self.recordPendingRename(row, nextName, nextIp);
						self.applyLocalRenameState(row, nextName, nextIp);
						self.recordDebugEvent('INFO', 'rename', 'registration staged: ip=' + nextIp + ', mac=' + String((row && row.mac) || '') + ', name=' + nextName);
						dom.content(self.infoWrap, [ self.renderInfoText((row && row.isSavedDevice)
							? 'Изменение регистрации подготовлено. Нажмите «Сохранить».'
							: 'Регистрация устройства подготовлена. Нажмите «Сохранить».') ]);
						button.disabled = false;
						button.classList.remove('spinning');
						ui.hideModal();
					}
				}, saveLabel)
			])
		]);

		window.setTimeout(function() {
			nameInput.focus();
			nameInput.select();
		}, 0);

		return Promise.resolve();
	},

	confirmDelete: function(row, button) {
		var self = this;
		var label = normalizeHostname(row && row.name) || (row && row.ip) || (row && row.mac) || 'устройство';

		if (!window.confirm('Удалить постоянную аренду и сохранённое имя для устройства "' + label + '"?'))
			return Promise.resolve();

		button.disabled = true;
		button.classList.add('spinning');
		this.recordPendingDelete(row);
		this.applyLocalDeleteState(row);
		this.recordDebugEvent('INFO', 'delete', 'delete staged: ip=' + String((row && row.ip) || '') + ', mac=' + String((row && row.mac) || '') + ', name=' + label);
		dom.content(this.infoWrap, [ this.renderInfoText('Удаление постоянной аренды подготовлено. Нажмите «Сохранить».') ]);
		button.disabled = false;
		button.classList.remove('spinning');
		return Promise.resolve();
	},

	buildRepeaterCandidates: function() {
		var self = this;
		var selfAddresses = String(this.currentSelfIp || '').trim();
		var seen = Object.create(null);
		var candidates = [];

		(this.currentRows || []).forEach(function(row) {
			var ip = String(row && row.ip || '').trim();
			var mac = String(row && row.mac || '').trim().toLowerCase();
			var key = canonicalizeMac(mac);
			var value;
			var name;

			if (!row || isTailnetRow(row) || !ip || !mac || !key)
				return;
			if (!hasRepeaterCandidatePresence(row))
				return;
			if (isLocalRouterAddress(ip, selfAddresses))
				return;

			value = self.repeaterCandidateValue(ip, key);
			if (!value || seen[value])
				return;

			name = displayNameOrDefault(row.name || row.savedName || row.hostname || row.hintName || row.vendor);
			seen[value] = true;
			candidates.push({
				value: value,
				key: key,
				ip: ip,
				mac: mac,
				name: name,
				row: row
			});
		});

		return candidates.sort(function(a, b) {
			var byIp = ipToSortKey(a.ip) - ipToSortKey(b.ip);
			if (byIp !== 0)
				return byIp;
			return String(a.name).localeCompare(String(b.name));
		});
	},

	repeaterCandidateValue: function(ip, key) {
		ip = String(ip || '').trim();
		key = canonicalizeMac(key);

		if (ip && key)
			return 'ip:' + ip + '|mac:' + key;
		if (key)
			return 'mac:' + key;
		if (ip)
			return 'ip:' + ip;

		return '';
	},

	findRepeaterDeviceRow: function(node) {
		var ip = String(node && node.ip || '').trim();
		var key = canonicalizeMac(node && (node.meshKey || node.meshMac));

		return (this.currentRows || []).find(function(row) {
			var rowIp = String(row && row.ip || '').trim();
			var rowKey = canonicalizeMac(row && row.mac);

			return (ip && rowIp === ip) || (key && rowKey === key);
		}) || null;
	},

	applyRepeaterCandidate: function(node, candidate) {
		if (!node)
			return;

		this.markRepeaterDraft(node);

		if (!candidate) {
			node.meshKey = '';
			node.meshMac = '';
			node.ip = '';
			node.name = 'Выберите репитер';
			node.password = '';
			node.passwordSet = false;
			node.passwordLength = 0;
			node.passwordEdited = false;
			node.authOk = false;
			node.authError = '';
			node.clientCount = 0;
			node.credentialsStatus = '';
			node.credentialsOk = false;
			node.credentialsError = '';
			node.api = '';
			node.scheme = '';
			node.vendor = '';
			node.model = '';
			node.firmwareFamily = '';
			node.driverStatus = '';
			node.topologyStatus = '';
			node.dataTrust = '';
			node.dataWarning = '';
			node.dataSource = '';
			node.capabilities = normalizeProbeCapabilities(null);
			return;
		}

		node.meshKey = candidate.key;
		node.meshMac = candidate.mac;
		node.ip = candidate.ip;
		node.name = candidate.name;
		if (this.removedRepeaterKeys)
			delete this.removedRepeaterKeys[candidate.key];
		node.password = '';
		node.passwordSet = false;
		node.passwordLength = 0;
		node.passwordEdited = false;
		node.authOk = false;
		node.authError = '';
		node.clientCount = 0;
		node.credentialsStatus = '';
		node.credentialsOk = false;
		node.credentialsError = '';
		node.api = '';
		node.scheme = '';
		node.vendor = '';
		node.model = '';
		node.firmwareFamily = '';
		node.driverStatus = '';
		node.topologyStatus = '';
		node.dataTrust = '';
		node.dataWarning = '';
		node.dataSource = '';
		node.capabilities = normalizeProbeCapabilities(null);
	},

	renderRepeaterNodeSelector: function(node, candidates) {
		var self = this;
		var currentKey = canonicalizeMac(node && (node.meshKey || node.meshMac));
		var currentIp = String(node && node.ip || '').trim();
		var currentValue = this.repeaterCandidateValue(currentIp, currentKey);
		var options = [ E('option', { 'value': '' }, 'Выберите репитер') ];
		var hasCurrent = !currentValue;
		var select;

		(candidates || []).forEach(function(candidate) {
			if (candidate.value === currentValue)
				hasCurrent = true;

			options.push(E('option', { 'value': candidate.value }, [
				candidate.name,
				' | IP: ' + candidate.ip,
				' | MAC: ' + formatMacDisplay(candidate.mac)
			].join('')));
		});

		if (currentValue && !hasCurrent) {
			options.push(E('option', { 'value': currentValue }, [
				normalizeHostname(node && node.name) || 'Сохранённый репитер',
				' | IP: ' + (String(node && node.ip || '').trim() || '-'),
				' | MAC: ' + formatMacDisplay(node && node.meshMac)
			].join('')));
		}

		select = E('select', { 'class': 'cbi-input-select', 'style': 'width:100%; min-width:220px;' }, options);
		select.value = currentValue || '';
		select.addEventListener('change', function(ev) {
			var selectedValue = ev.target.value;
			var candidate = (candidates || []).find(function(item) {
				return item.value === selectedValue;
			}) || null;

			self.applyRepeaterCandidate(node, candidate);
			self.renderCurrentState(null);
		});

		return select;
	},

	renderRepeaterConnectionCell: function(node) {
		var row = this.findRepeaterDeviceRow(node);
		var parts = [];

		function joinParts(items) {
			return E('div', items.reduce(function(acc, part, idx) {
				if (idx > 0)
					acc.push(E('span', ' | '));
				acc.push(part);
				return acc;
			}, []));
		}

		if (row && (row.linkType === 'wifi' || row.linkType === 'wifi-bridge' || row.linkType === 'mesh-node')) {
			parts.push(E('span', [
				E('img', {
					'src': wifiSignalIcon(row.signal),
					'style': 'vertical-align: middle; margin-right: 6px;'
				}),
				E('span', row.linkType === 'mesh-node' ? 'Mesh' : 'Wi-Fi')
			]));

			if (row.linkType === 'wifi-bridge')
				parts.push(E('span', 'via ' + (normalizeViaLabel(row.wifiBridgeName) || row.bridgeIfname || 'repeater')));
			if (row.signal != null)
				parts.push(E('span', String(row.signal) + ' dBm'));
			if (row.rxRate || row.txRate)
				parts.push(E('span', 'RX ' + (row.rxRate || '-') + ' / TX ' + (row.txRate || '-')));
			if (row.ssid)
				parts.push(E('span', 'SSID ' + row.ssid));

			return joinParts(parts);
		}

		if (row && row.linkType === 'wired')
			return E('div', row.wifiBridgeName ? ('LAN | via ' + normalizeViaLabel(row.wifiBridgeName)) : 'LAN');

		if (row && row.linkType === 'downstream')
			return E('div', 'LAN | via ' + (normalizeViaLabel(row.wifiBridgeName) || row.bridgeIfname || 'repeater'));

		if (node && node.signal != null) {
			parts.push(E('span', [
				E('img', {
					'src': wifiSignalIcon(node.signal),
					'style': 'vertical-align: middle; margin-right: 6px;'
				}),
				E('span', 'Mesh')
			]));
			parts.push(E('span', String(node.signal) + ' dBm'));
			if (node.rxRate || node.txRate)
				parts.push(E('span', 'RX ' + (node.rxRate || '-') + ' / TX ' + (node.txRate || '-')));
			if (node.ssid)
				parts.push(E('span', 'SSID ' + node.ssid));
			return joinParts(parts);
		}

		return E('div', { 'style': 'color:#666;' }, 'Нет данных');
	},

	renderRepeaterCredentialStatus: function(node) {
		var status = String(node && node.credentialsStatus || '').trim();
		var error = String(node && node.credentialsError || '').trim();
		var style = 'font-size:.92em; margin-top:2px;';

		if (status === 'verified' || (node && node.credentialsOk))
			return E('div', { 'style': style + ' color:#2e7d32;' }, '\u2713 Авторизован');

		if (status === 'invalid')
			return E('div', { 'style': style + ' color:#b00020;' }, '\u2715 Логин/пароль не подошли');

		if (status === 'missing')
			return E('div', { 'style': style + ' color:#666;' }, '\u25cb Логин/пароль не указаны');

		if (status === 'open')
			return E('div', { 'style': style + ' color:#856404;' }, '\u25cb RCI открыт, логин не проверен');

		if (status === 'unchecked')
			return E('div', { 'style': style + ' color:#666;' }, '\u25cb Учётка не проверена' + (error ? ': ' + error : ''));

		if (node && node.authError === 'auth_failed')
			return E('div', { 'style': style + ' color:#b00020;' }, '\u2715 Логин/пароль не подошли');

		if (node && node.authError === 'missing_credentials')
			return E('div', { 'style': style + ' color:#666;' }, '\u25cb Логин/пароль не указаны');

		return E('div', { 'style': style + ' color:#666;' }, '\u25cb Учётка не проверена');
	},

	renderRepeaterPollCell: function(node) {
		var apiLabel = '';
		var lines = [];
		var schemeLabel = String(node && node.scheme || '').toUpperCase();
		var topologyStatus = String(node && node.topologyStatus || '').trim();
		var dataTrust = String(node && node.dataTrust || '').trim();
		var dataWarning = String(node && node.dataWarning || '').trim();
		var capabilities = node && node.capabilities || {};
		var hasCapabilityStatus = !!(topologyStatus || dataTrust || dataWarning || (node && node.driverStatus));
		var detailStyle = 'font-size:.92em; margin-top:2px; color:#666;';
		var warnStyle = 'font-size:.92em; margin-top:2px; color:#856404;';

		if (node && node.api === 'keenetic-rci')
			apiLabel = 'Keenetic RCI';
		else if (node && node.api === 'openwrt-ubus')
			apiLabel = 'OpenWrt' + (schemeLabel ? ' ' + schemeLabel : '');
		else if (node && node.api === 'tplink-newui')
			apiLabel = 'TP-Link HTTP';

		if (node && node.authOk) {
			if (topologyStatus === 'available_proxy_inferred') {
				lines.push(E('div', '\u2713 Авторизован' + (apiLabel ? ' (' + apiLabel + ')' : '') + ' | Wi-Fi клиентов: ' + (+node.clientCount || 0)));
				lines.push(E('div', { 'style': detailStyle }, 'Топология определена через вышестоящую точку доступа'));
				lines.push(E('div', { 'style': warnStyle }, 'Веб-интерфейс репитера отдаёт демо-таблицу клиентов'));
				lines.push(this.renderRepeaterCredentialStatus(node));
				return E('div', lines);
			}

			if (hasCapabilityStatus && (topologyStatus === 'unavailable_demo_data' || dataTrust === 'demo' || dataWarning === 'tplink_demo_data')) {
				lines.push(E('div', '\u2713 Авторизован' + (apiLabel ? ' (' + apiLabel + ')' : '')));
				lines.push(E('div', { 'style': warnStyle }, 'Топология недоступна: прошивка отдаёт демо-таблицу клиентов'));
				lines.push(this.renderRepeaterCredentialStatus(node));
				return E('div', lines);
			}

			if (hasCapabilityStatus && capabilities.canClients === false && topologyStatus && topologyStatus !== 'available') {
				lines.push(E('div', '\u2713 Авторизован' + (apiLabel ? ' (' + apiLabel + ')' : '')));
				lines.push(E('div', { 'style': warnStyle }, 'Топология недоступна'));
				lines.push(this.renderRepeaterCredentialStatus(node));
				return E('div', lines);
			}

			lines.push(E('div', '\u2713 Данные получены' + (apiLabel ? ' (' + apiLabel + ')' : '') + ' | Wi-Fi клиентов: ' + (+node.clientCount || 0)));
			if (hasCapabilityStatus && (node.vendor || node.model || node.dataSource))
				lines.push(E('div', { 'style': detailStyle }, [
					node.vendor || '',
					node.model ? (' ' + node.model) : '',
					node.dataSource ? (' | ' + node.dataSource) : ''
				]));
			lines.push(this.renderRepeaterCredentialStatus(node));
			return E('div', lines);
		}

		if (node && node.authError === 'missing_credentials')
			return E('div', [
				E('div', 'Нет данных топологии'),
				node.driverStatus === 'fingerprinted' ? E('div', { 'style': detailStyle }, 'Распознано: ' + [ node.vendor, node.model ].filter(Boolean).join(' ')) : '',
				this.renderRepeaterCredentialStatus(node)
			]);

		if (node && node.driverStatus === 'fingerprinted' && node.topologyStatus === 'driver_unsupported_or_auth_failed')
			return E('div', [
				E('div', 'Прошивка распознана' + (node.vendor ? ': ' + [ node.vendor, node.model ].filter(Boolean).join(' ') : '')),
				E('div', { 'style': warnStyle }, 'Драйвер топологии пока не поддержан или учётка не подошла'),
				this.renderRepeaterCredentialStatus(node)
			]);

		if (node && node.authError === 'auth_failed')
			return E('div', [
				E('div', 'Ошибка авторизации или API'),
				this.renderRepeaterCredentialStatus(node)
			]);

		if (node && node.authError)
			return E('div', [
				E('div', 'Ошибка: ' + node.authError),
				this.renderRepeaterCredentialStatus(node)
			]);

		return E('div', [
			E('div', 'Нет данных'),
			this.renderRepeaterCredentialStatus(node)
		]);
	},

	addRepeaterRow: function() {
		if (!Array.isArray(this.currentMeshNodes))
			this.currentMeshNodes = [];

		this.currentMeshNodes.push({
			meshKey: '',
			meshMac: '',
			name: 'Выберите репитер',
			ip: '',
			signal: null,
			noise: null,
			rxRate: '',
			txRate: '',
			ssid: '',
			username: '',
			password: '',
			passwordSet: false,
			passwordLength: 0,
			passwordEdited: false,
			authOk: false,
			authError: '',
			clientCount: 0,
			credentialsStatus: '',
			credentialsOk: false,
			credentialsError: '',
			vendor: '',
			model: '',
			firmwareFamily: '',
			driverStatus: '',
			topologyStatus: '',
			dataTrust: '',
			dataWarning: '',
			dataSource: '',
			capabilities: normalizeProbeCapabilities(null),
			manual: true
		});
		this.markRepeaterDraft(this.currentMeshNodes[this.currentMeshNodes.length - 1]);

		this.renderCurrentState(null);
	},

	removeRepeaterRow: function(node) {
		var key = canonicalizeMac(node && (node.meshKey || node.meshMac));
		var draftId = node && node.draftId;
		var meshMac = String(node && (node.meshMac || node.meshKey || key) || '').trim().toLowerCase();
		var ip = String(node && node.ip || '').trim();
		var name = String(node && node.name || '').trim();
		var previous = Array.isArray(this.currentMeshNodes) ? this.currentMeshNodes.slice() : [];
		var removed = false;

		this.currentMeshNodes = previous.filter(function(item) {
			var itemKey = canonicalizeMac(item && (item.meshKey || item.meshMac));

			if (item === node) {
				removed = true;
				return false;
			}

			if (key && itemKey === key) {
				removed = true;
				return false;
			}

			if (!key && draftId && item && item.draftId === draftId) {
				removed = true;
				return false;
			}

			return true;
		});

		if (!removed)
			return Promise.resolve();

		if (key) {
			if (!this.removedRepeaterKeys)
				this.removedRepeaterKeys = Object.create(null);
			this.removedRepeaterKeys[key] = {
				key: key,
				meshMac: meshMac || key,
				ip: ip,
				name: name
			};
		}

		this.renderCurrentState(key ? 'Удаление репитера подготовлено. Нажмите «Применить».' : 'Строка репитера удалена.');
		this.recordDebugEvent('INFO', 'mesh', 'repeater row removed' + (key ? ': ' + key : ''));

		return Promise.resolve();
	},

	renderMeshNodesTable: function(meshNodes) {
		var self = this;
		var candidates = this.buildRepeaterCandidates();
		var addButton = E('button', {
			'class': 'cbi-button cbi-button-add',
			'style': 'margin-bottom:10px;',
			'click': ui.createHandlerFn(this, function(ev) {
				if (ev) {
					ev.preventDefault();
					ev.stopPropagation();
				}
				self.addRepeaterRow();
			})
		}, 'Добавить репитер');
		var body = (meshNodes || []).map(function(node) {
			var savedPassword = String(node.password || '');
			var hasSavedPassword = !!(node && (node.passwordSet || savedPassword));
			var passwordEdited = !!(node && node.passwordEdited);
			var savedPasswordLength = +((node && node.passwordLength) || 0) || savedPassword.length || (hasSavedPassword ? 8 : 0);
			var maskedPassword = hasSavedPassword && !passwordEdited ? passwordMask(savedPasswordLength) : '';
			var loginInput = E('input', {
				'type': 'text',
				'class': 'cbi-input-text',
				'value': node.username || '',
				'style': 'width: 100%;'
			});
			var passwordInput = E('input', {
				'type': 'password',
				'class': 'cbi-input-password',
				'value': passwordEdited ? savedPassword : maskedPassword,
				'placeholder': hasSavedPassword && !passwordEdited ? 'Пароль сохранён' : '',
				'style': 'width: 100%;'
			});
			var deleteButton = E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-remove',
				'style': 'white-space:nowrap;',
				'click': ui.createHandlerFn(self, function(ev) {
					if (ev) {
						ev.preventDefault();
						ev.stopPropagation();
					}
					return self.removeRepeaterRow(node);
				})
			}, 'Удалить');

			loginInput.addEventListener('input', function(ev) {
				self.markRepeaterDraft(node);
				node.username = ev.target.value;
				node.authOk = false;
				node.authError = '';
				node.clientCount = 0;
				node.credentialsStatus = '';
				node.credentialsOk = false;
				node.credentialsError = '';
				node.vendor = '';
				node.model = '';
				node.firmwareFamily = '';
				node.driverStatus = '';
				node.topologyStatus = '';
				node.dataTrust = '';
				node.dataWarning = '';
				node.dataSource = '';
				node.capabilities = normalizeProbeCapabilities(null);
			});
			passwordInput.addEventListener('focus', function(ev) {
				if (!passwordEdited && maskedPassword && ev.target.value === maskedPassword)
					ev.target.select();
			});
			passwordInput.addEventListener('input', function(ev) {
				var nextPassword = ev.target.value;

				self.markRepeaterDraft(node);
				if (!passwordEdited && maskedPassword) {
					if (nextPassword.indexOf(maskedPassword) === 0)
						nextPassword = nextPassword.slice(maskedPassword.length);
					else if (maskedPassword.indexOf(nextPassword) === 0)
						nextPassword = '';
				}
				passwordEdited = true;
				node.passwordEdited = true;
				node.password = nextPassword;
				node.passwordSet = !!nextPassword;
				node.passwordLength = nextPassword.length;
				if (ev.target.value !== nextPassword)
					ev.target.value = nextPassword;
				node.authOk = false;
				node.authError = '';
				node.clientCount = 0;
				node.credentialsStatus = '';
				node.credentialsOk = false;
				node.credentialsError = '';
				node.vendor = '';
				node.model = '';
				node.firmwareFamily = '';
				node.driverStatus = '';
				node.topologyStatus = '';
				node.dataTrust = '';
				node.dataWarning = '';
				node.dataSource = '';
				node.capabilities = normalizeProbeCapabilities(null);
			});
			passwordInput.addEventListener('blur', function(ev) {
				if (!passwordEdited && maskedPassword && !ev.target.value)
					ev.target.value = maskedPassword;
			});

			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, self.renderRepeaterNodeSelector(node, candidates)),
				E('td', { 'class': 'td' }, self.renderRepeaterConnectionCell(node)),
				E('td', { 'class': 'td' }, self.renderRepeaterPollCell(node)),
				E('td', { 'class': 'td' }, loginInput),
				E('td', { 'class': 'td' }, passwordInput),
				E('td', { 'class': 'td' }, deleteButton)
			]);
		});

		if (!body.length) {
			body = [
				E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td', 'colspan': '6' }, 'Репитеры не добавлены')
				])
			];
		}

		return E('div', [
			addButton,
			E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, 'Узел'),
					E('th', { 'class': 'th' }, 'Подключение'),
					E('th', { 'class': 'th' }, 'Опрос'),
					E('th', { 'class': 'th' }, 'Логин'),
					E('th', { 'class': 'th' }, 'Пароль'),
					E('th', { 'class': 'th' }, 'Действия')
				])
			].concat(body))
		]);
	},

	startLiveSpeedPoll: function() {
		var self = this;
		var updateLiveSpeedState = function() {
			if (document.hidden)
				return;

			if (!self.claimBackgroundPollingLease())
				return;

			if (self.liveSpeedPollRunning)
				return;

			self.liveSpeedPollRunning = true;

			return Promise.all([
				L.resolveDefault(callBlockUsersGetUsers(), []),
				self.refreshTailscaleStatusIfDue()
			]).then(function(results) {
				var tailscaleTraffic = collectTailscaleTrafficRows(results[1], self.tailscaleTrafficSnapshot);
				var trafficMaps;

				self.tailscaleTrafficSnapshot = tailscaleTraffic.snapshot;
				trafficMaps = buildTrafficMaps((results[0] || []).concat(tailscaleTraffic.rows || []));

				self.currentRows = applyTrafficRows(self.currentRows || [], trafficMaps);
				self.patchRenderedTrafficCells(false);
			}).then(function() {
				recordPollRecovery(self, 'lastLiveSpeedPollError', 'traffic', 'live speed poll recovered');
			}, function(err) {
				recordPollFailure(self, 'lastLiveSpeedPollError', 'traffic', 'live speed poll failed', err);
			}).then(function() {
				self.liveSpeedPollRunning = false;
			});
		};

		updateLiveSpeedState();
		if (this.liveSpeedTimer)
			window.clearInterval(this.liveSpeedTimer);
		this.liveSpeedTimer = window.setInterval(function() {
			updateLiveSpeedState();
		}, LIVE_SPEED_POLL_INTERVAL * 1000);
	},

	startTopologyPoll: function() {
		var self = this;

		poll.add(function() {
			var now = Date.now();

			if (document.hidden)
				return;

			if (!self.claimBackgroundPollingLease())
				return;

			if (self.topologyPollRunning)
				return;

			if (+self.nextTopologyPollAt > now)
				return;

			self.topologyPollRunning = true;

			return self.refreshMeshProbeCache().then(function() {
				return self.refreshDataLite();
			}).then(function(freshData) {
				self.applyFreshState(freshData, null, self.deviceWrap, self.meshInnerWrap, self.infoWrap);
			}).then(function() {
				self.topologyPollFailureCount = 0;
				self.nextTopologyPollAt = 0;
				recordPollRecovery(self, 'lastTopologyPollError', 'topology', 'topology poll recovered');
			}, function(err) {
				var backoff;

				self.topologyPollFailureCount = (+self.topologyPollFailureCount || 0) + 1;
				backoff = topologyPollBackoffSeconds(self.topologyPollFailureCount, Math.random());
				self.nextTopologyPollAt = Date.now() + backoff * 1000;
				recordPollFailure(self, 'lastTopologyPollError', 'topology', 'topology poll failed', err);
			}).then(function() {
				self.topologyPollRunning = false;
			});
		}, TOPOLOGY_POLL_INTERVAL);
	},

	startHistoryPoll: function() {
		var self = this;
		var updateHistoryState = function() {
			if (document.hidden)
				return;

			if (!self.claimBackgroundPollingLease())
				return;

			if (self.historyPollRunning)
				return;

			self.historyPollRunning = true;

			return L.resolveDefault(callStatus('traffic-stats'), { stdout: '{}' }).then(function(result) {
				var historyState = parseTrafficHistoryData(result);

				if (!historyState.available)
					return;

				self.currentRows = applyTrafficHistoryRows(self.currentRows || [], historyState);
				self.currentHistoryState = historyState;
				self.patchRenderedTrafficCells(true);
			}).then(function() {
				recordPollRecovery(self, 'lastHistoryPollError', 'traffic', 'history poll recovered');
			}, function(err) {
				recordPollFailure(self, 'lastHistoryPollError', 'traffic', 'history poll failed', err);
			}).then(function() {
				self.historyPollRunning = false;
			});
		};

		updateHistoryState();
		poll.add(updateHistoryState, HISTORY_POLL_INTERVAL);
	},

	render: function(data) {
		var self = this;
		var state = this.applyPendingOverlay(this.composeState(data, ''));
		var container = E('div', { 'class': 'cbi-map' });
		var moduleVersion = parsePackageVersion(data[20]);
		var infoWrap = E('span');
		var deviceWrap = E('div');
		var meshWrap = E('div', { 'style': 'display:none;' });
		var tabDevices = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action' }, 'Список устройств');
		var tabMesh = E('button', { 'type': 'button', 'class': 'cbi-button' }, 'Репитеры');
		var debugLogToggleBtn = E('button', { 'class': 'cbi-button' }, 'Показать лог');
		var debugLogStatus = E('div', { 'style': 'font-size:0.95em;' }, 'Лог скрыт.');
		var debugLogAutoscroll = E('input', { 'type': 'checkbox' });
		var debugLogPre = E('pre', { 'style': 'margin:0; font:12px/1.45 monospace; white-space:pre-wrap; word-break:break-word;' }, '');
		var debugLogScrollWrap = E('div', { 'style': 'max-height:320px; overflow:auto; border:1px solid rgba(0,0,0,0.12); border-radius:4px; padding:10px;' }, [ debugLogPre ]);
		var debugLogRefreshBtn = E('button', { 'class': 'cbi-button' }, 'Обновить лог');
		var debugLogTopBtn = E('button', { 'class': 'cbi-button' }, 'В начало');
		var debugLogSaveBtn = E('button', { 'class': 'cbi-button cbi-button-action' }, 'Сохранить лог');
		var debugLogClearBtn = E('button', { 'class': 'cbi-button cbi-button-remove' }, 'Очистить лог');
		var debugLogWrap = E('div', { 'style': 'display:none; margin-top:16px;' });
		var meshInnerWrap = E('div');
		var initialActiveTab = this.readActiveTabPreference();
		var setActiveTab;
		var refreshBtn = E('button', {
			'class': 'cbi-button cbi-button-action',
			'click': ui.createHandlerFn(this, function() {
				refreshBtn.disabled = true;
				refreshBtn.classList.add('spinning');
				dom.content(infoWrap, [ self.renderInfoText('\u0418\u0434\u0451\u0442 \u0440\u0443\u0447\u043d\u043e\u0435 \u043e\u0431\u043d\u043e\u0432\u043b\u0435\u043d\u0438\u0435...') ]);
				self.recordDebugEvent('INFO', 'refresh', 'manual refresh started');

				return self.refreshData(true).then(function(freshData) {
					self.applyFreshState(freshData, '\u0421\u043f\u0438\u0441\u043e\u043a \u043e\u0431\u043d\u043e\u0432\u043b\u0451\u043d.', deviceWrap, meshInnerWrap, infoWrap);
					self.recordDebugEvent('INFO', 'refresh', 'manual refresh completed');
				}).catch(function(err) {
					self.recordDebugEvent('ERROR', 'refresh', 'manual refresh failed: ' + String(err || 'unknown'));
					ui.addNotification(null, E('p', String(err)));
					dom.content(infoWrap, [ self.renderInfoText('\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u043e\u0431\u043d\u043e\u0432\u0438\u0442\u044c \u0441\u043f\u0438\u0441\u043e\u043a.') ]);
				}).finally(function() {
					refreshBtn.disabled = false;
					refreshBtn.classList.remove('spinning');
				});
			})
		});

		refreshBtn.appendChild(document.createTextNode('\u041e\u0431\u043d\u043e\u0432\u0438\u0442\u044c \u0441\u043f\u0438\u0441\u043e\u043a \u0443\u0441\u0442\u0440\u043e\u0439\u0441\u0442\u0432'));
		setActiveTab = function(tab, options) {
			tab = self.normalizeActiveTab(tab);

			if (tab === 'repeaters') {
				tabDevices.className = 'cbi-button';
				tabMesh.className = 'cbi-button cbi-button-action';
				deviceWrap.style.display = 'none';
				meshWrap.style.display = '';
			}
			else {
				tabDevices.className = 'cbi-button cbi-button-action';
				tabMesh.className = 'cbi-button';
				deviceWrap.style.display = '';
				meshWrap.style.display = 'none';
			}

			if (!options || options.persist !== false)
				self.storeActiveTabPreference(tab);
			else
				self.currentActiveTab = tab;

			if (tab === 'repeaters' && (!options || options.refresh !== false))
				self.refreshMeshProbeState(null).catch(function() {});
		};

		container.appendChild(E('h2', [
			'Менеджер устройств',
			E('span', {
				'style': 'display:inline-block; margin-left:.65em; font-size:.67em; font-weight:400; opacity:.72; white-space:nowrap; vertical-align:baseline;'
			}, 'powered by TECHNORION' + (moduleVersion ? ' · v' + moduleVersion : ''))
		]));
		container.appendChild(E('div', {
			'class': 'cbi-section-descr'
		}, 'Контроль устройств сети: подключение, трафик, маршрутизация, доступ.'));
		container.appendChild(E('div', {
			'style': 'display:flex; align-items:center; flex-wrap:wrap; margin: 1em 0; gap: 8px;'
		}, [
			refreshBtn,
			debugLogToggleBtn,
			infoWrap
		]));
		container.appendChild(E('div', {
			'style': 'display:flex; gap:8px; margin: 0 0 12px 0;'
		}, [
			tabDevices,
			tabMesh
		]));
		dom.content(infoWrap, [ this.renderInfoText(DEVICE_LIST_READY_TEXT) ]);
		this.currentTrafficPeriod = this.currentTrafficPeriod || '24h';
		this.currentShowOfflineSaved = !!this.currentShowOfflineSaved;
		this.currentShowTailscale = !!this.currentShowTailscale;
		this.suspendTableRerenderUntil = 0;
		this.currentSelfIp = state.selfIp || '';
		this.currentRows = state.rows;
		this.currentStaticHosts = state.staticHosts || [];
		this.currentHistoryState = state.historyState;
		this.currentAccessState = state.accessState;
		this.currentMeshProbeOut = execStdout(data[10]);
		this.currentLuciCandidatesOut = execStdout(data[11]);
		this.currentAsicDiscoveryOut = execStdout(data[19]);
		this.currentTailscaleStatusOut = execStdout(data[17]) || '{}';
		this.tailscaleStatusFetchedAt = Date.now();
		this.backgroundPollOwnerId = this.backgroundPollOwnerId || makeBackgroundPollOwnerId();
		this.installBackgroundPollingLeaseLifecycle();
		this.currentMeshNodes = state.meshNodes.length ? state.meshNodes : fallbackMeshNodesFromRows(
			state.rows,
			buildMeshSavedMaps(parseMeshProbeData(data[10]), execStdout(data[13])),
			buildMeshProbeMaps(parseMeshProbeData(data[10])),
			execStdout(data[11])
		);
		this.setSavedRepeaterBaseline(this.currentMeshNodes || []);
		this.currentRouteState = state.routeState;
		this.infoWrap = infoWrap;
		this.deviceWrap = deviceWrap;
		this.meshInnerWrap = meshInnerWrap;
		this.debugLogWrap = debugLogWrap;
		this.debugLogToggleBtn = debugLogToggleBtn;
		this.debugLogStatus = debugLogStatus;
		this.debugLogPre = debugLogPre;
		this.debugLogScrollWrap = debugLogScrollWrap;
		this.debugLogAutoscroll = debugLogAutoscroll;
		this.currentDebugLogContent = this.currentDebugLogContent || '';
		this.currentDebugLogPath = this.currentDebugLogPath || '';
		this.debugLogVisible = !!this.debugLogVisible;
		debugLogAutoscroll.checked = true;
		this.applyDebugLogTheme();
		dom.content(deviceWrap, [ this.renderTable(this.currentRows) ]);
		dom.content(meshInnerWrap, [ this.renderMeshNodesTable(this.currentMeshNodes) ]);
		debugLogWrap.appendChild(E('h3', 'Отладочный лог'));
		debugLogWrap.appendChild(E('div', {
			'style': 'display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:10px; margin-bottom:10px;'
		}, [
			E('div', { 'style': 'display:flex; flex-direction:column; gap:6px;' }, [
				E('div', 'Показывает последние события Менеджера устройств для диагностики установки и работы функций.'),
				debugLogStatus
			]),
			E('div', { 'style': 'display:flex; align-items:center; flex-wrap:wrap; justify-content:flex-end; gap:8px;' }, [
				E('label', {
					'style': 'display:flex; align-items:center; gap:6px; margin-right:8px;'
				}, [
					debugLogAutoscroll,
					E('span', 'Автопрокрутка')
				]),
				debugLogRefreshBtn,
				debugLogTopBtn,
				debugLogSaveBtn,
				debugLogClearBtn
			])
		]));
		debugLogWrap.appendChild(debugLogScrollWrap);
		meshWrap.appendChild(meshInnerWrap);
		container.appendChild(deviceWrap);
		container.appendChild(meshWrap);
		container.appendChild(debugLogWrap);
		setActiveTab(initialActiveTab, { refresh: false });

		window.setTimeout(function() {
			if (self.infoWrap)
				dom.content(self.infoWrap, [ self.renderInfoText(REPEATER_TOPOLOGY_LOADING_TEXT) ]);
			self.refreshMeshProbeState(REPEATER_TOPOLOGY_READY_TEXT).catch(function() {});
		}, 1500);

		tabDevices.addEventListener('click', function() {
			setActiveTab('devices');
		});
		tabMesh.addEventListener('click', function() {
			setActiveTab('repeaters');
		});
		debugLogToggleBtn.addEventListener('click', ui.createHandlerFn(this, function() {
			return self.setDebugLogVisible(!self.debugLogVisible);
		}));
		debugLogRefreshBtn.addEventListener('click', ui.createHandlerFn(this, function() {
			return self.refreshDebugLog(false);
		}));
		debugLogTopBtn.addEventListener('click', function(ev) {
			if (ev) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			debugLogAutoscroll.checked = false;
			debugLogScrollWrap.scrollTop = 0;
		});
		debugLogSaveBtn.addEventListener('click', function(ev) {
			if (ev) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			self.saveDebugLogToFile();
		});
		debugLogClearBtn.addEventListener('click', ui.createHandlerFn(this, function() {
			return self.clearDebugLog();
		}));
		this.startLiveSpeedPoll();
		this.startTopologyPoll();
		this.startHistoryPoll();
		this.startDebugLogPoll();
		this.setDebugLogVisible(false);

		return container;
	}
});
