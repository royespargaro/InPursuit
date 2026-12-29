import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_CALENDAR_FILTERS,
  GOOGLE_CALENDAR_SCOPES,
  type CalendarConnectionPublic,
  type CalendarEvent,
  type CalendarFilterState,
  type CalendarListEntry,
  type ExecutionStatus,
} from '../types';
import {
  clearInMemoryGoogleCalendarToken,
  connectGoogleCalendarViaPopup,
  deleteEventFromGoogleClient,
  deleteServerCalendarEvent,
  disconnectServerGoogleOAuth,
  fetchServerCalendarEvents,
  fetchServerCalendarStatus,
  getInMemoryGoogleAccessToken,
  pushEventToGoogleClient,
  readLocalCalendarStore,
  resolveServerEventConflict,
  runServerCalendarSync,
  saveServerCalendarEvent,
  startServerGoogleOAuth,
  syncWithGoogleClient,
  updateServerCalendarPreferences,
  writeLocalCalendarStore,
} from '../services/calendarClient';
import { detectScheduleConflicts, resolveSyncConflict, type SyncConflictResolution } from '../utils/conflictEngine';
import { expandRecurringEvents, getUserTimeZone } from '../utils/timeUtils';

export interface CalendarEventDraft {
  id?: string;
  title: string;
  description?: string;
  location?: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  timeZone?: string;
  category: CalendarEvent['category'];
  executionStatus?: ExecutionStatus;
  linkedGoalId?: string | null;
  linkedProjectId?: string | null;
  linkedTaskId?: string | null;
  linkedHabitId?: string | null;
  googleCalendarId?: string | null;
  recurrence?: CalendarEvent['recurrence'];
  remindersMinutes?: number[];
  syncToGoogle?: boolean;
}

function emptyConnection(serverConfigured = false): CalendarConnectionPublic {
  return {
    connected: false,
    mode: 'disconnected',
    status: serverConfigured ? 'disconnected' : 'unconfigured',
    email: null,
    defaultCalendarId: 'primary',
    selectedCalendarIds: ['primary'],
    calendars: [],
    syncEnabled: false,
    serverConfigured,
    canCreateSecondaryCalendar: false,
    lastSyncedAt: null,
    lastSyncStats: null,
    lastError: null,
    scopes: [],
  };
}

interface SharedScopeState {
  events: CalendarEvent[];
  connection: CalendarConnectionPublic;
  syncing: boolean;
  connecting: boolean;
  notice: string;
  error: string;
  serverStatusChecked: boolean;
}

const sharedStores = new Map<string, SharedScopeState>();
const storeListeners = new Map<string, Set<() => void>>();

function buildInitialScopeState(scope: string): SharedScopeState {
  const local = readLocalCalendarStore(scope);
  const token = scope !== 'guest' ? getInMemoryGoogleAccessToken() : null;
  const connection: CalendarConnectionPublic = token
    ? {
        connected: true,
        mode: 'client_oauth',
        status: 'connected',
        email: local.connectedEmail,
        defaultCalendarId: local.defaultCalendarId,
        selectedCalendarIds: local.selectedCalendarIds,
        calendars: local.calendars,
        syncEnabled: local.syncEnabled,
        serverConfigured: false,
        canCreateSecondaryCalendar: false,
        lastSyncedAt: local.lastSyncedAt,
        lastSyncStats: null,
        lastError: null,
        scopes: [...GOOGLE_CALENDAR_SCOPES],
      }
    : {
        ...emptyConnection(false),
        defaultCalendarId: local.defaultCalendarId,
        selectedCalendarIds: local.selectedCalendarIds,
        calendars: local.calendars,
        lastSyncedAt: local.lastSyncedAt,
      };
  return {
    events: local.events,
    connection,
    syncing: false,
    connecting: false,
    notice: '',
    error: '',
    serverStatusChecked: false,
  };
}

function getSharedState(scope: string): SharedScopeState {
  let state = sharedStores.get(scope);
  if (!state) {
    state = buildInitialScopeState(scope);
    sharedStores.set(scope, state);
  }
  return state;
}

function updateSharedState(
  scope: string,
  updater: (prev: SharedScopeState) => SharedScopeState,
): SharedScopeState {
  const prev = getSharedState(scope);
  const next = updater(prev);
  sharedStores.set(scope, next);
  const listeners = storeListeners.get(scope);
  if (listeners) {
    for (const notify of listeners) notify();
  }
  return next;
}

function subscribeSharedState(scope: string, listener: () => void): () => void {
  let set = storeListeners.get(scope);
  if (!set) {
    set = new Set();
    storeListeners.set(scope, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

export function resetSharedCalendarStoresForTest(): void {
  sharedStores.clear();
  storeListeners.clear();
}

export function useCalendar(userId: string | null | undefined, rangeStartKey: string, rangeEndKey: string) {
  const scope = userId ?? 'guest';
  const prevScopeRef = useRef<string>(scope);

  const [snapshot, setSnapshot] = useState<SharedScopeState>(() => getSharedState(scope));
  const [filters, setFilters] = useState<CalendarFilterState>(DEFAULT_CALENDAR_FILTERS);

  const { events, connection, syncing, connecting, notice, error, serverStatusChecked } = snapshot;

  const persistLocal = useCallback(
    (nextEvents: CalendarEvent[], nextConn: CalendarConnectionPublic) => {
      writeLocalCalendarStore(scope, {
        events: nextEvents,
        defaultCalendarId: nextConn.defaultCalendarId,
        selectedCalendarIds: nextConn.selectedCalendarIds,
        calendars: nextConn.calendars,
        syncEnabled: nextConn.syncEnabled,
        lastSyncedAt: nextConn.lastSyncedAt ?? null,
        connectedEmail: nextConn.email ?? null,
      });
    },
    [scope],
  );

  // Subscribe to the shared store for this workspace scope
  useEffect(() => {
    if (prevScopeRef.current !== scope && !userId) {
      clearInMemoryGoogleCalendarToken();
      sharedStores.delete(prevScopeRef.current);
    }
    prevScopeRef.current = scope;
    setSnapshot(getSharedState(scope));
    return subscribeSharedState(scope, () => {
      setSnapshot(getSharedState(scope));
    });
  }, [scope, userId]);

  // Probe server-side OAuth status once per signed-in scope
  useEffect(() => {
    if (!userId) return;
    if (getSharedState(scope).serverStatusChecked) return;

    let cancelled = false;
    void fetchServerCalendarStatus().then(async status => {
      if (cancelled) return;
      if (!status) {
        updateSharedState(scope, prev => ({ ...prev, serverStatusChecked: true }));
        return;
      }
      if (status.serverConfigured) {
        updateSharedState(scope, prev => ({
          ...prev,
          connection: status,
          serverStatusChecked: true,
        }));
        if (status.connected) {
          const remoteEvents = await fetchServerCalendarEvents();
          if (!cancelled && remoteEvents) {
            updateSharedState(scope, prev => ({ ...prev, events: remoteEvents }));
            persistLocal(remoteEvents, status);
          }
        }
      } else {
        updateSharedState(scope, prev => ({
          ...prev,
          connection: { ...prev.connection, serverConfigured: false },
          serverStatusChecked: true,
        }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [persistLocal, scope, userId]);

  const syncNow = useCallback(async (fullSync = false) => {
    const current = getSharedState(scope);
    updateSharedState(scope, prev => ({ ...prev, error: '', syncing: true }));
    try {
      if (current.connection.mode === 'server_oauth') {
        const result = await runServerCalendarSync(fullSync);
        if (!result) {
          throw new Error('Could not complete server calendar sync.');
        }
        const nextConn: CalendarConnectionPublic = {
          ...current.connection,
          lastSyncedAt: result.syncedAt,
          lastSyncStats: {
            pulled: result.pulled,
            pushed: result.pushed,
            conflicts: result.conflicts,
            eventCount: result.events.length,
          },
          lastError: result.errors[0] ?? null,
        };
        updateSharedState(scope, prev => ({
          ...prev,
          events: result.events,
          connection: nextConn,
          notice: result.pulled === 0 && result.pushed === 0 && result.errors.length === 0
            ? 'Synced · 0 new events found in selected calendar(s) for -30 to +90 days.'
            : `Synced · ${result.pulled} pulled, ${result.pushed} pushed${result.conflicts > 0 ? `, ${result.conflicts} conflict(s)` : ''}`,
          error: result.errors[0] ?? '',
        }));
        persistLocal(result.events, nextConn);
        return result;
      }

      const token = getInMemoryGoogleAccessToken();
      if (!token) {
        throw new Error('Google Calendar session is not active. Click Connect Google Calendar to authorize this session.');
      }

      const result = await syncWithGoogleClient({
        accessToken: token,
        userId,
        localEvents: current.events,
        selectedCalendarIds: current.connection.selectedCalendarIds,
        defaultCalendarId: current.connection.defaultCalendarId,
      });
      const nextConn: CalendarConnectionPublic = {
        ...current.connection,
        connected: true,
        mode: 'client_oauth',
        status: 'connected',
        lastSyncedAt: result.syncedAt,
        lastSyncStats: {
          pulled: result.pulled,
          pushed: result.pushed,
          conflicts: result.conflicts,
          eventCount: result.events.length,
        },
        lastError: result.errors[0] ?? null,
      };
      updateSharedState(scope, prev => ({
        ...prev,
        events: result.events,
        connection: nextConn,
        error: result.errors[0] ?? '',
        notice: result.errors.length
          ? ''
          : result.pulled === 0 && result.pushed === 0
            ? 'Synced · 0 events found in selected calendar(s) for -30 to +90 days. Check calendar selection if your events live in another calendar.'
            : `Synced · ${result.pulled} pulled, ${result.pushed} pushed${result.conflicts > 0 ? `, ${result.conflicts} conflict(s)` : ''}`,
      }));
      persistLocal(result.events, nextConn);
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Calendar sync failed.';
      updateSharedState(scope, prev => ({
        ...prev,
        error: msg,
        connection: { ...prev.connection, lastError: msg },
      }));
      return null;
    } finally {
      updateSharedState(scope, prev => ({ ...prev, syncing: false }));
    }
  }, [persistLocal, scope, userId]);

  const connectGoogle = useCallback(async (preferServerOAuth = false) => {
    const current = getSharedState(scope);
    updateSharedState(scope, prev => ({ ...prev, error: '', notice: '', connecting: true }));
    try {
      if (preferServerOAuth && current.connection.serverConfigured) {
        const res = await startServerGoogleOAuth();
        if (res?.authorizationUrl) {
          window.location.assign(res.authorizationUrl);
          return;
        }
      }

      const { accessToken, email, calendars } = await connectGoogleCalendarViaPopup();
      const primary = calendars.find(c => c.primary) ?? calendars[0];
      const defaultCalendarId = primary?.id ?? 'primary';
      const selectedCalendarIds = current.connection.selectedCalendarIds.some(id => calendars.some(c => c.id === id))
        ? current.connection.selectedCalendarIds.filter(id => calendars.some(c => c.id === id))
        : [defaultCalendarId];

      const nextConn: CalendarConnectionPublic = {
        connected: true,
        mode: 'client_oauth',
        status: 'connected',
        email,
        defaultCalendarId,
        selectedCalendarIds,
        calendars,
        syncEnabled: true,
        serverConfigured: current.connection.serverConfigured,
        canCreateSecondaryCalendar: false,
        lastSyncedAt: current.connection.lastSyncedAt ?? null,
        lastSyncStats: current.connection.lastSyncStats ?? null,
        lastError: null,
        scopes: [...GOOGLE_CALENDAR_SCOPES],
      };
      updateSharedState(scope, prev => ({ ...prev, connection: nextConn, syncing: true }));
      persistLocal(current.events, nextConn);

      // Initial pull immediately after consent
      const syncResult = await syncWithGoogleClient({
        accessToken,
        userId,
        localEvents: current.events,
        selectedCalendarIds,
        defaultCalendarId,
      });
      const syncedConn: CalendarConnectionPublic = {
        ...nextConn,
        lastSyncedAt: syncResult.syncedAt,
        lastSyncStats: {
          pulled: syncResult.pulled,
          pushed: syncResult.pushed,
          conflicts: syncResult.conflicts,
          eventCount: syncResult.events.length,
        },
        lastError: syncResult.errors[0] ?? null,
      };
      updateSharedState(scope, prev => ({
        ...prev,
        events: syncResult.events,
        connection: syncedConn,
        error: syncResult.errors[0] ?? '',
        notice: syncResult.errors.length
          ? ''
          : syncResult.pulled === 0
            ? 'Connected · 0 events found in selected calendar(s) for -30 to +90 days. Check your other calendars below.'
            : `Google Calendar connected · ${syncResult.pulled} events imported.`,
      }));
      persistLocal(syncResult.events, syncedConn);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not connect Google Calendar.';
      updateSharedState(scope, prev => ({
        ...prev,
        error: msg,
        connection: { ...prev.connection, lastError: msg },
      }));
    } finally {
      updateSharedState(scope, prev => ({ ...prev, connecting: false, syncing: false }));
    }
  }, [persistLocal, scope, userId]);

  const disconnectGoogle = useCallback(async () => {
    const current = getSharedState(scope);
    updateSharedState(scope, prev => ({ ...prev, error: '' }));
    try {
      if (current.connection.mode === 'server_oauth') {
        await disconnectServerGoogleOAuth();
      }
      clearInMemoryGoogleCalendarToken();
      // Keep local InPursuit time blocks & never delete goals/projects/tasks/habits
      const kept = current.events.filter(e => e.source !== 'google');
      const nextConn = emptyConnection(current.connection.serverConfigured);
      updateSharedState(scope, prev => ({
        ...prev,
        connection: nextConn,
        events: kept,
        notice: 'Google Calendar disconnected. Your InPursuit goals, projects, tasks, and habits are untouched.',
      }));
      persistLocal(kept, nextConn);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not disconnect Google Calendar.';
      updateSharedState(scope, prev => ({ ...prev, error: msg }));
    }
  }, [persistLocal, scope]);

  const updatePreferences = useCallback(async (patch: {
    defaultCalendarId?: string;
    selectedCalendarIds?: string[];
    syncEnabled?: boolean;
  }) => {
    const current = getSharedState(scope);
    const nextConn: CalendarConnectionPublic = {
      ...current.connection,
      defaultCalendarId: patch.defaultCalendarId ?? current.connection.defaultCalendarId,
      selectedCalendarIds: patch.selectedCalendarIds ?? current.connection.selectedCalendarIds,
      syncEnabled: typeof patch.syncEnabled === 'boolean' ? patch.syncEnabled : current.connection.syncEnabled,
    };
    updateSharedState(scope, prev => ({ ...prev, connection: nextConn }));
    persistLocal(current.events, nextConn);
    if (current.connection.mode === 'server_oauth') {
      const serverUpdated = await updateServerCalendarPreferences(patch);
      if (serverUpdated) {
        updateSharedState(scope, prev => ({ ...prev, connection: serverUpdated }));
      }
    }
  }, [persistLocal, scope]);

  const saveEvent = useCallback(async (draft: CalendarEventDraft): Promise<CalendarEvent> => {
    const current = getSharedState(scope);
    updateSharedState(scope, prev => ({ ...prev, error: '' }));
    const nowIso = new Date().toISOString();
    const existing = draft.id ? current.events.find(e => e.id === draft.id) : undefined;
    const shouldPush = Boolean(draft.syncToGoogle && current.connection.connected);

    let next: CalendarEvent = {
      id: existing?.id ?? draft.id ?? `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      userId: userId ?? null,
      source: existing?.source ?? (userId ? 'inpursuit' : 'local'),
      googleEventId: existing?.googleEventId ?? null,
      googleCalendarId: draft.googleCalendarId ?? existing?.googleCalendarId ?? (shouldPush ? current.connection.defaultCalendarId : null),
      googleHtmlLink: existing?.googleHtmlLink ?? null,
      etag: existing?.etag ?? null,
      title: draft.title.trim(),
      description: draft.description?.trim() || undefined,
      location: draft.location?.trim() || undefined,
      startTime: new Date(draft.startTime).toISOString(),
      endTime: new Date(draft.endTime).toISOString(),
      allDay: draft.allDay,
      timeZone: draft.timeZone || existing?.timeZone || getUserTimeZone(),
      category: draft.category,
      executionStatus: draft.executionStatus ?? existing?.executionStatus ?? 'planned',
      completedAt: (draft.executionStatus ?? existing?.executionStatus) === 'completed'
        ? existing?.completedAt ?? nowIso
        : null,
      linkedGoalId: draft.linkedGoalId ?? null,
      linkedProjectId: draft.linkedProjectId ?? null,
      linkedTaskId: draft.linkedTaskId ?? null,
      linkedHabitId: draft.linkedHabitId ?? null,
      recurrence: draft.recurrence ?? existing?.recurrence ?? null,
      color: existing?.color ?? null,
      remindersMinutes: draft.remindersMinutes ?? existing?.remindersMinutes,
      syncStatus: shouldPush ? 'pending_push' : existing?.syncStatus ?? 'local_only',
      syncConflict: null,
      deleted: false,
      lastSyncedAt: existing?.lastSyncedAt ?? null,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    if (current.connection.mode === 'server_oauth' && userId) {
      const serverSaved = await saveServerCalendarEvent(next, shouldPush);
      if (serverSaved) next = serverSaved;
    } else if (shouldPush) {
      const token = getInMemoryGoogleAccessToken();
      if (token) {
        try {
          next = await pushEventToGoogleClient(token, next, current.connection.defaultCalendarId);
        } catch (err) {
          updateSharedState(scope, prev => ({
            ...prev,
            error: err instanceof Error ? err.message : 'Saved locally; Google Calendar sync pending.',
          }));
        }
      }
    }

    const updatedList = existing
      ? current.events.map(e => (e.id === existing.id ? next : e))
      : [...current.events, next];
    const sorted = updatedList.sort((a, b) => a.startTime.localeCompare(b.startTime));
    updateSharedState(scope, prev => ({ ...prev, events: sorted }));
    persistLocal(sorted, getSharedState(scope).connection);
    return next;
  }, [persistLocal, scope, userId]);

  const deleteEvent = useCallback(async (eventId: string, deleteFromGoogle = false) => {
    const current = getSharedState(scope);
    updateSharedState(scope, prev => ({ ...prev, error: '' }));
    const existing = current.events.find(e => e.id === eventId);
    if (!existing) return;

    if (current.connection.mode === 'server_oauth' && userId) {
      await deleteServerCalendarEvent(eventId, deleteFromGoogle);
    } else if (deleteFromGoogle && existing.googleEventId) {
      const token = getInMemoryGoogleAccessToken();
      if (token) {
        try {
          await deleteEventFromGoogleClient(
            token,
            existing.googleCalendarId || current.connection.defaultCalendarId,
            existing.googleEventId,
          );
        } catch (err) {
          updateSharedState(scope, prev => ({
            ...prev,
            error: err instanceof Error ? err.message : 'Removed locally; Google deletion failed.',
          }));
        }
      }
    }

    const nextList = current.events.filter(e => e.id !== eventId);
    updateSharedState(scope, prev => ({ ...prev, events: nextList }));
    persistLocal(nextList, getSharedState(scope).connection);
  }, [persistLocal, scope, userId]);

  /**
   * Updates execution status strictly independently from Google Calendar event state,
   * tasks, or habits.
   */
  const setExecutionStatus = useCallback(async (eventId: string, status: ExecutionStatus) => {
    const current = getSharedState(scope);
    const baseId = eventId.split('::')[0];
    const existing = current.events.find(e => e.id === baseId);
    if (!existing) return;
    const nowIso = new Date().toISOString();
    const updated: CalendarEvent = {
      ...existing,
      executionStatus: status,
      completedAt: status === 'completed' ? nowIso : null,
      updatedAt: nowIso,
    };
    const nextList = current.events.map(e => (e.id === baseId ? updated : e));
    updateSharedState(scope, prev => ({ ...prev, events: nextList }));
    persistLocal(nextList, current.connection);
    if (current.connection.mode === 'server_oauth' && userId) {
      await saveServerCalendarEvent(updated, false);
    }
  }, [persistLocal, scope, userId]);

  const rescheduleEvent = useCallback(async (
    eventId: string,
    newStartIso: string,
    newEndIso: string,
    pushToGoogle = false,
  ) => {
    const baseId = eventId.split('::')[0];
    const existing = getSharedState(scope).events.find(e => e.id === baseId);
    if (!existing) return;
    await saveEvent({
      id: existing.id,
      title: existing.title,
      description: existing.description,
      location: existing.location,
      startTime: newStartIso,
      endTime: newEndIso,
      allDay: existing.allDay,
      timeZone: existing.timeZone,
      category: existing.category,
      executionStatus: existing.executionStatus,
      linkedGoalId: existing.linkedGoalId,
      linkedProjectId: existing.linkedProjectId,
      linkedTaskId: existing.linkedTaskId,
      linkedHabitId: existing.linkedHabitId,
      googleCalendarId: existing.googleCalendarId,
      recurrence: existing.recurrence,
      syncToGoogle: pushToGoogle && Boolean(existing.googleEventId),
    });
  }, [saveEvent, scope]);

  const resolveConflict = useCallback(async (eventId: string, resolution: SyncConflictResolution) => {
    const current = getSharedState(scope);
    const existing = current.events.find(e => e.id === eventId);
    if (!existing) return;

    if (current.connection.mode === 'server_oauth' && userId) {
      const serverResolved = await resolveServerEventConflict(eventId, resolution);
      if (serverResolved) {
        const nextList = serverResolved.deleted
          ? current.events.filter(e => e.id !== eventId)
          : current.events.map(e => (e.id === eventId ? serverResolved : e));
        updateSharedState(scope, prev => ({ ...prev, events: nextList }));
        persistLocal(nextList, current.connection);
        return;
      }
    }

    let resolved = resolveSyncConflict(existing, resolution);
    if (resolution === 'keep_local' && current.connection.connected) {
      const token = getInMemoryGoogleAccessToken();
      if (token) {
        try {
          resolved = await pushEventToGoogleClient(token, resolved, current.connection.defaultCalendarId);
        } catch (err) {
          updateSharedState(scope, prev => ({
            ...prev,
            error: err instanceof Error ? err.message : 'Conflict kept locally; sync pending.',
          }));
        }
      }
    }

    const nextList = resolved.deleted
      ? current.events.filter(e => e.id !== eventId)
      : current.events.map(e => (e.id === eventId ? resolved : e));
    updateSharedState(scope, prev => ({ ...prev, events: nextList }));
    persistLocal(nextList, current.connection);
  }, [persistLocal, scope, userId]);

  const expandedEvents = useMemo(
    () => expandRecurringEvents(events, rangeStartKey, rangeEndKey),
    [events, rangeStartKey, rangeEndKey],
  );

  const scheduleConflicts = useMemo(
    () => detectScheduleConflicts(expandedEvents),
    [expandedEvents],
  );

  const conflictingIds = useMemo(() => {
    const set = new Set<string>();
    for (const c of scheduleConflicts) {
      set.add(c.eventAId);
      set.add(c.eventBId);
    }
    return set;
  }, [scheduleConflicts]);

  const syncConflictEvents = useMemo(
    () => events.filter(e => !e.deleted && e.syncStatus === 'conflict' && e.syncConflict),
    [events],
  );

  const filteredEvents = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    return expandedEvents.filter(ev => {
      if (!filters.showCompleted && ev.executionStatus === 'completed') return false;
      if (filters.showConflictsOnly && !conflictingIds.has(ev.id) && ev.syncStatus !== 'conflict') return false;
      if (filters.calendarIds.length && ev.googleCalendarId && !filters.calendarIds.includes(ev.googleCalendarId)) return false;
      if (filters.categories.length && !filters.categories.includes(ev.category)) return false;
      if (filters.sources.length && !filters.sources.includes(ev.source)) return false;
      if (filters.executionStatuses.length && !filters.executionStatuses.includes(ev.executionStatus)) return false;
      if (filters.goalId && ev.linkedGoalId !== filters.goalId) return false;
      if (filters.projectId && ev.linkedProjectId !== filters.projectId) return false;
      if (q) {
        const hay = `${ev.title} ${ev.description ?? ''} ${ev.location ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [conflictingIds, expandedEvents, filters]);

  const clearBanner = useCallback(() => {
    updateSharedState(scope, prev => ({ ...prev, error: '', notice: '' }));
  }, [scope]);

  return {
    events,
    expandedEvents,
    filteredEvents,
    connection,
    serverStatusChecked,
    filters,
    setFilters,
    scheduleConflicts,
    conflictingIds,
    syncConflictEvents,
    syncing,
    connecting,
    notice,
    error,
    clearBanner,
    connectGoogle,
    disconnectGoogle,
    updatePreferences,
    syncNow,
    saveEvent,
    deleteEvent,
    setExecutionStatus,
    rescheduleEvent,
    resolveConflict,
  };
}

export type UseCalendarReturn = ReturnType<typeof useCalendar>;
export type { CalendarListEntry };
