import { normalizeErrorMessage, tokenSimilarity } from './normalizer.js';

function hashSignature(signature) {
  let hash = 2166136261;
  for (let index = 0; index < signature.length; index += 1) {
    hash ^= signature.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `failure-${(hash >>> 0).toString(16)}`;
}

function parsedTime(value) {
  const time = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(time) ? time : null;
}

function summarizeGroup(group) {
  const events = group.events;
  const times = events.map((event) => parsedTime(event.timestamp)).filter((time) => time !== null);
  const representative = [...group.signatures.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || group.signature;
  const stackSample = events.find((event) => event.stackTrace)?.stackTrace
    || events.find((event) => event.errorMessage)?.errorMessage
    || '';
  return {
    groupId: hashSignature(representative),
    signature: representative,
    testNames: [...new Set(events.map((event) => event.testName || event.name).filter(Boolean))],
    occurrences: events.length,
    firstSeen: times.length ? new Date(Math.min(...times)).toISOString() : null,
    lastSeen: times.length ? new Date(Math.max(...times)).toISOString() : null,
    sampleStack: String(stackSample).slice(0, 6000)
  };
}

/** Group exact normalized errors, then merge clusters with Jaccard similarity >= threshold. */
export function groupFailures(testResults, { similarityThreshold = 0.8 } = {}) {
  const exact = new Map();
  for (const result of testResults || []) {
    if (result.status !== 'failed') continue;
    const message = result.failureMessage || [result.errorMessage, result.stackTrace].filter(Boolean).join('\n');
    const signature = normalizeErrorMessage(message) || normalizeErrorMessage(`Failure in ${result.testName || result.name}`);
    let group = exact.get(signature);
    if (!group) {
      group = { signature, signatures: new Map([[signature, 0]]), events: [] };
      exact.set(signature, group);
    }
    group.signatures.set(signature, (group.signatures.get(signature) || 0) + 1);
    group.events.push(result);
  }

  const clusters = [...exact.values()];
  const parent = clusters.map((_cluster, index) => index);
  const find = (index) => {
    if (parent[index] !== index) parent[index] = find(parent[index]);
    return parent[index];
  };
  const unite = (left, right) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent[b] = a;
  };

  for (let left = 0; left < clusters.length; left += 1) {
    for (let right = left + 1; right < clusters.length; right += 1) {
      if (tokenSimilarity(clusters[left].signature, clusters[right].signature) >= similarityThreshold) unite(left, right);
    }
  }

  const merged = new Map();
  clusters.forEach((cluster, index) => {
    const root = find(index);
    let target = merged.get(root);
    if (!target) {
      target = { signature: cluster.signature, signatures: new Map(), events: [] };
      merged.set(root, target);
    }
    target.events.push(...cluster.events);
    for (const [signature, count] of cluster.signatures) target.signatures.set(signature, (target.signatures.get(signature) || 0) + count);
  });
  return [...merged.values()].map(summarizeGroup).sort((a, b) => b.occurrences - a.occurrences || a.signature.localeCompare(b.signature));
}
