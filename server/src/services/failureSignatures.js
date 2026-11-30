import { createHash } from 'node:crypto';
import { FailureSignature } from '../models/FailureSignature.js';

export function normalizeFailureMessage(message) {
  return String(message || '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^at\s/.test(line) && !/^[-=]{3,}$/.test(line))
    .slice(0, 4)
    .join(' ')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '<id>')
    .replace(/\b0x[0-9a-f]{6,}\b/gi, '<address>')
    .replace(/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?Z?\b/g, '<timestamp>')
    .replace(/\b\d{5,}\b/g, '<number>')
    .replace(/\s+/g, ' ')
    .slice(0, 800);
}

export function fingerprintFailureMessage(message, framework = '') {
  const normalizedMessage = normalizeFailureMessage(message);
  if (!normalizedMessage) return '';
  return createHash('sha256').update(`${String(framework).toLowerCase()}\n${normalizedMessage}`).digest('hex');
}

export async function recordFailureSignature({ message, repository, workspaceId, testCase, runId, observedAt }) {
  const normalizedMessage = normalizeFailureMessage(message);
  if (!normalizedMessage) return '';

  const fingerprint = fingerprintFailureMessage(message, testCase.framework);
  let signature = await FailureSignature.findOne({ workspaceId, fingerprint });
  if (!signature) {
    signature = new FailureSignature({
      fingerprint,
      workspaceId,
      summary: normalizedMessage.split(/[.!?](?:\s|$)/)[0].slice(0, 180) || 'Test failure',
      normalizedMessage,
      sampleMessage: String(message).slice(0, 6000),
      occurrences: 0,
      repositories: [],
      tests: [],
      runs: [],
      firstSeenAt: observedAt,
      lastSeenAt: observedAt
    });
  }

  signature.occurrences += 1;
  signature.lastSeenAt = observedAt;
  if (!signature.repositories.includes(repository)) signature.repositories.push(repository);
  if (!signature.runs.some((id) => String(id) === String(runId))) {
    signature.runs.push(runId);
    signature.runs = signature.runs.slice(-100);
  }
  let test = signature.tests.find((item) => String(item.testCaseId) === String(testCase._id));
  if (!test) {
    signature.tests.push({ testCaseId: testCase._id, name: testCase.name, filePath: testCase.filePath, occurrences: 0, lastSeenAt: observedAt });
    test = signature.tests.at(-1);
  }
  test.occurrences += 1;
  test.lastSeenAt = observedAt;
  await signature.save();
  return fingerprint;
}
