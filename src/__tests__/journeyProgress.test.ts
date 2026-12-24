import { describe, expect, it } from 'vitest';
import {
  computeJourneyProgress,
  JOURNEY_HABIT_WEIGHT,
  JOURNEY_PRE_SUMMIT_CAP,
  JOURNEY_STEP_TARGET_RATIO,
  JOURNEY_TASK_WEIGHT,
  MAX_VISIBLE_SUMMITS,
  selectVisibleSummits,
} from '../utils/journeyProgress';
import { shiftDateKey } from '../utils/habitUtils';
import type { Goal, Habit, HabitLog, Project, Task } from '../types';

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
});
