import type { CalendarEvent, CalendarListEntry } from '../../src/modules/calendar/types';
import { GOOGLE_CALENDAR_SCOPES } from '../../src/modules/calendar/types';
import { parseGoogleRRule, toGoogleRRule } from '../../src/modules/calendar/utils/timeUtils';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GOOGLE_CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';
const REQUEST_TIMEOUT_MS = 12_000;

export class GoogleCalendarApiError extends Error {
  status: number;
  code: string;
  retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'GoogleCalendarApiError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function getGoogleOAuthConfig(): GoogleOAuthConfig | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() ?? '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() ?? '';
  const redirectUri = process.env.GOOGLE_REDIRECT_URI?.trim() ?? '';
  if (!clientId || !clientSecret || !redirectUri) return null;
  return { clientId, clientSecret, redirectUri };
}

export function buildGoogleAuthUrl(params: {
  config: GoogleOAuthConfig;
  state: string;
  codeChallenge: string;
  loginHint?: string;
}): string {
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set('client_id', params.config.clientId);
  url.searchParams.set('redirect_uri', params.config.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', [...GOOGLE_CALENDAR_SCOPES, 'openid', 'email'].join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent select_account');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', params.state);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (params.loginHint) {
    url.searchParams.set('login_hint', params.loginHint);
  }
  return url.toString();
}

export interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
  token_type: string;
}

type FetchLike = typeof globalThis.fetch;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  fetchImpl: FetchLike = globalThis.fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    throw new GoogleCalendarApiError(
      504,
      isAbort ? 'GOOGLE_TIMEOUT' : 'GOOGLE_NETWORK_ERROR',
      isAbort ? 'Google Calendar request timed out.' : 'Unable to reach Google Calendar.',
      true,
    );
  } finally {
    clearTimeout(timer);
  }
}

async function parseJsonSafe(response: Response): Promise<Record<string, unknown>> {
  try {
    const data = await response.json();
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function mapGoogleError(status: number, payload: Record<string, unknown>, fallback: string): GoogleCalendarApiError {
  const errObj = payload.error;
  const errCode = typeof errObj === 'string'
    ? errObj
    : errObj && typeof errObj === 'object' && typeof (errObj as Record<string, unknown>).status === 'string'
      ? String((errObj as Record<string, unknown>).status)
      : 'GOOGLE_API_ERROR';

  if (errCode === 'invalid_grant' || status === 401) {
    return new GoogleCalendarApiError(
      401,
      'GOOGLE_AUTH_REVOKED',
      'Google Calendar authorization expired or was revoked. Please reconnect.',
      false,
    );
  }
  if (status === 410) {
    return new GoogleCalendarApiError(
      410,
      'SYNC_TOKEN_EXPIRED',
      'Calendar sync token expired; a full refresh is required.',
      true,
    );
  }
  if (status === 412) {
    return new GoogleCalendarApiError(
      412,
      'ETAG_CONFLICT',
      'The event was modified in Google Calendar concurrently.',
      false,
    );
  }
  if (status === 429 || status === 503 || status === 502 || status === 500) {
    return new GoogleCalendarApiError(status, errCode, fallback, true);
  }
  if (status === 404) {
    return new GoogleCalendarApiError(404, 'GOOGLE_NOT_FOUND', 'Google Calendar event not found.', false);
  }
  return new GoogleCalendarApiError(status, errCode, fallback, false);
}

export async function exchangeGoogleAuthCode(params: {
  config: GoogleOAuthConfig;
  code: string;
  codeVerifier: string;
  fetchImpl?: FetchLike;
}): Promise<GoogleTokenResponse> {
  const body = new URLSearchParams({
    client_id: params.config.clientId,
    client_secret: params.config.clientSecret,
    redirect_uri: params.config.redirectUri,
    grant_type: 'authorization_code',
    code: params.code,
    code_verifier: params.codeVerifier,
  });
  const res = await fetchWithTimeout(
    GOOGLE_TOKEN_ENDPOINT,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
    params.fetchImpl,
  );
  const payload = await parseJsonSafe(res);
  if (!res.ok || typeof payload.access_token !== 'string') {
    throw mapGoogleError(res.status, payload, 'Failed to exchange Google authorization code.');
  }
  return payload as unknown as GoogleTokenResponse;
}

export async function refreshGoogleAccessToken(params: {
  config: GoogleOAuthConfig;
  refreshToken: string;
  fetchImpl?: FetchLike;
}): Promise<GoogleTokenResponse> {
  const body = new URLSearchParams({
    client_id: params.config.clientId,
    client_secret: params.config.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: params.refreshToken,
  });
  const res = await fetchWithTimeout(
    GOOGLE_TOKEN_ENDPOINT,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
    params.fetchImpl,
  );
  const payload = await parseJsonSafe(res);
  if (!res.ok || typeof payload.access_token !== 'string') {
    throw mapGoogleError(res.status, payload, 'Failed to refresh Google Calendar access token.');
  }
  return payload as unknown as GoogleTokenResponse;
}

export async function revokeGoogleToken(token: string, fetchImpl?: FetchLike): Promise<void> {
  const body = new URLSearchParams({ token });
  await fetchWithTimeout(
    GOOGLE_REVOKE_ENDPOINT,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
    fetchImpl,
  ).catch(() => undefined);
}

export async function fetchGoogleAccountEmail(
  accessToken: string,
  fetchImpl?: FetchLike,
): Promise<string | null> {
  const res = await fetchWithTimeout(
    GOOGLE_USERINFO_ENDPOINT,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    },
    fetchImpl,
  );
  if (!res.ok) return null;
  const payload = await parseJsonSafe(res);
  return typeof payload.email === 'string' ? payload.email : null;
}

export async function listGoogleCalendars(
  accessToken: string,
  fetchImpl?: FetchLike,
): Promise<CalendarListEntry[]> {
  const entries: CalendarListEntry[] = [];
  let pageToken: string | undefined;

  do {
    const url = new URL(`${GOOGLE_CALENDAR_API_BASE}/users/me/calendarList`);
    url.searchParams.set('maxResults', '100');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetchWithTimeout(
      url.toString(),
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      },
      fetchImpl,
    );
    const payload = await parseJsonSafe(res);
    if (!res.ok) {
      throw mapGoogleError(res.status, payload, 'Failed to list Google calendars.');
    }
    const items = Array.isArray(payload.items) ? payload.items : [];
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      if (typeof item.id !== 'string') continue;
      entries.push({
        id: item.id,
        summary: typeof item.summary === 'string' ? item.summary : 'Untitled calendar',
        description: typeof item.description === 'string' ? item.description : undefined,
        primary: Boolean(item.primary),
        backgroundColor: typeof item.backgroundColor === 'string' ? item.backgroundColor : undefined,
        timeZone: typeof item.timeZone === 'string' ? item.timeZone : undefined,
        accessRole: (item.accessRole as CalendarListEntry['accessRole']) ?? undefined,
      });
    }
    pageToken = typeof payload.nextPageToken === 'string' ? payload.nextPageToken : undefined;
  } while (pageToken);

  return entries;
}

export interface GoogleRawEvent {
  id?: string;
  status?: string;
  etag?: string;
  htmlLink?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  recurrence?: string[];
  recurringEventId?: string;
  updated?: string;
  created?: string;
  extendedProperties?: {
    private?: Record<string, string>;
  };
  reminders?: {
    useDefault?: boolean;
    overrides?: Array<{ method?: string; minutes?: number }>;
  };
}

export interface ListGoogleEventsResult {
  items: GoogleRawEvent[];
  nextSyncToken: string | null;
}

export async function listGoogleEvents(params: {
  accessToken: string;
  calendarId: string;
  syncToken?: string | null;
  timeMin?: string;
  timeMax?: string;
  singleEvents?: boolean;
  fetchImpl?: FetchLike;
}): Promise<ListGoogleEventsResult> {
  const items: GoogleRawEvent[] = [];
  let pageToken: string | undefined;
  let nextSyncToken: string | null = null;

  do {
    const url = new URL(
      `${GOOGLE_CALENDAR_API_BASE}/calendars/${encodeURIComponent(params.calendarId)}/events`,
    );
    url.searchParams.set('maxResults', '250');
    url.searchParams.set('showDeleted', params.syncToken ? 'true' : 'false');

    if (params.syncToken) {
      url.searchParams.set('syncToken', params.syncToken);
    } else {
      url.searchParams.set('singleEvents', params.singleEvents === false ? 'false' : 'true');
      if (params.timeMin) url.searchParams.set('timeMin', params.timeMin);
      if (params.timeMax) url.searchParams.set('timeMax', params.timeMax);
    }
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetchWithTimeout(
      url.toString(),
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${params.accessToken}` },
      },
      params.fetchImpl,
    );
    const payload = await parseJsonSafe(res);
    if (!res.ok) {
      throw mapGoogleError(res.status, payload, 'Failed to fetch Google Calendar events.');
    }
    const pageItems = Array.isArray(payload.items) ? (payload.items as GoogleRawEvent[]) : [];
    items.push(...pageItems);
    pageToken = typeof payload.nextPageToken === 'string' ? payload.nextPageToken : undefined;
    if (typeof payload.nextSyncToken === 'string') {
      nextSyncToken = payload.nextSyncToken;
    }
  } while (pageToken);

  return { items, nextSyncToken };
}

export function toGoogleEventPayload(event: CalendarEvent): Record<string, unknown> {
  const payload: Record<string, unknown> = {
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
    payload.start = { date: event.startTime.slice(0, 10) };
    payload.end = { date: event.endTime.slice(0, 10) };
  } else {
    payload.start = {
      dateTime: new Date(event.startTime).toISOString(),
      timeZone: event.timeZone || 'UTC',
    };
    payload.end = {
      dateTime: new Date(event.endTime).toISOString(),
      timeZone: event.timeZone || 'UTC',
    };
  }

  const rrule = toGoogleRRule(event.recurrence);
  if (rrule?.length) {
    payload.recurrence = rrule;
  }

  if (event.remindersMinutes?.length) {
    payload.reminders = {
      useDefault: false,
      overrides: event.remindersMinutes.slice(0, 5).map(minutes => ({
        method: 'popup',
        minutes: Math.max(0, Math.min(40_320, Math.round(minutes))),
      })),
    };
  }

  return payload;
}

export function mapGoogleEventToCalendarEvent(params: {
  raw: GoogleRawEvent;
  calendarId: string;
  userId?: string | null;
  existing?: CalendarEvent | null;
  nowIso?: string;
}): CalendarEvent | null {
  const { raw, calendarId, userId = null, existing = null, nowIso = new Date().toISOString() } = params;
  if (!raw.id || raw.status === 'cancelled') return null;

  const isAllDay = Boolean(raw.start?.date && !raw.start?.dateTime);
  const startTime = isAllDay
    ? `${raw.start!.date}T00:00:00.000Z`
    : raw.start?.dateTime
      ? new Date(raw.start.dateTime).toISOString()
      : null;
  const endTime = isAllDay
    ? `${raw.end?.date ?? raw.start!.date}T00:00:00.000Z`
    : raw.end?.dateTime
      ? new Date(raw.end.dateTime).toISOString()
      : startTime;

  if (!startTime || !endTime) return null;

  const priv = raw.extendedProperties?.private ?? {};
  const id = existing?.id ?? priv.inpursuitEventId ?? `gcal-${calendarId.slice(0, 12).replace(/[^a-zA-Z0-9]/g, '')}-${raw.id}`;

  const rawUpdated = raw.updated ? new Date(raw.updated).toISOString() : nowIso;
  const rawCreated = raw.created ? new Date(raw.created).toISOString() : nowIso;

  return {
    id,
    userId,
    source: existing?.source ?? (priv.inpursuitSource === 'inpursuit' ? 'inpursuit' : 'google'),
    googleEventId: raw.id,
    googleCalendarId: calendarId,
    googleHtmlLink: raw.htmlLink ?? existing?.googleHtmlLink ?? null,
    etag: raw.etag ?? existing?.etag ?? null,
    title: raw.summary?.trim() || existing?.title || 'Untitled event',
    description: raw.description ?? existing?.description,
    location: raw.location ?? existing?.location,
    startTime,
    endTime,
    allDay: isAllDay,
    timeZone: raw.start?.timeZone ?? existing?.timeZone ?? 'UTC',
    // Preserve InPursuit execution state & links strictly independent from Google event status
    category: existing?.category ?? ((priv.inpursuitCategory as CalendarEvent['category']) || 'external'),
    executionStatus: existing?.executionStatus ?? 'planned',
    completedAt: existing?.completedAt ?? null,
    linkedGoalId: existing?.linkedGoalId ?? priv.inpursuitGoalId ?? null,
    linkedProjectId: existing?.linkedProjectId ?? priv.inpursuitProjectId ?? null,
    linkedTaskId: existing?.linkedTaskId ?? priv.inpursuitTaskId ?? null,
    linkedHabitId: existing?.linkedHabitId ?? priv.inpursuitHabitId ?? null,
    recurrence: parseGoogleRRule(raw.recurrence) ?? existing?.recurrence ?? null,
    recurringEventId: raw.recurringEventId ?? existing?.recurringEventId ?? null,
    color: existing?.color ?? null,
    remindersMinutes: existing?.remindersMinutes ?? (
      raw.reminders?.overrides?.map(o => Number(o.minutes)).filter(n => Number.isFinite(n)) ?? undefined
    ),
    syncStatus: 'synced',
    syncConflict: null,
    deleted: false,
    lastSyncedAt: nowIso,
    createdAt: existing?.createdAt ?? rawCreated,
    updatedAt: rawUpdated,
  };
}

export async function createGoogleEvent(params: {
  accessToken: string;
  calendarId: string;
  event: CalendarEvent;
  fetchImpl?: FetchLike;
}): Promise<GoogleRawEvent> {
  const url = `${GOOGLE_CALENDAR_API_BASE}/calendars/${encodeURIComponent(params.calendarId)}/events`;
  const res = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(toGoogleEventPayload(params.event)),
    },
    params.fetchImpl,
  );
  const payload = await parseJsonSafe(res);
  if (!res.ok) {
    throw mapGoogleError(res.status, payload, 'Failed to create event in Google Calendar.');
  }
  return payload as GoogleRawEvent;
}

export async function updateGoogleEvent(params: {
  accessToken: string;
  calendarId: string;
  googleEventId: string;
  event: CalendarEvent;
  ifMatchEtag?: string | null;
  fetchImpl?: FetchLike;
}): Promise<GoogleRawEvent> {
  const url = `${GOOGLE_CALENDAR_API_BASE}/calendars/${encodeURIComponent(params.calendarId)}/events/${encodeURIComponent(params.googleEventId)}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.accessToken}`,
    'Content-Type': 'application/json',
  };
  if (params.ifMatchEtag) {
    headers['If-Match'] = params.ifMatchEtag;
  }
  const res = await fetchWithTimeout(
    url,
    {
      method: 'PATCH',
      headers,
      body: JSON.stringify(toGoogleEventPayload(params.event)),
    },
    params.fetchImpl,
  );
  const payload = await parseJsonSafe(res);
  if (!res.ok) {
    throw mapGoogleError(res.status, payload, 'Failed to update event in Google Calendar.');
  }
  return payload as GoogleRawEvent;
}

export async function deleteGoogleEvent(params: {
  accessToken: string;
  calendarId: string;
  googleEventId: string;
  fetchImpl?: FetchLike;
}): Promise<void> {
  const url = `${GOOGLE_CALENDAR_API_BASE}/calendars/${encodeURIComponent(params.calendarId)}/events/${encodeURIComponent(params.googleEventId)}`;
  const res = await fetchWithTimeout(
    url,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${params.accessToken}` },
    },
    params.fetchImpl,
  );
  if (res.status === 404 || res.status === 410) return;
  if (!res.ok) {
    const payload = await parseJsonSafe(res);
    throw mapGoogleError(res.status, payload, 'Failed to delete event from Google Calendar.');
  }
}

export async function watchGoogleCalendarEvents(params: {
  accessToken: string;
  calendarId: string;
  channelId: string;
  channelToken: string;
  webhookUrl: string;
  fetchImpl?: FetchLike;
}): Promise<{ resourceId: string; expiration?: string }> {
  const url = `${GOOGLE_CALENDAR_API_BASE}/calendars/${encodeURIComponent(params.calendarId)}/events/watch`;
  const res = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id: params.channelId,
        type: 'web_hook',
        address: params.webhookUrl,
        token: params.channelToken,
      }),
    },
    params.fetchImpl,
  );
  const payload = await parseJsonSafe(res);
  if (!res.ok || typeof payload.resourceId !== 'string') {
    throw mapGoogleError(res.status, payload, 'Failed to register Google Calendar push channel.');
  }
  return {
    resourceId: payload.resourceId,
    expiration: typeof payload.expiration === 'string' ? payload.expiration : undefined,
  };
}

export async function stopGoogleWatchChannel(params: {
  accessToken: string;
  channelId: string;
  resourceId: string;
  fetchImpl?: FetchLike;
}): Promise<void> {
  await fetchWithTimeout(
    `${GOOGLE_CALENDAR_API_BASE}/channels/stop`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id: params.channelId,
        resourceId: params.resourceId,
      }),
    },
    params.fetchImpl,
  ).catch(() => undefined);
}
