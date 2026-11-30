import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_EXECUTION_LABELS,
  AI_MODES,
  analyzeFailureCause,
  buildCloudAiPayload,
  getAiSetupStatus,
  summarizeFailureGroup
} from './hybridAi.js';

test('getAiSetupStatus reports unconfigured status and default cloud model without env', () => {
  const status = getAiSetupStatus();
  assert.equal(status.configured, false);
  assert.equal(status.appCheckConfigured, false);
  assert.equal(status.cloudModel, 'gemini-3.5-flash-lite');
});

test('buildCloudAiPayload scrubs sensitive values and attaches computed failure facts', () => {
  const group = {
    groupId: 'failure-1',
    signature: 'Error for user dev@example.com with token=supersecret123',
    sampleStack: 'at check (C:\\Users\\alice\\repo\\auth.test.js:12:4)\nBearer ghp_123456789012345678901234567890',
    testNames: ['auth test']
  };
  const scores = [
    {
      testName: 'auth test',
      failureRate: 0.4,
      firstFailureCommit: 'abc1234',
      correlations: ['Fails more often on ubuntu-latest (60% of observed runs)']
    }
  ];
  const { payload, redactionSummary } = buildCloudAiPayload(group, scores);
  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes('dev@example.com'), false);
  assert.equal(serialized.includes('supersecret123'), false);
  assert.equal(serialized.includes('ghp_123456789012345678901234567890'), false);
  assert.equal(serialized.includes('C:\\Users\\alice'), false);
  assert.equal(payload.facts.failureRate, 0.4);
  assert.equal(payload.facts.firstFailureCommit, 'abc1234');
  assert.equal(payload.facts.correlations.length, 1);
  assert.ok(redactionSummary.totalRedactions >= 4);
});

test('summarizeFailureGroup stays local in only_on_device mode when LanguageModel is absent', async () => {
  const hadLanguageModel = Object.hasOwn(globalThis, 'LanguageModel');
  const previous = globalThis.LanguageModel;
  if (hadLanguageModel) delete globalThis.LanguageModel;
  try {
    const result = await summarizeFailureGroup(
      { groupId: 'g1', signature: 'Expected 200 received 503' },
      { mode: AI_MODES.ONLY_ON_DEVICE }
    );
    assert.equal(result.executionMode, AI_EXECUTION_LABELS.LOCAL);
    assert.match(result.error, /Gemini Nano is not available/i);
  } finally {
    if (hadLanguageModel) globalThis.LanguageModel = previous;
  }
});

test('summarizeFailureGroup validates signature, mode, and unconfigured Firebase safely', async () => {
  const empty = await summarizeFailureGroup({ groupId: 'g1', signature: '' });
  assert.equal(empty.executionMode, AI_EXECUTION_LABELS.LOCAL);
  assert.match(empty.error, /no signature/i);

  const badMode = await summarizeFailureGroup({ groupId: 'g1', signature: 'Boom' }, { mode: 'invalid' });
  assert.equal(badMode.executionMode, AI_EXECUTION_LABELS.LOCAL);
  assert.match(badMode.error, /supported AI mode/i);

  const unconfigured = await summarizeFailureGroup({ groupId: 'g1', signature: 'Boom' }, { mode: AI_MODES.ONLY_IN_CLOUD });
  assert.equal(unconfigured.executionMode, AI_EXECUTION_LABELS.LOCAL);
  assert.match(unconfigured.error, /Firebase AI is not configured/i);
});

test('analyzeFailureCause blocks cloud analysis in only_on_device mode and handles missing config', async () => {
  const blocked = await analyzeFailureCause(
    { groupId: 'g1', signature: 'Timeout after 5000ms' },
    [],
    { mode: AI_MODES.ONLY_ON_DEVICE }
  );
  assert.equal(blocked.executionMode, AI_EXECUTION_LABELS.LOCAL);
  assert.match(blocked.error, /disabled/i);

  const unconfigured = await analyzeFailureCause(
    { groupId: 'g1', signature: 'Timeout after 5000ms' },
    [],
    { mode: AI_MODES.PREFER_ON_DEVICE }
  );
  assert.equal(unconfigured.executionMode, AI_EXECUTION_LABELS.LOCAL);
  assert.match(unconfigured.error, /Firebase AI is not configured/i);
});
