import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const outputDirectory = fileURLToPath(new URL('../client/public/sample-logs/', import.meta.url));
await mkdir(outputDirectory, { recursive: true });

const commits = ['a14c0f2', 'b27d19a', 'c38e2f1', 'd49a703', 'e5bc814'];
const runners = ['ubuntu-latest', 'windows-latest', 'macos-latest'];
const stableTests = [
  'test_authentication_success', 'test_rejects_invalid_password', 'test_profile_loads',
  'test_user_creation', 'test_user_lookup', 'test_session_refresh', 'test_permission_denied',
  'test_settings_roundtrip', 'test_health_endpoint'
];

function failureDetails(testName, runNumber) {
  if (testName === 'test_timeout_race_condition') return `Exceeded 250ms timeout while waiting for the async cache flush (attempt ${runNumber}).\n    at flushUserCache (src/cache/userCache.test.js:48:11)\n    at async Object.<anonymous> (src/cache/userCache.test.js:92:5)`;
  if (testName === 'test_resource_pressure_retry') return `Expected worker pool to recover after a transient allocation failure.\n    at allocateWorker (src/workers/pool.test.js:71:9)`;
  if (testName === 'test_order_dependent_session') return `Expected deleted session to be absent; stale cleanup state leaked between tests.\n    at Object.<anonymous> (src/sessions/order.test.js:38:7)\n    at runTest (node:internal/test_runner:1054:9)\n    diagnostic contact: dev.lead@internal-corp.local from 10.24.88.12`;
  if (testName === 'test_network_mock_timeout') return `Mock server did not respond within 800ms.\n    at fetchProfile (src/network/profile.test.js:54:13)\n    request trace: https://mock.internal-corp.local/api/profile`;
  if (testName === 'test_payment_webhook_delivery') return `Expected webhook delivery to complete, received status 503.\n    at verifyWebhook (src/webhooks/payment.test.js:117:9)\n    fake fixture credential: api_key=sk_test_fake12345`;
  return '';
}

const runs = [];
for (let index = 0; index < 50; index += 1) {
  const runNumber = index + 1;
  const id = `ci-run-${String(runNumber).padStart(3, '0')}`;
  const timestamp = new Date(Date.UTC(2026, 0, 5 + index * 2, 9 + (index % 9), 15)).toISOString();
  const isOrderFailure = index % 2 === 0;
  const outcome = (testName) => {
    if (testName === 'test_timeout_race_condition') return index % 8 === 2 || index % 8 === 6;
    if (testName === 'test_resource_pressure_retry') return [4, 10, 16, 22, 28, 34, 40, 46].includes(index);
    if (testName === 'test_order_dependent_session') return isOrderFailure;
    if (testName === 'test_network_mock_timeout') return [7, 18, 29, 40, 48].includes(index);
    if (testName === 'test_payment_webhook_delivery') return index !== 17;
    return false;
  };

  const testNames = [
    ...stableTests.slice(0, 4),
    'test_user_cleanup', 'test_order_dependent_session',
    ...stableTests.slice(4, 7),
    'test_timeout_race_condition',
    'test_resource_pressure_retry',
    'test_network_mock_timeout',
    'test_payment_webhook_delivery',
    ...stableTests.slice(7)
  ];
  const orderedNames = [...testNames];
  const cleanupIndex = orderedNames.indexOf('test_user_cleanup');
  const orderTestIndex = orderedNames.indexOf('test_order_dependent_session');
  orderedNames.splice(orderTestIndex, 1);
    orderedNames.splice(isOrderFailure ? cleanupIndex + 1 : cleanupIndex + 2, 0, 'test_order_dependent_session');

  const assertionResults = orderedNames.map((name, testIndex) => {
    const failed = outcome(name);
    const duration = name === 'test_timeout_race_condition' ? 244 + (index % 4) * 13
      : name === 'test_resource_pressure_retry' ? 90 + (index % 5) * 8
        : 8 + ((index * 7 + testIndex * 3) % 44);
    return {
      fullName: name,
      title: name,
      status: failed ? 'failed' : 'passed',
      duration,
      ...(failed ? { failureMessages: [failureDetails(name, runNumber)] } : {})
    };
  });

  const report = {
    runId: id,
    commit: commits[Math.floor(index / 10)],
    runner: 'Jest',
    os: runners[index % runners.length],
    timestamp,
    testResults: [{
      name: 'src/ci/reliability.test.js',
      endTime: timestamp,
      assertionResults
    }]
  };
  const file = `${id}.json`;
  await writeFile(join(outputDirectory, file), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  runs.push({
    runId: id,
    file,
    timestamp,
    commit: report.commit,
    runner: `${report.runner} / ${report.os}`,
    totalTests: assertionResults.length,
    passed: assertionResults.filter((result) => result.status === 'passed').length,
    failed: assertionResults.filter((result) => result.status === 'failed').length,
    failedTests: assertionResults.filter((result) => result.status === 'failed').map((result) => result.title)
  });
}

const manifest = {
  dataset: 'FlakeScope Node/Jest CI reliability demo',
  version: 1,
  generatedAt: '2026-11-22T00:00:00.000Z',
  description: '50 deterministic synthetic CI runs with flaky, order-dependent, and stable test behavior. All credentials and identities are intentionally fake.',
  testCount: 15,
  runCount: runs.length,
  runs
};
await writeFile(join(outputDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`Generated ${runs.length} sample CI runs in ${outputDirectory}`);
