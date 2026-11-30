import { Router } from 'express';
import mongoose from 'mongoose';
import { TestRun } from '../models/TestRun.js';
import { importTestRun } from '../services/importTestRun.js';
import { requireWorkspaceAuth } from '../services/auth.js';

export const runsRouter = Router();
runsRouter.use(requireWorkspaceAuth);

runsRouter.get('/', async (request, response, next) => {
  if (mongoose.connection.readyState !== 1) return response.json({ mode: 'demo', runs: [] });
  try {
    const limit = Math.min(100, Math.max(1, Number(request.query.limit) || 50));
    const runs = await TestRun.find({ workspaceId: request.auth.workspaceId }).sort({ startedAt: -1 }).limit(limit).lean();
    response.json({ mode: 'live', runs: runs.map((run) => ({
      id: String(run._id), repository: run.repository, branch: run.branch, commit: run.commit,
      runner: run.runner, origin: run.origin, startedAt: run.startedAt, totalTests: run.totalTests,
      passed: run.passed, failed: run.failed, flaky: run.flaky, status: run.status
    })) });
  } catch (error) { next(error); }
});

runsRouter.get('/:runId', async (request, response, next) => {
  if (mongoose.connection.readyState !== 1) return response.status(503).json({ message: 'Connect MongoDB to view saved test runs.' });
  if (!mongoose.isValidObjectId(request.params.runId)) return response.status(400).json({ message: 'Invalid test run ID.' });
  try {
    const run = await TestRun.findOne({ _id: request.params.runId, workspaceId: request.auth.workspaceId }).lean();
    if (!run) return response.status(404).json({ message: 'Test run not found.' });
    response.json({ run: { ...run, id: String(run._id) } });
  } catch (error) { next(error); }
});

runsRouter.post('/import', async (request, response, next) => {
  try {
    if (Object.hasOwn(request.body || {}, 'logText')) return response.status(400).json({ message: 'Manual imports accept parsed test results only; raw reports must stay in the browser.' });
    const run = await importTestRun({ ...(request.body || {}), workspaceId: request.auth.workspaceId, origin: 'manual' });
    response.status(201).json({ message: 'Test run imported.', run });
  } catch (error) {
    if (error.status === 400 || error.status === 503 || error.message?.startsWith('Choose a non-empty') || error.message?.startsWith('No test results found')) {
      return response.status(error.status || 400).json({ message: error.message });
    }
    next(error);
  }
});
