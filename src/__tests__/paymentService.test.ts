import { describe, expect, it, vi } from 'vitest';
import {
  handleAdminApprovePaymentHttp,
  handleAdminGetPaymentHttp,
  handleAdminListPaymentsHttp,
  handleAdminRejectPaymentHttp,
  handleCancelMyPaymentRequestHttp,
  handleCreatePaymentRequestHttp,
  handleGetMyPaymentRequestHttp,
  handleListMyPaymentRequestsHttp,
} from '../../api/_lib/paymentHttp';
import {
  addCalendarMonthsUtc,
  canTransitionPaymentStatus,
  comparePaymentAuditEvents,
  CreatePaymentRequestSchema,
} from '../../api/_lib/paymentService';
import type { PaymentAuditEvent } from '../../src/types';

describe('paymentService pure logic & input validation', () => {
  it('enforces strict state machine transitions and blocks terminal rewrites', () => {
    expect(canTransitionPaymentStatus('pending', 'approved')).toBe(true);
    expect(canTransitionPaymentStatus('pending', 'rejected')).toBe(true);
    expect(canTransitionPaymentStatus('pending', 'cancelled')).toBe(true);
    expect(canTransitionPaymentStatus('pending', 'expired')).toBe(true);

    for (const terminal of ['approved', 'rejected', 'cancelled', 'expired'] as const) {
      for (const next of ['pending', 'approved', 'rejected', 'cancelled', 'expired'] as const) {
        expect(canTransitionPaymentStatus(terminal, next)).toBe(false);
      }
    }
  });

  it('adds calendar months in UTC without overflowing month-end dates', () => {
    expect(addCalendarMonthsUtc(new Date('2026-01-31T12:00:00.000Z'), 1).toISOString()).toBe(
      '2026-02-28T12:00:00.000Z',
    );
    expect(addCalendarMonthsUtc(new Date('2028-01-31T12:00:00.000Z'), 1).toISOString()).toBe(
      '2028-02-29T12:00:00.000Z',
    );
    expect(addCalendarMonthsUtc(new Date('2028-02-29T08:30:00.000Z'), 12).toISOString()).toBe(
      '2029-02-28T08:30:00.000Z',
    );
  });

  it('rejects free plan, invalid plan, and any client-supplied price, currency, entitlement, or admin fields', () => {
    const baseKey = 'idem_key_123456';
    expect(CreatePaymentRequestSchema.safeParse({ planId: 'pro_monthly', idempotencyKey: baseKey }).success).toBe(true);
    expect(CreatePaymentRequestSchema.safeParse({ planId: 'pro_annual', idempotencyKey: baseKey }).success).toBe(true);
    expect(CreatePaymentRequestSchema.safeParse({ planId: 'founder_lifetime', idempotencyKey: baseKey }).success).toBe(true);

    // Free & invalid plan IDs
    expect(CreatePaymentRequestSchema.safeParse({ planId: 'free', idempotencyKey: baseKey }).success).toBe(false);
    expect(CreatePaymentRequestSchema.safeParse({ planId: 'enterprise', idempotencyKey: baseKey }).success).toBe(false);

    // Tampered fields rejected by .strict()
    for (const extra of [
      { amountCents: 1 },
      { amount: 0 },
      { currency: 'IDR' },
      { status: 'approved' },
      { tier: 'pro' },
      { isLifetime: true },
      { expiresAt: '2099-01-01T00:00:00.000Z' },
      { isAdmin: true },
      { userId: 'victim-uid' },
      { approvedBy: 'admin-1' },
      { source: 'admin_grant' },
    ]) {
      const res = CreatePaymentRequestSchema.safeParse({
        planId: 'pro_monthly',
        idempotencyKey: baseKey,
        ...extra,
      });
      expect(res.success).toBe(false);
    }
  });

  it('sorts payment audit events deterministically across equal-millisecond timestamps, reversed event IDs, and invalid timestamps', () => {
    const sameTs = '2026-12-26T12:00:00.500Z';
    const makeEvent = (overrides: Partial<PaymentAuditEvent>): PaymentAuditEvent => ({
      eventId: 'evt-a',
      paymentRequestId: 'pay-1',
      userId: 'user-1',
      adminUid: null,
      action: 'request_created',
      previousStatus: null,
      newStatus: 'pending',
      planId: 'pro_monthly',
      amountCents: 499,
      currency: 'USD',
      timestamp: sameTs,
      reason: null,
      adminNote: null,
      ...overrides,
    });

    // Deliberately give request_created a lexicographically larger eventId to catch doc-ID fallback bugs
    for (const terminal of [
      { action: 'request_approved' as const, newStatus: 'approved' as const },
      { action: 'request_rejected' as const, newStatus: 'rejected' as const },
      { action: 'request_cancelled' as const, newStatus: 'cancelled' as const },
      { action: 'request_expired' as const, newStatus: 'expired' as const },
    ]) {
      const created = makeEvent({ eventId: 'evt-zzz-created', action: 'request_created', previousStatus: null, newStatus: 'pending' });
      const finished = makeEvent({ eventId: 'evt-aaa-terminal', action: terminal.action, previousStatus: 'pending', newStatus: terminal.newStatus });
      expect([finished, created].sort(comparePaymentAuditEvents).map(e => e.action)).toEqual([
        'request_created',
        terminal.action,
      ]);
      expect([created, finished].sort(comparePaymentAuditEvents).map(e => e.action)).toEqual([
        'request_created',
        terminal.action,
      ]);
    }

    // Invalid timestamps sort last, ties break by eventId, chronological order wins otherwise
    const early = makeEvent({ eventId: 'evt-2', timestamp: '2026-12-26T11:59:59.999Z', action: 'request_created', previousStatus: null, newStatus: 'pending' });
    const midB = makeEvent({ eventId: 'evt-b', timestamp: sameTs, action: 'request_approved', previousStatus: 'pending', newStatus: 'approved' });
    const midA = makeEvent({ eventId: 'evt-a', timestamp: sameTs, action: 'request_rejected', previousStatus: 'pending', newStatus: 'rejected' });
    const invalid = makeEvent({ eventId: 'evt-0', timestamp: 'not-a-timestamp', action: 'request_created', previousStatus: null, newStatus: 'pending' });

    expect([invalid, midB, early, midA].sort(comparePaymentAuditEvents).map(e => e.eventId)).toEqual([
      'evt-2',
      'evt-a',
      'evt-b',
      'evt-0',
    ]);
  });
});

describe('paymentHttp authentication, method, and payload guards', () => {
  it('rejects missing, invalid, expired, and unverified tokens across user endpoints', async () => {
    const missing = await handleCreatePaymentRequestHttp({
      method: 'POST',
      body: { planId: 'pro_monthly', idempotencyKey: 'idem_missing_1' },
    });
    expect(missing.status).toBe(401);

    const invalid = await handleCreatePaymentRequestHttp(
      {
        method: 'POST',
        authorizationHeader: 'Bearer bad-token',
        body: { planId: 'pro_monthly', idempotencyKey: 'idem_invalid_1' },
      },
      {
        verifyToken: vi.fn(async () => {
          throw new Error('auth/argument-error');
        }),
      },
    );
    expect(invalid.status).toBe(401);

    const expired = await handleListMyPaymentRequestsHttp(
      {
        method: 'GET',
        authorizationHeader: 'Bearer expired-token',
      },
      {
        verifyToken: vi.fn(async () => {
          throw new Error('auth/id-token-expired');
        }),
      },
    );
    expect(expired.status).toBe(401);

    const unverified = await handleCreatePaymentRequestHttp(
      {
        method: 'POST',
        authorizationHeader: 'Bearer unverified-token',
        body: { planId: 'pro_monthly', idempotencyKey: 'idem_unverified_1' },
      },
      {
        verifyToken: vi.fn(async () => ({
          uid: 'user-u',
          email: 'u@example.com',
          emailVerified: false,
        })),
      },
    );
    expect(unverified.status).toBe(403);
    expect((unverified.body as { code?: string }).code).toBe('EMAIL_UNVERIFIED');

    // Missing emailVerified claim fails closed on payment endpoints too
    const missingVerifiedClaim = await handleGetMyPaymentRequestHttp(
      {
        method: 'GET',
        authorizationHeader: 'Bearer no-claim',
        params: { id: 'pay_1' },
      },
      {
        verifyToken: vi.fn(async () => ({
          uid: 'user-u',
          email: 'u@example.com',
        })),
      },
    );
    expect(missingVerifiedClaim.status).toBe(403);
  });

  it('rejects wrong HTTP methods with 405 and Allow header', async () => {
    const res1 = await handleCreatePaymentRequestHttp({ method: 'GET' });
    expect(res1.status).toBe(405);
    expect(res1.headers.Allow).toBe('POST');

    const res2 = await handleListMyPaymentRequestsHttp({ method: 'POST' });
    expect(res2.status).toBe(405);
    expect(res2.headers.Allow).toBe('GET');

    const res3 = await handleCancelMyPaymentRequestHttp({ method: 'GET' });
    expect(res3.status).toBe(405);
    expect(res3.headers.Allow).toBe('POST');

    const res4 = await handleAdminListPaymentsHttp({ method: 'POST' });
    expect(res4.status).toBe(405);
    expect(res4.headers.Allow).toBe('GET');

    const res5 = await handleAdminGetPaymentHttp({ method: 'DELETE' });
    expect(res5.status).toBe(405);
    expect(res5.headers.Allow).toBe('GET');

    const res6 = await handleAdminApprovePaymentHttp({ method: 'GET' });
    expect(res6.status).toBe(405);
    expect(res6.headers.Allow).toBe('POST');

    const res7 = await handleAdminRejectPaymentHttp({ method: 'GET' });
    expect(res7.status).toBe(405);
    expect(res7.headers.Allow).toBe('POST');
  });

  it('rejects rate-limited users with 429 and Retry-After', async () => {
    const res = await handleCreatePaymentRequestHttp(
      {
        method: 'POST',
        authorizationHeader: 'Bearer valid-token',
        body: { planId: 'pro_monthly', idempotencyKey: 'idem_rl_12345' },
      },
      {
        verifyToken: vi.fn(async () => ({ uid: 'user-rl', emailVerified: true })),
        rateLimiter: () => ({ allowed: false, remaining: 0, retryAfterSeconds: 45, reason: 'window' }),
      },
    );
    expect(res.status).toBe(429);
    expect(res.headers['Retry-After']).toBe('45');
  });
});
