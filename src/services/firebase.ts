import { initializeApp } from 'firebase/app';
import { getToken, initializeAppCheck, ReCaptchaV3Provider, type AppCheck } from 'firebase/app-check';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import { getAuth } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import firebaseJson from '../../firebase.json';

const firestoreDatabaseId =
  ((firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ??
    firebaseJson.firestore?.database ??
    '').trim();

const app = initializeApp({
  apiKey: firebaseConfig.apiKey,
  authDomain: firebaseConfig.authDomain,
  projectId: firebaseConfig.projectId,
  storageBucket: firebaseConfig.storageBucket,
  messagingSenderId: firebaseConfig.messagingSenderId,
  appId: firebaseConfig.appId,
});

const recaptchaSiteKey =
  typeof firebaseConfig.recaptchaSiteKey === 'string' ? firebaseConfig.recaptchaSiteKey.trim() : '';

let appCheckInstance: AppCheck | null = null;
if (typeof window !== 'undefined' && recaptchaSiteKey.length > 0) {
  try {
    appCheckInstance = initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(recaptchaSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (error) {
    console.warn('Firebase App Check could not be initialized:', error);
  }
}

function createFirestoreInstance(): Firestore {
  if (typeof window !== 'undefined' && typeof indexedDB !== 'undefined') {
    try {
      return initializeFirestore(
        app,
        {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        },
        firestoreDatabaseId || undefined,
      );
    } catch (error) {
      console.warn('Firestore persistent cache unavailable; using default cache:', error);
    }
  }
  return firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app);
}

export const appCheck = appCheckInstance;
export const db = createFirestoreInstance();
export const auth = getAuth(app);

/**
 * Returns the X-Firebase-AppCheck header when App Check is configured.
 * Fails open to an empty object so local/unconfigured environments keep working
 * while enforcement is controlled server-side via FIREBASE_APP_CHECK_ENFORCE.
 */
export async function getAppCheckHeaders(): Promise<Record<string, string>> {
  if (!appCheckInstance) return {};
  try {
    const result = await getToken(appCheckInstance, false);
    return result.token ? { 'X-Firebase-AppCheck': result.token } : {};
  } catch {
    return {};
  }
}
