import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { analyzeReports } from './analysisPipeline.js';

const sampleDirectory = new URL('../../public/sample-logs/', import.meta.url);

test('sample dataset has 50 runs, 15 tests each, and the intended failure patterns', async () => {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', sampleDirectory), 'utf8'));
  assert.equal(manifest.runCount, 50);
  assert.equal(manifest.testCount, 15);
  assert.equal(new Set(manifest.runs.map((run) => run.commit)).size, 5);
  assert.equal(new Set(manifest.runs.map((run) => run.runner)).size, 3);
  const reports = await Promise.all(manifest.runs.map(async (run) => ({
    name: run.file,
    text: await readFile(new URL(run.file, sampleDirectory), 'utf8')
  })));
  const result = analyzeReports(reports);
  const byName = new Map(result.flakyTestScores.map((score) => [score.testName, score]));
  assert.equal(result.testResults.length, 750);
  assert.equal(byName.get('test_timeout_race_condition').flakiness, 'flaky');
  assert.equal(byName.get('test_resource_pressure_retry').failures, 8);
  assert.equal(byName.get('test_resource_pressure_retry').flakiness, 'flaky');
  assert.equal(byName.get('test_order_dependent_session').failures, 25);
  assert.ok(byName.get('test_order_dependent_session').correlations.some((correlation) => correlation.includes('test_user_cleanup')));
  assert.equal(byName.get('test_network_mock_timeout').failures, 5);
  assert.equal(byName.get('test_payment_webhook_delivery').flakiness, 'broken');
  assert.equal(byName.get('test_payment_webhook_delivery').failures, 49);
  for (const stableTest of ['test_authentication_success', 'test_rejects_invalid_password', 'test_profile_loads', 'test_user_creation', 'test_user_lookup', 'test_session_refresh', 'test_permission_denied', 'test_settings_roundtrip', 'test_health_endpoint', 'test_user_cleanup']) {
    assert.equal(byName.get(stableTest).flakiness, 'stable');
  }
  assert.ok(result.redactionSummary.totalRedactions > 0);
  const scrubbedOutput = JSON.stringify(result);
  for (const rawSecret of ['sk_test_fake12345', 'dev.lead@internal-corp.local', '10.24.88.12']) {
    assert.equal(scrubbedOutput.includes(rawSecret), false);
  }
});
