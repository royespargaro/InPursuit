import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT_KEY_PREFIX,
  applySelectedActiveProjects,
  buildBackupEnvelope,
  classifyRemoteSnapshot,
  clearAccountStorage,
  computeWorkspaceHash,
  consumeLoadWarning,
  createDefaultData,
  hasMeaningfulWorkspaceData,
  importData,
  inspectBackupText,
  loadAccountData,
  loadData,
  mergeWorkspaceData,
  mergeWorkspaceDataDetailed,
  preserveHistoricalStepsOnRestore,
  sanitizeAppData,
  saveAccountData,
  saveData,
  saveSyncBase,
  saveSyncMeta,
  SYNC_BASE_PREFIX,
  SYNC_META_PREFIX,
  threeWayMergeWorkspace,
  threeWayMergeWorkspaceDetailed,
} from '../services/appStore';
import type { AppData } from '../types';

const STORAGE_KEY = 'habitloop.execution.v2';
const LEGACY_KEY = 'habitmatrix.v1';
const validV3: AppData = {
  schemaVersion: 3,
  lifeAreas: [],
  goals: [],
  projects: [],
  tasks: [],
  habits: [],
  habitLogs: [],
  dailyPlans: [],
  dailyReviews: [],
};

let store: Record<string, string> = {};

beforeEach(() => {
  store = {};
  consumeLoadWarning();
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('app store schema migration & backup integrity', () => {
  it('upgrades v2 data while preserving goals and adding life areas', () => {
    const legacyData = {
      schemaVersion: 2,
      goals: [{
        id: 'goal-1',
        title: 'Finish degree applications',
        outcome: 'Submit the required applications',
        targetDate: '2027-01-15',
        status: 'active',
        createdAt: '2026-11-08T00:00:00.000Z',
      }],
      projects: [],
      tasks: [],
      habits: [],
      habitLogs: [],
      dailyPlans: [],
      dailyReviews: [],
    };
    store[STORAGE_KEY] = JSON.stringify(legacyData);

    const data = loadData();

    expect(data.schemaVersion).toBe(3);
    expect(data.lifeAreas.map(area => area.name)).toEqual(['Career', 'Business', 'Education', 'Wealth', 'Health']);
    expect(data.goals[0]).toMatchObject({ id: 'goal-1', title: 'Finish degree applications', lifeAreaId: null });
  });

  it('falls back to defaults when a nested v3 record is malformed', () => {
    const invalidData = { ...validV3, goals: [{ id: 'goal-without-required-fields' }] };
    store[STORAGE_KEY] = JSON.stringify(invalidData);

    const data = loadData();

    expect(data.goals).toEqual([]);
    expect(data.lifeAreas).toEqual([]);
  });

  it('rejects imported backups containing malformed task records', async () => {
    const invalidData = { ...validV3, tasks: [{ id: 'task-without-required-fields' }] };
    const file = { text: async () => JSON.stringify(invalidData) } as File;

    await expect(importData(file)).rejects.toThrow('valid InPursuit backup');
  });

  it('rejects malformed JSON backup files with a parse error', async () => {
    const file = { text: async () => '{not json' } as File;

    await expect(importData(file)).rejects.toThrow('This backup is not valid JSON.');
  });

  it('preserves invalid or newer-schema data before falling back', () => {
    const futureData = { ...validV3, schemaVersion: 4 };
    const raw = JSON.stringify(futureData);
    store[STORAGE_KEY] = raw;

    const data = loadData();

    expect(data.schemaVersion).toBe(3);
    expect(localStorage.setItem).toHaveBeenCalledWith(`${STORAGE_KEY}.recovery`, raw);
    expect(consumeLoadWarning()).toContain('recovery copy was preserved');
  });

  it('starts with empty habits when the legacy record contains no valid habits', () => {
    store[LEGACY_KEY] = JSON.stringify({ habits: null, checks: {} });

    const data = loadData();

    expect(data.habits).toEqual([]);
    expect(data.habitLogs).toEqual([]);
  });

  it('ignores impossible calendar days during legacy migration', () => {
    const legacyData = {
      habits: [{ id: 'h1', name: 'Read' }],
      checks: { h1: { '2026-2': [28, 31] } },
    };
    store[LEGACY_KEY] = JSON.stringify(legacyData);

    const data = loadData();

    expect(data.habitLogs.map(log => log.date)).toEqual(['2026-02-28']);
  });

  it('builds and validates versioned backup envelopes with summary metadata', () => {
    const sample = createDefaultData();
    sample.lifeAreas.push({
      id: 'area-1',
      name: 'Education',
      description: 'Learning and research',
      createdAt: '2026-11-10T00:00:00.000Z',
    });
    sample.goals.push({
      id: 'g1',
      lifeAreaId: sample.lifeAreas[0].id,
      title: 'Publish research',
      outcome: 'Submit final paper',
      targetDate: '2027-03-01',
      status: 'active',
      createdAt: '2026-11-10T00:00:00.000Z',
    });

    const envelope = buildBackupEnvelope(sample);
    expect(envelope.format).toBe('inpursuit-backup');
    expect(envelope.backupVersion).toBe(1);

    const inspected = inspectBackupText(JSON.stringify(envelope));
    expect(inspected.backupVersion).toBe(1);
    expect(inspected.summary.goals).toBe(1);
    expect(inspected.data.goals[0].title).toBe('Publish research');
  });

  it('rejects backups from newer incompatible backupVersion or schemaVersion', () => {
    const newerBackup = {
      format: 'inpursuit-backup',
      backupVersion: 9,
      exportedAt: '2026-11-12T00:00:00.000Z',
      data: validV3,
    };
    expect(() => inspectBackupText(JSON.stringify(newerBackup))).toThrow('newer than this version');

    const newerSchema = {
      format: 'inpursuit-backup',
      backupVersion: 1,
      exportedAt: '2026-11-12T00:00:00.000Z',
      data: { ...validV3, schemaVersion: 8 },
    };
    expect(() => inspectBackupText(JSON.stringify(newerSchema))).toThrow('workspace schema v8');
  });

  it('sanitizes orphaned references and duplicate logs/plans cleanly', () => {
    const dirty: AppData = {
      schemaVersion: 3,
      lifeAreas: [{ id: 'a1', name: 'Health', description: '', createdAt: '' }],
      goals: [
        { id: 'g1', lifeAreaId: 'missing-area', title: 'Run 10k', outcome: '', targetDate: '', status: 'active', createdAt: '' },
        { id: 'g1', lifeAreaId: 'a1', title: 'Duplicate ID', outcome: '', targetDate: '', status: 'active', createdAt: '' },
      ],
      projects: [
        { id: 'p1', goalId: 'missing-goal', title: 'Prep', description: '', dueDate: '', status: 'active', createdAt: '' },
      ],
      tasks: [
        { id: 't1', projectId: 'missing-project', title: 'Buy shoes', dueDate: '2026-11-12', priority: 'high', status: 'todo', createdAt: '', completedAt: null },
      ],
      habits: [
        { id: 'h1', name: 'Stretch', frequency: 'daily', active: true, createdAt: '' },
      ],
      habitLogs: [
        { id: 'l1', habitId: 'h1', date: '2026-11-12', status: 'done' },
        { id: 'l2', habitId: 'h1', date: '2026-11-12', status: 'skipped' },
        { id: 'l3', habitId: 'deleted-habit', date: '2026-11-12', status: 'done' },
      ],
      dailyPlans: [
        { date: '2026-11-12', priorityTaskIds: ['t1', 'missing-task', 't1'] },
      ],
      dailyReviews: [
        { date: '2026-11-12', wins: '', blockers: '', notes: '', energy: 9 },
        { date: '2026-11-12', wins: 'Stretched', blockers: '', notes: 'Keep going', energy: 4 },
      ],
    };

    const clean = sanitizeAppData(dirty);
    expect(clean.goals).toHaveLength(1);
    expect(clean.goals[0].lifeAreaId).toBeNull();
    expect(clean.projects[0].goalId).toBeNull();
    expect(clean.tasks[0].projectId).toBeNull();
    expect(clean.habitLogs).toHaveLength(1);
    expect(clean.habitLogs[0].status).toBe('done');
    expect(clean.dailyPlans[0].priorityTaskIds).toEqual(['t1']);
    expect(clean.dailyReviews).toHaveLength(1);
    expect(clean.dailyReviews[0].wins).toBe('Stretched');
  });

  it('isolates account-scoped storage per UID and separates it from guest storage', () => {
    const guest = createDefaultData();
    saveData(guest);

    const userA = { ...validV3, goals: [{ id: 'ga', lifeAreaId: null, title: 'User A Goal', outcome: '', targetDate: '', status: 'active' as const, createdAt: '' }] };
    const userB = { ...validV3, goals: [{ id: 'gb', lifeAreaId: null, title: 'User B Goal', outcome: '', targetDate: '', status: 'active' as const, createdAt: '' }] };

    saveAccountData('uid-a', userA);
    saveAccountData('uid-b', userB);

    expect(loadAccountData('uid-a')?.goals[0].title).toBe('User A Goal');
    expect(loadAccountData('uid-b')?.goals[0].title).toBe('User B Goal');
    expect(loadData().goals).toEqual([]);
  });

  it('merges local guest workspace and cloud workspace without duplicating matching entities', () => {
    const cloud: AppData = {
      ...validV3,
      lifeAreas: [{ id: 'ca1', name: 'Health', description: '', createdAt: '' }],
      goals: [{ id: 'cg1', lifeAreaId: 'ca1', title: 'Run 5k', outcome: '', targetDate: '', status: 'active', createdAt: '' }],
      habits: [{ id: 'ch1', name: 'Deep work', frequency: 'daily', active: true, createdAt: '' }],
    };
    const local: AppData = {
      ...validV3,
      lifeAreas: [
        { id: 'la1', name: 'Health', description: '', createdAt: '' },
        { id: 'la2', name: 'Wealth', description: '', createdAt: '' },
      ],
      goals: [
        { id: 'lg1', lifeAreaId: 'la1', title: 'run 5k', outcome: '', targetDate: '', status: 'active', createdAt: '' },
        { id: 'lg2', lifeAreaId: 'la2', title: 'Save emergency fund', outcome: '6 months runway', targetDate: '', status: 'active', createdAt: '' },
      ],
      projects: [{ id: 'lp1', goalId: 'lg2', title: 'Automate savings', description: '', dueDate: '', status: 'active', createdAt: '' }],
      habits: [{ id: 'lh1', name: 'Deep work', frequency: 'daily', active: true, createdAt: '' }],
    };

    const merged = mergeWorkspaceData(cloud, local);
    expect(merged.lifeAreas.map(a => a.name)).toEqual(['Health', 'Wealth']);
    expect(merged.goals.map(g => g.title)).toEqual(['Run 5k', 'Save emergency fund']);
    expect(merged.projects).toHaveLength(1);
    expect(merged.projects[0].goalId).toBe('lg2');
    expect(merged.habits).toHaveLength(1);
  });

  it('clamps oversized text fields in sanitizeAppData to keep cloud documents compact', () => {
    const oversized: AppData = {
      ...validV3,
      goals: [
        {
          id: 'g1',
          lifeAreaId: null,
          title: 'x'.repeat(500),
          outcome: 'y'.repeat(3000),
          targetDate: '2027-01-01',
          status: 'active',
          createdAt: '2026-11-12T00:00:00.000Z',
        },
      ],
      dailyReviews: [
        {
          date: '2026-11-12',
          wins: 'w'.repeat(5000),
          blockers: 'b'.repeat(5000),
          notes: 'n'.repeat(5000),
          energy: 4,
        },
      ],
    };

    const clean = sanitizeAppData(oversized);
    expect(clean.goals[0].title).toHaveLength(240);
    expect(clean.goals[0].outcome).toHaveLength(2000);
    expect(clean.dailyReviews[0].wins).toHaveLength(4000);
    expect(clean.dailyReviews[0].blockers).toHaveLength(4000);
    expect(clean.dailyReviews[0].notes).toHaveLength(4000);
  });

  it('starts new workspaces completely empty with no default life areas or starter habits', () => {
    const defaults = createDefaultData();
    expect(defaults.lifeAreas).toEqual([]);
    expect(defaults.habits).toEqual([]);
    expect(defaults.goals).toEqual([]);
    expect(defaults.projects).toEqual([]);
    expect(defaults.tasks).toEqual([]);
    expect(hasMeaningfulWorkspaceData(defaults)).toBe(false);
    expect(
      hasMeaningfulWorkspaceData({
        ...defaults,
        lifeAreas: [{ id: 'a1', name: 'Health', description: '', createdAt: '2026-11-10T00:00:00.000Z' }],
      }),
    ).toBe(true);
    expect(
      hasMeaningfulWorkspaceData({
        ...defaults,
        habits: [{ id: 'h1', name: 'Wake up on time', frequency: 'daily', active: true, createdAt: '2026-11-10T00:00:00.000Z' }],
      }),
    ).toBe(true);
  });

  it('enforces MAX_ACTIVE_PROJECTS = 3 on backup inspect and workspace merge without discarding projects', () => {
    const makeProject = (id: string) => ({
      id,
      goalId: null,
      title: `Project ${id}`,
      description: '',
      dueDate: '',
      status: 'active' as const,
      createdAt: '2026-11-10T00:00:00.000Z',
    });

    const overCapBackup: AppData = {
      ...validV3,
      projects: [makeProject('p1'), makeProject('p2'), makeProject('p3'), makeProject('p4'), makeProject('p5')],
    };
    const inspected = inspectBackupText(JSON.stringify(overCapBackup));
    expect(inspected.archivedExcessProjects).toBe(2);
    expect(inspected.data.projects.filter(p => p.status === 'active')).toHaveLength(3);
    expect(inspected.data.projects.filter(p => p.status === 'archived')).toHaveLength(2);

    const cloud: AppData = { ...validV3, projects: [makeProject('c1'), makeProject('c2')] };
    const local: AppData = { ...validV3, projects: [makeProject('l1'), makeProject('l2')] };
    const merged = mergeWorkspaceData(cloud, local);
    expect(merged.projects).toHaveLength(4);
    expect(merged.projects.filter(p => p.status === 'active')).toHaveLength(3);
  });

  it('performs lossless three-way merge preserving concurrent additions and edits', () => {
    const base: AppData = {
      ...validV3,
      goals: [{ id: 'g1', lifeAreaId: null, title: 'Shared Goal', outcome: '', targetDate: '', status: 'active', createdAt: '2026-11-01' }],
      tasks: [{ id: 't1', projectId: null, title: 'Old title', dueDate: '2026-11-12', priority: 'medium', status: 'todo', createdAt: '2026-11-01', completedAt: null }],
    };
    const local: AppData = {
      ...base,
      tasks: [
        { ...base.tasks[0], title: 'Updated offline' },
        { id: 't-local', projectId: null, title: 'Offline task', dueDate: '2026-11-12', priority: 'high', status: 'todo', createdAt: '2026-11-12', completedAt: null },
      ],
    };
    const remote: AppData = {
      ...base,
      goals: [
        ...base.goals,
        { id: 'g-remote', lifeAreaId: null, title: 'Remote Goal', outcome: '', targetDate: '', status: 'active', createdAt: '2026-11-12' },
      ],
    };

    const merged = threeWayMergeWorkspace(base, local, remote, true);
    expect(merged.goals.map(g => g.title)).toEqual(['Shared Goal', 'Remote Goal']);
    expect(merged.tasks.map(t => t.title)).toEqual(['Updated offline', 'Offline task']);
  });

  it('computes content hash ignoring updatedAt and syncVersion and wipes account storage cleanly', () => {
    const d1: AppData = { ...validV3, updatedAt: '2026-11-10T00:00:00.000Z', syncVersion: 1 };
    const d2: AppData = { ...validV3, updatedAt: '2026-11-12T12:00:00.000Z', syncVersion: 9 };
    expect(computeWorkspaceHash(d1)).toBe(computeWorkspaceHash(d2));

    saveAccountData('uid-x', d1);
    saveSyncBase('uid-x', d1);
    saveSyncMeta('uid-x', { pendingSync: false, lastSyncedAt: '2026-11-10T00:00:00.000Z' });
    clearAccountStorage('uid-x');

    expect(store[`${ACCOUNT_KEY_PREFIX}uid-x`]).toBeUndefined();
    expect(store[`${SYNC_BASE_PREFIX}uid-x`]).toBeUndefined();
    expect(store[`${SYNC_META_PREFIX}uid-x`]).toBeUndefined();
  });

  it('preserves conflicting same-date DailyReview entries and differing same-title goals during merge', () => {
    const cloud: AppData = {
      ...validV3,
      goals: [{ id: 'cg1', lifeAreaId: null, title: 'Ship MVP', outcome: 'Cloud outcome', targetDate: '2026-12-01', status: 'active', createdAt: '' }],
      dailyReviews: [{ date: '2026-11-12', wins: 'Cloud win', blockers: 'Cloud blocker', notes: '', energy: 4 }],
    };
    const local: AppData = {
      ...validV3,
      goals: [{ id: 'lg1', lifeAreaId: null, title: 'Ship MVP', outcome: 'Local outcome', targetDate: '2026-12-15', status: 'active', createdAt: '' }],
      projects: [{ id: 'lp1', goalId: 'lg1', title: 'Local project', description: '', dueDate: '', status: 'active', createdAt: '' }],
      dailyReviews: [{ date: '2026-11-12', wins: 'Local win', blockers: '', notes: 'Local note', energy: 2 }],
    };

    const detailed = mergeWorkspaceDataDetailed(cloud, local);
    expect(detailed.data.goals.map(g => g.title)).toEqual(['Ship MVP', 'Ship MVP (Local)']);
    expect(detailed.data.projects[0].goalId).toBe('lg1');
    expect(detailed.data.dailyReviews).toHaveLength(1);
    expect(detailed.data.dailyReviews[0].wins).toContain('Cloud win');
    expect(detailed.data.dailyReviews[0].wins).toContain('Local win');
    expect(detailed.data.dailyReviews[0].blockers).toBe('Cloud blocker');
    expect(detailed.data.dailyReviews[0].notes).toBe('Local note');
  });

  it('surfaces active-project limit excess in threeWayMergeWorkspaceDetailed and honors explicit user selection', () => {
    const makeProj = (id: string) => ({
      id,
      goalId: null,
      title: `Proj ${id}`,
      description: '',
      dueDate: '',
      status: 'active' as const,
      createdAt: '2026-11-10T00:00:00.000Z',
    });
    const base: AppData = { ...validV3, projects: [makeProj('p1')] };
    const local: AppData = { ...validV3, projects: [makeProj('p1'), makeProj('p2'), makeProj('p3')] };
    const remote: AppData = { ...validV3, projects: [makeProj('p1'), makeProj('p4')] };

    const detailed = threeWayMergeWorkspaceDetailed(base, local, remote, true);
    expect(detailed.exceedsProjectLimit).toBe(true);
    expect(detailed.activeProjects.map(p => p.id).sort()).toEqual(['p1', 'p2', 'p3', 'p4']);

    const chosen = applySelectedActiveProjects(detailed.uncappedProjects, ['p2', 'p3', 'p4']);
    expect(chosen.projects.filter(p => p.status === 'active').map(p => p.id).sort()).toEqual(['p2', 'p3', 'p4']);
    expect(chosen.projects.find(p => p.id === 'p1')?.status).toBe('archived');
  });

  it('rekeys colliding IDs on differing backup records instead of dropping them silently', () => {
    const backupWithCollision: AppData = {
      ...validV3,
      goals: [
        { id: 'dup-1', lifeAreaId: null, title: 'Goal Alpha', outcome: '', targetDate: '', status: 'active', createdAt: '' },
        { id: 'dup-1', lifeAreaId: null, title: 'Goal Beta', outcome: '', targetDate: '', status: 'active', createdAt: '' },
      ],
    };

    const inspected = inspectBackupText(JSON.stringify(backupWithCollision));
    expect(inspected.rekeyedDuplicateIds).toBe(1);
    expect(inspected.data.goals.map(g => g.title)).toEqual(['Goal Alpha', 'Goal Beta']);
    expect(new Set(inspected.data.goals.map(g => g.id)).size).toBe(2);
  });

  it('classifies v3, incompatible v4, and invalid remote snapshots distinctly', () => {
    expect(classifyRemoteSnapshot({ ...validV3, syncVersion: 3 })).toMatchObject({
      kind: 'valid-v3',
      syncVersion: 3,
    });
    expect(
      classifyRemoteSnapshot({
        schemaVersion: 4,
        migrationStatus: 'completed',
        migratedFromSchema: 3,
        updatedAt: '2026-11-14T00:00:00.000Z',
      }),
    ).toMatchObject({
      kind: 'incompatible-v4',
      schemaVersion: 4,
    });
    expect(classifyRemoteSnapshot({ schemaVersion: 3, goals: 'broken' })).toEqual({ kind: 'invalid' });
  });

  it('aligns personalOS list caps in sanitizeAppData with firestore.rules bounds', () => {
    const principles = Array.from({ length: 260 }, (_, i) => ({
      id: `p-${i}`,
      title: `Principle ${i}`,
      statement: '',
      reason: '',
      behaviors: '',
      contradictions: '',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    }));
    const decisions = Array.from({ length: 460 }, (_, i) => ({
      id: `d-${i}`,
      title: `Decision ${i}`,
      context: '',
      options: '',
      choice: '',
      assumptions: '',
      prediction: '',
      reviewAt: '',
      outcome: '',
      createdAt: '2026-11-01T00:00:00.000Z',
    }));
    const claims = Array.from({ length: 460 }, (_, i) => ({
      id: `c-${i}`,
      claim: `Claim ${i}`,
      domain: 'General',
      source: 'Self-reported',
      evidence: '',
      confidence: 50,
      status: 'provisional' as const,
      createdAt: '2026-11-01T00:00:00.000Z',
    }));
    const reflections = Array.from({ length: 650 }, (_, i) => ({
      id: `r-${i}`,
      date: '2026-11-01',
      prompt: 'Prompt',
      answer: `Answer ${i}`,
      interpretation: '',
      interpretationStatus: 'hypothesis' as const,
      createdAt: '2026-11-01T00:00:00.000Z',
    }));

    const cleaned = sanitizeAppData({
      ...validV3,
      personalOS: {
        principles,
        decisions,
        claims,
        reflections,
        capacity: { dailyMinutes: 360, focusMinutes: 90, taskEstimates: {} },
      },
    });

    expect(cleaned.personalOS?.principles).toHaveLength(200);
    expect(cleaned.personalOS?.decisions).toHaveLength(400);
    expect(cleaned.personalOS?.claims).toHaveLength(400);
    expect(cleaned.personalOS?.reflections).toHaveLength(650);
  });

  it('preserves and sanitizes dailyHabitSteps and dailyHabitStepsBackfilledAt across backup export/restore and merges', () => {
    const base = createDefaultData();
    const withSteps: AppData = {
      ...base,
      goals: [
        {
          id: 'g1',
          lifeAreaId: null,
          title: 'Build consistency',
          outcome: 'Show up daily',
          targetDate: '2027-02-01',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      dailyHabitStepsBackfilledAt: '2026-12-24T08:00:00.000Z',
      dailyHabitSteps: {
        g1: {
          '2026-12-20': 1.5, // should clamp to 1
          '2026-12-21': -0.4, // should clamp to 0
          '2026-12-22': 0.5,
          'bad-date': 0.5, // should be dropped
        },
      },
    };

    const envelope = buildBackupEnvelope(withSteps);
    const inspected = inspectBackupText(JSON.stringify(envelope));
    expect(inspected.data.dailyHabitStepsBackfilledAt).toBe('2026-12-24T08:00:00.000Z');
    expect(inspected.data.dailyHabitSteps).toEqual({
      g1: {
        '2026-12-20': 1,
        '2026-12-21': 0,
        '2026-12-22': 0.5,
      },
    });

    const merged = mergeWorkspaceDataDetailed(
      inspected.data,
      {
        ...base,
        goals: withSteps.goals,
        dailyHabitStepsBackfilledAt: '2026-12-23T08:00:00.000Z',
        dailyHabitSteps: {
          g1: {
            '2026-12-23': 0.75,
          },
        },
      },
    );
    expect(merged.data.dailyHabitStepsBackfilledAt).toBe('2026-12-23T08:00:00.000Z');
    expect(merged.data.dailyHabitSteps?.g1).toEqual({
      '2026-12-20': 1,
      '2026-12-21': 0,
      '2026-12-22': 0.5,
      '2026-12-23': 0.75,
    });
  });

  it('preserves valid locked dailyHabitSteps when restoring an older or incomplete backup', () => {
    const goal = {
      id: 'g1',
      lifeAreaId: null,
      title: 'Build consistency',
      outcome: 'Show up daily',
      targetDate: '2027-02-01',
      status: 'active' as const,
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const current: AppData = {
      ...createDefaultData(),
      goals: [goal],
      dailyHabitStepsBackfilledAt: '2026-12-24T08:00:00.000Z',
      dailyHabitSteps: {
        g1: { '2026-12-20': 1, '2026-12-21': 0.5 },
        'g-removed': { '2026-12-20': 1 },
      },
    };

    // Legacy backup without dailyHabitSteps at all
    const legacyBackup: AppData = {
      ...createDefaultData(),
      goals: [goal],
    };
    const restoredFromLegacy = preserveHistoricalStepsOnRestore(current, legacyBackup);
    expect(restoredFromLegacy.dailyHabitSteps).toEqual({
      g1: { '2026-12-20': 1, '2026-12-21': 0.5 },
    });
    expect(restoredFromLegacy.dailyHabitStepsBackfilledAt).toBe('2026-12-24T08:00:00.000Z');

    // Partial backup with newer day value preserves older locked day while honoring backup value
    const partialBackup: AppData = {
      ...createDefaultData(),
      goals: [goal],
      dailyHabitStepsBackfilledAt: '2026-12-22T08:00:00.000Z',
      dailyHabitSteps: {
        g1: { '2026-12-21': 0.75, '2026-12-22': 1 },
      },
    };
    const restoredFromPartial = preserveHistoricalStepsOnRestore(current, partialBackup);
    expect(restoredFromPartial.dailyHabitSteps?.g1).toEqual({
      '2026-12-20': 1,
      '2026-12-21': 0.75,
      '2026-12-22': 1,
    });
    expect(restoredFromPartial.dailyHabitStepsBackfilledAt).toBe('2026-12-22T08:00:00.000Z');
  });

  it('merges concurrent offline day updates across devices, cleans tombstoned goals, and keeps earliest backfill marker', () => {
    const g1 = {
      id: 'g1',
      lifeAreaId: null,
      title: 'Surviving goal',
      outcome: '',
      targetDate: '',
      status: 'active' as const,
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const gDeleted = {
      id: 'g-del',
      lifeAreaId: null,
      title: 'Deleted goal',
      outcome: '',
      targetDate: '',
      status: 'active' as const,
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const base: AppData = {
      ...createDefaultData(),
      goals: [g1, gDeleted],
      dailyHabitStepsBackfilledAt: '2026-12-24T12:00:00.000Z',
      dailyHabitSteps: {
        g1: { '2026-12-20': 1 },
        'g-del': { '2026-12-20': 0.5 },
      },
    };
    // Device A locks 2026-12-21 and deletes g-del via tombstone
    const local: AppData = {
      ...base,
      goals: [g1],
      tombstones: { goals: { 'g-del': '2026-12-24T13:00:00.000Z' } },
      dailyHabitStepsBackfilledAt: '2026-12-23T08:00:00.000Z',
      dailyHabitSteps: {
        g1: { '2026-12-20': 1, '2026-12-21': 0.5 },
      },
    };
    // Device B locks 2026-12-22 on g1 and had a pending update on g-del
    const remote: AppData = {
      ...base,
      goals: [g1, gDeleted],
      dailyHabitStepsBackfilledAt: '2026-12-25T08:00:00.000Z',
      dailyHabitSteps: {
        g1: { '2026-12-20': 1, '2026-12-22': 1 },
        'g-del': { '2026-12-20': 0.5, '2026-12-21': 1 },
      },
    };

    const merged = threeWayMergeWorkspaceDetailed(base, local, remote, true);
    expect(merged.data.goals.map(g => g.id)).toEqual(['g1']);
    expect(merged.data.dailyHabitSteps?.g1).toEqual({
      '2026-12-20': 1,
      '2026-12-21': 0.5,
      '2026-12-22': 1,
    });
    expect(merged.data.dailyHabitSteps?.['g-del']).toBeUndefined();
    expect(merged.data.dailyHabitStepsBackfilledAt).toBe('2026-12-23T08:00:00.000Z');
  });

  it('merges day maps instead of overwriting when colliding local goal IDs remap to the same cloud goal', () => {
    const cloudGoal = {
      id: 'cg1',
      lifeAreaId: null,
      title: 'Run 5k',
      outcome: '',
      targetDate: '',
      status: 'active' as const,
      createdAt: '2026-12-01T00:00:00.000Z',
    };
    const cloud: AppData = {
      ...createDefaultData(),
      goals: [cloudGoal],
      dailyHabitStepsBackfilledAt: '2026-12-24T10:00:00.000Z',
      dailyHabitSteps: {
        cg1: { '2026-12-20': 1 },
      },
    };
    const local: AppData = {
      ...createDefaultData(),
      goals: [
        { ...cloudGoal, id: 'lg1', title: 'run 5k' },
        { ...cloudGoal, id: 'cg1', title: 'Run 5k' },
      ],
      dailyHabitStepsBackfilledAt: '2026-12-22T10:00:00.000Z',
      dailyHabitSteps: {
        lg1: { '2026-12-21': 0.5 },
        cg1: { '2026-12-22': 1 },
      },
    };

    const merged = mergeWorkspaceDataDetailed(cloud, local);
    expect(merged.data.dailyHabitSteps?.cg1).toEqual({
      '2026-12-20': 1,
      '2026-12-21': 0.5,
      '2026-12-22': 1,
    });
    expect(merged.data.dailyHabitStepsBackfilledAt).toBe('2026-12-22T10:00:00.000Z');

    // Follow-up backup restore then merge preserves valid locked records
    const restored = preserveHistoricalStepsOnRestore(merged.data, {
      ...createDefaultData(),
      goals: [cloudGoal],
      dailyHabitSteps: { cg1: { '2026-12-23': 0.75 } },
    });
    expect(restored.dailyHabitSteps?.cg1).toEqual({
      '2026-12-20': 1,
      '2026-12-21': 0.5,
      '2026-12-22': 1,
      '2026-12-23': 0.75,
    });
  });
});

