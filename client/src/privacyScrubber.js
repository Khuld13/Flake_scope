const bearerPattern = /\bBearer\s+([A-Za-z0-9._~+/-]+=*)/gi;
const knownTokenPattern = /\b(?:gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,}|glpat-[A-Za-z0-9_-]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{25,}|sk-(?:proj-)?[A-Za-z0-9_-]{16,})\b/g;
const jwtPattern = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const urlCredentialPattern = /\b(https?:\/\/)([^/@:\s]+):([^/@\s]+)@/gi;
const keyValuePattern = /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|authorization)\b(\s*[:=]\s*)(["']?)([^"'`\s,;}\]]+)\3/gi;
const emailPattern = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const ipv4Pattern = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const ipv6Pattern = /\b(?:[A-F0-9]{1,4}:){2,7}[A-F0-9]{0,4}\b/gi;
const internalHostPattern = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:internal|intranet|corp|lan|local|private|svc)\b/gi;
const windowsPathPattern = /\b[A-Z]:\\[^\s"'<>|?*]+/gi;
const unixPathPattern = /\/(?:Users|home|root|tmp|workspace|workspaces|private\/var|var\/folders|mnt\/data)\/[^\s"'<>|,;)]*/gi;
const usernameAssignmentPattern = /\b(USERNAME|USERPROFILE|HOME|LOGNAME)\s*[:=]\s*([^\s"'`,;]+)/gi;

function cleanValue(value) {
  return String(value || '').replace(/[),;]+$/, '');
}

/** Mask sensitive values with stable per-category placeholders and a preview summary. */
export function scrubLog(source) {
  let text = String(source ?? '');
  const nextIndex = new Map();
  const counts = new Map();
  const placeholders = new Map();
  const findingsOrder = [];

  const placeholder = (type, rawValue) => {
    const value = cleanValue(rawValue);
    if (!value || /^<\/?[A-Z_]+_\d+>$/i.test(value)) return value;
    const key = `${type}:${value.toLowerCase()}`;
    let token = placeholders.get(key);
    if (!token) {
      token = `<${type}_${(nextIndex.get(type) || 0) + 1}>`;
      placeholders.set(key, token);
      nextIndex.set(type, (nextIndex.get(type) || 0) + 1);
      findingsOrder.push(type);
    }
    counts.set(type, (counts.get(type) || 0) + 1);
    return token;
  };

  text = text.replace(urlCredentialPattern, (_match, protocol, username, password) => {
    return `${protocol}${placeholder('USERNAME', username)}:${placeholder('CREDENTIAL', password)}@`;
  });
  text = text.replace(bearerPattern, (_match, token) => `Bearer ${placeholder('TOKEN', token)}`);
  text = text.replace(knownTokenPattern, (token) => placeholder('TOKEN', token));
  text = text.replace(jwtPattern, (token) => placeholder('JWT', token));
  text = text.replace(keyValuePattern, (_match, key, separator, quote, value) => {
    const type = /password|passwd|pwd|secret|authorization/i.test(key) ? 'CREDENTIAL' : 'TOKEN';
    return `${key}${separator}${quote}${placeholder(type, value)}${quote}`;
  });
  text = text.replace(emailPattern, (email) => placeholder('EMAIL', email));
  text = text.replace(ipv4Pattern, (address) => placeholder('IP', address));
  text = text.replace(ipv6Pattern, (address) => placeholder('IP', address));
  text = text.replace(internalHostPattern, (host) => placeholder('HOST', host));
  text = text.replace(usernameAssignmentPattern, (_match, key, username) => `${key}=${placeholder('USERNAME', username)}`);
  text = text.replace(windowsPathPattern, (path) => placeholder('PATH', path));
  text = text.replace(unixPathPattern, (path) => placeholder('PATH', path));

  const findings = [...new Set(findingsOrder)].map((type) => ({ type, count: counts.get(type) || 0 }));
  const redactionSummary = {
    totalRedactions: findings.reduce((total, finding) => total + finding.count, 0),
    categories: findings.map(({ type, count }) => ({ type, count }))
  };
  return { text, findings, redactionSummary };
}
