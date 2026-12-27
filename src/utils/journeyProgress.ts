import type { AppData, DailyHabitStepsMap, Goal, Habit, HabitLog, Project, Task } from '../types';
import { isHabitScheduledOnDate, localDateKey, shiftDateKey } from './habitUtils';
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
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BACKFILL_DAYS = 3660;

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

function toLocalDateKey(isoOrDate: string): string | null {
  if (!isoOrDate) return null;
  if (DATE_KEY_RE.test(isoOrDate)) return isoOrDate;
  const parsed = new Date(isoOrDate);
  if (Number.isNaN(parsed.getTime())) {
    const fallback = isoOrDate.slice(0, 10);
    return DATE_KEY_RE.test(fallback) ? fallback : null;
  }
  return localDateKey(parsed);
}

function dateKeyToUtcMs(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function clampDayStep(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(0, Math.min(1, value));
  return Math.round(clamped * 1_000_000) / 1_000_000;
}

export function isValidLockedStep(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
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

/** Only today and yesterday are editable for habit logs. */
export function isHabitLogDateEditable(dateKey: string, today: string): boolean {
  const todayKey = toLocalDateKey(today) ?? today.slice(0, 10);
  const yesterdayKey = shiftDateKey(todayKey, -1);
  return dateKey === todayKey || dateKey === yesterdayKey;
}

interface DayLogIndex {
  doneByDate: Map<string, Set<string>>;
  skippedByDate: Map<string, Set<string>>;
  anyLogByHabitAndDate: Set<string>;
}

function buildDayLogIndex(
  linkedHabits: readonly Habit[],
  habitLogs: readonly HabitLog[],
): DayLogIndex {
  const doneByDate = new Map<string, Set<string>>();
  const skippedByDate = new Map<string, Set<string>>();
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
    } else if (log.status === 'skipped') {
      let set = skippedByDate.get(log.date);
      if (!set) {
        set = new Set();
        skippedByDate.set(log.date, set);
      }
      set.add(log.habitId);
    }
  }
  return { doneByDate, skippedByDate, anyLogByHabitAndDate };
}

function computeSingleDayFromIndex(
  linkedHabits: readonly Habit[],
  dateKey: string,
  index: DayLogIndex,
): { step: number; doneCount: number; dueCount: number } {
  const doneSet = index.doneByDate.get(dateKey);
  const skippedSet = index.skippedByDate.get(dateKey);
  let dueCount = 0;
  let doneCount = 0;

  for (const habit of linkedHabits) {
    const habitCreatedDay = habit.createdAt ? toLocalDateKey(habit.createdAt) : null;
    const existedOnDay =
      !habitCreatedDay || habitCreatedDay <= dateKey || index.anyLogByHabitAndDate.has(`${habit.id}:${dateKey}`);
    if (!existedOnDay) continue;
    if (!isHabitScheduledOnDate(habit, dateKey)) continue;
    // Skipped habits are excluded from the day's due count (unless a done log also exists for that day).
    if (skippedSet?.has(habit.id) && !doneSet?.has(habit.id)) continue;
    dueCount += 1;
    if (doneSet?.has(habit.id)) doneCount += 1;
  }

  const step = dueCount > 0 ? clampDayStep(doneCount / dueCount) : 0;
  return { step, doneCount, dueCount };
}

/**
 * Compute a single day's habit step (0..1) for a goal from live habit logs,
 * excluding skipped habits from the day's due count. If none remain, returns 0.
 */
export function computeDailyGoalStep(
  goalId: string,
  dateKey: string,
  habits: readonly Habit[],
  habitLogs: readonly HabitLog[],
): { step: number; doneCount: number; dueCount: number } {
  const linkedHabits = getLinkedStepHabits(habits, goalId);
  if (linkedHabits.length === 0) return { step: 0, doneCount: 0, dueCount: 0 };
  const index = buildDayLogIndex(linkedHabits, habitLogs);
  return computeSingleDayFromIndex(linkedHabits, dateKey, index);
}

function getGoalStartDateKey(goal: Goal, todayKey: string): string {
  return (goal.startDate ? toLocalDateKey(goal.startDate) : null) ?? toLocalDateKey(goal.createdAt) ?? todayKey;
}

function cloneStepsMap(source?: DailyHabitStepsMap): DailyHabitStepsMap {
  const out: DailyHabitStepsMap = {};
  if (!source) return out;
  for (const [goalId, dayMap] of Object.entries(source)) {
    out[goalId] = { ...dayMap };
  }
  return out;
}

/**
 * Fill in any unlocked finished days (startDate <= date < today) for every goal
 * without ever overwriting already-locked days. Returns changed=false on no-ops.
 */
export function lockFinishedHabitSteps(
  data: AppData,
  today: string,
): { data: AppData; changed: boolean } {
  const todayKey = toLocalDateKey(today) ?? today.slice(0, 10);
  const existing = data.dailyHabitSteps;
  let nextMap: DailyHabitStepsMap | null = null;

  for (const goal of data.goals) {
    const startDate = getGoalStartDateKey(goal, todayKey);
    if (startDate >= todayKey) continue;

    const existingGoalMap = existing?.[goal.id];
    const linkedHabits = getLinkedStepHabits(data.habits, goal.id);
    const index = linkedHabits.length > 0 ? buildDayLogIndex(linkedHabits, data.habitLogs) : null;

    let cursor = startDate;
    let iterations = 0;
    let goalDraft: Record<string, number> | null = null;

    while (cursor < todayKey && iterations < MAX_BACKFILL_DAYS) {
      const hasValidLockedEntry =
        existingGoalMap !== undefined &&
        Object.prototype.hasOwnProperty.call(existingGoalMap, cursor) &&
        isValidLockedStep(existingGoalMap[cursor]);
      if (!hasValidLockedEntry) {
        const step = index ? computeSingleDayFromIndex(linkedHabits, cursor, index).step : 0;
        if (!goalDraft) {
          goalDraft = existingGoalMap ? { ...existingGoalMap } : {};
        }
        goalDraft[cursor] = step;
      }
      cursor = shiftDateKey(cursor, 1);
      iterations += 1;
    }

    if (goalDraft) {
      if (!nextMap) nextMap = cloneStepsMap(existing);
      nextMap[goal.id] = goalDraft;
    }
  }

  if (!nextMap) return { data, changed: false };
  return {
    data: {
      ...data,
      dailyHabitSteps: nextMap,
    },
    changed: true,
  };
}

/**
 * One-time backfill of finished daily habit steps (date < today) across existing goals.
 * Never overwrites valid existing [0, 1] records and never runs again once
 * `dailyHabitStepsBackfilledAt` is recorded.
 *
 * Limitation: pre-backfill days are reconstructed from the habit-goal links and schedules
 * present at backfill time; they cannot recover historical schedule/link changes made
 * before locking was introduced. `lockFinishedHabitSteps` continues to fill any missing
 * or invalid unlocked days < today safely on subsequent runs.
 */
export function backfillDailyHabitSteps(
  data: AppData,
  today: string,
  nowIso = new Date().toISOString(),
): { data: AppData; changed: boolean } {
  if (data.dailyHabitStepsBackfilledAt) {
    return { data, changed: false };
  }
  const locked = lockFinishedHabitSteps(data, today);
  return {
    data: {
      ...locked.data,
      dailyHabitStepsBackfilledAt: nowIso.slice(0, 40),
    },
    changed: true,
  };
}

/**
 * Recompute and store ONLY yesterday's habit step record for the specified goal(s),
 * leaving all older locked days untouched. Ensures any prior unlocked days are frozen first.
 */
export function updateYesterdayHabitStep(
  data: AppData,
  today: string,
  goalIds?: readonly string[],
): AppData {
  const todayKey = toLocalDateKey(today) ?? today.slice(0, 10);
  const yesterdayKey = shiftDateKey(todayKey, -1);
  const lockedResult = lockFinishedHabitSteps(data, todayKey);
  const baseData = lockedResult.data;

  const targetIds = goalIds
    ? [...new Set(goalIds.filter(Boolean))]
    : baseData.goals.map(g => g.id);

  if (targetIds.length === 0) return baseData;

  const existingGoalIds = new Set(baseData.goals.map(g => g.id));
  const nextMap = cloneStepsMap(baseData.dailyHabitSteps);
  let mutated = lockedResult.changed;

  for (const goalId of targetIds) {
    if (!existingGoalIds.has(goalId)) continue;
    const { step } = computeDailyGoalStep(goalId, yesterdayKey, baseData.habits, baseData.habitLogs);
    const prev = nextMap[goalId]?.[yesterdayKey];
    if (prev !== step) {
      nextMap[goalId] = { ...(nextMap[goalId] ?? {}), [yesterdayKey]: step };
      mutated = true;
    }
  }

  if (!mutated) return data;
  return {
    ...baseData,
    dailyHabitSteps: nextMap,
  };
}

export function computeJourneyProgress(
  goal: Goal,
  projects: readonly Project[],
  tasks: readonly Task[],
  habits: readonly Habit[],
  habitLogs: readonly HabitLog[],
  today: string,
  lockedSteps?: Readonly<Record<string, number>>,
): JourneyProgress {
  const todayKey = toLocalDateKey(today) ?? today.slice(0, 10);
  const startDate = getGoalStartDateKey(goal, todayKey);
  const targetDate = goal.targetDate ? toLocalDateKey(goal.targetDate) : null;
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
  const index = hasLinkedHabits ? buildDayLogIndex(linkedHabits, habitLogs) : null;

  // Calculate ONLY today live (excluding skipped habits).
  const todayResult = index
    ? computeSingleDayFromIndex(linkedHabits, todayKey, index)
    : { step: 0, doneCount: 0, dueCount: 0 };
  const todayStep = todayResult.step;
  const todayLinkedDone = todayResult.doneCount;
  const todayLinkedDue = todayResult.dueCount;

  // Sum finished days (date < today):
  // - When `lockedSteps` is provided, strictly sum stored locked values so deleting,
  //   pausing, relinking, or rescheduling habits never changes past days.
  // - When omitted (legacy pure call), compute past days using the same skipped-excluding helper.
  let pastStepsSum = 0;
  if (lockedSteps !== undefined) {
    for (const [dateKey, value] of Object.entries(lockedSteps)) {
      if (!DATE_KEY_RE.test(dateKey) || dateKey >= todayKey) continue;
      if (isValidLockedStep(value)) {
        pastStepsSum += value;
      }
    }
  } else if (index && startDate < todayKey) {
    let cursor = startDate;
    let iterations = 0;
    while (cursor < todayKey && iterations < MAX_BACKFILL_DAYS) {
      pastStepsSum += computeSingleDayFromIndex(linkedHabits, cursor, index).step;
      cursor = shiftDateKey(cursor, 1);
      iterations += 1;
    }
  }

  const stepsBanked = pastStepsSum + todayStep;
  const habitShare = stepTarget !== null ? Math.min(1, stepsBanked / stepTarget) : null;

  const hasStepHistory = hasLinkedHabits || pastStepsSum > 0;
  const mode: JourneyProgress['mode'] = hasTasks && hasStepHistory
    ? 'combined'
    : hasTasks
      ? 'tasks_only'
      : hasStepHistory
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

/**
 * Select the single Next Step task strictly within the focused goal (or globally when no goal is focused).
 * Ordering:
 * 1. Overdue tasks first (dueDate < today)
 * 2. Tasks due today second (dueDate === today)
 * 3. Upcoming or undated tasks third
 * Within each bucket:
 * 4. Higher priority first (high -> medium -> low)
 * 5. Earlier due date first (dated before undated)
 * 6. createdAt ascending, then id ascending for deterministic tie-breaking.
 */
export function selectNextTaskForGoal(
  tasks: readonly Task[],
  projects: readonly Project[],
  focusedGoal: Pick<Goal, 'id'> | null,
  today: string,
): Task | null {
  const todayKey = toLocalDateKey(today) ?? today.slice(0, 10);
  const open = tasks.filter(t => t.status === 'todo');
  let pool: readonly Task[];
  if (focusedGoal) {
    const projectIds = new Set(projects.filter(p => p.goalId === focusedGoal.id).map(p => p.id));
    pool = open.filter(t => t.projectId !== null && projectIds.has(t.projectId));
  } else {
    pool = open;
  }
  if (pool.length === 0) return null;

  const dueBucket = (task: Task): number => {
    if (task.dueDate && task.dueDate < todayKey) return 0;
    if (task.dueDate === todayKey) return 1;
    return 2;
  };
  const priorityRank = (priority: Task['priority']): number =>
    priority === 'high' ? 0 : priority === 'medium' ? 1 : 2;

  return (
    [...pool].sort((a, b) => {
      const bucketDiff = dueBucket(a) - dueBucket(b);
      if (bucketDiff !== 0) return bucketDiff;
      const priorityDiff = priorityRank(a.priority) - priorityRank(b.priority);
      if (priorityDiff !== 0) return priorityDiff;
      if (a.dueDate && b.dueDate) {
        const dueDiff = a.dueDate.localeCompare(b.dueDate);
        if (dueDiff !== 0) return dueDiff;
      } else if (a.dueDate) {
        return -1;
      } else if (b.dueDate) {
        return 1;
      }
      const createdDiff = a.createdAt.localeCompare(b.createdAt);
      if (createdDiff !== 0) return createdDiff;
      return a.id.localeCompare(b.id);
    })[0] ?? null
  );
}
