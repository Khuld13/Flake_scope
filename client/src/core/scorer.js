const testKey = (test) => `${test.suitePath || ''}::${test.testName || test.name || ''}`;

function median(values) {
  const sorted = values.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function buildCorrelations(test, failureEvents, allResults) {
  const correlations = [];
  const runnerOutcomes = new Map();
  for (const outcome of test.outcomes) {
    if (!outcome.runner) continue;
    const entry = runnerOutcomes.get(outcome.runner) || { total: 0, failures: 0 };
    entry.total += 1;
    if (outcome.status === 'failed') entry.failures += 1;
    runnerOutcomes.set(outcome.runner, entry);
  }
  const overallFailureRate = test.totalRuns ? test.failures / test.totalRuns : 0;
  for (const [runner, outcome] of runnerOutcomes) {
    const runnerRate = outcome.total ? outcome.failures / outcome.total : 0;
    if (outcome.total >= 2 && runnerRate >= 0.5 && runnerRate >= overallFailureRate + 0.2) {
      correlations.push(`Fails more often on ${runner} (${Math.round(runnerRate * 100)}% of observed runs)`);
    }
  }

  const ordered = [...allResults].sort((a, b) => (a._order ?? 0) - (b._order ?? 0));
  const priorOccurrences = new Map();
  for (const event of failureEvents) {
    const orderedInRun = ordered.filter((result) => String(result.runId || 'run-1') === String(event.runId || 'run-1'));
    const eventIndex = orderedInRun.indexOf(event);
    const previous = eventIndex > 0 ? orderedInRun[eventIndex - 1] : null;
    if (previous && testKey(previous) !== test.key) {
      const name = previous.testName || previous.name;
      priorOccurrences.set(name, (priorOccurrences.get(name) || 0) + 1);
    }
  }
  const strongestPrior = [...priorOccurrences.entries()].sort((a, b) => b[1] - a[1])[0];
  if (strongestPrior && strongestPrior[1] >= 2 && strongestPrior[1] / Math.max(1, failureEvents.length) >= 0.5) {
    correlations.push(`Often fails after ${strongestPrior[0]} (${strongestPrior[1]} failures)`);
  }

  const failedDurations = failureEvents.map((event) => Number(event.durationMs)).filter((duration) => duration > 0);
  const passingDurations = test.outcomes.filter((outcome) => outcome.status === 'passed').map((outcome) => Number(outcome.durationMs)).filter((duration) => duration > 0);
  const failedMedian = median(failedDurations);
  const passingMedian = median(passingDurations);
  if (failedMedian && passingMedian && failureEvents.length >= 2 && failedMedian >= passingMedian * 1.5) {
    correlations.push(`Failures take longer (median ${Math.round(failedMedian)} ms vs ${Math.round(passingMedian)} ms for passing runs)`);
  }
  return correlations;
}

/** Score each test across distinct runs and estimate rerun time lost to failures. */
export function scoreFlakyTests(testResults, { rerunMinutes = 10 } = {}) {
  const reRunMinutes = Math.max(0, Number(rerunMinutes) || 0);
  const grouped = new Map();
  const ordered = (testResults || []).map((result, index) => ({ ...result, _order: index }));
  for (const result of ordered) {
    if (result.status === 'skipped') continue;
    const key = testKey(result);
    let test = grouped.get(key);
    if (!test) {
      test = { key, testName: result.testName || result.name || 'Unknown test', suitePath: result.suitePath || '', byRun: new Map(), outcomes: [] };
      grouped.set(key, test);
    }
    const runId = String(result.runId || 'run-1');
    const previous = test.byRun.get(runId);
    // If a report repeats a test in one run, count one run and retain failure as the outcome.
    if (!previous || result.status === 'failed') test.byRun.set(runId, result);
    test.outcomes.push(result);
  }

  const scores = [...grouped.values()].map((test) => {
    const outcomes = [...test.byRun.values()];
    const totalRuns = outcomes.length;
    const failureEvents = outcomes.filter((outcome) => outcome.status === 'failed');
    const failures = failureEvents.length;
    const failureRate = totalRuns ? failures / totalRuns : 0;
    const hasPass = outcomes.some((outcome) => outcome.status === 'passed');
    const hasFailure = failures > 0;
    let flakiness = 'stable';
    if (hasFailure && failureRate > 0.95) flakiness = 'broken';
    else if (hasPass && hasFailure && failureRate >= 0.05 && failureRate <= 0.95) flakiness = 'flaky';
    else if (hasFailure && failureRate < 0.05) flakiness = 'suspicious';
    else if (hasFailure) flakiness = 'broken';
    const firstFailure = [...failureEvents].sort((a, b) => {
      const left = a.timestamp ? new Date(a.timestamp).getTime() : Infinity;
      const right = b.timestamp ? new Date(b.timestamp).getTime() : Infinity;
      return left - right || (a._order ?? 0) - (b._order ?? 0);
    })[0];
    return {
      testName: test.testName,
      suitePath: test.suitePath,
      totalRuns,
      failures,
      failureRate,
      firstFailureCommit: firstFailure?.commit || '',
      flakiness,
      correlations: buildCorrelations({ ...test, totalRuns, failures }, failureEvents, ordered)
    };
  }).sort((a, b) => b.failureRate - a.failureRate || a.testName.localeCompare(b.testName));

  const failedResults = ordered.filter((result) => result.status === 'failed').length;
  return {
    scores,
    estimatedHoursWasted: Math.round(failedResults * reRunMinutes / 60 * 100) / 100,
    rerunMinutes: reRunMinutes,
    failedResults
  };
}
