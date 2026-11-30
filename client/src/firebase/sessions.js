import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { addDoc, collection, deleteDoc, doc, getDocs, limit, orderBy, query, serverTimestamp } from 'firebase/firestore';
import { firebaseAuth, firestoreDb } from './config.js';
import { scrubLog } from '../privacyScrubber.js';

const sessionCollection = (uid) => collection(firestoreDb, 'users', uid, 'sessions');
const cleanText = (value, max = 4000) => scrubLog(String(value ?? '')).text.slice(0, max);
const finite = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;

export const isFirebaseAuthAvailable = Boolean(firebaseAuth && firestoreDb);
export const watchFirebaseUser = (callback) => firebaseAuth ? onAuthStateChanged(firebaseAuth, callback) : () => {};
export async function signInWithGoogle() {
  if (!firebaseAuth) throw new Error('Add the Firebase web app settings to client/.env to enable Google sign-in.');
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return (await signInWithPopup(firebaseAuth, provider)).user;
}
export async function signOutFirebaseUser() {
  if (firebaseAuth) await signOut(firebaseAuth);
}

/** Whitelist and scrub the only fields permitted in a cloud session document or export. */
export function buildSafeSessionData(report, kpis = {}) {
  const failureGroups = (report?.failureGroups || []).slice(0, 500).map((group) => ({
    groupId: cleanText(group.groupId, 160),
    signature: cleanText(group.signature, 1200),
    testNames: (group.testNames || []).slice(0, 100).map((name) => cleanText(name, 240)),
    occurrences: finite(group.occurrences),
    firstSeen: cleanText(group.firstSeen, 100),
    lastSeen: cleanText(group.lastSeen, 100),
    sampleStack: cleanText(group.sampleStack, 5000)
  }));
  const scores = (report?.flakyTestScores || []).slice(0, 1000).map((score) => ({
    testName: cleanText(score.testName, 240),
    suitePath: cleanText(score.suitePath, 500),
    totalRuns: finite(score.totalRuns),
    failures: finite(score.failures),
    failureRate: finite(score.failureRate),
    firstFailureCommit: cleanText(score.firstFailureCommit, 180),
    flakiness: ['stable', 'suspicious', 'flaky', 'broken'].includes(score.flakiness) ? score.flakiness : 'stable',
    correlations: (score.correlations || []).slice(0, 20).map((item) => cleanText(typeof item === 'string' ? item : JSON.stringify(item), 500))
  }));
  return {
    kpis: {
      totalRuns: finite(kpis.totalRuns), totalTests: finite(kpis.totalTests), totalFailures: finite(kpis.totalFailures),
      passed: finite(kpis.passed), skipped: finite(kpis.skipped), flakyTestsCount: finite(kpis.flakyTestsCount),
      estimatedHoursWasted: finite(kpis.estimatedHoursWasted), rerunMinutes: finite(kpis.rerunMinutes)
    },
    failureGroups,
    scores
  };
}

export async function saveAnalysisSession(uid, report, kpis) {
  if (!firestoreDb || !uid) throw new Error('Sign in with Google and configure Firestore to save session history.');
  const data = buildSafeSessionData(report, kpis);
  const reference = await addDoc(sessionCollection(uid), { ...data, createdAt: serverTimestamp() });
  return reference.id;
}

export async function listAnalysisSessions(uid) {
  if (!firestoreDb || !uid) return [];
  const snapshot = await getDocs(query(sessionCollection(uid), orderBy('createdAt', 'desc'), limit(50)));
  return snapshot.docs.map((entry) => ({ id: entry.id, ...entry.data() }));
}

export async function deleteAnalysisSession(uid, sessionId) {
  if (!firestoreDb || !uid || !sessionId) throw new Error('A signed-in owner and session ID are required.');
  await deleteDoc(doc(firestoreDb, 'users', uid, 'sessions', sessionId));
}
