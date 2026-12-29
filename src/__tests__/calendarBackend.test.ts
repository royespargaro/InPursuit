import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generateOAuthState,
  generatePkcePair,
  hashOpaqueToken,
  isEncryptionKeyConfigured,
  safeEqual,
} from '../../api/_lib/calendarCrypto';
import {
  buildGoogleAuthUrl,
  listGoogleEvents,
  mapGoogleEventToCalendarEvent,
  toGoogleEventPayload,
} from '../../api/_lib/googleCalendarClient';
import { CalendarEventInputSchema, handleCalendarHttp } from '../../api/_lib/calendarHttp';
import type { CalendarEvent } from '../modules/calendar/types';

describe('calendarCrypto security primitives', () => {
  const testKey = randomBytes(32).toString('base64');

  it('encrypts and decrypts refresh tokens with AES-256-GCM', () => {
    const secret = '1//0gTEST_REFRESH_TOKEN_VALUE';
    const envelope = encryptSecret(secret, testKey);
    expect(envelope.startsWith('v1:')).toBe(true);
    expect(envelope).not.toContain(secret);
    expect(decryptSecret(envelope, testKey)).toBe(secret);
  });

  it('fails closed on tampered ciphertext, wrong key, or malformed envelope', () => {
    const envelope = encryptSecret('secret-token', testKey);
    const wrongKey = randomBytes(32).toString('base64');
    expect(() => decryptSecret(envelope, wrongKey)).toThrow();
    expect(() => decryptSecret('invalid-envelope', testKey)).toThrow();
    const parts = envelope.split(':');
    parts[3] = `${parts[3].slice(0, -2)}AA`;
    expect(() => decryptSecret(parts.join(':'), testKey)).toThrow();
  });

  it('validates 32-byte key format', () => {
    expect(isEncryptionKeyConfigured(testKey)).toBe(true);
    expect(isEncryptionKeyConfigured(randomBytes(32).toString('hex'))).toBe(true);
    expect(isEncryptionKeyConfigured('too-short')).toBe(false);
    expect(isEncryptionKeyConfigured('')).toBe(false);
  });

  it('generates high-entropy state, PKCE pair, and constant-time comparison', () => {
    const stateA = generateOAuthState();
    const stateB = generateOAuthState();
    expect(stateA.length).toBeGreaterThanOrEqual(40);
    expect(stateA).not.toBe(stateB);

    const pkce = generatePkcePair();
    expect(pkce.codeVerifier.length).toBeGreaterThan(40);
    expect(pkce.codeChallenge.length).toBeGreaterThan(30);
    expect(pkce.codeChallenge).not.toBe(pkce.codeVerifier);

    expect(safeEqual(hashOpaqueToken('abc'), hashOpaqueToken('abc'))).toBe(true);
    expect(safeEqual(hashOpaqueToken('abc'), hashOpaqueToken('abd'))).toBe(false);
    expect(safeEqual('short', 'longer-string')).toBe(false);
  });
});

describe('googleCalendarClient mapping and pagination', () => {
  it('builds OAuth authorization URL with minimal calendar scopes and PKCE S256', () => {
    const url = new URL(buildGoogleAuthUrl({
      config: {
        clientId: 'cid',
        clientSecret: 'csecret',
        redirectUri: 'https://example.com/api/calendar/google/callback',
      },
      state: 'state123',
      codeChallenge: 'challenge456',
      loginHint: 'user@example.com',
    }));
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('state123');
    expect(url.searchParams.get('scope')).toContain('calendar.events');
    expect(url.searchParams.get('scope')).toContain('calendar.calendarlist.readonly');
    expect(url.searchParams.get('scope')).not.toContain('https://www.googleapis.com/auth/calendar ');
  });

  it('maps InPursuit event to Google payload with private extendedProperties', () => {
    const event: CalendarEvent = {
      id: 'evt-1',
      source: 'inpursuit',
      title: 'Deep work sprint',
      description: 'Focus block',
      startTime: '2026-06-10T09:00:00.000Z',
      endTime: '2026-06-10T10:30:00.000Z',
      allDay: false,
      timeZone: 'UTC',
      category: 'deep_work',
      executionStatus: 'completed',
      linkedGoalId: 'goal-1',
      linkedProjectId: 'proj-1',
      recurrence: { frequency: 'weekdays' },
      syncStatus: 'pending_push',
      createdAt: '2026-06-09T00:00:00.000Z',
      updatedAt: '2026-06-09T00:00:00.000Z',
    };
    const payload = toGoogleEventPayload(event);
    const priv = (payload.extendedProperties as { private: Record<string, string> }).private;
    expect(priv.inpursuitEventId).toBe('evt-1');
    expect(priv.inpursuitGoalId).toBe('goal-1');
    expect(priv.inpursuitProjectId).toBe('proj-1');
    expect(payload.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR']);
  });

  it('preserves existing executionStatus and entity links when importing remote Google updates', () => {
    const existing: CalendarEvent = {
      id: 'evt-1',
      source: 'inpursuit',
      googleEventId: 'g-1',
      googleCalendarId: 'primary',
      title: 'Old title',
      startTime: '2026-06-10T09:00:00.000Z',
      endTime: '2026-06-10T10:00:00.000Z',
      allDay: false,
      timeZone: 'UTC',
      category: 'deep_work',
      executionStatus: 'completed',
      completedAt: '2026-06-10T10:00:00.000Z',
      linkedGoalId: 'goal-abc',
      linkedTaskId: 'task-xyz',
      syncStatus: 'synced',
      createdAt: '2026-06-09T00:00:00.000Z',
      updatedAt: '2026-06-09T00:00:00.000Z',
    };

    const mapped = mapGoogleEventToCalendarEvent({
      raw: {
        id: 'g-1',
        summary: 'Renamed on Google',
        start: { dateTime: '2026-06-10T11:00:00.000Z', timeZone: 'UTC' },
        end: { dateTime: '2026-06-10T12:00:00.000Z', timeZone: 'UTC' },
        etag: '"etag-2"',
      },
      calendarId: 'primary',
      userId: 'u1',
      existing,
    });

    expect(mapped?.title).toBe('Renamed on Google');
    expect(mapped?.executionStatus).toBe('completed');
    expect(mapped?.linkedGoalId).toBe('goal-abc');
    expect(mapped?.linkedTaskId).toBe('task-xyz');
    expect(mapped?.etag).toBe('"etag-2"');
  });

  it('paginates events.list and captures nextSyncToken', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ items: [{ id: 'e1' }], nextPageToken: 'page2' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ items: [{ id: 'e2' }], nextSyncToken: 'sync-final' }),
      });

    const result = await listGoogleEvents({
      accessToken: 'tok',
      calendarId: 'primary',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(result.items).toHaveLength(2);
    expect(result.nextSyncToken).toBe('sync-final');
  });

  it('throws SYNC_TOKEN_EXPIRED on HTTP 410 so sync recovers with full refresh', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 410,
      json: async () => ({ error: { status: 'GONE' } }),
    });

    await expect(listGoogleEvents({
      accessToken: 'tok',
      calendarId: 'primary',
      syncToken: 'expired-tok',
      fetchImpl: fetchMock as unknown as typeof fetch,
    })).rejects.toMatchObject({ status: 410, code: 'SYNC_TOKEN_EXPIRED' });
  });
});

describe('calendarHttp validation and auth boundaries', () => {
  it('rejects unauthenticated requests to protected calendar routes', async () => {
    const res = await handleCalendarHttp({
      method: 'GET',
      path: 'events',
      headers: {},
    });
    expect(res.status).toBe(401);
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(res.headers['X-Content-Type-Options']).toBe('nosniff');
  });

  it('rejects webhooks missing verification headers', async () => {
    const res = await handleCalendarHttp({
      method: 'POST',
      path: 'webhook',
      headers: {},
    });
    expect(res.status).toBe(401);
  });

  it('rejects OAuth callback missing code or state', async () => {
    const res = await handleCalendarHttp({
      method: 'GET',
      path: 'google/callback',
      query: { code: 'only-code' },
    });
    expect(res.status).toBe(400);
  });

  it('validates event time ordering via Zod schema', () => {
    const invalid = CalendarEventInputSchema.safeParse({
      title: 'Backwards event',
      startTime: '2026-06-10T12:00:00.000Z',
      endTime: '2026-06-10T10:00:00.000Z',
      allDay: false,
    });
    expect(invalid.success).toBe(false);
  });
});
