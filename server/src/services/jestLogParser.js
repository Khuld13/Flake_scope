const PASS = 'passed';
const FAIL = 'failed';
const SKIP = 'skipped';

function normalizeStatus(status) {
  const value = String(status || '').toLowerCase();
  if (['passed', 'pass', 'success'].includes(value)) return PASS;
  if (['failed', 'fail', 'failure'].includes(value)) return FAIL;
  if (['pending', 'skipped', 'todo'].includes(value)) return SKIP;
  return null;
}

function parseJestJson(source) {
  const report = JSON.parse(source);
  if (!Array.isArray(report.testResults)) return null;
  const results = [];
  for (const suite of report.testResults) {
    const suitePath = String(suite.name || suite.testFilePath || 'unknown-suite');
    for (const test of suite.assertionResults || []) {
      const status = normalizeStatus(test.status);
      if (!status || !test.fullName) continue;
      results.push({
        name: String(test.fullName),
        suitePath,
        status,
        durationMs: Math.max(0, Number(test.duration) || 0),
        failureMessage: (test.failureMessages || []).join('\n').slice(0, 4000)
      });
    }
  }
  return results.length ? results : null;
}

function parseTextReport(source) {
  const results = [];
  let suitePath = 'test suite';
  for (const line of source.split(/\r?\n/)) {
    const suite = line.match(/^\s*(PASS|FAIL)\s+(.+?)(?:\s+\([^)]*\))?\s*$/i);
    if (suite) {
      suitePath = suite[2].trim();
      continue;
    }

    const assertion = line.match(/^\s*[✓✔✕✗×○◯]\s+(.+?)(?:\s+\(\s*(\d+(?:\.\d+)?)\s*(ms|s)\s*\))?\s*$/u);
    if (assertion) {
      const status = /^[○◯]/u.test(line.trim()) ? SKIP : /^[✓✔]/u.test(line.trim()) ? PASS : FAIL;
      let durationMs = Number(assertion[2]) || 0;
      if (assertion[3]?.toLowerCase() === 's') durationMs *= 1000;
      results.push({ name: assertion[1].trim(), suitePath, status, durationMs, failureMessage: '' });
      continue;
    }

    const playwrightFailure = line.match(/^\s*\d+\)\s+(?:\[[^\]]+\]\s+)?›\s+(.+?)\s*$/u);
    if (playwrightFailure) {
      results.push({ name: playwrightFailure[1].trim(), suitePath, status: FAIL, durationMs: 0, failureMessage: '' });
    }
  }
  return results;
}

export function parseTestLog(source) {
  const text = String(source || '').trim();
  if (!text) throw new Error('Choose a non-empty test log file.');

  if (text.startsWith('{')) {
    try {
      const results = parseJestJson(text);
      if (results) return results;
    } catch {
      // Continue to the text parser and return its clearer format error below.
    }
  }

  const results = parseTextReport(text);
  if (results.length) return results;
  throw new Error('No test results found. Use a Jest JSON report or text output with PASS/FAIL suites and ✓/✕ test lines.');
}
