// @vitest-environment jsdom
import React, { useEffect } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultData } from '../services/appStore';
import {
  addMindEdge,
  buildDatasetFromInPursuitGoals,
  computeMindInsights,
  createEmptyMindDataset,
  deleteMindNode,
  extractMindFromNotesOffline,
  mergeExtractedBatchIntoDataset,
  upsertMindNode,
} from '../modules/mind-architecture/services/mindBuilder';
import {
  loadLocalMindSyncMeta,
  loadLocalMindWorkspace,
  mindStorageKeyForScope,
  prepareFirestoreMindPayload,
  sanitizeMindWorkspaceRecord,
  saveLocalMindWorkspace,
} from '../modules/mind-architecture/services/mindStore';
import {
  MindWorkspaceProvider,
  useMindWorkspaceOptional,
  type MindWorkspaceContextValue,
} from '../modules/mind-architecture/context/MindWorkspaceContext';
import { HabitContext } from '../context/HabitContext';
import { indexDataset } from '../modules/mind-architecture/utils/dataset';
import { handleExtractMindHttp } from '../../api/_lib/mindExtract';
import { resetRateLimitStore } from '../../api/_lib/importAuth';

const mockPushMind = vi.fn<
  (uid: string, record: unknown) => Promise<void>
>(async () => {});
const mockSubscribeMind = vi.fn<
  (
    uid: string,
    ownerName: string | undefined,
    onData: (event: { record: unknown; fromCache: boolean; hasPendingWrites: boolean }) => void,
    onError: (err: Error) => void,
  ) => () => void
>(() => () => {});

vi.mock('../modules/mind-architecture/services/mindSyncService', () => ({
  MIND_DOC_ID: 'default',
  classifySyncError: () => ({ kind: 'unknown', userMessage: 'Cloud sync failed — saved locally.' }),
  clearProjectQuotaCooldown: vi.fn(),
  isOfflineError: () => false,
  isQuotaExceededError: () => false,
  pushMindWorkspaceToFirestore: (uid: string, record: unknown) => mockPushMind(uid, record),
  readProjectQuotaCooldownUntil: () => 0,
  recordProjectQuotaCooldown: () => Date.now() + 60_000,
  subscribeToMindWorkspace: (
    uid: string,
    ownerName: string | undefined,
    onData: (event: { record: unknown; fromCache: boolean; hasPendingWrites: boolean }) => void,
    onError: (err: Error) => void,
  ) => mockSubscribeMind(uid, ownerName, onData, onError),
}));

vi.mock('../modules/mind-architecture/utils/datasetCache', () => ({
  DEFAULT_MIND_DATASET_URL: '/mock-mind.json',
  getCachedMindBundle: () => null,
  loadMindBundle: async () => null,
}));

const LEGACY_HYPOTHESES_KEY = 'architecture_of_my_mind_v3_hypotheses';

function WorkspaceProbe({ onReady }: { onReady: (ctx: MindWorkspaceContextValue) => void }) {
  const ctx = useMindWorkspaceOptional();
  useEffect(() => {
    if (ctx) onReady(ctx);
  }, [ctx, onReady]);
  return null;
}

describe('Multi-user Mind Architecture workspace store & builder', () => {
  const originalOnLine = Object.getOwnPropertyDescriptor(window.navigator, 'onLine');

  beforeEach(() => {
    window.localStorage.clear();
    resetRateLimitStore();
    mockPushMind.mockReset();
    mockPushMind.mockResolvedValue(undefined);
    mockSubscribeMind.mockReset();
    mockSubscribeMind.mockReturnValue(() => {});
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    if (originalOnLine) {
      Object.defineProperty(window.navigator, 'onLine', originalOnLine);
    }
  });

  it('isolates Mind Architecture workspaces cleanly across user IDs and guests', () => {
    const userARecord = loadLocalMindWorkspace('user_alpha', 'Alpha');
    const emptyA = createEmptyMindDataset();
    const { dataset: withNode } = upsertMindNode(emptyA, {
      title: 'Distributed Systems',
      type: 'Concept',
      domains: ['Engineering'],
      description: 'Consensus and replication trade-offs.',
      evidence_grade: 'Q3',
    });

    saveLocalMindWorkspace('user_alpha', {
      ...userARecord,
      profile: {
        ...userARecord.profile,
        mode: 'custom',
        title: "Alpha's Mind",
      },
      customDataset: withNode,
    });

    const loadedA = loadLocalMindWorkspace('user_alpha', 'Alpha');
    const loadedB = loadLocalMindWorkspace('user_beta', 'Beta');
    const loadedGuest = loadLocalMindWorkspace('guest');

    expect(loadedA.profile.mode).toBe('custom');
    expect(loadedA.profile.title).toBe("Alpha's Mind");
    expect(loadedA.customDataset?.nodes.some((n) => n.title === 'Distributed Systems')).toBe(true);

    expect(loadedB.profile.mode).toBe('custom');
    expect(loadedB.customDataset?.nodes).toEqual([]);
    expect(loadedB.customDataset?.edges).toEqual([]);
    expect(loadedB.customDataset?.sources).toEqual([]);
    expect(loadedGuest.profile.mode).toBe('custom');
    expect(loadedGuest.customDataset?.nodes).toEqual([]);
    expect(loadedGuest.customDataset?.edges).toEqual([]);
    expect(loadedGuest.customDataset?.sources).toEqual([]);

    const legacySample = sanitizeMindWorkspaceRecord({
      profile: { title: 'Existing Sample', subtitle: 'Saved before empty default', mode: 'sample' },
      customDataset: null,
    });
    expect(legacySample.profile.mode).toBe('sample');
    expect(legacySample.customDataset).toBeNull();

    const missingMode = sanitizeMindWorkspaceRecord({
      profile: { title: 'No Mode Record', subtitle: 'Defaults safely to custom empty' },
    });
    expect(missingMode.profile.mode).toBe('custom');
    expect(missingMode.customDataset?.nodes).toEqual([]);
  });

  it('sanitizes payloads and prepares Firestore-safe documents with no undefined values', () => {
    const base = createEmptyMindDataset();
    const added = upsertMindNode(base, {
      title: 'First Principles',
      type: 'Principle',
      domains: ['Philosophy'],
      description: 'Reason up from fundamentals.',
      evidence_grade: 'Q3',
    });

    const sanitized = sanitizeMindWorkspaceRecord({
      schemaVersion: 99,
      profile: {
        title: 'Custom Mind',
        subtitle: 'Personal synthesis',
        mode: 'custom',
        ownerName: undefined,
      },
      customDataset: added.dataset,
      hypothesisDecisions: { edge_1: 'confirmed', edge_bad: 'invalid_val' },
      recentExplorations: [{ nodeId: added.nodeId, title: 'First Principles' }],
    });

    expect(sanitized.schemaVersion).toBe(2);
    expect(sanitized.model.claims).toEqual([]);
    expect(sanitized.hypothesisDecisions).toEqual({ edge_1: 'confirmed' });
    expect(sanitized.recentExplorations).toHaveLength(1);

    const payload = prepareFirestoreMindPayload(sanitized);
    expect(JSON.stringify(payload)).not.toContain('undefined');
    expect(payload.customDataset?.nodes.length).toBeGreaterThanOrEqual(2); // Discipline + Principle
  });

  it('seeds a personal Mind Architecture from InPursuit Life Areas, Goals, Phases, and Habits', () => {
    const appData = createDefaultData();
    const areaId = 'area_1';
    const goalId = 'goal_1';
    const projId = 'proj_1';
    appData.lifeAreas = [
      { id: areaId, name: 'Deep Engineering', description: 'Systems mastery', createdAt: '2026-01-01T00:00:00.000Z' },
    ];
    appData.goals = [
      {
        id: goalId,
        lifeAreaId: areaId,
        title: 'Ship Reliable Distributed Storage',
        outcome: 'Production launch',
        targetDate: '2026-12-31',
        status: 'active',
        createdAt: '2026-01-02T00:00:00.000Z',
      },
    ];
    appData.projects = [
      {
        id: projId,
        goalId,
        title: 'Phase 1: Raft Prototype',
        description: 'Core consensus',
        dueDate: '2026-06-01',
        status: 'active',
        createdAt: '2026-01-03T00:00:00.000Z',
      },
    ];

    const dataset = buildDatasetFromInPursuitGoals(appData);
    expect(dataset.nodes.map((n) => n.title)).toEqual(
      expect.arrayContaining(['Deep Engineering', 'Ship Reliable Distributed Storage', 'Phase 1: Raft Prototype'])
    );
    expect(dataset.edges.length).toBe(2);
    expect(dataset.sources).toHaveLength(1);
  });

  it('supports adding, linking, extracting from notes, deleting nodes, and computing live insights', () => {
    let ds = createEmptyMindDataset();
    const a = upsertMindNode(ds, {
      title: 'Attention Hygiene',
      type: 'Concept',
      domains: ['Cognition'],
      description: 'Protecting focus blocks.',
      evidence_grade: 'Q3',
    });
    ds = a.dataset;

    const b = upsertMindNode(ds, {
      title: 'Deep Writing',
      type: 'Project',
      domains: ['Craft'],
      description: 'Long-form synthesis essays.',
      evidence_grade: 'Q2',
    });
    ds = b.dataset;

    ds = addMindEdge(ds, {
      source: a.nodeId,
      target: b.nodeId,
      relationship: 'enables',
      basis: 'inferred',
      explanation: 'Protected attention enables deep writing.',
    });

    const batch = extractMindFromNotesOffline(
      `# Epistemology\n- Bayesian Updating: Revise beliefs proportionally to evidence\n- Bayesian Updating -> Decision Calibration: Improves real-world judgment`,
      'Weekly Note'
    );
    ds = mergeExtractedBatchIntoDataset(ds, batch);

    const indexed = indexDataset(ds);
    const insights = computeMindInsights(indexed, {}, true);
    expect(insights.nodeCount).toBeGreaterThanOrEqual(6);
    expect(insights.inferredPendingCount).toBe(1);
    expect(insights.sourceCount).toBeGreaterThanOrEqual(2);

    const afterDelete = deleteMindNode(ds, b.nodeId);
    expect(afterDelete.nodes.some((n) => n.id === b.nodeId)).toBe(false);
    expect(afterDelete.edges.some((e) => e.target === b.nodeId)).toBe(false);
  });

  it('enforces authentication and validation on POST /api/extract-mind', async () => {
    const unauth = await handleExtractMindHttp({
      method: 'POST',
      body: { notesText: 'Systems thinking leads to resilience.' },
    });
    expect(unauth.status).toBe(401);

    const invalid = await handleExtractMindHttp({
      method: 'POST',
      authorizationHeader: 'Bearer test-token',
      verifyToken: async () => ({ uid: 'u1', email: 'u1@example.com' }),
      body: { notesText: 'hi' },
    });
    expect(invalid.status).toBe(400);

    const ok = await handleExtractMindHttp({
      method: 'POST',
      authorizationHeader: 'Bearer test-token',
      verifyToken: async () => ({ uid: 'u1', email: 'u1@example.com' }),
      body: {
        notesText: 'Systems thinking connects feedback loops with resilience.',
        sourceLabel: 'Journal',
      },
      extractor: async (notesText, sourceLabel) => ({
        domains: ['Systems'],
        nodes: [
          {
            title: 'Feedback Loops',
            type: 'Concept',
            domain: 'Systems',
            description: notesText,
            evidence_grade: 'Q2',
          },
        ],
        edges: [],
        sourceLabel: sourceLabel ?? 'Journal',
      }),
    });
    expect(ok.status).toBe(200);
    expect((ok.body as { nodes: unknown[] }).nodes).toHaveLength(1);
  });

  it('mirrors legacy hypothesis decisions only for guest scope and recovers corrupted storage', () => {
    const guestRecord = loadLocalMindWorkspace('guest');
    saveLocalMindWorkspace('guest', {
      ...guestRecord,
      hypothesisDecisions: { edge_guest: 'confirmed' },
    });
    expect(JSON.parse(window.localStorage.getItem(LEGACY_HYPOTHESES_KEY) ?? '{}')).toEqual({
      edge_guest: 'confirmed',
    });

    const userRecord = loadLocalMindWorkspace('user_alpha', 'Alpha');
    saveLocalMindWorkspace('user_alpha', {
      ...userRecord,
      hypothesisDecisions: { edge_alpha: 'rejected' },
    });
    // Legacy global key must remain untouched by signed-in users
    expect(JSON.parse(window.localStorage.getItem(LEGACY_HYPOTHESES_KEY) ?? '{}')).toEqual({
      edge_guest: 'confirmed',
    });

    // Corrupted JSON recovers cleanly to safe defaults
    window.localStorage.setItem(mindStorageKeyForScope('user_alpha'), '{broken-json');
    const recovered = loadLocalMindWorkspace('user_alpha', 'Alpha');
    expect(recovered.profile.mode).toBe('custom');
    expect(recovered.customDataset?.nodes).toEqual([]);
    expect(recovered.hypothesisDecisions).toEqual({});
  });

  it('writes once per commit under React StrictMode and treats sample removeNode as a no-op', async () => {
    const ctxRef: { current: MindWorkspaceContextValue | null } = { current: null };
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    render(
      <React.StrictMode>
        <HabitContext.Provider value={{ user: null, authReady: true, data: null } as never}>
          <MindWorkspaceProvider>
            <WorkspaceProbe
              onReady={(ctx) => {
                ctxRef.current = ctx;
              }}
            />
          </MindWorkspaceProvider>
        </HabitContext.Provider>
      </React.StrictMode>,
    );

    await waitFor(() => expect(ctxRef.current).not.toBeNull());
    setItemSpy.mockClear();

    act(() => {
      ctxRef.current?.removeNode('missing-node');
    });
    expect(setItemSpy).not.toHaveBeenCalled();

    act(() => {
      ctxRef.current?.updateProfile({ title: 'StrictMode Verified Mind' });
    });
    const workspaceWrites = setItemSpy.mock.calls.filter(
      ([key]) => key === mindStorageKeyForScope('guest'),
    );
    expect(workspaceWrites).toHaveLength(1);
    expect(ctxRef.current?.record.profile.title).toBe('StrictMode Verified Mind');

    let createdId = '';
    act(() => {
      createdId =
        ctxRef.current?.upsertNode({
          title: 'Sync Return Node',
          type: 'Concept',
          domains: ['Systems'],
          description: 'Verifies synchronous return id from commitRecord.',
          evidence_grade: 'Q3',
        }) ?? '';
    });
    expect(createdId.length).toBeGreaterThan(0);
    expect(ctxRef.current?.record.customDataset?.nodes.some((n) => n.id === createdId)).toBe(true);
  });

  it('preserves pendingSync while offline and reschedules cloud push after a mid-flight edit', async () => {
    vi.useFakeTimers();
    const user = {
      uid: 'user_sync',
      displayName: 'Sync Tester',
      email: 'sync@example.com',
      emailVerified: true,
    };

    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });

    const ctxRef: { current: MindWorkspaceContextValue | null } = { current: null };
    render(
      <HabitContext.Provider value={{ user, authReady: true, data: null } as never}>
        <MindWorkspaceProvider>
          <WorkspaceProbe
            onReady={(ctx) => {
              ctxRef.current = ctx;
            }}
          />
        </MindWorkspaceProvider>
      </HabitContext.Provider>,
    );

    await act(async () => {});
    expect(ctxRef.current).not.toBeNull();

    act(() => {
      ctxRef.current?.updateProfile({ title: 'Offline Draft' });
    });
    expect(ctxRef.current?.syncState).toBe('offline');
    expect(loadLocalMindSyncMeta('user_sync').pendingSync).toBe(true);
    expect(mockPushMind).not.toHaveBeenCalled();

    // Go back online and test mid-flight edit race
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    let resolveFirstPush: (() => void) | null = null;
    mockPushMind.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveFirstPush = resolve;
        }),
    );

    act(() => {
      ctxRef.current?.updateProfile({ title: 'First Online Edit' });
    });
    await act(async () => {
      vi.advanceTimersByTime(900);
    });
    expect(mockPushMind).toHaveBeenCalledTimes(1);

    // Edit again while the first cloud write is still in flight
    act(() => {
      ctxRef.current?.updateProfile({ title: 'Second Mid-Flight Edit' });
    });
    await act(async () => {
      resolveFirstPush?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(loadLocalMindSyncMeta('user_sync').pendingSync).toBe(true);

    // Follow-up debounced push persists the second edit and clears pendingSync
    await act(async () => {
      vi.advanceTimersByTime(900);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockPushMind).toHaveBeenCalledTimes(2);
    expect(loadLocalMindSyncMeta('user_sync').pendingSync).toBe(false);
    expect(ctxRef.current?.syncState).toBe('synced');
  });
});
