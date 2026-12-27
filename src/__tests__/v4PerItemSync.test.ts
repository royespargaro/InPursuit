import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppData } from '../types';
import { createDefaultData } from '../services/appStore';
import { buildV4DocumentsFromV3, reconstructV3FromV4 } from '../services/migrationV4';

const mocks = vi.hoisted(() => {
  const ops: Array<{ type: 'set' | 'update' | 'delete'; path: string; data?: unknown; options?: unknown }> = [];
  const commitFn = vi.fn(async () => {});
  const deleteFieldToken = { __deleteField: true };
  return { ops, commitFn, deleteFieldToken };
});

vi.mock('../services/firebase', () => ({
  auth: { currentUser: { uid: 'u-1', emailVerified: true } },
  db: {},
}));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  doc: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  limit: (n: number) => ({ limit: n }),
  query: (...args: unknown[]) => ({ args }),
  onSnapshot: vi.fn(),
  runTransaction: vi.fn(),
  getDocs: vi.fn(),
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
  deleteField: () => mocks.deleteFieldToken,
  writeBatch: () => ({
    set: (ref: { path: string }, data: unknown, options?: unknown) => {
      mocks.ops.push({ type: 'set', path: ref.path, data, options });
    },
    update: (ref: { path: string }, data: unknown) => {
      mocks.ops.push({ type: 'update', path: ref.path, data });
    },
    delete: (ref: { path: string }) => {
      mocks.ops.push({ type: 'delete', path: ref.path });
    },
    commit: mocks.commitFn,
  }),
}));

import { commitV4DeltaToFirestore, prepareFirestorePayload } from '../services/syncService';

function baseWorkspace(): AppData {
  return {
    ...createDefaultData(),
    updatedAt: '2026-12-24T10:00:00.000Z',
    goals: [
      {
        id: 'g-1',
        lifeAreaId: null,
        title: 'Build craft',
        outcome: 'Ship consistently',
        targetDate: '2027-03-01',
        status: 'active',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    habits: [
      {
        id: 'h-1',
        name: 'Deep work',
        frequency: 'daily',
        active: true,
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ],
    habitLogs: [
      { id: 'hl-1', habitId: 'h-1', date: '2026-12-23', status: 'done' },
    ],
  };
}

describe('v4 per-item Firestore sync & ultimateGoal persistence', () => {
  beforeEach(() => {
    mocks.ops.length = 0;
    mocks.commitFn.mockClear();
  });

  it('writes only the single changed habitLog entry inside habitLogMonths with merge:true', async () => {
    const prev = baseWorkspace();
    const next: AppData = {
      ...prev,
      updatedAt: '2026-12-24T10:05:00.000Z',
      habitLogs: [
        ...prev.habitLogs,
        { id: 'hl-2', habitId: 'h-1', date: '2026-12-24', status: 'done' },
      ],
    };

    const result = await commitV4DeltaToFirestore('u-1', prev, next);
    expect(result.opsCount).toBe(1);
    expect(mocks.ops).toHaveLength(1);
    expect(mocks.ops[0].type).toBe('set');
    expect(mocks.ops[0].path).toBe('users/u-1/habitLogMonths/2026-12');
    expect(mocks.ops[0].options).toEqual({ merge: true });
    expect(mocks.ops[0].data).toEqual({
      month: '2026-12',
      logs: {
        'h-1_2026-12-24': { id: 'hl-2', habitId: 'h-1', date: '2026-12-24', status: 'done' },
      },
      updatedAt: '2026-12-24T10:05:00.000Z',
    });
  });

  it('uses deleteField() on only the unchecked habitLog key', async () => {
    const prev = baseWorkspace();
    const next: AppData = {
      ...prev,
      updatedAt: '2026-12-24T10:06:00.000Z',
      habitLogs: [],
    };

    const result = await commitV4DeltaToFirestore('u-1', prev, next);
    expect(result.opsCount).toBe(1);
    expect(mocks.ops[0].type).toBe('update');
    expect(mocks.ops[0].path).toBe('users/u-1/habitLogMonths/2026-12');
    expect(mocks.ops[0].data).toEqual({
      'logs.h-1_2026-12-23': mocks.deleteFieldToken,
      updatedAt: '2026-12-24T10:06:00.000Z',
    });
  });

  it('updates only the edited goal document without touching other collections', async () => {
    const prev = baseWorkspace();
    const next: AppData = {
      ...prev,
      updatedAt: '2026-12-24T10:07:00.000Z',
      goals: [{ ...prev.goals[0], title: 'Master craft', isMainSummit: true }],
    };

    const result = await commitV4DeltaToFirestore('u-1', prev, next);
    expect(result.opsCount).toBe(1);
    expect(mocks.ops[0].path).toBe('users/u-1/goals/g-1');
    expect(mocks.ops[0].type).toBe('set');
    expect(mocks.ops[0].options).toBeUndefined();
  });

  it('saves and clears ultimateGoal directly on the root v4 metadata doc', async () => {
    const prev = baseWorkspace();
    const withUltimate: AppData = {
      ...prev,
      updatedAt: '2026-12-24T10:08:00.000Z',
      ultimateGoal: {
        statement: 'Live deliberately and serve well',
        pillars: ['Craft', 'Family'],
        updatedAt: '2026-12-24T10:08:00.000Z',
      },
    };

    await commitV4DeltaToFirestore('u-1', prev, withUltimate);
    expect(mocks.ops).toHaveLength(1);
    expect(mocks.ops[0].path).toBe('users/u-1');
    expect(mocks.ops[0].type).toBe('set');
    expect(mocks.ops[0].options).toEqual({ merge: true });
    expect((mocks.ops[0].data as { ultimateGoal?: unknown }).ultimateGoal).toEqual(withUltimate.ultimateGoal);

    mocks.ops.length = 0;
    const cleared: AppData = {
      ...prev,
      updatedAt: '2026-12-24T10:09:00.000Z',
    };
    await commitV4DeltaToFirestore('u-1', withUltimate, cleared);
    expect(mocks.ops).toHaveLength(1);
    expect(mocks.ops[0].path).toBe('users/u-1');
    expect(mocks.ops[0].type).toBe('update');
    expect(mocks.ops[0].data).toEqual({
      ultimateGoal: mocks.deleteFieldToken,
      updatedAt: '2026-12-24T10:09:00.000Z',
    });
  });

  it('preserves ultimateGoal in legacy prepareFirestorePayload and v3->v4 round-trips', () => {
    const ws: AppData = {
      ...baseWorkspace(),
      ultimateGoal: {
        statement: 'North star',
        pillars: ['Health', 'Service'],
        updatedAt: '2026-12-24T10:10:00.000Z',
      },
    };

    const payload = prepareFirestorePayload(ws, 3);
    expect(payload.ultimateGoal).toEqual(ws.ultimateGoal);

    const bundle = buildV4DocumentsFromV3(ws);
    expect(bundle.meta.ultimateGoal).toEqual(ws.ultimateGoal);

    const rebuilt = reconstructV3FromV4(bundle);
    expect(rebuilt.ultimateGoal).toEqual(ws.ultimateGoal);
  });

  it('syncs habitSteps per-goal/per-day with merge:true, deleteField(), doc delete, and root backfill marker', async () => {
    const prev = baseWorkspace();
    const withBackfill: AppData = {
      ...prev,
      updatedAt: '2026-12-24T11:00:00.000Z',
      dailyHabitStepsBackfilledAt: '2026-12-24T11:00:00.000Z',
      dailyHabitSteps: {
        'g-1': { '2026-12-22': 0.5, '2026-12-23': 1 },
      },
    };

    await commitV4DeltaToFirestore('u-1', prev, withBackfill);
    expect(mocks.ops).toHaveLength(2);
    const metaOp = mocks.ops.find(op => op.path === 'users/u-1');
    const stepOp = mocks.ops.find(op => op.path === 'users/u-1/habitSteps/g-1');
    expect(metaOp?.type).toBe('set');
    expect(metaOp?.options).toEqual({ merge: true });
    expect((metaOp?.data as { dailyHabitStepsBackfilledAt?: string }).dailyHabitStepsBackfilledAt).toBe(
      '2026-12-24T11:00:00.000Z',
    );
    expect(stepOp?.type).toBe('set');
    expect(stepOp?.options).toEqual({ merge: true });
    expect(stepOp?.data).toEqual({
      goalId: 'g-1',
      steps: { '2026-12-22': 0.5, '2026-12-23': 1 },
      updatedAt: '2026-12-24T11:00:00.000Z',
    });

    // Updating a single day and removing another day
    mocks.ops.length = 0;
    const editedYesterday: AppData = {
      ...withBackfill,
      updatedAt: '2026-12-24T11:05:00.000Z',
      dailyHabitSteps: {
        'g-1': { '2026-12-23': 0.75 },
      },
    };
    await commitV4DeltaToFirestore('u-1', withBackfill, editedYesterday);
    expect(mocks.ops).toHaveLength(2);
    const setDayOp = mocks.ops.find(op => op.type === 'set');
    const delDayOp = mocks.ops.find(op => op.type === 'update');
    expect(setDayOp?.path).toBe('users/u-1/habitSteps/g-1');
    expect(setDayOp?.options).toEqual({ merge: true });
    expect(setDayOp?.data).toEqual({
      goalId: 'g-1',
      steps: { '2026-12-23': 0.75 },
      updatedAt: '2026-12-24T11:05:00.000Z',
    });
    expect(delDayOp?.path).toBe('users/u-1/habitSteps/g-1');
    expect(delDayOp?.data).toEqual({
      'steps.2026-12-22': mocks.deleteFieldToken,
      updatedAt: '2026-12-24T11:05:00.000Z',
    });

    // Deleting the entire goal's step map deletes the habitSteps doc
    mocks.ops.length = 0;
    const removedGoal: AppData = {
      ...editedYesterday,
      updatedAt: '2026-12-24T11:10:00.000Z',
      dailyHabitSteps: {},
    };
    await commitV4DeltaToFirestore('u-1', editedYesterday, removedGoal);
    expect(mocks.ops).toHaveLength(1);
    expect(mocks.ops[0].type).toBe('delete');
    expect(mocks.ops[0].path).toBe('users/u-1/habitSteps/g-1');

    // Legacy v3 payload and v3->v4 round-trip preserve both fields
    const payload = prepareFirestorePayload(withBackfill, 3);
    expect(payload.dailyHabitSteps).toEqual(withBackfill.dailyHabitSteps);
    expect(payload.dailyHabitStepsBackfilledAt).toBe('2026-12-24T11:00:00.000Z');
    const bundle = buildV4DocumentsFromV3(withBackfill);
    expect(bundle.meta.dailyHabitStepsBackfilledAt).toBe('2026-12-24T11:00:00.000Z');
    expect(bundle.habitSteps).toEqual([
      {
        goalId: 'g-1',
        steps: { '2026-12-22': 0.5, '2026-12-23': 1 },
        updatedAt: '2026-12-24T11:00:00.000Z',
      },
    ]);
    const rebuilt = reconstructV3FromV4(bundle);
    expect(rebuilt.dailyHabitSteps).toEqual(withBackfill.dailyHabitSteps);
    expect(rebuilt.dailyHabitStepsBackfilledAt).toBe('2026-12-24T11:00:00.000Z');
  });

  it('deletes habitSteps doc for empty day map, orders backfill marker after step ops, and stays idempotent', async () => {
    const prev = baseWorkspace();
    const withSteps: AppData = {
      ...prev,
      updatedAt: '2026-12-24T12:00:00.000Z',
      dailyHabitStepsBackfilledAt: '2026-12-24T12:00:00.000Z',
      dailyHabitSteps: {
        'g-1': { '2026-12-22': 0.5 },
        'g-2': { '2026-12-23': 1 },
      },
    };

    await commitV4DeltaToFirestore('u-1', prev, withSteps);
    const metaIndex = mocks.ops.findIndex(op => op.path === 'users/u-1');
    const stepIndices = mocks.ops
      .map((op, idx) => (op.path.startsWith('users/u-1/habitSteps/') ? idx : -1))
      .filter(idx => idx >= 0);
    expect(stepIndices).toHaveLength(2);
    expect(metaIndex).toBeGreaterThan(Math.max(...stepIndices));

    // Repeating the same state produces zero ops (idempotent)
    mocks.ops.length = 0;
    const noopResult = await commitV4DeltaToFirestore('u-1', withSteps, withSteps);
    expect(noopResult.opsCount).toBe(0);
    expect(mocks.ops).toHaveLength(0);

    // An explicit empty object map deletes the habitSteps doc instead of leaving an empty doc
    mocks.ops.length = 0;
    const emptied: AppData = {
      ...withSteps,
      updatedAt: '2026-12-24T12:05:00.000Z',
      dailyHabitSteps: {
        'g-1': {},
        'g-2': { '2026-12-23': 1 },
      },
    };
    const deleteResult = await commitV4DeltaToFirestore('u-1', withSteps, emptied);
    expect(deleteResult.opsCount).toBe(1);
    expect(mocks.ops[0]).toMatchObject({
      type: 'delete',
      path: 'users/u-1/habitSteps/g-1',
    });
  });
});
