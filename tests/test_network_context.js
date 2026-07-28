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

const wifiHelpers = Function(
	'"use strict";\n' +
	extractFunction('canonicalizeMac') + '\n' +
	extractFunction('parseIwinfoAssocBlock') + '\n' +
	extractFunction('parseWifiAssocDump') + '\n' +
	'return { parseWifiAssocDump };'
)();

const wifiDump = [
	'@@NETWORK_DEVICES_WIFI\twlan-guest.42\tclient\tGuest network',
	'AA:BB:CC:DD:EE:01  -51 dBm / -95 dBm',
	'          RX: 144.4 MBit/s',
	'          TX: 130.0 MBit/s',
	'',
	'@@NETWORK_DEVICES_WIFI\tmesh-backhaul9\tmesh\tBackhaul',
	'AA:BB:CC:DD:EE:02  -62 dBm / -96 dBm',
	'          RX: 72.2 MBit/s',
	'          TX: 65.0 MBit/s',
	''
].join('\n');
const wifi = wifiHelpers.parseWifiAssocDump(wifiDump);

assert.strictEqual(wifi.clientRows.length, 1);
assert.strictEqual(wifi.clientRows[0].ifname, 'wlan-guest.42');
assert.strictEqual(wifi.clientRows[0].ssid, 'Guest network');
assert.strictEqual(wifi.clientRows[0].linkType, 'wifi');
assert.strictEqual(wifi.meshRows.length, 1);
assert.strictEqual(wifi.meshRows[0].ifname, 'mesh-backhaul9');
assert.strictEqual(wifi.meshRows[0].linkType, 'mesh-node');
assert.strictEqual(wifi.allRows.length, 2);

const bridgeHelpers = Function(
	'"use strict";\n' +
	extractFunction('parseBridgeMacs') + '\n' +
	extractFunction('parseBridgePortMap') + '\n' +
	'return { parseBridgeMacs, parseBridgePortMap };'
)();
const fdb = bridgeHelpers.parseBridgeMacs([
	'@@NETWORK_DEVICES_FDB\tclients.42\tlan7\tAA:BB:CC:DD:EE:03',
	'@@NETWORK_DEVICES_FDB\tguest-bridge\twlan9\tAA:BB:CC:DD:EE:04'
].join('\n'), {});

assert.strictEqual(fdb.length, 2);
assert.strictEqual(fdb[0].bridgePort, 'clients.42:lan7');
assert.strictEqual(fdb[0].bridgeIfname, 'lan7');
assert.strictEqual(fdb[1].bridgePort, 'guest-bridge:wlan9');

const addressHelpers = Function(
	'"use strict";\n' +
	extractFunction('isValidIpv4Address') + '\n' +
	extractFunction('parseLocalAddresses') + '\n' +
	extractFunction('isLocalRouterAddress') + '\n' +
	'return { parseLocalAddresses, isLocalRouterAddress };'
)();

assert.strictEqual(addressHelpers.isLocalRouterAddress('10.77.5.1', '10.77.5.1\n172.20.4.1'), true);
assert.strictEqual(addressHelpers.isLocalRouterAddress('172.20.4.1', '10.77.5.1\n172.20.4.1'), true);
assert.strictEqual(addressHelpers.isLocalRouterAddress('192.168.8.1', '10.77.5.1\n172.20.4.1'), false);

console.log('network context scenarios: PASS');
