import assert from 'node:assert/strict';
import test from 'node:test';
import { runSuite, summarize } from './harness.mjs';
import { createChatAdapter, createChatClient } from './chat.mjs';
import { gradeTask, validateSuite } from './spec.mjs';

const task = { id: 'sample', description: 'two independent observations', adapter: 'local-test', input: {}, threshold: 0.5,
  graders: [{ id: 'output', type: 'json-equals', path: ['value'], expected: null },
    { id: 'stored', type: 'state-equals', path: ['stored'], expected: true, required: true }] };
const suite = { schemaVersion: 1, id: 'sample-suite', kind: 'regression', trials: 2, tasks: [task] };

test('weighted score never bypasses a required outcome check and missing is distinct from null', async () => {
  const absent = await gradeTask(task, { answer: '{}', transcript: [], outcome: { stored: true } });
  assert.equal(absent.status, 'passed');
  assert.equal(absent.score, 0.5);
  const blocked = await gradeTask(task, { answer: '{"value":null}', transcript: [], outcome: { stored: false } });
  assert.equal(blocked.status, 'failed');
  assert.equal(blocked.score, 0.5);
  assert.throws(() => validateSuite({ ...suite, tasks: [task, task] }), /duplicate/);
});

test('records two isolated trials, separates incomplete grades, and computes sampling metrics', async () => {
  const scratch = new Set();
  const observed = await runSuite(suite, { k: 2, adapters: { 'local-test': async (input, trial) => {
    assert.deepEqual(input, {});
    input.changed = true;
    scratch.add(trial.scratch);
    return { answer: '{"value":null}', transcript: [{ type: 'observation' }], outcome: { stored: trial.trial === 1 } };
  } } });
  assert.equal(scratch.size, 2);
  assert.equal(observed.summary.passAtK, 1);
  assert.equal(observed.summary.passAllK, 0);
  assert.equal(summarize([observed.trials[0], { ...observed.trials[1], status: 'error' }], 1).passAtK, null);
  assert.equal((await gradeTask({ graders: [{ id: 'review', type: 'human-rubric' }] }, observed.trials[0])).status, 'ungraded');
});

test('fixture tools produce transcript and state, while the shared budget shrinks', async () => {
  let call = 0;
  const adapter = createChatAdapter(async request => {
    call++;
    if (call === 1) return { body: { choices: [{ message: { tool_calls: [{ id: 'one', function: { name: 'get', arguments: '{"id":1}' } }] } }], usage: { completion_tokens: 4 } } };
    assert.equal(request.max_tokens, 6);
    assert.deepEqual(JSON.parse(request.messages.at(-1).content), { observed: true });
    return { body: { choices: [{ message: { content: 'done' }, finish_reason: 'stop' }], usage: { completion_tokens: 2 } } };
  });
  const output = await adapter({ messages: [{ role: 'user', content: 'Look up record 1' }], maxTurns: 2,
    settings: { max_tokens: 10 }, tools: [{ function: { name: 'get' } }],
    fixtureSteps: [{ id: 'record', tool: 'get', args: { id: 1 }, result: { observed: true } }] }, { model: 'test' });
  assert.deepEqual(output.outcome, { completedSteps: ['record'], invalidCalls: 0 });
  assert.equal(output.metrics.completion_tokens, 6);
  assert.equal(output.transcript.find(event => event.type === 'tool').name, 'get');
  assert.throws(() => createChatClient({ baseUrl: 'https://example.com/v1' }), /allow-remote/);
});
