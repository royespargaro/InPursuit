import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  deleteUser,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
  signInWithRedirect,
  signOut as firebaseSignOut,
} from 'firebase/auth';
import type { User } from 'firebase/auth';
import { getAuthErrorCode, getReadableAuthError } from '../utils/authErrors';
import type {
  AccountDeletionPhase,
  AppData,
  EffectiveEntitlement,
  Project,
  SyncErrorKind,
  SyncStatus,
  WorkspaceSummary,
} from '../types';
import { auth, db } from '../services/firebase';
import {
  ACCOUNT_DELETION_STATE_KEY,
  clearAccountStorage,
  clearDeletionBroadcast,
  clearGuestWorkspace,
  clearProjectQuotaCooldown,
  consumeLoadWarning,
  createDefaultData,
  exportData,
  getOrCreateDeviceId,
  loadData,
  readDeletionBroadcast,
  readProjectQuotaCooldownUntil,
  recordProjectQuotaCooldown,
  sanitizeAppData,
  saveData as saveGuestWorkspace,
  STORAGE_KEY,
  writeDeletionBroadcast,
} from '../services/appStore';
import { DEFAULT_FREE_ENTITLEMENT, subscribeToEntitlement } from '../services/entitlementService';
import { migrateWorkspaceV3ToV4 } from '../services/migrationV4';
import { clearLocalMindStorage } from '../modules/mind-architecture/services/mindStore';
import * as sync from '../services/syncService';
import type { SyncErrorClassification } from '../services/syncService';

export interface ConflictState {
  reason: 'guest-merge' | 'offline-divergence' | 'active-project-limit';
  localSummary: WorkspaceSummary;
  cloudSummary: WorkspaceSummary;
  activeProjectCandidates?: Project[];
}

type HabitContextValue = {
  data: AppData;
  updateData: (updater: (current: AppData) => AppData) => void;
  saveData: (next: AppData) => void;
  user: User | null;
  authReady: boolean;
  syncStatus: SyncStatus;
  syncError: string;
  syncErrorKind: SyncErrorKind;
  lastSyncedAt: string | null;
  pendingSync: boolean;
  pendingChangesCount: number;
  conflict: ConflictState | null;
  entitlement: EffectiveEntitlement;
  deletionPhase: AccountDeletionPhase;
  incompatibleSchema: number | null;
  exportRecoveryBackup: () => Promise<void>;
  accountNotice: string;
  clearAccountNotice: () => void;
  resolveConflict: (
    strategy: 'keep-cloud' | 'use-local' | 'merge',
    selectedActiveProjectIds?: readonly string[],
  ) => Promise<void>;
  retrySync: () => Promise<void>;
  signIn: () => Promise<unknown>;
  signOut: (options?: { force?: boolean }) => Promise<void>;
  resetWorkspaceData: () => Promise<void>;
  deleteAccount: () => Promise<void>;
  storageNotice: string;
  authNotice: string;
};

export const HabitContext = createContext<HabitContextValue | undefined>(undefined);

const DELTA_DEBOUNCE_MS = 250;
const QUOTA_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const RECENT_AUTH_MAX_AGE_MS = 2 * 60 * 1000;
const MAX_TRANSIENT_RETRIES = 3;
const BASE_RETRY_BACKOFF_MS = 2000;

function readActiveQuotaCooldown(): number {
  return readProjectQuotaCooldownUntil();
}

function recordActiveQuotaCooldown(): number {
  return recordProjectQuotaCooldown() || Date.now() + QUOTA_COOLDOWN_MS;
}

function clearActiveQuotaCooldown(): void {
  clearProjectQuotaCooldown();
}

const QUOTA_EXCEEDED_USER_MESSAGE =
  'Cloud sync paused: daily Firestore free-tier quota was exceeded. Cloud writes will resume automatically after quota resets tomorrow.';

const UNVERIFIED_EMAIL_MESSAGE =
  'Email verification is required before syncing to cloud. Verify your Google account email, then retry.';

function isSessionConfirmedRecent(user: User): boolean {
  const raw = user.metadata?.lastSignInTime;
  if (!raw) return false;
  const signedInMs = Date.parse(raw);
  if (!Number.isFinite(signedInMs)) return false;
  const ageMs = Date.now() - signedInMs;
  return ageMs >= 0 && ageMs < RECENT_AUTH_MAX_AGE_MS;
}

function isQuotaError(error: unknown): boolean {
  if (typeof sync.isQuotaExceededError === 'function' && sync.isQuotaExceededError(error)) {
    return true;
  }
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    message.includes('quota limit exceeded') ||
    message.includes('quota exceeded') ||
    message.includes('free daily write units') ||
    message.includes('free daily read units') ||
    message.includes('resource-exhausted')
  );
}

function classifyErrorSafe(error: unknown): SyncErrorClassification {
  if (typeof sync.classifySyncError === 'function') {
    return sync.classifySyncError(error);
  }
  if (sync.isOfflineError(error)) {
    return {
      kind: 'offline',
      retryable: true,
      userMessage: 'Offline · changes will sync automatically when reconnected.',
      technicalMessage: error instanceof Error ? error.message : String(error),
    };
  }
  if (isQuotaError(error)) {
    return {
      kind: 'quota-exceeded',
      retryable: false,
      userMessage: QUOTA_EXCEEDED_USER_MESSAGE,
      technicalMessage: error instanceof Error ? error.message : String(error),
    };
  }
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();
  if (lower.includes('unauthenticated') || lower.includes('token expired')) {
    return {
      kind: 'auth-expired',
      retryable: false,
      userMessage: 'Your sign-in session expired. Sign in again to continue syncing with Firebase.',
      technicalMessage: raw,
    };
  }
  if (lower.includes('permission') || lower.includes('insufficient')) {
    return {
      kind: 'permission-denied',
      retryable: false,
      userMessage: 'Cloud sync was rejected by Firestore permissions.',
      technicalMessage: raw,
    };
  }
  return {
    kind: 'server-error',
    retryable: true,
    userMessage: raw || 'Temporary cloud sync error. Please retry.',
    technicalMessage: raw,
  };
}

export const HabitProvider = ({ children }: { children: React.ReactNode }) => {
  const [data, setData] = useState<AppData>(() => loadData());
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('local');
  const [syncError, setSyncError] = useState('');
  const [syncErrorKind, setSyncErrorKind] = useState<SyncErrorKind>('none');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [pendingSync, setPendingSync] = useState(false);
  const [pendingChangesCount, setPendingChangesCount] = useState(0);
  const [entitlement, setEntitlement] = useState<EffectiveEntitlement>(DEFAULT_FREE_ENTITLEMENT);
  const [deletionPhase, setDeletionPhase] = useState<AccountDeletionPhase>('idle');
  const [accountNotice, setAccountNotice] = useState('');
  const [storageError, setStorageError] = useState('');
  const [authNotice, setAuthNotice] = useState('');
  const [recoveryWarning] = useState(() => consumeLoadWarning());

  const dataRef = useRef<AppData>(data);
  dataRef.current = data;

  const userRef = useRef<User | null>(user);
  userRef.current = user;

  const lastSyncedAtRef = useRef<string | null>(lastSyncedAt);
  lastSyncedAtRef.current = lastSyncedAt;

  const syncStatusRef = useRef<SyncStatus>(syncStatus);
  syncStatusRef.current = syncStatus;

  const deviceIdRef = useRef(getOrCreateDeviceId());
  const sessionGenRef = useRef(0);
  const hydratedRef = useRef(false);
  const workspaceModeRef = useRef<'none' | 'v3-legacy' | 'v4'>('none');
  const lastCommittedRef = useRef<AppData | null>(null);
  const dirtyCountRef = useRef(0);
  const writeSeqRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const retryAttemptRef = useRef(0);
  const inFlightFlushRef = useRef<Promise<void> | null>(null);
  const quotaCooldownUntilRef = useRef<number>(0);

  const migratingUidRef = useRef<string | null>(null);
  const initializingUidRef = useRef<string | null>(null);
  const pendingLegacyEditRef = useRef(false);

  const unsubscribeFirestoreRef = useRef<(() => void) | null>(null);
  const unsubscribeEntitlementRef = useRef<(() => void) | null>(null);
  const isDeletingRef = useRef(false);
  const deletionLockUidRef = useRef<string | null>(null);
  const deletedUidsRef = useRef<Set<string>>(new Set());

  const isCloudWriteBlocked = useCallback((uid?: string | null) => {
    if (isDeletingRef.current) return true;
    if (!uid) return false;
    if (deletionLockUidRef.current === uid || deletedUidsRef.current.has(uid)) return true;
    const broadcast = readDeletionBroadcast();
    return Boolean(broadcast && broadcast.uid === uid && broadcast.phase !== 'partial-failure');
  }, []);

  const clearDebounce = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  };

  const clearRetryTimer = () => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  };

  const suspendCloudListeners = useCallback(() => {
    clearDebounce();
    clearRetryTimer();
    retryAttemptRef.current = 0;
    sessionGenRef.current += 1;
    hydratedRef.current = false;
    workspaceModeRef.current = 'none';
    migratingUidRef.current = null;
    initializingUidRef.current = null;
    pendingLegacyEditRef.current = false;
    unsubscribeFirestoreRef.current?.();
    unsubscribeFirestoreRef.current = null;
    unsubscribeEntitlementRef.current?.();
    unsubscribeEntitlementRef.current = null;
  }, []);

  const flushV4Delta = useCallback(
    async (uid: string, sessionGen: number, force = false) => {
      if (sessionGen !== sessionGenRef.current || isCloudWriteBlocked(uid)) return;
      if (workspaceModeRef.current !== 'v4' || !hydratedRef.current) return;

      if (force) {
        quotaCooldownUntilRef.current = 0;
        clearActiveQuotaCooldown();
        retryAttemptRef.current = 0;
        clearRetryTimer();
      }

      const effectiveCooldown = Math.max(quotaCooldownUntilRef.current, readActiveQuotaCooldown());
      quotaCooldownUntilRef.current = effectiveCooldown;
      if (!force && Date.now() < effectiveCooldown) {
        setPendingSync(true);
        setSyncStatus('error');
        setSyncErrorKind('quota-exceeded');
        setSyncError(QUOTA_EXCEEDED_USER_MESSAGE);
        return;
      }

      const activeUser = userRef.current;
      if (activeUser && activeUser.uid === uid && activeUser.emailVerified === false) {
        setPendingSync(true);
        setSyncStatus('error');
        setSyncErrorKind('auth-unverified');
        setSyncError(UNVERIFIED_EMAIL_MESSAGE);
        return;
      }

      const runFlush = async () => {
        if (sessionGen !== sessionGenRef.current || isCloudWriteBlocked(uid)) return;
        if (workspaceModeRef.current !== 'v4') return;
        clearDebounce();

        const prev = lastCommittedRef.current;
        const next = dataRef.current;
        if (!prev) return;

        const dispatchedSeq = writeSeqRef.current;
        setSyncStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'syncing');
        if (typeof navigator === 'undefined' || navigator.onLine !== false) {
          setSyncErrorKind('none');
          setSyncError('');
        }

        try {
          const result = await sync.commitV4DeltaToFirestore(uid, prev, next);
          if (sessionGen !== sessionGenRef.current || isCloudWriteBlocked(uid)) return;

          lastCommittedRef.current = next;
          retryAttemptRef.current = 0;
          clearRetryTimer();
          quotaCooldownUntilRef.current = 0;
          clearActiveQuotaCooldown();

          if (writeSeqRef.current === dispatchedSeq) {
            dirtyCountRef.current = 0;
            setPendingSync(false);
            setPendingChangesCount(0);
            setLastSyncedAt(result.updatedAt);
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
              setSyncStatus('offline');
              setSyncErrorKind('offline');
            } else {
              setSyncStatus('synced');
              setSyncErrorKind('none');
              setSyncError('');
            }
          } else {
            // More edits landed while this batch was committing; flush the remaining delta immediately
            void flushV4Delta(uid, sessionGen);
          }
        } catch (error) {
          if (sessionGen !== sessionGenRef.current || isCloudWriteBlocked(uid)) return;
          const classified = classifyErrorSafe(error);
          if (classified.kind === 'quota-exceeded') {
            clearRetryTimer();
            quotaCooldownUntilRef.current = recordActiveQuotaCooldown();
          }
          setPendingSync(true);
          if (classified.kind === 'offline') {
            setSyncStatus('offline');
            setSyncErrorKind('offline');
            setSyncError('');
          } else {
            setSyncStatus('error');
            setSyncErrorKind(classified.kind);
            setSyncError(classified.userMessage);

            if (
              classified.retryable &&
              classified.kind === 'server-error' &&
              retryAttemptRef.current < MAX_TRANSIENT_RETRIES
            ) {
              const delay = BASE_RETRY_BACKOFF_MS * Math.pow(2, retryAttemptRef.current);
              retryAttemptRef.current += 1;
              clearRetryTimer();
              retryTimerRef.current = window.setTimeout(() => {
                retryTimerRef.current = null;
                if (
                  sessionGen === sessionGenRef.current &&
                  !isCloudWriteBlocked(uid) &&
                  Date.now() >= quotaCooldownUntilRef.current &&
                  (typeof navigator === 'undefined' || navigator.onLine !== false)
                ) {
                  void flushV4Delta(uid, sessionGen);
                }
              }, delay);
            }
          }
        }
      };

      const previous = inFlightFlushRef.current;
      const nextPromise = (previous ? previous.catch(() => {}) : Promise.resolve()).then(runFlush);
      inFlightFlushRef.current = nextPromise;
      await nextPromise;
    },
    [isCloudWriteBlocked],
  );

  const scheduleDeltaFlush = useCallback(
    (uid: string) => {
      clearDebounce();
      clearRetryTimer();
      if (isCloudWriteBlocked(uid)) return;

      const activeUser = userRef.current;
      if (activeUser && activeUser.uid === uid && activeUser.emailVerified === false) {
        setPendingSync(true);
        setSyncStatus('error');
        setSyncErrorKind('auth-unverified');
        setSyncError(UNVERIFIED_EMAIL_MESSAGE);
        return;
      }

      const sessionGen = sessionGenRef.current;
      setSyncStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'syncing');
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        if (!isCloudWriteBlocked(uid)) {
          void flushV4Delta(uid, sessionGen);
        }
      }, DELTA_DEBOUNCE_MS);
    },
    [flushV4Delta, isCloudWriteBlocked],
  );

  const attachCloudSubscriptions = useCallback(
    (uid: string, sessionGen: number) => {
      if (isCloudWriteBlocked(uid) || sessionGen !== sessionGenRef.current) return;

      unsubscribeFirestoreRef.current?.();
      unsubscribeEntitlementRef.current?.();

      unsubscribeEntitlementRef.current = subscribeToEntitlement(uid, nextEntitlement => {
        if (sessionGen !== sessionGenRef.current || isCloudWriteBlocked(uid)) return;
        setEntitlement(nextEntitlement);
      });

      unsubscribeFirestoreRef.current = sync.subscribeToV4Workspace(
        uid,
        event => {
          if (sessionGen !== sessionGenRef.current || isCloudWriteBlocked(uid)) return;

          if (event.kind === 'empty') {
            if (event.fromCache) return;
            const currentUser = userRef.current;
            if (!currentUser || currentUser.uid !== uid || currentUser.emailVerified === false) {
              setSyncStatus('error');
              setSyncErrorKind('auth-unverified');
              setSyncError(UNVERIFIED_EMAIL_MESSAGE);
              return;
            }
            if (initializingUidRef.current === uid) return;
            initializingUidRef.current = uid;
            void sync
              .initializeEmptyV4Workspace(uid)
              .then(meta => {
                if (sessionGen !== sessionGenRef.current || isCloudWriteBlocked(uid)) return;
                const clean = createDefaultData();
                workspaceModeRef.current = 'v4';
                hydratedRef.current = true;
                lastCommittedRef.current = clean;
                dataRef.current = clean;
                setData(clean);
                setPendingSync(false);
                setPendingChangesCount(0);
                setLastSyncedAt(meta.updatedAt);
                setSyncStatus('synced');
                setSyncErrorKind('none');
                setSyncError('');
              })
              .catch(error => {
                if (sessionGen !== sessionGenRef.current || isCloudWriteBlocked(uid)) return;
                initializingUidRef.current = null;
                const classified = classifyErrorSafe(error);
                if (classified.kind === 'quota-exceeded') {
                  quotaCooldownUntilRef.current = recordActiveQuotaCooldown();
                }
                setSyncStatus(classified.kind === 'offline' ? 'offline' : 'error');
                setSyncErrorKind(classified.kind);
                setSyncError(classified.userMessage);
              });
            return;
          }

          if (event.kind === 'v3-needs-migration') {
            workspaceModeRef.current = 'v3-legacy';
            hydratedRef.current = true;
            lastCommittedRef.current = event.data;
            if (!pendingLegacyEditRef.current) {
              dataRef.current = event.data;
              setData(event.data);
            }
            setLastSyncedAt(event.data.updatedAt ?? null);

            if (event.fromCache) {
              setSyncStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'hydrating');
              return;
            }

            const currentUser = userRef.current;
            if (!currentUser || currentUser.uid !== uid || currentUser.emailVerified === false) {
              setSyncStatus('error');
              setSyncErrorKind('auth-unverified');
              setSyncError(UNVERIFIED_EMAIL_MESSAGE);
              return;
            }

            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
              setSyncStatus('offline');
              setSyncErrorKind('offline');
              return;
            }

            if (migratingUidRef.current === uid) return;
            migratingUidRef.current = uid;
            setSyncStatus('syncing');
            setSyncError('');
            void migrateWorkspaceV3ToV4(db, uid, { dryRun: false }).catch(error => {
              if (sessionGen !== sessionGenRef.current || isCloudWriteBlocked(uid)) return;
              migratingUidRef.current = null;
              const classified = classifyErrorSafe(error);
              if (classified.kind === 'quota-exceeded') {
                quotaCooldownUntilRef.current = recordActiveQuotaCooldown();
              }
              setSyncStatus(classified.kind === 'offline' ? 'offline' : 'error');
              setSyncErrorKind(classified.kind);
              setSyncError(classified.userMessage);
            });
            return;
          }

          // event.kind === 'v4-data'
          migratingUidRef.current = null;
          initializingUidRef.current = null;
          workspaceModeRef.current = 'v4';
          hydratedRef.current = true;

          // Preserve edits made while in v3-legacy mode and flush them onto the migrated v4 workspace
          if (pendingLegacyEditRef.current) {
            pendingLegacyEditRef.current = false;
            lastCommittedRef.current = event.data;
            void flushV4Delta(uid, sessionGen);
            return;
          }

          // Do not overwrite un-flushed edits currently waiting inside the short debounce window
          const hasQueuedLocalEdit = debounceTimerRef.current !== null || dirtyCountRef.current > 0;
          if (hasQueuedLocalEdit) {
            if (!event.fromCache && !event.hasPendingWrites && lastCommittedRef.current === null) {
              lastCommittedRef.current = event.data;
            }
            return;
          }

          lastCommittedRef.current = event.data;
          dataRef.current = event.data;
          setData(event.data);
          const syncedAt = event.meta.updatedAt || event.data.updatedAt || new Date().toISOString();
          setLastSyncedAt(syncedAt);

          const isConfirmed = !event.fromCache && !event.hasPendingWrites;
          setPendingSync(event.hasPendingWrites);
          if (isConfirmed) {
            dirtyCountRef.current = 0;
            setPendingChangesCount(0);
            setSyncStatus('synced');
            setSyncErrorKind('none');
            setSyncError('');
          } else if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            setSyncStatus('offline');
            setSyncErrorKind('offline');
            setSyncError('');
          } else {
            setSyncStatus(event.hasPendingWrites ? 'syncing' : 'hydrating');
            setSyncError('');
          }
        },
        (error, offline) => {
          if (sessionGen !== sessionGenRef.current || isCloudWriteBlocked(uid)) return;
          const classified = offline ? { kind: 'offline' as SyncErrorKind, userMessage: '' } : classifyErrorSafe(error);
          if (classified.kind === 'quota-exceeded') {
            quotaCooldownUntilRef.current = recordActiveQuotaCooldown();
          }
          if (classified.kind === 'offline') {
            setSyncStatus('offline');
            setSyncErrorKind('offline');
            setSyncError('');
          } else {
            setSyncStatus('error');
            setSyncErrorKind(classified.kind);
            setSyncError(classified.userMessage);
          }
        },
      );
    },
    [flushV4Delta, isCloudWriteBlocked],
  );

  useEffect(() => {
    void getRedirectResult(auth).catch(error => {
      setAuthNotice(getReadableAuthError(error));
    });

    const unsubscribeAuth = onAuthStateChanged(auth, currentUser => {
      if (isDeletingRef.current) return;
      const broadcast = readDeletionBroadcast();
      if (
        currentUser &&
        (deletionLockUidRef.current === currentUser.uid ||
          deletedUidsRef.current.has(currentUser.uid) ||
          (broadcast && broadcast.uid === currentUser.uid && broadcast.phase !== 'partial-failure'))
      ) {
        return;
      }

      suspendCloudListeners();
      const sessionGen = sessionGenRef.current;
      const previousUser = userRef.current;

      lastCommittedRef.current = null;
      dirtyCountRef.current = 0;
      quotaCooldownUntilRef.current = 0;
      setSyncError('');
      setSyncErrorKind('none');
      setPendingSync(false);
      setPendingChangesCount(0);

      if (previousUser && previousUser.uid !== currentUser?.uid) {
        clearAccountStorage(previousUser.uid, { preserveRecoveryCopy: false });
        setEntitlement(DEFAULT_FREE_ENTITLEMENT);
        if (deletionLockUidRef.current === previousUser.uid) {
          deletionLockUidRef.current = null;
          setDeletionPhase('idle');
        }
      }

      userRef.current = currentUser;
      setUser(currentUser);
      setAuthReady(true);

      if (!currentUser) {
        setEntitlement(DEFAULT_FREE_ENTITLEMENT);
        const guest = loadData();
        dataRef.current = guest;
        setData(guest);
        setLastSyncedAt(null);
        setSyncStatus('local');
        setSyncErrorKind('none');
        return;
      }

      const uid = currentUser.uid;
      // Cloud-only mode: remove any legacy per-account localStorage copies so local & cloud never diverge
      clearAccountStorage(uid, { preserveRecoveryCopy: false });
      setAccountNotice('');
      setDeletionPhase('idle');

      // Start from a clean in-memory shell while Firestore streams the authoritative v4 workspace
      const shell = createDefaultData();
      dataRef.current = shell;
      setData(shell);
      setLastSyncedAt(null);

      quotaCooldownUntilRef.current = readActiveQuotaCooldown();
      if (Date.now() < quotaCooldownUntilRef.current) {
        setSyncStatus('error');
        setSyncErrorKind('quota-exceeded');
        setSyncError(QUOTA_EXCEEDED_USER_MESSAGE);
      } else if (currentUser.emailVerified === false) {
        setSyncStatus('error');
        setSyncErrorKind('auth-unverified');
        setSyncError(UNVERIFIED_EMAIL_MESSAGE);
      } else {
        setSyncStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'hydrating');
      }

      attachCloudSubscriptions(uid, sessionGen);
    });

    return () => {
      suspendCloudListeners();
      unsubscribeAuth();
    };
  }, [attachCloudSubscriptions, suspendCloudListeners]);

  // Cross-tab deletion protection + guest-only localStorage sync
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (!event.key) return;
      const currentUser = userRef.current;

      if (event.key === ACCOUNT_DELETION_STATE_KEY && currentUser) {
        const broadcast = readDeletionBroadcast();
        if (broadcast && broadcast.uid === currentUser.uid) {
          if (broadcast.phase === 'deleting') {
            deletionLockUidRef.current = currentUser.uid;
            suspendCloudListeners();
            setDeletionPhase('deleting-firestore');
            setSyncStatus('deleting');
          } else if (broadcast.phase === 'deleted') {
            deletedUidsRef.current.add(currentUser.uid);
            deletionLockUidRef.current = null;
            suspendCloudListeners();
            clearAccountStorage(currentUser.uid, { preserveRecoveryCopy: false });
            clearLocalMindStorage(currentUser.uid);
            clearGuestWorkspace();
            const clean = createDefaultData();
            dataRef.current = clean;
            setData(clean);
            lastCommittedRef.current = null;
            dirtyCountRef.current = 0;
            setPendingSync(false);
            setPendingChangesCount(0);
            setLastSyncedAt(null);
            setSyncError('');
            setEntitlement(DEFAULT_FREE_ENTITLEMENT);
            userRef.current = null;
            setUser(null);
            setSyncStatus('local');
            setDeletionPhase('completed');
            setAccountNotice('Your cloud account and workspace data were permanently deleted.');
          } else if (broadcast.phase === 'partial-failure') {
            deletionLockUidRef.current = currentUser.uid;
            suspendCloudListeners();
            setDeletionPhase('partial-failure');
            setSyncStatus('error');
          }
        }
        return;
      }

      if (!currentUser && event.key === STORAGE_KEY) {
        const reloaded = loadData();
        dataRef.current = reloaded;
        setData(reloaded);
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [suspendCloudListeners]);

  // Resume pending delta flushes when connectivity or tab focus returns
  useEffect(() => {
    const attemptResumeSync = () => {
      const currentUser = userRef.current;
      if (!currentUser || isCloudWriteBlocked(currentUser.uid)) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (Date.now() < quotaCooldownUntilRef.current) return;
      if (currentUser.emailVerified === false) return;

      if (dirtyCountRef.current > 0 || syncStatusRef.current === 'offline') {
        if (workspaceModeRef.current === 'v4') {
          void flushV4Delta(currentUser.uid, sessionGenRef.current);
        } else {
          setSyncStatus('hydrating');
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') attemptResumeSync();
    };

    const handleOffline = () => {
      if (userRef.current && !isCloudWriteBlocked(userRef.current.uid)) {
        setSyncStatus('offline');
        setSyncErrorKind('offline');
      }
    };

    const handlePageHide = () => {
      const currentUser = userRef.current;
      if (!currentUser || isCloudWriteBlocked(currentUser.uid)) return;
      if (workspaceModeRef.current !== 'v4') return;
      if (debounceTimerRef.current !== null || dirtyCountRef.current > 0) {
        void flushV4Delta(currentUser.uid, sessionGenRef.current);
      }
    };

    window.addEventListener('online', attemptResumeSync);
    window.addEventListener('focus', attemptResumeSync);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('online', attemptResumeSync);
      window.removeEventListener('focus', attemptResumeSync);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [flushV4Delta, isCloudWriteBlocked]);

  const applyDataChange = useCallback(
    (updater: (current: AppData) => AppData) => {
      const nowIso = new Date().toISOString();
      const prevData = dataRef.current;
      const updated = updater(prevData);
      const next = sanitizeAppData({
        ...updated,
        lastModifiedByDevice: deviceIdRef.current,
        updatedAt: nowIso,
      });
      dataRef.current = next;
      setData(next);

      const currentUser = userRef.current;
      if (!currentUser) {
        try {
          saveGuestWorkspace(next);
          setStorageError('');
        } catch (error) {
          console.error('Could not save guest data locally', error);
          setStorageError('Changes are visible but could not be saved in this browser.');
        }
        setSyncStatus('local');
        setSyncErrorKind('none');
        return;
      }

      if (isCloudWriteBlocked(currentUser.uid) || !hydratedRef.current) return;

      // Signed-in mode writes directly to Firestore v4 subcollections (zero localStorage workspace copy)
      if (workspaceModeRef.current === 'v4') {
        writeSeqRef.current += 1;
        dirtyCountRef.current += 1;
        setPendingSync(true);
        setPendingChangesCount(dirtyCountRef.current);
        scheduleDeltaFlush(currentUser.uid);
      } else if (workspaceModeRef.current === 'v3-legacy') {
        pendingLegacyEditRef.current = true;
        writeSeqRef.current += 1;
        dirtyCountRef.current += 1;
        setPendingSync(true);
        setPendingChangesCount(dirtyCountRef.current);
      }
    },
    [isCloudWriteBlocked, scheduleDeltaFlush],
  );

  const saveData = useCallback(
    (next: AppData) => {
      applyDataChange(() => next);
    },
    [applyDataChange],
  );

  const resolveConflict = useCallback(async () => {
    // Conflict prompts are disabled in cloud-only v4 per-item mode
  }, []);

  const retrySync = useCallback(async () => {
    const currentUser = userRef.current;
    if (!currentUser || isCloudWriteBlocked(currentUser.uid)) return;
    quotaCooldownUntilRef.current = 0;
    clearActiveQuotaCooldown();
    retryAttemptRef.current = 0;
    clearRetryTimer();

    if (workspaceModeRef.current === 'v3-legacy') {
      migratingUidRef.current = null;
      attachCloudSubscriptions(currentUser.uid, sessionGenRef.current);
      return;
    }
    if (workspaceModeRef.current === 'v4') {
      await flushV4Delta(currentUser.uid, sessionGenRef.current, true);
      return;
    }
    initializingUidRef.current = null;
    attachCloudSubscriptions(currentUser.uid, sessionGenRef.current);
  }, [attachCloudSubscriptions, flushV4Delta, isCloudWriteBlocked]);

  const exportRecoveryBackup = useCallback(async () => {
    exportData(dataRef.current, {
      synced: !pendingSync && syncStatus === 'synced',
      syncVersion: null,
      lastSyncedAt: lastSyncedAtRef.current,
    });
  }, [pendingSync, syncStatus]);

  const signIn = async () => {
    setAuthNotice('');
    setAccountNotice('');
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      const result = await signInWithPopup(auth, provider);
      const signedUid = result?.user?.uid;
      if (signedUid) {
        deletedUidsRef.current.delete(signedUid);
        clearDeletionBroadcast(signedUid);
        if (deletionLockUidRef.current === signedUid) {
          deletionLockUidRef.current = null;
        }
      }
      return result;
    } catch (error) {
      const code = getAuthErrorCode(error);
      let isTopLevel = false;
      try {
        isTopLevel = typeof window !== 'undefined' && window.self === window.top;
      } catch {
        isTopLevel = false;
      }
      const isMobile =
        typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

      if (
        isTopLevel &&
        isMobile &&
        (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment')
      ) {
        await signInWithRedirect(auth, provider);
        return null;
      }
      throw error;
    }
  };

  const signOut = async (options?: { force?: boolean }) => {
    clearDebounce();
    const uid = userRef.current?.uid;
    const isLocked = Boolean(uid && deletionLockUidRef.current === uid);
    if (
      uid &&
      !isLocked &&
      !options?.force &&
      dirtyCountRef.current > 0 &&
      workspaceModeRef.current === 'v4' &&
      (typeof navigator === 'undefined' || navigator.onLine !== false)
    ) {
      await flushV4Delta(uid, sessionGenRef.current);
    }
    if (uid) {
      if (deletionLockUidRef.current === uid) {
        deletionLockUidRef.current = null;
        setDeletionPhase('idle');
      }
      clearAccountStorage(uid, { preserveRecoveryCopy: false });
    }
    await firebaseSignOut(auth);
  };

  const deleteAccount = async () => {
    const currentUser = userRef.current ?? auth.currentUser;
    if (!currentUser) {
      throw new Error('No signed-in cloud account is active.');
    }
    if (isDeletingRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('You are currently offline. Connect to the internet before permanently deleting your cloud account and data.');
    }

    const uid = currentUser.uid;
    const wasPartialRetry = deletionLockUidRef.current === uid;
    isDeletingRef.current = true;
    deletionLockUidRef.current = uid;
    setAccountNotice('');
    setSyncError('');
    setSyncStatus('deleting');

    suspendCloudListeners();
    if (inFlightFlushRef.current) {
      await inFlightFlushRef.current.catch(() => {});
    }

    const reauthenticate = async () => {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await reauthenticateWithPopup(currentUser, provider);
    };

    if (!isSessionConfirmedRecent(currentUser)) {
      setDeletionPhase('reauthenticating');
      try {
        await reauthenticate();
      } catch (reauthError) {
        const code = getAuthErrorCode(reauthError);
        const cancelled = code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request';

        isDeletingRef.current = false;
        if (!wasPartialRetry) {
          deletionLockUidRef.current = null;
          setDeletionPhase('idle');
          setSyncStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'hydrating');
          attachCloudSubscriptions(uid, sessionGenRef.current);
        } else {
          setDeletionPhase('partial-failure');
          setSyncStatus('error');
        }

        throw new Error(
          cancelled
            ? 'Reauthentication was cancelled. Your account and data were preserved.'
            : getReadableAuthError(reauthError),
        );
      }
    }

    writeDeletionBroadcast(uid, 'deleting');

    setDeletionPhase('deleting-firestore');
    try {
      await sync.deleteUserWorkspaceDoc(uid);
    } catch (fsError) {
      isDeletingRef.current = false;
      writeDeletionBroadcast(uid, 'partial-failure');
      setDeletionPhase('partial-failure');
      setSyncStatus('error');
      const partial = fsError instanceof sync.WorkspaceDeletionError && fsError.partial;
      const failedPath = fsError instanceof sync.WorkspaceDeletionError ? fsError.path : `users/${uid}`;
      const message = partial
        ? `Cloud deletion was interrupted while removing ${failedPath}. Some cloud data may still remain. Retry deletion or export a backup.`
        : `Could not delete cloud workspace (${failedPath}). Your Firebase Auth account remains intact. Retry deletion or export a backup.`;
      setSyncError(message);
      throw new Error(message);
    }

    setDeletionPhase('deleting-auth');
    try {
      await deleteUser(currentUser);
    } catch (authError) {
      const code = getAuthErrorCode(authError);
      if (code === 'auth/user-not-found') {
        // Already absent
      } else if (code === 'auth/requires-recent-login') {
        setDeletionPhase('reauthenticating');
        try {
          await reauthenticate();
          setDeletionPhase('deleting-auth');
          await deleteUser(currentUser);
        } catch (retryError) {
          isDeletingRef.current = false;
          writeDeletionBroadcast(uid, 'partial-failure');
          setDeletionPhase('partial-failure');
          setSyncStatus('error');
          const retryCode = getAuthErrorCode(retryError);
          if (retryCode !== 'auth/user-not-found') {
            const detail =
              retryCode === 'auth/popup-closed-by-user' || retryCode === 'auth/cancelled-popup-request'
                ? 'Reauthentication was cancelled.'
                : getReadableAuthError(retryError);
            const message = `Cloud workspace was deleted, but removing your authentication account did not complete: ${detail}`;
            setSyncError(message);
            throw new Error(message);
          }
        }
      } else {
        isDeletingRef.current = false;
        writeDeletionBroadcast(uid, 'partial-failure');
        setDeletionPhase('partial-failure');
        setSyncStatus('error');
        const message = `Cloud workspace was deleted, but removing your authentication account failed: ${getReadableAuthError(authError)}`;
        setSyncError(message);
        throw new Error(message);
      }
    }

    deletedUidsRef.current.add(uid);
    writeDeletionBroadcast(uid, 'deleted');
    deletionLockUidRef.current = null;
    isDeletingRef.current = false;

    clearAccountStorage(uid, { preserveRecoveryCopy: false });
    clearLocalMindStorage(uid);
    clearGuestWorkspace();

    const clean = createDefaultData();
    dataRef.current = clean;
    setData(clean);
    lastCommittedRef.current = null;
    dirtyCountRef.current = 0;
    setPendingSync(false);
    setPendingChangesCount(0);
    setLastSyncedAt(null);
    setSyncError('');
    setEntitlement(DEFAULT_FREE_ENTITLEMENT);
    userRef.current = null;
    setUser(null);
    setSyncStatus('local');
    setDeletionPhase('completed');
    setAccountNotice('Your cloud account and workspace data were permanently deleted.');
  };

  const resetWorkspaceData = async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (inFlightFlushRef.current) {
      await inFlightFlushRef.current.catch(() => {});
    }

    const clean = createDefaultData();
    const currentUser = userRef.current;

    if (!currentUser) {
      clearGuestWorkspace();
      clearLocalMindStorage('guest');
      dataRef.current = clean;
      setData(clean);
      lastCommittedRef.current = null;
      dirtyCountRef.current = 0;
      setPendingSync(false);
      setPendingChangesCount(0);
      setSyncError('');
      setSyncErrorKind('none');
      setAccountNotice('Your local workspace was reset. You can start fresh anytime.');
      return;
    }

    const uid = currentUser.uid;
    setSyncStatus('syncing');
    setSyncError('');
    setSyncErrorKind('none');
    try {
      await sync.resetUserWorkspaceInFirestore(uid, { includeVisionBoard: true });
      clearLocalMindStorage(uid);
      dataRef.current = clean;
      lastCommittedRef.current = clean;
      dirtyCountRef.current = 0;
      setData(clean);
      setPendingSync(false);
      setPendingChangesCount(0);
      setLastSyncedAt(new Date().toISOString());
      setSyncStatus('synced');
      setAccountNotice('Your workspace data was cleared. Your account sign-in was preserved.');
    } catch (err) {
      const classified = sync.classifySyncError(err);
      setSyncError(classified.userMessage);
      setSyncErrorKind(classified.kind);
      setSyncStatus('error');
      throw new Error(classified.userMessage);
    }
  };

  const storageNotice = [recoveryWarning, storageError].filter(Boolean).join(' ');

  return (
    <HabitContext.Provider
      value={{
        data,
        updateData: applyDataChange,
        saveData,
        user,
        authReady,
        syncStatus,
        syncError,
        syncErrorKind,
        lastSyncedAt,
        pendingSync,
        pendingChangesCount,
        conflict: null,
        entitlement,
        deletionPhase,
        incompatibleSchema: null,
        exportRecoveryBackup,
        accountNotice,
        clearAccountNotice: () => setAccountNotice(''),
        resolveConflict,
        retrySync,
        signIn,
        signOut,
        resetWorkspaceData,
        deleteAccount,
        storageNotice,
        authNotice,
      }}
    >
      {children}
    </HabitContext.Provider>
  );
};

export const useHabits = () => {
  const context = useContext(HabitContext);
  if (!context) throw new Error('useHabits must be used within HabitProvider');
  return context;
};
