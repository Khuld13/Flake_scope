import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSafeSessionData } from './sessions.js';

test('buildSafeSessionData whitelists summary fields, scrubs secrets, and strips raw test rows', () => {
  const report = {
    sourceFiles: ['secret-repo-file.json'],
    testResults: [{ name: 'raw row', failureMessage: 'should not be saved' }],
    failureGroups: [
      {
        groupId: 'f1',
        signature: 'Auth failed for alice@corp.local token=secretvalue123',
        testNames: ['logs in'],
        occurrences: 3,
        firstSeen: '2026-01-01T00:00:00Z',
        lastSeen: '2026-01-02T00:00:00Z',
        sampleStack: 'at login (C:\\Users\\alice\\app\\auth.js:10:2)'
      }
    ],
    flakyTestScores: [
      {
        testName: 'logs in',
        suitePath: 'C:\\Users\\alice\\app\\auth.test.js',
        totalRuns: 5,
        failures: 2,
        failureRate: 0.4,
        firstFailureCommit: 'deadbeef',
        flakiness: 'flaky',
        correlations: ['Fails on macos']
      },
      {
        testName: 'weird',
        suitePath: 'a.test.js',
        totalRuns: 'NaN',
        failures: Infinity,
        failureRate: null,
        flakiness: 'unexpected-value',
        correlations: []
      }
    ]
  };
  const safe = buildSafeSessionData(report, {
    totalRuns: 5,
    totalTests: 10,
    totalFailures: 2,
    passed: 8,
    skipped: 0,
    flakyTestsCount: 1,
    estimatedHoursWasted: 0.33,
    rerunMinutes: 10
  });
  const serialized = JSON.stringify(safe);
  assert.deepEqual(Object.keys(safe).sort(), ['failureGroups', 'kpis', 'scores']);
  assert.equal(serialized.includes('secret-repo-file.json'), false);
  assert.equal(serialized.includes('should not be saved'), false);
  assert.equal(serialized.includes('alice@corp.local'), false);
  assert.equal(serialized.includes('secretvalue123'), false);
  assert.equal(serialized.includes('C:\\Users\\alice'), false);
  assert.equal(safe.scores[1].totalRuns, 0);
  assert.equal(safe.scores[1].failures, 0);
  assert.equal(safe.scores[1].flakiness, 'stable');
});

test('buildSafeSessionData caps failureGroups at 500 and scores at 1000 to satisfy Firestore rules', () => {
  const report = {
    failureGroups: Array.from({ length: 550 }, (_, index) => ({
      groupId: `g-${index}`,
      signature: `Error ${index}`,
      testNames: ['t'],
      occurrences: 1
    })),
    flakyTestScores: Array.from({ length: 1050 }, (_, index) => ({
      testName: `test-${index}`,
      suitePath: 'suite.test.js',
      totalRuns: 1,
      failures: 0,
      failureRate: 0,
      flakiness: 'stable'
    }))
  };
  const safe = buildSafeSessionData(report, {});
  assert.equal(safe.failureGroups.length, 500);
  assert.equal(safe.scores.length, 1000);
});
