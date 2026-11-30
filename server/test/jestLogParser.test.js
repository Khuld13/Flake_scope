import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTestLog } from '../src/services/jestLogParser.js';

test('parses Jest JSON assertion results and suite paths', () => {
  const report = {
    testResults: [{
      name: 'src/api/client.test.js',
      assertionResults: [
        { fullName: 'retries a failed request', status: 'failed', duration: 17, failureMessages: ['Error: timed out'] },
        { fullName: 'uses cached response', status: 'passed', duration: 3, failureMessages: [] },
        { fullName: 'skips legacy endpoint', status: 'pending', failureMessages: [] }
      ]
    }]
  };

  assert.deepEqual(parseTestLog(JSON.stringify(report)), [
    { name: 'retries a failed request', suitePath: 'src/api/client.test.js', status: 'failed', durationMs: 17, failureMessage: 'Error: timed out' },
    { name: 'uses cached response', suitePath: 'src/api/client.test.js', status: 'passed', durationMs: 3, failureMessage: '' },
    { name: 'skips legacy endpoint', suitePath: 'src/api/client.test.js', status: 'skipped', durationMs: 0, failureMessage: '' }
  ]);
});

test('parses verbose Jest and Vitest text output', () => {
  const results = parseTestLog([
    'FAIL src/auth/session.test.ts',
    '  ✕ creates session with a stale token (1.5 s)',
    'PASS src/search/SearchPanel.test.tsx',
    '  ✓ renders empty results (5 ms)'
  ].join('\n'));

  assert.equal(results.length, 2);
  assert.deepEqual(results.map(({ suitePath, name, status, durationMs }) => ({ suitePath, name, status, durationMs })), [
    { suitePath: 'src/auth/session.test.ts', name: 'creates session with a stale token', status: 'failed', durationMs: 1500 },
    { suitePath: 'src/search/SearchPanel.test.tsx', name: 'renders empty results', status: 'passed', durationMs: 5 }
  ]);
});

test('rejects empty and unsupported input with actionable messages', () => {
  assert.throws(() => parseTestLog('   '), /Choose a non-empty test log file/);
  assert.throws(() => parseTestLog('all tests failed'), /No test results found/);
});
