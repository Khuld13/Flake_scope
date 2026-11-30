import { scrubLog } from '../privacyScrubber.js';
import { analyzeReports } from '../core/analysisPipeline.js';

async function readFileRecord(record) {
  const file = record?.file || record;
  const name = String(record?.name || file?.name || 'test-report.log');
  if (typeof record?.text === 'string') return { name, text: record.text };
  if (!file || typeof file.text !== 'function') throw new Error(`${name}: could not read this file in the browser worker.`);
  return { name, text: await file.text() };
}

self.onmessage = async ({ data }) => {
  try {
    if (data.task === 'preview') {
      const report = await readFileRecord(data.report || data.file);
      const scrubbed = scrubLog(report.text);
      self.postMessage({
        id: data.id,
        type: 'preview',
        text: scrubbed.text.slice(0, 1600),
        truncated: scrubbed.text.length > 1600,
        findings: scrubbed.findings,
        redactionSummary: scrubbed.redactionSummary
      });
      return;
    }

    if (data.task === 'sample') {
      const manifestUrl = new URL(data.manifestUrl || '/sample-logs/manifest.json', self.location.origin);
      const manifestResponse = await fetch(manifestUrl);
      if (!manifestResponse.ok) throw new Error('The sample dataset manifest could not be loaded.');
      const manifest = await manifestResponse.json();
      if (!Array.isArray(manifest.runs) || manifest.runs.length !== 50) throw new Error('The sample dataset must contain exactly 50 indexed runs.');
      const reports = [];
      for (const [index, run] of manifest.runs.entries()) {
        const fileUrl = new URL(run.file, manifestUrl);
        const response = await fetch(fileUrl);
        if (!response.ok) throw new Error(`Could not load sample run ${run.runId}.`);
        reports.push({ name: run.file, text: await response.text() });
        self.postMessage({ id: data.id, type: 'progress', current: index + 1, total: manifest.runs.length, fileName: run.file });
      }
      const analysis = analyzeReports(reports, data.options || {});
      self.postMessage({
        id: data.id,
        type: 'result',
        ...analysis,
        sampleDataset: manifest.dataset,
        sampleRuns: manifest.runs.map(({ runId, file, timestamp, commit, runner }) => ({ runId, file, timestamp, commit, runner }))
      });
      return;
    }

    const sourceFiles = data.files || (data.file ? [data.file] : []);
    if (!sourceFiles.length) throw new Error('Choose at least one test report file.');
    const reports = [];
    for (const [index, record] of sourceFiles.entries()) {
      const item = await readFileRecord(record);
      reports.push(item);
      self.postMessage({ id: data.id, type: 'progress', current: index + 1, total: sourceFiles.length, fileName: item.name });
    }
    const analysis = analyzeReports(reports, data.options || {});
    self.postMessage({ id: data.id, type: 'result', ...analysis });
  } catch (error) {
    self.postMessage({ id: data.id, type: 'error', error: error.message || 'Could not analyze this report.' });
  }
};
