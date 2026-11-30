import { Router } from 'express';
import mongoose from 'mongoose';
import { TestCase } from '../models/TestCase.js';
import { TestRun } from '../models/TestRun.js';
import { demoDashboard } from '../data/demoDashboard.js';
import { requireWorkspaceAuth } from '../services/auth.js';

export const dashboardRouter = Router();
dashboardRouter.use(requireWorkspaceAuth);

dashboardRouter.get('/', async (request, response, next) => {
  if (mongoose.connection.readyState !== 1) return response.json(demoDashboard);

  try {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const workspaceId = request.auth.workspaceId;
    const [trackedTests, flakyCount, recentRuns, recentCases] = await Promise.all([
      TestCase.countDocuments({ workspaceId }),
      TestCase.countDocuments({ workspaceId, classification: 'flaky' }),
      TestRun.find({ workspaceId, startedAt: { $gte: since } }).sort({ startedAt: -1 }).limit(200).lean(),
      TestCase.find({ workspaceId, classification: { $in: ['flaky', 'new-failure'] } }).sort({ lastSeenAt: -1 }).limit(8).lean()
    ]);

    const totalOutcomes = recentRuns.reduce((sum, run) => sum + run.totalTests, 0);
    const failureCount = recentRuns.reduce((sum, run) => sum + run.failed, 0);
    const flakeRate = trackedTests ? Math.round((flakyCount / trackedTests) * 1000) / 10 : 0;
    const runCount = recentRuns.length;
    const trend = Array.from({ length: 7 }, (_, index) => {
      const date = new Date();
      date.setDate(date.getDate() - (6 - index));
      const dayRuns = recentRuns.filter((run) => new Date(run.startedAt).toDateString() === date.toDateString());
      const tests = dayRuns.reduce((sum, run) => sum + run.totalTests, 0);
      const flaky = dayRuns.reduce((sum, run) => sum + run.flaky, 0);
      return { day: new Intl.DateTimeFormat('en', { weekday: 'short' }).format(date), rate: tests ? Math.round((flaky / tests) * 1000) / 10 : 0 };
    });
    const minutesAgo = (date) => {
      const minutes = Math.max(1, Math.round((Date.now() - new Date(date).getTime()) / 60000));
      if (minutes < 60) return `${minutes} min ago`;
      const hours = Math.floor(minutes / 60);
      return hours < 24 ? `${hours} hr ago` : `${Math.floor(hours / 24)} days ago`;
    };

    response.json({
      mode: 'live', range: 'Last 7 days',
      metrics: [
        { id: 'flake-rate', label: 'Flake rate', value: `${flakeRate}%`, change: 'tracked tests', direction: 'flat', detail: 'of tracked test cases' },
        { id: 'flaky-tests', label: 'Flaky tests', value: String(flakyCount), change: `${trackedTests} tracked`, direction: 'flat', detail: 'across repositories' },
        { id: 'reruns-saved', label: 'Runs analyzed', value: String(runCount), change: `${totalOutcomes} results`, direction: 'flat', detail: 'in the last 7 days' },
        { id: 'mean-time', label: 'Failure rate', value: `${totalOutcomes ? Math.round((failureCount / totalOutcomes) * 1000) / 10 : 0}%`, change: `${failureCount} failures`, direction: 'flat', detail: 'of recent test results' }
      ], trend,
      recentTests: recentCases.map((testCase) => ({
        id: String(testCase._id), name: testCase.name, suite: testCase.filePath, framework: testCase.framework,
        failures: Math.round(testCase.failureRate / 100 * testCase.resultHistory.length), runs: testCase.resultHistory.length,
        lastSeen: minutesAgo(testCase.lastSeenAt), status: testCase.classification === 'flaky' ? 'flaky' : 'investigating', owner: 'Unassigned'
      }))
    });
  } catch (error) {
    next(error);
  }
});
