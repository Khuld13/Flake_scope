import test from 'node:test';
import assert from 'node:assert/strict';
import { scrubLog } from './privacyScrubber.js';

test('masks common credentials, JWTs, email, IP, internal host and home paths', () => {
  const source = 'token=supersecret123 email dev@example.com ip 10.20.30.40 host db.internal path C:\\Users\\alice\\repo\\test.js';
  const result = scrubLog(source);
  for (const value of ['supersecret123', 'dev@example.com', '10.20.30.40', 'db.internal', 'C:\\Users\\alice']) {
    assert.equal(result.text.includes(value), false, `${value} should be removed`);
  }
  assert.deepEqual(result.findings.map(({ type }) => type), ['TOKEN', 'EMAIL', 'IP', 'HOST', 'PATH']);
});

test('masks bearer style GitHub tokens and password-bearing URLs', () => {
  const result = scrubLog('ghp_123456789012345678901234567890 and https://alice:hunter2@example.com/api');
  assert.equal(result.text.includes('ghp_123456789012345678901234567890'), false);
  assert.equal(result.text.includes('hunter2'), false);
});

test('preserves ordinary log text and reports no findings', () => {
  const result = scrubLog('FAIL src/foo.test.js timeout after 5000ms');
  assert.equal(result.text, 'FAIL src/foo.test.js timeout after 5000ms');
  assert.deepEqual(result.findings, []);
});

test('uses stable numbered placeholders and returns category redaction totals', () => {
  const result = scrubLog('Bearer abcdefghijklmnop and Bearer abcdefghijklmnop\nemail x@y.example x@y.example\n::add-mask::AKIA1234567890ABCDEF');
  assert.equal(result.text.match(/<TOKEN_1>/g)?.length, 2);
  assert.equal(result.text.match(/<EMAIL_1>/g)?.length, 2);
  assert.equal(result.redactionSummary.totalRedactions, 5);
  assert.deepEqual(result.redactionSummary.categories.map(({ type, count }) => [type, count]), [['TOKEN', 3], ['EMAIL', 2]]);
});
