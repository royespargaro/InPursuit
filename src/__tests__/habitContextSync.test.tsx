// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { User } from 'firebase/auth';
import type { AppData, EffectiveEntitlement, WorkspaceMetaV4 } from '../types';
import type { V4RemoteEvent } from '../services/syncService';
import {
  ACCOUNT_DELETION_STATE_KEY,
  createDefaultData,
  loadAccountData,
  saveAccountData,
  STORAGE_KEY,
} from '../services/appStore';
import {
  mindStorageKeyForScope,
  saveLocalMindSyncMeta,
  saveLocalMindWorkspace,
  createDefaultMindWorkspaceRecord,
} from '../modules/mind-architecture/services/mindStore';

let authCallback: ((user: User | null) => void) | null = null;
let v4Listeners = new Map<
  string,
  {
    onNext: (event: V4RemoteEvent) => void;
    onError: (err: Error, offline: boolean) => void;
    unsubscribed: boolean;
  }
>();

const mockSignInWithPopup = vi.fn();
const mockSignInWithRedirect = vi.fn();
const mockGetRedirectResult = vi.fn().mockResolvedValue(null);
const mockFirebaseSignOut = vi.fn().mockResolvedValue(undefined);
const mockDeleteUser = vi.fn().mockResolvedValue(undefined);
const mockReauthenticateWithPopup = vi.fn().mockResolvedValue(undefined);
const mockCommitV4DeltaToFirestore = vi.fn();
const mockInitializeEmptyV4Workspace = vi.fn();
const mockMigrateWorkspaceV3ToV4 = vi.fn();
const mockDeleteUserWorkspaceDoc = vi.fn().mockResolvedValue({ deletedSubcollectionDocs: 0, deletedRootDoc: true });
const mockSubscribeToEntitlement = vi.fn((_uid: string, cb: (e: EffectiveEntitlement) => void) => {
  cb({
    tier: 'free',
    status: 'active',
    planId: 'free',
    billingType: 'none',
    source: 'system',
    isPro: false,
    isLifetime: false,
    isExpired: false,
    startedAt: null,
    expiresAt: null,
    planLabel: 'Free · $0',
    updatedBy: null,
  });
  return () => {};
});

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {
    setCustomParameters = vi.fn();
  },
  getRedirectResult: (...args: unknown[]) => mockGetRedirectResult(...args),
  onAuthStateChanged: vi.fn((_auth, cb: (user: User | null) => void) => {
    authCallback = cb;
    return () => {
      authCallback = null;
    };
  }),
  signInWithPopup: (...args: unknown[]) => mockSignInWithPopup(...args),
  signInWithRedirect: (...args: unknown[]) => mockSignInWithRedirect(...args),
  reauthenticateWithPopup: (...args: unknown[]) => mockReauthenticateWithPopup(...args),
  deleteUser: (...args: unknown[]) => mockDeleteUser(...args),
  signOut: (...args: unknown[]) => mockFirebaseSignOut(...args),
}));

vi.mock('../services/firebase', () => ({
  auth: { currentUser: null },
  db: {},
}));

const mockExportData = vi.fn();

vi.mock('../services/migrationV4', async () => {
  const actual = await vi.importActual<typeof import('../services/migrationV4')>('../services/migrationV4');
  return {
    ...actual,
    migrateWorkspaceV3ToV4: (...args: unknown[]) => mockMigrateWorkspaceV3ToV4(...args),
  };
});

vi.mock('../services/appStore', async () => {
  const actual = await vi.importActual<typeof import('../services/appStore')>('../services/appStore');
  return {
    ...actual,
    exportData: (...args: unknown[]) => mockExportData(...args),
  };
});

vi.mock('../services/syncService', () => {
  class WorkspaceDeletionError extends Error {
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
  class SyncConflictError extends Error {
    readonly remoteData: AppData;
    readonly expectedVersion: number;
    readonly actualVersion: number;

    constructor(message: string, details: { remoteData: AppData; expectedVersion: number; actualVersion: number }) {
      super(message);
      this.name = 'SyncConflictError';
      this.remoteData = details.remoteData;
      this.expectedVersion = details.expectedVersion;
      this.actualVersion = details.actualVersion;
    }
  }
  return {
    WorkspaceDeletionError,
    SyncConflictError,
    subscribeToV4Workspace: vi.fn((uid: string, onNext, onError) => {
      const entry = { onNext, onError, unsubscribed: false };
      v4Listeners.set(uid, entry);
      return () => {
        entry.unsubscribed = true;
      };
    }),
    commitV4DeltaToFirestore: (...args: unknown[]) => mockCommitV4DeltaToFirestore(...args),
    initializeEmptyV4Workspace: (...args: unknown[]) => mockInitializeEmptyV4Workspace(...args),
    deleteUserWorkspaceDoc: (...args: unknown[]) => mockDeleteUserWorkspaceDoc(...args),
    isOfflineError: (err: unknown) => err instanceof Error && err.message.includes('offline'),
    isQuotaExceededError: (err: unknown) => {
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      return msg.includes('quota limit exceeded') || msg.includes('quota exceeded') || msg.includes('resource-exhausted');
    },
    classifySyncError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      const lower = msg.toLowerCase();
      if (lower.includes('offline')) {
        return { kind: 'offline', retryable: true, userMessage: 'Offline', technicalMessage: msg };
      }
      if (lower.includes('quota limit exceeded') || lower.includes('quota exceeded') || lower.includes('resource-exhausted')) {
        return {
          kind: 'quota-exceeded',
          retryable: false,
          userMessage: 'Cloud sync paused: daily Firestore free-tier quota was exceeded. Cloud writes will resume automatically after quota resets tomorrow.',
          technicalMessage: msg,
        };
      }
      if (lower.includes('permission')) {
        return {
          kind: 'permission-denied',
          retryable: false,
          userMessage: 'Cloud sync was rejected by Firestore permissions.',
          technicalMessage: msg,
        };
      }
      return { kind: 'server-error', retryable: true, userMessage: msg || 'Cloud sync failed.', technicalMessage: msg };
    },
  };
});

vi.mock('../services/entitlementService', () => ({
  MANUAL_PAYMENT_REQUESTS_ENABLED: false,
  DEFAULT_FREE_ENTITLEMENT: {
    tier: 'free',
    status: 'active',
    planId: 'free',
    billingType: 'none',
    source: 'system',
    isPro: false,
    isLifetime: false,
    isExpired: false,
    startedAt: null,
    expiresAt: null,
    planLabel: 'Free · $0',
    updatedBy: null,
  },
  isEntitlementActivePro: () => false,
  isLifetimeFounder: () => false,
  hasProFeature: () => false,
  subscribeToEntitlement: (...args: unknown[]) =>
    mockSubscribeToEntitlement(args[0] as string, args[1] as (e: EffectiveEntitlement) => void),
  submitManualPaymentRequest: vi.fn(),
}));

import { HabitProvider, useHabits } from '../context/HabitContext';
import { SettingsModal } from '../components/SettingsModal';
import { SignInPage } from '../components/SignInPage';
import { WorkspaceDeletionError } from '../services/syncService';

const DEFAULT_META: WorkspaceMetaV4 = {
  schemaVersion: 4,
  migrationStatus: 'completed',
  updatedAt: '2026-11-14T00:00:00.000Z',
};

function emitV4Data(
  uid: string,
  data: AppData,
  opts: { fromCache?: boolean; hasPendingWrites?: boolean; meta?: WorkspaceMetaV4 } = {},
) {
  v4Listeners.get(uid)?.onNext({
    kind: 'v4-data',
    data,
    meta: opts.meta ?? DEFAULT_META,
    fromCache: opts.fromCache ?? false,
    hasPendingWrites: opts.hasPendingWrites ?? false,
  });
}

function Harness({ onDeleteError }: { onDeleteError?: (err: Error) => void }) {
  const ctx = useHabits();
  return (
    <div>
      <span data-testid="auth-ready">{String(ctx.authReady)}</span>
      <span data-testid="user-uid">{ctx.user?.uid ?? 'guest'}</span>
      <span data-testid="sync-status">{ctx.syncStatus}</span>
      <span data-testid="sync-error-kind">{ctx.syncErrorKind}</span>
      <span data-testid="deletion-phase">{ctx.deletionPhase}</span>
      <span data-testid="account-notice">{ctx.accountNotice}</span>
      <span data-testid="sync-error">{ctx.syncError}</span>
      <span data-testid="pending-sync">{String(ctx.pendingSync)}</span>
      <span data-testid="pending-count">{String(ctx.pendingChangesCount)}</span>
      <span data-testid="goal-titles">{ctx.data.goals.map(g => g.title).join(',')}</span>
      <button
        type="button"
        data-testid="add-goal"
        onClick={() =>
          ctx.updateData(current => ({
            ...current,
            goals: [
              ...current.goals,
              {
                id: `g-${current.goals.length + 1}`,
                lifeAreaId: null,
                title: `Goal ${current.goals.length + 1}`,
                outcome: '',
                targetDate: '',
                status: 'active',
                createdAt: '2026-11-12T00:00:00.000Z',
              },
            ],
          }))
        }
      >
        Add goal
      </button>
      <button
        type="button"
        data-testid="export-recovery-btn"
        onClick={() => void ctx.exportRecoveryBackup()}
      >
        Recovery export
      </button>
      <button type="button" data-testid="retry-sync" onClick={() => void ctx.retrySync()}>
        Retry
      </button>
      <button type="button" data-testid="signout-btn" onClick={() => void ctx.signOut()}>
        Sign out
      </button>
      <button
        type="button"
        data-testid="delete-account-btn"
        onClick={() => {
          void ctx.deleteAccount().catch(err => {
            onDeleteError?.(err as Error);
          });
        }}
      >
        Delete account
      </button>
    </div>
  );
}

const makeUser = (uid: string, ageMs = 15_000, emailVerified = true) =>
  ({
    uid,
    email: `${uid}@example.com`,
    emailVerified,
    displayName: uid,
    metadata: { lastSignInTime: new Date(Date.now() - ageMs).toISOString() },
  }) as User;

describe('HabitContext v4 cloud-only synchronization & account isolation', () => {
  beforeEach(() => {
    localStorage.clear();
    authCallback = null;
    v4Listeners = new Map();
    mockCommitV4DeltaToFirestore.mockReset();
    mockCommitV4DeltaToFirestore.mockResolvedValue({ opsCount: 1, updatedAt: '2026-11-14T00:00:00.000Z' });
    mockInitializeEmptyV4Workspace.mockReset();
    mockInitializeEmptyV4Workspace.mockResolvedValue(DEFAULT_META);
    mockMigrateWorkspaceV3ToV4.mockReset();
    mockMigrateWorkspaceV3ToV4.mockResolvedValue(undefined);
    mockExportData.mockReset();
    mockDeleteUserWorkspaceDoc.mockReset();
    mockDeleteUserWorkspaceDoc.mockResolvedValue({ deletedSubcollectionDocs: 0, deletedRootDoc: true });
    mockReauthenticateWithPopup.mockReset();
    mockReauthenticateWithPopup.mockResolvedValue(undefined);
    mockDeleteUser.mockReset();
    mockDeleteUser.mockResolvedValue(undefined);
    mockFirebaseSignOut.mockReset();
    mockFirebaseSignOut.mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('operates locally for guests without attempting Firestore sync', async () => {
    render(
      <HabitProvider>
        <Harness />
      </HabitProvider>,
    );

    act(() => authCallback?.(null));

    expect(screen.getByTestId('auth-ready').textContent).toBe('true');
    expect(screen.getByTestId('sync-status').textContent).toBe('local');

    act(() => screen.getByTestId('add-goal').click());

    expect(screen.getByTestId('goal-titles').textContent).toBe('Goal 1');
    expect(screen.getByTestId('sync-status').textContent).toBe('local');
    expect(mockCommitV4DeltaToFirestore).not.toHaveBeenCalled();
  });

  it('initializes an empty v4 workspace on server-confirmed empty snapshot and ignores cached empty', async () => {
    render(
      <HabitProvider>
        <Harness />
      </HabitProvider>,
    );

    act(() => authCallback?.(makeUser('user-empty')));
    act(() => {
      v4Listeners.get('user-empty')?.onNext({ kind: 'empty', fromCache: true, hasPendingWrites: false });
    });
    expect(mockInitializeEmptyV4Workspace).not.toHaveBeenCalled();

    await act(async () => {
      v4Listeners.get('user-empty')?.onNext({ kind: 'empty', fromCache: false, hasPendingWrites: false });
    });

    await waitFor(() => expect(mockInitializeEmptyV4Workspace).toHaveBeenCalledWith('user-empty'));
    await waitFor(() => expect(screen.getByTestId('sync-status').textContent).toBe('synced'));
  });

  it('hydrates v4 remote data, clears legacy localStorage cache, tracks honest synced/error states, and recovers via retrySync', async () => {
    saveAccountData('user-1', createDefaultData());

    render(
      <HabitProvider>
        <Harness />
      </HabitProvider>,
    );

    act(() => authCallback?.(makeUser('user-1')));
    expect(screen.getByTestId('sync-status').textContent).toBe('hydrating');
    expect(loadAccountData('user-1')).toBeNull();

    const cloudDoc = createDefaultData();
    cloudDoc.goals.push({
      id: 'cg1',
      lifeAreaId: null,
      title: 'Cloud Goal',
      outcome: '',
      targetDate: '',
      status: 'active',
      createdAt: '2026-11-12T00:00:00.000Z',
    });

    act(() => emitV4Data('user-1', cloudDoc));

    expect(screen.getByTestId('goal-titles').textContent).toBe('Cloud Goal');
    expect(screen.getByTestId('sync-status').textContent).toBe('synced');

    mockCommitV4DeltaToFirestore.mockRejectedValueOnce(new Error('permission-denied'));

    act(() => screen.getByTestId('add-goal').click());
    expect(screen.getByTestId('sync-status').textContent).toBe('syncing');

    await waitFor(() => expect(screen.getByTestId('sync-status').textContent).toBe('error'));
    expect(screen.getByTestId('sync-error-kind').textContent).toBe('permission-denied');
    expect(screen.getByTestId('pending-sync').textContent).toBe('true');

    mockCommitV4DeltaToFirestore.mockResolvedValueOnce({ opsCount: 1, updatedAt: '2026-11-14T02:00:00.000Z' });
    act(() => screen.getByTestId('retry-sync').click());

    await waitFor(() => expect(screen.getByTestId('sync-status').textContent).toBe('synced'));
    expect(screen.getByTestId('pending-sync').textContent).toBe('false');
    expect(screen.getByTestId('pending-count').textContent).toBe('0');
  });

  it('auto-migrates v3-needs-migration snapshots and preserves user edits made during migration window', async () => {
    render(
      <HabitProvider>
        <Harness />
      </HabitProvider>,
    );

    act(() => authCallback?.(makeUser('user-mig')));
    const v3Doc = createDefaultData();
    v3Doc.goals.push({
      id: 'legacy-g1',
      lifeAreaId: null,
      title: 'Legacy Goal',
      outcome: '',
      targetDate: '',
      status: 'active',
      createdAt: '2026-11-10T00:00:00.000Z',
    });

    act(() => {
      v4Listeners.get('user-mig')?.onNext({
        kind: 'v3-needs-migration',
        data: v3Doc,
        syncVersion: 3,
        fromCache: false,
        hasPendingWrites: false,
      });
    });

    expect(mockMigrateWorkspaceV3ToV4).toHaveBeenCalledWith({}, 'user-mig', { dryRun: false });
    expect(screen.getByTestId('goal-titles').textContent).toBe('Legacy Goal');

    // User makes an edit while migration is in flight -> must NOT be dropped when v4-data arrives!
    act(() => screen.getByTestId('add-goal').click());
    expect(screen.getByTestId('goal-titles').textContent).toContain('Goal 2');
    expect(screen.getByTestId('pending-sync').textContent).toBe('true');

    await act(async () => {
      emitV4Data('user-mig', v3Doc);
    });

    await waitFor(() => expect(mockCommitV4DeltaToFirestore).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('sync-status').textContent).toBe('synced'));
    const [, prevArg, nextArg] = mockCommitV4DeltaToFirestore.mock.calls[0] as [string, AppData, AppData];
    expect(prevArg.goals.map(g => g.title)).toEqual(['Legacy Goal']);
    expect(nextArg.goals.map(g => g.title)).toEqual(['Legacy Goal', 'Goal 2']);
  });

  it('flushes pending debounced delta immediately on pagehide', async () => {
    render(
      <HabitProvider>
        <Harness />
      </HabitProvider>,
    );

    act(() => authCallback?.(makeUser('user-pagehide')));
    act(() => emitV4Data('user-pagehide', createDefaultData()));

    act(() => {
      screen.getByTestId('add-goal').click();
      window.dispatchEvent(new Event('pagehide'));
    });

    await waitFor(() => expect(mockCommitV4DeltaToFirestore).toHaveBeenCalledTimes(1));
  });

  it('pauses automatic Firestore retries during quota cooldown, displays friendly quota notice, and allows manual retrySync', async () => {
    render(
      <HabitProvider>
        <Harness />
      </HabitProvider>,
    );

    act(() => authCallback?.(makeUser('user-quota')));
    act(() => emitV4Data('user-quota', createDefaultData()));
    expect(screen.getByTestId('sync-status').textContent).toBe('synced');

    mockCommitV4DeltaToFirestore.mockRejectedValueOnce(
      new Error(
        JSON.stringify({
          error:
            "Quota limit exceeded. Cause - Quota exceeded for quota metric 'Free daily write units per project (free tier database)'",
          operationType: 'write',
          path: 'users/user-quota',
        }),
      ),
    );

    act(() => screen.getByTestId('add-goal').click());
    await waitFor(() => expect(screen.getByTestId('sync-status').textContent).toBe('error'));
    expect(screen.getByTestId('pending-sync').textContent).toBe('true');
    expect(screen.getByTestId('sync-error').textContent).toContain('daily Firestore free-tier quota was exceeded');
    expect(mockCommitV4DeltaToFirestore).toHaveBeenCalledTimes(1);

    // Subsequent edits and online reconnects must not hammer Firestore while in cooldown
    act(() => screen.getByTestId('add-goal').click());
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(mockCommitV4DeltaToFirestore).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('sync-status').textContent).toBe('error');

    // Manual retrySync explicitly bypasses cooldown and succeeds when quota recovers
    mockCommitV4DeltaToFirestore.mockResolvedValueOnce({ opsCount: 2, updatedAt: new Date().toISOString() });
    act(() => screen.getByTestId('retry-sync').click());
    await waitFor(() => expect(screen.getByTestId('sync-status').textContent).toBe('synced'));
    expect(mockCommitV4DeltaToFirestore).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('pending-sync').textContent).toBe('false');
  });

  it('isolates accounts cleanly on user switch without cross-account leakage and unsubscribes old listener', async () => {
    render(
      <HabitProvider>
        <Harness />
      </HabitProvider>,
    );

    act(() => authCallback?.(makeUser('user-a')));
    const userAListener = v4Listeners.get('user-a')!;
    const userAData = createDefaultData();
    userAData.goals.push({
      id: 'ga1',
      lifeAreaId: null,
      title: 'Secret A',
      outcome: '',
      targetDate: '',
      status: 'active',
      createdAt: '2026-11-12T00:00:00.000Z',
    });
    act(() => emitV4Data('user-a', userAData));
    expect(screen.getByTestId('goal-titles').textContent).toBe('Secret A');

    act(() => authCallback?.(null));
    expect(userAListener.unsubscribed).toBe(true);
    expect(screen.getByTestId('goal-titles').textContent).toBe('');
    expect(loadAccountData('user-a')).toBeNull();

    act(() => authCallback?.(makeUser('user-b')));
    expect(screen.getByTestId('goal-titles').textContent).toBe('');
    expect(mockCommitV4DeltaToFirestore).not.toHaveBeenCalled();
  });

  it('keeps local guest edits and exports recovery backup accurately', async () => {
    render(
      <HabitProvider>
        <Harness />
      </HabitProvider>,
    );

    act(() => authCallback?.(makeUser('user-export')));
    const doc = createDefaultData();
    doc.goals.push({
      id: 'g-exp',
      lifeAreaId: null,
      title: 'Export Me',
      outcome: '',
      targetDate: '',
      status: 'active',
      createdAt: '2026-11-14T00:00:00.000Z',
    });
    act(() => emitV4Data('user-export', doc));

    await act(async () => {
      screen.getByTestId('export-recovery-btn').click();
    });

    expect(mockExportData).toHaveBeenCalledWith(
      expect.objectContaining({
        goals: [expect.objectContaining({ id: 'g-exp', title: 'Export Me' })],
      }),
      expect.objectContaining({ synced: true }),
    );
  });

  describe('Safe account deletion lifecycle', () => {
    const hydrateUser = (uid: string, ageMs = 15_000) => {
      const user = makeUser(uid, ageMs);
      act(() => authCallback?.(user));
      const initial = createDefaultData();
      initial.goals.push({
        id: 'g-keep',
        lifeAreaId: null,
        title: 'User Goal',
        outcome: '',
        targetDate: '',
        status: 'active',
        createdAt: '2026-11-12T00:00:00.000Z',
      });
      act(() => emitV4Data(uid, initial));
      return user;
    };

    it('1. executes successful account deletion, unsubscribes listeners, wipes app & Mind caches, and records completion notice', async () => {
      const callOrder: string[] = [];
      mockDeleteUserWorkspaceDoc.mockImplementation(async () => {
        callOrder.push('firestore');
        return { deletedSubcollectionDocs: 2, deletedRootDoc: true };
      });
      mockDeleteUser.mockImplementation(async () => {
        callOrder.push('auth');
      });

      saveLocalMindWorkspace('user-del', createDefaultMindWorkspaceRecord('Del User'));
      saveLocalMindSyncMeta('user-del', {
        pendingSync: false,
        lastSyncedHash: 'h1',
        lastSyncedAt: '2026-11-12T00:00:00.000Z',
        quotaCooldownUntil: null,
      });

      render(
        <HabitProvider>
          <Harness />
        </HabitProvider>,
      );

      const user = hydrateUser('user-del');
      const initialListener = v4Listeners.get('user-del')!;

      await act(async () => {
        screen.getByTestId('delete-account-btn').click();
      });

      expect(initialListener.unsubscribed).toBe(true);
      expect(mockReauthenticateWithPopup).not.toHaveBeenCalled();
      expect(callOrder).toEqual(['firestore', 'auth']);
      expect(mockDeleteUserWorkspaceDoc).toHaveBeenCalledWith('user-del');
      expect(mockDeleteUser).toHaveBeenCalledWith(user);
      expect(loadAccountData('user-del')).toBeNull();
      expect(localStorage.getItem(mindStorageKeyForScope('user-del'))).toBeNull();
      expect(localStorage.getItem('inpursuit:mind:user-del:syncmeta:v1')).toBeNull();
      expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
      expect(screen.getByTestId('user-uid').textContent).toBe('guest');
      expect(screen.getByTestId('sync-status').textContent).toBe('local');
      expect(screen.getByTestId('deletion-phase').textContent).toBe('completed');
      expect(screen.getByTestId('account-notice').textContent).toContain('permanently deleted');
    });

    it('2a. proactively reauthenticates stale sessions BEFORE touching Firestore workspace', async () => {
      const events: string[] = [];
      mockReauthenticateWithPopup.mockImplementation(async () => {
        events.push('reauth');
      });
      mockDeleteUserWorkspaceDoc.mockImplementation(async () => {
        events.push('firestore');
        return { deletedSubcollectionDocs: 0, deletedRootDoc: true };
      });
      mockDeleteUser.mockImplementation(async () => {
        events.push('auth');
      });

      render(
        <HabitProvider>
          <Harness />
        </HabitProvider>,
      );

      hydrateUser('user-stale', 15 * 60 * 1000);

      await act(async () => {
        screen.getByTestId('delete-account-btn').click();
      });

      expect(events).toEqual(['reauth', 'firestore', 'auth']);
      expect(screen.getByTestId('deletion-phase').textContent).toBe('completed');
    });

    it('2b. handles server auth/requires-recent-login fallback defensively', async () => {
      mockDeleteUser
        .mockRejectedValueOnce({ code: 'auth/requires-recent-login' })
        .mockResolvedValueOnce(undefined);

      render(
        <HabitProvider>
          <Harness />
        </HabitProvider>,
      );

      hydrateUser('user-skew', 15_000);

      await act(async () => {
        screen.getByTestId('delete-account-btn').click();
      });

      expect(mockReauthenticateWithPopup).toHaveBeenCalledTimes(1);
      expect(mockDeleteUser).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('deletion-phase').textContent).toBe('completed');
    });

    it('3. preserves Firestore and in-memory data and restores sync when user cancels reauthentication', async () => {
      const errors: Error[] = [];
      mockReauthenticateWithPopup.mockRejectedValueOnce({ code: 'auth/popup-closed-by-user' });

      render(
        <HabitProvider>
          <Harness onDeleteError={e => errors.push(e)} />
        </HabitProvider>,
      );

      hydrateUser('user-cancel', 15 * 60 * 1000);
      const listenerBefore = v4Listeners.get('user-cancel')!;

      await act(async () => {
        screen.getByTestId('delete-account-btn').click();
      });

      expect(errors[0]?.message).toContain('Reauthentication was cancelled');
      expect(mockDeleteUserWorkspaceDoc).not.toHaveBeenCalled();
      expect(mockDeleteUser).not.toHaveBeenCalled();
      expect(listenerBefore.unsubscribed).toBe(true);
      const resumedListener = v4Listeners.get('user-cancel')!;
      expect(resumedListener).not.toBe(listenerBefore);
      expect(resumedListener.unsubscribed).toBe(false);
      expect(screen.getByTestId('goal-titles').textContent).toBe('User Goal');
      expect(screen.getByTestId('user-uid').textContent).toBe('user-cancel');
      expect(screen.getByTestId('deletion-phase').textContent).toBe('idle');

      // Re-hydrate resumed listener and verify normal sync works again after abort
      const current = createDefaultData();
      current.goals.push({
        id: 'g-keep',
        lifeAreaId: null,
        title: 'User Goal',
        outcome: '',
        targetDate: '',
        status: 'active',
        createdAt: '2026-11-12T00:00:00.000Z',
      });
      act(() => emitV4Data('user-cancel', current));
      act(() => screen.getByTestId('add-goal').click());
      await waitFor(() => expect(mockCommitV4DeltaToFirestore).toHaveBeenCalledTimes(1));
    });

    it('4. preserves all data and restores sync when reauthentication fails', async () => {
      const errors: Error[] = [];
      mockReauthenticateWithPopup.mockRejectedValueOnce({ code: 'auth/user-mismatch' });

      render(
        <HabitProvider>
          <Harness onDeleteError={e => errors.push(e)} />
        </HabitProvider>,
      );

      hydrateUser('user-reauth-fail', 15 * 60 * 1000);

      await act(async () => {
        screen.getByTestId('delete-account-btn').click();
      });

      expect(errors[0]?.message).toContain('same Google account');
      expect(mockDeleteUserWorkspaceDoc).not.toHaveBeenCalled();
      expect(mockDeleteUser).not.toHaveBeenCalled();
      expect(screen.getByTestId('goal-titles').textContent).toBe('User Goal');
      expect(screen.getByTestId('deletion-phase').textContent).toBe('idle');
    });

    it('5. halts before deleting Auth and blocks sync when Firestore deletion fails', async () => {
      const errors: Error[] = [];
      mockDeleteUserWorkspaceDoc.mockRejectedValueOnce(
        new WorkspaceDeletionError('permission-denied', {
          path: 'users/user-fs-fail/tasks',
          partial: true,
          deletedSubcollectionDocs: 2,
        }),
      );

      render(
        <HabitProvider>
          <Harness onDeleteError={e => errors.push(e)} />
        </HabitProvider>,
      );

      hydrateUser('user-fs-fail');

      await act(async () => {
        screen.getByTestId('delete-account-btn').click();
      });

      expect(errors[0]?.message).toContain('users/user-fs-fail/tasks');
      expect(mockDeleteUser).not.toHaveBeenCalled();
      expect(screen.getByTestId('goal-titles').textContent).toBe('User Goal');
      expect(screen.getByTestId('deletion-phase').textContent).toBe('partial-failure');
      expect(screen.getByTestId('sync-status').textContent).toBe('error');

      // Ensure retrySync or updates do not resurrect deleted docs while in partial-failure lock
      act(() => screen.getByTestId('retry-sync').click());
      act(() => screen.getByTestId('add-goal').click());
      await new Promise(r => setTimeout(r, 50));
      expect(mockCommitV4DeltaToFirestore).not.toHaveBeenCalled();
    });

    it('6. handles Auth deletion failure explicitly without resurrecting Firestore', async () => {
      const errors: Error[] = [];
      mockDeleteUser.mockRejectedValueOnce({ code: 'auth/network-request-failed' });

      render(
        <HabitProvider>
          <Harness onDeleteError={e => errors.push(e)} />
        </HabitProvider>,
      );

      hydrateUser('user-auth-fail');

      await act(async () => {
        screen.getByTestId('delete-account-btn').click();
      });

      expect(mockDeleteUserWorkspaceDoc).toHaveBeenCalledTimes(1);
      expect(errors[0]?.message).toContain('Cloud workspace was deleted');
      expect(screen.getByTestId('deletion-phase').textContent).toBe('partial-failure');
      expect(screen.getByTestId('user-uid').textContent).toBe('user-auth-fail');

      act(() => {
        window.dispatchEvent(new Event('online'));
        screen.getByTestId('retry-sync').click();
      });
      await new Promise(r => setTimeout(r, 50));
      expect(mockCommitV4DeltaToFirestore).not.toHaveBeenCalled();
    });

    it('7. ignores snapshot listener empty/resurrection events fired while deletion is running', async () => {
      let releaseFsDelete: () => void = () => {};
      mockDeleteUserWorkspaceDoc.mockImplementationOnce(
        () =>
          new Promise<{ deletedSubcollectionDocs: number; deletedRootDoc: boolean }>(resolve => {
            releaseFsDelete = () => resolve({ deletedSubcollectionDocs: 1, deletedRootDoc: true });
          }),
      );

      render(
        <HabitProvider>
          <Harness />
        </HabitProvider>,
      );

      hydrateUser('user-snap-race');
      const capturedListener = v4Listeners.get('user-snap-race')!;

      act(() => {
        screen.getByTestId('delete-account-btn').click();
      });

      expect(capturedListener.unsubscribed).toBe(true);

      act(() => {
        capturedListener.onNext({ kind: 'empty', fromCache: false, hasPendingWrites: false });
      });
      expect(mockInitializeEmptyV4Workspace).not.toHaveBeenCalled();
      expect(mockCommitV4DeltaToFirestore).not.toHaveBeenCalled();

      await act(async () => {
        releaseFsDelete();
      });

      expect(mockCommitV4DeltaToFirestore).not.toHaveBeenCalled();
      expect(screen.getByTestId('deletion-phase').textContent).toBe('completed');
    });

    it('8. cancels pending debounced writes and drains in-flight sync before deletion without trailing resurrection', async () => {
      let releaseInFlight!: () => void;
      mockCommitV4DeltaToFirestore.mockImplementationOnce(
        () =>
          new Promise<{ opsCount: number; updatedAt: string }>(resolve => {
            releaseInFlight = () => resolve({ opsCount: 1, updatedAt: '2026-11-14T00:00:00.000Z' });
          }),
      );

      const events: string[] = [];
      mockDeleteUserWorkspaceDoc.mockImplementation(async () => {
        events.push('delete-fs');
        return { deletedSubcollectionDocs: 0, deletedRootDoc: true };
      });

      render(
        <HabitProvider>
          <Harness />
        </HabitProvider>,
      );

      hydrateUser('user-pending');

      act(() => screen.getByTestId('add-goal').click());
      act(() => screen.getByTestId('retry-sync').click());
      await waitFor(() => expect(mockCommitV4DeltaToFirestore).toHaveBeenCalledTimes(1));

      act(() => screen.getByTestId('add-goal').click());
      expect(screen.getByTestId('pending-sync').textContent).toBe('true');

      act(() => {
        screen.getByTestId('delete-account-btn').click();
      });

      expect(events).toEqual([]);

      await act(async () => {
        releaseInFlight();
      });

      await waitFor(() => expect(screen.getByTestId('deletion-phase').textContent).toBe('completed'));
      expect(events).toEqual(['delete-fs']);
      await new Promise(r => setTimeout(r, 400));
      expect(mockCommitV4DeltaToFirestore).toHaveBeenCalledTimes(1);
    });

    it('9. supports idempotent retry after partial failure to complete full cleanup', async () => {
      const errors: Error[] = [];
      mockDeleteUser
        .mockRejectedValueOnce({ code: 'auth/network-request-failed' })
        .mockResolvedValueOnce(undefined);

      render(
        <HabitProvider>
          <Harness onDeleteError={e => errors.push(e)} />
        </HabitProvider>,
      );

      hydrateUser('user-partial-retry');

      await act(async () => {
        screen.getByTestId('delete-account-btn').click();
      });
      expect(errors).toHaveLength(1);
      expect(screen.getByTestId('deletion-phase').textContent).toBe('partial-failure');

      await act(async () => {
        screen.getByTestId('delete-account-btn').click();
      });

      expect(mockDeleteUserWorkspaceDoc).toHaveBeenCalledTimes(2);
      expect(mockDeleteUser).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('deletion-phase').textContent).toBe('completed');
    });

    it('10. prevents workspace resurrection on edits, retries, online events, or late auth ticks after deletion', async () => {
      render(
        <HabitProvider>
          <Harness />
        </HabitProvider>,
      );

      const user = hydrateUser('user-no-resurrect');

      await act(async () => {
        screen.getByTestId('delete-account-btn').click();
      });
      expect(screen.getByTestId('deletion-phase').textContent).toBe('completed');

      act(() => {
        screen.getByTestId('add-goal').click();
        screen.getByTestId('retry-sync').click();
        window.dispatchEvent(new Event('online'));
        authCallback?.(user);
      });

      await new Promise(r => setTimeout(r, 400));
      expect(mockCommitV4DeltaToFirestore).not.toHaveBeenCalled();
      expect(screen.getByTestId('user-uid').textContent).toBe('guest');
    });

    it('displays honest error/retry feedback in SettingsModal and success notice in SignInPage', async () => {
      mockDeleteUser.mockRejectedValueOnce({ code: 'auth/network-request-failed' }).mockResolvedValueOnce(undefined);
      const onClose = vi.fn();
      const onOpenSignIn = vi.fn();

      render(
        <HabitProvider>
          <SettingsModal onClose={onClose} onOpenSignIn={onOpenSignIn} />
          <SignInPage onContinueLocal={vi.fn()} />
        </HabitProvider>,
      );

      hydrateUser('user-ui-del');

      fireEvent.click(screen.getByRole('button', { name: /delete cloud account/i }));
      fireEvent.change(screen.getByPlaceholderText(/type delete to confirm/i), { target: { value: 'DELETE' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /permanently delete/i }));
      });

      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole('alert').textContent).toContain('Cloud workspace was deleted');
      const retryBtn = screen.getByRole('button', { name: /retry permanent deletion/i });

      await act(async () => {
        fireEvent.click(retryBtn);
      });

      expect(onOpenSignIn).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/cloud account and workspace data were permanently deleted/i)).toBeTruthy();
    });

    it('11. suspends cloud listeners and clears app + Mind local storage cleanly on cross-tab deletion broadcast', async () => {
      saveLocalMindWorkspace('user-cross-tab', createDefaultMindWorkspaceRecord('Tab User'));
      saveLocalMindSyncMeta('user-cross-tab', {
        pendingSync: true,
        lastSyncedHash: null,
        lastSyncedAt: null,
        quotaCooldownUntil: null,
      });

      render(
        <HabitProvider>
          <Harness />
        </HabitProvider>,
      );

      hydrateUser('user-cross-tab');
      const activeListener = v4Listeners.get('user-cross-tab')!;
      expect(activeListener.unsubscribed).toBe(false);

      localStorage.setItem(
        ACCOUNT_DELETION_STATE_KEY,
        JSON.stringify({ uid: 'user-cross-tab', phase: 'deleted', updatedAt: new Date().toISOString() }),
      );
      act(() => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: ACCOUNT_DELETION_STATE_KEY,
            newValue: localStorage.getItem(ACCOUNT_DELETION_STATE_KEY),
          }),
        );
      });

      expect(activeListener.unsubscribed).toBe(true);
      expect(loadAccountData('user-cross-tab')).toBeNull();
      expect(localStorage.getItem(mindStorageKeyForScope('user-cross-tab'))).toBeNull();
      expect(localStorage.getItem('inpursuit:mind:user-cross-tab:syncmeta:v1')).toBeNull();
      expect(screen.getByTestId('user-uid').textContent).toBe('guest');
      expect(screen.getByTestId('deletion-phase').textContent).toBe('completed');
    });
  });
});
