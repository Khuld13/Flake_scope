import { readFile } from 'node:fs/promises';

const apiBase = process.env.FLAKESCOPE_API_URL?.replace(/\/+$/, '');
const token = process.env.FLAKESCOPE_INGEST_TOKEN;
const reportPath = process.env.FLAKESCOPE_REPORT_PATH || 'flakescope-results.json';

if (!apiBase || !token) {
  throw new Error('Set FLAKESCOPE_API_URL and FLAKESCOPE_INGEST_TOKEN in GitHub Actions secrets.');
}

const logText = await readFile(reportPath, 'utf8');
const repository = process.env.GITHUB_REPOSITORY;
const branch = process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME;
const commit = process.env.GITHUB_SHA;

if (!repository || !branch || !commit) {
  throw new Error('GitHub Actions repository, branch, and commit metadata are required.');
}

const response = await fetch(`${apiBase}/ci/github-actions`, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json'
  },
  body: JSON.stringify({ repository, branch, commit, runner: 'Jest', logText })
});

const result = await response.json().catch(() => ({}));
if (!response.ok) {
  throw new Error(result.message || `FlakeScope returned HTTP ${response.status}.`);
}

console.log(`FlakeScope imported ${result.run.totalTests} test results (${result.run.flaky} flaky).`);
