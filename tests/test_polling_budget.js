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

const helpers = Function(
	'"use strict";\n' +
	extractFunction('parseJsonSafe') + '\n' +
	extractFunction('shouldRefreshTailscaleStatus') + '\n' +
	extractFunction('makeBackgroundPollingLease') + '\n' +
	extractFunction('backgroundPollingLeaseCanBeClaimed') + '\n' +
	'var TOPOLOGY_POLL_INTERVAL = 10;\n' +
	'var TOPOLOGY_POLL_MAX_BACKOFF = 60;\n' +
	extractFunction('topologyPollBackoffSeconds') + '\n' +
	'return { shouldRefreshTailscaleStatus, makeBackgroundPollingLease, backgroundPollingLeaseCanBeClaimed, topologyPollBackoffSeconds };'
)();

const now = 100000;

assert.strictEqual(helpers.shouldRefreshTailscaleStatus(false, 0, now, 15), false,
	'hidden Tailscale rows must not trigger status polling');
assert.strictEqual(helpers.shouldRefreshTailscaleStatus(true, now - 14000, now, 15), false,
	'a fresh Tailscale snapshot must be reused');
assert.strictEqual(helpers.shouldRefreshTailscaleStatus(true, now - 15000, now, 15), true,
	'a visible stale Tailscale snapshot must be refreshed');
assert.strictEqual(helpers.shouldRefreshTailscaleStatus(true, 0, now, 15), true,
	'enabling Tailscale must request an initial fresh snapshot');

const lease = helpers.makeBackgroundPollingLease('tab-a', now, 8000);
assert.strictEqual(helpers.backgroundPollingLeaseCanBeClaimed(lease, 'tab-a', now + 1000), true,
	'the current owner must be able to renew its lease');
assert.strictEqual(helpers.backgroundPollingLeaseCanBeClaimed(JSON.stringify(lease), 'tab-b', now + 1000), false,
	'a background tab must not duplicate an active lease');
assert.strictEqual(helpers.backgroundPollingLeaseCanBeClaimed(lease, 'tab-b', now + 8000), true,
	'an expired lease must be recoverable');
assert.strictEqual(helpers.backgroundPollingLeaseCanBeClaimed(lease, 'tab-b', now + 7999), false,
	'an unexpired lease must never be stolen by another visible tab');
assert.strictEqual(helpers.topologyPollBackoffSeconds(1, 0), 10,
	'the first topology failure must retain the base retry delay');
assert.strictEqual(helpers.topologyPollBackoffSeconds(2, 0), 20,
	'repeated topology failures must back off exponentially');
assert.strictEqual(helpers.topologyPollBackoffSeconds(9, 1), 60,
	'topology backoff plus jitter must remain capped');

const liteRefresh = extractMethod('refreshDataLite');
const livePoll = extractMethod('startLiveSpeedPoll');
const topologyPoll = extractMethod('startTopologyPoll');
const historyPoll = extractMethod('startHistoryPoll');

assert(!liteRefresh.includes("callStatus('tailscale')"),
	'the topology cycle must reuse the cached Tailscale snapshot');
assert(livePoll.includes('refreshTailscaleStatusIfDue()'),
	'the live cycle must use the rate-limited Tailscale refresh');
assert(source.includes('var LIVE_SPEED_POLL_INTERVAL = 2;'),
	'local live traffic must retain the two-second refresh interval');
assert(source.includes('var TAILSCALE_POLL_INTERVAL = 15;'),
	'Tailscale must use a separate slower interval');
assert(topologyPoll.includes('nextTopologyPollAt') &&
	topologyPoll.includes('topologyPollFailureCount') &&
	topologyPoll.includes('topologyPollBackoffSeconds('),
	'topology polling must back off after repeated failures');
[ livePoll, topologyPoll, historyPoll ].forEach(function(method) {
	assert(method.includes('claimBackgroundPollingLease()'),
		'all recurring data cycles must be owned by one browser tab');
});

console.log('polling budget scenarios: PASS');
