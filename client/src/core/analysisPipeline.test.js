import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeReports } from './analysisPipeline.js';
import { normalizeErrorMessage, tokenSimilarity } from './normalizer.js';
import { groupFailures } from './grouper.js';
import { scoreFlakyTests } from './scorer.js';

test('normalizes volatile values and compares signatures by tokens', () => {
  const signature = normalizeErrorMessage('Timeout after 500ms at C:\\Users\\sam\\repo\\a.test.js id 123e4567-e89b-12d3-a456-426614174000 0xabc');
  assert.match(signature, /<n>/);
  assert.match(signature, /<path>/);
  assert.match(signature, /<uuid>/);
  assert.match(signature, /<addr>/);
  assert.ok(tokenSimilarity('expected value <n> received <n>', 'expected value <n> received <n>') === 1);
});

test('groups identical errors and merges close normalized signatures', () => {
  const groups = groupFailures([
    { runId: 'a', testName: 'one', status: 'failed', errorMessage: 'Expected 2 but received 3', timestamp: '2026-01-01T00:00:00Z' },
    { runId: 'b', testName: 'two', status: 'failed', errorMessage: 'Expected 4 but received 5', timestamp: '2026-01-03T00:00:00Z' },
    { runId: 'c', testName: 'three', status: 'failed', errorMessage: 'Database connection refused after timeout' }
  ]);
  assert.equal(groups.length, 2);
  const common = groups.find((group) => group.occurrences === 2);
  assert.deepEqual(common.testNames.sort(), ['one', 'two']);
  assert.equal(common.firstSeen, '2026-01-01T00:00:00.000Z');
  assert.equal(common.lastSeen, '2026-01-03T00:00:00.000Z');
});

test('scores per test across runs and estimates rerun time', () => {
  const results = [
    { runId: '1', testName: 'mixed', suitePath: 'a', status: 'passed', durationMs: 10 },
    { runId: '2', testName: 'mixed', suitePath: 'a', status: 'failed', durationMs: 50, commit: 'abc', runner: 'linux' },
    { runId: '1', testName: 'stable', suitePath: 'a', status: 'passed' },
    { runId: '2', testName: 'stable', suitePath: 'a', status: 'passed' },
    { runId: '3', testName: 'broken', suitePath: 'a', status: 'failed' },
    { runId: '4', testName: 'broken', suitePath: 'a', status: 'failed' }
  ];
  const score = scoreFlakyTests(results, { rerunMinutes: 15 });
  assert.equal(score.estimatedHoursWasted, 0.75);
  assert.equal(score.scores.find((item) => item.testName === 'mixed').flakiness, 'flaky');
  assert.equal(score.scores.find((item) => item.testName === 'mixed').firstFailureCommit, 'abc');
  assert.equal(score.scores.find((item) => item.testName === 'stable').flakiness, 'stable');
  assert.equal(score.scores.find((item) => item.testName === 'broken').flakiness, 'broken');
});

test('runs end-to-end analysis on scrubbed local reports only', () => {
  const raw = JSON.stringify({ testResults: [{ name: '/home/alice/project/a.test.js', assertionResults: [
    { fullName: 'rejects token', status: 'failed', failureMessages: ['token=secret-value Expected 1, received 2'] }
  ] }] });
  const result = analyzeReports([{ name: 'jest.json', text: raw }], { runId: 'local-1' });
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes('secret-value'), false);
  assert.equal(result.testResults.length, 1);
  assert.equal(result.failureGroups.length, 1);
  assert.equal(result.redactionSummary.totalRedactions, 2);
  assert.ok(result.scrubbedPreview.includes('<TOKEN_1>'));
});

test('assigns distinct runIds across multi-file imports so flakiness is scored across files', () => {
  const passReport = JSON.stringify({
    testResults: [{ name: 'a.test.js', assertionResults: [{ fullName: 'intermittent test', status: 'passed' }] }]
  });
  const failReport = JSON.stringify({
    testResults: [{ name: 'a.test.js', assertionResults: [{ fullName: 'intermittent test', status: 'failed', failureMessages: ['Timeout'] }] }]
  });
  const result = analyzeReports(
    [{ name: 'run-1.json', text: passReport }, { name: 'run-2.json', text: failReport }],
    { runId: 'local-batch' }
  );
  assert.equal(result.flakyTestScores.length, 1);
  assert.equal(result.flakyTestScores[0].totalRuns, 2);
  assert.equal(result.flakyTestScores[0].failures, 1);
  assert.equal(result.flakyTestScores[0].flakiness, 'flaky');
});
