const ansiPattern = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g;

export function stripAnsiAndNoise(source) {
  return String(source ?? '').replace(ansiPattern, '').replace(/\r\n?/g, '\n');
}

function asIsoDate(value) {
  if (value == null || value === '') return null;
  let input = value;
  if (typeof input === 'number' && input < 10_000_000_000) input *= 1000;
  if (typeof input === 'string') input = input.replace(/\.(\d{3})\d+(?=Z|[+-]\d{2}:?\d{2}$)/, '.$1');
  const date = new Date(input);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function getTimestampPrefix(line) {
  const match = line.match(/^\s*\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\]?\s+/);
  if (!match) return { timestamp: null, line };
  return { timestamp: asIsoDate(match[1]), line: line.slice(match[0].length) };
}

function normalizeStatus(status) {
  const value = String(status || '').toLowerCase();
  if (['passed', 'pass', 'success', 'ok', 'xpassed'].includes(value)) return 'passed';
  if (['failed', 'fail', 'failure', 'error', 'xfailed'].includes(value)) return 'failed';
  if (['skipped', 'skip', 'pending', 'todo', 'disabled'].includes(value)) return 'skipped';
  return null;
}

function formatDuration(value, unit = 'ms') {
  const duration = Number(value);
  if (!Number.isFinite(duration) || duration < 0) return 0;
  return Math.round(unit.toLowerCase() === 's' ? duration * 1000 : duration);
}

function splitFailureDetails(message) {
  const lines = String(message || '').split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.trim());
  const stackStart = lines.findIndex((line) => /^\s*(?:at\s|Caused by:|Suppressed:)/i.test(line)
    || /(?:\.m?[jt]sx?|\.cjs|\.py|\.java|\.go):\d+(?::\d+)?\)?\s*$/.test(line));
  if (stackStart < 0) return { errorMessage: lines.join('\n').slice(0, 4000), stackTrace: '' };
  return {
    errorMessage: lines.slice(0, stackStart).join('\n').slice(0, 2000),
    stackTrace: lines.slice(stackStart).join('\n').slice(0, 6000)
  };
}

function makeResult({ name, suitePath, status, durationMs = 0, timestamp = null, commit = '', runner = 'Jest', runId = 'run-1', errorMessage = '', stackTrace = '' }) {
  const testName = String(name || '').trim().slice(0, 500);
  const filePath = String(suitePath || 'unknown-suite').trim().slice(0, 1000);
  const failureMessage = [errorMessage, stackTrace].filter(Boolean).join('\n').slice(0, 8000);
  return {
    runId: String(runId || 'run-1'),
    testName,
    name: testName,
    suitePath: filePath,
    status,
    errorMessage: errorMessage.slice(0, 4000),
    stackTrace: stackTrace.slice(0, 6000),
    failureMessage,
    durationMs: Math.min(86_400_000, Math.max(0, Number(durationMs) || 0)),
    timestamp: asIsoDate(timestamp),
    commit: String(commit || '').slice(0, 100),
    runner: String(runner || 'Jest').slice(0, 100)
  };
}

function inferRunner(text, provided) {
  if (provided && !['auto', 'auto-detect', 'auto detect'].includes(String(provided).toLowerCase())) return String(provided);
  if (/\bvitest\b/i.test(text)) return 'Vitest';
  if (/\bpytest\b|::test_\w+/i.test(text)) return 'Pytest';
  if (/\bjest\b|testResults|assertionResults/i.test(text)) return 'Jest';
  return 'CI log';
}

function readJestJson(source, metadata, text) {
  let parsed;
  try { parsed = JSON.parse(source); } catch { return null; }
  const reports = Array.isArray(parsed) ? parsed : [parsed];
  if (!reports.some((report) => Array.isArray(report?.testResults))) return null;
  const results = [];
  const defaultRunner = inferRunner(text, metadata.runner);
  for (const [reportIndex, report] of reports.entries()) {
    if (!Array.isArray(report?.testResults)) continue;
    const runId = report.runId || report.id || metadata.runId || `run-${reportIndex + 1}`;
    const commit = report.commit || report.sha || metadata.commit || '';
    const runnerName = report.runner || report.framework || defaultRunner;
    const runner = [runnerName, report.os || report.platform].filter(Boolean).join(' / ');
    for (const suite of report.testResults) {
      const suitePath = suite.name || suite.testFilePath || suite.filePath || metadata.sourceName || 'unknown-suite';
      const suiteTimestamp = suite.endTime || suite.timestamp || report.endTime || report.timestamp || metadata.timestamp;
      for (const assertion of suite.assertionResults || suite.assertions || []) {
        const status = normalizeStatus(assertion.status || assertion.result);
        const name = assertion.fullName || assertion.title || assertion.name;
        if (!status || !String(name || '').trim()) continue;
        const failureText = status === 'failed'
          ? [assertion.failureMessages, assertion.failureMessage, assertion.errorMessage].flat().filter(Boolean).join('\n')
          : '';
        const details = splitFailureDetails(failureText);
        const duration = assertion.duration ?? assertion.durationMs
          ?? (assertion.startTime != null && assertion.endTime != null ? assertion.endTime - assertion.startTime : 0);
        results.push(makeResult({
          name, suitePath, status, durationMs: duration, timestamp: assertion.timestamp || suiteTimestamp,
          commit: assertion.commit || commit, runner, runId, ...details
        }));
      }
    }
  }
  return results.length ? results : null;
}

function isNoiseLine(line) {
  return !line.trim()
    || /^\s*(?:##\[(?:debug|group|endgroup|notice|warning)\]|::(?:debug|group|endgroup|notice|warning)::)/i.test(line)
    || /^\s*(?:Test Suites|Tests|Snapshots|Time|Ran all test suites|Waiting for file changes|Watch Usage|Duration):\s*/i.test(line)
    || /^\s*(?:PASS|FAIL|SKIP|TODO)\s+\d+\s+(?:test suites?|tests?)\b/i.test(line)
    || /^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*(?:\d+\s*\/\s*\d+|\d+%)/u.test(line)
    || /^\s*>\s*(?:npm|pnpm|yarn)\b/i.test(line);
}

function parseAssertionLine(line) {
  const match = line.match(/^\s*([✓✔✕✖×○◯-])\s+(.+?)\s*$/u);
  if (!match) return null;
  let label = match[2].trim();
  let durationMs = 0;
  const duration = label.match(/\s+\((\d+(?:\.\d+)?)\s*(ms|s)\)\s*$/i)
    || label.match(/\s+(\d+(?:\.\d+)?)\s*(ms|s)\s*$/i);
  if (duration) {
    durationMs = formatDuration(duration[1], duration[2]);
    label = label.slice(0, duration.index).trim();
  }
  let suitePath = '';
  const vitestParts = label.split(/\s+>\s+/);
  if (vitestParts.length > 1 && /[./\\][\w.-]+\.(?:[cm]?[jt]sx?|py)$/i.test(vitestParts[0])) {
    suitePath = vitestParts.shift();
    label = vitestParts.join(' › ');
  }
  const marker = match[1];
  const status = ['✕', '✖', '×'].includes(marker) ? 'failed' : ['○', '◯', '-'].includes(marker) ? 'skipped' : 'passed';
  return { name: label, suitePath, status, durationMs };
}

function parsePytestLine(line) {
  const match = line.match(/^\s*(.+?::[^\s]+)\s+(PASSED|FAILED|SKIPPED|XFAIL|XPASS)(?:\s+\[\s*(\d+(?:\.\d+)?)\s*s\s*\])?\s*$/i);
  if (!match) return null;
  const [suitePath, ...nameParts] = match[1].split('::');
  const status = normalizeStatus(match[2]);
  return { name: nameParts.join(' › '), suitePath, status, durationMs: formatDuration(match[3], 's') };
}

function parseText(source, metadata, text) {
  const results = [];
  const runner = inferRunner(text, metadata.runner);
  let suitePath = metadata.sourceName || 'test suite';
  let commit = metadata.commit || '';
  let currentRunId = metadata.runId || 'run-1';
  let currentTimestamp = asIsoDate(metadata.timestamp);
  let currentRunner = runner;
  let runCounter = 1;
  let failureCapture = null;

  const saveFailureCapture = () => {
    if (!failureCapture) return;
    const details = splitFailureDetails(failureCapture.lines.join('\n'));
    Object.assign(failureCapture.result, details, {
      failureMessage: [details.errorMessage, details.stackTrace].filter(Boolean).join('\n').slice(0, 8000)
    });
    failureCapture = null;
  };

  for (const rawLine of text.split('\n')) {
    const prefixed = getTimestampPrefix(rawLine);
    if (prefixed.timestamp) currentTimestamp = prefixed.timestamp;
    const line = prefixed.line;

    const envRun = line.match(/^\s*(?:GITHUB_RUN_ID|RUN_ID|CI_RUN_ID)\s*[:=]\s*([\w.-]+)\s*$/i);
    const runMarker = line.match(/^\s*(?:={3,}\s*)?(?:(?:CI|workflow|test)\s+)?run\s*(?:#\s*|id\s*[:=]\s*|[:=]\s*|\s+)([\w.-]+)\s*(?:={3,})?\s*$/i);
    if (envRun || runMarker) {
      saveFailureCapture();
      runCounter += 1;
      currentRunId = `${metadata.runId || 'run'}-${(envRun || runMarker)[1] || runCounter}`;
      suitePath = metadata.sourceName || 'test suite';
      continue;
    }

    const commitMatch = line.match(/\b(?:GITHUB_SHA|commit(?:\s+(?:sha|hash))?|revision)\s*[:=]\s*([a-f\d]{7,40})\b/i);
    if (commitMatch) { commit = commitMatch[1]; continue; }
    const runnerMatch = line.match(/\b(?:runner|operating system|platform|os)\s*[:=]\s*([\w.-]+)/i);
    if (runnerMatch) { currentRunner = runnerMatch[1]; continue; }
    const suiteStatus = line.match(/^\s*(PASS|FAIL|SKIP|TODO)\s+(.+?)(?:\s+\([^)]*\))?\s*$/i);
    if (suiteStatus) {
      saveFailureCapture();
      suitePath = suiteStatus[2].trim().slice(0, 1000);
      continue;
    }

    const pytest = parsePytestLine(line);
    if (pytest) {
      saveFailureCapture();
      const result = makeResult({ ...pytest, runId: currentRunId, timestamp: currentTimestamp, commit, runner: currentRunner });
      results.push(result);
      if (result.status === 'failed') failureCapture = { result, lines: [] };
      continue;
    }

    const assertion = parseAssertionLine(line);
    if (assertion) {
      saveFailureCapture();
      const result = makeResult({
        ...assertion, suitePath: assertion.suitePath || suitePath, runId: currentRunId,
        timestamp: currentTimestamp, commit, runner: currentRunner
      });
      results.push(result);
      if (result.status === 'failed') failureCapture = { result, lines: [] };
      continue;
    }

    const jestFailureTitle = line.match(/^\s*●\s+(.+?)\s*$/u);
    if (jestFailureTitle) {
      saveFailureCapture();
      const result = makeResult({ name: jestFailureTitle[1].replace(/\s+›\s+/g, ' › '), suitePath, status: 'failed', runId: currentRunId, timestamp: currentTimestamp, commit, runner: currentRunner });
      results.push(result);
      failureCapture = { result, lines: [] };
      continue;
    }

    if (isNoiseLine(line)) {
      if (/^\s*(?:Test Suites|Tests|Snapshots|Time|Ran all test suites):/i.test(line)) saveFailureCapture();
      continue;
    }

    if (failureCapture && line.trim()) failureCapture.lines.push(line.trim());
  }
  saveFailureCapture();
  return results;
}

/** Parse Jest JSON, Jest/Vitest text, pytest output, or raw multi-run CI logs. */
export function parseTestLog(source, metadata = {}) {
  const text = stripAnsiAndNoise(source).trim();
  if (!text) throw new Error('Choose a non-empty test log file.');
  const jsonResults = readJestJson(text, metadata, text);
  if (jsonResults) return jsonResults;
  const textResults = parseText(text, metadata, text);
  if (textResults.length) return textResults;
  throw new Error('No test results found. Use Jest JSON, Jest/Vitest output, pytest output, or a GitHub Actions log that includes individual test results.');
}
