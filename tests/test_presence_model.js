'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const sourcePath = path.join(__dirname, '..', 'src', 'network_devices.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const start = source.indexOf('function isRealtimeSource(source)');
const end = source.indexOf('function markSource(entry, source)');

assert(start >= 0 && end > start, 'presence classifier block must exist');
const classifyPresenceEvidence = Function(
	'"use strict";\n' + source.slice(start, end) + '\nreturn classifyPresenceEvidence;'
)();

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

const isMeshProbeDataFresh = Function(
	'"use strict";\n' + extractFunction('isMeshProbeDataFresh') + '\nreturn isMeshProbeDataFresh;'
)();

function classify(sources, extra) {
	const row = Object.assign({ sources: sources || {} }, extra || {});
	return classifyPresenceEvidence(row);
}

assert.deepStrictEqual(classify({ bridge: true }).state, 'historical');
assert.strictEqual(classify({ bridge: true }).online, false);
assert.strictEqual(classify({ bridge: true, lease: true }).online, false);
assert.deepStrictEqual(classify({ bridge: true, 'neigh-stale': true }).state, 'recent');
assert.strictEqual(classify({ 'mesh-client-stale': true }).online, false);
assert.strictEqual(classify({ 'mesh-client': true }).online, true);
assert.strictEqual(classify({ wifi: true }).online, true);
assert.strictEqual(classify({ neigh: true }).online, true);
assert.strictEqual(classify({ scan: true }).online, true);
assert.strictEqual(classify({ relay: true }).online, true);
assert.strictEqual(classify({ tailscale: true }, { tailscaleOnline: false }).online, false);
assert.strictEqual(classify({ tailscale: true }, { tailscaleOnline: true }).online, true);
assert.strictEqual(classify({ static: true }, {
	isMeshNode: true,
	meshNodeProbeFresh: false,
	meshNodeAuthOk: true
}).online, false);
assert.strictEqual(classify({ static: true }, {
	isMeshNode: true,
	meshNodeProbeFresh: true,
	meshNodeAuthOk: true
}).online, true);
assert.strictEqual(isMeshProbeDataFresh({ cache_status: 'fresh' }), true);
assert.strictEqual(isMeshProbeDataFresh({ cache_status: 'refreshing', generated_at: 100 }), false);
assert.strictEqual(isMeshProbeDataFresh({ cache_status: 'stale_refreshing', generated_at: 100 }), false);
assert.strictEqual(isMeshProbeDataFresh({ generated_at: 100 }), true);
assert.strictEqual(isMeshProbeDataFresh({}), false);

assert(source.includes("markSource(row, 'mesh-client-stale')"),
	'stale repeater clients must be marked separately');
assert(source.includes('probeFresh: cacheFresh'),
	'probe freshness must be propagated into client and node maps');
assert(!/source === 'neigh' \|\| source === 'bridge'/.test(source),
	'bridge FDB must not be a realtime source');
assert(!extractFunction('applyMeshClientRows').includes('isTailnetRow(row) || row.isMeshNode'),
	'fresh probe clients must remain authoritative for registered downstream repeaters');
assert(extractFunction('applyMeshDownstreamWiredRows').includes('isTailnetRow(row) || row.isMeshNode'),
	'bridge-port inference must not reparent a registered repeater');
assert(extractFunction('applyMeshDownstreamWiredRows').includes("row.linkType === 'wired' && hasConfiguredMeshNodePresence(row)"),
	'a freshly confirmed wired repeater must remain eligible as a downstream parent');

console.log('presence model scenarios: PASS');
