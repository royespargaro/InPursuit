import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import type {
  AppData,
  DailyPlan,
  DailyReview,
  Goal,
  Habit,
  HabitLog,
  HabitLogMonthDoc,
  HabitStepDoc,
  LifeArea,
  OnboardingBundleDoc,
  PersonalOSData,
  Project,
  SyncErrorKind,
  Task,
  WorkspaceMetaV4,
} from '../types';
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
import { habitLogEntryKey, reconstructV3FromV4 } from './migrationV4';
import { buildOnboardingBundleDoc } from './onboardingUtils';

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
  if (sanitized.dailyHabitSteps) {
    payload.dailyHabitSteps = sanitized.dailyHabitSteps;
  }
  if (sanitized.dailyHabitStepsBackfilledAt) {
    payload.dailyHabitStepsBackfilledAt = sanitized.dailyHabitStepsBackfilledAt;
  }
  if (sanitized.personalOS) {
    payload.personalOS = sanitized.personalOS;
  }
  if (sanitized.ultimateGoal) {
    payload.ultimateGoal = sanitized.ultimateGoal;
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

export type V4RemoteEvent =
  | {
      kind: 'empty';
      fromCache: boolean;
      hasPendingWrites: boolean;
    }
  | {
      kind: 'v3-needs-migration';
      data: AppData;
      syncVersion: number;
      fromCache: boolean;
      hasPendingWrites: boolean;
    }
  | {
      kind: 'v4-data';
      data: AppData;
      meta: WorkspaceMetaV4;
      fromCache: boolean;
      hasPendingWrites: boolean;
    };

export interface V4DeltaWriteResult {
  opsCount: number;
  updatedAt: string;
}

const V4_QUERY_LIMITS = {
  lifeAreas: 50,
  goals: 200,
  projects: 200,
  tasks: 1000,
  habits: 100,
  habitLogMonths: 120,
  habitSteps: 200,
  dailyPlans: 1000,
  dailyReviews: 1000,
} as const;

const MAX_BATCH_OPS = 400;

function canonicalEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return false;
  return JSON.stringify(stripUndefinedDeep(a)) === JSON.stringify(stripUndefinedDeep(b));
}

function groupHabitLogsByMonth(
  logs: HabitLog[],
  weeklyHabitIds: ReadonlySet<string>,
): Map<string, Record<string, HabitLog>> {
  const map = new Map<string, Record<string, HabitLog>>();
  for (const log of logs) {
    const month = log.date.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    let bucket = map.get(month);
    if (!bucket) {
      bucket = {};
      map.set(month, bucket);
    }
    const key = habitLogEntryKey(log, weeklyHabitIds);
    bucket[key] = {
      id: log.id,
      habitId: log.habitId,
      date: log.date,
      status: log.status,
    };
  }
  return map;
}

/**
 * Initializes a fresh v4 metadata root document for a brand-new user account.
 */
export const initializeEmptyV4Workspace = async (uid: string): Promise<WorkspaceMetaV4> => {
  const updatedAt = new Date().toISOString().slice(0, 40);
  const meta: WorkspaceMetaV4 = {
    schemaVersion: 4,
    migrationStatus: 'completed',
    updatedAt,
  };
  const path = `users/${uid}`;
  try {
    await setDoc(doc(db, 'users', uid), meta);
    return meta;
  } catch (error) {
    throw handleFirestoreError(error, OperationType.CREATE, path);
  }
};

/**
 * Live real-time listener for a user's v4 subcollection workspace.
 * - Reports `empty` when `users/{uid}` does not exist.
 * - Reports `v3-needs-migration` when `users/{uid}` is still schema v2/v3 so the caller can auto-migrate.
 * - Once `users/{uid}` is schema v4, subscribes to all 8 subcollections + `personalOS/default`,
 *   waiting for the initial snapshot barrier before emitting the complete assembled workspace.
 */
export const subscribeToV4Workspace = (
  uid: string,
  callback: (event: V4RemoteEvent) => void,
  onError: (error: Error, offline: boolean) => void = error => console.error('InPursuit cloud sync failed:', error),
) => {
  let disposed = false;
  let subUnsubs: Array<() => void> = [];
  let latestMeta: WorkspaceMetaV4 | null = null;
  let metaFromCache = false;
  let metaPending = false;
  let subListenersAttached = false;

  const ready = new Set<string>();
  const cacheFlags = new Map<string, boolean>();
  const pendingFlags = new Map<string, boolean>();

  let lifeAreas: LifeArea[] = [];
  let goals: Goal[] = [];
  let projects: Project[] = [];
  let tasks: Task[] = [];
  let habits: Habit[] = [];
  let habitLogMonths: HabitLogMonthDoc[] = [];
  let habitSteps: HabitStepDoc[] = [];
  let dailyPlans: DailyPlan[] = [];
  let dailyReviews: DailyReview[] = [];
  let personalOS: PersonalOSData | undefined;
  let onboardingBundle: OnboardingBundleDoc | undefined;

  const EXPECTED_PARTS = [
    'lifeAreas',
    'goals',
    'projects',
    'tasks',
    'habits',
    'habitLogMonths',
    'habitSteps',
    'dailyPlans',
    'dailyReviews',
    'personalOS',
    'onboarding',
  ] as const;

  const emitV4IfReady = () => {
    if (disposed || !latestMeta) return;
    if (ready.size < EXPECTED_PARTS.length) return;
    const fromCache = metaFromCache || [...cacheFlags.values()].some(Boolean);
    const hasPendingWrites = metaPending || [...pendingFlags.values()].some(Boolean);
    const assembled = reconstructV3FromV4({
      meta: latestMeta,
      lifeAreas,
      goals,
      projects,
      tasks,
      habits,
      habitLogMonths,
      ...(habitSteps.length > 0 ? { habitSteps } : {}),
      dailyPlans,
      dailyReviews,
      ...(personalOS ? { personalOS } : {}),
      ...(onboardingBundle?.identity ? { identity: onboardingBundle.identity } : {}),
      ...(onboardingBundle?.reviewSchedule ? { reviewSchedule: onboardingBundle.reviewSchedule } : {}),
      ...(onboardingBundle?.onboarding ? { onboarding: onboardingBundle.onboarding } : {}),
    });
    callback({
      kind: 'v4-data',
      data: assembled,
      meta: latestMeta,
      fromCache,
      hasPendingWrites,
    });
  };

  const reportError = (error: unknown, op: OperationType, path: string) => {
    if (disposed) return;
    const offline = isOfflineError(error);
    const wrapped = handleFirestoreError(error, op, path);
    onError(wrapped, offline);
  };

  const detachSubListeners = () => {
    for (const unsub of subUnsubs) {
      unsub();
    }
    subUnsubs = [];
    subListenersAttached = false;
    ready.clear();
    cacheFlags.clear();
    pendingFlags.clear();
  };

  const attachSubListeners = () => {
    if (subListenersAttached || disposed) return;
    subListenersAttached = true;

    const watchCollection = <T,>(
      name: (typeof EXPECTED_PARTS)[number],
      maxDocs: number,
      assign: (items: T[]) => void,
    ) => {
      const path = `users/${uid}/${name}`;
      const q = query(collection(db, 'users', uid, name), limit(maxDocs));
      const unsub = onSnapshot(
        q,
        { includeMetadataChanges: true },
        snap => {
          if (disposed) return;
          assign(snap.docs.map(d => d.data() as T));
          ready.add(name);
          cacheFlags.set(name, snap.metadata.fromCache);
          pendingFlags.set(name, snap.metadata.hasPendingWrites);
          emitV4IfReady();
        },
        err => reportError(err, OperationType.LIST, path),
      );
      subUnsubs.push(unsub);
    };

    watchCollection<LifeArea>('lifeAreas', V4_QUERY_LIMITS.lifeAreas, items => {
      lifeAreas = items;
    });
    watchCollection<Goal>('goals', V4_QUERY_LIMITS.goals, items => {
      goals = items;
    });
    watchCollection<Project>('projects', V4_QUERY_LIMITS.projects, items => {
      projects = items;
    });
    watchCollection<Task>('tasks', V4_QUERY_LIMITS.tasks, items => {
      tasks = items;
    });
    watchCollection<Habit>('habits', V4_QUERY_LIMITS.habits, items => {
      habits = items;
    });
    watchCollection<HabitLogMonthDoc>('habitLogMonths', V4_QUERY_LIMITS.habitLogMonths, items => {
      habitLogMonths = items;
    });
    watchCollection<HabitStepDoc>('habitSteps', V4_QUERY_LIMITS.habitSteps, items => {
      habitSteps = items;
    });
    watchCollection<DailyPlan>('dailyPlans', V4_QUERY_LIMITS.dailyPlans, items => {
      dailyPlans = items;
    });
    watchCollection<DailyReview>('dailyReviews', V4_QUERY_LIMITS.dailyReviews, items => {
      dailyReviews = items;
    });

    const osPath = `users/${uid}/personalOS/default`;
    const osUnsub = onSnapshot(
      doc(db, 'users', uid, 'personalOS', 'default'),
      { includeMetadataChanges: true },
      snap => {
        if (disposed) return;
        personalOS = snap.exists() ? (snap.data() as PersonalOSData) : undefined;
        ready.add('personalOS');
        cacheFlags.set('personalOS', snap.metadata.fromCache);
        pendingFlags.set('personalOS', snap.metadata.hasPendingWrites);
        emitV4IfReady();
      },
      err => reportError(err, OperationType.GET, osPath),
    );
    subUnsubs.push(osUnsub);

    const onboardingPath = `users/${uid}/onboarding/default`;
    const onboardingUnsub = onSnapshot(
      doc(db, 'users', uid, 'onboarding', 'default'),
      { includeMetadataChanges: true },
      snap => {
        if (disposed) return;
        onboardingBundle = snap.exists() ? (snap.data() as OnboardingBundleDoc) : undefined;
        ready.add('onboarding');
        cacheFlags.set('onboarding', snap.metadata.fromCache);
        pendingFlags.set('onboarding', snap.metadata.hasPendingWrites);
        emitV4IfReady();
      },
      err => reportError(err, OperationType.GET, onboardingPath),
    );
    subUnsubs.push(onboardingUnsub);
  };

  const rootPath = `users/${uid}`;
  const unsubRoot = onSnapshot(
    doc(db, 'users', uid),
    { includeMetadataChanges: true },
    snapshot => {
      if (disposed) return;
      const fromCache = snapshot.metadata.fromCache;
      const hasPendingWrites = snapshot.metadata.hasPendingWrites;

      if (!snapshot.exists()) {
        detachSubListeners();
        latestMeta = null;
        callback({ kind: 'empty', fromCache, hasPendingWrites });
        return;
      }

      const raw: unknown = snapshot.data();
      const classified = classifyRemoteSnapshot(raw);
      if (classified.kind === 'valid-v3') {
        detachSubListeners();
        latestMeta = null;
        callback({
          kind: 'v3-needs-migration',
          data: classified.data,
          syncVersion: classified.syncVersion,
          fromCache,
          hasPendingWrites,
        });
        return;
      }

      if (classified.kind === 'incompatible-v4') {
        const meta = classified.meta as WorkspaceMetaV4;
        const rawUltimate =
          raw && typeof raw === 'object' && 'ultimateGoal' in raw
            ? (raw as { ultimateGoal?: WorkspaceMetaV4['ultimateGoal'] }).ultimateGoal
            : undefined;
        const rawBackfilledAt =
          raw && typeof raw === 'object' && 'dailyHabitStepsBackfilledAt' in raw && typeof (raw as { dailyHabitStepsBackfilledAt?: unknown }).dailyHabitStepsBackfilledAt === 'string'
            ? (raw as { dailyHabitStepsBackfilledAt: string }).dailyHabitStepsBackfilledAt
            : meta.dailyHabitStepsBackfilledAt;
        latestMeta = {
          ...meta,
          ...(rawUltimate ? { ultimateGoal: rawUltimate } : {}),
          ...(rawBackfilledAt ? { dailyHabitStepsBackfilledAt: rawBackfilledAt } : {}),
        };
        metaFromCache = fromCache;
        metaPending = hasPendingWrites;
        attachSubListeners();
        emitV4IfReady();
        return;
      }

      reportError(
        new Error('The cloud backup has an unsupported or invalid data format.'),
        OperationType.GET,
        rootPath,
      );
    },
    err => reportError(err, OperationType.GET, rootPath),
  );

  return () => {
    disposed = true;
    unsubRoot();
    detachSubListeners();
  };
};

/**
 * Commits ONLY the documents/fields that changed between `prevData` and `nextData`
 * directly to Firestore v4 subcollections. Zero monolithic rewrites, zero localStorage copies.
 */
export const commitV4DeltaToFirestore = async (
  uid: string,
  prevData: AppData,
  nextData: AppData,
): Promise<V4DeltaWriteResult> => {
  const prev = sanitizeAppData(prevData);
  const next = sanitizeAppData(nextData);
  const updatedAt = (next.updatedAt || new Date().toISOString()).slice(0, 40);

  type BatchOp =
    | { kind: 'set'; path: string; ref: ReturnType<typeof doc>; data: Record<string, unknown>; merge?: boolean }
    | { kind: 'update'; path: string; ref: ReturnType<typeof doc>; data: Record<string, unknown> }
    | { kind: 'delete'; path: string; ref: ReturnType<typeof doc> };

  const ops: BatchOp[] = [];

  const diffCollection = <T extends object>(
    subName: string,
    prevItems: T[],
    nextItems: T[],
    getId: (item: T) => string,
  ) => {
    const prevMap = new Map(prevItems.map(item => [getId(item), item]));
    const nextMap = new Map(nextItems.map(item => [getId(item), item]));

    for (const [id, item] of nextMap.entries()) {
      const oldItem = prevMap.get(id);
      if (!oldItem || !canonicalEqual(oldItem, item)) {
        const cleanDoc = stripUndefinedDeep({ ...item }) as Record<string, unknown>;
        ops.push({
          kind: 'set',
          path: `users/${uid}/${subName}/${id}`,
          ref: doc(db, 'users', uid, subName, id),
          data: cleanDoc,
        });
      }
    }
    for (const id of prevMap.keys()) {
      if (!nextMap.has(id)) {
        ops.push({
          kind: 'delete',
          path: `users/${uid}/${subName}/${id}`,
          ref: doc(db, 'users', uid, subName, id),
        });
      }
    }
  };

  diffCollection('lifeAreas', prev.lifeAreas, next.lifeAreas, i => i.id);
  diffCollection('goals', prev.goals, next.goals, i => i.id);
  diffCollection('projects', prev.projects, next.projects, i => i.id);
  diffCollection('tasks', prev.tasks, next.tasks, i => i.id);
  diffCollection('habits', prev.habits, next.habits, i => i.id);
  diffCollection('dailyPlans', prev.dailyPlans, next.dailyPlans, i => i.date);
  diffCollection('dailyReviews', prev.dailyReviews, next.dailyReviews, i => i.date);

  // Per-entry diffing inside monthly habit log buckets (concurrent ticks on different habits never collide)
  const prevWeeklyIds = new Set(prev.habits.filter(h => h.cadence === 'weekly_count').map(h => h.id));
  const nextWeeklyIds = new Set(next.habits.filter(h => h.cadence === 'weekly_count').map(h => h.id));
  const prevMonths = groupHabitLogsByMonth(prev.habitLogs, prevWeeklyIds);
  const nextMonths = groupHabitLogsByMonth(next.habitLogs, nextWeeklyIds);
  const touchedMonths = new Set([...prevMonths.keys(), ...nextMonths.keys()]);

  for (const month of touchedMonths) {
    const oldEntries = prevMonths.get(month) ?? {};
    const newEntries = nextMonths.get(month) ?? {};
    const changedEntries: Record<string, HabitLog> = {};
    const deletedKeys: string[] = [];

    for (const [key, entry] of Object.entries(newEntries)) {
      if (!oldEntries[key] || !canonicalEqual(oldEntries[key], entry)) {
        changedEntries[key] = entry;
      }
    }
    for (const key of Object.keys(oldEntries)) {
      if (!newEntries[key]) {
        deletedKeys.push(key);
      }
    }

    if (Object.keys(changedEntries).length === 0 && deletedKeys.length === 0) continue;

    const monthPath = `users/${uid}/habitLogMonths/${month}`;
    const monthRef = doc(db, 'users', uid, 'habitLogMonths', month);

    if (Object.keys(changedEntries).length > 0) {
      ops.push({
        kind: 'set',
        path: monthPath,
        ref: monthRef,
        data: { month, logs: stripUndefinedDeep(changedEntries), updatedAt },
        merge: true,
      });
    }
    if (deletedKeys.length > 0) {
      const updatePayload: Record<string, unknown> = { updatedAt };
      for (const key of deletedKeys) {
        updatePayload[`logs.${key}`] = deleteField();
      }
      ops.push({
        kind: 'update',
        path: monthPath,
        ref: monthRef,
        data: updatePayload,
      });
    }
  }

  // Per-goal, per-day diffing inside habitSteps docs (concurrent day locks never collide)
  const prevStepsMap = prev.dailyHabitSteps ?? {};
  const nextStepsMap = next.dailyHabitSteps ?? {};
  const touchedStepGoalIds = new Set([...Object.keys(prevStepsMap), ...Object.keys(nextStepsMap)]);
  for (const goalId of touchedStepGoalIds) {
    const oldDays = prevStepsMap[goalId];
    const newDays = nextStepsMap[goalId];
    const stepPath = `users/${uid}/habitSteps/${goalId}`;
    const stepRef = doc(db, 'users', uid, 'habitSteps', goalId);

    if (!newDays || Object.keys(newDays).length === 0) {
      if (oldDays && Object.keys(oldDays).length > 0) {
        ops.push({ kind: 'delete', path: stepPath, ref: stepRef });
      }
      continue;
    }

    const safeOldDays = oldDays ?? {};
    const changedDays: Record<string, number> = {};
    const deletedDateKeys: string[] = [];

    for (const [dateKey, val] of Object.entries(newDays)) {
      if (safeOldDays[dateKey] !== val) {
        changedDays[dateKey] = val;
      }
    }
    for (const dateKey of Object.keys(safeOldDays)) {
      if (!Object.prototype.hasOwnProperty.call(newDays, dateKey)) {
        deletedDateKeys.push(dateKey);
      }
    }

    if (Object.keys(changedDays).length > 0) {
      ops.push({
        kind: 'set',
        path: stepPath,
        ref: stepRef,
        data: { goalId, steps: changedDays, updatedAt },
        merge: true,
      });
    }
    if (deletedDateKeys.length > 0) {
      const updatePayload: Record<string, unknown> = { updatedAt };
      for (const dateKey of deletedDateKeys) {
        updatePayload[`steps.${dateKey}`] = deleteField();
      }
      ops.push({
        kind: 'update',
        path: stepPath,
        ref: stepRef,
        data: updatePayload,
      });
    }
  }

  // Personal OS singleton doc
  if (!canonicalEqual(prev.personalOS, next.personalOS)) {
    const osPath = `users/${uid}/personalOS/default`;
    const osRef = doc(db, 'users', uid, 'personalOS', 'default');
    if (next.personalOS) {
      ops.push({
        kind: 'set',
        path: osPath,
        ref: osRef,
        data: stripUndefinedDeep({ ...next.personalOS }) as Record<string, unknown>,
      });
    } else if (prev.personalOS) {
      ops.push({ kind: 'delete', path: osPath, ref: osRef });
    }
  }

  // Onboarding, identity & review schedule singleton doc
  const prevOnboardingBundle = buildOnboardingBundleDoc(prev);
  const nextOnboardingBundle = buildOnboardingBundleDoc(next);
  if (!canonicalEqual(prevOnboardingBundle, nextOnboardingBundle)) {
    const onboardingPath = `users/${uid}/onboarding/default`;
    const onboardingRef = doc(db, 'users', uid, 'onboarding', 'default');
    if (nextOnboardingBundle) {
      ops.push({
        kind: 'set',
        path: onboardingPath,
        ref: onboardingRef,
        data: stripUndefinedDeep({ ...nextOnboardingBundle }) as Record<string, unknown>,
      });
    } else if (prevOnboardingBundle) {
      ops.push({ kind: 'delete', path: onboardingPath, ref: onboardingRef });
    }
  }

  // Root v4 metadata fields (ultimateGoal and one-time dailyHabitStepsBackfilledAt marker)
  const ultimateChanged = !canonicalEqual(prev.ultimateGoal, next.ultimateGoal);
  const backfillChanged = prev.dailyHabitStepsBackfilledAt !== next.dailyHabitStepsBackfilledAt;
  if (ultimateChanged || backfillChanged) {
    const rootPath = `users/${uid}`;
    const rootRef = doc(db, 'users', uid);
    const setPayload: Record<string, unknown> = {
      schemaVersion: 4,
      migrationStatus: 'completed',
      updatedAt,
    };
    let needsDeleteField = false;
    const updatePayload: Record<string, unknown> = { updatedAt };

    if (ultimateChanged) {
      if (next.ultimateGoal) {
        setPayload.ultimateGoal = stripUndefinedDeep({ ...next.ultimateGoal });
      } else {
        needsDeleteField = true;
        updatePayload.ultimateGoal = deleteField();
      }
    }
    if (backfillChanged) {
      if (next.dailyHabitStepsBackfilledAt) {
        setPayload.dailyHabitStepsBackfilledAt = next.dailyHabitStepsBackfilledAt;
      } else {
        needsDeleteField = true;
        updatePayload.dailyHabitStepsBackfilledAt = deleteField();
      }
    }

    if (Object.keys(setPayload).length > 3) {
      ops.push({
        kind: 'set',
        path: rootPath,
        ref: rootRef,
        data: setPayload,
        merge: true,
      });
    }
    if (needsDeleteField) {
      ops.push({
        kind: 'update',
        path: rootPath,
        ref: rootRef,
        data: updatePayload,
      });
    }
  }

  if (ops.length === 0) {
    return { opsCount: 0, updatedAt };
  }

  let currentPath = ops[0].path;
  try {
    for (let i = 0; i < ops.length; i += MAX_BATCH_OPS) {
      const slice = ops.slice(i, i + MAX_BATCH_OPS);
      const batch = writeBatch(db);
      for (const op of slice) {
        currentPath = op.path;
        if (op.kind === 'set') {
          if (op.merge) batch.set(op.ref, op.data, { merge: true });
          else batch.set(op.ref, op.data);
        } else if (op.kind === 'update') {
          batch.update(op.ref, op.data);
        } else {
          batch.delete(op.ref);
        }
      }
      await batch.commit();
    }
    return { opsCount: ops.length, updatedAt };
  } catch (error) {
    throw handleFirestoreError(error, OperationType.WRITE, currentPath);
  }
};

export const V4_SUBCOLLECTIONS = [
  'lifeAreas',
  'goals',
  'projects',
  'tasks',
  'habits',
  'habitLogMonths',
  'habitSteps',
  'dailyPlans',
  'dailyReviews',
] as const;

export const V4_SINGLETON_DOCS = [
  { subcollection: 'personalOS', docId: 'default' },
  { subcollection: 'mindArchitecture', docId: 'default' },
  { subcollection: 'onboarding', docId: 'default' },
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

/**
 * Clears all personal workspace records in Firestore for a signed-in owner while
 * preserving the user's Firebase Auth account, entitlements, and other users' data.
 * Resets the root v4 metadata doc to an empty workspace state.
 */
export const resetUserWorkspaceInFirestore = async (
  uid: string,
  options?: { includeVisionBoard?: boolean },
): Promise<{ deletedDocs: number; meta: WorkspaceMetaV4 }> => {
  let deletedDocs = 0;
  let currentPath = `users/${uid}`;
  const collectionsToClear: readonly string[] = options?.includeVisionBoard === false
    ? V4_SUBCOLLECTIONS
    : [...V4_SUBCOLLECTIONS, 'visionBoard'];

  try {
    for (const sub of collectionsToClear) {
      currentPath = `users/${uid}/${sub}`;
      const snap = await getDocs(collection(db, 'users', uid, sub));
      if (!snap.empty) {
        for (let i = 0; i < snap.docs.length; i += MAX_BATCH_OPS) {
          const slice = snap.docs.slice(i, i + MAX_BATCH_OPS);
          const batch = writeBatch(db);
          for (const d of slice) {
            batch.delete(d.ref);
          }
          await batch.commit();
          deletedDocs += slice.length;
        }
      }
    }
    for (const singleton of V4_SINGLETON_DOCS) {
      currentPath = `users/${uid}/${singleton.subcollection}/${singleton.docId}`;
      await deleteDoc(doc(db, 'users', uid, singleton.subcollection, singleton.docId));
    }
    const updatedAt = new Date().toISOString().slice(0, 40);
    const meta: WorkspaceMetaV4 = {
      schemaVersion: 4,
      migrationStatus: 'completed',
      updatedAt,
    };
    currentPath = `users/${uid}`;
    await setDoc(doc(db, 'users', uid), meta);
    return { deletedDocs, meta };
  } catch (error) {
    const wrapped = handleFirestoreError(error, OperationType.DELETE, currentPath);
    throw new WorkspaceDeletionError(wrapped.message, {
      path: currentPath,
      partial: deletedDocs > 0,
      deletedSubcollectionDocs: deletedDocs,
    });
  }
};
