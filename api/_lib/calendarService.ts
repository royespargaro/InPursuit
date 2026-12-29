import { randomUUID } from 'node:crypto';
import type {
  CalendarConnectionPublic,
  CalendarEvent,
  CalendarListEntry,
  CalendarSyncResult,
} from '../../src/modules/calendar/types';
import { GOOGLE_CALENDAR_SCOPES } from '../../src/modules/calendar/types';
import {
  hasConcurrentSyncConflict,
  resolveSyncConflict,
  type SyncConflictResolution,
} from '../../src/modules/calendar/utils/conflictEngine';
import {
  decryptSecret,
  encryptSecret,
  generateOAuthState,
  generatePkcePair,
  hashOpaqueToken,
  isEncryptionKeyConfigured,
  safeEqual,
} from './calendarCrypto';
import { getFirebaseAdmin } from './firebaseAdmin';
import {
  buildGoogleAuthUrl,
  createGoogleEvent,
  deleteGoogleEvent,
  exchangeGoogleAuthCode,
  fetchGoogleAccountEmail,
  getGoogleOAuthConfig,
  GoogleCalendarApiError,
  listGoogleCalendars,
  listGoogleEvents,
  mapGoogleEventToCalendarEvent,
  refreshGoogleAccessToken,
  revokeGoogleToken,
  stopGoogleWatchChannel,
  updateGoogleEvent,
  watchGoogleCalendarEvents,
} from './googleCalendarClient';

export const CALENDAR_CONNECTIONS_COLLECTION = 'calendarConnections';
export const CALENDAR_OAUTH_STATES_COLLECTION = 'calendarOAuthStates';
export const CALENDAR_SYNC_STATE_COLLECTION = 'calendarSyncState';
export const CALENDAR_EVENTS_COLLECTION = 'calendarEvents';

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_PAST_DAYS = 30;
const DEFAULT_FUTURE_DAYS = 90;

export interface CalendarConnectionRecord {
  uid: string;
  provider: 'google';
  status: 'connected' | 'disconnected' | 'revoked' | 'error';
  email?: string | null;
  encryptedRefreshToken?: string | null;
  accessTokenExpiresAt?: number | null;
  scopes: string[];
  defaultCalendarId: string;
  selectedCalendarIds: string[];
  calendars: CalendarListEntry[];
  syncEnabled: boolean;
  lastSyncedAt?: string | null;
  lastError?: string | null;
  updatedAt: string;
}

export interface CalendarOAuthStateRecord {
  uid: string;
  codeVerifier: string;
  expiresAtMs: number;
  used: boolean;
  createdAt: string;
}

export interface CalendarSyncStateRecord {
  calendarId: string;
  syncToken?: string | null;
  channelId?: string | null;
  channelTokenHash?: string | null;
  resourceId?: string | null;
  channelExpiration?: string | null;
  lastSyncedAt?: string | null;
}

export class CalendarServiceError extends Error {
  status: number;
  code: string;
  retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'CalendarServiceError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export function isServerCalendarConfigured(): boolean {
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT?.trim() &&
    getGoogleOAuthConfig() &&
    isEncryptionKeyConfigured(),
  );
}

function getDb() {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT?.trim()) {
    throw new CalendarServiceError(
      503,
      'CALENDAR_UNCONFIGURED',
      'Server-side calendar storage requires FIREBASE_SERVICE_ACCOUNT.',
      false,
    );
  }
  return getFirebaseAdmin().db;
}

function toPublicConnection(record: CalendarConnectionRecord | null): CalendarConnectionPublic {
  const serverConfigured = isServerCalendarConfigured();
  if (!record || record.status === 'disconnected') {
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
      lastError: record?.lastError ?? null,
      scopes: [],
    };
  }
  return {
    connected: record.status === 'connected',
    mode: record.status === 'connected' ? 'server_oauth' : 'disconnected',
    status: record.status,
    email: record.email ?? null,
    defaultCalendarId: record.defaultCalendarId || 'primary',
    selectedCalendarIds: record.selectedCalendarIds?.length ? record.selectedCalendarIds : ['primary'],
    calendars: record.calendars ?? [],
    syncEnabled: Boolean(record.syncEnabled),
    serverConfigured,
    canCreateSecondaryCalendar: false,
    lastSyncedAt: record.lastSyncedAt ?? null,
    lastError: record.lastError ?? null,
    scopes: record.scopes ?? [...GOOGLE_CALENDAR_SCOPES],
  };
}

export async function getCalendarStatus(uid: string): Promise<CalendarConnectionPublic> {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT?.trim()) {
    return toPublicConnection(null);
  }
  const db = getDb();
  const snap = await db.collection(CALENDAR_CONNECTIONS_COLLECTION).doc(uid).get();
  return toPublicConnection(snap.exists ? (snap.data() as CalendarConnectionRecord) : null);
}

export async function createGoogleConnectUrl(params: {
  uid: string;
  email?: string;
  nowMs?: number;
}): Promise<{ authorizationUrl: string; expiresAt: string }> {
  const config = getGoogleOAuthConfig();
  if (!config || !isEncryptionKeyConfigured()) {
    throw new CalendarServiceError(
      503,
      'CALENDAR_UNCONFIGURED',
      'Google Calendar OAuth server environment variables are not configured yet.',
      false,
    );
  }
  const db = getDb();
  const state = generateOAuthState();
  const stateHash = hashOpaqueToken(state);
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const nowMs = params.nowMs ?? Date.now();
  const expiresAtMs = nowMs + OAUTH_STATE_TTL_MS;

  const stateRecord: CalendarOAuthStateRecord = {
    uid: params.uid,
    codeVerifier,
    expiresAtMs,
    used: false,
    createdAt: new Date(nowMs).toISOString(),
  };

  await db.collection(CALENDAR_OAUTH_STATES_COLLECTION).doc(stateHash).set(stateRecord);

  const authorizationUrl = buildGoogleAuthUrl({
    config,
    state,
    codeChallenge,
    loginHint: params.email,
  });
  return { authorizationUrl, expiresAt: new Date(expiresAtMs).toISOString() };
}

export async function completeGoogleOAuthCallback(params: {
  code: string;
  state: string;
  nowMs?: number;
}): Promise<{ uid: string; connection: CalendarConnectionPublic }> {
  const config = getGoogleOAuthConfig();
  if (!config || !isEncryptionKeyConfigured()) {
    throw new CalendarServiceError(
      503,
      'CALENDAR_UNCONFIGURED',
      'Google Calendar OAuth server environment variables are not configured yet.',
      false,
    );
  }
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const stateHash = hashOpaqueToken(params.state);
  const stateRef = db.collection(CALENDAR_OAUTH_STATES_COLLECTION).doc(stateHash);

  const stateData = await db.runTransaction(async tx => {
    const snap = await tx.get(stateRef);
    if (!snap.exists) {
      throw new CalendarServiceError(400, 'INVALID_OAUTH_STATE', 'Invalid or unrecognized OAuth state.');
    }
    const record = snap.data() as CalendarOAuthStateRecord;
    if (record.used) {
      throw new CalendarServiceError(400, 'OAUTH_STATE_REUSED', 'This authorization link was already used.');
    }
    if (record.expiresAtMs < nowMs) {
      throw new CalendarServiceError(400, 'OAUTH_STATE_EXPIRED', 'Authorization session expired. Please try again.');
    }
    tx.update(stateRef, { used: true });
    return record;
  });

  const tokens = await exchangeGoogleAuthCode({
    config,
    code: params.code,
    codeVerifier: stateData.codeVerifier,
  });

  const existingSnap = await db.collection(CALENDAR_CONNECTIONS_COLLECTION).doc(stateData.uid).get();
  const existing = existingSnap.exists ? (existingSnap.data() as CalendarConnectionRecord) : null;

  const encryptedRefreshToken = tokens.refresh_token
    ? encryptSecret(tokens.refresh_token)
    : existing?.encryptedRefreshToken ?? null;

  if (!encryptedRefreshToken) {
    throw new CalendarServiceError(
      400,
      'MISSING_REFRESH_TOKEN',
      'Google did not return offline access. Please reconnect and approve calendar permissions.',
    );
  }

  const email = await fetchGoogleAccountEmail(tokens.access_token);
  const calendars = await listGoogleCalendars(tokens.access_token);
  const primaryCal = calendars.find(c => c.primary) ?? calendars[0];
  const defaultCalendarId = primaryCal?.id ?? 'primary';

  const record: CalendarConnectionRecord = {
    uid: stateData.uid,
    provider: 'google',
    status: 'connected',
    email: email ?? existing?.email ?? null,
    encryptedRefreshToken,
    accessTokenExpiresAt: nowMs + tokens.expires_in * 1000,
    scopes: tokens.scope ? tokens.scope.split(/\s+/).filter(Boolean) : [...GOOGLE_CALENDAR_SCOPES],
    defaultCalendarId: existing?.defaultCalendarId && calendars.some(c => c.id === existing.defaultCalendarId)
      ? existing.defaultCalendarId
      : defaultCalendarId,
    selectedCalendarIds: existing?.selectedCalendarIds?.length
      ? existing.selectedCalendarIds.filter(id => calendars.some(c => c.id === id))
      : [defaultCalendarId],
    calendars,
    syncEnabled: true,
    lastSyncedAt: existing?.lastSyncedAt ?? null,
    lastError: null,
    updatedAt: new Date(nowMs).toISOString(),
  };

  if (record.selectedCalendarIds.length === 0) {
    record.selectedCalendarIds = [defaultCalendarId];
  }

  await db.collection(CALENDAR_CONNECTIONS_COLLECTION).doc(stateData.uid).set(record);
  await tryRegisterWatchChannel(stateData.uid, tokens.access_token, record.defaultCalendarId);

  return { uid: stateData.uid, connection: toPublicConnection(record) };
}

async function getAccessTokenForUser(uid: string): Promise<{
  accessToken: string;
  connection: CalendarConnectionRecord;
}> {
  const config = getGoogleOAuthConfig();
  if (!config || !isEncryptionKeyConfigured()) {
    throw new CalendarServiceError(
      503,
      'CALENDAR_UNCONFIGURED',
      'Google Calendar server credentials are not configured.',
    );
  }
  const db = getDb();
  const ref = db.collection(CALENDAR_CONNECTIONS_COLLECTION).doc(uid);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new CalendarServiceError(404, 'CALENDAR_NOT_CONNECTED', 'Google Calendar is not connected.');
  }
  const connection = snap.data() as CalendarConnectionRecord;
  if (connection.status !== 'connected' || !connection.encryptedRefreshToken) {
    throw new CalendarServiceError(
      401,
      'GOOGLE_AUTH_REVOKED',
      'Google Calendar authorization expired or was revoked. Please reconnect.',
    );
  }

  const refreshToken = decryptSecret(connection.encryptedRefreshToken);
  try {
    const tokens = await refreshGoogleAccessToken({ config, refreshToken });
    return { accessToken: tokens.access_token, connection };
  } catch (err) {
    if (err instanceof GoogleCalendarApiError && err.code === 'GOOGLE_AUTH_REVOKED') {
      await ref.update({
        status: 'revoked',
        lastError: err.message,
        updatedAt: new Date().toISOString(),
      });
    }
    throw err;
  }
}

export async function disconnectGoogleCalendar(uid: string): Promise<CalendarConnectionPublic> {
  const db = getDb();
  const ref = db.collection(CALENDAR_CONNECTIONS_COLLECTION).doc(uid);
  const snap = await ref.get();
  if (!snap.exists) {
    return toPublicConnection(null);
  }
  const record = snap.data() as CalendarConnectionRecord;

  // Attempt best-effort watch stop & token revocation; never delete InPursuit goals/tasks/habits/projects.
  if (record.encryptedRefreshToken && getGoogleOAuthConfig() && isEncryptionKeyConfigured()) {
    try {
      const refreshToken = decryptSecret(record.encryptedRefreshToken);
      const { accessToken } = await getAccessTokenForUser(uid).catch(() => ({ accessToken: '' }));
      if (accessToken) {
        const syncSnap = await db
          .collection(CALENDAR_SYNC_STATE_COLLECTION)
          .doc(uid)
          .collection('calendars')
          .get();
        for (const doc of syncSnap.docs) {
          const st = doc.data() as CalendarSyncStateRecord;
          if (st.channelId && st.resourceId) {
            await stopGoogleWatchChannel({
              accessToken,
              channelId: st.channelId,
              resourceId: st.resourceId,
            });
          }
        }
      }
      await revokeGoogleToken(refreshToken);
    } catch {
      // Best-effort cleanup
    }
  }

  const disconnected: CalendarConnectionRecord = {
    ...record,
    status: 'disconnected',
    encryptedRefreshToken: null,
    syncEnabled: false,
    accessTokenExpiresAt: null,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
  await ref.set(disconnected);
  return toPublicConnection(disconnected);
}

export async function getCalendarsForUser(uid: string, refresh = false): Promise<CalendarListEntry[]> {
  const db = getDb();
  const ref = db.collection(CALENDAR_CONNECTIONS_COLLECTION).doc(uid);
  const snap = await ref.get();
  if (!snap.exists) return [];
  const conn = snap.data() as CalendarConnectionRecord;
  if (!refresh || conn.status !== 'connected') {
    return conn.calendars ?? [];
  }
  const { accessToken } = await getAccessTokenForUser(uid);
  const calendars = await listGoogleCalendars(accessToken);
  await ref.update({ calendars, updatedAt: new Date().toISOString() });
  return calendars;
}

export async function updateCalendarPreferences(
  uid: string,
  patch: {
    defaultCalendarId?: string;
    selectedCalendarIds?: string[];
    syncEnabled?: boolean;
  },
): Promise<CalendarConnectionPublic> {
  const db = getDb();
  const ref = db.collection(CALENDAR_CONNECTIONS_COLLECTION).doc(uid);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new CalendarServiceError(404, 'CALENDAR_NOT_CONNECTED', 'Google Calendar is not connected.');
  }
  const current = snap.data() as CalendarConnectionRecord;
  const next: CalendarConnectionRecord = {
    ...current,
    defaultCalendarId: patch.defaultCalendarId ?? current.defaultCalendarId,
    selectedCalendarIds: patch.selectedCalendarIds?.length
      ? Array.from(new Set(patch.selectedCalendarIds))
      : current.selectedCalendarIds,
    syncEnabled: typeof patch.syncEnabled === 'boolean' ? patch.syncEnabled : current.syncEnabled,
    updatedAt: new Date().toISOString(),
  };
  await ref.set(next);
  return toPublicConnection(next);
}

export async function listUserCalendarEvents(params: {
  uid: string;
  timeMin?: string;
  timeMax?: string;
}): Promise<CalendarEvent[]> {
  const db = getDb();
  const snap = await db
    .collection(CALENDAR_EVENTS_COLLECTION)
    .doc(params.uid)
    .collection('events')
    .get();

  return snap.docs
    .map(doc => doc.data() as CalendarEvent)
    .filter(ev => !ev.deleted)
    .filter(ev => {
      if (params.timeMin && ev.endTime < params.timeMin) return false;
      if (params.timeMax && ev.startTime > params.timeMax) return false;
      return true;
    })
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export async function upsertUserCalendarEvent(params: {
  uid: string;
  event: CalendarEvent;
  pushToGoogle?: boolean;
}): Promise<CalendarEvent> {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const eventRef = db
    .collection(CALENDAR_EVENTS_COLLECTION)
    .doc(params.uid)
    .collection('events')
    .doc(params.event.id);

  let saved: CalendarEvent = {
    ...params.event,
    userId: params.uid,
    updatedAt: nowIso,
    createdAt: params.event.createdAt || nowIso,
  };

  if (params.pushToGoogle) {
    try {
      const { accessToken, connection } = await getAccessTokenForUser(params.uid);
      const calendarId = saved.googleCalendarId || connection.defaultCalendarId || 'primary';
      if (saved.googleEventId) {
        const updated = await updateGoogleEvent({
          accessToken,
          calendarId,
          googleEventId: saved.googleEventId,
          event: saved,
          ifMatchEtag: saved.etag,
        });
        saved = {
          ...saved,
          googleCalendarId: calendarId,
          googleHtmlLink: updated.htmlLink ?? saved.googleHtmlLink ?? null,
          etag: updated.etag ?? saved.etag ?? null,
          syncStatus: 'synced',
          lastSyncedAt: nowIso,
        };
      } else {
        const created = await createGoogleEvent({
          accessToken,
          calendarId,
          event: saved,
        });
        saved = {
          ...saved,
          googleEventId: created.id ?? null,
          googleCalendarId: calendarId,
          googleHtmlLink: created.htmlLink ?? null,
          etag: created.etag ?? null,
          syncStatus: 'synced',
          lastSyncedAt: nowIso,
        };
      }
    } catch (err) {
      if (err instanceof GoogleCalendarApiError && err.code === 'ETAG_CONFLICT') {
        saved = { ...saved, syncStatus: 'conflict' };
      } else {
        saved = { ...saved, syncStatus: 'pending_push' };
      }
    }
  }

  await eventRef.set(saved);
  return saved;
}

export async function deleteUserCalendarEvent(params: {
  uid: string;
  eventId: string;
  deleteFromGoogle?: boolean;
}): Promise<{ deleted: boolean }> {
  const db = getDb();
  const ref = db
    .collection(CALENDAR_EVENTS_COLLECTION)
    .doc(params.uid)
    .collection('events')
    .doc(params.eventId);
  const snap = await ref.get();
  if (!snap.exists) return { deleted: false };
  const existing = snap.data() as CalendarEvent;

  if (params.deleteFromGoogle && existing.googleEventId) {
    try {
      const { accessToken, connection } = await getAccessTokenForUser(params.uid);
      await deleteGoogleEvent({
        accessToken,
        calendarId: existing.googleCalendarId || connection.defaultCalendarId || 'primary',
        googleEventId: existing.googleEventId,
      });
    } catch {
      // Leave soft-deleted with pending_push so next sync retries deletion
      await ref.update({
        deleted: true,
        syncStatus: 'pending_push',
        updatedAt: new Date().toISOString(),
      });
      return { deleted: true };
    }
  }

  await ref.update({
    deleted: true,
    syncStatus: 'synced',
    updatedAt: new Date().toISOString(),
  });
  return { deleted: true };
}

export async function resolveUserEventConflict(params: {
  uid: string;
  eventId: string;
  resolution: SyncConflictResolution;
}): Promise<CalendarEvent> {
  const db = getDb();
  const ref = db
    .collection(CALENDAR_EVENTS_COLLECTION)
    .doc(params.uid)
    .collection('events')
    .doc(params.eventId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new CalendarServiceError(404, 'EVENT_NOT_FOUND', 'Calendar event not found.');
  }
  const resolved = resolveSyncConflict(snap.data() as CalendarEvent, params.resolution);
  return upsertUserCalendarEvent({
    uid: params.uid,
    event: resolved,
    pushToGoogle: params.resolution === 'keep_local',
  });
}

async function tryRegisterWatchChannel(
  uid: string,
  accessToken: string,
  calendarId: string,
): Promise<void> {
  const webhookUrl = process.env.GOOGLE_CALENDAR_WEBHOOK_URL?.trim();
  const webhookSecret = process.env.GOOGLE_WEBHOOK_SECRET?.trim();
  if (!webhookUrl || !webhookSecret || !webhookUrl.startsWith('https://')) return;

  const db = getDb();
  const channelId = `ip-${randomUUID()}`;
  const channelToken = `${uid}.${randomUUID()}`;

  try {
    const watched = await watchGoogleCalendarEvents({
      accessToken,
      calendarId,
      channelId,
      channelToken,
      webhookUrl,
    });
    const stateRef = db
      .collection(CALENDAR_SYNC_STATE_COLLECTION)
      .doc(uid)
      .collection('calendars')
      .doc(encodeURIComponent(calendarId));
    await stateRef.set(
      {
        calendarId,
        channelId,
        channelTokenHash: hashOpaqueToken(channelToken),
        resourceId: watched.resourceId,
        channelExpiration: watched.expiration ?? null,
      } satisfies Partial<CalendarSyncStateRecord>,
      { merge: true },
    );
  } catch {
    // Watch registration is optional; polling/manual sync still works.
  }
}

export async function validateWebhookChannel(params: {
  channelId: string;
  channelToken: string;
}): Promise<{ uid: string; calendarId: string } | null> {
  const uid = params.channelToken.split('.')[0];
  if (!uid || !params.channelId) return null;
  const db = getDb();
  const snap = await db
    .collection(CALENDAR_SYNC_STATE_COLLECTION)
    .doc(uid)
    .collection('calendars')
    .where('channelId', '==', params.channelId)
    .limit(1)
    .get();
  if (snap.empty) return null;
  const data = snap.docs[0].data() as CalendarSyncStateRecord;
  if (!data.channelTokenHash) return null;
  if (!safeEqual(data.channelTokenHash, hashOpaqueToken(params.channelToken))) {
    return null;
  }
  return { uid, calendarId: data.calendarId };
}

/**
 * Bidirectional incremental sync between Google Calendar and independent Firestore calendarEvents collection.
 * Handles pagination, nextSyncToken storage, HTTP 410 full-sync recovery, conflict preservation, and soft deletes.
 */
export async function syncUserCalendars(params: {
  uid: string;
  fullSync?: boolean;
  nowMs?: number;
}): Promise<CalendarSyncResult> {
  const db = getDb();
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const { accessToken, connection } = await getAccessTokenForUser(params.uid);

  const selectedIds = connection.selectedCalendarIds?.length
    ? connection.selectedCalendarIds
    : [connection.defaultCalendarId || 'primary'];

  const eventsCol = db
    .collection(CALENDAR_EVENTS_COLLECTION)
    .doc(params.uid)
    .collection('events');

  const existingSnap = await eventsCol.get();
  const existingById = new Map<string, CalendarEvent>();
  const existingByGoogleId = new Map<string, CalendarEvent>();
  for (const doc of existingSnap.docs) {
    const ev = doc.data() as CalendarEvent;
    existingById.set(ev.id, ev);
    if (ev.googleEventId) {
      existingByGoogleId.set(`${ev.googleCalendarId || 'primary'}::${ev.googleEventId}`, ev);
    }
  }

  let pulled = 0;
  let pushed = 0;
  let deleted = 0;
  let conflicts = 0;
  let fullSyncReset = false;
  const errors: string[] = [];

  // 1) Push pending local InPursuit changes to Google
  for (const local of existingById.values()) {
    if (local.syncStatus !== 'pending_push') continue;
    const calendarId = local.googleCalendarId || connection.defaultCalendarId || 'primary';
    try {
      if (local.deleted) {
        if (local.googleEventId) {
          await deleteGoogleEvent({ accessToken, calendarId, googleEventId: local.googleEventId });
        }
        await eventsCol.doc(local.id).update({
          syncStatus: 'synced',
          lastSyncedAt: nowIso,
        });
        deleted += 1;
      } else if (local.googleEventId) {
        const updated = await updateGoogleEvent({
          accessToken,
          calendarId,
          googleEventId: local.googleEventId,
          event: local,
          ifMatchEtag: local.etag,
        });
        const merged: CalendarEvent = {
          ...local,
          googleCalendarId: calendarId,
          googleHtmlLink: updated.htmlLink ?? local.googleHtmlLink ?? null,
          etag: updated.etag ?? local.etag ?? null,
          syncStatus: 'synced',
          lastSyncedAt: nowIso,
        };
        await eventsCol.doc(local.id).set(merged);
        existingById.set(merged.id, merged);
        pushed += 1;
      } else {
        const created = await createGoogleEvent({ accessToken, calendarId, event: local });
        const merged: CalendarEvent = {
          ...local,
          googleEventId: created.id ?? null,
          googleCalendarId: calendarId,
          googleHtmlLink: created.htmlLink ?? null,
          etag: created.etag ?? null,
          syncStatus: 'synced',
          lastSyncedAt: nowIso,
        };
        await eventsCol.doc(local.id).set(merged);
        existingById.set(merged.id, merged);
        if (merged.googleEventId) {
          existingByGoogleId.set(`${calendarId}::${merged.googleEventId}`, merged);
        }
        pushed += 1;
      }
    } catch (err) {
      if (err instanceof GoogleCalendarApiError && err.code === 'ETAG_CONFLICT') {
        conflicts += 1;
        await eventsCol.doc(local.id).update({ syncStatus: 'conflict', updatedAt: nowIso });
      } else {
        errors.push(err instanceof Error ? err.message : 'Failed to push an event to Google Calendar.');
      }
    }
  }

  // 2) Pull changes incrementally from Google (with automatic HTTP 410 full-sync recovery)
  const timeMin = new Date(nowMs - DEFAULT_PAST_DAYS * 86_400_000).toISOString();
  const timeMax = new Date(nowMs + DEFAULT_FUTURE_DAYS * 86_400_000).toISOString();

  for (const calendarId of selectedIds) {
    const syncStateRef = db
      .collection(CALENDAR_SYNC_STATE_COLLECTION)
      .doc(params.uid)
      .collection('calendars')
      .doc(encodeURIComponent(calendarId));
    const syncStateSnap = await syncStateRef.get();
    const syncState = syncStateSnap.exists ? (syncStateSnap.data() as CalendarSyncStateRecord) : null;
    let syncToken = params.fullSync ? null : syncState?.syncToken ?? null;

    let res;
    try {
      res = await listGoogleEvents({
        accessToken,
        calendarId,
        syncToken,
        timeMin: syncToken ? undefined : timeMin,
        timeMax: syncToken ? undefined : timeMax,
        singleEvents: true,
      });
    } catch (err) {
      if (err instanceof GoogleCalendarApiError && err.code === 'SYNC_TOKEN_EXPIRED') {
        fullSyncReset = true;
        syncToken = null;
        res = await listGoogleEvents({
          accessToken,
          calendarId,
          timeMin,
          timeMax,
          singleEvents: true,
        });
      } else {
        errors.push(err instanceof Error ? err.message : `Failed to sync calendar ${calendarId}.`);
        continue;
      }
    }

    for (const raw of res.items) {
      if (!raw.id) continue;
      const privId = raw.extendedProperties?.private?.inpursuitEventId;
      const existing = existingByGoogleId.get(`${calendarId}::${raw.id}`) ?? (privId ? existingById.get(privId) : undefined) ?? null;

      if (raw.status === 'cancelled') {
        if (existing && !existing.deleted) {
          if (existing.syncStatus === 'pending_push') {
            conflicts += 1;
            const conflicted: CalendarEvent = {
              ...existing,
              syncStatus: 'conflict',
              syncConflict: {
                remote: {
                  title: existing.title,
                  startTime: existing.startTime,
                  endTime: existing.endTime,
                  allDay: existing.allDay,
                  timeZone: existing.timeZone,
                  updatedAt: nowIso,
                },
                detectedAt: nowIso,
                reason: 'remote_deleted',
              },
            };
            await eventsCol.doc(existing.id).set(conflicted);
            existingById.set(existing.id, conflicted);
          } else {
            await eventsCol.doc(existing.id).update({
              deleted: true,
              syncStatus: 'synced',
              lastSyncedAt: nowIso,
              updatedAt: nowIso,
            });
            existingById.set(existing.id, { ...existing, deleted: true });
            deleted += 1;
          }
        }
        continue;
      }

      const mapped = mapGoogleEventToCalendarEvent({
        raw,
        calendarId,
        userId: params.uid,
        existing,
        nowIso,
      });
      if (!mapped) continue;

      if (existing && hasConcurrentSyncConflict(existing, {
        title: mapped.title,
        description: mapped.description,
        location: mapped.location,
        startTime: mapped.startTime,
        endTime: mapped.endTime,
        allDay: mapped.allDay,
        timeZone: mapped.timeZone,
        updatedAt: mapped.updatedAt,
        etag: mapped.etag ?? undefined,
      })) {
        conflicts += 1;
        const conflicted: CalendarEvent = {
          ...existing,
          syncStatus: 'conflict',
          syncConflict: {
            remote: {
              title: mapped.title,
              description: mapped.description,
              location: mapped.location,
              startTime: mapped.startTime,
              endTime: mapped.endTime,
              allDay: mapped.allDay,
              timeZone: mapped.timeZone,
              updatedAt: mapped.updatedAt,
              etag: mapped.etag ?? undefined,
            },
            detectedAt: nowIso,
            reason: 'concurrent_edit',
          },
        };
        await eventsCol.doc(existing.id).set(conflicted);
        existingById.set(existing.id, conflicted);
        continue;
      }

      await eventsCol.doc(mapped.id).set(mapped);
      existingById.set(mapped.id, mapped);
      pulled += 1;
    }

    if (res.nextSyncToken) {
      await syncStateRef.set(
        { calendarId, syncToken: res.nextSyncToken, lastSyncedAt: nowIso },
        { merge: true },
      );
    }
  }

  await db.collection(CALENDAR_CONNECTIONS_COLLECTION).doc(params.uid).update({
    lastSyncedAt: nowIso,
    lastError: errors[0] ?? null,
    updatedAt: nowIso,
  });

  const activeEvents = Array.from(existingById.values())
    .filter(e => !e.deleted)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));

  return {
    pulled,
    pushed,
    deleted,
    conflicts,
    fullSyncReset,
    syncedAt: nowIso,
    events: activeEvents,
    errors,
  };
}
