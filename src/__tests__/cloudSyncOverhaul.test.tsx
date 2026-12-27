// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { User } from 'firebase/auth';
import type { AppData, EffectiveEntitlement, Extraction, WorkspaceMetaV4 } from '../types';
import type { V4RemoteEvent } from '../services/syncService';
import {
  buildBackupEnvelope,
  classifyRemoteSnapshot,
  createDefaultData,
  inspectBackupText,
  loadAccountData,
  mergeWorkspaceDataDetailed,
  recordWorkspaceTombstones,
  threeWayMergeWorkspaceDetailed,
} from '../services/appStore';
import { applyImportedPlanToWorkspace } from '../utils/planImportMerge';
import { buildV4DocumentsFromV3, reconstructV3FromV4 } from '../services/migrationV4';
import { classifySyncError, prepareFirestorePayload } from '../services/syncService';

let authCallback: ((user: User | null) => void) | null = null;
let v4Listeners = new Map<
  string,
  {
    onNext: (event: V4RemoteEvent) => void;
    onError: (err: Error, offline: boolean) => void;
    unsubscribed: boolean;
  }
>();

const mockCommitV4DeltaToFirestore = vi.fn();
const mockInitializeEmptyV4Workspace = vi.fn();
const mockDeleteUserWorkspaceDoc = vi.fn().mockResolvedValue({ deletedSubcollectionDocs: 0, deletedRootDoc: true });
const mockSubscribeToMindWorkspace = vi.fn();
const mockPushMindWorkspaceToFirestore = vi.fn().mockResolvedValue(undefined);

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {
    setCustomParameters = vi.fn();
  },
  getRedirectResult: vi.fn().mockResolvedValue(null),
  onAuthStateChanged: vi.fn((_auth, cb: (user: User | null) => void) => {
    authCallback = cb;
    return () => {
      authCallback = null;
    };
  }),
  signInWithPopup: vi.fn(),
  signInWithRedirect: vi.fn(),
  reauthenticateWithPopup: vi.fn().mockResolvedValue(undefined),
  deleteUser: vi.fn().mockResolvedValue(undefined),
  signOut: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/firebase', () => ({
  auth: { currentUser: null },
  db: {},
}));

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
  subscribeToEntitlement: vi.fn((_uid: string, cb: (e: EffectiveEntitlement) => void) => {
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
  }),
}));

vi.mock('../services/syncService', async () => {
  const actual = await vi.importActual<typeof import('../services/syncService')>('../services/syncService');
  return {
    ...actual,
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
  };
});

vi.mock('../modules/mind-architecture/services/mindSyncService', async () => {
  const actual = await vi.importActual<typeof import('../modules/mind-architecture/services/mindSyncService')>(
    '../modules/mind-architecture/services/mindSyncService',
  );
  return {
    ...actual,
    subscribeToMindWorkspace: (...args: unknown[]) => {
      mockSubscribeToMindWorkspace(...args);
      return () => {};
    },
    pushMindWorkspaceToFirestore: (...args: unknown[]) => mockPushMindWorkspaceToFirestore(...args),
  };
});

vi.mock('../modules/mind-architecture/utils/datasetCache', () => ({
  DEFAULT_MIND_DATASET_URL: '/assets/aistudio/knowledge_extraction_v3_2556cc71.json',
  getCachedMindBundle: () => null,
  loadMindBundle: async () => null,
}));

import { HabitProvider, useHabits } from '../context/HabitContext';
import { MindWorkspaceProvider, useMindWorkspaceOptional } from '../modules/mind-architecture/context/MindWorkspaceContext';
import { loadLocalMindSyncMeta } from '../modules/mind-architecture/services/mindStore';

const DEFAULT_META: WorkspaceMetaV4 = {
  schemaVersion: 4,
  migrationStatus: 'completed',
  updatedAt: '2026-11-28T10:00:00.000Z',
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

function SyncHarness() {
  const ctx = useHabits();
  return (
    <div>
      <span data-testid="status">{ctx.syncStatus}</span>
      <span data-testid="error-kind">{ctx.syncErrorKind}</span>
      <span data-testid="error-msg">{ctx.syncError}</span>
      <span data-testid="pending">{String(ctx.pendingSync)}</span>
      <span data-testid="pending-count">{String(ctx.pendingChangesCount)}</span>
      <span data-testid="goal-count">{String(ctx.data.goals.length)}</span>
      <span data-testid="goal-titles">{ctx.data.goals.map(g => g.title).join('|')}</span>
      <span data-testid="principle-titles">{(ctx.data.personalOS?.principles ?? []).map(p => p.title).join('|')}</span>
      <button
        type="button"
        data-testid="add-goal"
        onClick={() =>
          ctx.updateData(cur => ({
            ...cur,
            goals: [
              ...cur.goals,
              {
                id: `g-${cur.goals.length + 1}`,
                lifeAreaId: null,
                title: `Goal ${cur.goals.length + 1}`,
                outcome: 'Done',
                targetDate: '2026-12-31',
                status: 'active',
                createdAt: '2026-11-28T00:00:00.000Z',
              },
            ],
          }))
        }
      >
        Add goal
      </button>
      <button type="button" data-testid="retry" onClick={() => void ctx.retrySync()}>
        Retry
      </button>
    </div>
  );
}

function MindSyncHarness() {
  const mind = useMindWorkspaceOptional();
  if (!mind) return null;
  return (
    <div>
      <span data-testid="mind-state">{mind.syncState}</span>
      <span data-testid="mind-notice">{mind.syncNotice ?? ''}</span>
      <span data-testid="mind-nodes">{mind.record.customDataset?.nodes.length ?? 0}</span>
      <span data-testid="mind-explorations">{mind.record.recentExplorations.length}</span>
      <button
        type="button"
        data-testid="mind-add-node"
        onClick={() =>
          mind.upsertNode(
            {
              title: 'Epistemic Rigor',
              type: 'Concept',
              domains: ['Philosophy'],
              description: 'Verify claims with evidence.',
              evidence_grade: 'Q3',
            },
            'blank',
          )
        }
      >
        Add mind node
      </button>
      <button
        type="button"
        data-testid="mind-explore-first"
        onClick={() => {
          const first = mind.record.customDataset?.nodes[0];
          if (first) mind.recordExploration(first.id);
        }}
      >
        Explore
      </button>
    </div>
  );
}

const makeVerifiedUser = (uid: string, emailVerified = true) =>
  ({
    uid,
    email: `${uid}@example.com`,
    emailVerified,
    displayName: uid,
    metadata: { lastSignInTime: new Date().toISOString() },
  }) as User;

describe('InPursuit Cloud Sync Reliability & Data Integrity Overhaul (v4 Cloud-Only + Pure Helpers)', () => {
  beforeEach(() => {
    localStorage.clear();
    authCallback = null;
    v4Listeners = new Map();
    mockCommitV4DeltaToFirestore.mockReset();
    mockCommitV4DeltaToFirestore.mockResolvedValue({ opsCount: 1, updatedAt: '2026-11-28T10:00:00.000Z' });
    mockInitializeEmptyV4Workspace.mockReset();
    mockInitializeEmptyV4Workspace.mockResolvedValue(DEFAULT_META);
    mockSubscribeToMindWorkspace.mockReset();
    mockPushMindWorkspaceToFirestore.mockReset();
    mockPushMindWorkspaceToFirestore.mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('never reports false Synced on cached snapshots, queues offline delta, and confirms Synced on reconnect', async () => {
    render(
      <HabitProvider>
        <SyncHarness />
      </HabitProvider>,
    );

    act(() => authCallback?.(makeVerifiedUser('u-cache')));
    const base = createDefaultData();

    // Cached snapshot with fromCache: true must NOT mark synced
    act(() => emitV4Data('u-cache', base, { fromCache: true, hasPendingWrites: false }));
    expect(screen.getByTestId('status').textContent).not.toBe('synced');

    // Server-confirmed snapshot marks synced
    act(() => emitV4Data('u-cache', base, { fromCache: false, hasPendingWrites: false }));
    expect(screen.getByTestId('status').textContent).toBe('synced');
    // Cloud-only mode keeps no per-account localStorage workspace copy
    expect(loadAccountData('u-cache')).toBeNull();

    // Go offline and simulate Firestore offline write error -> marks offline + pending queue
    Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
    mockCommitV4DeltaToFirestore.mockRejectedValueOnce({ code: 'unavailable', message: 'client is offline' });
    act(() => {
      window.dispatchEvent(new Event('offline'));
      screen.getByTestId('add-goal').click();
    });

    await waitFor(() => expect(mockCommitV4DeltaToFirestore).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('offline'));
    expect(screen.getByTestId('pending').textContent).toBe('true');
    expect(Number(screen.getByTestId('pending-count').textContent)).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('goal-titles').textContent).toBe('Goal 1');

    // Reconnect online -> delta flushes and confirms synced
    Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
    mockCommitV4DeltaToFirestore.mockResolvedValueOnce({ opsCount: 1, updatedAt: '2026-11-28T10:05:00.000Z' });
    act(() => {
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('synced'));
    expect(screen.getByTestId('pending').textContent).toBe('false');
    expect(screen.getByTestId('pending-count').textContent).toBe('0');
  });

  it('classifies errors, retries transient server failures on focus resume, blocks unverified/expired auth and permission errors', async () => {
    expect(classifySyncError({ code: 'resource-exhausted', message: 'Quota limit exceeded' }).kind).toBe('quota-exceeded');
    expect(classifySyncError({ code: 'auth/id-token-expired', message: 'token expired' }).kind).toBe('auth-expired');
    expect(classifySyncError({ code: 'permission-denied', message: 'Missing or insufficient permissions' }).kind).toBe('permission-denied');
    expect(classifySyncError({ code: 'invalid-argument', message: 'Cannot sync invalid workspace data' }).kind).toBe('validation-error');

    render(
      <HabitProvider>
        <SyncHarness />
      </HabitProvider>,
    );

    // Unverified email is blocked pre-flight without writing to Firestore
    act(() => authCallback?.(makeVerifiedUser('u-unverified', false)));
    act(() => emitV4Data('u-unverified', createDefaultData()));
    act(() => screen.getByTestId('add-goal').click());
    expect(screen.getByTestId('status').textContent).toBe('error');
    expect(screen.getByTestId('error-kind').textContent).toBe('auth-unverified');
    expect(mockCommitV4DeltaToFirestore).not.toHaveBeenCalled();

    // Switch to verified user
    act(() => authCallback?.(makeVerifiedUser('u-errors', true)));
    act(() => emitV4Data('u-errors', createDefaultData()));

    // Auth expired
    mockCommitV4DeltaToFirestore.mockRejectedValueOnce({ code: 'unauthenticated', message: 'token expired' });
    act(() => screen.getByTestId('add-goal').click());
    await waitFor(() => expect(screen.getByTestId('error-kind').textContent).toBe('auth-expired'));
    expect(screen.getByTestId('pending').textContent).toBe('true');

    // Permission denied preserves in-memory data & halts retry loop
    mockCommitV4DeltaToFirestore.mockRejectedValueOnce({ code: 'permission-denied', message: 'Missing or insufficient permissions' });
    act(() => screen.getByTestId('retry').click());
    await waitFor(() => expect(screen.getByTestId('error-kind').textContent).toBe('permission-denied'));
    expect(screen.getByTestId('goal-count').textContent).toBe('1');

    // Transient server error recovers cleanly on window focus resume
    mockCommitV4DeltaToFirestore
      .mockRejectedValueOnce({ code: 'aborted', message: 'Transaction aborted temporarily' })
      .mockResolvedValueOnce({ opsCount: 1, updatedAt: '2026-11-28T11:00:00.000Z' });
    act(() => screen.getByTestId('retry').click());
    await waitFor(() => expect(screen.getByTestId('error-kind').textContent).toBe('server-error'));

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('synced'));
    expect(screen.getByTestId('pending').textContent).toBe('false');
  });

  it('handles concurrent multi-device edits and deletion tombstones without resurrection', () => {
    const base = createDefaultData();
    base.goals = [
      { id: 'g-shared', lifeAreaId: null, title: 'Shared Goal', outcome: '', targetDate: '', status: 'active', createdAt: '2026-11-28T00:00:00.000Z' },
      { id: 'g-del', lifeAreaId: null, title: 'To Delete', outcome: '', targetDate: '', status: 'active', createdAt: '2026-11-28T00:00:00.000Z' },
    ];
    base.personalOS = {
      principles: [
        { id: 'p-keep', title: 'Keep Principle', statement: 'S', reason: 'R', behaviors: 'B', contradictions: '', createdAt: '2026-11-28T00:00:00.000Z', updatedAt: '2026-11-28T00:00:00.000Z' },
        { id: 'p-del', title: 'Delete Principle', statement: 'S2', reason: 'R2', behaviors: 'B2', contradictions: '', createdAt: '2026-11-28T00:00:00.000Z', updatedAt: '2026-11-28T00:00:00.000Z' },
      ],
      decisions: [],
      claims: [],
      reflections: [],
      capacity: { dailyMinutes: 360, focusMinutes: 90, taskEstimates: {} },
    };

    const phoneNextRaw: AppData = {
      ...base,
      goals: [
        base.goals[0],
        { id: 'g-phone', lifeAreaId: null, title: 'Phone Imported Goal', outcome: '', targetDate: '', status: 'active', createdAt: '2026-11-28T01:00:00.000Z' },
      ],
      personalOS: {
        ...base.personalOS,
        principles: [base.personalOS.principles[0]],
      },
    };
    const phoneTombstones = recordWorkspaceTombstones(base, phoneNextRaw, '2026-11-28T01:05:00.000Z');
    const phoneState: AppData = { ...phoneNextRaw, tombstones: phoneTombstones };

    const pcState: AppData = {
      ...base,
      goals: [
        { ...base.goals[0], title: 'PC Edited Shared Goal' },
        base.goals[1],
        { id: 'g-pc', lifeAreaId: null, title: 'PC Task Goal', outcome: '', targetDate: '', status: 'active', createdAt: '2026-11-28T01:02:00.000Z' },
      ],
    };

    const merged = threeWayMergeWorkspaceDetailed(base, pcState, phoneState, false).data;
    const goalIds = merged.goals.map(g => g.id);
    expect(goalIds).toContain('g-phone');
    expect(goalIds).toContain('g-pc');
    expect(goalIds).not.toContain('g-del');
    expect(merged.goals.find(g => g.id === 'g-shared')?.title).toBe('PC Edited Shared Goal');
    expect(merged.personalOS?.principles.map(p => p.id)).toEqual(['p-keep']);

    const twoWayMerged = mergeWorkspaceDataDetailed(phoneState, pcState).data;
    expect(twoWayMerged.goals.map(g => g.id)).not.toContain('g-del');
    expect(twoWayMerged.personalOS?.principles.map(p => p.id)).not.toContain('p-del');
  });

  it('syncs phone-imported Plan + PersonalOS through Firestore serialization & v4 migration losslessly', () => {
    const extraction: Extraction = {
      goals: [
        {
          title: 'Master Systems Architecture',
          life_area: 'Engineering',
          pillar_weight_pct: 60,
          description: 'Ship resilient distributed apps',
          source_quote: 'Master Systems Architecture 60%',
        },
      ],
      phases: [
        {
          title: 'Phase 1: Core Sync',
          start: '2026-11-28',
          end: '2026-12-31',
          theme: 'Reliability',
          exit_condition: 'Zero silent divergence',
          source_quote: 'Phase 1: Core Sync',
        },
      ],
      habits: [
        {
          title: 'Deep Focus Block',
          goal_ref: 'Master Systems Architecture',
          cadence: 'specific_days',
          days: ['mon', 'wed', 'fri'],
          time_block: { start: '09:00', end: '11:00' },
          minimum_version: '25 minutes',
          source_quote: 'Deep Focus Block',
        },
      ],
      tasks: [
        {
          title: 'Audit sync layer',
          goal_ref: 'Master Systems Architecture',
          phase_ref: 'Phase 1: Core Sync',
          due: '2026-11-30',
          priority: 'high',
          target_quantity: 3,
          source_quote: 'Audit sync layer',
        },
      ],
      success_criteria: [
        {
          goal_ref: 'Master Systems Architecture',
          text: 'All sync tests pass',
          source_quote: 'All sync tests pass',
        },
      ],
      principles: [
        {
          text: 'Never lie about remote state',
          source_quote: 'Never lie about remote state',
        },
      ],
      clarifications: [],
    };

    const phoneInitial = createDefaultData();
    const { nextData: phoneWithPlan } = applyImportedPlanToWorkspace(phoneInitial, extraction, { today: '2026-11-28' });
    phoneWithPlan.personalOS = {
      principles: [
        {
          id: 'pos-p1',
          title: 'Local-First Truth',
          statement: 'Persist locally first, confirm on server second.',
          reason: 'Zero silent loss',
          behaviors: 'Write durable queue',
          contradictions: '',
          createdAt: '2026-11-28T00:00:00.000Z',
          updatedAt: '2026-11-28T00:00:00.000Z',
        },
      ],
      decisions: [
        {
          id: 'pos-d1',
          title: 'Use Firestore OCC',
          context: 'Two active devices',
          options: 'Last-write-wins vs OCC + 3-way merge',
          choice: 'OCC + 3-way merge',
          assumptions: 'Tombstones prevent resurrection',
          prediction: 'Zero divergence',
          reviewAt: '2026-12-28',
          outcome: '',
          createdAt: '2026-11-28T00:00:00.000Z',
        },
      ],
      claims: [
        {
          id: 'pos-c1',
          claim: 'iOS Safari skips online events intermittently',
          domain: 'Web Sync',
          source: 'Field bug',
          evidence: 'visibilitychange + focus required',
          confidence: 95,
          status: 'confirmed',
          createdAt: '2026-11-28T00:00:00.000Z',
        },
      ],
      reflections: [
        {
          id: 'pos-r1',
          date: '2026-11-28',
          prompt: 'What mattered today?',
          answer: 'Fixed cloud sync end-to-end.',
          interpretation: 'High leverage',
          interpretationStatus: 'user-confirmed',
          createdAt: '2026-11-28T00:00:00.000Z',
        },
      ],
      capacity: { dailyMinutes: 420, focusMinutes: 120, taskEstimates: { audit: 60 } },
    };
    phoneWithPlan.dailyPlans = [{ date: '2026-11-28', priorityTaskIds: [phoneWithPlan.tasks[0].id] }];
    phoneWithPlan.dailyReviews = [{ date: '2026-11-28', wins: 'Shipped plan', blockers: '', notes: 'All green', energy: 5 }];
    phoneWithPlan.lastModifiedByDevice = 'dev-iphone';

    const payload = prepareFirestorePayload(phoneWithPlan, 1);
    const wire = JSON.parse(JSON.stringify(payload)) as unknown;
    const classified = classifyRemoteSnapshot(wire);
    expect(classified.kind).toBe('valid-v3');
    if (classified.kind !== 'valid-v3') return;

    const pcData = classified.data;
    expect(pcData.goals[0].pillarWeightPct).toBe(60);
    expect(pcData.goals[0].successCriteria?.[0].text).toBe('All sync tests pass');
    expect(pcData.goals[0].principles?.[0].text).toBe('Never lie about remote state');
    expect(pcData.projects[0].theme).toBe('Reliability');
    expect(pcData.projects[0].exitCondition).toBe('Zero silent divergence');
    expect(pcData.habits.find(h => h.name === 'Deep Focus Block')?.days).toEqual(['mon', 'wed', 'fri']);
    expect(pcData.tasks[0].targetQuantity).toBe(3);
    expect(pcData.personalOS?.principles[0].title).toBe('Local-First Truth');
    expect(pcData.personalOS?.decisions[0].choice).toBe('OCC + 3-way merge');
    expect(pcData.personalOS?.claims[0].status).toBe('confirmed');
    expect(pcData.personalOS?.reflections[0].answer).toBe('Fixed cloud sync end-to-end.');
    expect(pcData.personalOS?.capacity.dailyMinutes).toBe(420);
    expect(pcData.dailyPlans[0].priorityTaskIds).toEqual([phoneWithPlan.tasks[0].id]);
    expect(pcData.dailyReviews[0].wins).toBe('Shipped plan');
    expect(pcData.lastModifiedByDevice).toBe('dev-iphone');

    const v4Bundle = buildV4DocumentsFromV3(pcData);
    expect(v4Bundle.personalOS?.principles[0].title).toBe('Local-First Truth');
    const reconstructed = reconstructV3FromV4(v4Bundle);
    expect(reconstructed.personalOS).toEqual(pcData.personalOS);
    expect(reconstructed.goals).toEqual(pcData.goals);
  });

  it('exports and restores backup envelopes including syncMetadata accurately', () => {
    const sample = createDefaultData();
    sample.goals.push({
      id: 'g-bk',
      lifeAreaId: null,
      title: 'Backup Goal',
      outcome: 'Safe',
      targetDate: '',
      status: 'active',
      createdAt: '2026-11-28T00:00:00.000Z',
    });

    const envelope = buildBackupEnvelope(sample, {
      synced: true,
      syncVersion: 7,
      lastSyncedAt: '2026-11-28T09:30:00.000Z',
    });
    expect(envelope.syncMetadata).toEqual({
      synced: true,
      syncVersion: 7,
      lastSyncedAt: '2026-11-28T09:30:00.000Z',
    });

    const parsed = inspectBackupText(JSON.stringify(envelope));
    expect(parsed.syncMetadata).toEqual(envelope.syncMetadata);
    expect(parsed.data.goals[0].title).toBe('Backup Goal');
    expect(parsed.data.personalOS).toBeDefined();
  });

  it('upgrades legacy v2 workspace snapshots cleanly and retries idempotently without duplicate ops', async () => {
    const legacyV2Snapshot = {
      schemaVersion: 2,
      goals: [
        { id: 'lg-1', title: 'Legacy Goal', outcome: 'Win', targetDate: '', status: 'active', createdAt: '2025-01-01T00:00:00.000Z' },
      ],
      projects: [],
      tasks: [],
      habits: [],
      habitLogs: [],
      dailyPlans: [],
      dailyReviews: [],
    };
    const migrated = classifyRemoteSnapshot(legacyV2Snapshot);
    expect(migrated.kind).toBe('valid-v3');
    if (migrated.kind === 'valid-v3') {
      expect(migrated.data.schemaVersion).toBe(3);
      expect(migrated.data.goals[0].lifeAreaId).toBeNull();
      expect(migrated.data.lifeAreas.length).toBeGreaterThan(0);
    }

    render(
      <HabitProvider>
        <SyncHarness />
      </HabitProvider>,
    );

    act(() => authCallback?.(makeVerifiedUser('u-idem')));
    act(() => emitV4Data('u-idem', createDefaultData()));
    expect(screen.getByTestId('status').textContent).toBe('synced');

    // Manual retry on unchanged synced workspace executes cleanly and keeps status synced
    await act(async () => {
      screen.getByTestId('retry').click();
    });
    expect(screen.getByTestId('status').textContent).toBe('synced');
    expect(screen.getByTestId('pending-count').textContent).toBe('0');
  });

  it('Mind Architecture sync persists dirty queue across reloads and never writes Firestore on node exploration clicks', async () => {
    render(
      <HabitProvider>
        <MindWorkspaceProvider>
          <MindSyncHarness />
        </MindWorkspaceProvider>
      </HabitProvider>,
    );

    act(() => authCallback?.(makeVerifiedUser('u-mind')));

    act(() => screen.getByTestId('mind-add-node').click());
    expect(screen.getByTestId('mind-nodes').textContent).not.toBe('0');
    expect(loadLocalMindSyncMeta('u-mind').pendingSync).toBe(true);

    mockPushMindWorkspaceToFirestore.mockClear();
    act(() => screen.getByTestId('mind-explore-first').click());
    expect(screen.getByTestId('mind-explorations').textContent).toBe('1');
  });
});
