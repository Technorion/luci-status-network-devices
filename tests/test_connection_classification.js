'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const sourcePath = path.join(__dirname, '..', 'src', 'network_devices.js');
const source = fs.readFileSync(sourcePath, 'utf8');

function extractFunction(name) {
	const functionStart = source.indexOf('function ' + name + '(');
	const bodyStart = source.indexOf('{', functionStart);
	let depth = 0;

	assert(functionStart >= 0 && bodyStart > functionStart, name + ' must exist');
	for (let i = bodyStart; i < source.length; i++) {
		if (source[i] === '{')
			depth++;
		else if (source[i] === '}')
			depth--;

		if (depth === 0)
			return source.slice(functionStart, i + 1);
	}

	throw new Error('unterminated function: ' + name);
}

const functionNames = [
	'displayNameOrDefault',
	'normalizeHostname',
	'isTailnetAddress',
	'vendorNameFromMac',
	'looksLikeWifiOnlyClient',
	'looksLikeWifiOnlyMac',
	'macSuffixKey',
	'canonicalizeMac',
	'macParts',
	'isAdjacentInterfaceMac',
	'isLocallyAdministeredMac',
	'macPrefix',
	'isMeshProbeDataFresh',
	'normalizeViaLabel',
	'normalizeTopologyNameKey',
	'isRealtimeSource',
	'markSource',
	'hasAnyRealtimeSource',
	'hasAddressRealtimeSource',
	'hasIpLayerRealtimeSource',
	'hasConfiguredMeshNodePresence',
	'isTailnetRow',
	'normalizeTailnetRow',
	'getClassificationIdentity',
	'hasDirectWifiEvidence',
	'hasBridgeBackhaulPortEvidence',
	'canInferDirectWifi',
	'applyDirectWifiRows',
	'applyMeshClientRows',
	'applyProxyRepeaterClientRows',
	'applyRepeaterTopologyConfidenceRows',
	'applyMeshDownstreamWiredRows',
	'applyLinkTypeFallbacks'
];

const exported = Function(
	'"use strict";\n' +
	functionNames.map(extractFunction).join('\n') +
	'\nreturn {' +
	[
		'applyDirectWifiRows',
		'applyMeshClientRows',
		'applyProxyRepeaterClientRows',
		'applyRepeaterTopologyConfidenceRows',
		'applyMeshDownstreamWiredRows',
		'applyLinkTypeFallbacks'
	].join(',') +
	'};'
)();

function row(values) {
	return Object.assign({
		ip: '',
		mac: '',
		name: '',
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
		meshNodeIp: '',
		meshIfname: '',
		sources: Object.create(null)
	}, values || {});
}

{
	const device = row({
		ip: '192.0.2.10',
		mac: '00:11:22:33:44:55',
		linkType: 'wired',
		wifiBridgeName: 'Old repeater',
		meshNodeIp: '192.0.2.2'
	});
	exported.applyDirectWifiRows([ device ], [ {
		mac: device.mac,
		ifname: 'phy0-ap0',
		ssid: 'Main',
		signal: -48,
		noise: -95,
		rxRate: '144.4 Mbit/s',
		txRate: '130.0 Mbit/s'
	} ]);
	assert.strictEqual(device.linkType, 'wifi', 'direct AP evidence must win');
	assert.strictEqual(device.wifiBridgeName, '', 'direct Wi-Fi must clear a stale repeater parent');
	assert.strictEqual(device.meshNodeIp, '', 'direct Wi-Fi must clear a stale repeater address');
	assert.strictEqual(device.signal, -48);
}

{
	const device = row({
		ip: '192.0.2.20',
		mac: '00:11:22:aa:bb:cc',
		linkType: 'wired'
	});
	exported.applyMeshClientRows([ device ], {
		clientByMac: {
			[device.mac]: {
				mac: device.mac,
				nodeName: 'Archer C20',
				nodeIp: '192.0.2.2',
				ifname: 'phy0-ap0',
				signal: -62,
				noise: -95,
				rxRate: '72.2 Mbit/s',
				txRate: '65.0 Mbit/s',
				probeFresh: true
			}
		},
		clientsBySuffix: Object.create(null)
	});
	assert.strictEqual(device.linkType, 'wifi-bridge');
	assert.strictEqual(device.wifiBridgeName, 'Archer C20');
	assert.strictEqual(device.meshNodeIp, '192.0.2.2');
	assert.strictEqual(device.sources['mesh-client'], true);
	assert.strictEqual(device.signal, -62);
}

{
	const device = row({
		ip: '192.0.2.21',
		mac: '00:11:22:aa:bb:cd',
		linkType: 'wired',
		signal: -10,
		rxRate: '999 Mbit/s'
	});
	exported.applyMeshClientRows([ device ], {
		clientByMac: {
			[device.mac]: {
				mac: device.mac,
				nodeName: 'Archer C20 DOM',
				nodeIp: '192.0.2.3',
				ifname: 'phy1-ap0',
				probeFresh: false
			}
		},
		clientsBySuffix: Object.create(null)
	});
	assert.strictEqual(device.linkType, 'wifi-bridge');
	assert.strictEqual(device.wifiBridgeName, 'Archer C20 DOM');
	assert.strictEqual(device.sources['mesh-client-stale'], true);
	assert.strictEqual(device.sources['mesh-client'], undefined);
	assert.strictEqual(device.signal, null, 'stale repeater metrics must not be shown as current');
	assert.strictEqual(device.rxRate, '');
}

{
	const repeater = {
		ip: '192.0.2.145',
		meshMac: '52:d4:f6:55:5e:76',
		name: 'TL-WA850RE',
		clientCount: 0
	};
	const device = row({
		ip: '192.0.2.168',
		mac: '52:d4:f6:d3:a2:4f',
		linkType: 'wifi-bridge',
		wifiBridgeName: 'Archer C20 DOM',
		meshNodeIp: '192.0.2.3',
		signal: -83,
		rxRate: '1.0 Mbit/s',
		sources: { 'mesh-client': true }
	});
	const upstream = {
		nodeKey: '1c3bf3acbd62',
		nodeIp: '192.0.2.3',
		ifname: 'phy0-ap0',
		probeFresh: true
	};
	const probeMaps = {
		cacheFresh: true,
		byKey: Object.create(null),
		byIp: {
			'192.0.2.145': {
				authOk: true,
				topologyStatus: 'unavailable_demo_data',
				dataTrust: 'demo',
				dataWarning: 'tplink_demo_data'
			}
		},
		clientByMac: {
			'52:d4:f6:55:5e:76': upstream,
			'52:d4:f6:d3:a2:4f': Object.assign({}, upstream)
		}
	};

	exported.applyProxyRepeaterClientRows([ device ], [ repeater ], probeMaps);
	exported.applyRepeaterTopologyConfidenceRows([ device ], [ repeater ], probeMaps, {
		generated_at: 1,
		cache_status: 'fresh'
	});

	assert.strictEqual(device.linkType, 'wifi-bridge');
	assert.strictEqual(device.wifiBridgeName, 'TL-WA850RE');
	assert.strictEqual(device.meshNodeIp, '192.0.2.145');
	assert.strictEqual(device.sources['repeater-proxy'], true);
	assert.strictEqual(device.topologyPending, false);
	assert.strictEqual(device.signal, null, 'upstream proxy RSSI must not be presented as client RSSI');
	assert.strictEqual(device.rxRate, '', 'upstream proxy rate must not be presented as client rate');
	assert.strictEqual(repeater.clientCount, 1);
	assert.strictEqual(repeater.topologyStatus, 'available_proxy_inferred');
	assert.strictEqual(repeater.dataTrust, 'derived');
}

{
	const repeater = {
		ip: '192.0.2.145',
		meshMac: '52:d4:f6:55:5e:76',
		name: 'TL-WA850RE'
	};
	const device = row({
		ip: '192.0.2.169',
		mac: '52:d4:f6:aa:bb:cc',
		linkType: 'wifi-bridge',
		wifiBridgeName: 'Other AP',
		meshNodeIp: '192.0.2.4',
		sources: { 'mesh-client': true }
	});
	const probeMaps = {
		cacheFresh: true,
		byKey: Object.create(null),
		byIp: {
			'192.0.2.145': {
				authOk: true,
				topologyStatus: 'unavailable_demo_data',
				dataTrust: 'demo'
			}
		},
		clientByMac: {
			'52:d4:f6:55:5e:76': {
				nodeKey: '1c3bf3acbd62',
				nodeIp: '192.0.2.3',
				probeFresh: true
			},
			'52:d4:f6:aa:bb:cc': {
				nodeKey: '001122334455',
				nodeIp: '192.0.2.4',
				probeFresh: true
			}
		}
	};

	exported.applyProxyRepeaterClientRows([ device ], [ repeater ], probeMaps);
	assert.strictEqual(device.wifiBridgeName, 'Other AP', 'different upstream parents must not be guessed');
	assert.strictEqual(device.sources['repeater-proxy'], undefined);
}

{
	const device = row({
		ip: '192.0.2.30',
		mac: '5c:01:3b:00:00:01',
		linkType: 'wired',
		bridgePort: 'br-lan:lan2',
		bridgeIfname: 'lan2'
	});
	exported.applyLinkTypeFallbacks([ device ]);
	assert.strictEqual(device.linkType, 'wifi-bridge', 'Wi-Fi-only OUI must not remain LAN');
	assert.strictEqual(device.wifiBridgeName, 'repeater', 'unknown parent must remain generic');
}

{
	const device = row({
		ip: '192.0.2.31',
		mac: '00:11:22:33:44:66',
		hostname: 'Android-phone',
		linkType: 'wired',
		sources: { wifi: true },
		ifname: 'phy1-ap0',
		signal: -55
	});
	exported.applyLinkTypeFallbacks([ device ]);
	assert.strictEqual(device.linkType, 'wifi', 'direct Wi-Fi evidence must not become LAN');
	assert.strictEqual(device.wifiInferred, false);
}

{
	const repeater = row({
		ip: '192.0.2.40',
		mac: '00:11:22:33:44:70',
		name: 'Keenetic Start',
		linkType: 'wired',
		bridgePort: 'br-lan:lan3',
		isMeshNode: true,
		meshNodeProbeFresh: true,
		meshNodeAuthOk: true
	});
	const child = row({
		ip: '192.0.2.41',
		mac: '00:11:22:33:44:71',
		name: 'Antminer S19',
		linkType: 'wired',
		bridgePort: 'br-lan:lan3'
	});
	exported.applyMeshDownstreamWiredRows([ repeater, child ], [ {
		ip: repeater.ip,
		meshMac: repeater.mac,
		name: repeater.name
	} ]);
	assert.strictEqual(child.linkType, 'downstream');
	assert.strictEqual(child.wifiBridgeName, 'Keenetic Start');
	assert.strictEqual(child.meshNodeIp, repeater.ip);
	assert.strictEqual(repeater.linkType, 'wired', 'the repeater itself must keep its real uplink type');
}

{
	const peer = row({
		ip: '100.100.100.10',
		mac: '00:11:22:33:44:80',
		linkType: 'tailscale',
		isTailnetPeer: true,
		wifiBridgeName: 'Wrong repeater',
		bridgePort: 'br-lan:lan1'
	});
	exported.applyDirectWifiRows([ peer ], [ {
		mac: peer.mac,
		ifname: 'phy0-ap0',
		signal: -40
	} ]);
	exported.applyLinkTypeFallbacks([ peer ]);
	assert.strictEqual(peer.linkType, 'tailscale', 'Tailscale must have precedence');
	assert.strictEqual(peer.wifiBridgeName, '');
	assert.strictEqual(peer.bridgePort, '');
}

{
	const ordinaryWired = row({
		ip: '192.0.2.50',
		mac: '00:11:22:33:44:90',
		hostname: 'desktop',
		sources: { neigh: true }
	});
	exported.applyLinkTypeFallbacks([ ordinaryWired ]);
	assert.strictEqual(ordinaryWired.linkType, 'wired');
	assert.strictEqual(ordinaryWired.wifiBridgeName, '');
}

console.log('connection classification scenarios: PASS');
