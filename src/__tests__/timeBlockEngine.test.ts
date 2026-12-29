import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '../modules/calendar/types';
import {
  detectScheduleConflicts,
  hasConcurrentSyncConflict,
  resolveSyncConflict,
} from '../modules/calendar/utils/conflictEngine';
import {
  computeTimeAllocationSummary,
  findAvailableSlots,
  suggestTimeBlocksForDay,
} from '../modules/calendar/utils/timeBlockEngine';
import {
  expandRecurringEvents,
  getMonthGridDateKeys,
  getWeekDateKeys,
  layoutDayEvents,
  parseGoogleRRule,
  toGoogleRRule,
} from '../modules/calendar/utils/timeUtils';

function makeEvent(overrides: Partial<CalendarEvent>): CalendarEvent {
  return {
    id: overrides.id ?? 'e1',
    source: overrides.source ?? 'inpursuit',
    title: overrides.title ?? 'Block',
    startTime: overrides.startTime ?? '2026-06-10T09:00:00.000Z',
    endTime: overrides.endTime ?? '2026-06-10T10:00:00.000Z',
    allDay: overrides.allDay ?? false,
    timeZone: overrides.timeZone ?? 'UTC',
    category: overrides.category ?? 'deep_work',
    executionStatus: overrides.executionStatus ?? 'planned',
    syncStatus: overrides.syncStatus ?? 'local_only',
    createdAt: '2026-06-09T00:00:00.000Z',
    updatedAt: '2026-06-09T00:00:00.000Z',
    ...overrides,
  };
}

describe('timeUtils', () => {
  it('computes 7-day week and 42-cell month grids', () => {
    const week = getWeekDateKeys('2026-06-10', 1);
    expect(week).toHaveLength(7);
    expect(week[0]).toBe('2026-06-08'); // Monday
    expect(week[6]).toBe('2026-06-14'); // Sunday

    const month = getMonthGridDateKeys('2026-06-10', 1);
    expect(month).toHaveLength(42);
    expect(month).toContain('2026-06-01');
    expect(month).toContain('2026-06-30');
  });

  it('round-trips Google RRULE conversion', () => {
    const rrule = toGoogleRRule({ frequency: 'weekdays' });
    expect(rrule).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR']);
    expect(parseGoogleRRule(rrule)?.frequency).toBe('weekdays');
  });

  it('expands recurring local blocks inside the visible range', () => {
    const ev = makeEvent({
      id: 'rec-1',
      startTime: '2026-06-08T09:00:00.000Z',
      endTime: '2026-06-08T10:00:00.000Z',
      recurrence: { frequency: 'weekdays' },
    });
    const expanded = expandRecurringEvents([ev], '2026-06-08', '2026-06-14');
    expect(expanded).toHaveLength(5);
    expect(expanded[1].isVirtualInstance).toBe(true);
    expect(expanded[1].recurringEventId).toBe('rec-1');
  });

  it('assigns side-by-side columns to overlapping day events', () => {
    const a = makeEvent({ id: 'a', startTime: '2026-06-10T09:00:00.000Z', endTime: '2026-06-10T10:30:00.000Z' });
    const b = makeEvent({ id: 'b', startTime: '2026-06-10T09:30:00.000Z', endTime: '2026-06-10T11:00:00.000Z' });
    const laid = layoutDayEvents([a, b], '2026-06-10', 'UTC', 6, 24);
    expect(laid).toHaveLength(2);
    expect(laid[0].totalColumns).toBe(2);
    expect(laid[0].column).not.toBe(laid[1].column);
  });
});

describe('conflictEngine', () => {
  it('detects overlapping timed events while ignoring skipped and all-day events', () => {
    const events = [
      makeEvent({ id: 'a', startTime: '2026-06-10T09:00:00.000Z', endTime: '2026-06-10T10:30:00.000Z' }),
      makeEvent({ id: 'b', startTime: '2026-06-10T10:00:00.000Z', endTime: '2026-06-10T11:00:00.000Z' }),
      makeEvent({ id: 'c', executionStatus: 'skipped', startTime: '2026-06-10T09:15:00.000Z', endTime: '2026-06-10T09:45:00.000Z' }),
      makeEvent({ id: 'd', allDay: true, startTime: '2026-06-10T00:00:00.000Z', endTime: '2026-06-11T00:00:00.000Z' }),
    ];
    const conflicts = detectScheduleConflicts(events);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].overlapMinutes).toBe(30);
  });

  it('detects concurrent sync conflicts and preserves execution metadata on resolution', () => {
    const local = makeEvent({
      id: 'x',
      title: 'Local edit',
      executionStatus: 'completed',
      linkedGoalId: 'goal-1',
      syncStatus: 'pending_push',
    });
    const remote = {
      title: 'Google edit',
      startTime: '2026-06-10T11:00:00.000Z',
      endTime: '2026-06-10T12:00:00.000Z',
      allDay: false,
      timeZone: 'UTC',
      updatedAt: '2026-06-10T08:00:00.000Z',
    };
    expect(hasConcurrentSyncConflict(local, remote)).toBe(true);

    const conflicted: CalendarEvent = {
      ...local,
      syncStatus: 'conflict',
      syncConflict: { remote, detectedAt: '2026-06-10T08:01:00.000Z', reason: 'concurrent_edit' },
    };

    const accepted = resolveSyncConflict(conflicted, 'accept_remote');
    expect(accepted.title).toBe('Google edit');
    expect(accepted.executionStatus).toBe('completed');
    expect(accepted.linkedGoalId).toBe('goal-1');
    expect(accepted.syncStatus).toBe('synced');
  });
});

describe('timeBlockEngine', () => {
  it('finds free slots and suggests real unscheduled tasks', () => {
    const events = [
      makeEvent({
        id: 'busy-1',
        timeZone: 'UTC',
        startTime: new Date(2026, 5, 10, 9, 0).toISOString(),
        endTime: new Date(2026, 5, 10, 11, 0).toISOString(),
      }),
    ];
    const slots = findAvailableSlots(events, '2026-06-10', { dayStartHour: 8, dayEndHour: 13 });
    expect(slots.length).toBeGreaterThanOrEqual(2);

    const suggestions = suggestTimeBlocksForDay({
      dateKey: '2026-06-10',
      events,
      tasks: [
        {
          id: 't1',
          projectId: 'p1',
          title: 'Write proposal',
          priority: 'high',
          dueDate: '2026-06-10',
          status: 'todo',
          completedAt: null,
          estimatedMinutes: 45,
          createdAt: '2026-06-09T00:00:00.000Z',
        },
      ],
      projects: [],
      goals: [],
      dayStartHour: 8,
      dayEndHour: 13,
    });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].linkedTaskId).toBe('t1');
    expect(suggestions[0].durationMinutes).toBe(45);
  });

  it('computes execution rollup independently of task status', () => {
    const summary = computeTimeAllocationSummary([
      makeEvent({
        id: 'a',
        startTime: '2026-06-10T09:00:00.000Z',
        endTime: '2026-06-10T10:00:00.000Z',
        executionStatus: 'completed',
        linkedGoalId: 'g1',
      }),
      makeEvent({
        id: 'b',
        startTime: '2026-06-10T11:00:00.000Z',
        endTime: '2026-06-10T12:00:00.000Z',
        executionStatus: 'planned',
        linkedGoalId: 'g1',
      }),
    ]);
    expect(summary.totalPlannedMinutes).toBe(120);
    expect(summary.totalCompletedMinutes).toBe(60);
    expect(summary.executionRatePct).toBe(50);
    expect(summary.byGoalId.g1).toBe(120);
  });
});
