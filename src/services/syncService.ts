import { collection, deleteDoc, doc, getDocs, onSnapshot, runTransaction, writeBatch } from 'firebase/firestore';
import type { AppData, SyncErrorKind, WorkspaceMetaV4 } from '../types';
import {
  classifyRemoteSnapshot,
  clearProjectQuotaCooldown,
  getNextDailyQuotaResetMs,
  isValidAppData,
  readProjectQuotaCooldownUntil,
  recordProjectQuotaCooldown,
  sanitizeAppData,
  stripUndefinedDeep,
} from './appStore';
import { auth, db } from './firebase';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authState: {
    authenticated: boolean;
    emailVerified: boolean;
  };
}

export interface RemoteSnapshotEvent {
  data: AppData | null;
  syncVersion?: number;
  incompatibleSchema?: number;
  v4Meta?: WorkspaceMetaV4;
  fromCache: boolean;
  hasPendingWrites: boolean;
}

export interface SyncWriteResult {
  syncVersion: number;
  updatedAt: string;
}

export class SyncConflictError extends Error {
  readonly remoteData: AppData;
  readonly expectedVersion: number;
  readonly actualVersion: number;

  constructor(
    message: string,
    details: { remoteData: AppData; expectedVersion: number; actualVersion: number },
  ) {
    super(message);
    this.name = 'SyncConflictError';
    this.remoteData = details.remoteData;
    this.expectedVersion = details.expectedVersion;
    this.actualVersion = details.actualVersion;
  }
}

export class IncompatibleSchemaError extends Error {
  readonly schemaVersion: number;
  readonly meta: WorkspaceMetaV4;

  constructor(message: string, details: { schemaVersion: number; meta: WorkspaceMetaV4 }) {
    super(message);
    this.name = 'IncompatibleSchemaError';
    this.schemaVersion = details.schemaVersion;
    this.meta = details.meta;
  }
}

export function isOfflineError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : '';
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    code === 'unavailable' ||
    message.includes('client is offline') ||
    message.includes('network') ||
    message.includes('unavailable') ||
    (typeof navigator !== 'undefined' && navigator.onLine === false)
  );
}

export function isQuotaExceededError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code).toLowerCase() : '';
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    code === 'resource-exhausted' ||
    message.includes('quota limit exceeded') ||
    message.includes('quota exceeded') ||
    message.includes('free daily write units') ||
    message.includes('free daily read units') ||
    message.includes('resource-exhausted')
  );
}

export {
  clearProjectQuotaCooldown,
  getNextDailyQuotaResetMs,
  readProjectQuotaCooldownUntil,
  recordProjectQuotaCooldown,
};

export interface SyncErrorClassification {
  kind: SyncErrorKind;
  retryable: boolean;
  userMessage: string;
  technicalMessage: string;
}

function extractRawErrorDetails(error: unknown): {
  code: string;
  message: string;
  authState?: { authenticated?: boolean; emailVerified?: boolean };
} {
  const directCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code).toLowerCase()
      : '';
  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  try {
    const parsed = JSON.parse(rawMessage) as {
      error?: unknown;
      authState?: { authenticated?: boolean; emailVerified?: boolean };
    };
    if (parsed && typeof parsed === 'object' && typeof parsed.error === 'string') {
      return {
        code: directCode,
        message: parsed.error,
        authState: parsed.authState,
      };
    }
  } catch {
    // Plain error string
  }
  return { code: directCode, message: rawMessage };
}

export function classifySyncError(error: unknown): SyncErrorClassification {
  if (error instanceof SyncConflictError) {
    return {
      kind: 'conflict',
      retryable: false,
      userMessage: 'Cloud workspace changed on another device. Resolve conflict to continue syncing.',
      technicalMessage: error.message,
    };
  }
  if (error instanceof IncompatibleSchemaError) {
    return {
      kind: 'incompatible-schema',
      retryable: false,
      userMessage: `This cloud account uses schema v${error.schemaVersion}. Syncing is locked to protect your cloud data—export a recovery backup below.`,
      technicalMessage: error.message,
    };
  }

  const { code, message, authState } = extractRawErrorDetails(error);
  const lower = message.toLowerCase();

  if (
    isOfflineError(error) ||
    lower.includes('offline') ||
    lower.includes('failed to fetch') ||
    lower.includes('network error')
  ) {
    return {
      kind: 'offline',
      retryable: true,
      userMessage: 'Offline · changes saved on this device and queued for upload.',
      technicalMessage: message || 'offline',
    };
  }

  if (isQuotaExceededError(error) || lower.includes('quota limit exceeded') || lower.includes('quota exceeded')) {
    return {
      kind: 'quota-exceeded',
      retryable: false,
      userMessage:
        'Cloud sync paused: daily Firestore free-tier quota was exceeded. Your changes remain saved on this device and will sync after quota resets tomorrow.',
      technicalMessage: message || 'resource-exhausted',
    };
  }

  if (
    lower.includes('email_verified') ||
    lower.includes('verify your email') ||
    (authState?.authenticated === true && authState?.emailVerified === false) ||
    (auth.currentUser !== null && auth.currentUser.emailVerified === false && (code === 'permission-denied' || lower.includes('permission')))
  ) {
    return {
      kind: 'auth-unverified',
      retryable: false,
      userMessage: 'Email verification is required before syncing to cloud. Verify your Google account email, then retry.',
      technicalMessage: message || 'email_verified required',
    };
  }

  if (
    code === 'unauthenticated' ||
    code === 'auth/user-token-expired' ||
    code === 'auth/id-token-expired' ||
    code === 'auth/requires-recent-login' ||
    lower.includes('unauthenticated') ||
    lower.includes('token expired') ||
    lower.includes('session expired')
  ) {
    return {
      kind: 'auth-expired',
      retryable: false,
      userMessage: 'Your sign-in session expired. Sign in again to resume cloud sync—local changes are safe.',
      technicalMessage: message || 'unauthenticated',
    };
  }

  if (
    code === 'permission-denied' ||
    lower.includes('permission-denied') ||
    lower.includes('missing or insufficient permissions') ||
    lower.includes('insufficient permissions')
  ) {
    return {
      kind: 'permission-denied',
      retryable: false,
      userMessage: 'Cloud sync was rejected by Firestore permissions. Your changes are safe locally.',
      technicalMessage: message || 'permission-denied',
    };
  }

  if (
    code === 'invalid-argument' ||
    lower.includes('cannot sync invalid workspace') ||
    lower.includes('unsupported or invalid data format') ||
    lower.includes('exceeds') ||
    lower.includes('maximum document size')
  ) {
    return {
      kind: 'validation-error',
      retryable: false,
      userMessage: message || 'Workspace data could not be validated for cloud upload. Changes remain saved locally.',
      technicalMessage: message || 'invalid-argument',
    };
  }

  return {
    kind: 'server-error',
    retryable: true,
    userMessage: message || 'Temporary cloud sync error. Your changes remain saved on this device.',
    technicalMessage: message || 'server-error',
  };
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): Error {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authState: {
      authenticated: Boolean(auth.currentUser),
      emailVerified: Boolean(auth.currentUser?.emailVerified),
    },
    operationType,
    path,
  };
  if (isQuotaExceededError(error)) {
    recordProjectQuotaCooldown();
    console.warn('Firestore quota reached (cloud sync paused until daily reset):', JSON.stringify(errInfo));
  } else {
    console.error('Firestore operation failed:', JSON.stringify(errInfo));
  }
  return new Error(JSON.stringify(errInfo));
}

export function prepareFirestorePayload(data: AppData, syncVersion?: number): AppData {
  const sanitized = sanitizeAppData(data);
  const updatedAt = (sanitized.updatedAt || new Date().toISOString()).slice(0, 40);
  const payload: AppData = {
    schemaVersion: 3,
    lifeAreas: sanitized.lifeAreas,
    goals: sanitized.goals,
    projects: sanitized.projects,
    tasks: sanitized.tasks,
    habits: sanitized.habits,
    habitLogs: sanitized.habitLogs,
    dailyPlans: sanitized.dailyPlans,
    dailyReviews: sanitized.dailyReviews,
    updatedAt,
  };
  if (sanitized.personalOS) {
    payload.personalOS = sanitized.personalOS;
  }
  if (sanitized.tombstones) {
    payload.tombstones = sanitized.tombstones;
  }
  if (sanitized.lastModifiedByDevice) {
    payload.lastModifiedByDevice = sanitized.lastModifiedByDevice;
  }
  if (typeof syncVersion === 'number' && Number.isInteger(syncVersion) && syncVersion >= 0) {
    payload.syncVersion = syncVersion;
  }
  return stripUndefinedDeep(payload);
}

export const subscribeToFirestore = (
  uid: string,
  callback: (event: RemoteSnapshotEvent) => void,
  onError: (error: Error, offline: boolean) => void = error => console.error('InPursuit cloud sync failed:', error),
) => {
  const path = `users/${uid}`;
  return onSnapshot(
    doc(db, 'users', uid),
    { includeMetadataChanges: true },
    snapshot => {
      const fromCache = snapshot.metadata.fromCache;
      const hasPendingWrites = snapshot.metadata.hasPendingWrites;
      if (!snapshot.exists()) {
        callback({ data: null, fromCache, hasPendingWrites });
        return;
      }
      const raw: unknown = snapshot.data();
      const classified = classifyRemoteSnapshot(raw);
      if (classified.kind === 'valid-v3') {
        callback({
          data: classified.data,
          syncVersion: classified.syncVersion,
          fromCache,
          hasPendingWrites,
        });
      } else if (classified.kind === 'incompatible-v4') {
        callback({
          data: null,
          incompatibleSchema: classified.schemaVersion,
          v4Meta: classified.meta,
          fromCache,
          hasPendingWrites,
        });
      } else {
        onError(new Error('The cloud backup has an unsupported or invalid data format. Your local data was left untouched.'), false);
      }
    },
    error => {
      const offline = isOfflineError(error);
      const wrapped = handleFirestoreError(error, OperationType.GET, path);
      onError(wrapped, offline);
    },
  );
};

export interface SyncToFirestoreOptions {
  expectedSyncVersion?: number | null;
}

export const syncToFirestore = async (
  uid: string,
  data: AppData,
  options?: SyncToFirestoreOptions,
): Promise<SyncWriteResult> => {
  const path = `users/${uid}`;
  const initialPayload = prepareFirestorePayload(data);
  if (!isValidAppData(initialPayload)) {
    throw new Error('Cannot sync invalid workspace data.');
  }
  try {
    return await runTransaction(db, async transaction => {
      const userRef = doc(db, 'users', uid);
      const remoteSnap = await transaction.get(userRef);
      let nextVersion = 1;

      if (remoteSnap.exists()) {
        const classified = classifyRemoteSnapshot(remoteSnap.data());
        if (classified.kind === 'incompatible-v4') {
          throw new IncompatibleSchemaError(
            `Cloud workspace uses schema v${classified.schemaVersion}, which cannot be overwritten by a v3 client.`,
            { schemaVersion: classified.schemaVersion, meta: classified.meta },
          );
        }
        if (classified.kind === 'invalid') {
          throw new Error('Cloud workspace contains an unsupported or invalid data format; sync aborted to protect remote data.');
        }

        const remoteVersion = classified.syncVersion;
        if (
          typeof options?.expectedSyncVersion === 'number' &&
          remoteVersion !== options.expectedSyncVersion
        ) {
          throw new SyncConflictError(
            'Cloud workspace changed on another device since your last sync.',
            {
              remoteData: classified.data,
              expectedVersion: options.expectedSyncVersion,
              actualVersion: remoteVersion,
            },
          );
        }
        nextVersion = remoteVersion + 1;
      }

      const payload = prepareFirestorePayload(data, nextVersion);
      if (!isValidAppData(payload)) {
        throw new Error('Cannot sync invalid workspace data.');
      }
      transaction.set(userRef, payload);
      return {
        syncVersion: nextVersion,
        updatedAt: payload.updatedAt!,
      };
    });
  } catch (error) {
    if (error instanceof SyncConflictError || error instanceof IncompatibleSchemaError) {
      throw error;
    }
    throw handleFirestoreError(error, OperationType.WRITE, path);
  }
};

export const V4_SUBCOLLECTIONS = [
  'lifeAreas',
  'goals',
  'projects',
  'tasks',
  'habits',
  'habitLogMonths',
  'dailyPlans',
  'dailyReviews',
] as const;

export const V4_SINGLETON_DOCS = [
  { subcollection: 'personalOS', docId: 'default' },
  { subcollection: 'mindArchitecture', docId: 'default' },
] as const;

export interface DeleteWorkspaceResult {
  deletedSubcollectionDocs: number;
  deletedRootDoc: boolean;
}

export class WorkspaceDeletionError extends Error {
  readonly path: string;
  readonly partial: boolean;
  readonly deletedSubcollectionDocs: number;

  constructor(message: string, details: { path: string; partial: boolean; deletedSubcollectionDocs: number }) {
    super(message);
    this.name = 'WorkspaceDeletionError';
    this.path = details.path;
    this.partial = details.partial;
    this.deletedSubcollectionDocs = details.deletedSubcollectionDocs;
  }
}

export const deleteUserWorkspaceDoc = async (uid: string): Promise<DeleteWorkspaceResult> => {
  let deletedSubcollectionDocs = 0;
  let currentPath = `users/${uid}`;
  try {
    // Delete all 8 v4 subcollections cleanly in <=400-op batches, delete singleton OS/Mind docs, then delete root workspace doc.
    // Never touches /admins, /entitlements, /paymentRequests, or any other user's path.
    for (const sub of V4_SUBCOLLECTIONS) {
      currentPath = `users/${uid}/${sub}`;
      const snap = await getDocs(collection(db, 'users', uid, sub));
      if (!snap.empty) {
        for (let i = 0; i < snap.docs.length; i += 400) {
          const slice = snap.docs.slice(i, i + 400);
          const batch = writeBatch(db);
          for (const d of slice) {
            batch.delete(d.ref);
          }
          await batch.commit();
          deletedSubcollectionDocs += slice.length;
        }
      }
    }
    for (const singleton of V4_SINGLETON_DOCS) {
      currentPath = `users/${uid}/${singleton.subcollection}/${singleton.docId}`;
      await deleteDoc(doc(db, 'users', uid, singleton.subcollection, singleton.docId));
    }
    currentPath = `users/${uid}`;
    await deleteDoc(doc(db, 'users', uid));
    return { deletedSubcollectionDocs, deletedRootDoc: true };
  } catch (error) {
    const wrapped = handleFirestoreError(error, OperationType.DELETE, currentPath);
    throw new WorkspaceDeletionError(wrapped.message, {
      path: currentPath,
      partial: deletedSubcollectionDocs > 0,
      deletedSubcollectionDocs,
    });
  }
};
