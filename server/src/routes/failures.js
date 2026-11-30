import { Router } from 'express';
import mongoose from 'mongoose';
import { FailureSignature } from '../models/FailureSignature.js';
import { TestRun } from '../models/TestRun.js';
import { requireWorkspaceAuth } from '../services/auth.js';

export const failuresRouter = Router();
failuresRouter.use(requireWorkspaceAuth);

failuresRouter.get('/', async (_request, response, next) => {
  if (mongoose.connection.readyState !== 1) return response.json({ mode: 'demo', failures: [] });
  try {
    const failures = await FailureSignature.find({ workspaceId: _request.auth.workspaceId }).sort({ occurrences: -1, lastSeenAt: -1 }).limit(100).lean();
    response.json({ mode: 'live', failures: failures.map((failure) => ({
      fingerprint: failure.fingerprint,
      summary: failure.summary,
      occurrences: failure.occurrences,
      repositories: failure.repositories,
      affectedTests: failure.tests.length,
      lastSeenAt: failure.lastSeenAt
    })) });
  } catch (error) { next(error); }
});

failuresRouter.get('/:fingerprint', async (request, response, next) => {
  if (mongoose.connection.readyState !== 1) return response.status(503).json({ message: 'Connect MongoDB to view failure signatures.' });
  const fingerprint = request.params.fingerprint.toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) return response.status(400).json({ message: 'Invalid failure signature.' });
  try {
    const failure = await FailureSignature.findOne({ fingerprint, workspaceId: request.auth.workspaceId }).lean();
    if (!failure) return response.status(404).json({ message: 'Failure signature not found.' });
    const runs = await TestRun.find({ _id: { $in: failure.runs }, workspaceId: request.auth.workspaceId })
      .select('repository branch commit runner origin startedAt status')
      .sort({ startedAt: -1 }).limit(50).lean();
    response.json({
      failure: {
        fingerprint: failure.fingerprint, summary: failure.summary, normalizedMessage: failure.normalizedMessage,
        sampleMessage: failure.sampleMessage, occurrences: failure.occurrences,
        repositories: failure.repositories, firstSeenAt: failure.firstSeenAt, lastSeenAt: failure.lastSeenAt,
        tests: failure.tests, runs: runs.map((run) => ({ ...run, id: String(run._id) }))
      }
    });
  } catch (error) { next(error); }
});
