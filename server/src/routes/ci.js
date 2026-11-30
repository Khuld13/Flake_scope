import { Router } from 'express';
import { importTestRun } from '../services/importTestRun.js';
import { extractBearerToken, workspaceForIngestToken } from '../services/auth.js';

export const ciRouter = Router();

ciRouter.post('/github-actions', async (request, response, next) => {
  try {
    const workspace = await workspaceForIngestToken(extractBearerToken(request));
    if (!workspace) return response.status(401).json({ message: 'A valid workspace ingest token is required.' });
    const run = await importTestRun({ ...(request.body || {}), workspaceId: workspace._id, origin: 'github-actions' });
    response.status(201).json({ message: 'GitHub Actions test run imported.', run });
  } catch (error) {
    if (error.status === 400 || error.status === 503 || error.message?.startsWith('Choose a non-empty') || error.message?.startsWith('No test results found')) {
      return response.status(error.status || 400).json({ message: error.message });
    }
    next(error);
  }
});
