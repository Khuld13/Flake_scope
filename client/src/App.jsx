import { useEffect, useState } from 'react';
import {
  Activity, AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3,
  Bell, Check, ChevronDown, ChevronLeft, CircleHelp, Clock3, GitBranch, History, Download,
  LayoutDashboard, ListFilter, MoreHorizontal, Plus, Search, Settings2, ShieldCheck,
  Sparkles, Upload, X, Zap
} from 'lucide-react';
import {
  AI_EXECUTION_LABELS, AI_MODE_LABELS, AI_MODES, analyzeFailureCause,
  buildCloudAiPayload, getAiSetupStatus, summarizeFailureGroup
} from './ai/hybridAi.js';
import {
  buildSafeSessionData, deleteAnalysisSession, isFirebaseAuthAvailable, listAnalysisSessions,
  saveAnalysisSession, signInWithGoogle, signOutFirebaseUser, watchFirebaseUser
} from './firebase/sessions.js';
// In production (Firebase Hosting) there is no Express/MongoDB server, so the app runs in browser-only mode
// unless VITE_API_URL is set. This also avoids Chrome's "access local network" prompt on the deployed site.
const API = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? 'http://localhost:4000/api' : '');
const NO_FAILURE_GROUPS = Object.freeze([]);
const apiFetch = (url, options = {}) => API
  ? fetch(url, { credentials: 'include', ...options })
  : Promise.reject(new Error('No API server configured (browser-only mode).'));

function runReportWorker(payload, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./workers/reportParser.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') { onProgress?.(data); return; }
      worker.terminate();
      if (data.type === 'error' || data.error) reject(new Error(data.error || 'Could not analyze this report.'));
      else resolve(data);
    };
    worker.onerror = () => { worker.terminate(); reject(new Error('The report parser could not start. Refresh and try again.')); };
    worker.postMessage(payload);
  });
}

function analyzeFilesInWorker(files, options, onProgress) {
  return runReportWorker({ id: `analysis-${Date.now()}`, task: 'analyze', files, options }, onProgress);
}

function previewFileInWorker(file) {
  return runReportWorker({ id: `preview-${Date.now()}`, task: 'preview', file });
}

function dashboardFromLocalRuns(runs) {
  const observedTests = new Map();
  for (const run of runs) {
    for (const result of run.testResults || []) {
      const key = `${run.repository}::${result.suitePath}::${result.name}`;
      const item = observedTests.get(key) || { name: result.name, suite: result.suitePath, framework: run.runner, outcomes: [] };
      item.outcomes.push({ runId: run.id, status: result.status });
      observedTests.set(key, item);
    }
  }
  const testList = [...observedTests.values()];
  const isFlaky = (test) => {
    const failures = test.outcomes.filter((outcome) => outcome.status === 'failed').length;
    const totalRuns = new Set(test.outcomes.map((outcome) => outcome.runId)).size;
    const hasPass = test.outcomes.some((outcome) => outcome.status === 'passed');
    const rate = totalRuns ? failures / totalRuns : 0;
    return hasPass && failures > 0 && rate >= 0.05 && rate <= 0.95;
  };
  const flakyTests = testList.filter(isFlaky);
  const recentTests = testList.map((test, index) => {
    const failures = test.outcomes.filter((outcome) => outcome.status === 'failed').length;
    const flaky = isFlaky(test);
    return {
      id: `local:${encodeURIComponent(test.name)}`,
      name: test.name,
      suite: test.suite,
      framework: test.framework,
      failures,
      runs: new Set(test.outcomes.map((outcome) => outcome.runId)).size,
      lastSeen: 'in imported report',
      status: flaky ? 'flaky' : failures ? 'investigating' : 'stable',
      owner: 'Unassigned'
    };
  }).filter((test) => test.status !== 'stable').sort((a, b) => b.failures - a.failures).slice(0, 8);
  const totalResults = runs.reduce((sum, run) => sum + (run.totalTests || 0), 0);
  const totalFailures = runs.reduce((sum, run) => sum + (run.failed || 0), 0);
  const flakeRate = testList.length ? Math.round(flakyTests.length / testList.length * 1000) / 10 : 0;
  return {
    mode: 'local',
    metrics: [
      { id: 'flake-rate', label: 'Flake rate', value: `${flakeRate}%`, change: 'from imported history', direction: 'flat', detail: 'tests with both pass and fail results' },
      { id: 'flaky-tests', label: 'Flaky tests', value: String(flakyTests.length), change: `${testList.length} tracked`, direction: 'flat', detail: 'classified across imported runs' },
      { id: 'runs-analyzed', label: 'Runs analyzed', value: String(runs.length), change: `${totalResults} results`, direction: 'flat', detail: 'saved in this browser' },
      { id: 'failed-results', label: 'Failed results', value: String(totalFailures), change: 'review report', direction: 'flat', detail: 'from imported test reports' }
    ],
    trend: [],
    recentTests
  };
}

function localTestDetail(testName, runs, report) {
  const history = runs.flatMap((run) => (run.testResults || [])
    .filter((result) => (result.testName || result.name) === testName)
    .map((result) => ({
      run: { id: result.runId || run.id, repository: run.repository, branch: run.branch, commit: result.commit || run.commit },
      status: result.status,
      observedAt: result.timestamp || run.startedAt,
      failureMessage: result.failureMessage || result.errorMessage || result.stackTrace || '',
      failureFingerprint: report?.failureGroups?.find((group) => group.testNames.includes(testName))?.groupId || ''
    }))).sort((a, b) => new Date(b.observedAt || 0) - new Date(a.observedAt || 0));
  if (!history.length) return null;
  const score = report?.flakyTestScores?.find((item) => item.testName === testName);
  const failures = history.filter((entry) => entry.status === 'failed').length;
  const rate = score?.failureRate ?? failures / history.length;
  const classification = score?.flakiness || (rate > 0.95 ? 'broken' : rate > 0 ? 'flaky' : 'stable');
  const first = runs.flatMap((run) => run.testResults || []).find((result) => (result.testName || result.name) === testName);
  return {
    test: {
      name: testName,
      suite: first?.suitePath || 'Test suite',
      classification,
      failureRate: `${(rate * 100).toFixed(1)}%`,
      framework: first?.runner || 'Jest',
      repository: runs[0]?.repository || 'Local analysis',
      correlations: score?.correlations || []
    },
    history
  };
}

function App() {
  const [dashboard, setDashboard] = useState(null);
  const [localRuns, setLocalRuns] = useState(() => {
    try { return JSON.parse(localStorage.getItem('flakescope.localRuns') || '[]'); } catch { return []; }
  });
  const [analysisReport, setAnalysisReport] = useState(() => {
    try { return JSON.parse(localStorage.getItem('flakescope.latestReport') || 'null'); } catch { return null; }
  });
  const [account, setAccount] = useState(null);
  const [firebaseUser, setFirebaseUser] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historySessions, setHistorySessions] = useState([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [sessionBusy, setSessionBusy] = useState(false);
  const [firebaseAuthError, setFirebaseAuthError] = useState('');
  const [authReady, setAuthReady] = useState(false);
  const [connection, setConnection] = useState('connecting');
  const [page, setPage] = useState('overview');
  const [selectedTestId, setSelectedTestId] = useState(null);
  const [selectedFailureFingerprint, setSelectedFailureFingerprint] = useState('');
  const [aiMode, setAiMode] = useState(() => {
    try {
      const stored = localStorage.getItem('flakescope.aiMode');
      return Object.values(AI_MODES).includes(stored) ? stored : AI_MODES.PREFER_ON_DEVICE;
    } catch { return AI_MODES.PREFER_ON_DEVICE; }
  });
  const [aiStatus, setAiStatus] = useState({ label: AI_EXECUTION_LABELS.LOCAL, detail: 'No AI request has run in this session.' });
  const [aiGroupResults, setAiGroupResults] = useState({});
  const [aiBusyGroup, setAiBusyGroup] = useState('');
  const [cloudPayloadPreview, setCloudPayloadPreview] = useState(null);
  const [rerunMinutes, setRerunMinutes] = useState(() => {
    try { return Math.max(0, Number(localStorage.getItem('flakescope.rerunMinutes')) || 10); } catch { return 10; }
  });
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('All tests');
  const [importOpen, setImportOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [sampleDataLoaded, setSampleDataLoaded] = useState(() => {
    try { return JSON.parse(localStorage.getItem('flakescope.localRuns') || '[]').some((run) => run.sample); } catch { return false; }
  });
  const [importStage, setImportStage] = useState('');
  const [fileName, setFileName] = useState('');
  const [privacyPreview, setPrivacyPreview] = useState(null);
  const [importError, setImportError] = useState('');
  const [importMessage, setImportMessage] = useState('');

  useEffect(() => watchFirebaseUser(setFirebaseUser), []);

  useEffect(() => {
    try { localStorage.setItem('flakescope.localRuns', JSON.stringify(localRuns)); } catch { /* Keep the report in memory when browser storage is full. */ }
  }, [localRuns]);

  useEffect(() => {
    if (analysisReport) {
      try { localStorage.setItem('flakescope.latestReport', JSON.stringify(analysisReport)); } catch { /* Keep the current report visible when browser storage is full. */ }
    }
  }, [analysisReport]);

  useEffect(() => {
    try { localStorage.setItem('flakescope.aiMode', aiMode); } catch { /* Use the selected mode for this session if storage is unavailable. */ }
  }, [aiMode]);

  useEffect(() => {
    try { localStorage.setItem('flakescope.rerunMinutes', String(rerunMinutes)); } catch { /* Keep the current estimate for this session. */ }
  }, [rerunMinutes]);

  useEffect(() => {
    let active = true;
    apiFetch(`${API}/auth/me`).then(async (response) => {
      const me = await response.json();
      if (response.status === 401) return { signedOut: true };
      if (!response.ok) throw new Error(me.message || 'Account status unavailable');
      return me;
    }).then(async (me) => {
      if (!active) return;
      if (me.signedOut) { setAccount({ mode: 'signed-out' }); setAuthReady(true); return; }
      setAccount(me);
      const response = await apiFetch(`${API}/dashboard`);
      if (!response.ok) throw new Error('Dashboard unavailable');
      const data = await response.json();
      if (active) { setDashboard(data); setConnection(data.mode === 'live' ? 'connected' : 'demo'); setAuthReady(true); }
    }).catch(() => { if (active) { setDashboard(dashboardFromLocalRuns(localRuns)); setConnection('offline'); setAuthReady(true); } });
    return () => { active = false; };
  }, []);

  async function refreshDashboard() {
    const response = await apiFetch(`${API}/dashboard`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'Dashboard unavailable');
    setDashboard(data);
    setConnection(data.mode === 'live' ? 'connected' : 'demo');
  }

  async function handleGoogleSignIn() {
    setFirebaseAuthError('');
    try { await signInWithGoogle(); }
    catch (error) { setFirebaseAuthError(error.message || 'Google sign-in failed.'); setImportError(error.message || 'Google sign-in failed.'); }
  }

  function sessionKpis() {
    const hasLocalRows = localResultRows.length > 0;
    return {
      totalRuns: totalRunCount || (analysisReport?.sampleDataset ? 50 : analysisReport ? 1 : 0),
      totalTests: hasLocalRows ? localResultRows.length : analysisReport?.totalTests || 0,
      totalFailures: hasLocalRows ? totalFailures : analysisReport?.failed || 0,
      passed: hasLocalRows ? localResultRows.filter((row) => row.status === 'passed').length : analysisReport?.passed || 0,
      skipped: hasLocalRows ? localResultRows.filter((row) => row.status === 'skipped').length : analysisReport?.skipped || 0,
      flakyTestsCount: rankedFlakyScores.filter((score) => score.flakiness === 'flaky').length,
      estimatedHoursWasted: Number(estimatedHoursWasted),
      rerunMinutes
    };
  }

  async function saveCurrentSession() {
    if (!firebaseUser || !analysisReport) return;
    setSessionBusy(true);
    try {
      const sessionId = await saveAnalysisSession(firebaseUser.uid, analysisReport, sessionKpis());
      setAnalysisReport((current) => ({ ...current, firebaseSessionId: sessionId, firebaseSessionOwner: firebaseUser.uid }));
      setImportMessage('Scrubbed analysis saved to your Google account history.');
    } catch (error) { setHistoryError(error.message || 'Could not save this session.'); }
    finally { setSessionBusy(false); }
  }

  async function openCloudHistory() {
    if (!firebaseUser) return;
    setHistoryOpen(true); setHistoryBusy(true); setHistoryError('');
    try { setHistorySessions(await listAnalysisSessions(firebaseUser.uid)); }
    catch (error) { setHistoryError(error.message || 'Could not load saved sessions.'); }
    finally { setHistoryBusy(false); }
  }

  function restoreCloudSession(session) {
    const kpis = session.kpis || {};
    setAnalysisReport({
      id: `firestore:${session.id}`, firebaseSessionId: session.id, firebaseSessionOwner: firebaseUser.uid,
      startedAt: session.createdAt?.toDate?.()?.toISOString() || new Date().toISOString(),
      repository: 'Saved analysis', branch: '—', commit: '—', runner: 'Jest', sourceFiles: [],
      totalTests: kpis.totalTests || 0, passed: kpis.passed || 0, failed: kpis.totalFailures || 0, skipped: kpis.skipped || 0,
      flaky: kpis.flakyTestsCount || 0, estimatedHoursWasted: kpis.estimatedHoursWasted || 0, rerunMinutes: kpis.rerunMinutes || 10,
      testResults: [], failureGroups: session.failureGroups || [], flakyTestScores: session.scores || [], summaryOnly: true, localOnly: false
    });
    setPage('report'); setHistoryOpen(false);
  }

  async function removeCloudSession(sessionId) {
    try {
      await deleteAnalysisSession(firebaseUser.uid, sessionId);
      setHistorySessions((current) => current.filter((session) => session.id !== sessionId));
      setAnalysisReport((current) => current?.firebaseSessionId === sessionId ? { ...current, firebaseSessionId: null, firebaseSessionOwner: null } : current);
    } catch (error) { setHistoryError(error.message || 'Could not delete this session.'); }
  }

  function exportReport(format) {
    if (!analysisReport) return;
    const safe = buildSafeSessionData(analysisReport, sessionKpis());
    const body = format === 'json' ? JSON.stringify(safe, null, 2) : [
      '# FlakeScope analysis report', '',
      `Generated: ${new Date().toISOString()}`, '',
      '## KPIs', ...Object.entries(safe.kpis).map(([key, value]) => `- **${key}**: ${value}`), '',
      '## Failure groups', ...(safe.failureGroups.length ? safe.failureGroups.flatMap((group) => [
        `### ${group.signature}`, `- Occurrences: ${group.occurrences}`, `- Tests: ${group.testNames.join(', ') || '—'}`,
        `- First / last seen: ${group.firstSeen || '—'} / ${group.lastSeen || '—'}`, '', '```text', group.sampleStack || 'No stack sample', '```', ''
      ]) : ['No failure groups.']),
      '## Test scores', ...(safe.scores.length ? safe.scores.flatMap((score) => [
        `- **${score.testName}** (${score.flakiness}): ${(score.failureRate * 100).toFixed(1)}% · ${score.failures}/${score.totalRuns} failures`,
        `  - Correlations: ${score.correlations.join('; ') || 'None'}`
      ]) : ['No test scores.'])
    ].join('\n');
    const blob = new Blob([body], { type: format === 'json' ? 'application/json' : 'text/markdown' });
    const url = URL.createObjectURL(blob); const anchor = document.createElement('a');
    anchor.href = url; anchor.download = `flakescope-report.${format === 'json' ? 'json' : 'md'}`; anchor.click(); URL.revokeObjectURL(url);
  }

  if (!authReady) return <main className="auth-screen"><div className="auth-card">Loading FlakeScope…</div></main>;
  if (account?.mode === 'signed-out' && !sampleDataLoaded && !firebaseUser) return <AuthScreen onSignedIn={async (result) => { setAccount(result); await refreshDashboard(); }} onGoogleSignIn={handleGoogleSignIn} googleAvailable={isFirebaseAuthAvailable} googleError={importError} onLoadSample={loadSampleData} sampleLoading={importing} sampleStage={importStage} sampleError={importError} />;

  async function importRun(event) {
    event.preventDefault();
    setImportError('');
    setImporting(true);
    setSampleDataLoaded(false);
    try {
      setImportStage('Preparing local analysis…');
      const form = new FormData(event.currentTarget);
      const files = [...(form.getAll('logFile') || [])].filter((file) => file instanceof File && file.size);
      if (!files.length) throw new Error('Choose at least one test report file.');
      if (files.length > 20) throw new Error('Choose up to 20 report files at a time.');
      const oversized = files.find((file) => file.size > 4 * 1024 * 1024);
      if (oversized) throw new Error(`${oversized.name} is larger than the 4 MB per-file limit.`);
      const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
      if (totalBytes > 20 * 1024 * 1024) throw new Error('Selected reports exceed the 20 MB total import limit.');

      const runId = `local-${Date.now()}`;
      const startedAt = new Date().toISOString();
      const requestedRunner = String(form.get('runner') || 'Auto-detect');
      const commit = String(form.get('commit') || 'local-import');
      const analysis = await analyzeFilesInWorker(files, {
        runId,
        commit,
        runner: requestedRunner,
        timestamp: startedAt,
        rerunMinutes
      }, ({ current, total, fileName: currentFile }) => setImportStage(`Scrubbing and parsing ${current} of ${total}: ${currentFile}`));
      const { testResults } = analysis;
      if (testResults.length > 10000) throw new Error('Selected reports contain more than 10,000 test results. Split the import into smaller batches.');

      const passed = testResults.filter((result) => result.status === 'passed').length;
      const failed = testResults.filter((result) => result.status === 'failed').length;
      const skipped = testResults.filter((result) => result.status === 'skipped').length;
      const report = {
        id: runId,
        repository: String(form.get('repository') || 'local-import'),
        branch: String(form.get('branch') || 'local'),
        commit,
        runner: testResults[0]?.runner || requestedRunner,
        startedAt,
        sourceFiles: analysis.sourceFiles,
        totalTests: testResults.length,
        passed,
        failed,
        skipped,
        flaky: analysis.flakyTestScores.filter((score) => score.flakiness === 'flaky').length,
        status: failed === 0 ? 'passed' : passed > 0 ? 'unstable' : 'failed',
        testResults,
        failureGroups: analysis.failureGroups,
        flakyTestScores: analysis.flakyTestScores,
        estimatedHoursWasted: analysis.estimatedHoursWasted,
        rerunMinutes: analysis.rerunMinutes,
        redactionSummary: analysis.redactionSummary,
        scrubbedPreview: analysis.scrubbedPreview,
        previewTruncated: analysis.previewTruncated,
        masked: analysis.redactionSummary.totalRedactions,
        localOnly: true
      };

      if (connection === 'connected') {
        setImportStage(`Saving ${testResults.length} parsed results…`);
        try {
          const response = await apiFetch(`${API}/runs/import`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              repository: report.repository, branch: report.branch, commit: report.commit,
              runner: report.runner, testResults
            })
          });
          const result = await response.json();
          if (!response.ok && response.status !== 503) throw new Error(result.message || 'The test report could not be saved.');
          if (response.ok) Object.assign(report, result.run, { testResults, sourceFiles: report.sourceFiles, masked: report.masked, localOnly: false });
        } catch (error) {
          if (error.message && !/failed to fetch|networkerror|load failed/i.test(error.message)) throw error;
          setConnection('offline');
        }
      }

      const nonSampleRuns = localRuns.filter((run) => !run.sample);
      setLocalRuns([report, ...nonSampleRuns.filter((run) => run.id !== report.id)].slice(0, 30));
      setAnalysisReport(report);
      if (report.localOnly || connection !== 'connected') {
        setDashboard(dashboardFromLocalRuns([report, ...nonSampleRuns]));
      } else {
        await refreshDashboard().catch(() => {});
      }
      setImportMessage(`Analyzed ${report.totalTests} tests from ${files.length} report${files.length === 1 ? '' : 's'}; ${report.masked} sensitive value${report.masked === 1 ? '' : 's'} scrubbed in your browser.`);
      setImportOpen(false);
      setPage('report');
    } catch (error) {
      setImportError(error.message);
    } finally {
      setImporting(false);
      setImportStage('');
    }
  }

  async function loadSampleData() {
    setImportError('');
    setImporting(true);
    try {
      setImportStage('Loading the 50-run sample suite…');
      const analysis = await runReportWorker({
        id: `sample-${Date.now()}`,
        task: 'sample',
        manifestUrl: new URL(`${import.meta.env.BASE_URL}sample-logs/manifest.json`, window.location.origin).href,
        options: { rerunMinutes }
      }, ({ current, total, fileName: currentFile }) => setImportStage(`Scrubbing and analyzing ${current} of ${total}: ${currentFile}`));
      const groupedRuns = new Map();
      for (const result of analysis.testResults) {
        const key = String(result.runId);
        const list = groupedRuns.get(key) || [];
        list.push(result);
        groupedRuns.set(key, list);
      }
      const startedAt = new Date().toISOString();
      const runs = analysis.sampleRuns.map((metadata) => {
        const testResults = groupedRuns.get(metadata.runId) || [];
        const passed = testResults.filter((result) => result.status === 'passed').length;
        const failed = testResults.filter((result) => result.status === 'failed').length;
        const skipped = testResults.filter((result) => result.status === 'skipped').length;
        return {
          id: metadata.runId,
          repository: 'acme/web-platform',
          branch: 'main',
          commit: metadata.commit,
          runner: metadata.runner,
          startedAt: metadata.timestamp,
          sourceFiles: [metadata.file],
          totalTests: testResults.length,
          passed, failed, skipped, flaky: 0,
          status: failed === 0 ? 'passed' : passed > 0 ? 'unstable' : 'failed',
          testResults,
          localOnly: true,
          sample: true
        };
      });
      const report = {
        id: `sample-dataset-${Date.now()}`,
        repository: 'acme/web-platform',
        branch: 'main',
        commit: '5 commits',
        runner: 'Jest · 3 CI runners',
        startedAt,
        sourceFiles: analysis.sourceFiles,
        totalTests: analysis.testResults.length,
        passed: analysis.testResults.filter((result) => result.status === 'passed').length,
        failed: analysis.testResults.filter((result) => result.status === 'failed').length,
        skipped: analysis.testResults.filter((result) => result.status === 'skipped').length,
        flaky: analysis.flakyTestScores.filter((score) => score.flakiness === 'flaky').length,
        status: 'unstable',
        testResults: analysis.testResults,
        failureGroups: analysis.failureGroups,
        flakyTestScores: analysis.flakyTestScores,
        estimatedHoursWasted: analysis.estimatedHoursWasted,
        rerunMinutes: analysis.rerunMinutes,
        redactionSummary: analysis.redactionSummary,
        masked: analysis.redactionSummary.totalRedactions,
        localOnly: true,
        sample: true,
        sampleDataset: analysis.sampleDataset
      };
      const runIds = new Set(runs.map((run) => run.id));
      setLocalRuns((current) => [...runs, ...current.filter((run) => !runIds.has(run.id))].slice(0, 100));
      setDashboard(dashboardFromLocalRuns([...runs, ...localRuns]));
      setAnalysisReport(report);
      setSampleDataLoaded(true);
      setImportMessage(`Loaded ${runs.length} sample CI runs with ${report.totalTests} test results; ${report.masked} fake sensitive values scrubbed in the browser.`);
      setPage('overview');
    } catch (error) {
      setImportError(error.message);
    } finally {
      setImporting(false);
      setImportStage('');
    }
  }

  async function requestGroupSummary(group) {
    setAiBusyGroup(group.groupId);
    const result = await summarizeFailureGroup(group, { mode: aiMode });
    setAiStatus({ label: result.executionMode, detail: result.error || 'Most recent AI execution result.' });
    setAiGroupResults((current) => ({ ...current, [group.groupId]: { ...current[group.groupId], summary: result.summary, summaryError: result.error, summaryExecutionMode: result.executionMode } }));
    setAiBusyGroup('');
  }

  function previewGroupCause(group) {
    const preview = buildCloudAiPayload(group, analysisReport?.flakyTestScores || []);
    setCloudPayloadPreview({
      group,
      payload: preview.payload,
      redactionSummary: preview.redactionSummary,
      sourceRedactions: analysisReport?.redactionSummary?.totalRedactions || 0,
      sourceRedactionCategories: analysisReport?.redactionSummary?.categories || [],
      loading: false
    });
  }

  async function confirmGroupCause() {
    if (!cloudPayloadPreview) return;
    const { group, payload } = cloudPayloadPreview;
    setAiBusyGroup(group.groupId);
    setCloudPayloadPreview((current) => ({ ...current, loading: true }));
    const result = await analyzeFailureCause(group, analysisReport?.flakyTestScores || [], { mode: aiMode, preparedPayload: payload });
    setAiStatus({ label: result.executionMode, detail: result.error || 'Most recent AI execution result.' });
    setAiGroupResults((current) => ({ ...current, [group.groupId]: { ...current[group.groupId], cause: result.likelyCause ? result : null, causeError: result.error } }));
    setAiBusyGroup('');
    setCloudPayloadPreview(null);
  }

  const localResultRows = localRuns.flatMap((run) => (run.testResults || []).map((result) => ({ ...result, _run: run })));
  const totalFailures = localResultRows.filter((result) => result.status === 'failed').length;
  const totalRunCount = new Set(localResultRows.map((result) => result.runId || result._run.id)).size;
  const rankedFlakyScores = (analysisReport?.flakyTestScores || []).filter((score) => score.flakiness !== 'stable')
    .sort((a, b) => b.failureRate - a.failureRate || b.failures - a.failures);
  const estimatedHoursWasted = (totalFailures * rerunMinutes / 60).toFixed(2);
  const overviewGroups = analysisReport?.failureGroups || [];
  const trendByRun = new Map();
  for (const row of localResultRows) {
    const runId = String(row.runId || row._run.id);
    const item = trendByRun.get(runId) || { label: String(row.commit || row._run.commit || runId).slice(0, 8), timestamp: row.timestamp || row._run.startedAt, failures: 0, total: 0 };
    item.total += 1;
    if (row.status === 'failed') item.failures += 1;
    if (!item.timestamp && row.timestamp) item.timestamp = row.timestamp;
    trendByRun.set(runId, item);
  }
  const localTrend = [...trendByRun.values()].sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0)).slice(-16);
  const chartPoints = localTrend.map((item, index, points) => ({
    ...item,
    x: points.length < 2 ? 350 : 20 + index * (660 / (points.length - 1)),
    y: 190 - (item.total ? Math.min(100, item.failures / item.total * 100) / 100 : 0) * 160
  }));
  const chartLine = chartPoints.map((point, index) => `${index ? 'L' : 'M'}${point.x} ${point.y}`).join(' ');
  const chartArea = chartPoints.length ? `${chartLine} L${chartPoints.at(-1).x} 190 L${chartPoints[0].x} 190 Z` : '';

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#overview" aria-label="FlakeScope home">
          <span className="brand-mark"><span /><span /><span /></span>
          <span className="brand-name">flake<span>scope</span></span>
          <span className="workspace-switch"><ChevronDown size={14} /></span>
        </a>
        <div className="workspace-label">WORKSPACE</div>
        <div className="workspace-card"><span className="workspace-avatar">{(account?.workspace?.name || "Demo").slice(0, 1).toUpperCase()}</span><span><b>{account?.workspace?.name || "Demo workspace"}</b><small>{account?.mode === "live" ? "Workspace" : "Sample data"}</small></span><ChevronDown size={15} /></div>
        <div className="nav-section-label">ANALYZE</div>
        <nav className="primary-nav" aria-label="Main navigation">
          <a className={`nav-link ${page === 'overview' ? 'active' : ''}`} href="#overview" onClick={(event) => { event.preventDefault(); setPage('overview'); }}><LayoutDashboard size={17} />Overview{page === 'overview' && <span className="nav-active-indicator" />}</a>
          <a className="nav-link" href="#tests" onClick={(event) => { event.preventDefault(); setPage('overview'); document.getElementById('tests')?.scrollIntoView({ behavior: 'smooth' }); }}><AlertTriangle size={17} />Flaky tests<span className="nav-count">{dashboard?.recentTests?.length ?? 24}</span></a>
          <a className={`nav-link ${page === 'runs' ? 'active' : ''}`} href="#runs" onClick={(event) => { event.preventDefault(); setPage('runs'); }}><Activity size={17} />Test runs{page === 'runs' && <span className="nav-active-indicator" />}</a>
          <a className={`nav-link ${page === 'failures' || page === 'failure-detail' ? 'active' : ''}`} href="#failures" onClick={(event) => { event.preventDefault(); setPage('failures'); }}><BarChart3 size={17} />Failure groups{(page === 'failures' || page === 'failure-detail') && <span className="nav-active-indicator" />}</a>
        </nav>
        <div className="nav-section-label repo-heading">REPOSITORIES <button aria-label="Add repository"><Plus size={14} /></button></div>
        <div className="repo-link"><span className="repo-dot green" /><span>web-platform</span><MoreHorizontal size={15} /></div>
        <div className="repo-link"><span className="repo-dot violet" /><span>api-gateway</span><MoreHorizontal size={15} /></div>
        <button className="add-repo"><Plus size={14} />Connect a repository</button>
        <div className="sidebar-spacer" />
        <div className="sidebar-callout"><div className="callout-icon"><Sparkles size={15} /></div><b>Make tests reliable</b><p>Connect your CI to see every flaky test in one place.</p><button>Connect CI <ArrowRight size={13} /></button><div className="callout-spark">✳</div></div>
        <a className={`nav-link bottom-link ${page === 'settings' ? 'active' : ''}`} href="#settings" onClick={(event) => { event.preventDefault(); setPage('settings'); }}><Settings2 size={17} />Settings</a>
        <a className="nav-link bottom-link" href="#help"><CircleHelp size={17} />Help & support<ArrowRight className="tiny-arrow" size={13} /></a>
        <div className="profile-row"><div className="profile-avatar">{(account?.user?.displayName || firebaseUser?.displayName || "Demo").slice(0, 1).toUpperCase()}</div><span><b>{account?.user?.displayName || firebaseUser?.displayName || "Demo user"}</b><small>{account?.user?.email || firebaseUser?.email || "Sample account"}</small></span>{firebaseUser && <button className="signout-button" onClick={signOutFirebaseUser}>Sign out</button>}{account?.user && <button className="signout-button" onClick={async () => { await apiFetch(`${API}/auth/logout`, { method: "POST" }); setAccount({ mode: "signed-out" }); }}>Workspace out</button>}</div>
      </aside>

      <main className="main-content" id="overview">
        <header className="topbar">
          <div className="breadcrumbs"><span>Workspace</span><span className="crumb-slash">/</span><b>{page === 'overview' ? 'Overview' : page === 'runs' ? 'Test runs' : page === 'report' ? 'Analysis report' : page === 'settings' ? 'Settings' : page === 'failures' || page === 'failure-detail' ? 'Failure groups' : 'Test investigation'}</b></div>
          <div className="topbar-actions"><div className="sync-status"><span className={`status-dot ${connection}`} />{connection === 'connected' ? 'Live data' : connection === 'demo' ? 'Demo data' : connection === 'offline' ? 'API offline' : 'Connecting'}</div><span className={`ai-status-badge ${aiStatus.label === AI_EXECUTION_LABELS.ON_DEVICE ? 'on-device' : aiStatus.label === AI_EXECUTION_LABELS.CLOUD ? 'cloud' : 'local'}`} title={aiStatus.detail}><Sparkles size={13} />{aiStatus.label}</span>{firebaseUser ? <button className="secondary-button firebase-history-button" onClick={openCloudHistory}><History size={14} />History</button> : isFirebaseAuthAvailable && <button className="secondary-button firebase-history-button" onClick={handleGoogleSignIn}>Sign in with Google</button>}<button className="icon-button" aria-label="Notifications"><Bell size={17} /><i /></button><span className="topbar-divider" /><button className="help-button"><CircleHelp size={15} />Help</button></div>
        </header>

        <div className="page-wrap">
          {firebaseAuthError && <div className="offline-banner" role="alert"><AlertTriangle size={15} /><span>{firebaseAuthError}</span><button type="button" onClick={() => setFirebaseAuthError('')}>Dismiss</button></div>}
          {page === 'overview' && <>
          {importMessage && <div className="success-banner"><Check size={15} />{importMessage}{sampleDataLoaded && <button type="button" onClick={() => setPage('report')}>View analysis</button>}<button onClick={() => setImportMessage('')} aria-label="Dismiss import message">×</button></div>}
          {importing && importStage && <div className="import-progress sample-progress" role="status"><span className="progress-track"><i /></span>{importStage}</div>}
          {connection === 'demo' && <div className="demo-banner"><span className="demo-banner-icon"><Sparkles size={14} /></span><span><b>You’re viewing sample data.</b> Connect MongoDB and your CI provider to see your team’s test health.</span><a href="#setup">Set up FlakeScope <ArrowRight size={13} /></a><button aria-label="Dismiss demo notice">×</button></div>}
          {connection === 'offline' && <div className="offline-banner"><AlertTriangle size={15} /><span>{API ? <>API connection failed at <code>{API}</code>.</> : <>Running in browser-only mode.</>} You can still analyze reports, run AI analysis, and save history with Google sign-in; the MongoDB workspace needs the API.</span><button type="button" onClick={() => refreshDashboard().catch(() => setConnection('offline'))}>Retry connection</button></div>}

          <section className="page-heading">
            <div><div className="eyebrow"><span className="eyebrow-line" />{new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date()).toUpperCase()}</div><h1>Good morning, Jordan <span className="wave">✳</span></h1><p className="heading-subtitle">Here’s what’s happening with your test health.</p></div>
            <div className="heading-actions"><button className="secondary-button"><GitBranch size={15} />All repositories<ChevronDown size={14} /></button><button className="secondary-button" onClick={loadSampleData} disabled={importing}><Sparkles size={15} />{sampleDataLoaded ? 'Reload Sample Data' : 'Load Sample Data'}</button><button className="primary-button" onClick={() => { setImportError(''); setFileName(''); setPrivacyPreview(null); setImportOpen(true); }}><Upload size={15} />Import test log</button></div>
          </section>

          <section className="metrics-grid" aria-label="Test health summary">
            <MetricCard metric={{ id: 'total-runs', label: 'Total runs', value: localRuns.length ? String(totalRunCount) : '—', change: 'browser analysis', direction: 'flat', detail: 'unique CI runs analyzed' }} />
            <MetricCard metric={{ id: 'total-failures', label: 'Total failures', value: localRuns.length ? String(totalFailures) : '—', change: 'across imported runs', direction: 'flat', detail: 'failed test results' }} />
            <MetricCard metric={{ id: 'flaky-tests', label: 'Flaky tests', value: localRuns.length ? String(rankedFlakyScores.filter((score) => score.flakiness === 'flaky').length) : '—', change: `${rankedFlakyScores.length} need review`, direction: 'flat', detail: 'scored from run history' }} />
            <article className="metric-card wasted-hours-card"><div className="metric-top"><span>Estimated hours wasted</span><Clock3 size={15} /></div><div className="metric-value-row"><strong>{localRuns.length ? estimatedHoursWasted : '—'}h</strong></div><div className="metric-detail">failed results × minutes per re-run</div><label className="rerun-minutes-control">Minutes per re-run<input aria-label="Minutes per re-run" type="number" min="0" max="240" step="1" value={rerunMinutes} onChange={(event) => setRerunMinutes(Math.max(0, Math.min(240, Number(event.target.value) || 0)))} /></label></article>
            {!dashboard && <div className="loading-card">Loading your test health…</div>}
          </section>

          <section className="content-grid">
            <article className="panel trend-panel" id="insights">
              <div className="panel-heading"><div><h2>Failure trend by run and commit</h2><p>Failed test results as a share of each imported run</p></div><span className="framework-pill">{localTrend.length} recent runs</span></div>
              <div className="chart-legend"><span><i className="legend-dot" />Failure rate</span><span className="chart-compare">commit / run</span></div>
              <div className="chart" aria-label="Failure rate trend across imported runs and commits">
                <div className="chart-y-labels"><span>100%</span><span>75%</span><span>50%</span><span>25%</span><span>0%</span></div>
                <div className="chart-plot">
                  <div className="chart-gridlines"><i /><i /><i /><i /><i /></div>
                  <svg className="chart-svg" viewBox="0 0 700 190" preserveAspectRatio="none" role="img" aria-label="Flake rate line chart">
                    <defs><linearGradient id="areaFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#7067ee" stopOpacity=".16" /><stop offset="100%" stopColor="#7067ee" stopOpacity="0" /></linearGradient></defs>
                    <path className="chart-area" d={chartArea} />
                    <path className="chart-line" d={chartLine} />
                    {chartPoints.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r="4" className="chart-point" />)}
                  </svg>
                  <div className="chart-x-labels">{chartPoints.map((item, index) => index % Math.max(1, Math.ceil(chartPoints.length / 6)) === 0 || index === chartPoints.length - 1 ? <span key={`${item.label}-${index}`}>{item.label}</span> : null)}</div>
                </div>
              </div>
              <div className="chart-footer"><span><span className="chart-foot-icon"><Activity size={14} /></span>{localRuns.length ? `${totalRunCount} runs · ${new Set(localRuns.map((run) => run.commit)).size} commits` : 'Import or load sample runs to populate the trend'}</span><button className="table-footer-link" onClick={() => setPage('runs')}>View runs <ArrowRight size={13} /></button></div>
            </article>

            <article className="panel health-panel dashboard-groups-panel" id="runs">
              <div className="panel-heading"><div><h2>Failure groups</h2><p>Normalized errors from the latest Worker analysis</p></div><button className="more-button" onClick={() => setPage('report')} aria-label="Open full analysis report"><ArrowRight size={16} /></button></div>
              {overviewGroups.length ? <div className="dashboard-group-list">{overviewGroups.slice(0, 5).map((group) => <button className="dashboard-group-row" key={group.groupId} onClick={() => { setSelectedFailureFingerprint(group.groupId); setPage('failure-detail'); }}><span className="dashboard-group-icon"><AlertTriangle size={14} /></span><span><b>{group.signature}</b><small>{group.testNames.slice(0, 2).join(', ')}</small></span><strong>{group.occurrences}</strong></button>)}</div> : <div className="dashboard-group-empty">Import a report or load sample runs to see normalized failure groups.</div>}
              <button className="panel-link panel-link-button" onClick={() => setPage('failures')}>Explore failure groups <ArrowRight size={14} /></button>
            </article>
          </section>

          <section className="panel tests-panel" id="tests">
            <div className="tests-heading"><div><div className="title-inline"><h2>Ranked flaky tests</h2><span className="small-count">{rankedFlakyScores.length}</span></div><p>Sorted by failure rate; broken and suspicious tests are included for review.</p></div></div>
            <div className="table-toolbar"><label className="search-field"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search tests..." /></label><button className="filter-button" onClick={() => setFilter(filter === 'All tests' ? 'Flaky' : 'All tests')}><ListFilter size={14} />{filter}<ChevronDown size={13} /></button><label className="rerun-table-setting">Minutes per re-run<input aria-label="Minutes per re-run" type="number" min="0" max="240" value={rerunMinutes} onChange={(event) => setRerunMinutes(Math.max(0, Math.min(240, Number(event.target.value) || 0)))} /></label></div>
            <div className="table-scroll"><table><thead><tr><th>TEST</th><th>FAILURE RATE</th><th>FAILURES / RUNS</th><th>FIRST FAILURE COMMIT</th><th>CLASSIFICATION</th><th>CORRELATIONS</th></tr></thead><tbody>
              {rankedFlakyScores.filter((score) => `${score.testName} ${score.suitePath}`.toLowerCase().includes(query.toLowerCase()) && (filter === 'All tests' || score.flakiness === filter.toLowerCase())).map((score) => <tr key={`${score.suitePath}-${score.testName}`}><td><button className="test-open" onClick={() => { setSelectedTestId(`local:${encodeURIComponent(score.testName)}`); setPage('test'); }}>{score.testName}</button><small className="history-meta">{score.suitePath}</small></td><td>{(score.failureRate * 100).toFixed(1)}%</td><td>{score.failures} / {score.totalRuns}</td><td>{score.firstFailureCommit || '—'}</td><td><span className={`status-pill ${score.flakiness}`}>{score.flakiness}</span></td><td className="ranked-correlations">{score.correlations.length ? score.correlations.join('; ') : '—'}</td></tr>)}
              {rankedFlakyScores.length === 0 && <tr><td colSpan="6" className="empty-state">Load sample runs or import a report to calculate ranked flaky test scores.</td></tr>}
            </tbody></table></div>
            <div className="table-footer"><span>Showing <b>{rankedFlakyScores.length}</b> tests across <b>{totalRunCount}</b> runs</span><button className="table-footer-link" onClick={() => setPage('report')}>Full analysis <ArrowRight size={13} /></button></div>
          </section>

          <footer className="page-footer"><span><ShieldCheck size={14} />Your data is private to your workspace</span><span>FlakeScope <b>v0.1.0</b><span className="footer-dot">·</span><a href="#docs">Docs</a><span className="footer-dot">·</span><a href="#status">System status</a></span></footer>
          </>}
          {page === 'settings' && <AiSettings mode={aiMode} onModeChange={setAiMode} status={aiStatus} setup={getAiSetupStatus()} onBack={() => setPage('overview')} />}
          {page === 'report' && analysisReport && <AnalysisReport report={analysisReport} onBack={() => setPage('overview')} onRuns={() => setPage('runs')} onSelectGroup={(groupId) => { setSelectedFailureFingerprint(groupId); setPage('failure-detail'); }} aiMode={aiMode} aiStatus={aiStatus} aiGroupResults={aiGroupResults} aiBusyGroup={aiBusyGroup} onSummarize={requestGroupSummary} onAnalyzeCause={previewGroupCause} onSaveSession={saveCurrentSession} onExport={exportReport} savingSession={sessionBusy} firebaseUser={firebaseUser} />}
          {page === 'runs' && <RunHistory localRuns={localRuns} onBack={() => setPage('overview')} onSelectRun={(runId) => { const localRun = localRuns.find((run) => run.id === runId); if (localRun) { setAnalysisReport(localRun); setPage('report'); } else { setSelectedTestId(runId); setPage('run-detail'); } }} />}
          {page === 'test' && <TestInvestigation testId={selectedTestId} localRuns={localRuns} analysisReport={analysisReport} aiGroupResults={aiGroupResults} aiBusyGroup={aiBusyGroup} aiMode={aiMode} onSummarize={requestGroupSummary} onAnalyzeCause={previewGroupCause} onBack={() => setPage('overview')} onSelectFailure={(fingerprint) => { setSelectedFailureFingerprint(fingerprint); setPage('failure-detail'); }} />}
          {page === 'run-detail' && <RunInvestigation runId={selectedTestId} onBack={() => setPage('runs')} onSelectTest={(testId) => { setSelectedTestId(testId); setPage('test'); }} />}
          {page === 'failures' && <FailureExplorer localGroups={analysisReport?.failureGroups} onBack={() => setPage('overview')} onSelect={(fingerprint) => { setSelectedFailureFingerprint(fingerprint); setPage('failure-detail'); }} />}
          {page === 'failure-detail' && <FailureInvestigation fingerprint={selectedFailureFingerprint} localRuns={localRuns} analysisReport={analysisReport} aiGroupResults={aiGroupResults} aiBusyGroup={aiBusyGroup} aiMode={aiMode} onSummarize={requestGroupSummary} onAnalyzeCause={previewGroupCause} onBack={() => setPage('failures')} onSelectTest={(testId) => { setSelectedTestId(testId); setPage('test'); }} />}
        </div>
      </main>
      {importOpen && <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setImportOpen(false); }}>
        <section className="import-dialog" role="dialog" aria-modal="true" aria-labelledby="import-title">
          <div className="dialog-heading"><span className="dialog-icon"><Upload size={17} /></span><button className="dialog-close" onClick={() => setImportOpen(false)} aria-label="Close dialog"><X size={17} /></button><h2 id="import-title">Import a test run</h2><p>Upload a Jest JSON report or Jest/Vitest terminal output to start tracking test reliability.</p></div>
          <form className="import-form" onSubmit={importRun}>
            <label className="file-drop"><input name="logFile" type="file" accept=".json,.txt,.log,application/json,text/plain" multiple onChange={async (event) => { const files = [...(event.target.files || [])]; setFileName(files.length > 1 ? `${files.length} reports selected` : files[0]?.name || ''); setPrivacyPreview(null); if (files[0]) { try { setPrivacyPreview(await previewFileInWorker(files[0])); } catch (error) { setImportError(error.message); } } }} required /><span className="file-drop-icon"><Upload size={17} /></span><b>{fileName || 'Choose test reports'}</b><small>Jest JSON, .txt, or .log · up to 20 files, 4 MB each</small></label>
            <details className="privacy-preview" open><summary><ShieldCheck size={14} />Privacy preview · sanitized text only</summary><p>{privacyPreview?.redactionSummary?.totalRedactions ?? 0} values masked. This preview is generated locally; the original file stays in this browser.</p><pre>{privacyPreview ? `${privacyPreview.text}${privacyPreview.truncated ? '\n… preview truncated' : ''}` : 'Choose a file to create a sanitized preview.'}</pre></details><div className="form-row"><label>Repository<input name="repository" defaultValue="acme/web-platform" required /></label><label>Branch<input name="branch" defaultValue="main" required /></label></div>
            <div className="form-row"><label>Test runner<select name="runner" defaultValue="Auto-detect"><option>Auto-detect</option><option>Jest</option><option>Vitest</option><option>Pytest</option></select></label><label>Commit<input name="commit" placeholder="Optional SHA" /></label></div>
            {importError && <div className="dialog-error"><AlertTriangle size={14} />{importError}</div>}
            {importing && <div className="import-progress" role="status"><span className="progress-track"><i /></span>{importStage}</div>}
            <div className="dialog-actions"><button type="button" className="secondary-button" onClick={() => setImportOpen(false)} disabled={importing}>Cancel</button><button type="submit" className="primary-button" disabled={importing}>{importing ? 'Working...' : 'Import run'}<ArrowRight size={14} /></button></div>
          </form>
        </section>
      </div>}
      {cloudPayloadPreview && <div className="dialog-backdrop cloud-payload-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !cloudPayloadPreview.loading) setCloudPayloadPreview(null); }}>
        <section className="cloud-payload-dialog" role="dialog" aria-modal="true" aria-labelledby="cloud-payload-title">
          <div className="dialog-heading"><span className="dialog-icon cloud-dialog-icon"><ShieldCheck size={17} /></span><button className="dialog-close" onClick={() => setCloudPayloadPreview(null)} disabled={cloudPayloadPreview.loading} aria-label="Close cloud payload preview"><X size={17} /></button><h2 id="cloud-payload-title">What Gets Sent to Cloud AI</h2><p>Review the exact scrubbed data object before sending this failure group for cause analysis.</p></div>
          <div className="cloud-payload-privacy"><ShieldCheck size={16} /><span><b>No raw logs are included.</b> Only the payload below will be sent to Firebase AI Logic after you confirm.</span></div>
          <div className="cloud-redaction-counts"><span>{cloudPayloadPreview.sourceRedactions} secret/PII values masked during report import{cloudPayloadPreview.sourceRedactionCategories.length ? ` (${cloudPayloadPreview.sourceRedactionCategories.map((item) => `${item.type}: ${item.count}`).join(', ')})` : ''}</span><span>{cloudPayloadPreview.redactionSummary.totalRedactions} additional redactions while preparing this payload</span></div>
          <pre className="cloud-payload-json">{JSON.stringify(cloudPayloadPreview.payload, null, 2)}</pre>
          <div className="dialog-actions"><button className="secondary-button" onClick={() => setCloudPayloadPreview(null)} disabled={cloudPayloadPreview.loading}>Cancel</button><button className="primary-button" onClick={confirmGroupCause} disabled={cloudPayloadPreview.loading}>{cloudPayloadPreview.loading ? 'Requesting cloud analysis…' : 'Send scrubbed payload'}<ArrowRight size={14} /></button></div>
        </section>
      </div>}
      {historyOpen && <div className="history-drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setHistoryOpen(false); }}>
        <aside className="history-drawer" role="dialog" aria-modal="true" aria-labelledby="cloud-history-title">
          <header><div><span className="drawer-kicker"><History size={14} /> PRIVATE CLOUD HISTORY</span><h2 id="cloud-history-title">Saved analyses</h2><p>Only scrubbed groups, scores, and KPIs are stored.</p></div><button className="drawer-close" aria-label="Close history" onClick={() => setHistoryOpen(false)}><X size={18} /></button></header>
          {historyError && <div className="drawer-error" role="alert">{historyError}</div>}
          {historyBusy ? <div className="history-empty">Loading saved sessions…</div> : !historySessions.length ? <div className="history-empty">No cloud sessions yet. Open an analysis report and choose “Save to history”.</div> : <div className="cloud-session-list">{historySessions.map((session) => <article className="cloud-session-card" key={session.id}>
            <div><b>{session.kpis?.totalRuns || 0} runs · {session.kpis?.totalFailures || 0} failures</b><small>{formatDate(session.createdAt?.toDate?.()?.toISOString())}</small><small>{session.failureGroups?.length || 0} groups · {session.scores?.length || 0} scored tests</small></div>
            <span><button className="drawer-open" onClick={() => restoreCloudSession(session)}>Reload</button><button className="drawer-delete" onClick={() => removeCloudSession(session.id)}>Delete</button></span>
          </article>)}</div>}
          <footer><ShieldCheck size={14} /> Raw logs and individual run rows are never saved here.</footer>
        </aside>
      </div>}
    </div>
  );
}

function AiGroupInsight({ group, result = {}, busy, mode, onSummarize, onAnalyzeCause }) {
  return <div className="ai-group-insight">
    {result.summary && <div className="ai-generated-text"><b>AI summary · {result.summaryExecutionMode || 'local inference'}</b><span>{result.summary}</span></div>}
    {result.summaryError && <span className="ai-inline-error">{result.summaryError}</span>}
    {result.cause && <div className="ai-cause-card"><span className="ai-suggestion-label">AI suggestion · verify before applying</span><b>Likely cause</b><p>{result.cause.likelyCause}</p><b>Evidence</b><ul>{result.cause.evidence.map((item, index) => <li key={index}>{item}</li>)}</ul><b>Suggested fix</b><p>{result.cause.suggestedFix}</p><small>Confidence: {Math.round(result.cause.confidence * 100)}% · {result.cause.executionMode}</small></div>}
    {result.causeError && <span className="ai-inline-error">{result.causeError}</span>}
    <span className="ai-group-actions"><button className="ai-action-button" onClick={() => onSummarize(group)} disabled={busy}>{busy ? 'Working…' : result.summary ? 'Regenerate summary' : 'Summarize failure'}</button><button className="ai-action-button cloud-action" onClick={() => onAnalyzeCause(group)} disabled={busy || mode === AI_MODES.ONLY_ON_DEVICE}>{mode === AI_MODES.ONLY_ON_DEVICE ? 'Cloud analysis disabled in on-device-only mode' : 'Preview cloud cause analysis'}</button></span>
  </div>;
}

function AnalysisReport({ report, onBack, onRuns, onSelectGroup, aiMode, aiStatus, aiGroupResults, aiBusyGroup, onSummarize, onAnalyzeCause, onSaveSession, onExport, savingSession, firebaseUser }) {
  const groups = report.failureGroups || [];
  const flakyScores = report.flakyTestScores || [];

  return <>
    <section className="page-heading report-page-heading">
      <div><button className="back-link" onClick={onBack}><ChevronLeft size={14} />Back to overview</button><h1>Analysis report</h1><p className="heading-subtitle">{report.sampleDataset ? `${report.sourceFiles?.length || 50} sample CI runs · ${report.sampleDataset}` : report.sourceFiles?.join(', ') || 'Imported test report'} · analyzed {formatDate(report.startedAt)}</p></div>
      <div className="heading-actions report-export-actions"><button className="secondary-button" onClick={() => onExport('md')}><Download size={14} />Markdown</button><button className="secondary-button" onClick={() => onExport('json')}><Download size={14} />JSON</button>{firebaseUser && <button className="secondary-button" onClick={onSaveSession} disabled={savingSession || (report.firebaseSessionOwner === firebaseUser.uid && report.firebaseSessionId)}><ShieldCheck size={14} />{savingSession ? 'Saving…' : report.firebaseSessionOwner === firebaseUser.uid && report.firebaseSessionId ? 'Saved to history' : 'Save to history'}</button>}<button className="secondary-button" onClick={onRuns}><Activity size={15} />All test runs</button></div>
    </section>
    {report.summaryOnly && <p className="report-privacy-note summary-history-note"><ShieldCheck size={15} />This history entry contains summary data only. Raw logs, source files, and per-run test rows were never saved.</p>}
    <section className="detail-stats report-summary" aria-label="Analysis summary">
      <article className="panel"><span>Tests analyzed</span><b>{report.totalTests}</b><small>{report.sourceFiles?.length || 1} report file{(report.sourceFiles?.length || 1) === 1 ? '' : 's'}</small></article>
      <article className="panel"><span>Passed</span><b className="result-pass">{report.passed}</b><small>successful results</small></article>
      <article className="panel"><span>Failed</span><b className="result-fail">{report.failed}</b><small>{groups.length} failure signature{groups.length === 1 ? '' : 's'}</small></article>
      <article className="panel"><span>Skipped</span><b>{report.skipped || 0}</b><small>{report.runner} results</small></article>
      <article className="panel"><span>Estimated time wasted</span><b>{report.estimatedHoursWasted || 0}h</b><small>{report.rerunMinutes || 10} min per rerun</small></article>
    </section>
    {groups.length > 0 && <section className="panel report-groups"><div className="investigation-heading"><div><h2>Failure signatures</h2><p>Normalized errors are grouped and near-matches are merged. AI receives scrubbed signatures and stack samples only.</p></div><span className="small-count report-failure-count">{groups.length} groups</span></div><div className="report-group-list">{groups.map((group) => <article className="report-group ai-report-group" key={group.groupId}>
      <span className="report-group-icon"><AlertTriangle size={16} /></span>
      <span className="report-group-main"><b>{group.signature}</b><small>{group.testNames.slice(0, 4).join(', ')}{group.testNames.length > 4 ? ` and ${group.testNames.length - 4} more` : ''}<button className="inline-detail-link" onClick={() => onSelectGroup(group.groupId)}>Open group details</button></small>
        <AiGroupInsight group={group} result={aiGroupResults[group.groupId] || {}} busy={aiBusyGroup === group.groupId} mode={aiMode} onSummarize={onSummarize} onAnalyzeCause={onAnalyzeCause} />
      </span>
      <strong>{group.occurrences}<small>{group.occurrences === 1 ? 'failure' : 'failures'}</small></strong>
    </article>)}</div><p className="ai-status-note"><Sparkles size={13} />Active AI execution: {aiStatus.label} · Mode: {AI_MODE_LABELS[aiMode]}</p></section>}
    {flakyScores.length > 0 && <section className="panel report-score-panel"><div className="investigation-heading"><div><h2>Flakiness scores</h2><p>Scores use distinct run IDs; one run alone cannot prove a test is flaky.</p></div><span className="small-count">{flakyScores.filter((score) => score.flakiness === 'flaky').length} flaky</span></div><div className="table-scroll"><table className="history-table report-table"><thead><tr><th>TEST</th><th>RUNS</th><th>FAILURES</th><th>FAILURE RATE</th><th>CLASSIFICATION</th><th>CORRELATIONS</th></tr></thead><tbody>{flakyScores.map((score) => <tr key={`${score.suitePath}-${score.testName}`}><td className="report-test-name">{score.testName}<small className="history-meta">{score.suitePath}</small></td><td>{score.totalRuns}</td><td>{score.failures}</td><td>{(score.failureRate * 100).toFixed(1)}%</td><td><span className={`run-status ${score.flakiness === 'broken' ? 'failed' : score.flakiness === 'suspicious' ? 'unstable' : score.flakiness === 'flaky' ? 'flaky' : 'passed'}`}>{score.flakiness}</span></td><td>{score.correlations.length ? score.correlations.join('; ') : '—'}</td></tr>)}</tbody></table></div></section>}
    {!report.summaryOnly && <section className="panel report-results"><div className="investigation-heading"><div><h2>Test results</h2><p>{report.repository} · {report.branch} · {report.commit}</p></div><span className="framework-pill">{report.runner}</span></div><div className="table-scroll"><table className="history-table report-table"><thead><tr><th>RESULT</th><th>TEST</th><th>SUITE / FILE</th><th>DURATION</th></tr></thead><tbody>{(report.testResults || []).map((test, index) => <tr key={`${test.suitePath}-${test.name}-${index}`}><td><span className={`run-status ${test.status === 'failed' ? 'failed' : test.status === 'skipped' ? 'browser-saved' : 'passed'}`}>{test.status}</span></td><td className="report-test-name">{test.name}{test.failureMessage && <details className="report-failure-detail"><summary>View failure detail</summary><pre className="failure-message">{test.failureMessage}</pre></details>}</td><td>{test.suitePath}</td><td>{test.durationMs ? `${test.durationMs} ms` : '—'}</td></tr>)}</tbody></table></div></section>}
    {!report.summaryOnly && <p className="report-privacy-note"><ShieldCheck size={15} />Raw report files stayed in your browser. Cloud history saves only scrubbed groups, scores, and KPIs.</p>}
  </>;
}

function AiSettings({ mode, onModeChange, status, setup, onBack }) {
  return <>
    <section className="page-heading"><div><button className="back-link" onClick={onBack}><ChevronLeft size={14} />Back to overview</button><h1>AI & privacy settings</h1><p className="heading-subtitle">Choose where scrubbed failure analysis runs.</p></div><span className={`ai-status-badge ${status.label === AI_EXECUTION_LABELS.ON_DEVICE ? 'on-device' : status.label === AI_EXECUTION_LABELS.CLOUD ? 'cloud' : 'local'}`}><Sparkles size={13} />{status.label}</span></section>
    <section className="panel ai-settings-panel"><div className="investigation-heading"><div><h2>Inference mode</h2><p>This preference is stored in this browser and applied to each AI request.</p></div></div>
      <div className="ai-mode-options">{Object.values(AI_MODES).map((option) => <label className={`ai-mode-option ${mode === option ? 'selected' : ''}`} key={option}><input type="radio" name="aiMode" value={option} checked={mode === option} onChange={() => onModeChange(option)} /><span><b>{AI_MODE_LABELS[option]}</b><small>{option === AI_MODES.PREFER_ON_DEVICE ? 'Try Gemini Nano first; Firebase AI Logic can fall back to cloud Gemini when Nano is unavailable.' : option === AI_MODES.ONLY_ON_DEVICE ? 'Never use cloud inference. Requests stay on-device or return local-only when Nano is unavailable.' : 'Use cloud Gemini for summaries and root-cause analysis.'}</small></span></label>)}</div>
    </section>
    <section className="panel ai-settings-panel ai-setup-panel"><div className="investigation-heading"><div><h2>AI service status</h2><p>Current execution and Firebase setup checks.</p></div></div>
      <dl className="ai-setup-list"><div><dt>Active execution</dt><dd>{status.label}</dd></div><div><dt>Firebase AI Logic</dt><dd>{setup.configured ? `Configured · ${setup.cloudModel}` : 'Not configured'}</dd></div><div><dt>App Check</dt><dd>{setup.appCheckConfigured ? 'Initialized' : 'Not initialized · configure a site key or development debug token'}</dd></div></dl>
      {!setup.configured && <p className="ai-setup-help">Set the Firebase web app values in <code>.env.local</code> (repository root). Use <code>VITE_APPCHECK_DEBUG_TOKEN=true</code> in development and register the emitted debug token in Firebase App Check.</p>}
      {setup.configured && <p className="ai-setup-help">On-device Gemini Nano currently requires a supported desktop Chrome browser and can download a model on first use. Requests show which inference path actually ran.</p>}
    </section>
  </>;
}

function RunHistory({ onBack, onSelectRun, localRuns = [] }) {
  const [runs, setRuns] = useState([]);
  const [mode, setMode] = useState('loading');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');

  useEffect(() => {
    let active = true;
    apiFetch(`${API}/runs`).then((response) => response.json()).then((data) => {
      if (active) {
        const serverRuns = data.runs || [];
        const serverIds = new Set(serverRuns.map((run) => run.id));
        const localOnlyRuns = localRuns.filter((run) => !serverIds.has(run.id)).map((run) => ({ ...run, origin: 'browser' }));
        setRuns([...localOnlyRuns, ...serverRuns]);
        setMode(data.mode || 'live');
      }
    }).catch(() => { if (active) { setRuns(localRuns); setMode('error'); } });
    return () => { active = false; };
  }, []);

  const filtered = runs.filter((run) => `${run.repository} ${run.branch} ${run.commit} ${run.runner}`.toLowerCase().includes(query.toLowerCase()) && (status === 'all' || run.status === status));
  return <>
    <section className="page-heading"><div><button className="back-link" onClick={onBack}><ChevronLeft size={14} />Back to overview</button><h1>Test runs</h1><p className="heading-subtitle">A history of imported runs across your repositories.</p></div></section>
    <section className="panel history-panel">
      <div className="history-toolbar"><label className="search-field"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search repository, branch, commit..." /></label><select className="history-select" value={status} onChange={(event) => setStatus(event.target.value)}><option value="all">All statuses</option><option value="passed">Passed</option><option value="unstable">Unstable</option><option value="failed">Failed</option></select><span className="history-total">{filtered.length} runs</span></div>
      {mode === 'loading' ? <div className="history-empty">Loading run history…</div> : mode === 'error' && !localRuns.length ? <div className="history-empty">Couldn’t load workspace history. Browser-saved reports remain available when the API reconnects.</div> : !filtered.length ? <div className="history-empty"><span className="empty-icon"><Activity size={18} /></span><b>No runs found</b><p>Import a Jest JSON or Jest/Vitest text report to create the first analysis.</p></div> : <div className="table-scroll"><table className="history-table"><thead><tr><th>RUN</th><th>RESULTS</th><th>FLAKY</th><th>FRAMEWORK</th><th>STATUS</th><th><span className="sr-only">Open run</span></th></tr></thead><tbody>{filtered.map((run) => <tr key={run.id}><td><span className="history-repo">{run.repository}</span><small className="history-meta">{formatDate(run.startedAt)} · {run.branch} · {run.commit}{run.origin === 'browser' ? ' · saved in this browser' : ''}</small></td><td><b className="result-pass">{run.passed} passed</b><span className="muted-of"> · </span><b className="result-fail">{run.failed} failed</b><small className="history-meta">{run.totalTests} tests</small></td><td>{run.flaky ?? 0}</td><td><span className="framework-pill">{run.runner}</span></td><td><span className={`run-status ${run.status}`}>{run.status}</span></td><td><button className="row-open" aria-label={`Open ${run.repository} test run`} onClick={() => onSelectRun(run.id)}><ArrowRight size={14} /></button></td></tr>)}</tbody></table></div>}
    </section>
  </>;
}

function TestInvestigation({ testId, localRuns = [], analysisReport, aiGroupResults, aiBusyGroup, aiMode, onSummarize, onAnalyzeCause, onBack, onSelectFailure }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const localName = testId?.startsWith('local:') ? decodeURIComponent(testId.slice(6)) : '';
  useEffect(() => {
    let active = true;
    setData(null);
    setError('');
    if (localName) {
      const local = localTestDetail(localName, localRuns, analysisReport);
      if (local) setData(local);
      else setError('No browser-saved results were found for this test.');
      return () => { active = false; };
    }
    apiFetch(`${API}/tests/${testId}`).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Couldn’t load test history.');
      return result;
    }).then((result) => { if (active) setData(result); }).catch((cause) => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [testId, localName, localRuns, analysisReport]);

  if (error) return <><section className="page-heading"><div><button className="back-link" onClick={onBack}><ChevronLeft size={14} />Back to tests</button><h1>Test investigation</h1></div></section><div className="panel detail-message"><AlertTriangle size={17} />{error}</div></>;
  if (!data) return <div className="panel detail-message">Loading test history…</div>;
  const test = data.test;
  const failures = data.history.filter((entry) => entry.status === 'failed').length;
  const passes = data.history.filter((entry) => entry.status === 'passed').length;
  const relatedGroups = (analysisReport?.failureGroups || []).filter((group) => group.testNames.includes(test.name));
  return <>
    <section className="page-heading"><div><button className="back-link" onClick={onBack}><ChevronLeft size={14} />Back to tests</button><div className="detail-title"><span className={`test-status-icon ${test.classification}`}><AlertTriangle size={15} /></span><div><h1>{test.name}</h1><p className="heading-subtitle">{test.suite}</p></div></div></div><span className={`run-status ${test.classification}`}>{test.classification.replace('-', ' ')}</span></section>
    <section className="detail-stats"><article className="panel"><span>Failure rate</span><b>{test.failureRate}%</b><small>of recent observed runs</small></article><article className="panel"><span>Passed</span><b className="result-pass">{passes}</b><small>observations in history</small></article><article className="panel"><span>Failed</span><b className="result-fail">{failures}</b><small>observations in history</small></article><article className="panel"><span>Test runner</span><b className="detail-framework">{test.framework}</b><small>{test.repository}</small></article></section>
    {test.correlations?.length > 0 && <section className="panel investigation-panel"><div className="investigation-heading"><div><h2>Observed correlations</h2><p>Patterns found in the imported run history.</p></div></div><ul className="correlation-list">{test.correlations.map((item) => <li key={item}>{item}</li>)}</ul></section>}
    <section className="panel investigation-panel"><div className="investigation-heading"><div><h2>Run-by-run outcomes</h2><p>Each cell represents one CI run. Hover or focus to see its commit and timestamp.</p></div></div><div className="run-outcome-strip">{[...data.history].reverse().map((entry, index) => <span className={`outcome-cell ${entry.status}`} title={`${entry.status} · ${entry.run?.commit || ''} · ${formatDate(entry.observedAt)}`} key={`${entry.run?.id}-${index}`} aria-label={`${entry.status} in ${entry.run?.id}`} />)}</div><div className="outcome-strip-legend"><span><i className="passed" />Passed</span><span><i className="failed" />Failed</span></div></section>
    <section className="panel investigation-panel"><div className="investigation-heading"><div><h2>Outcome history</h2><p>Most recent observations first. Mixed pass and fail results indicate flakiness.</p></div><span className="small-count">{data.history.length} observations</span></div>{data.history.length === 0 ? <div className="history-empty">No outcomes are attached to this test yet.</div> : <div className="timeline">{data.history.map((entry, index) => <article className="timeline-item" key={`${entry.run?.id || index}-${index}`}><span className={`timeline-mark ${entry.status}`}>{entry.status === 'passed' ? <Check size={13} /> : entry.status === 'failed' ? <X size={13} /> : <span>–</span>}</span><div className="timeline-content"><div className="timeline-top"><b className={`result-${entry.status === 'passed' ? 'pass' : entry.status === 'failed' ? 'fail' : 'skip'}`}>{entry.status}</b><time>{formatDate(entry.observedAt)}</time></div><p>{entry.run ? `${entry.run.repository} · ${entry.run.branch} · ${entry.run.commit}` : 'Run details are no longer available'}</p>{entry.failureFingerprint && <button className="signature-link" onClick={() => onSelectFailure(entry.failureFingerprint)}>Open failure group <ArrowRight size={13} /></button>}{entry.failureMessage && <pre className="failure-message">{entry.failureMessage}</pre>}</div></article>)}</div>}</section>
    {relatedGroups.map((group) => <section className="panel investigation-panel" key={group.groupId}><div className="investigation-heading"><div><h2>Related failure group</h2><p>{group.occurrences} occurrences · {group.signature}</p></div><button className="table-footer-link" onClick={() => onSelectFailure(group.groupId)}>Open group detail <ArrowRight size={13} /></button></div><pre className="failure-message signature-sample">{group.sampleStack || group.signature}</pre><AiGroupInsight group={group} result={aiGroupResults[group.groupId] || {}} busy={aiBusyGroup === group.groupId} mode={aiMode} onSummarize={onSummarize} onAnalyzeCause={onAnalyzeCause} /></section>)}
  </>;
}

function FailureExplorer({ localGroups = NO_FAILURE_GROUPS, onBack, onSelect }) {
  const [failures, setFailures] = useState([]);
  const [mode, setMode] = useState('loading');
  const [query, setQuery] = useState('');
  useEffect(() => {
    let active = true;
    if (localGroups.length) {
      setFailures(localGroups.map((group) => ({
        fingerprint: group.groupId,
        summary: group.signature,
        repositories: ['acme/web-platform'],
        affectedTests: group.testNames.length,
        occurrences: group.occurrences,
        lastSeenAt: group.lastSeen
      })));
      setMode('local');
      return () => { active = false; };
    }
    apiFetch(`${API}/failures`).then((response) => response.json()).then((data) => {
      if (active) { setFailures(data.failures || []); setMode(data.mode || 'live'); }
    }).catch(() => { if (active) setMode('error'); });
    return () => { active = false; };
  }, [localGroups]);
  const filtered = failures.filter((failure) => `${failure.summary} ${(failure.repositories || []).join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  return <>
    <section className="page-heading"><div><button className="back-link" onClick={onBack}><ChevronLeft size={14} />Back to overview</button><h1>Failure groups</h1><p className="heading-subtitle">Repeated errors grouped by their normalized message.</p></div></section>
    <section className="panel history-panel"><div className="history-toolbar"><label className="search-field"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search failure messages or repositories..." /></label><span className="history-total">{filtered.length} groups</span></div>
      {mode === 'loading' ? <div className="history-empty">Loading failure groups…</div> : mode === 'error' ? <div className="history-empty">Couldn’t load failure groups. Check the API and refresh.</div> : mode === 'demo' ? <div className="history-empty"><span className="empty-icon"><AlertTriangle size={18} /></span><b>Failure groups appear here</b><p>Connect MongoDB and import failing Jest JSON reports with failure messages to start grouping errors.</p></div> : filtered.length === 0 ? <div className="history-empty"><span className="empty-icon"><AlertTriangle size={18} /></span><b>No matching failure groups</b><p>Failure groups are created when imported test results include a failure message.</p></div> : <div className="signature-list">{filtered.map((failure) => <button className="signature-card" key={failure.fingerprint} onClick={() => onSelect(failure.fingerprint)}><span className="signature-symbol"><AlertTriangle size={16} /></span><span className="signature-card-main"><b>{failure.summary}</b><small>{failure.repositories.join(', ') || 'Unknown repository'} · {failure.affectedTests} affected {failure.affectedTests === 1 ? 'test' : 'tests'}</small></span><span className="signature-count"><b>{failure.occurrences}</b><small>occurrences</small></span><span className="signature-last">{formatDate(failure.lastSeenAt)}<ArrowRight size={14} /></span></button>)}</div>}
    </section>
  </>;
}

function FailureInvestigation({ fingerprint, localRuns = [], analysisReport, aiGroupResults, aiBusyGroup, aiMode, onSummarize, onAnalyzeCause, onBack, onSelectTest }) {
  const [failure, setFailure] = useState(null);
  const [error, setError] = useState('');
  const localGroup = analysisReport?.failureGroups?.find((group) => group.groupId === fingerprint);
  useEffect(() => {
    let active = true;
    setFailure(null);
    setError('');
    if (localGroup) {
      setFailure({ local: true, group: localGroup });
      return () => { active = false; };
    }
    apiFetch(`${API}/failures/${fingerprint}`).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Couldn’t load this failure group.');
      return result.failure;
    }).then((data) => { if (active) setFailure(data); }).catch((cause) => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [fingerprint, localGroup, localRuns]);
  if (error) return <><section className="page-heading"><div><button className="back-link" onClick={onBack}><ChevronLeft size={14} />Back to failure groups</button><h1>Failure investigation</h1></div></section><div className="panel detail-message"><AlertTriangle size={17} />{error}</div></>;
  if (!failure) return <div className="panel detail-message">Loading failure details…</div>;
  if (failure.local) {
    const group = failure.group;
    const scores = (analysisReport?.flakyTestScores || []).filter((score) => group.testNames.includes(score.testName));
    const correlations = [...new Set(scores.flatMap((score) => score.correlations || []))];
    const runOutcomeMap = new Map();
    for (const run of localRuns) {
      for (const result of run.testResults || []) {
        if (!group.testNames.includes(result.testName || result.name)) continue;
        const runId = String(result.runId || run.id);
        const outcome = runOutcomeMap.get(runId) || { run: { ...run, id: runId, commit: result.commit || run.commit, startedAt: result.timestamp || run.startedAt }, status: 'passed' };
        if (result.status === 'failed') outcome.status = 'failed';
        runOutcomeMap.set(runId, outcome);
      }
    }
    const runOutcomes = [...runOutcomeMap.values()].sort((a, b) => new Date(a.run.startedAt || 0) - new Date(b.run.startedAt || 0));
    return <>
      <section className="page-heading"><div><button className="back-link" onClick={onBack}><ChevronLeft size={14} />Back to failure groups</button><div className="detail-title"><span className="test-status-icon investigating"><AlertTriangle size={15} /></span><div><h1>{group.signature}</h1><p className="heading-subtitle">Normalized failure signature across local CI runs</p></div></div></div><span className="run-status failed">{group.occurrences} occurrences</span></section>
      <section className="detail-stats"><article className="panel"><span>Occurrences</span><b>{group.occurrences}</b><small>across imported runs</small></article><article className="panel"><span>Affected tests</span><b>{group.testNames.length}</b><small>unique test cases</small></article><article className="panel"><span>First seen</span><b className="detail-date">{group.firstSeen ? formatDate(group.firstSeen) : 'Unknown'}</b><small>earliest observed failure</small></article><article className="panel"><span>Last seen</span><b className="detail-date">{group.lastSeen ? formatDate(group.lastSeen) : 'Unknown'}</b><small>latest observed failure</small></article></section>
      <section className="panel investigation-panel"><div className="investigation-heading"><div><h2>Run-by-run outcomes</h2><p>Failure status for tests associated with this signature.</p></div><span className="small-count">{runOutcomes.length} runs</span></div><div className="run-outcome-strip">{runOutcomes.map(({ run, status }, index) => <span className={`outcome-cell ${status}`} title={`${run.id} · ${run.commit} · ${formatDate(run.startedAt)}`} aria-label={`${status} in ${run.id}`} key={`${run.id}-${index}`} />)}</div><div className="outcome-strip-legend"><span><i className="passed" />Passed</span><span><i className="failed" />Failed</span></div></section>
      {correlations.length > 0 && <section className="panel investigation-panel"><div className="investigation-heading"><div><h2>Correlations</h2><p>Patterns in the affected test history.</p></div></div><ul className="correlation-list">{correlations.map((item) => <li key={item}>{item}</li>)}</ul></section>}
      <section className="panel investigation-panel"><div className="investigation-heading"><div><h2>Scrubbed stack sample</h2><p>Local paths and sensitive values are replaced before display or AI requests.</p></div></div><pre className="failure-message signature-sample">{group.sampleStack || group.signature}</pre><AiGroupInsight group={group} result={aiGroupResults[group.groupId] || {}} busy={aiBusyGroup === group.groupId} mode={aiMode} onSummarize={onSummarize} onAnalyzeCause={onAnalyzeCause} /></section>
      <section className="panel investigation-panel signature-tests"><div className="investigation-heading"><div><h2>Affected tests</h2><p>Open a test to review its history and related failure context.</p></div></div><div className="table-scroll"><table className="history-table"><thead><tr><th>TEST</th><th>FAILURE RATE</th><th>CLASSIFICATION</th></tr></thead><tbody>{group.testNames.map((name) => { const score = scores.find((item) => item.testName === name); return <tr key={name}><td><button className="test-open" onClick={() => onSelectTest(`local:${encodeURIComponent(name)}`)}>{name}</button></td><td>{score ? `${(score.failureRate * 100).toFixed(1)}%` : '—'}</td><td>{score?.flakiness || '—'}</td></tr>; })}</tbody></table></div></section>
    </>;
  }
  const apiAiGroup = {
    groupId: fingerprint,
    signature: failure.summary || failure.normalizedMessage || '',
    sampleStack: failure.sampleMessage || failure.normalizedMessage || '',
    testNames: (failure.tests || []).map((test) => test.name)
  };
  return <>
    <section className="page-heading"><div><button className="back-link" onClick={onBack}><ChevronLeft size={14} />Back to failure groups</button><div className="detail-title"><span className="test-status-icon investigating"><AlertTriangle size={15} /></span><div><h1>{failure.summary}</h1><p className="heading-subtitle">Last seen {formatDate(failure.lastSeenAt)}</p></div></div></div><span className="run-status failed">{failure.occurrences} occurrences</span></section>
    <section className="detail-stats"><article className="panel"><span>Total occurrences</span><b>{failure.occurrences}</b><small>across imported runs</small></article><article className="panel"><span>Affected tests</span><b>{failure.tests.length}</b><small>unique test cases</small></article><article className="panel"><span>Repositories</span><b>{failure.repositories.length}</b><small>with this signature</small></article><article className="panel"><span>First seen</span><b className="detail-date">{new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(failure.firstSeenAt))}</b><small>when signature appeared</small></article></section>
    <section className="panel investigation-panel"><div className="investigation-heading"><div><h2>Representative failure</h2><p>Stack frames and changing IDs are removed when signatures are grouped.</p></div></div><pre className="failure-message signature-sample">{failure.sampleMessage || failure.normalizedMessage}</pre><AiGroupInsight group={apiAiGroup} result={aiGroupResults[fingerprint] || {}} busy={aiBusyGroup === fingerprint} mode={aiMode} onSummarize={onSummarize} onAnalyzeCause={onAnalyzeCause} /></section>
    <section className="panel investigation-panel signature-tests"><div className="investigation-heading"><div><h2>Affected tests</h2><p>Open a test to review its pass and fail history.</p></div></div><div className="table-scroll"><table className="history-table"><thead><tr><th>TEST</th><th>SUITE</th><th>OCCURRENCES</th><th>LAST SEEN</th></tr></thead><tbody>{failure.tests.map((test) => <tr key={String(test.testCaseId)}><td><button className="test-open" onClick={() => onSelectTest(String(test.testCaseId))}>{test.name}</button></td><td>{test.filePath}</td><td>{test.occurrences}</td><td>{formatDate(test.lastSeenAt)}</td></tr>)}</tbody></table></div></section>
  </>;
}

function RunInvestigation({ runId, onBack, onSelectTest }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    apiFetch(`${API}/runs/${runId}`).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Couldn’t load run details.');
      return result;
    }).then((result) => { if (active) setData(result); }).catch((cause) => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [runId]);

  if (error) return <><section className="page-heading"><div><button className="back-link" onClick={onBack}><ChevronLeft size={14} />Back to runs</button><h1>Run details</h1></div></section><div className="panel detail-message"><AlertTriangle size={17} />{error}</div></>;
  if (!data) return <div className="panel detail-message">Loading run details…</div>;
  const run = data.run;
  return <>
    <section className="page-heading"><div><button className="back-link" onClick={onBack}><ChevronLeft size={14} />Back to runs</button><h1>Run details</h1><p className="heading-subtitle">{run.repository} · {run.branch} · {run.commit} · {run.origin === 'github-actions' ? 'GitHub Actions' : 'Manual import'}</p></div><span className={`run-status ${run.status}`}>{run.status}</span></section>
    <section className="detail-stats"><article className="panel"><span>Total tests</span><b>{run.totalTests}</b><small>{run.runner} report</small></article><article className="panel"><span>Passed</span><b className="result-pass">{run.passed}</b><small>successful outcomes</small></article><article className="panel"><span>Failed</span><b className="result-fail">{run.failed}</b><small>failed outcomes</small></article><article className="panel"><span>Flaky</span><b>{run.flaky}</b><small>mixed results found</small></article></section>
    <section className="panel investigation-panel"><div className="investigation-heading"><div><h2>Tests in this run</h2><p>Open a test to see its history across runs.</p></div></div><div className="table-scroll"><table className="history-table"><thead><tr><th>TEST</th><th>SUITE</th><th>STATUS</th><th>DURATION</th></tr></thead><tbody>{(run.testResults || []).map((result, index) => <tr key={`${result.testCaseId || result.name}-${index}`}><td>{result.testCaseId ? <button className="test-open" onClick={() => onSelectTest(String(result.testCaseId))}>{result.name}</button> : result.name}</td><td>{result.suitePath}</td><td><span className={`result-${result.status === 'passed' ? 'pass' : result.status === 'failed' ? 'fail' : 'skip'}`}>{result.status}</span></td><td>{result.durationMs ? `${result.durationMs} ms` : '—'}</td></tr>)}</tbody></table></div></section>
  </>;
}

function AuthScreen({ onSignedIn, onGoogleSignIn, googleAvailable, googleError, onLoadSample, sampleLoading, sampleStage, sampleError }) {
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [newToken, setNewToken] = useState('');
  const [pendingAccount, setPendingAccount] = useState(null);
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('');
    const form = new FormData(event.currentTarget);
    try {
      const response = await apiFetch(`${API}/auth/${register ? 'register' : 'login'}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(form.entries()))
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not sign in.');
      const account = { mode: 'live', user: result.user, workspace: result.workspace };
      if (result.ingestToken) { setNewToken(result.ingestToken); setPendingAccount(account); }
      else onSignedIn(account);
    } catch (cause) { setError(cause.message); } finally { setBusy(false); }
  }
  return <main className="auth-screen"><form className="auth-card" onSubmit={submit}>
    <div className="brand-mark"><span /><span /><span /></div><h1>{register ? 'Create your workspace' : 'Welcome to FlakeScope'}</h1>
    <p>Sign in to review test health for your team.</p>
    {googleAvailable && <><button type="button" className="google-signin-button" onClick={onGoogleSignIn}><span className="google-mark">G</span>Continue with Google</button><div className="auth-or-divider"><span />or use a workspace account<span /></div></>}
    {googleError && <div className="auth-error" role="alert">{googleError}</div>}
    {register && <><label>Your name<input name="displayName" required maxLength="80" autoComplete="name" /></label><label>Workspace name<input name="workspaceName" required maxLength="80" autoComplete="organization" /></label></>}
    <label>Email<input name="email" type="email" required autoComplete="email" /></label>
    <label>Password<input name="password" type="password" minLength={register ? 12 : undefined} required autoComplete={register ? 'new-password' : 'current-password'} />{register && <small>Use at least 12 characters.</small>}</label>
    {error && <div className="auth-error" role="alert">{error}</div>}
    {newToken && <div className="auth-token"><b>Save your CI ingest token now</b><code>{newToken}</code><small>It is shown only once. Store it as the GitHub Actions secret FLAKESCOPE_INGEST_TOKEN.</small></div>}
    {pendingAccount ? <button type="button" className="primary-button auth-submit" onClick={() => onSignedIn(pendingAccount)}>Continue to workspace</button> : <><button className="primary-button auth-submit" disabled={busy}>{busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'}</button>
    <button type="button" className="auth-toggle" onClick={() => { setRegister(!register); setError(''); }}>{register ? 'Already have an account? Sign in' : 'New to FlakeScope? Create a workspace'}</button>
    <button type="button" className="auth-toggle" disabled={sampleLoading} onClick={onLoadSample}>{sampleLoading ? sampleStage || 'Loading sample runs…' : 'Explore with 50 sample CI runs'}</button>
    {sampleError && <div className="auth-error" role="alert">{sampleError}</div>}</>}
    <small className="auth-footnote">Google sign-in is optional and enables private Firestore session history. Workspace account access requires a connected MongoDB database.</small>
  </form></main>;
}

function formatDate(value) {
  if (!value) return 'Unknown date';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

function MetricCard({ metric }) {
  const isDown = metric.direction === 'down';
  const isFlat = metric.direction === 'flat';
  return <article className="metric-card"><div className="metric-top"><span>{metric.label}</span><button aria-label={`More about ${metric.label}`}><MoreHorizontal size={16} /></button></div><div className="metric-value-row"><strong>{metric.value}</strong><span className={`metric-change ${isFlat ? '' : isDown ? 'positive' : 'neutral'}`}>{!isFlat && (isDown ? <ArrowDownRight size={14} /> : <ArrowUpRight size={14} />)}{metric.change}</span></div><div className="metric-detail">{metric.detail}</div><div className={`metric-sparkline ${metric.id}`}><svg viewBox="0 0 120 32" preserveAspectRatio="none"><path d={metric.id === 'flaky-tests' ? 'M0 25 L20 18 L40 22 L60 10 L80 16 L100 7 L120 13' : metric.id === 'reruns-saved' ? 'M0 25 L20 22 L40 17 L60 20 L80 9 L100 13 L120 3' : metric.id === 'mean-time' ? 'M0 5 L20 12 L40 10 L60 18 L80 14 L100 23 L120 26' : 'M0 5 L20 13 L40 11 L60 18 L80 15 L100 23 L120 27'} /><path className="spark-fill" d={metric.id === 'flaky-tests' ? 'M0 25 L20 18 L40 22 L60 10 L80 16 L100 7 L120 13 L120 32 L0 32 Z' : metric.id === 'reruns-saved' ? 'M0 25 L20 22 L40 17 L60 20 L80 9 L100 13 L120 3 L120 32 L0 32 Z' : metric.id === 'mean-time' ? 'M0 5 L20 12 L40 10 L60 18 L80 14 L100 23 L120 26 L120 32 L0 32 Z' : 'M0 5 L20 13 L40 11 L60 18 L80 15 L100 23 L120 27 L120 32 L0 32 Z'} /></svg></div></article>;
}

export default App;

