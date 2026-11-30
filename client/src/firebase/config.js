import { getApp, getApps, initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaV3Provider } from 'firebase/app-check';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const env = import.meta.env;
const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID
};

export const isFirebaseConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId);
export const firebaseApp = isFirebaseConfigured
  ? (getApps().length ? getApp() : initializeApp(firebaseConfig))
  : null;
export const firebaseAuth = firebaseApp ? getAuth(firebaseApp) : null;
export const firestoreDb = firebaseApp ? getFirestore(firebaseApp) : null;

// Treat unfilled template values (e.g. "your-recaptcha-v3-site-key") as "not set".
const realValue = (value) => {
  const text = String(value || '').trim();
  return text && !/^your[-_]/i.test(text) ? text : '';
};

const debugToken = env.DEV ? realValue(env.VITE_APPCHECK_DEBUG_TOKEN) : '';
const recaptchaSiteKey = realValue(env.VITE_RECAPTCHA_V3_SITE_KEY);

// Debug-token flow (local development only): the SDK prints a token in the console that you register in
// Firebase console > App Check > Apps > Manage debug tokens.
if (firebaseApp && debugToken && typeof self !== 'undefined') {
  self.FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken === 'true' ? true : debugToken;
}

// App Check starts when there is a real reCAPTCHA v3 site key, or (dev only) a debug token.
// The 'debug' key below is never sent to reCAPTCHA: the debug provider short-circuits attestation.
const appCheckSiteKey = recaptchaSiteKey || (debugToken ? 'debug' : '');

export const appCheck = firebaseApp && appCheckSiteKey
  ? initializeAppCheck(firebaseApp, {
      provider: new ReCaptchaV3Provider(appCheckSiteKey),
      isTokenAutoRefreshEnabled: true
    })
  : null;

export const isAppCheckConfigured = Boolean(appCheck);
