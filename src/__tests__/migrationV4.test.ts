import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import {
  buildV4DocumentsFromV3,
  loadV4BundleFromFirestore,
  migrateWorkspaceV3ToV4,
  reconstructV3FromV4,
} from '../services/migrationV4';
import type { AppData } from '../types';

const mocks = vi.hoisted(() => {
  const setCalls: Array<{ path: string; data: unknown; options?: unknown }> = [];
  const commitFn = vi.fn(async () => {});
  const getDocFn = vi.fn();
  const getDocsFn = vi.fn();
  return { setCalls, commitFn, getDocFn, getDocsFn };
});

vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  collection: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  getDoc: (ref: { path: string }) => mocks.getDocFn(ref),
  getDocs: (ref: { path: string }) => mocks.getDocsFn(ref),
  writeBatch: () => ({
    set: (ref: { path: string }, data: unknown, options?: unknown) => {
      mocks.setCalls.push({ path: ref.path, data, options });
    },
    commit: mocks.commitFn,
  }),
}));

function hasUndefinedDeep(value: unknown): boolean {
  if (value === undefined) return true;
  if (Array.isArray(value)) return value.some(hasUndefinedDeep);
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(hasUndefinedDeep);
  }
  return false;
}

const sampleV3Workspace: AppData = {
  schemaVersion: 3,
  updatedAt: '2026-11-14T08:00:00.000Z',
  lifeAreas: [
    { id: 'la-1', name: 'Career', description: 'Ship meaningful work', createdAt: '2026-10-01T00:00:00.000Z' },
    { id: 'la-2', name: 'Health', description: 'Energy & sleep', createdAt: '2026-10-01T00:00:00.000Z' },
  ],
  goals: [
    {
      id: 'g-1',
      lifeAreaId: 'la-1',
      title: 'Launch v1 MVP',
      outcome: '1000 reliable sessions',
      targetDate: '2026-12-31',
      status: 'active',
      createdAt: '2026-10-02T00:00:00.000Z',
    },
  ],
  projects: [
    {
      id: 'p-1',
      goalId: 'g-1',
      title: 'Stabilize sync engine',
      description: 'Subcollection migration design',
      dueDate: '',
      status: 'active',
      createdAt: '2026-10-03T00:00:00.000Z',
    },
  ],
  tasks: [
    {
      id: 't-1',
      projectId: 'p-1',
      title: 'Verify migration roundtrip',
      dueDate: '2026-11-14',
      priority: 'high',
      status: 'done',
      createdAt: '2026-11-10T00:00:00.000Z',
      completedAt: '2026-11-14T07:45:00.000Z',
    },
  ],
  habits: [
    { id: 'h-1', name: 'Deep work 90m', frequency: 'weekdays', active: true, createdAt: '2026-10-01T00:00:00.000Z' },
  ],
  habitLogs: [
    { id: 'hl-1', habitId: 'h-1', date: '2026-10-30', status: 'done' },
    { id: 'hl-2', habitId: 'h-1', date: '2026-11-02', status: 'done' },
    { id: 'hl-3', habitId: 'h-1', date: '2026-11-03', status: 'skipped' },
  ],
  dailyPlans: [
    { date: '2026-11-14', priorityTaskIds: ['t-1'] },
  ],
  dailyReviews: [
    { date: '2026-11-13', wins: 'Closed sync bugs', blockers: 'None', notes: 'Add tests', energy: 4 },
  ],
};

describe('v3 -> v4 normalized subcollection migration & rollback', () => {
  it('deterministically splits a copied v3 dataset into bounded v4 subcollection documents and monthly habit log buckets', () => {
    const bundle = buildV4DocumentsFromV3(sampleV3Workspace);

    expect(bundle.meta).toEqual({
      schemaVersion: 4,
      migrationStatus: 'completed',
      migratedFromSchema: 3,
      updatedAt: '2026-11-14T08:00:00.000Z',
    });
    expect(bundle.lifeAreas).toHaveLength(2);
    expect(bundle.goals).toHaveLength(1);
    expect(bundle.projects).toHaveLength(1);
    expect(bundle.tasks).toHaveLength(1);
    expect(bundle.habits).toHaveLength(1);
    expect(bundle.habitLogMonths.map(m => m.month)).toEqual(['2026-10', '2026-11']);
    expect(Object.keys(bundle.habitLogMonths[1].logs)).toEqual(['h-1_2026-11-02', 'h-1_2026-11-03']);
  });

  it('is idempotent and supports lossless round-trip reconstruction back to v3 (verified rollback)', () => {
    const bundle1 = buildV4DocumentsFromV3(sampleV3Workspace);
    const bundle2 = buildV4DocumentsFromV3(sampleV3Workspace);
    expect(bundle1).toEqual(bundle2);

    const rolledBack = reconstructV3FromV4(bundle1);
    expect(rolledBack).toEqual(sampleV3Workspace);
  });

  beforeEach(() => {
    mocks.setCalls.length = 0;
    mocks.commitFn.mockClear();
    mocks.getDocFn.mockReset();
    mocks.getDocsFn.mockReset();
  });

  it('strips undefined optional fields from every v4 migration write payload', async () => {
    const withUndefined: AppData = {
      ...sampleV3Workspace,
      tasks: [
        {
          ...sampleV3Workspace.tasks[0],
          estimatedMinutes: undefined,
          importId: undefined,
          sourceQuote: undefined,
        },
      ],
      habits: [
        {
          ...sampleV3Workspace.habits[0],
          cadence: undefined,
          targetCount: undefined,
        },
      ],
    };

    mocks.getDocFn.mockResolvedValue({
      exists: () => true,
      data: () => withUndefined,
    });

    const report = await migrateWorkspaceV3ToV4({} as Firestore, 'uid-1', { dryRun: false });
    expect(report.migrated).toBe(true);
    expect(mocks.setCalls.length).toBeGreaterThan(0);

    for (const call of mocks.setCalls) {
      expect(hasUndefinedDeep(call.data)).toBe(false);
    }
  });

  it('propagates read errors for personalOS/default instead of silently dropping Personal OS data', async () => {
    mocks.getDocsFn.mockResolvedValue({ docs: [] });
    mocks.getDocFn.mockRejectedValue(new Error('permission-denied'));

    await expect(
      loadV4BundleFromFirestore({} as Firestore, 'uid-1', {
        schemaVersion: 4,
        migrationStatus: 'completed',
        updatedAt: '2026-11-14T08:00:00.000Z',
      }),
    ).rejects.toThrow('permission-denied');
  });

  it('returns personalOS as undefined cleanly when personalOS/default does not exist', async () => {
    mocks.getDocsFn.mockResolvedValue({ docs: [] });
    mocks.getDocFn.mockResolvedValue({ exists: () => false, data: () => undefined });

    const bundle = await loadV4BundleFromFirestore({} as Firestore, 'uid-1', {
      schemaVersion: 4,
      migrationStatus: 'completed',
      updatedAt: '2026-11-14T08:00:00.000Z',
    });
    expect(bundle.personalOS).toBeUndefined();
  });
});
