import type {
  CalendarConflictSnapshot,
  CalendarEvent,
  ScheduleConflict,
} from '../types';

/**
 * Detects overlapping timed events among active (non-deleted, non-skipped) calendar entries.
 * All-day events are excluded from timed overlap warnings.
 */
export function detectScheduleConflicts(events: CalendarEvent[]): ScheduleConflict[] {
  const timed = events
    .filter(e => !e.deleted && !e.allDay && e.executionStatus !== 'skipped')
    .map(event => ({
      event,
      startMs: new Date(event.startTime).getTime(),
      endMs: new Date(event.endTime).getTime(),
    }))
    .filter(item => Number.isFinite(item.startMs) && Number.isFinite(item.endMs) && item.endMs > item.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  const conflicts: ScheduleConflict[] = [];

  for (let i = 0; i < timed.length; i += 1) {
    const a = timed[i];
    for (let j = i + 1; j < timed.length; j += 1) {
      const b = timed[j];
      if (b.startMs >= a.endMs) break;

      const overlapStartMs = Math.max(a.startMs, b.startMs);
      const overlapEndMs = Math.min(a.endMs, b.endMs);
      const overlapMinutes = Math.round((overlapEndMs - overlapStartMs) / 60_000);
      if (overlapMinutes <= 0) continue;

      const [firstId, secondId] = a.event.id < b.event.id
        ? [a.event.id, b.event.id]
        : [b.event.id, a.event.id];
      conflicts.push({
        id: `${firstId}__${secondId}`,
        eventAId: a.event.id,
        eventBId: b.event.id,
        eventATitle: a.event.title,
        eventBTitle: b.event.title,
        overlapStart: new Date(overlapStartMs).toISOString(),
        overlapEnd: new Date(overlapEndMs).toISOString(),
        overlapMinutes,
      });
    }
  }

  return conflicts;
}

export function getConflictingEventIds(conflicts: ScheduleConflict[]): Set<string> {
  const ids = new Set<string>();
  for (const conflict of conflicts) {
    ids.add(conflict.eventAId);
    ids.add(conflict.eventBId);
  }
  return ids;
}

/**
 * Checks whether a remote Google update conflicts with an unsynced local InPursuit edit.
 */
export function hasConcurrentSyncConflict(
  local: CalendarEvent,
  remote: CalendarConflictSnapshot,
): boolean {
  if (local.syncStatus !== 'pending_push') return false;
  const sameTime =
    local.startTime === remote.startTime &&
    local.endTime === remote.endTime &&
    local.allDay === remote.allDay;
  const sameContent =
    local.title.trim() === remote.title.trim() &&
    (local.description ?? '').trim() === (remote.description ?? '').trim() &&
    (local.location ?? '').trim() === (remote.location ?? '').trim();

  if (sameTime && sameContent) return false;
  return true;
}

export type SyncConflictResolution = 'keep_local' | 'accept_remote';

/**
 * Resolves a concurrent edit conflict while always preserving InPursuit execution status
 * and entity links (goal/project/task/habit) unless the user explicitly deleted the event.
 */
export function resolveSyncConflict(
  event: CalendarEvent,
  resolution: SyncConflictResolution,
  nowIso = new Date().toISOString(),
): CalendarEvent {
  if (!event.syncConflict) return event;
  const { remote, reason } = event.syncConflict;

  if (resolution === 'keep_local') {
    return {
      ...event,
      deleted: false,
      syncStatus: 'pending_push',
      syncConflict: null,
      updatedAt: nowIso,
    };
  }

  if (reason === 'remote_deleted') {
    return {
      ...event,
      deleted: true,
      syncStatus: 'synced',
      syncConflict: null,
      lastSyncedAt: nowIso,
      updatedAt: nowIso,
    };
  }

  return {
    ...event,
    title: remote.title,
    description: remote.description ?? event.description,
    location: remote.location ?? event.location,
    startTime: remote.startTime,
    endTime: remote.endTime,
    allDay: remote.allDay,
    timeZone: remote.timeZone || event.timeZone,
    etag: remote.etag ?? event.etag,
    syncStatus: 'synced',
    syncConflict: null,
    lastSyncedAt: nowIso,
    updatedAt: nowIso,
  };
}
