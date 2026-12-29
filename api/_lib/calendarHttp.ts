import { z } from 'zod';
import type { CalendarEvent } from '../../src/modules/calendar/types';
import {
  CalendarServiceError,
  completeGoogleOAuthCallback,
  createGoogleConnectUrl,
  deleteUserCalendarEvent,
  disconnectGoogleCalendar,
  getCalendarsForUser,
  getCalendarStatus,
  listUserCalendarEvents,
  resolveUserEventConflict,
  syncUserCalendars,
  updateCalendarPreferences,
  upsertUserCalendarEvent,
  validateWebhookChannel,
} from './calendarService';
import { GoogleCalendarApiError } from './googleCalendarClient';
import {
  checkSharedUserRateLimit,
  ImportHttpError,
  verifyImportRequestAuth,
  verifyOptionalAppCheck,
  type HttpResponseResult,
} from './importAuth';

export const MAX_CALENDAR_REQUEST_BYTES = 64 * 1024;

const CALENDAR_RATE_LIMIT = {
  maxRequests: 60,
  windowMs: 60 * 1000,
  scope: 'calendar',
};

const CalendarRecurrenceSchema = z.object({
  frequency: z.enum(['none', 'daily', 'weekdays', 'weekly']),
  interval: z.number().int().min(1).max(52).optional(),
  byWeekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  rrule: z.string().max(240).optional(),
}).nullable().optional();

export const CalendarEventInputSchema = z.object({
  id: z.string().min(1).max(160).optional(),
  source: z.enum(['inpursuit', 'google', 'local']).default('inpursuit'),
  googleEventId: z.string().max(240).nullable().optional(),
  googleCalendarId: z.string().max(240).nullable().optional(),
  googleHtmlLink: z.string().url().max(500).nullable().optional(),
  etag: z.string().max(200).nullable().optional(),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4000).optional(),
  location: z.string().max(400).optional(),
  startTime: z.string().datetime({ offset: true }),
  endTime: z.string().datetime({ offset: true }),
  allDay: z.boolean().default(false),
  timeZone: z.string().min(1).max(80).default('UTC'),
  category: z.enum(['deep_work', 'meeting', 'habit', 'task', 'review', 'personal', 'break', 'external']).default('deep_work'),
  executionStatus: z.enum(['planned', 'in_progress', 'completed', 'skipped', 'missed']).default('planned'),
  completedAt: z.string().datetime({ offset: true }).nullable().optional(),
  linkedGoalId: z.string().max(128).nullable().optional(),
  linkedProjectId: z.string().max(128).nullable().optional(),
  linkedTaskId: z.string().max(128).nullable().optional(),
  linkedHabitId: z.string().max(128).nullable().optional(),
  recurrence: CalendarRecurrenceSchema,
  color: z.string().max(32).nullable().optional(),
  remindersMinutes: z.array(z.number().int().min(0).max(40_320)).max(5).optional(),
  pushToGoogle: z.boolean().optional(),
}).refine(
  data => new Date(data.endTime).getTime() >= new Date(data.startTime).getTime(),
  { message: 'End time must be after or equal to start time.' },
);

const CalendarPreferencesSchema = z.object({
  defaultCalendarId: z.string().min(1).max(240).optional(),
  selectedCalendarIds: z.array(z.string().min(1).max(240)).max(30).optional(),
  syncEnabled: z.boolean().optional(),
});

const ResolveConflictSchema = z.object({
  resolution: z.enum(['keep_local', 'accept_remote']),
});

export interface CalendarHttpRequest {
  method?: string;
  path: string; // e.g. 'status', 'events', 'events/abc', 'google/connect'
  query?: Record<string, string | string[] | undefined>;
  headers?: Record<string, string | string[] | undefined>;
  body?: unknown;
}

function getHeader(headers: CalendarHttpRequest['headers'], key: string): string | undefined {
  if (!headers) return undefined;
  const val = headers[key] ?? headers[key.toLowerCase()];
  return Array.isArray(val) ? val[0] : val;
}

function getQueryParam(query: CalendarHttpRequest['query'], key: string): string | undefined {
  if (!query) return undefined;
  const val = query[key];
  return Array.isArray(val) ? val[0] : val;
}

function baseHeaders(): Record<string, string> {
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
}

function errorResponse(status: number, code: string, message: string, retryable = false): HttpResponseResult {
  return {
    status,
    headers: baseHeaders(),
    body: { error: message, code, retryable },
  };
}

function mapCaughtError(err: unknown): HttpResponseResult {
  if (err instanceof CalendarServiceError || err instanceof GoogleCalendarApiError) {
    return errorResponse(err.status, err.code, err.message, err.retryable);
  }
  if (err instanceof ImportHttpError) {
    return errorResponse(err.status, 'UNAUTHORIZED', err.message, false);
  }
  return errorResponse(500, 'CALENDAR_INTERNAL_ERROR', 'Calendar request failed unexpectedly.', true);
}

async function authenticate(req: CalendarHttpRequest) {
  await verifyOptionalAppCheck(getHeader(req.headers, 'x-firebase-appcheck'));
  const user = await verifyImportRequestAuth(getHeader(req.headers, 'authorization'));
  const limit = await checkSharedUserRateLimit(user.uid, Date.now(), CALENDAR_RATE_LIMIT);
  if (!limit.allowed) {
    throw new ImportHttpError(429, `Too many calendar requests. Retry in ${limit.retryAfterSeconds}s.`);
  }
  return user;
}

export async function handleCalendarHttp(req: CalendarHttpRequest): Promise<HttpResponseResult> {
  const method = (req.method ?? 'GET').toUpperCase();
  const normalizedPath = req.path.replace(/^\/+|\/+$/g, '');
  const headers = baseHeaders();

  try {
    // 1) OAuth callback (browser redirect from Google — authenticated by single-use state + PKCE, NOT Bearer header)
    if (normalizedPath === 'google/callback' && method === 'GET') {
      const oauthError = getQueryParam(req.query, 'error');
      if (oauthError) {
        return {
          status: 302,
          headers: { ...headers, Location: '/?calendar=denied' },
          body: null,
        };
      }
      const code = getQueryParam(req.query, 'code');
      const state = getQueryParam(req.query, 'state');
      if (!code || !state) {
        return errorResponse(400, 'MISSING_OAUTH_PARAMS', 'Missing code or state parameter.');
      }
      await completeGoogleOAuthCallback({ code, state });
      return {
        status: 302,
        headers: { ...headers, Location: '/?calendar=connected' },
        body: null,
      };
    }

    // 2) Google Calendar push webhook (authenticated via channel ID + hashed token verified in Firestore)
    if (normalizedPath === 'webhook' && method === 'POST') {
      const channelId = getHeader(req.headers, 'x-goog-channel-id') ?? '';
      const channelToken = getHeader(req.headers, 'x-goog-channel-token') ?? '';
      const resourceState = getHeader(req.headers, 'x-goog-resource-state') ?? '';
      if (!channelId || !channelToken) {
        return errorResponse(401, 'INVALID_WEBHOOK', 'Missing webhook verification headers.');
      }
      const verified = await validateWebhookChannel({ channelId, channelToken });
      if (!verified) {
        return errorResponse(401, 'INVALID_WEBHOOK', 'Webhook channel verification failed.');
      }
      if (resourceState === 'sync') {
        return { status: 200, headers, body: { ok: true, state: 'sync' } };
      }
      await syncUserCalendars({ uid: verified.uid });
      return { status: 200, headers, body: { ok: true, state: resourceState || 'exists' } };
    }

    // 3) All remaining endpoints require verified Firebase ID token
    const user = await authenticate(req);

    if (normalizedPath === 'status' && method === 'GET') {
      const status = await getCalendarStatus(user.uid);
      return { status: 200, headers, body: status };
    }

    if (normalizedPath === 'google/connect' && method === 'POST') {
      const result = await createGoogleConnectUrl({ uid: user.uid, email: user.email });
      return { status: 200, headers, body: result };
    }

    if (normalizedPath === 'google/disconnect' && method === 'POST') {
      const connection = await disconnectGoogleCalendar(user.uid);
      return { status: 200, headers, body: connection };
    }

    if (normalizedPath === 'calendars' && method === 'GET') {
      const refresh = getQueryParam(req.query, 'refresh') === '1';
      const calendars = await getCalendarsForUser(user.uid, refresh);
      return { status: 200, headers, body: { calendars } };
    }

    if (normalizedPath === 'calendars' && (method === 'PATCH' || method === 'PUT')) {
      const parsed = CalendarPreferencesSchema.safeParse(req.body);
      if (!parsed.success) {
        return errorResponse(400, 'INVALID_REQUEST', parsed.error.issues[0]?.message ?? 'Invalid calendar settings.');
      }
      const connection = await updateCalendarPreferences(user.uid, parsed.data);
      return { status: 200, headers, body: connection };
    }

    if (normalizedPath === 'sync' && method === 'POST') {
      const fullSync = Boolean(
        req.body && typeof req.body === 'object' && (req.body as Record<string, unknown>).fullSync,
      );
      const result = await syncUserCalendars({ uid: user.uid, fullSync });
      return { status: 200, headers, body: result };
    }

    if (normalizedPath === 'events' && method === 'GET') {
      const timeMin = getQueryParam(req.query, 'timeMin');
      const timeMax = getQueryParam(req.query, 'timeMax');
      const events = await listUserCalendarEvents({ uid: user.uid, timeMin, timeMax });
      return { status: 200, headers, body: { events } };
    }

    if (normalizedPath === 'events' && method === 'POST') {
      const parsed = CalendarEventInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return errorResponse(400, 'INVALID_REQUEST', parsed.error.issues[0]?.message ?? 'Invalid event payload.');
      }
      const { pushToGoogle, ...data } = parsed.data;
      const nowIso = new Date().toISOString();
      const event: CalendarEvent = {
        ...data,
        id: data.id || `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        userId: user.uid,
        syncStatus: pushToGoogle ? 'pending_push' : 'local_only',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const saved = await upsertUserCalendarEvent({ uid: user.uid, event, pushToGoogle });
      return { status: 201, headers, body: { event: saved } };
    }

    const resolveMatch = normalizedPath.match(/^events\/([^/]+)\/resolve-conflict$/);
    if (resolveMatch && method === 'POST') {
      const parsed = ResolveConflictSchema.safeParse(req.body);
      if (!parsed.success) {
        return errorResponse(400, 'INVALID_REQUEST', 'Resolution must be keep_local or accept_remote.');
      }
      const event = await resolveUserEventConflict({
        uid: user.uid,
        eventId: decodeURIComponent(resolveMatch[1]),
        resolution: parsed.data.resolution,
      });
      return { status: 200, headers, body: { event } };
    }

    const eventMatch = normalizedPath.match(/^events\/([^/]+)$/);
    if (eventMatch) {
      const eventId = decodeURIComponent(eventMatch[1]);
      if (method === 'PATCH' || method === 'PUT') {
        const parsed = CalendarEventInputSchema.safeParse({
          ...(req.body && typeof req.body === 'object' ? req.body : {}),
          id: eventId,
        });
        if (!parsed.success) {
          return errorResponse(400, 'INVALID_REQUEST', parsed.error.issues[0]?.message ?? 'Invalid event payload.');
        }
        const { pushToGoogle, ...data } = parsed.data;
        const nowIso = new Date().toISOString();
        const saved = await upsertUserCalendarEvent({
          uid: user.uid,
          event: {
            ...data,
            id: eventId,
            userId: user.uid,
            syncStatus: pushToGoogle ? 'pending_push' : 'local_only',
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          pushToGoogle,
        });
        return { status: 200, headers, body: { event: saved } };
      }

      if (method === 'DELETE') {
        const deleteFromGoogle = getQueryParam(req.query, 'deleteFromGoogle') === '1';
        const result = await deleteUserCalendarEvent({
          uid: user.uid,
          eventId,
          deleteFromGoogle,
        });
        return { status: 200, headers, body: result };
      }
    }

    return errorResponse(404, 'NOT_FOUND', 'Calendar API endpoint not found.');
  } catch (err) {
    return mapCaughtError(err);
  }
}
