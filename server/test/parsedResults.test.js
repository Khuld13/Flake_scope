import test from 'node:test';
import assert from 'node:assert/strict';
import { validateParsedResults } from '../src/services/importTestRun.js';

test('accepts and bounds clean parsed test results', () => {
  const results = validateParsedResults([{ name: 'works', suitePath: 'src/a.test.js', status: 'passed', durationMs: 12 }]);
  assert.deepEqual(results, [{ name: 'works', suitePath: 'src/a.test.js', status: 'passed', durationMs: 12, failureMessage: '' }]);
});

test('rejects empty, oversized, and invalid result payloads', () => {
  assert.throws(() => validateParsedResults([]), /did not contain/);
  assert.throws(() => validateParsedResults(Array(10001).fill({ name: 'x', suitePath: 'a', status: 'passed' })), /10,000/);
  assert.throws(() => validateParsedResults([{ name: 'x', suitePath: 'a', status: 'unknown' }]), /invalid name, suite, or status/);
});
