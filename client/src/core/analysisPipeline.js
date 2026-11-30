import { scrubLog } from '../privacyScrubber.js';
import { parseTestLog } from './testLogParser.js';
import { groupFailures } from './grouper.js';
import { scoreFlakyTests } from './scorer.js';

/** Run the entire local-only ingestion, privacy, parsing, grouping, and scoring pipeline. */
export function analyzeReports(reports, options = {}) {
  const files = Array.isArray(reports) ? reports : [reports];
  if (!files.length) throw new Error('Choose at least one test report file.');
  const testResults = [];
  const redactionCounts = new Map();
  let firstPreview = null;

  for (const [index, report] of files.entries()) {
    const name = String(report?.name || `report-${index + 1}`);
    const scrubbed = scrubLog(report?.text ?? '');
    if (!firstPreview) firstPreview = scrubbed;
    for (const finding of scrubbed.findings) redactionCounts.set(finding.type, (redactionCounts.get(finding.type) || 0) + finding.count);
    try {
      const fileRunId = options.runId
        ? (files.length > 1 ? `${options.runId}-${index + 1}` : options.runId)
        : `run-${index + 1}`;
      testResults.push(...parseTestLog(scrubbed.text, {
        ...options,
        sourceName: name,
        runId: fileRunId
      }));
    } catch (error) {
      if (files.length === 1) throw error;
      throw new Error(`${name}: ${error.message}`);
    }
  }

  const findings = [...redactionCounts.entries()].map(([type, count]) => ({ type, count }));
  const redactionSummary = {
    totalRedactions: findings.reduce((total, finding) => total + finding.count, 0),
    categories: findings
  };
  const failureGroups = groupFailures(testResults);
  const scoreSummary = scoreFlakyTests(testResults, { rerunMinutes: options.rerunMinutes });
  return {
    testResults,
    failureGroups,
    flakyTestScores: scoreSummary.scores,
    estimatedHoursWasted: scoreSummary.estimatedHoursWasted,
    rerunMinutes: scoreSummary.rerunMinutes,
    failedResults: scoreSummary.failedResults,
    findings,
    redactionSummary,
    scrubbedPreview: firstPreview?.text.slice(0, 1600) || '',
    previewTruncated: (firstPreview?.text.length || 0) > 1600,
    sourceFiles: files.map((report, index) => String(report?.name || `report-${index + 1}`))
  };
}
