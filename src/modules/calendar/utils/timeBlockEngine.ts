import type { Goal, Habit, Project, Task } from '../../../types';
import type {
  CalendarCategory,
  CalendarEvent,
  RecurringRoutineTemplate,
  TimeBlockSuggestion,
} from '../types';
import {
  buildLocalDateTimeIso,
  eventDurationMinutes,
  eventOverlapsDate,
  getMinutesSinceMidnight,
  getUserTimeZone,
  toDateKey,
} from './timeUtils';

export interface FreeSlot {
  startMinutes: number;
  endMinutes: number;
  startTime: string;
  endTime: string;
  durationMinutes: number;
}

/**
 * Finds available free intervals on a given day between dayStartHour and dayEndHour.
 */
export function findAvailableSlots(
  events: CalendarEvent[],
  dateKey: string,
  options: {
    dayStartHour?: number;
    dayEndHour?: number;
    minSlotMinutes?: number;
    timeZone?: string;
  } = {},
): FreeSlot[] {
  const dayStart = (options.dayStartHour ?? 7) * 60;
  const dayEnd = (options.dayEndHour ?? 21) * 60;
  const minSlot = options.minSlotMinutes ?? 30;
  const tz = options.timeZone || getUserTimeZone();

  const busy = events
    .filter(e => !e.deleted && !e.allDay && e.executionStatus !== 'skipped' && eventOverlapsDate(e, dateKey, tz))
    .map(e => {
      const sKey = toDateKey(new Date(e.startTime), tz);
      const s = sKey < dateKey ? dayStart : getMinutesSinceMidnight(e.startTime, tz);
      const endDate = new Date(e.endTime);
      const eKey = toDateKey(new Date(Math.max(new Date(e.startTime).getTime(), endDate.getTime() - 1)), tz);
      const rawEnd = eKey > dateKey ? dayEnd : getMinutesSinceMidnight(e.endTime, tz);
      const en = rawEnd === 0 && eKey === dateKey ? 1440 : rawEnd;
      return { start: Math.max(dayStart, s), end: Math.min(dayEnd, en) };
    })
    .filter(b => b.end > b.start)
    .sort((a, b) => a.start - b.start);

  // Merge overlapping busy windows
  const merged: Array<{ start: number; end: number }> = [];
  for (const block of busy) {
    const last = merged[merged.length - 1];
    if (!last || block.start > last.end) {
      merged.push({ ...block });
    } else {
      last.end = Math.max(last.end, block.end);
    }
  }

  const free: FreeSlot[] = [];
  let cursor = dayStart;
  for (const block of merged) {
    if (block.start - cursor >= minSlot) {
      free.push({
        startMinutes: cursor,
        endMinutes: block.start,
        startTime: buildLocalDateTimeIso(dateKey, Math.floor(cursor / 60), cursor % 60),
        endTime: buildLocalDateTimeIso(dateKey, Math.floor(block.start / 60), block.start % 60),
        durationMinutes: block.start - cursor,
      });
    }
    cursor = Math.max(cursor, block.end);
  }
  if (dayEnd - cursor >= minSlot) {
    free.push({
      startMinutes: cursor,
      endMinutes: dayEnd,
      startTime: buildLocalDateTimeIso(dateKey, Math.floor(cursor / 60), cursor % 60),
      endTime: buildLocalDateTimeIso(dateKey, Math.floor(dayEnd / 60), dayEnd % 60),
      durationMinutes: dayEnd - cursor,
    });
  }

  return free;
}

/**
 * Estimates a sensible duration for a task or habit block without inventing fake tasks.
 */
export function estimateTaskDuration(task: Task): number {
  if (typeof task.estimatedMinutes === 'number' && task.estimatedMinutes > 0) {
    return Math.min(240, Math.max(15, Math.round(task.estimatedMinutes)));
  }
  return task.priority === 'high' ? 60 : task.priority === 'medium' ? 45 : 30;
}

/**
 * Suggests real time blocks inside today's open slots using the user's actual unscheduled tasks & habits.
 */
export function suggestTimeBlocksForDay(params: {
  dateKey: string;
  events: CalendarEvent[];
  tasks: Task[];
  projects: Project[];
  goals: Goal[];
  habits?: Habit[];
  dayStartHour?: number;
  dayEndHour?: number;
  maxSuggestions?: number;
}): TimeBlockSuggestion[] {
  const {
    dateKey,
    events,
    tasks,
    projects,
    habits = [],
    dayStartHour = 8,
    dayEndHour = 20,
    maxSuggestions = 4,
  } = params;

  const projectById = new Map(projects.map(p => [p.id, p]));
  const scheduledTaskIds = new Set(
    events.filter(e => !e.deleted && e.linkedTaskId).map(e => e.linkedTaskId as string),
  );
  const scheduledHabitIds = new Set(
    events
      .filter(e => !e.deleted && e.linkedHabitId && eventOverlapsDate(e, dateKey, e.timeZone))
      .map(e => e.linkedHabitId as string),
  );

  const openTasks = tasks
    .filter(t => t.status === 'todo' && !scheduledTaskIds.has(t.id))
    .sort((a, b) => {
      const aDueToday = a.dueDate === dateKey ? 0 : a.dueDate && a.dueDate < dateKey ? 0 : 1;
      const bDueToday = b.dueDate === dateKey ? 0 : b.dueDate && b.dueDate < dateKey ? 0 : 1;
      if (aDueToday !== bDueToday) return aDueToday - bDueToday;
      const pOrder = { high: 0, medium: 1, low: 2 };
      return pOrder[a.priority] - pOrder[b.priority];
    });

  const openHabits = habits.filter(h => h.active && !scheduledHabitIds.has(h.id));

  const freeSlots = findAvailableSlots(events, dateKey, {
    dayStartHour,
    dayEndHour,
    minSlotMinutes: 30,
  });

  const suggestions: TimeBlockSuggestion[] = [];
  const slotCursors = freeSlots.map(s => ({ ...s, nextStart: s.startMinutes }));

  const placeItem = (item: {
    id: string;
    title: string;
    durationMinutes: number;
    category: CalendarCategory;
    reason: string;
    linkedGoalId?: string | null;
    linkedProjectId?: string | null;
    linkedTaskId?: string | null;
    linkedHabitId?: string | null;
  }) => {
    const slot = slotCursors.find(s => s.endMinutes - s.nextStart >= item.durationMinutes);
    if (!slot) return false;
    const startMin = slot.nextStart;
    const endMin = startMin + item.durationMinutes;
    slot.nextStart = endMin + 10; // 10-min buffer
    suggestions.push({
      ...item,
      startTime: buildLocalDateTimeIso(dateKey, Math.floor(startMin / 60), startMin % 60),
      endTime: buildLocalDateTimeIso(dateKey, Math.floor(endMin / 60), endMin % 60),
    });
    return true;
  };

  for (const task of openTasks) {
    if (suggestions.length >= maxSuggestions) break;
    const project = task.projectId ? projectById.get(task.projectId) : undefined;
    const dur = estimateTaskDuration(task);
    placeItem({
      id: `sug-task-${task.id}`,
      title: task.title,
      durationMinutes: dur,
      category: task.priority === 'high' ? 'deep_work' : 'task',
      reason: task.dueDate === dateKey ? 'Due today' : task.dueDate && task.dueDate < dateKey ? 'Overdue' : 'Open priority task',
      linkedGoalId: project?.goalId ?? null,
      linkedProjectId: project?.id ?? null,
      linkedTaskId: task.id,
    });
  }

  for (const habit of openHabits) {
    if (suggestions.length >= maxSuggestions) break;
    placeItem({
      id: `sug-habit-${habit.id}`,
      title: habit.name,
      durationMinutes: 30,
      category: 'habit',
      reason: 'Active habit',
      linkedHabitId: habit.id,
    });
  }

  return suggestions;
}

export interface TimeAllocationSummary {
  totalPlannedMinutes: number;
  totalCompletedMinutes: number;
  totalSkippedOrMissedMinutes: number;
  executionRatePct: number;
  byCategory: Record<string, number>;
  byGoalId: Record<string, number>;
  byProjectId: Record<string, number>;
}

/**
 * Computes planned vs executed time allocation strictly from calendar events.
 * Execution status stays independent of task/habit completion.
 */
export function computeTimeAllocationSummary(
  events: CalendarEvent[],
  rangeStartKey?: string,
  rangeEndKey?: string,
): TimeAllocationSummary {
  const byCategory: Record<string, number> = {};
  const byGoalId: Record<string, number> = {};
  const byProjectId: Record<string, number> = {};

  let totalPlannedMinutes = 0;
  let totalCompletedMinutes = 0;
  let totalSkippedOrMissedMinutes = 0;

  for (const event of events) {
    if (event.deleted || event.allDay) continue;
    const dayKey = toDateKey(new Date(event.startTime), event.timeZone);
    if (rangeStartKey && dayKey < rangeStartKey) continue;
    if (rangeEndKey && dayKey > rangeEndKey) continue;

    const mins = eventDurationMinutes(event);
    if (mins <= 0) continue;

    totalPlannedMinutes += mins;
    byCategory[event.category] = (byCategory[event.category] ?? 0) + mins;
    if (event.linkedGoalId) {
      byGoalId[event.linkedGoalId] = (byGoalId[event.linkedGoalId] ?? 0) + mins;
    }
    if (event.linkedProjectId) {
      byProjectId[event.linkedProjectId] = (byProjectId[event.linkedProjectId] ?? 0) + mins;
    }

    if (event.executionStatus === 'completed') {
      totalCompletedMinutes += mins;
    } else if (event.executionStatus === 'skipped' || event.executionStatus === 'missed') {
      totalSkippedOrMissedMinutes += mins;
    }
  }

  const executionRatePct = totalPlannedMinutes > 0
    ? Math.round((totalCompletedMinutes / totalPlannedMinutes) * 100)
    : 0;

  return {
    totalPlannedMinutes,
    totalCompletedMinutes,
    totalSkippedOrMissedMinutes,
    executionRatePct,
    byCategory,
    byGoalId,
    byProjectId,
  };
}

/**
 * Turns a user-configured recurring routine template into a real CalendarEvent draft.
 */
export function buildEventFromRoutineTemplate(
  template: RecurringRoutineTemplate,
  anchorDateKey: string,
  timeZone = getUserTimeZone(),
  nowIso = new Date().toISOString(),
  id = `evt-${crypto.randomUUID()}`,
): CalendarEvent {
  const startTime = buildLocalDateTimeIso(anchorDateKey, template.startHour, template.startMinute);
  const endTime = new Date(new Date(startTime).getTime() + template.durationMinutes * 60_000).toISOString();

  return {
    id,
    source: 'inpursuit',
    title: template.title.trim(),
    description: template.description?.trim() || undefined,
    startTime,
    endTime,
    allDay: false,
    timeZone,
    category: template.category,
    executionStatus: 'planned',
    linkedGoalId: template.linkedGoalId ?? null,
    linkedProjectId: template.linkedProjectId ?? null,
    linkedHabitId: template.linkedHabitId ?? null,
    recurrence: {
      frequency: template.frequency,
      byWeekdays: template.byWeekdays,
    },
    syncStatus: 'pending_push',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}
