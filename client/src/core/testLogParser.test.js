import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTestLog } from './testLogParser.js';

test('parses Jest JSON into result objects', () => {
  const source = JSON.stringify({ testResults: [{ name: 'src/a.test.js', assertionResults: [
    { fullName: 'math adds', status: 'passed', duration: 7 },
    { fullName: 'math subtracts', status: 'failed', failureMessages: ['Expected 1, received 2'] }
  ] }] });
  assert.deepEqual(parseTestLog(source).map(({ name, status }) => ({ name, status })), [
    { name: 'math adds', status: 'passed' }, { name: 'math subtracts', status: 'failed' }
  ]);
});

test('parses Jest and Vitest terminal summaries and skips', () => {
  const results = parseTestLog('FAIL src/math.test.js\n  ✓ adds (3 ms)\n  ✕ subtracts (1 ms)\n  ○ pending test');
  assert.deepEqual(results.map(({ status }) => status), ['passed', 'failed', 'skipped']);
  assert.equal(results[0].suitePath, 'src/math.test.js');
});

test('reports unsupported reports clearly', () => {
  assert.throws(() => parseTestLog('not a test report'), /No test results found/);
});

test('parses multi-run CI output with timestamps, commits, runner and failure details', () => {
  const source = [
    '\u001b[31mFAIL\u001b[0m src/a.test.js',
    '2026-06-01T10:00:00Z GITHUB_SHA=abcdef1234567890',
    'runner: ubuntu-latest',
    '✓ accepts input (12 ms)',
    '✕ rejects input (0.5 s)',
    'Expected true to be false',
    '    at Object.<anonymous> (src/a.test.js:22:4)',
    '==== test run #2 ====',
    'FAIL src/b.test.js',
    '✓ works (3 ms)'
  ].join('\n');
  const results = parseTestLog(source, { runId: 'workflow-7' });
  assert.equal(results.length, 3);
  assert.equal(results[0].status, 'passed');
  assert.equal(results[1].status, 'failed');
  assert.match(results[1].errorMessage, /Expected true/);
  assert.match(results[1].stackTrace, /at Object/);
  assert.equal(results[1].durationMs, 500);
  assert.equal(results[1].commit, 'abcdef1234567890');
  assert.equal(results[1].runner, 'ubuntu-latest');
  assert.equal(results[1].timestamp, '2026-06-01T10:00:00.000Z');
  assert.notEqual(results[1].runId, results[2].runId);
});

test('parses pytest output with durations and canonical fields', () => {
  const [result] = parseTestLog('tests/test_api.py::test_retries FAILED [ 1.25s ]', { runId: 'ci-1', runner: 'Pytest' });
  assert.equal(result.testName, 'test_retries');
  assert.equal(result.suitePath, 'tests/test_api.py');
  assert.equal(result.status, 'failed');
  assert.equal(result.durationMs, 1250);
  assert.equal(result.runId, 'ci-1');
});
