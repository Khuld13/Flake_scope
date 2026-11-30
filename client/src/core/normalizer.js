const windowsPath = /\b[A-Za-z]:\\(?:[^\\\s"'<>|]+\\)*[^\\\s"'<>|]*/g;
const unixAbsolutePath = /\/(?:Users|home|root|tmp|workspace|workspaces|private\/var|var\/folders|opt|srv)\/[^\s"'<>|),;]+/g;
const sourcePath = /(?:^|[\s(])((?:\.\.?\/)?(?:[\w.-]+\/)+[\w.-]+\.(?:[cm]?[jt]sx?|py|java|go|rb|php|cs|cpp?|h|sql|sh)(?::\d+(?::\d+)?)?)/gim;

/** Replace unstable details so related failures produce comparable signatures. */
export function normalizeErrorMessage(message) {
  return String(message || '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi, '<UUID>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<ADDR>')
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/gi, '<TIMESTAMP>')
    .replace(/\b\d+(?:\.\d+)?\s*(?:milliseconds?|msecs?|ms|seconds?|secs?|s)\b/gi, '<N>')
    .replace(windowsPath, '<PATH>')
    .replace(unixAbsolutePath, '<PATH>')
    .replace(sourcePath, (_match, path) => ` <PATH>`)
    .replace(/\b\d+(?:\.\d+)?\b/g, '<N>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
    .toLowerCase();
}

export function tokenizeSignature(signature) {
  return new Set(String(signature || '').toLowerCase().match(/[a-z]+|<[^>]+>/g) || []);
}

export function tokenSimilarity(left, right) {
  const a = tokenizeSignature(left);
  const b = tokenizeSignature(right);
  if (!a.size && !b.size) return 1;
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  const union = a.size + b.size - intersection;
  return union ? intersection / union : 1;
}
