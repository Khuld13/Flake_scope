import { Router } from 'express';
import mongoose from 'mongoose';
import { TestCase } from '../models/TestCase.js';
import { TestRun } from '../models/TestRun.js';
import { requireWorkspaceAuth } from '../services/auth.js';

export const testsRouter = Router();
testsRouter.use(requireWorkspaceAuth);

testsRouter.get('/:testId', async (request, response, next) => {
  if (mongoose.connection.readyState !== 1) return response.status(503).json({ message: 'Connect MongoDB to view saved test history.' });
  if (!mongoose.isValidObjectId(request.params.testId)) return response.status(400).json({ message: 'Invalid test ID.' });
  try {
    const testCase = await TestCase.findOne({ _id: request.params.testId, workspaceId: request.auth.workspaceId }).lean();
    if (!testCase) return response.status(404).json({ message: 'Test not found.' });
    const history = [...(testCase.resultHistory || [])].sort((a, b) => new Date(b.observedAt) - new Date(a.observedAt));
    const runIds = history.map((entry) => entry.runId);
    const runs = await TestRun.find({ _id: { $in: runIds }, workspaceId: request.auth.workspaceId }).select('repository branch commit runner origin startedAt status testResults').sort({ startedAt: -1 }).lean();
    const runById = new Map(runs.map((run) => [String(run._id), run]));
    response.json({
      test: {
        id: String(testCase._id), name: testCase.name, repository: testCase.repository,
        suite: testCase.filePath, framework: testCase.framework,
        classification: testCase.classification, failureRate: testCase.failureRate,
        lastSeenAt: testCase.lastSeenAt
      },
      history: history.map((entry) => {
        const run = runById.get(String(entry.runId));
        const result = run?.testResults.find((item) => item.name === testCase.name && item.suitePath === testCase.filePath);
        return {
          status: entry.status, observedAt: entry.observedAt,
          failureFingerprint: entry.failureFingerprint || '',
          run: run ? { id: String(run._id), repository: run.repository, branch: run.branch, commit: run.commit, runner: run.runner, origin: run.origin, status: run.status } : null,
          failureMessage: result?.failureMessage || ''
        };
      })
    });
  } catch (error) { next(error); }
});
