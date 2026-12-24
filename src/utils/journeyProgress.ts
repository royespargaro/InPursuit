import type { Goal, Habit, HabitLog, Project, Task } from '../types';
import { isHabitScheduledOnDate, shiftDateKey } from './habitUtils';
import { getGoalProgress } from './intelligence';

/** Share of hiker position driven by linked project/task completion when both tasks and habits exist. */
export const JOURNEY_TASK_WEIGHT = 0.5;
/** Share of hiker position driven by banked habit steps when both tasks and habits exist. */
export const JOURNEY_HABIT_WEIGHT = 0.5;
/** Share of total goal days required as banked habit steps to reach 100% of the habit share. */
export const JOURNEY_STEP_TARGET_RATIO = 0.8;
/** Cap for hiker position before the summit when tasks remain incomplete (or habit-only goal isn't marked complete). */
export const JOURNEY_PRE_SUMMIT_CAP = 0.96;
/** Maximum number of active goals displayed as fixed peaks on the mountain (separate from MAX_ACTIVE_PROJECTS). */
export const MAX_VISIBLE_SUMMITS = 3;

const MS_PER_DAY = 86_400_000;

/**
 * Select up to MAX_VISIBLE_SUMMITS active goals with fixed peak assignment:
 * Peak 0 (main peak) = pinned `isMainSummit` goal (or earliest deadline if none pinned).
 * Peaks 1 & 2 = remaining active goals ordered by deadline (undated last, then createdAt).
 */
export function selectVisibleSummits(goals: readonly Goal[], limit = MAX_VISIBLE_SUMMITS): Goal[] {
  const active = goals.filter(goal => goal.status === 'active');
  if (active.length <= 1) return active.slice(0, limit);

  const byDeadline = [...active].sort((a, b) => {
    if (a.targetDate && b.targetDate) {
      const cmp = a.targetDate.localeCompare(b.targetDate);
      if (cmp !== 0) return cmp;
    } else if (a.targetDate) {
      return -1;
    } else if (b.targetDate) {
      return 1;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });

  const pinned = byDeadline.find(g => g.isMainSummit);
  if (!pinned) return byDeadline.slice(0, limit);

  return [pinned, ...byDeadline.filter(g => g.id !== pinned.id)].slice(0, limit);
}

export type PaceStatus = 'ahead' | 'on_pace' | 'behind';

export interface JourneyProgress {
  hasDeadline: boolean;
  startDate: string;
  targetDate: string | null;
  totalDays: number | null;
  daysElapsed: number | null;
  daysRemaining: number | null;
  stepTarget: number | null;
  /** Cumulative habit steps banked (each day contributes 0..1 from linked non-weekly_count habits). */
  stepsBanked: number;
  /** Today's linked non-weekly_count habits completed / due, and resulting partial step (0..1). */
  todayStep: number;
  todayLinkedDone: number;
  todayLinkedDue: number;
  /** Count of active linked non-weekly_count habits. */
  linkedHabitCount: number;
  /** Normalized task completion (0..1). */
  taskRatio: number;
  totalTasks: number;
  completedTasks: number;
  /** Normalized banked habit share (0..1) when deadline exists; null without deadline. */
  habitShare: number | null;
  /** Final hiker position along the trail (0..1). */
  position: number;
  /** Time-elapsed pace marker position (0..1) when deadline exists; null without deadline. */
  paceRatio: number | null;
  paceStatus: PaceStatus | null;
  /** Percentage-point difference (position - paceRatio) × 100. */
  paceDeltaPct: number | null;
  /** Mode description for UI transparency. */
  mode: 'combined' | 'tasks_only' | 'habits_only' | 'empty';
}

function toUtcDateKey(isoOrDate: string): string | null {
  const match = isoOrDate.slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function dateKeyToUtcMs(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Round to 1 decimal place for readable display without floating-point noise. */
export function formatStepCount(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function getLinkedStepHabits(habits: readonly Habit[], goalId: string): Habit[] {
  return habits.filter(
    habit => habit.active && habit.goalId === goalId && habit.cadence !== 'weekly_count',
  );
}

export function getCoreHabits(habits: readonly Habit[]): Habit[] {
  return habits.filter(habit => habit.active && !habit.goalId);
}

export function computeJourneyProgress(
  goal: Goal,
  projects: readonly Project[],
  tasks: readonly Task[],
  habits: readonly Habit[],
  habitLogs: readonly HabitLog[],
  today: string,
): JourneyProgress {
  const todayKey = toUtcDateKey(today) ?? today.slice(0, 10);
  const startDate = (goal.startDate ? toUtcDateKey(goal.startDate) : null) ?? toUtcDateKey(goal.createdAt) ?? todayKey;
  const targetDate = goal.targetDate ? toUtcDateKey(goal.targetDate) : null;
  const hasDeadline = targetDate !== null;

  const todayMs = dateKeyToUtcMs(todayKey);
  const startMs = dateKeyToUtcMs(startDate);
  const targetMs = targetDate ? dateKeyToUtcMs(targetDate) : null;

  const totalDays = targetMs !== null ? Math.max(1, Math.round((targetMs - startMs) / MS_PER_DAY)) : null;
  const daysElapsed = totalDays !== null ? Math.max(0, Math.min(totalDays, Math.round((todayMs - startMs) / MS_PER_DAY))) : null;
  const daysRemaining = targetMs !== null ? Math.round((targetMs - todayMs) / MS_PER_DAY) : null;
  const stepTarget = totalDays !== null ? Math.max(1, Math.round(totalDays * JOURNEY_STEP_TARGET_RATIO)) : null;
  const paceRatio = totalDays !== null && daysElapsed !== null ? daysElapsed / totalDays : null;

  const goalProgress = getGoalProgress(goal, projects, tasks);
  const totalTasks = goalProgress.totalTasks;
  const completedTasks = goalProgress.completedTasks;
  const hasTasks = totalTasks > 0;
  const taskRatio = hasTasks ? Math.max(0, Math.min(1, goalProgress.percent / 100)) : 0;

  const linkedHabits = getLinkedStepHabits(habits, goal.id);
  const hasLinkedHabits = linkedHabits.length > 0;

  // Build fast lookup: dateKey -> Set of done habitIds
  const doneByDate = new Map<string, Set<string>>();
  const anyLogByHabitAndDate = new Set<string>();
  const linkedIdSet = new Set(linkedHabits.map(h => h.id));
  for (const log of habitLogs) {
    if (!linkedIdSet.has(log.habitId)) continue;
    anyLogByHabitAndDate.add(`${log.habitId}:${log.date}`);
    if (log.status === 'done') {
      let set = doneByDate.get(log.date);
      if (!set) {
        set = new Set();
        doneByDate.set(log.date, set);
      }
      set.add(log.habitId);
    }
  }

  // Sum daily steps from startDate through today (inclusive).
  // Each day contributes (completed due linked habits / due linked habits), capped at 1 step/day.
  let stepsBanked = 0;
  let todayStep = 0;
  let todayLinkedDone = 0;
  let todayLinkedDue = 0;

  const firstDay = startDate <= todayKey ? startDate : todayKey;
  let cursor = firstDay;
  // Guard against unexpected absurd date ranges (> 10 years)
  let iterations = 0;
  while (cursor <= todayKey && iterations < 3660) {
    let dueCount = 0;
    let doneCount = 0;
    const doneSet = doneByDate.get(cursor);

    for (const habit of linkedHabits) {
      const habitCreatedDay = habit.createdAt ? toUtcDateKey(habit.createdAt) : null;
      const existedOnDay = !habitCreatedDay || habitCreatedDay <= cursor || anyLogByHabitAndDate.has(`${habit.id}:${cursor}`);
      if (!existedOnDay) continue;
      if (!isHabitScheduledOnDate(habit, cursor)) continue;
      dueCount += 1;
      if (doneSet?.has(habit.id)) doneCount += 1;
    }

    const dayStep = dueCount > 0 ? Math.min(1, doneCount / dueCount) : 0;
    stepsBanked += dayStep;

    if (cursor === todayKey) {
      todayStep = dayStep;
      todayLinkedDone = doneCount;
      todayLinkedDue = dueCount;
    }

    cursor = shiftDateKey(cursor, 1);
    iterations += 1;
  }

  const habitShare = stepTarget !== null ? Math.min(1, stepsBanked / stepTarget) : null;

  const mode: JourneyProgress['mode'] = hasTasks && hasLinkedHabits
    ? 'combined'
    : hasTasks
      ? 'tasks_only'
      : hasLinkedHabits
        ? 'habits_only'
        : 'empty';

  let position = 0;
  if (goal.status === 'completed') {
    position = 1;
  } else if (hasDeadline) {
    if (mode === 'combined') {
      const raw = JOURNEY_TASK_WEIGHT * taskRatio + JOURNEY_HABIT_WEIGHT * (habitShare ?? 0);
      position = taskRatio < 1 ? Math.min(JOURNEY_PRE_SUMMIT_CAP, raw) : Math.min(1, raw);
    } else if (mode === 'tasks_only') {
      position = taskRatio;
    } else if (mode === 'habits_only') {
      position = Math.min(JOURNEY_PRE_SUMMIT_CAP, habitShare ?? 0);
    } else {
      position = 0;
    }
  } else {
    // Without a deadline: tasks move the hiker, steps are just a running count.
    // If the goal has only habits, leave the hiker at base camp (0).
    position = hasTasks ? taskRatio : 0;
  }

  const clampedPosition = Math.max(0, Math.min(1, position));
  const paceDeltaPct = paceRatio !== null ? Math.round((clampedPosition - paceRatio) * 100) : null;
  const paceStatus: PaceStatus | null = paceDeltaPct === null
    ? null
    : paceDeltaPct >= 3
      ? 'ahead'
      : paceDeltaPct <= -3
        ? 'behind'
        : 'on_pace';

  return {
    hasDeadline,
    startDate,
    targetDate,
    totalDays,
    daysElapsed,
    daysRemaining,
    stepTarget,
    stepsBanked,
    todayStep,
    todayLinkedDone,
    todayLinkedDue,
    linkedHabitCount: linkedHabits.length,
    taskRatio,
    totalTasks,
    completedTasks,
    habitShare,
    position: clampedPosition,
    paceRatio,
    paceStatus,
    paceDeltaPct,
    mode,
  };
}
