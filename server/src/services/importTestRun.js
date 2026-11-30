import mongoose from 'mongoose';
import { TestCase } from '../models/TestCase.js';
import { TestRun } from '../models/TestRun.js';
import { parseTestLog } from './jestLogParser.js';
import { recordFailureSignature } from './failureSignatures.js';

const requiredText = (value, field) => {
  if (typeof value !== 'string' || !value.trim()) {
    const error = new Error(`${field} is required.`);
    error.status = 400;
    throw error;
  }
  return value.trim();
};

export function validateParsedResults(results) {
  if (!Array.isArray(results) || results.length === 0) {
    const error = new Error('The parsed report did not contain any test results.');
    error.status = 400;
    throw error;
  }
  if (results.length > 10000) {
    const error = new Error('A report can contain at most 10,000 test results.');
    error.status = 400;
    throw error;
  }
  return results.map((result, index) => {
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      const error = new Error(`Test result ${index + 1} is invalid.`);
      error.status = 400;
      throw error;
    }
    const name = typeof result.name === 'string' ? result.name.trim() : '';
    const suitePath = typeof result.suitePath === 'string' ? result.suitePath.trim() : '';
    if (!name || name.length > 500 || !suitePath || suitePath.length > 1000 || !['passed', 'failed', 'skipped'].includes(result.status)) {
      const error = new Error(`Test result ${index + 1} has invalid name, suite, or status data.`);
      error.status = 400;
      throw error;
    }
    const durationMs = Number(result.durationMs) || 0;
    if (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > 86400000) {
      const error = new Error(`Test result ${index + 1} has an invalid duration.`);
      error.status = 400;
      throw error;
    }
    return {
      name, suitePath, status: result.status, durationMs,
      failureMessage: result.status === 'failed' && typeof result.failureMessage === 'string' ? result.failureMessage.slice(0, 4000) : ''
    };
  });
}

export async function importTestRun({ workspaceId, repository, branch, commit, runner, logText, testResults: parsedResults, origin = 'manual' }) {
  if (mongoose.connection.readyState !== 1) {
    const error = new Error('MongoDB is not connected. Configure MONGODB_URI to save imported runs.');
    error.status = 503;
    throw error;
  }

  const cleanRepository = requiredText(repository, 'Repository');
  const cleanBranch = requiredText(branch, 'Branch');
  const cleanRunner = requiredText(runner, 'Test runner');
  if (!mongoose.isValidObjectId(workspaceId)) {
    const error = new Error('A valid workspace is required to save a test run.');
    error.status = 400;
    throw error;
  }
  const testResults = Array.isArray(parsedResults) ? validateParsedResults(parsedResults) : parseTestLog(logText);
  const now = new Date();
  const runId = new mongoose.Types.ObjectId();
  const passed = testResults.filter((test) => test.status === 'passed').length;
  const failed = testResults.filter((test) => test.status === 'failed').length;

  const run = await TestRun.create({
    _id: runId,
    workspaceId,
    repository: cleanRepository,
    branch: cleanBranch,
    commit: typeof commit === 'string' && commit.trim() ? commit.trim() : 'local-import',
    runner: cleanRunner,
    origin: origin === 'github-actions' ? origin : 'manual',
    startedAt: now,
    totalTests: testResults.length,
    passed,
    failed,
    flaky: 0,
    status: failed === 0 ? 'passed' : passed > 0 ? 'unstable' : 'failed',
    testResults
  });

  const changed = [];
  for (const [index, result] of testResults.entries()) {
    const testCase = await TestCase.findOneAndUpdate(
      { workspaceId, repository: cleanRepository, filePath: result.suitePath, name: result.name },
      { $setOnInsert: { workspaceId, filePath: result.suitePath, framework: cleanRunner } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    const failureFingerprint = result.status === 'failed' && result.failureMessage
      ? await recordFailureSignature({ message: result.failureMessage, repository: cleanRepository, workspaceId, testCase, runId, observedAt: now })
      : '';
    testCase.resultHistory.push({ status: result.status, runId, observedAt: now, failureFingerprint });
    testCase.resultHistory = testCase.resultHistory.slice(-20);
    testCase.lastSeenAt = now;
    const observed = testCase.resultHistory.filter((item) => item.status !== 'skipped');
    const failures = observed.filter((item) => item.status === 'failed').length;
    const hasPass = observed.some((item) => item.status === 'passed');
    const hasFailure = failures > 0;
    testCase.failureRate = observed.length ? Math.round((failures / observed.length) * 1000) / 10 : 0;
    testCase.classification = hasPass && hasFailure ? 'flaky' : hasFailure ? 'new-failure' : 'stable';
    await testCase.save();
    changed.push(testCase);
    const runResult = run.testResults[index];
    if (runResult) { runResult.testCaseId = testCase._id; runResult.failureFingerprint = failureFingerprint; }
  }

  const flaky = changed.filter((testCase) => testCase.classification === 'flaky').length;
  run.flaky = flaky;
  if (flaky > 0) run.status = 'unstable';
  await run.save();

  return {
    id: run.id,
    repository: run.repository,
    branch: run.branch,
    totalTests: run.totalTests,
    passed,
    failed,
    flaky,
    status: run.status
  };
}
