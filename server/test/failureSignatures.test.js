import test from 'node:test';
import assert from 'node:assert/strict';
import { fingerprintFailureMessage, normalizeFailureMessage } from '../src/services/failureSignatures.js';

test('normalizes stack frames and volatile long IDs', () => {
  const message = 'TypeError: request 938472 failed\n    at run (C:\\agent\\src\\test.js:120:8)\n    at processTicksAndRejections (node:internal/process/task_queues:95:5)';
  assert.equal(normalizeFailureMessage(message), 'TypeError: request <number> failed');
});

test('groups the same normalized failure and separates different runners', () => {
  const first = 'Error: operation 981273 failed\n    at run (C:\\a\\test.js:2:3)';
  const second = 'Error: operation 782321 failed\n    at run (D:\\b\\test.js:52:7)';
  assert.equal(fingerprintFailureMessage(first, 'Jest'), fingerprintFailureMessage(second, 'jest'));
  assert.notEqual(fingerprintFailureMessage(first, 'Jest'), fingerprintFailureMessage(second, 'Vitest'));
  assert.equal(fingerprintFailureMessage('', 'Jest'), '');
});
