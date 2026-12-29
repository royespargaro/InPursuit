import { GoogleAuthProvider, reauthenticateWithPopup, signInWithPopup } from 'firebase/auth';
import { auth, getAppCheckHeaders } from '../../../services/firebase';
import type {
  CalendarConnectionPublic,
  CalendarEvent,
  CalendarListEntry,
  CalendarSyncResult,
} from '../types';
import { GOOGLE_CALENDAR_SCOPES } from '../types';
import { hasConcurrentSyncConflict } from '../utils/conflictEngine';
import { parseGoogleRRule, toGoogleRRule } from '../utils/timeUtils';

const CALENDAR_STORAGE_PREFIX = 'inpursuit_calendar_v1:';
const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3';

interface LocalCalendarStore {
  events: CalendarEvent[];
  defaultCalendarId: string;
  selectedCalendarIds: string[];
  calendars: CalendarListEntry[];
  syncEnabled: boolean;
  lastSyncedAt: string | null;
  connectedEmail: string | null;
}

// STRICTLY IN-MEMORY access token for client-side Google Workspace OAuth (never written to web storage)
let inMemoryAccessToken: string | null = null;
let inMemoryTokenExpiresAt = 0;
let inMemoryConnectedEmail: string | null = null;

export function clearInMemoryGoogleCalendarToken(): void {
  inMemoryAccessToken = null;
  inMemoryTokenExpiresAt = 0;
  inMemoryConnectedEmail = null;
}

export function getInMemoryGoogleAccessToken(): string | null {
  if (!inMemoryAccessToken) return null;
  if (inMemoryTokenExpiresAt > 0 && Date.now() >= inMemoryTokenExpiresAt - 30_000) {
    return null;
  }
  return inMemoryAccessToken;
}

function storageKey(scope: string): string {
  return `${CALENDAR_STORAGE_PREFIX}${scope || 'guest'}`;
}

export function readLocalCalendarStore(scope: string): LocalCalendarStore {
  const fallback: LocalCalendarStore = {
    events: [],
    defaultCalendarId: 'primary',
    selectedCalendarIds: ['primary'],
    calendars: [],
    syncEnabled: true,
    lastSyncedAt: null,
    connectedEmail: null,
  };
  try {
    const raw = localStorage.getItem(storageKey(scope));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LocalCalendarStore>;
    return {
      events: Array.isArray(parsed.events) ? parsed.events : [],
      defaultCalendarId: typeof parsed.defaultCalendarId === 'string' && parsed.defaultCalendarId
        ? parsed.defaultCalendarId
        : 'primary',
      selectedCalendarIds: Array.isArray(parsed.selectedCalendarIds) && parsed.selectedCalendarIds.length
        ? parsed.selectedCalendarIds.filter((x): x is string => typeof x === 'string')
        : ['primary'],
      calendars: Array.isArray(parsed.calendars) ? parsed.calendars : [],
      syncEnabled: typeof parsed.syncEnabled === 'boolean' ? parsed.syncEnabled : true,
      lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
      connectedEmail: typeof parsed.connectedEmail === 'string' ? parsed.connectedEmail : null,
    };
  } catch {
    return fallback;
  }
}

export function writeLocalCalendarStore(scope: string, store: LocalCalendarStore): void {
  try {
    localStorage.setItem(storageKey(scope), JSON.stringify(store));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const currentUser = auth.currentUser;
  if (currentUser) {
    try {
      const token = await currentUser.getIdToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch {
      // Unauthenticated or token refresh failure
    }
  }
  const appCheckHeaders = await getAppCheckHeaders();
  return { ...headers, ...appCheckHeaders };
}

async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<{ ok: true; data: T } | { ok: false; status: number; code: string; error: string }> {
  try {
    const authHeaders = await getAuthHeaders();
    const res = await fetch(`/api/calendar/${path.replace(/^\/+/, '')}`, {
      ...init,
      headers: {
        ...authHeaders,
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: typeof payload.code === 'string' ? payload.code : 'REQUEST_FAILED',
        error: typeof payload.error === 'string' ? payload.error : 'Calendar request failed.',
      };
    }
    return { ok: true, data: payload as T };
  } catch {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      error: 'Network unavailable.',
    };
  }
}

export async function fetchServerCalendarStatus(): Promise<CalendarConnectionPublic | null> {
  if (!auth.currentUser) return null;
  const res = await apiRequest<CalendarConnectionPublic>('status', { method: 'GET' });
  if (!res.ok) return null;
  return res.data;
}

export async function startServerGoogleOAuth(): Promise<{ authorizationUrl: string } | null> {
  const res = await apiRequest<{ authorizationUrl: string }>('google/connect', { method: 'POST' });
  if (!res.ok) return null;
  return res.data;
}

export async function disconnectServerGoogleOAuth(): Promise<void> {
  await apiRequest('google/disconnect', { method: 'POST' });
}

export async function updateServerCalendarPreferences(patch: {
  defaultCalendarId?: string;
  selectedCalendarIds?: string[];
  syncEnabled?: boolean;
}): Promise<CalendarConnectionPublic | null> {
  const res = await apiRequest<CalendarConnectionPublic>('calendars', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return res.ok ? res.data : null;
}

export async function fetchServerCalendarEvents(): Promise<CalendarEvent[] | null> {
  const res = await apiRequest<{ events: CalendarEvent[] }>('events', { method: 'GET' });
  return res.ok ? res.data.events : null;
}

export async function saveServerCalendarEvent(
  event: CalendarEvent,
  pushToGoogle: boolean,
): Promise<CalendarEvent | null> {
  const res = await apiRequest<{ event: CalendarEvent }>(
    `events/${encodeURIComponent(event.id)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ ...event, pushToGoogle }),
    },
  );
  return res.ok ? res.data.event : null;
}

export async function deleteServerCalendarEvent(
  eventId: string,
  deleteFromGoogle: boolean,
): Promise<boolean> {
  const res = await apiRequest<{ deleted: boolean }>(
    `events/${encodeURIComponent(eventId)}?deleteFromGoogle=${deleteFromGoogle ? '1' : '0'}`,
    { method: 'DELETE' },
  );
  return res.ok;
}

export async function runServerCalendarSync(fullSync = false): Promise<CalendarSyncResult | null> {
  const res = await apiRequest<CalendarSyncResult>('sync', {
    method: 'POST',
    body: JSON.stringify({ fullSync }),
  });
  return res.ok ? res.data : null;
}

export async function resolveServerEventConflict(
  eventId: string,
  resolution: 'keep_local' | 'accept_remote',
): Promise<CalendarEvent | null> {
  const res = await apiRequest<{ event: CalendarEvent }>(
    `events/${encodeURIComponent(eventId)}/resolve-conflict`,
    {
      method: 'POST',
      body: JSON.stringify({ resolution }),
    },
  );
  return res.ok ? res.data.event : null;
}

/**
 * Client-side Google Workspace OAuth using Firebase Auth popup with the two approved calendar scopes.
 * Keeps the OAuth access token strictly in memory — never in localStorage, sessionStorage, or Firestore.
 */
export function getReadableCalendarAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code ?? '';
  const message = err instanceof Error ? err.message : '';
  if (code === 'auth/popup-blocked') {
    return 'Popup was blocked by your browser. Please allow popups for this site and click Connect Google Calendar again.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google authorization window was closed before granting Calendar permission.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This app domain is not yet allowlisted in Firebase Authentication → Authorized domains.';
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return 'Please authorize using the same Google account that is signed into InPursuit.';
  }
  if (message) return message;
  return 'Could not connect Google Calendar. Please try again.';
}

export async function connectGoogleCalendarViaPopup(): Promise<{
  accessToken: string;
  email: string | null;
  calendars: CalendarListEntry[];
}> {
  const provider = new GoogleAuthProvider();
  for (const scope of GOOGLE_CALENDAR_SCOPES) {
    provider.addScope(scope);
  }
  const currentUser = auth.currentUser;
  const customParams: Record<string, string> = {
    prompt: 'consent select_account',
  };
  if (currentUser?.email) {
    customParams.login_hint = currentUser.email;
  }
  provider.setCustomParameters(customParams);

  let credentialResult;
  try {
    credentialResult = currentUser
      ? await reauthenticateWithPopup(currentUser, provider).catch(async err => {
          const code = (err as { code?: string })?.code ?? '';
          if (code === 'auth/user-mismatch' || code === 'auth/operation-not-allowed') {
            return signInWithPopup(auth, provider);
          }
          throw err;
        })
      : await signInWithPopup(auth, provider);
  } catch (err) {
    throw new Error(getReadableCalendarAuthError(err));
  }

  const oauthCred = GoogleAuthProvider.credentialFromResult(credentialResult);
  const accessToken = oauthCred?.accessToken ?? '';
  if (!accessToken) {
    throw new Error('Google did not return a calendar access token. Please click Connect Google Calendar and ensure Calendar permissions are checked.');
  }

  inMemoryAccessToken = accessToken;
  inMemoryTokenExpiresAt = Date.now() + 55 * 60 * 1000;
  inMemoryConnectedEmail = credentialResult.user?.email ?? currentUser?.email ?? null;

  const calendars = await listGoogleCalendarsClient(accessToken);
  return {
    accessToken,
    email: inMemoryConnectedEmail,
    calendars,
  };
}

export async function listGoogleCalendarsClient(accessToken: string): Promise<CalendarListEntry[]> {
  const entries: CalendarListEntry[] = [];
  let pageToken: string | undefined;

  do {
    const url = new URL(`${GOOGLE_CALENDAR_API}/users/me/calendarList`);
    url.searchParams.set('maxResults', '100');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      if (res.status === 401) {
        clearInMemoryGoogleCalendarToken();
        throw new Error('Google Calendar session expired. Please reconnect.');
      }
      if (res.status === 403) {
        throw new Error('Google denied access to your calendar list. Reconnect and make sure the Calendar permission checkboxes are granted.');
      }
      throw new Error('Could not load your Google calendars.');
    }
    const payload = (await res.json()) as {
      items?: Array<Record<string, unknown>>;
      nextPageToken?: string;
    };
    for (const item of payload.items ?? []) {
      if (typeof item.id !== 'string') continue;
      entries.push({
        id: item.id,
        summary: typeof item.summary === 'string' ? item.summary : 'Untitled calendar',
        description: typeof item.description === 'string' ? item.description : undefined,
        primary: Boolean(item.primary),
        backgroundColor: typeof item.backgroundColor === 'string' ? item.backgroundColor : undefined,
        timeZone: typeof item.timeZone === 'string' ? item.timeZone : undefined,
        accessRole: item.accessRole as CalendarListEntry['accessRole'],
      });
    }
    pageToken = typeof payload.nextPageToken === 'string' ? payload.nextPageToken : undefined;
  } while (pageToken);

  return entries;
}

function eventToGoogleBody(event: CalendarEvent): Record<string, unknown> {
  const body: Record<string, unknown> = {
    summary: event.title.trim(),
    description: event.description ?? '',
    location: event.location ?? '',
    extendedProperties: {
      private: {
        inpursuitEventId: event.id,
        inpursuitSource: 'inpursuit',
        inpursuitCategory: event.category,
        ...(event.linkedGoalId ? { inpursuitGoalId: event.linkedGoalId } : {}),
        ...(event.linkedProjectId ? { inpursuitProjectId: event.linkedProjectId } : {}),
        ...(event.linkedTaskId ? { inpursuitTaskId: event.linkedTaskId } : {}),
        ...(event.linkedHabitId ? { inpursuitHabitId: event.linkedHabitId } : {}),
      },
    },
  };
  if (event.allDay) {
    body.start = { date: event.startTime.slice(0, 10) };
    body.end = { date: event.endTime.slice(0, 10) };
  } else {
    body.start = { dateTime: new Date(event.startTime).toISOString(), timeZone: event.timeZone || 'UTC' };
    body.end = { dateTime: new Date(event.endTime).toISOString(), timeZone: event.timeZone || 'UTC' };
  }
  const rrule = toGoogleRRule(event.recurrence);
  if (rrule?.length) body.recurrence = rrule;
  return body;
}

export async function pushEventToGoogleClient(
  accessToken: string,
  event: CalendarEvent,
  defaultCalendarId = 'primary',
): Promise<CalendarEvent> {
  const calendarId = event.googleCalendarId || defaultCalendarId || 'primary';
  const nowIso = new Date().toISOString();
  const isUpdate = Boolean(event.googleEventId);
  const endpoint = isUpdate
    ? `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(event.googleEventId!)}`
    : `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`;

  const res = await fetch(endpoint, {
    method: isUpdate ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(eventToGoogleBody(event)),
  });
  if (res.status === 401) {
    clearInMemoryGoogleCalendarToken();
    throw new Error('Google Calendar session expired. Please reconnect.');
  }
  if (!res.ok) {
    throw new Error(isUpdate ? 'Could not update Google Calendar event.' : 'Could not create Google Calendar event.');
  }
  const raw = (await res.json()) as { id?: string; htmlLink?: string; etag?: string };
  return {
    ...event,
    googleEventId: raw.id ?? event.googleEventId ?? null,
    googleCalendarId: calendarId,
    googleHtmlLink: raw.htmlLink ?? event.googleHtmlLink ?? null,
    etag: raw.etag ?? event.etag ?? null,
    syncStatus: 'synced',
    lastSyncedAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function deleteEventFromGoogleClient(
  accessToken: string,
  calendarId: string,
  googleEventId: string,
): Promise<void> {
  const res = await fetch(
    `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(googleEventId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );
  if (res.status === 401) {
    clearInMemoryGoogleCalendarToken();
    throw new Error('Google Calendar session expired. Please reconnect.');
  }
  if (!res.ok && res.status !== 404 && res.status !== 410) {
    throw new Error('Could not delete event from Google Calendar.');
  }
}

export async function syncWithGoogleClient(params: {
  accessToken: string;
  userId?: string | null;
  localEvents: CalendarEvent[];
  selectedCalendarIds: string[];
  defaultCalendarId: string;
}): Promise<CalendarSyncResult> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const timeMin = new Date(nowMs - 30 * 86_400_000).toISOString();
  const timeMax = new Date(nowMs + 90 * 86_400_000).toISOString();

  const byId = new Map(params.localEvents.map(e => [e.id, e]));
  const byGoogleKey = new Map<string, CalendarEvent>();
  for (const ev of params.localEvents) {
    if (ev.googleEventId) {
      byGoogleKey.set(`${ev.googleCalendarId || 'primary'}::${ev.googleEventId}`, ev);
    }
  }

  let pushed = 0;
  let pulled = 0;
  let deleted = 0;
  let conflicts = 0;
  const errors: string[] = [];

  // Push pending local edits
  for (const local of Array.from(byId.values())) {
    if (local.syncStatus !== 'pending_push') continue;
    try {
      if (local.deleted) {
        if (local.googleEventId) {
          await deleteEventFromGoogleClient(
            params.accessToken,
            local.googleCalendarId || params.defaultCalendarId,
            local.googleEventId,
          );
        }
        byId.set(local.id, { ...local, syncStatus: 'synced', lastSyncedAt: nowIso });
        deleted += 1;
      } else {
        const synced = await pushEventToGoogleClient(params.accessToken, local, params.defaultCalendarId);
        byId.set(synced.id, synced);
        if (synced.googleEventId) {
          byGoogleKey.set(`${synced.googleCalendarId || 'primary'}::${synced.googleEventId}`, synced);
        }
        pushed += 1;
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Failed to push an event.');
    }
  }

  // Pull from selected calendars
  const calIds = params.selectedCalendarIds.length ? params.selectedCalendarIds : [params.defaultCalendarId || 'primary'];
  for (const calendarId of calIds) {
    let pageToken: string | undefined;
    try {
      do {
        const url = new URL(`${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`);
        url.searchParams.set('singleEvents', 'true');
        url.searchParams.set('orderBy', 'startTime');
        url.searchParams.set('timeMin', timeMin);
        url.searchParams.set('timeMax', timeMax);
        url.searchParams.set('maxResults', '250');
        if (pageToken) url.searchParams.set('pageToken', pageToken);

        const res = await fetch(url.toString(), {
          headers: { Authorization: `Bearer ${params.accessToken}` },
        });
        if (res.status === 401) {
          clearInMemoryGoogleCalendarToken();
          throw new Error('Google Calendar session expired. Please reconnect.');
        }
        if (res.status === 403) {
          throw new Error('Google denied access to calendar events. Reconnect and confirm the Calendar events permission is checked.');
        }
        if (!res.ok) {
          throw new Error(`Could not fetch events from ${calendarId}.`);
        }
        const payload = (await res.json()) as {
          items?: Array<Record<string, unknown>>;
          nextPageToken?: string;
        };

        for (const raw of payload.items ?? []) {
          const gId = typeof raw.id === 'string' ? raw.id : '';
          if (!gId || raw.status === 'cancelled') continue;
          const startObj = (raw.start ?? {}) as { dateTime?: string; date?: string; timeZone?: string };
          const endObj = (raw.end ?? {}) as { dateTime?: string; date?: string; timeZone?: string };
          const allDay = Boolean(startObj.date && !startObj.dateTime);
          const startTime = allDay
            ? `${startObj.date}T00:00:00.000Z`
            : startObj.dateTime
              ? new Date(startObj.dateTime).toISOString()
              : null;
          const endTime = allDay
            ? `${endObj.date ?? startObj.date}T00:00:00.000Z`
            : endObj.dateTime
              ? new Date(endObj.dateTime).toISOString()
              : startTime;
          if (!startTime || !endTime) continue;

          const ext = (raw.extendedProperties as { private?: Record<string, string> } | undefined)?.private ?? {};
          const existing =
            byGoogleKey.get(`${calendarId}::${gId}`) ??
            (ext.inpursuitEventId ? byId.get(ext.inpursuitEventId) : undefined) ??
            null;

          const remoteTitle = typeof raw.summary === 'string' && raw.summary.trim()
            ? raw.summary.trim()
            : existing?.title || 'Untitled event';
          const remoteDesc = typeof raw.description === 'string' ? raw.description : existing?.description;
          const remoteLoc = typeof raw.location === 'string' ? raw.location : existing?.location;
          const remoteTz = startObj.timeZone ?? existing?.timeZone ?? 'UTC';
          const remoteUpdated = typeof raw.updated === 'string' ? new Date(raw.updated).toISOString() : nowIso;

          if (existing && hasConcurrentSyncConflict(existing, {
            title: remoteTitle,
            description: remoteDesc,
            location: remoteLoc,
            startTime,
            endTime,
            allDay,
            timeZone: remoteTz,
            updatedAt: remoteUpdated,
            etag: typeof raw.etag === 'string' ? raw.etag : undefined,
          })) {
            conflicts += 1;
            byId.set(existing.id, {
              ...existing,
              syncStatus: 'conflict',
              syncConflict: {
                remote: {
                  title: remoteTitle,
                  description: remoteDesc,
                  location: remoteLoc,
                  startTime,
                  endTime,
                  allDay,
                  timeZone: remoteTz,
                  updatedAt: remoteUpdated,
                  etag: typeof raw.etag === 'string' ? raw.etag : undefined,
                },
                detectedAt: nowIso,
                reason: 'concurrent_edit',
              },
            });
            continue;
          }

          const id = existing?.id ?? ext.inpursuitEventId ?? `gcal-${calendarId.slice(0, 10).replace(/[^a-zA-Z0-9]/g, '')}-${gId}`;
          const mapped: CalendarEvent = {
            id,
            userId: params.userId ?? null,
            source: existing?.source ?? (ext.inpursuitSource === 'inpursuit' ? 'inpursuit' : 'google'),
            googleEventId: gId,
            googleCalendarId: calendarId,
            googleHtmlLink: typeof raw.htmlLink === 'string' ? raw.htmlLink : existing?.googleHtmlLink ?? null,
            etag: typeof raw.etag === 'string' ? raw.etag : existing?.etag ?? null,
            title: remoteTitle,
            description: remoteDesc,
            location: remoteLoc,
            startTime,
            endTime,
            allDay,
            timeZone: remoteTz,
            // Preserve InPursuit execution state & entity links
            category: existing?.category ?? ((ext.inpursuitCategory as CalendarEvent['category']) || 'external'),
            executionStatus: existing?.executionStatus ?? 'planned',
            completedAt: existing?.completedAt ?? null,
            linkedGoalId: existing?.linkedGoalId ?? ext.inpursuitGoalId ?? null,
            linkedProjectId: existing?.linkedProjectId ?? ext.inpursuitProjectId ?? null,
            linkedTaskId: existing?.linkedTaskId ?? ext.inpursuitTaskId ?? null,
            linkedHabitId: existing?.linkedHabitId ?? ext.inpursuitHabitId ?? null,
            recurrence: parseGoogleRRule(raw.recurrence as string[] | undefined) ?? existing?.recurrence ?? null,
            recurringEventId: typeof raw.recurringEventId === 'string' ? raw.recurringEventId : existing?.recurringEventId ?? null,
            color: existing?.color ?? null,
            syncStatus: 'synced',
            syncConflict: null,
            deleted: false,
            lastSyncedAt: nowIso,
            createdAt: existing?.createdAt ?? (typeof raw.created === 'string' ? new Date(raw.created).toISOString() : nowIso),
            updatedAt: remoteUpdated,
          };
          byId.set(mapped.id, mapped);
          byGoogleKey.set(`${calendarId}::${gId}`, mapped);
          pulled += 1;
        }

        pageToken = typeof payload.nextPageToken === 'string' ? payload.nextPageToken : undefined;
      } while (pageToken);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : `Could not sync calendar ${calendarId}.`);
    }
  }

  return {
    pulled,
    pushed,
    deleted,
    conflicts,
    fullSyncReset: false,
    syncedAt: nowIso,
    events: Array.from(byId.values()).filter(e => !e.deleted).sort((a, b) => a.startTime.localeCompare(b.startTime)),
    errors,
  };
}
