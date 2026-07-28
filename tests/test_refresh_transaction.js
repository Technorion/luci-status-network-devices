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

function extractMethod(name) {
	const methodStart = source.indexOf('\t' + name + ': function(');
	const bodyStart = source.indexOf('{', methodStart);
	let depth = 0;

	assert(methodStart >= 0 && bodyStart > methodStart, name + ' method must exist');
	for (let i = bodyStart; i < source.length; i++) {
		if (source[i] === '{')
			depth++;
		else if (source[i] === '}')
			depth--;

		if (depth === 0)
			return source.slice(methodStart, i + 1);
	}

	throw new Error('unterminated method: ' + name);
}

const transaction = Function(
	'"use strict";\n' +
	extractFunction('refreshSource') + '\n' +
	extractFunction('collectRefreshSources') + '\n' +
	'return { refreshSource, collectRefreshSources };'
)();

async function main() {
	const complete = await transaction.collectRefreshSources([
		transaction.refreshSource('dhcp-leases', Promise.resolve({ leases: [ 1 ] }), {}, true),
		transaction.refreshSource('access-control', Promise.resolve({ ok: true }), {}, false)
	]);

	assert.deepStrictEqual(complete[0], { leases: [ 1 ] });
	assert.deepStrictEqual(complete[1], { ok: true });
	assert.deepStrictEqual(complete.refreshFailures, []);

	const optionalFallback = await transaction.collectRefreshSources([
		transaction.refreshSource('dhcp-leases', Promise.resolve({ leases: [ 1 ] }), {}, true),
		transaction.refreshSource('access-control', Promise.reject(new Error('timeout')), { ok: false }, false)
	]);

	assert.deepStrictEqual(optionalFallback[1], { ok: false });
	assert.deepStrictEqual(optionalFallback.refreshFailures, [ 'access-control' ]);

	let rejected = null;
	try {
		await transaction.collectRefreshSources([
			transaction.refreshSource('dhcp-leases', Promise.resolve({ leases: [ 1 ] }), {}, true),
			transaction.refreshSource('neighbors', Promise.reject(new Error('timeout')), { stdout: '' }, true)
		]);
	}
	catch (err) {
		rejected = err;
	}

	assert(rejected, 'an incomplete critical refresh must be rejected');
	assert.strictEqual(rejected.code, 'refresh_incomplete');
	assert.deepStrictEqual(rejected.refreshFailures, [ 'neighbors' ]);

	[ 'refreshData', 'refreshDataLite' ].forEach(function(name) {
		const method = extractMethod(name);

		assert(method.includes('return collectRefreshSources(['),
			name + ' must use the transactional collector');
		assert(method.includes("refreshSource('dhcp-leases'") &&
			method.includes("refreshSource('neighbors'") &&
			method.includes("refreshSource('wifi-assoc-all'") &&
			method.includes("refreshSource('device-config'"),
		name + ' must guard the identity and topology sources');
		assert(!method.includes('L.resolveDefault(callLuciDHCPLeases()'),
			name + ' must not silently replace a failed DHCP source');
		assert(method.includes('var topologySnapshot = callTopologySnapshot();'),
			name + ' must share one aggregate topology request');
		[ 'neighbors', 'bridge-fdb', 'bridge-show', 'wifi-assoc-all', 'dhcp-config', 'device-config', 'local-addresses' ].forEach(function(action) {
			assert(!method.includes("callStatus('" + action + "')"),
				name + ' must not request ' + action + ' separately');
		});
	});

	console.log('refresh transaction scenarios: PASS');
}

main().catch(function(err) {
	console.error(err);
	process.exit(1);
});
