'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const sourcePath = path.join(__dirname, '..', 'src', 'network_devices.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const statusHelperPath = '/usr/libexec/network-devices/status.sh';
const routeHelperPath = '/usr/libexec/network-devices/route_device.sh';
const accessHelperPath = '/usr/libexec/network-devices/access_control.sh';

function createHarness() {
	const state = {
		execCalls: [],
		failStatusAction: '',
		topologyGate: null,
		pollCallbacks: []
	};
	const rpc = {
		declare(spec) {
			return function() {
				const args = Array.prototype.slice.call(arguments);

				if (spec.object === 'luci-rpc' && spec.method === 'getDHCPLeases')
					return Promise.resolve({});
				if (spec.object === 'luci-rpc' && spec.method === 'getHostHints')
					return Promise.resolve({});
				if (spec.object === 'luci.blockusers' && spec.method === 'get_users')
					return Promise.resolve([]);
				if (spec.object !== 'file' || spec.method !== 'exec')
					return Promise.reject(new Error('unexpected RPC declaration'));

				const command = String(args[0] || '');
				const params = args[1] || [];
				const action = command === statusHelperPath ? String(params[0] || '') : '';

				state.execCalls.push({ command, params: params.slice() });
				if (action && action === state.failStatusAction)
					return Promise.reject(new Error('forced ' + action + ' failure'));

				if (command === routeHelperPath)
					return Promise.resolve({ stdout: '{"ok":true,"available":false,"sections":[]}' });
				if (command === accessHelperPath)
					return Promise.resolve({ stdout: '{"ok":true,"available":false,"rules":[]}' });
				if (action === 'asic-scan')
					return Promise.resolve({ stdout: '{"ok":true,"devices":[]}' });
				if (action === 'topology-snapshot') {
					const result = { stdout: JSON.stringify({
						ok: true,
						schema: 1,
						neighbors: '',
						bridge_fdb: '',
						bridge_show: '',
						wifi_assoc_all: '',
						dhcp_config: '',
						device_config: '',
						local_addresses: ''
					}) };

					return state.topologyGate
						? state.topologyGate.then(function() { return result; })
						: Promise.resolve(result);
				}
				if (action === 'traffic-stats' || action === 'tailscale')
					return Promise.resolve({ stdout: '{}' });

				return Promise.resolve({ stdout: '' });
			};
		}
	};
	const network = {
		getWifiNetworks() {
			return Promise.resolve([]);
		}
	};
	const poll = {
		add(callback, interval) {
			state.pollCallbacks.push({ callback, interval });
		}
	};
	const L = {
		resolveDefault(promise, fallback) {
			return Promise.resolve(promise).catch(function() {
				return fallback;
			});
		},
		resource(value) {
			return value;
		}
	};
	const view = {
		extend(definition) {
			return definition;
		}
	};
	const dom = {
		content() {}
	};
	const ui = {};
	const uci = {};
	const document = {
		hidden: false
	};
	const window = {};
	const E = function() {
		return {};
	};
	const factory = new Function(
		'view',
		'rpc',
		'network',
		'dom',
		'ui',
		'uci',
		'poll',
		'L',
		'E',
		'window',
		'document',
		source
	);
	const page = factory(view, rpc, network, dom, ui, uci, poll, L, E, window, document);

	return { page, state };
}

function statusActions(calls) {
	return calls.filter(function(call) {
		return call.command === statusHelperPath;
	}).map(function(call) {
		return String(call.params[0] || '');
	});
}

async function main() {
	const harness = createHarness();
	const page = harness.page;
	const state = harness.state;
	const events = [];
	let appliedSnapshots = 0;

	page.currentMeshProbeOut = '{"probes":[]}';
	page.currentTailscaleStatusOut = '{}';

	const liteData = await page.refreshDataLite();
	const firstActions = statusActions(state.execCalls);

	assert(Array.isArray(liteData), 'refreshDataLite must return the real LuCI data array');
	assert.strictEqual(liteData.isLightRefresh, true, 'refreshDataLite must mark its snapshot as light');
	assert.deepStrictEqual(liteData.refreshFailures, [], 'the complete runtime refresh must have no failures');
	assert.strictEqual(firstActions.filter(function(action) {
		return action === 'topology-snapshot';
	}).length, 1, 'the runtime refresh must request exactly one aggregate topology snapshot');
	assert(!firstActions.includes('neighbors'), 'the runtime refresh must not request neighbor state separately');
	assert(!firstActions.includes('bridge-fdb'), 'the runtime refresh must not request bridge FDB state separately');
	assert(!firstActions.includes('wifi-assoc-all'), 'the runtime refresh must not request Wi-Fi associations separately');
	assert(!firstActions.includes('tailscale'), 'the light refresh must use the cached Tailscale snapshot');

	page.claimBackgroundPollingLease = function() {
		return true;
	};
	page.refreshMeshProbeCache = function() {
		return Promise.resolve(page.makeExecResult('{"probes":[]}'));
	};
	page.applyFreshState = function(data) {
		assert.strictEqual(data.isLightRefresh, true, 'the topology poll must apply a light snapshot');
		appliedSnapshots++;
	};
	page.recordDebugEvent = function(level, category, message) {
		events.push({ level, category, message });
		return Promise.resolve();
	};
	page.deviceWrap = {};
	page.meshInnerWrap = {};
	page.infoWrap = {};

	page.startTopologyPoll();
	const topologyPoll = state.pollCallbacks.find(function(entry) {
		return entry.interval === 10;
	});

	assert(topologyPoll, 'startTopologyPoll must register its real ten-second callback');

	await topologyPoll.callback();
	assert.strictEqual(appliedSnapshots, 1, 'a complete topology snapshot must be applied');
	assert.strictEqual(page.lastTopologyPollError || '', '', 'success without a prior failure must remain clean');
	assert.deepStrictEqual(events, [], 'success without a prior failure must not log recovery');

	state.failStatusAction = 'topology-snapshot';
	await topologyPoll.callback();
	assert.strictEqual(appliedSnapshots, 1, 'an incomplete topology snapshot must not replace current state');
	assert.match(page.lastTopologyPollError, /refresh_incomplete: neighbors,bridge-fdb,bridge-show,wifi-assoc-all,dhcp-config,device-config,local-addresses/,
		'the required-source failure must remain active');
	assert(page.nextTopologyPollAt > Date.now(), 'a failed topology cycle must schedule backoff');
	assert.deepStrictEqual(events, [
		{
			level: 'WARN',
			category: 'topology',
			message: 'topology poll failed: Error: refresh_incomplete: neighbors,bridge-fdb,bridge-show,wifi-assoc-all,dhcp-config,device-config,local-addresses'
		}
	]);

	await topologyPoll.callback();
	assert.strictEqual(events.length, 1, 'a callback inside backoff must not perform another refresh');

	page.nextTopologyPollAt = 0;
	await topologyPoll.callback();
	assert.strictEqual(appliedSnapshots, 1, 'a repeated incomplete snapshot must still be rejected');
	assert.strictEqual(events.length, 1, 'a repeated identical failure must not flood the log');

	for (let index = 0; index < 12; index++) {
		page.nextTopologyPollAt = 0;
		await topologyPoll.callback();
	}
	assert.strictEqual(appliedSnapshots, 1, 'a failure storm must never replace the last complete state');
	assert.strictEqual(events.length, 1, 'a failure storm must produce one active warning');
	assert(page.topologyPollFailureCount >= 14, 'every attempted failed cycle must remain accounted for');
	assert(page.nextTopologyPollAt - Date.now() <= 61000, 'failure backoff must stay bounded at one minute');

	state.failStatusAction = '';
	page.nextTopologyPollAt = 0;
	await topologyPoll.callback();
	assert.strictEqual(appliedSnapshots, 2, 'the next complete snapshot must be applied');
	assert.strictEqual(page.lastTopologyPollError, '', 'a later success must clear the active error');
	assert.strictEqual(page.topologyPollFailureCount, 0, 'a successful cycle must reset failure backoff');
	assert.strictEqual(page.nextTopologyPollAt, 0, 'a successful cycle must clear the next-at limit');
	assert.deepStrictEqual(events[1], {
		level: 'INFO',
		category: 'topology',
		message: 'topology poll recovered'
	});

	let releaseTopology;
	const callsBeforeConcurrency = statusActions(state.execCalls).filter(function(action) {
		return action === 'topology-snapshot';
	}).length;
	state.topologyGate = new Promise(function(resolve) {
		releaseTopology = resolve;
	});
	const firstConcurrentPoll = topologyPoll.callback();
	const secondConcurrentPoll = topologyPoll.callback();
	await new Promise(function(resolve) { setImmediate(resolve); });
	const callsDuringConcurrency = statusActions(state.execCalls).filter(function(action) {
		return action === 'topology-snapshot';
	}).length;
	assert.strictEqual(callsDuringConcurrency - callsBeforeConcurrency, 1,
		'parallel callbacks must share one in-flight topology cycle');
	releaseTopology();
	await Promise.all([ firstConcurrentPoll, secondConcurrentPoll ]);
	state.topologyGate = null;
	assert.strictEqual(appliedSnapshots, 3, 'one concurrent topology cycle must apply one snapshot');

	console.log('LuCI view runtime scenarios: PASS');
}

main().catch(function(err) {
	console.error(err);
	process.exit(1);
});
