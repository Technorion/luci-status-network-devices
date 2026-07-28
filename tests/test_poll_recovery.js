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
	extractFunction('recordPollFailure') + '\n' +
	extractFunction('recordPollRecovery') + '\n' +
	'return { recordPollFailure, recordPollRecovery };'
)();

const events = [];
const owner = {
	lastTopologyPollError: '',
	recordDebugEvent(level, category, message) {
		events.push({ level, category, message });
	}
};

helpers.recordPollFailure(owner, 'lastTopologyPollError', 'topology', 'topology poll failed', new Error('timeout'));
assert.strictEqual(owner.lastTopologyPollError, 'Error: timeout',
	'the failure must remain active until a later successful cycle');
assert.deepStrictEqual(events, [
	{ level: 'WARN', category: 'topology', message: 'topology poll failed: Error: timeout' }
]);

helpers.recordPollFailure(owner, 'lastTopologyPollError', 'topology', 'topology poll failed', new Error('timeout'));
assert.strictEqual(events.length, 1, 'the same persistent failure must not flood the log');
assert.strictEqual(owner.lastTopologyPollError, 'Error: timeout',
	'a repeated failure must not clear the active error');

helpers.recordPollRecovery(owner, 'lastTopologyPollError', 'topology', 'topology poll recovered');
assert.strictEqual(owner.lastTopologyPollError, '', 'a successful cycle must clear the active error');
assert.deepStrictEqual(events[1], {
	level: 'INFO',
	category: 'topology',
	message: 'topology poll recovered'
});

helpers.recordPollRecovery(owner, 'lastTopologyPollError', 'topology', 'topology poll recovered');
assert.strictEqual(events.length, 2, 'success without an earlier failure must not log recovery');

[ 'startLiveSpeedPoll', 'startTopologyPoll', 'startHistoryPoll' ].forEach(function(name) {
	const method = extractMethod(name);

	assert(method.includes('recordPollFailure('), name + ' must preserve a failed state');
	assert(method.includes('recordPollRecovery('), name + ' must recover only on success');
	assert(!method.includes('poll recovered\');\n\t\t\t\t\tself.last'),
		name + ' must not clear the error in an unconditional continuation');
});

console.log('poll recovery scenarios: PASS');
