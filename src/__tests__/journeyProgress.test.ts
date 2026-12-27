import { describe, expect, it } from 'vitest';
import {
  backfillDailyHabitSteps,
  computeDailyGoalStep,
  computeJourneyProgress,
  isHabitLogDateEditable,
  JOURNEY_HABIT_WEIGHT,
  JOURNEY_PRE_SUMMIT_CAP,
  JOURNEY_STEP_TARGET_RATIO,
  JOURNEY_TASK_WEIGHT,
  lockFinishedHabitSteps,
  MAX_VISIBLE_SUMMITS,
  selectNextTaskForGoal,
  selectVisibleSummits,
  updateYesterdayHabitStep,
} from '../utils/journeyProgress';
import { shiftDateKey } from '../utils/habitUtils';
import type { AppData, Goal, Habit, HabitLog, Project, Task } from '../types';

const makeGoal = (overrides: Partial<Goal> = {}): Goal => ({
  id: 'g1',
  lifeAreaId: null,
  title: 'Ship v2',
  outcome: 'Launch publicly',
  targetDate: '2026-04-01',
  status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const makeProject = (id: string, goalId: string | null): Project => ({
  id,
  goalId,
  title: `Project ${id}`,
  description: '',
  dueDate: '',
  status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z',
});

const makeTask = (id: string, projectId: string, status: Task['status']): Task => ({
  id,
  projectId,
  title: `Task ${id}`,
  dueDate: '',
  priority: 'medium',
  status,
  createdAt: '2026-01-01T00:00:00.000Z',
  completedAt: status === 'done' ? '2026-01-10T00:00:00.000Z' : null,
});

describe('journeyProgress step & pace maths', () => {
  it('exports tunable constants at 50/50 split and 80% step target', () => {
    expect(JOURNEY_TASK_WEIGHT).toBe(0.5);
    expect(JOURNEY_HABIT_WEIGHT).toBe(0.5);
    expect(JOURNEY_STEP_TARGET_RATIO).toBe(0.8);
  });

  it('computes the exact 90-day example: day 45, 40% tasks, 36/72 steps -> 45% position vs 50% pace (behind)', () => {
    const start = '2026-01-01';
    const deadline = shiftDateKey(start, 90);
    const day45 = shiftDateKey(start, 45);

    const goal = makeGoal({ createdAt: `${start}T00:00:00.000Z`, targetDate: deadline });
    const projects = [makeProject('p1', 'g1')];
    const tasks = [
      makeTask('t1', 'p1', 'done'),
      makeTask('t2', 'p1', 'done'),
      makeTask('t3', 'p1', 'todo'),
      makeTask('t4', 'p1', 'todo'),
      makeTask('t5', 'p1', 'todo'),
    ];
    const habits: Habit[] = [
      { id: 'h1', name: 'Deep work', frequency: 'daily', active: true, createdAt: `${start}T00:00:00.000Z`, goalId: 'g1' },
      // Core unlinked habit must NOT affect mountain steps
      { id: 'h-core', name: 'Hydrate', frequency: 'daily', active: true, createdAt: `${start}T00:00:00.000Z`, goalId: null },
      // weekly_count habit excluded in v1 step maths
      { id: 'h-weekly', name: 'Sprint', frequency: 'daily', cadence: 'weekly_count', targetCount: 3, active: true, createdAt: `${start}T00:00:00.000Z`, goalId: 'g1' },
    ];
    const habitLogs: HabitLog[] = [
      ...Array.from({ length: 36 }, (_, i) => ({
        id: `l-${i}`,
        habitId: 'h1',
        date: shiftDateKey(start, i),
        status: 'done' as const,
      })),
      // Extra core & weekly logs that should NOT increase stepsBanked
      { id: 'core-1', habitId: 'h-core', date: day45, status: 'done' },
      { id: 'wk-1', habitId: 'h-weekly', date: day45, status: 'done' },
    ];

    const result = computeJourneyProgress(goal, projects, tasks, habits, habitLogs, day45);

    expect(result.totalDays).toBe(90);
    expect(result.daysElapsed).toBe(45);
    expect(result.stepTarget).toBe(72);
    expect(result.stepsBanked).toBeCloseTo(36, 5);
    expect(result.taskRatio).toBeCloseTo(0.4, 5);
    expect(result.habitShare).toBeCloseTo(0.5, 5);
    expect(result.position).toBeCloseTo(0.45, 5);
    expect(result.paceRatio).toBeCloseTo(0.5, 5);
    expect(result.paceStatus).toBe('behind');
    expect(result.paceDeltaPct).toBe(-5);
  });

  it('caps daily step at 1 and fractions multiple linked habits due on the same day', () => {
    const start = '2026-01-01';
    const goal = makeGoal({ createdAt: `${start}T00:00:00.000Z`, targetDate: shiftDateKey(start, 10) });
    const habits: Habit[] = [
      { id: 'h1', name: 'Read', frequency: 'daily', active: true, createdAt: `${start}T00:00:00.000Z`, goalId: 'g1' },
      { id: 'h2', name: 'Write', frequency: 'daily', active: true, createdAt: `${start}T00:00:00.000Z`, goalId: 'g1' },
    ];
    const logs: HabitLog[] = [
      { id: 'l1', habitId: 'h1', date: start, status: 'done' },
    ];

    const half = computeJourneyProgress(goal, [], [], habits, logs, start);
    expect(half.todayStep).toBeCloseTo(0.5, 5);
    expect(half.stepsBanked).toBeCloseTo(0.5, 5);
    expect(half.todayLinkedDone).toBe(1);
    expect(half.todayLinkedDue).toBe(2);

    const full = computeJourneyProgress(goal, [], [], habits, [
      ...logs,
      { id: 'l2', habitId: 'h2', date: start, status: 'done' },
    ], start);
    expect(full.todayStep).toBe(1);
    expect(full.stepsBanked).toBe(1);
  });

  it('stops hiker just short of summit if tasks remain incomplete or habit-only goal is still active', () => {
    const start = '2026-01-01';
    const deadline = shiftDateKey(start, 10); // stepTarget = 8
    const day10 = shiftDateKey(start, 10);
    const goal = makeGoal({ createdAt: `${start}T00:00:00.000Z`, targetDate: deadline, status: 'active' });
    const habits: Habit[] = [
      { id: 'h1', name: 'Daily rep', frequency: 'daily', active: true, createdAt: `${start}T00:00:00.000Z`, goalId: 'g1' },
    ];
    const logs: HabitLog[] = Array.from({ length: 10 }, (_, i) => ({
      id: `l-${i}`,
      habitId: 'h1',
      date: shiftDateKey(start, i),
      status: 'done',
    }));

    // Habits-only active goal stops at JOURNEY_PRE_SUMMIT_CAP even with 10/8 steps banked
    const habitOnly = computeJourneyProgress(goal, [], [], habits, logs, day10);
    expect(habitOnly.habitShare).toBe(1);
    expect(habitOnly.position).toBe(JOURNEY_PRE_SUMMIT_CAP);

    // Marking the goal complete puts hiker at summit (1)
    const completed = computeJourneyProgress({ ...goal, status: 'completed' }, [], [], habits, logs, day10);
    expect(completed.position).toBe(1);
  });

  it('uses tasks for 100% when no linked habits exist, and hides pace marker without a deadline', () => {
    const start = '2026-01-01';
    const noDeadline = makeGoal({ createdAt: `${start}T00:00:00.000Z`, targetDate: '' });
    const projects = [makeProject('p1', 'g1')];
    const tasks = [makeTask('t1', 'p1', 'done'), makeTask('t2', 'p1', 'todo')];
    const habits: Habit[] = [
      { id: 'h1', name: 'Rep', frequency: 'daily', active: true, createdAt: `${start}T00:00:00.000Z`, goalId: 'g1' },
    ];
    const logs: HabitLog[] = [{ id: 'l1', habitId: 'h1', date: start, status: 'done' }];

    const tasksAndHabits = computeJourneyProgress(noDeadline, projects, tasks, habits, logs, start);
    expect(tasksAndHabits.paceRatio).toBeNull();
    expect(tasksAndHabits.stepTarget).toBeNull();
    expect(tasksAndHabits.stepsBanked).toBe(1);
    expect(tasksAndHabits.position).toBeCloseTo(0.5, 5);

    // Habits-only goal without deadline stays at base camp (0) with running count
    const habitsOnly = computeJourneyProgress(noDeadline, [], [], habits, logs, start);
    expect(habitsOnly.paceRatio).toBeNull();
    expect(habitsOnly.stepsBanked).toBe(1);
    expect(habitsOnly.position).toBe(0);
  });

  it('caps visible summits at 3 separately from projects and pins isMainSummit on peak 0', () => {
    expect(MAX_VISIBLE_SUMMITS).toBe(3);

    const goals: Goal[] = [
      makeGoal({ id: 'g-late', title: 'Late', targetDate: '2026-12-01' }),
      makeGoal({ id: 'g-soon', title: 'Soon', targetDate: '2026-02-01' }),
      makeGoal({ id: 'g-mid', title: 'Mid', targetDate: '2026-06-01' }),
      makeGoal({ id: 'g-pinned', title: 'Pinned', targetDate: '2026-09-01', isMainSummit: true }),
      makeGoal({ id: 'g-arch', title: 'Archived', targetDate: '2026-01-15', status: 'archived' }),
    ];

    const picked = selectVisibleSummits(goals);
    expect(picked.map(g => g.id)).toEqual(['g-pinned', 'g-soon', 'g-mid']);
  });

  it('excludes skipped habits from daily due count and adds 0 when none remain', () => {
    const day = '2026-01-10';
    const habits: Habit[] = [
      { id: 'h1', name: 'Read', frequency: 'daily', active: true, createdAt: '2026-01-01T00:00:00.000Z', goalId: 'g1' },
      { id: 'h2', name: 'Write', frequency: 'daily', active: true, createdAt: '2026-01-01T00:00:00.000Z', goalId: 'g1' },
    ];

    const oneDoneOneSkipped = computeDailyGoalStep('g1', day, habits, [
      { id: 'l1', habitId: 'h1', date: day, status: 'done' },
      { id: 'l2', habitId: 'h2', date: day, status: 'skipped' },
    ]);
    expect(oneDoneOneSkipped.dueCount).toBe(1);
    expect(oneDoneOneSkipped.doneCount).toBe(1);
    expect(oneDoneOneSkipped.step).toBe(1);

    const allSkipped = computeDailyGoalStep('g1', day, habits, [
      { id: 'l1', habitId: 'h1', date: day, status: 'skipped' },
      { id: 'l2', habitId: 'h2', date: day, status: 'skipped' },
    ]);
    expect(allSkipped.dueCount).toBe(0);
    expect(allSkipped.doneCount).toBe(0);
    expect(allSkipped.step).toBe(0);
  });

  it('locks past habit steps once, sums only locked past days plus live today, and stays immune to habit mutations', () => {
    const start = '2026-01-01';
    const day2 = '2026-01-02';
    const day3 = '2026-01-03';
    const today = '2026-01-04';
    const goal = makeGoal({ createdAt: `${start}T00:00:00.000Z`, targetDate: '2026-02-01' });
    const h1: Habit = { id: 'h1', name: 'Practice', frequency: 'daily', active: true, createdAt: `${start}T00:00:00.000Z`, goalId: 'g1' };
    const h2: Habit = { id: 'h2', name: 'Review', frequency: 'daily', active: true, createdAt: `${start}T00:00:00.000Z`, goalId: 'g1' };
    const baseData: AppData = {
      schemaVersion: 3,
      lifeAreas: [],
      goals: [goal],
      projects: [],
      tasks: [],
      habits: [h1, h2],
      habitLogs: [
        { id: 'l1', habitId: 'h1', date: start, status: 'done' },
        { id: 'l2', habitId: 'h2', date: start, status: 'skipped' }, // 1/1 -> 1
        { id: 'l3', habitId: 'h1', date: day2, status: 'done' }, // 1/2 -> 0.5
        { id: 'l4', habitId: 'h1', date: day3, status: 'skipped' },
        { id: 'l5', habitId: 'h2', date: day3, status: 'skipped' }, // 0/0 -> 0
        { id: 'l6', habitId: 'h1', date: today, status: 'done' }, // live today: 1/2 -> 0.5
      ],
      dailyPlans: [],
      dailyReviews: [],
    };

    const first = backfillDailyHabitSteps(baseData, today, '2026-01-04T08:00:00.000Z');
    expect(first.changed).toBe(true);
    expect(first.data.dailyHabitStepsBackfilledAt).toBe('2026-01-04T08:00:00.000Z');
    expect(first.data.dailyHabitSteps?.g1).toEqual({
      [start]: 1,
      [day2]: 0.5,
      [day3]: 0,
    });

    // Running backfill a second time is strictly a no-op
    const second = backfillDailyHabitSteps(first.data, today, '2026-01-04T09:00:00.000Z');
    expect(second.changed).toBe(false);
    expect(second.data.dailyHabitStepsBackfilledAt).toBe('2026-01-04T08:00:00.000Z');

    // Deleting, pausing, relinking, or rescheduling habits must NOT alter locked past steps
    const mutated = computeJourneyProgress(
      goal,
      [],
      [],
      [], // all habits deleted
      [], // all logs deleted
      today,
      first.data.dailyHabitSteps?.g1 ?? {},
    );
    expect(mutated.stepsBanked).toBeCloseTo(1.5, 5);
    expect(mutated.todayStep).toBe(0);
    expect(mutated.mode).toBe('habits_only');

    // Live today is added on top of locked past days
    const withTodayLive = computeJourneyProgress(
      goal,
      [],
      [],
      first.data.habits,
      first.data.habitLogs,
      today,
      first.data.dailyHabitSteps?.g1 ?? {},
    );
    expect(withTodayLive.todayStep).toBeCloseTo(0.5, 5);
    expect(withTodayLive.stepsBanked).toBeCloseTo(2.0, 5);

    // Pausing/relinking/rescheduling does not overwrite already-locked days when lockFinishedHabitSteps runs
    const relinked: AppData = {
      ...first.data,
      habits: [{ ...h1, active: false, goalId: null, frequency: 'weekdays', cadence: 'specific_days', days: ['mon'] }],
    };
    const relock = lockFinishedHabitSteps(relinked, today);
    expect(relock.changed).toBe(false);
    expect(relock.data.dailyHabitSteps?.g1).toEqual({
      [start]: 1,
      [day2]: 0.5,
      [day3]: 0,
    });
  });

  it('allows editing only today and yesterday and updates only yesterday step record', () => {
    const today = '2026-01-04';
    const yesterday = '2026-01-03';
    const older = '2026-01-02';
    expect(isHabitLogDateEditable(today, today)).toBe(true);
    expect(isHabitLogDateEditable(yesterday, today)).toBe(true);
    expect(isHabitLogDateEditable(older, today)).toBe(false);
    expect(isHabitLogDateEditable('2026-01-05', today)).toBe(false);

    const data: AppData = {
      schemaVersion: 3,
      lifeAreas: [],
      goals: [makeGoal({ createdAt: '2026-01-01T00:00:00.000Z', targetDate: '2026-02-01' })],
      projects: [],
      tasks: [],
      habits: [{ id: 'h1', name: 'Practice', frequency: 'daily', active: true, createdAt: '2026-01-01T00:00:00.000Z', goalId: 'g1' }],
      habitLogs: [{ id: 'l-y', habitId: 'h1', date: yesterday, status: 'done' }],
      dailyPlans: [],
      dailyReviews: [],
      dailyHabitStepsBackfilledAt: '2026-01-04T00:00:00.000Z',
      dailyHabitSteps: {
        g1: {
          '2026-01-01': 1,
          [older]: 0.75, // preserve historical locked value even if logs are missing
          [yesterday]: 0,
        },
      },
    };

    const updated = updateYesterdayHabitStep(data, today, ['g1']);
    expect(updated.dailyHabitSteps?.g1).toEqual({
      '2026-01-01': 1,
      [older]: 0.75,
      [yesterday]: 1,
    });
  });

  it('keeps a done log ahead of a stray skipped log for the same habit and day', () => {
    const day = '2026-01-10';
    const habits: Habit[] = [
      { id: 'h1', name: 'Read', frequency: 'daily', active: true, createdAt: '2026-01-01T00:00:00.000Z', goalId: 'g1' },
      { id: 'h2', name: 'Write', frequency: 'daily', active: true, createdAt: '2026-01-01T00:00:00.000Z', goalId: 'g1' },
    ];
    const result = computeDailyGoalStep('g1', day, habits, [
      { id: 'l1', habitId: 'h1', date: day, status: 'done' },
      { id: 'l2', habitId: 'h1', date: day, status: 'skipped' },
    ]);
    expect(result.dueCount).toBe(2);
    expect(result.doneCount).toBe(1);
    expect(result.step).toBe(0.5);
  });

  it('recovers missing or corrupt step entries without overwriting valid locked records or fabricating progress', () => {
    const day1 = '2026-01-01';
    const day2 = '2026-01-02';
    const day3 = '2026-01-03';
    const day4 = '2026-01-04';
    const today = '2026-01-05';
    const goal = makeGoal({ createdAt: `${day1}T00:00:00.000Z`, targetDate: '2026-02-01' });
    const h1: Habit = { id: 'h1', name: 'Read', frequency: 'daily', active: true, createdAt: `${day1}T00:00:00.000Z`, goalId: 'g1' };

    const corruptData: AppData = {
      schemaVersion: 3,
      lifeAreas: [],
      goals: [goal],
      projects: [],
      tasks: [],
      habits: [h1],
      habitLogs: [
        { id: 'l1', habitId: 'h1', date: day1, status: 'done' },
        { id: 'l2', habitId: 'h1', date: day2, status: 'done' },
        // day3 has no valid log -> must recover to 0, never fabricated progress
        { id: 'l-bad', habitId: 'h1', date: 'not-a-date', status: 'done' },
        { id: 'l4', habitId: 'h1', date: day4, status: 'done' },
      ],
      dailyPlans: [],
      dailyReviews: [],
      dailyHabitSteps: {
        g1: {
          [day1]: 0.25, // valid locked record -> must NEVER be overwritten
          [day2]: Number.NaN, // corrupt -> must recover to 1
          [day3]: -1, // out of range -> must recover to 0
          [day4]: 2, // out of range -> must recover to 1
        },
      },
    };

    const recovered = lockFinishedHabitSteps(corruptData, today);
    expect(recovered.changed).toBe(true);
    expect(recovered.data.dailyHabitSteps?.g1).toEqual({
      [day1]: 0.25,
      [day2]: 1,
      [day3]: 0,
      [day4]: 1,
    });

    // Running lock again is idempotent even after habit relinking/rescheduling
    const changedHabits: AppData = {
      ...recovered.data,
      habits: [{ ...h1, goalId: null, frequency: 'weekdays', cadence: 'specific_days', days: ['mon'] }],
    };
    const relock = lockFinishedHabitSteps(changedHabits, today);
    expect(relock.changed).toBe(false);
    expect(relock.data.dailyHabitSteps?.g1).toEqual({
      [day1]: 0.25,
      [day2]: 1,
      [day3]: 0,
      [day4]: 1,
    });

    // Empty / invalid logs with no valid entries produce 0 and never fabricate progress
    const emptyBackfill = backfillDailyHabitSteps(
      {
        ...corruptData,
        dailyHabitSteps: undefined,
        dailyHabitStepsBackfilledAt: undefined,
        habitLogs: [{ id: 'l-bad', habitId: 'h1', date: 'bad', status: 'done' }],
      },
      today,
      '2026-01-05T08:00:00.000Z',
    );
    expect(emptyBackfill.data.dailyHabitSteps?.g1).toEqual({
      [day1]: 0,
      [day2]: 0,
      [day3]: 0,
      [day4]: 0,
    });
    expect(backfillDailyHabitSteps(emptyBackfill.data, today, '2026-01-05T09:00:00.000Z').changed).toBe(false);
  });

  it('recomputes yesterday accurately across multiple habits, skips, removals, schedules, and relinks', () => {
    const older = '2026-01-02';
    const yesterday = '2026-01-03'; // Saturday
    const today = '2026-01-04'; // Sunday
    const goal = makeGoal({ createdAt: '2026-01-01T00:00:00.000Z', targetDate: '2026-02-01' });
    const h1: Habit = { id: 'h1', name: 'Read', frequency: 'daily', active: true, createdAt: '2026-01-01T00:00:00.000Z', goalId: 'g1' };
    const h2: Habit = { id: 'h2', name: 'Write', frequency: 'daily', active: true, createdAt: '2026-01-01T00:00:00.000Z', goalId: 'g1' };
    const hMonOnly: Habit = {
      id: 'h3',
      name: 'Monday Review',
      frequency: 'weekdays',
      cadence: 'specific_days',
      days: ['mon'],
      active: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      goalId: 'g1',
    };

    const base: AppData = {
      schemaVersion: 3,
      lifeAreas: [],
      goals: [goal],
      projects: [],
      tasks: [],
      habits: [h1, h2, hMonOnly],
      habitLogs: [
        { id: 'l1', habitId: 'h1', date: yesterday, status: 'done' },
        { id: 'l2', habitId: 'h2', date: yesterday, status: 'skipped' },
      ],
      dailyPlans: [],
      dailyReviews: [],
      dailyHabitStepsBackfilledAt: '2026-01-04T00:00:00.000Z',
      dailyHabitSteps: {
        g1: {
          '2026-01-01': 1,
          [older]: 0.5,
          [yesterday]: 0,
        },
      },
    };

    // h1 done, h2 skipped, hMonOnly not scheduled Saturday -> 1/1 = 1
    const withSkip = updateYesterdayHabitStep(base, today, ['g1']);
    expect(withSkip.dailyHabitSteps?.g1).toEqual({
      '2026-01-01': 1,
      [older]: 0.5,
      [yesterday]: 1,
    });

    // Removing skipped log makes h2 due again -> 1/2 = 0.5
    const h2Unskipped = updateYesterdayHabitStep(
      { ...withSkip, habitLogs: [{ id: 'l1', habitId: 'h1', date: yesterday, status: 'done' }] },
      today,
      ['g1'],
    );
    expect(h2Unskipped.dailyHabitSteps?.g1?.[yesterday]).toBeCloseTo(0.5, 5);
    expect(h2Unskipped.dailyHabitSteps?.g1?.[older]).toBe(0.5);

    // Stray skipped log alongside done still counts h1 as done -> 1/2 = 0.5
    const doneOverSkipped = updateYesterdayHabitStep(
      {
        ...h2Unskipped,
        habitLogs: [
          { id: 'l1', habitId: 'h1', date: yesterday, status: 'done' },
          { id: 'l1s', habitId: 'h1', date: yesterday, status: 'skipped' },
        ],
      },
      today,
      ['g1'],
    );
    expect(doneOverSkipped.dailyHabitSteps?.g1?.[yesterday]).toBeCloseTo(0.5, 5);

    // Removing the completed log drops yesterday to 0 while keeping older locked days immutable
    const removedDone = updateYesterdayHabitStep(
      { ...doneOverSkipped, habitLogs: [] },
      today,
      ['g1'],
    );
    expect(removedDone.dailyHabitSteps?.g1).toEqual({
      '2026-01-01': 1,
      [older]: 0.5,
      [yesterday]: 0,
    });

    // Dates older than yesterday remain blocked
    expect(isHabitLogDateEditable(older, today)).toBe(false);
  });
});

describe('selectNextTaskForGoal prioritization & scoping', () => {
  const today = '2026-12-23';
  const focusGoal = makeGoal({ id: 'g-focus', title: 'Focus Goal' });
  const otherGoal = makeGoal({ id: 'g-other', title: 'Other Goal' });
  const projects: Project[] = [
    makeProject('p-focus', 'g-focus'),
    makeProject('p-other', 'g-other'),
  ];
  const task = (overrides: Partial<Task> & Pick<Task, 'id'>): Task => ({
    projectId: 'p-focus',
    title: overrides.id,
    dueDate: '',
    priority: 'medium',
    status: 'todo',
    createdAt: '2026-12-01T00:00:00.000Z',
    completedAt: null,
    ...overrides,
  });

  it('prefers overdue over due today, even with lower priority', () => {
    const chosen = selectNextTaskForGoal(
      [
        task({ id: 'today-high', dueDate: today, priority: 'high' }),
        task({ id: 'overdue-low', dueDate: '2026-12-20', priority: 'low' }),
      ],
      projects,
      focusGoal,
      today,
    );
    expect(chosen?.id).toBe('overdue-low');
  });

  it('prefers due today over future and undated tasks', () => {
    const chosen = selectNextTaskForGoal(
      [
        task({ id: 'future-high', dueDate: '2026-12-25', priority: 'high' }),
        task({ id: 'undated-high', dueDate: '', priority: 'high' }),
        task({ id: 'today-low', dueDate: today, priority: 'low' }),
      ],
      projects,
      focusGoal,
      today,
    );
    expect(chosen?.id).toBe('today-low');
  });

  it('orders by priority within the same due-date category, then earlier due date, with dated before undated', () => {
    expect(
      selectNextTaskForGoal(
        [
          task({ id: 'overdue-med', dueDate: '2026-12-10', priority: 'medium' }),
          task({ id: 'overdue-high-late', dueDate: '2026-12-22', priority: 'high' }),
          task({ id: 'overdue-high-early', dueDate: '2026-12-19', priority: 'high' }),
        ],
        projects,
        focusGoal,
        today,
      )?.id,
    ).toBe('overdue-high-early');

    expect(
      selectNextTaskForGoal(
        [
          task({ id: 'undated-high', dueDate: '', priority: 'high' }),
          task({ id: 'future-high-late', dueDate: '2026-12-29', priority: 'high' }),
          task({ id: 'future-high-early', dueDate: '2026-12-24', priority: 'high' }),
        ],
        projects,
        focusGoal,
        today,
      )?.id,
    ).toBe('future-high-early');
  });

  it('excludes completed and skipped tasks and ignores tasks from other goals or unlinked global tasks', () => {
    const chosen = selectNextTaskForGoal(
      [
        task({ id: 'done-overdue', dueDate: '2026-12-01', priority: 'high', status: 'done' }),
        task({ id: 'skipped-overdue', dueDate: '2026-12-01', priority: 'high', status: 'skipped' }),
        task({ id: 'other-goal-overdue', projectId: 'p-other', dueDate: '2026-12-01', priority: 'high' }),
        task({ id: 'global-overdue', projectId: null, dueDate: '2026-12-01', priority: 'high' }),
      ],
      projects,
      focusGoal,
      today,
    );
    expect(chosen).toBeNull();

    // Also returns null for an empty focused goal with no linked projects/tasks
    expect(selectNextTaskForGoal([task({ id: 'other', projectId: 'p-other' })], projects, makeGoal({ id: 'g-empty' }), today)).toBeNull();
    expect(otherGoal.id).toBe('g-other');
  });

  it('breaks equal-ranking ties deterministically by createdAt then id regardless of input order', () => {
    const tA = task({ id: 't-alpha', dueDate: today, priority: 'high', createdAt: '2026-12-01T00:00:00.000Z' });
    const tB = task({ id: 't-beta', dueDate: today, priority: 'high', createdAt: '2026-12-01T00:00:00.000Z' });
    const tOld = task({ id: 't-zeta', dueDate: today, priority: 'high', createdAt: '2026-11-30T00:00:00.000Z' });

    expect(selectNextTaskForGoal([tB, tA], projects, focusGoal, today)?.id).toBe('t-alpha');
    expect(selectNextTaskForGoal([tA, tB], projects, focusGoal, today)?.id).toBe('t-alpha');
    expect(selectNextTaskForGoal([tA, tB, tOld], projects, focusGoal, today)?.id).toBe('t-zeta');
  });
});
