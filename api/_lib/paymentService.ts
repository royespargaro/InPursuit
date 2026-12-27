import { randomUUID } from 'node:crypto';
import type { Firestore, Timestamp as AdminTimestamp } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  CANONICAL_CURRENCY,
  FOUNDER_LIFETIME_MAX_PURCHASES,
  PLAN_CATALOG,
} from '../../src/services/planCatalog';
import type {
  FounderCapSummary,
  PaymentAuditAction,
  PaymentAuditEvent,
  PaymentRequestV2,
  PaymentRequestV2Status,
  PurchasablePlanId,
} from '../../src/types';

export const PAYMENT_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const FOUNDER_COUNTER_DOC_ID = 'founder_lifetime';
export const PAYMENT_COLLECTIONS = {
  requests: 'paymentRequests',
  audit: 'paymentAuditEvents',
  counters: 'systemCounters',
  founderClaims: 'founderClaims',
  idempotency: 'paymentIdempotency',
  activeLocks: 'activePaymentLocks',
  entitlements: 'entitlements',
  admins: 'admins',
} as const;

export const VALID_PAYMENT_TRANSITIONS: Readonly<Record<PaymentRequestV2Status, readonly PaymentRequestV2Status[]>> = {
  pending: ['approved', 'rejected', 'cancelled', 'expired'],
  approved: [],
  rejected: [],
  cancelled: [],
  expired: [],
};

export function canTransitionPaymentStatus(
  from: PaymentRequestV2Status,
  to: PaymentRequestV2Status,
): boolean {
  return VALID_PAYMENT_TRANSITIONS[from].includes(to);
}

const ID_SAFE_RE = /^[a-zA-Z0-9_-]+$/;

export const PurchasablePlanIdSchema = z.enum(['pro_monthly', 'pro_annual', 'founder_lifetime']);
export const PaymentStatusFilterSchema = z.enum(['pending', 'approved', 'rejected', 'cancelled', 'expired']);

export const CreatePaymentRequestSchema = z
  .object({
    planId: PurchasablePlanIdSchema,
    idempotencyKey: z
      .string()
      .trim()
      .min(8, 'Idempotency key must be at least 8 characters.')
      .max(128, 'Idempotency key is too long.')
      .regex(ID_SAFE_RE, 'Idempotency key may only contain letters, numbers, underscores, and hyphens.'),
    referenceCode: z
      .string()
      .trim()
      .min(3, 'Reference code must be at least 3 characters.')
      .max(120, 'Reference code is too long.')
      .optional(),
    note: z.string().trim().max(500, 'Note must be 500 characters or fewer.').optional(),
  })
  .strict();

export const CancelPaymentRequestSchema = z
  .object({
    reason: z.string().trim().max(500, 'Reason must be 500 characters or fewer.').optional(),
  })
  .strict();

export const ApprovePaymentRequestSchema = z
  .object({
    adminNote: z.string().trim().max(500, 'Admin note must be 500 characters or fewer.').optional(),
  })
  .strict();

export const RejectPaymentRequestSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(3, 'A rejection reason of at least 3 characters is required.')
      .max(500, 'Reason must be 500 characters or fewer.'),
    adminNote: z.string().trim().max(500, 'Admin note must be 500 characters or fewer.').optional(),
  })
  .strict();

export class PaymentServiceError extends Error {
  status: number;
  code: string;
  retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'PaymentServiceError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export function isValidResourceId(id: string): boolean {
  return typeof id === 'string' && id.length > 0 && id.length <= 128 && ID_SAFE_RE.test(id);
}

/**
 * Adds calendar months in UTC while clamping end-of-month dates
 * (e.g., Jan 31 + 1 month -> Feb 28/29 instead of spilling into March).
 */
export function addCalendarMonthsUtc(baseDate: Date, months: 1 | 12): Date {
  const year = baseDate.getUTCFullYear();
  const month = baseDate.getUTCMonth();
  const day = baseDate.getUTCDate();
  const hours = baseDate.getUTCHours();
  const minutes = baseDate.getUTCMinutes();
  const seconds = baseDate.getUTCSeconds();
  const ms = baseDate.getUTCMilliseconds();

  const targetMonthTotal = month + months;
  const targetYear = year + Math.floor(targetMonthTotal / 12);
  const targetMonth = targetMonthTotal % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);

  return new Date(Date.UTC(targetYear, targetMonth, clampedDay, hours, minutes, seconds, ms));
}

function toIsoString(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  if (typeof value === 'object' && value !== null && 'toDate' in value && typeof (value as { toDate?: unknown }).toDate === 'function') {
    try {
      const date = (value as { toDate: () => Date }).toDate();
      return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
    } catch {
      return null;
    }
  }
  return null;
}

function toDateMs(value: unknown): number | null {
  const iso = toIsoString(value);
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function serializePaymentRequest(id: string, data: Record<string, unknown>): PaymentRequestV2 | null {
  if (data.schemaVersion !== 2) return null;
  const planId = data.planId;
  if (planId !== 'pro_monthly' && planId !== 'pro_annual' && planId !== 'founder_lifetime') {
    return null;
  }
  const status = data.status;
  if (
    status !== 'pending' &&
    status !== 'approved' &&
    status !== 'rejected' &&
    status !== 'cancelled' &&
    status !== 'expired'
  ) {
    return null;
  }
  const createdAt = toIsoString(data.createdAt);
  const updatedAt = toIsoString(data.updatedAt);
  const requestExpiresAt = toIsoString(data.requestExpiresAt);
  if (!createdAt || !updatedAt || !requestExpiresAt) {
    return null;
  }
  const plan = PLAN_CATALOG[planId];
  return {
    id,
    schemaVersion: 2,
    userId: typeof data.userId === 'string' ? data.userId : '',
    planId,
    billingType: plan.billingType === 'one_time' ? 'one_time' : 'recurring',
    amountCents: typeof data.amountCents === 'number' ? data.amountCents : plan.amountCents,
    currency: data.currency === CANONICAL_CURRENCY ? CANONICAL_CURRENCY : plan.currency,
    status,
    referenceCode: typeof data.referenceCode === 'string' ? data.referenceCode : null,
    note: typeof data.note === 'string' ? data.note : null,
    idempotencyKey: typeof data.idempotencyKey === 'string' ? data.idempotencyKey : '',
    createdAt,
    updatedAt,
    requestExpiresAt,
    reviewedAt: toIsoString(data.reviewedAt),
    reviewedBy: typeof data.reviewedBy === 'string' ? data.reviewedBy : null,
    adminNote: typeof data.adminNote === 'string' ? data.adminNote : null,
    rejectionReason: typeof data.rejectionReason === 'string' ? data.rejectionReason : null,
    cancelledAt: toIsoString(data.cancelledAt),
    cancellationReason: typeof data.cancellationReason === 'string' ? data.cancellationReason : null,
    grantedEntitlementExpiresAt: toIsoString(data.grantedEntitlementExpiresAt),
  };
}

function serializeAuditEvent(id: string, data: Record<string, unknown>): PaymentAuditEvent {
  return {
    eventId: typeof data.eventId === 'string' ? data.eventId : id,
    paymentRequestId: typeof data.paymentRequestId === 'string' ? data.paymentRequestId : '',
    userId: typeof data.userId === 'string' ? data.userId : '',
    adminUid: typeof data.adminUid === 'string' ? data.adminUid : null,
    action: data.action as PaymentAuditAction,
    previousStatus: (data.previousStatus as PaymentRequestV2Status | null) ?? null,
    newStatus: data.newStatus as PaymentRequestV2Status,
    planId: data.planId as PurchasablePlanId,
    amountCents: typeof data.amountCents === 'number' ? data.amountCents : 0,
    currency: CANONICAL_CURRENCY,
    timestamp: toIsoString(data.timestamp) ?? '',
    reason: typeof data.reason === 'string' ? data.reason : null,
    adminNote: typeof data.adminNote === 'string' ? data.adminNote : null,
  };
}

function getAuditLifecycleRank(event: Pick<PaymentAuditEvent, 'action' | 'previousStatus' | 'newStatus'>): number {
  if (event.action === 'request_created' || event.previousStatus === null) return 0;
  if (event.newStatus === 'pending') return 1;
  return 2;
}

/**
 * Deterministic ordering for immutable payment audit events:
 * 1. Chronological timestamp ascending (invalid/missing timestamps sort last).
 * 2. Causal lifecycle rank (request_created before intermediate/terminal transitions).
 * 3. Stable eventId ascending tie-breaker.
 */
export function comparePaymentAuditEvents(a: PaymentAuditEvent, b: PaymentAuditEvent): number {
  const aMs = Date.parse(a.timestamp);
  const bMs = Date.parse(b.timestamp);
  const aValid = Number.isFinite(aMs);
  const bValid = Number.isFinite(bMs);
  if (aValid && bValid && aMs !== bMs) return aMs - bMs;
  if (aValid !== bValid) return aValid ? -1 : 1;
  const rankDiff = getAuditLifecycleRank(a) - getAuditLifecycleRank(b);
  if (rankDiff !== 0) return rankDiff;
  return a.eventId.localeCompare(b.eventId);
}

function buildAuditDoc(params: {
  eventId: string;
  paymentRequestId: string;
  userId: string;
  adminUid: string | null;
  action: PaymentAuditAction;
  previousStatus: PaymentRequestV2Status | null;
  newStatus: PaymentRequestV2Status;
  planId: PurchasablePlanId;
  amountCents: number;
  nowTs: AdminTimestamp;
  reason?: string | null;
  adminNote?: string | null;
}) {
  return {
    eventId: params.eventId,
    paymentRequestId: params.paymentRequestId,
    userId: params.userId,
    adminUid: params.adminUid,
    action: params.action,
    previousStatus: params.previousStatus,
    newStatus: params.newStatus,
    planId: params.planId,
    amountCents: params.amountCents,
    currency: CANONICAL_CURRENCY,
    timestamp: params.nowTs,
    reason: params.reason ?? null,
    adminNote: params.adminNote ?? null,
  };
}

function isActiveFounderEntitlement(data: Record<string, unknown> | undefined): boolean {
  if (!data) return false;
  return (
    data.tier === 'pro' &&
    data.status === 'active' &&
    data.planId === 'founder_lifetime' &&
    data.isLifetime !== false &&
    (data.expiresAt === null || data.expiresAt === undefined)
  );
}

function isActiveRecurringEntitlement(
  data: Record<string, unknown> | undefined,
  nowMs: number,
): { active: boolean; expiresMs: number | null; planId: string | null; startedAt: unknown } {
  if (!data || data.tier !== 'pro' || data.status !== 'active' || data.isLifetime === true) {
    return { active: false, expiresMs: null, planId: null, startedAt: null };
  }
  const expiresMs = toDateMs(data.expiresAt);
  if (expiresMs === null || expiresMs <= nowMs) {
    return { active: false, expiresMs: null, planId: null, startedAt: null };
  }
  return {
    active: true,
    expiresMs,
    planId: typeof data.planId === 'string' ? data.planId : null,
    startedAt: data.startedAt ?? null,
  };
}

function makeLockDocId(uid: string, planId: PurchasablePlanId): string {
  return `${uid}__${planId}`;
}

function makeIdempotencyDocId(uid: string, idempotencyKey: string): string {
  return `${uid}__${idempotencyKey}`;
}

export interface PaymentServiceDeps {
  db: Firestore;
  nowMs?: () => number;
  idGenerator?: () => string;
  requestTtlMs?: number;
}

export interface CreatePaymentRequestInput {
  userId: string;
  planId: PurchasablePlanId;
  idempotencyKey: string;
  referenceCode?: string;
  note?: string;
}

export interface CreatePaymentRequestResult {
  request: PaymentRequestV2;
  idempotentReplay: boolean;
}

export async function isVerifiedAdminUid(db: Firestore, uid: string): Promise<boolean> {
  if (!isValidResourceId(uid)) return false;
  const snap = await db.collection(PAYMENT_COLLECTIONS.admins).doc(uid).get();
  return snap.exists;
}

export async function getFounderCapSummary(db: Firestore): Promise<FounderCapSummary> {
  const snap = await db.collection(PAYMENT_COLLECTIONS.counters).doc(FOUNDER_COUNTER_DOC_ID).get();
  const approvedCount =
    snap.exists && typeof snap.data()?.approvedCount === 'number' && Number.isInteger(snap.data()?.approvedCount)
      ? (snap.data()?.approvedCount as number)
      : 0;
  return {
    approvedCount,
    limit: FOUNDER_LIFETIME_MAX_PURCHASES,
    remaining: Math.max(0, FOUNDER_LIFETIME_MAX_PURCHASES - approvedCount),
  };
}

export async function createPaymentRequest(
  deps: PaymentServiceDeps,
  input: CreatePaymentRequestInput,
): Promise<CreatePaymentRequestResult> {
  const { db } = deps;
  const nowMs = (deps.nowMs ?? Date.now)();
  const ttlMs = deps.requestTtlMs ?? PAYMENT_REQUEST_TTL_MS;
  const genId = deps.idGenerator ?? randomUUID;
  const nowTs = Timestamp.fromMillis(nowMs);
  const expiresTs = Timestamp.fromMillis(nowMs + ttlMs);

  const plan = PLAN_CATALOG[input.planId];
  if (!plan || plan.tier !== 'pro' || plan.billingType === 'none') {
    throw new PaymentServiceError(400, 'INVALID_PLAN', 'Only paid Pro plans can be requested.');
  }

  const idempotencyRef = db
    .collection(PAYMENT_COLLECTIONS.idempotency)
    .doc(makeIdempotencyDocId(input.userId, input.idempotencyKey));
  const lockRef = db
    .collection(PAYMENT_COLLECTIONS.activeLocks)
    .doc(makeLockDocId(input.userId, input.planId));
  const entitlementRef = db.collection(PAYMENT_COLLECTIONS.entitlements).doc(input.userId);
  const counterRef = db.collection(PAYMENT_COLLECTIONS.counters).doc(FOUNDER_COUNTER_DOC_ID);
  const founderClaimRef = db.collection(PAYMENT_COLLECTIONS.founderClaims).doc(input.userId);

  return db.runTransaction(async tx => {
    // ALL READS FIRST (Firestore transaction requirement)
    const idempSnap = await tx.get(idempotencyRef);
    if (idempSnap.exists) {
      const idempData = idempSnap.data() ?? {};
      if (idempData.planId !== input.planId) {
        throw new PaymentServiceError(
          409,
          'IDEMPOTENCY_KEY_CONFLICT',
          'This idempotency key was already used for a different plan.',
        );
      }
      const existingReqId = typeof idempData.paymentRequestId === 'string' ? idempData.paymentRequestId : '';
      if (!existingReqId) {
        throw new PaymentServiceError(409, 'IDEMPOTENCY_KEY_CONFLICT', 'Existing payment request could not be resolved.');
      }
      const existingReqSnap = await tx.get(db.collection(PAYMENT_COLLECTIONS.requests).doc(existingReqId));
      const serialized = existingReqSnap.exists
        ? serializePaymentRequest(existingReqSnap.id, existingReqSnap.data() ?? {})
        : null;
      if (!serialized) {
        throw new PaymentServiceError(409, 'IDEMPOTENCY_KEY_CONFLICT', 'Existing payment request record is unavailable.');
      }
      return { request: serialized, idempotentReplay: true };
    }

    const [lockSnap, entSnap, counterSnap, founderClaimSnap] = await Promise.all([
      tx.get(lockRef),
      tx.get(entitlementRef),
      input.planId === 'founder_lifetime' ? tx.get(counterRef) : Promise.resolve(null),
      input.planId === 'founder_lifetime' ? tx.get(founderClaimRef) : Promise.resolve(null),
    ]);

    const entData = entSnap.exists ? (entSnap.data() as Record<string, unknown>) : undefined;
    if (isActiveFounderEntitlement(entData)) {
      throw new PaymentServiceError(
        409,
        input.planId === 'founder_lifetime' ? 'ALREADY_FOUNDER' : 'STRONGER_ENTITLEMENT_EXISTS',
        'This account already holds active Founder Lifetime access.',
      );
    }

    if (input.planId === 'founder_lifetime') {
      if (founderClaimSnap?.exists) {
        throw new PaymentServiceError(
          409,
          'ALREADY_FOUNDER',
          'This account has already claimed a Founder Lifetime slot.',
        );
      }
      const approvedCount =
        counterSnap?.exists && typeof counterSnap.data()?.approvedCount === 'number'
          ? (counterSnap.data()?.approvedCount as number)
          : 0;
      if (approvedCount >= FOUNDER_LIFETIME_MAX_PURCHASES) {
        throw new PaymentServiceError(
          409,
          'FOUNDER_CAP_REACHED',
          `All ${FOUNDER_LIFETIME_MAX_PURCHASES} Founder Lifetime purchases have been claimed.`,
        );
      }
    }

    let staleLockedReqId: string | null = null;
    let staleLockedReqData: Record<string, unknown> | null = null;
    if (lockSnap.exists) {
      const lockData = lockSnap.data() ?? {};
      const lockedReqId = typeof lockData.paymentRequestId === 'string' ? lockData.paymentRequestId : '';
      if (lockedReqId) {
        const lockedReqRef = db.collection(PAYMENT_COLLECTIONS.requests).doc(lockedReqId);
        const lockedReqSnap = await tx.get(lockedReqRef);
        if (lockedReqSnap.exists) {
          const lockedReqData = lockedReqSnap.data() ?? {};
          const lockedExpiresMs = toDateMs(lockedReqData.requestExpiresAt);
          if (lockedReqData.status === 'pending') {
            if (lockedExpiresMs !== null && lockedExpiresMs > nowMs) {
              throw new PaymentServiceError(
                409,
                'DUPLICATE_PENDING_REQUEST',
                'You already have an active pending request for this plan. Wait for review or cancel it first.',
              );
            }
            // Mark stale pending request as expired before allowing a new one
            staleLockedReqId = lockedReqId;
            staleLockedReqData = lockedReqData;
          }
        }
      }
    }

    // ALL WRITES
    if (staleLockedReqId && staleLockedReqData) {
      tx.update(db.collection(PAYMENT_COLLECTIONS.requests).doc(staleLockedReqId), {
        status: 'expired',
        updatedAt: nowTs,
      });
      const expireEventId = `evt_${genId()}`;
      tx.set(
        db.collection(PAYMENT_COLLECTIONS.audit).doc(expireEventId),
        buildAuditDoc({
          eventId: expireEventId,
          paymentRequestId: staleLockedReqId,
          userId: input.userId,
          adminUid: null,
          action: 'request_expired',
          previousStatus: 'pending',
          newStatus: 'expired',
          planId: input.planId,
          amountCents:
            typeof staleLockedReqData.amountCents === 'number'
              ? staleLockedReqData.amountCents
              : plan.amountCents,
          nowTs,
          reason: 'Request expired before review.',
        }),
      );
    }

    const requestId = `pay_${genId()}`;
    const eventId = `evt_${genId()}`;
    const reqDoc = {
      id: requestId,
      schemaVersion: 2 as const,
      userId: input.userId,
      planId: input.planId,
      billingType: plan.billingType,
      amountCents: plan.amountCents,
      currency: CANONICAL_CURRENCY,
      status: 'pending' as const,
      referenceCode: input.referenceCode ?? null,
      note: input.note ?? null,
      idempotencyKey: input.idempotencyKey,
      createdAt: nowTs,
      updatedAt: nowTs,
      requestExpiresAt: expiresTs,
      reviewedAt: null,
      reviewedBy: null,
      adminNote: null,
      rejectionReason: null,
      cancelledAt: null,
      cancellationReason: null,
      grantedEntitlementExpiresAt: null,
    };

    tx.set(db.collection(PAYMENT_COLLECTIONS.requests).doc(requestId), reqDoc);
    tx.set(idempotencyRef, {
      paymentRequestId: requestId,
      userId: input.userId,
      planId: input.planId,
      createdAt: nowTs,
    });
    tx.set(lockRef, {
      paymentRequestId: requestId,
      userId: input.userId,
      planId: input.planId,
      requestExpiresAt: expiresTs,
      createdAt: nowTs,
    });
    tx.set(
      db.collection(PAYMENT_COLLECTIONS.audit).doc(eventId),
      buildAuditDoc({
        eventId,
        paymentRequestId: requestId,
        userId: input.userId,
        adminUid: null,
        action: 'request_created',
        previousStatus: null,
        newStatus: 'pending',
        planId: input.planId,
        amountCents: plan.amountCents,
        nowTs,
        reason: input.referenceCode ? `ref:${input.referenceCode}` : null,
      }),
    );

    const serialized = serializePaymentRequest(requestId, reqDoc);
    if (!serialized) {
      throw new PaymentServiceError(500, 'SERIALIZATION_ERROR', 'Failed to serialize payment request.');
    }
    return { request: serialized, idempotentReplay: false };
  });
}

export async function listUserPaymentRequests(
  deps: PaymentServiceDeps,
  userId: string,
  limitCount = 25,
): Promise<PaymentRequestV2[]> {
  const safeLimit = Math.min(Math.max(1, limitCount), 50);
  const snap = await deps.db
    .collection(PAYMENT_COLLECTIONS.requests)
    .where('userId', '==', userId)
    .where('schemaVersion', '==', 2)
    .limit(safeLimit)
    .get();

  const items: PaymentRequestV2[] = [];
  for (const docSnap of snap.docs) {
    const serialized = serializePaymentRequest(docSnap.id, docSnap.data() ?? {});
    if (serialized) items.push(serialized);
  }
  return items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function getPaymentRequestForUser(
  deps: PaymentServiceDeps,
  userId: string,
  requestId: string,
): Promise<PaymentRequestV2> {
  if (!isValidResourceId(requestId)) {
    throw new PaymentServiceError(400, 'INVALID_REQUEST_ID', 'Invalid payment request ID.');
  }
  const snap = await deps.db.collection(PAYMENT_COLLECTIONS.requests).doc(requestId).get();
  if (!snap.exists) {
    throw new PaymentServiceError(404, 'NOT_FOUND', 'Payment request not found.');
  }
  const serialized = serializePaymentRequest(snap.id, snap.data() ?? {});
  if (!serialized || serialized.userId !== userId) {
    throw new PaymentServiceError(404, 'NOT_FOUND', 'Payment request not found.');
  }
  return serialized;
}

export async function cancelPaymentRequest(
  deps: PaymentServiceDeps,
  params: { userId: string; requestId: string; reason?: string },
): Promise<PaymentRequestV2> {
  if (!isValidResourceId(params.requestId)) {
    throw new PaymentServiceError(400, 'INVALID_REQUEST_ID', 'Invalid payment request ID.');
  }
  const { db } = deps;
  const nowMs = (deps.nowMs ?? Date.now)();
  const genId = deps.idGenerator ?? randomUUID;
  const nowTs = Timestamp.fromMillis(nowMs);
  const reqRef = db.collection(PAYMENT_COLLECTIONS.requests).doc(params.requestId);

  return db.runTransaction(async tx => {
    const snap = await tx.get(reqRef);
    if (!snap.exists) {
      throw new PaymentServiceError(404, 'NOT_FOUND', 'Payment request not found.');
    }
    const data = snap.data() ?? {};
    const serialized = serializePaymentRequest(snap.id, data);
    if (!serialized || serialized.userId !== params.userId) {
      throw new PaymentServiceError(404, 'NOT_FOUND', 'Payment request not found.');
    }

    const lockRef = db
      .collection(PAYMENT_COLLECTIONS.activeLocks)
      .doc(makeLockDocId(serialized.userId, serialized.planId));
    const lockSnap = await tx.get(lockRef);

    if (!canTransitionPaymentStatus(serialized.status, 'cancelled')) {
      throw new PaymentServiceError(
        409,
        'INVALID_STATE_TRANSITION',
        `Cannot cancel a payment request in '${serialized.status}' status.`,
      );
    }

    const expiresMs = Date.parse(serialized.requestExpiresAt);
    const isExpired = expiresMs <= nowMs;
    const targetStatus: PaymentRequestV2Status = isExpired ? 'expired' : 'cancelled';
    const action: PaymentAuditAction = isExpired ? 'request_expired' : 'request_cancelled';
    const reasonText = isExpired ? 'Request expired before cancellation.' : params.reason ?? null;

    const updateFields = isExpired
      ? { status: 'expired', updatedAt: nowTs }
      : {
          status: 'cancelled',
          cancelledAt: nowTs,
          cancellationReason: params.reason ?? null,
          updatedAt: nowTs,
        };

    tx.update(reqRef, updateFields);
    if (lockSnap.exists && lockSnap.data()?.paymentRequestId === params.requestId) {
      tx.delete(lockRef);
    }

    const eventId = `evt_${genId()}`;
    tx.set(
      db.collection(PAYMENT_COLLECTIONS.audit).doc(eventId),
      buildAuditDoc({
        eventId,
        paymentRequestId: params.requestId,
        userId: serialized.userId,
        adminUid: null,
        action,
        previousStatus: 'pending',
        newStatus: targetStatus,
        planId: serialized.planId,
        amountCents: serialized.amountCents,
        nowTs,
        reason: reasonText,
      }),
    );

    if (isExpired) {
      throw new PaymentServiceError(
        409,
        'REQUEST_EXPIRED',
        'This payment request has already expired.',
      );
    }

    return {
      ...serialized,
      status: 'cancelled',
      cancelledAt: nowTs.toDate().toISOString(),
      cancellationReason: params.reason ?? null,
      updatedAt: nowTs.toDate().toISOString(),
    };
  });
}

export async function listAdminPaymentRequests(
  deps: PaymentServiceDeps,
  options: { status?: PaymentRequestV2Status; limitCount?: number } = {},
): Promise<{ requests: PaymentRequestV2[]; founderCap: FounderCapSummary }> {
  const safeLimit = Math.min(Math.max(1, options.limitCount ?? 50), 100);
  const statusFilter = options.status ?? 'pending';
  const [snap, founderCap] = await Promise.all([
    deps.db
      .collection(PAYMENT_COLLECTIONS.requests)
      .where('schemaVersion', '==', 2)
      .where('status', '==', statusFilter)
      .limit(safeLimit)
      .get(),
    getFounderCapSummary(deps.db),
  ]);

  const requests: PaymentRequestV2[] = [];
  for (const docSnap of snap.docs) {
    const serialized = serializePaymentRequest(docSnap.id, docSnap.data() ?? {});
    if (serialized) requests.push(serialized);
  }
  requests.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return { requests, founderCap };
}

export async function getAdminPaymentRequestDetail(
  deps: PaymentServiceDeps,
  requestId: string,
): Promise<{ request: PaymentRequestV2; auditEvents: PaymentAuditEvent[]; founderCap: FounderCapSummary }> {
  if (!isValidResourceId(requestId)) {
    throw new PaymentServiceError(400, 'INVALID_REQUEST_ID', 'Invalid payment request ID.');
  }
  const [reqSnap, auditSnap, founderCap] = await Promise.all([
    deps.db.collection(PAYMENT_COLLECTIONS.requests).doc(requestId).get(),
    deps.db
      .collection(PAYMENT_COLLECTIONS.audit)
      .where('paymentRequestId', '==', requestId)
      .limit(50)
      .get(),
    getFounderCapSummary(deps.db),
  ]);
  if (!reqSnap.exists) {
    throw new PaymentServiceError(404, 'NOT_FOUND', 'Payment request not found.');
  }
  const request = serializePaymentRequest(reqSnap.id, reqSnap.data() ?? {});
  if (!request) {
    throw new PaymentServiceError(404, 'NOT_FOUND', 'Payment request not found.');
  }
  const auditEvents = auditSnap.docs
    .map(d => serializeAuditEvent(d.id, d.data() ?? {}))
    .sort(comparePaymentAuditEvents);

  return { request, auditEvents, founderCap };
}

export type ApprovePaymentOutcome =
  | { kind: 'approved'; request: PaymentRequestV2; auditEvent: PaymentAuditEvent; founderCap: FounderCapSummary }
  | { kind: 'expired'; request: PaymentRequestV2; auditEvent: PaymentAuditEvent };

/**
 * Approves a pending payment request atomically inside a Firestore transaction.
 *
 * Guarantees:
 * - Only `pending` -> `approved` is allowed; repeated or terminal approvals fail with 409.
 * - Founder Lifetime approvals atomically enforce the 50-purchase global cap AND one-per-user claim.
 * - Recurring Pro approvals extend from the existing future expiry timestamp instead of discarding paid time.
 * - Active Founder Lifetime cannot be overwritten by a recurring plan approval.
 * - Emits an immutable server-generated audit event inside the same transaction.
 */
export async function approvePaymentRequest(
  deps: PaymentServiceDeps,
  params: { adminUid: string; requestId: string; adminNote?: string },
): Promise<ApprovePaymentOutcome> {
  if (!isValidResourceId(params.requestId)) {
    throw new PaymentServiceError(400, 'INVALID_REQUEST_ID', 'Invalid payment request ID.');
  }
  const { db } = deps;
  const nowMs = (deps.nowMs ?? Date.now)();
  const nowDate = new Date(nowMs);
  const nowTs = Timestamp.fromMillis(nowMs);
  const genId = deps.idGenerator ?? randomUUID;
  const reqRef = db.collection(PAYMENT_COLLECTIONS.requests).doc(params.requestId);
  const counterRef = db.collection(PAYMENT_COLLECTIONS.counters).doc(FOUNDER_COUNTER_DOC_ID);

  return db.runTransaction(async tx => {
    // 1. Read request first
    const reqSnap = await tx.get(reqRef);
    if (!reqSnap.exists) {
      throw new PaymentServiceError(404, 'NOT_FOUND', 'Payment request not found.');
    }
    const request = serializePaymentRequest(reqSnap.id, reqSnap.data() ?? {});
    if (!request) {
      throw new PaymentServiceError(404, 'NOT_FOUND', 'Payment request record is malformed or unsupported.');
    }

    if (!canTransitionPaymentStatus(request.status, 'approved')) {
      throw new PaymentServiceError(
        409,
        request.status === 'approved' ? 'ALREADY_APPROVED' : 'INVALID_STATE_TRANSITION',
        `Cannot approve a payment request in '${request.status}' status.`,
      );
    }

    // 2. Read all dependent documents BEFORE any write
    const entitlementRef = db.collection(PAYMENT_COLLECTIONS.entitlements).doc(request.userId);
    const lockRef = db
      .collection(PAYMENT_COLLECTIONS.activeLocks)
      .doc(makeLockDocId(request.userId, request.planId));
    const founderClaimRef = db.collection(PAYMENT_COLLECTIONS.founderClaims).doc(request.userId);

    const [entSnap, lockSnap, counterSnap, founderClaimSnap] = await Promise.all([
      tx.get(entitlementRef),
      tx.get(lockRef),
      request.planId === 'founder_lifetime' ? tx.get(counterRef) : Promise.resolve(null),
      request.planId === 'founder_lifetime' ? tx.get(founderClaimRef) : Promise.resolve(null),
    ]);

    // Handle lazy expiration atomically (commits expired status + audit event + lock cleanup)
    if (Date.parse(request.requestExpiresAt) <= nowMs) {
      const expireEventId = `evt_${genId()}`;
      const expireAudit = buildAuditDoc({
        eventId: expireEventId,
        paymentRequestId: request.id,
        userId: request.userId,
        adminUid: params.adminUid,
        action: 'request_expired',
        previousStatus: 'pending',
        newStatus: 'expired',
        planId: request.planId,
        amountCents: request.amountCents,
        nowTs,
        reason: 'Payment request passed expiration window before approval.',
        adminNote: params.adminNote ?? null,
      });
      tx.update(reqRef, { status: 'expired', updatedAt: nowTs });
      if (lockSnap.exists && lockSnap.data()?.paymentRequestId === request.id) {
        tx.delete(lockRef);
      }
      tx.set(db.collection(PAYMENT_COLLECTIONS.audit).doc(expireEventId), expireAudit);
      return {
        kind: 'expired' as const,
        request: {
          ...request,
          status: 'expired',
          updatedAt: nowDate.toISOString(),
        },
        auditEvent: serializeAuditEvent(expireEventId, expireAudit),
      };
    }

    const plan = PLAN_CATALOG[request.planId];
    const existingEnt = entSnap.exists ? (entSnap.data() as Record<string, unknown>) : undefined;
    const currentFounderCount =
      counterSnap?.exists && typeof counterSnap.data()?.approvedCount === 'number'
        ? (counterSnap.data()?.approvedCount as number)
        : 0;

    // 3. Enforce stronger-entitlement and Founder Lifetime cap invariants BEFORE any write
    if (isActiveFounderEntitlement(existingEnt)) {
      throw new PaymentServiceError(
        409,
        request.planId === 'founder_lifetime' ? 'ALREADY_FOUNDER' : 'STRONGER_ENTITLEMENT_EXISTS',
        'Cannot overwrite an existing active Founder Lifetime entitlement.',
      );
    }

    let grantedExpiresTs: AdminTimestamp | null = null;
    let grantedExpiresIso: string | null = null;
    let nextFounderCount = currentFounderCount;

    if (request.planId === 'founder_lifetime') {
      if (founderClaimSnap?.exists) {
        throw new PaymentServiceError(
          409,
          'ALREADY_FOUNDER',
          'This user has already been granted a Founder Lifetime entitlement.',
        );
      }
      if (currentFounderCount >= FOUNDER_LIFETIME_MAX_PURCHASES) {
        throw new PaymentServiceError(
          409,
          'FOUNDER_CAP_REACHED',
          `Founder Lifetime purchase cap (${FOUNDER_LIFETIME_MAX_PURCHASES}) has been reached.`,
        );
      }
      nextFounderCount = currentFounderCount + 1;
      tx.set(counterRef, {
        approvedCount: nextFounderCount,
        limit: FOUNDER_LIFETIME_MAX_PURCHASES,
        updatedAt: nowTs,
      });
      tx.set(founderClaimRef, {
        userId: request.userId,
        paymentRequestId: request.id,
        grantedAt: nowTs,
      });
      tx.set(entitlementRef, {
        tier: 'pro',
        status: 'active',
        planId: 'founder_lifetime',
        billingType: 'one_time',
        source: 'manual_payment',
        startedAt: nowTs,
        expiresAt: null,
        isLifetime: true,
        planLabel: plan.name,
        paymentRef: request.id,
        updatedAt: nowTs,
        updatedBy: params.adminUid,
      });
    } else {
      const months = plan.duration.kind === 'period' ? plan.duration.months : 1;
      const recurringInfo = isActiveRecurringEntitlement(existingEnt, nowMs);
      const baseDate = recurringInfo.active && recurringInfo.expiresMs !== null
        ? new Date(recurringInfo.expiresMs)
        : nowDate;
      const nextExpiryDate = addCalendarMonthsUtc(baseDate, months);
      grantedExpiresTs = Timestamp.fromDate(nextExpiryDate);
      grantedExpiresIso = nextExpiryDate.toISOString();

      // Never silently downgrade an active annual planId to monthly when extending remaining time
      const effectivePlanId: PurchasablePlanId =
        recurringInfo.active && recurringInfo.planId === 'pro_annual' && request.planId === 'pro_monthly'
          ? 'pro_annual'
          : request.planId;
      const effectiveStartedAt =
        recurringInfo.active && recurringInfo.startedAt ? recurringInfo.startedAt : nowTs;

      tx.set(entitlementRef, {
        tier: 'pro',
        status: 'active',
        planId: effectivePlanId,
        billingType: 'recurring',
        source: 'manual_payment',
        startedAt: effectiveStartedAt,
        expiresAt: grantedExpiresTs,
        isLifetime: false,
        planLabel: PLAN_CATALOG[effectivePlanId].name,
        paymentRef: request.id,
        updatedAt: nowTs,
        updatedBy: params.adminUid,
      });
    }

    // 4. Transition request, release lock, write immutable audit event
    tx.update(reqRef, {
      status: 'approved',
      reviewedAt: nowTs,
      reviewedBy: params.adminUid,
      adminNote: params.adminNote ?? null,
      grantedEntitlementExpiresAt: grantedExpiresTs,
      updatedAt: nowTs,
    });
    if (lockSnap.exists && lockSnap.data()?.paymentRequestId === request.id) {
      tx.delete(lockRef);
    }

    const eventId = `evt_${genId()}`;
    const auditDoc = buildAuditDoc({
      eventId,
      paymentRequestId: request.id,
      userId: request.userId,
      adminUid: params.adminUid,
      action: 'request_approved',
      previousStatus: 'pending',
      newStatus: 'approved',
      planId: request.planId,
      amountCents: request.amountCents,
      nowTs,
      adminNote: params.adminNote ?? null,
    });
    tx.set(db.collection(PAYMENT_COLLECTIONS.audit).doc(eventId), auditDoc);

    return {
      kind: 'approved' as const,
      request: {
        ...request,
        status: 'approved',
        reviewedAt: nowDate.toISOString(),
        reviewedBy: params.adminUid,
        adminNote: params.adminNote ?? null,
        grantedEntitlementExpiresAt: grantedExpiresIso,
        updatedAt: nowDate.toISOString(),
      },
      auditEvent: serializeAuditEvent(eventId, auditDoc),
      founderCap: {
        approvedCount: nextFounderCount,
        limit: FOUNDER_LIFETIME_MAX_PURCHASES,
        remaining: Math.max(0, FOUNDER_LIFETIME_MAX_PURCHASES - nextFounderCount),
      },
    };
  });
}

export async function rejectPaymentRequest(
  deps: PaymentServiceDeps,
  params: { adminUid: string; requestId: string; reason: string; adminNote?: string },
): Promise<{ request: PaymentRequestV2; auditEvent: PaymentAuditEvent }> {
  if (!isValidResourceId(params.requestId)) {
    throw new PaymentServiceError(400, 'INVALID_REQUEST_ID', 'Invalid payment request ID.');
  }
  const { db } = deps;
  const nowMs = (deps.nowMs ?? Date.now)();
  const nowDate = new Date(nowMs);
  const nowTs = Timestamp.fromMillis(nowMs);
  const genId = deps.idGenerator ?? randomUUID;
  const reqRef = db.collection(PAYMENT_COLLECTIONS.requests).doc(params.requestId);

  return db.runTransaction(async tx => {
    const reqSnap = await tx.get(reqRef);
    if (!reqSnap.exists) {
      throw new PaymentServiceError(404, 'NOT_FOUND', 'Payment request not found.');
    }
    const request = serializePaymentRequest(reqSnap.id, reqSnap.data() ?? {});
    if (!request) {
      throw new PaymentServiceError(404, 'NOT_FOUND', 'Payment request record is malformed or unsupported.');
    }
    if (!canTransitionPaymentStatus(request.status, 'rejected')) {
      throw new PaymentServiceError(
        409,
        'INVALID_STATE_TRANSITION',
        `Cannot reject a payment request in '${request.status}' status.`,
      );
    }

    const lockRef = db
      .collection(PAYMENT_COLLECTIONS.activeLocks)
      .doc(makeLockDocId(request.userId, request.planId));
    const lockSnap = await tx.get(lockRef);

    tx.update(reqRef, {
      status: 'rejected',
      reviewedAt: nowTs,
      reviewedBy: params.adminUid,
      rejectionReason: params.reason,
      adminNote: params.adminNote ?? null,
      updatedAt: nowTs,
    });
    if (lockSnap.exists && lockSnap.data()?.paymentRequestId === request.id) {
      tx.delete(lockRef);
    }

    const eventId = `evt_${genId()}`;
    const auditDoc = buildAuditDoc({
      eventId,
      paymentRequestId: request.id,
      userId: request.userId,
      adminUid: params.adminUid,
      action: 'request_rejected',
      previousStatus: 'pending',
      newStatus: 'rejected',
      planId: request.planId,
      amountCents: request.amountCents,
      nowTs,
      reason: params.reason,
      adminNote: params.adminNote ?? null,
    });
    tx.set(db.collection(PAYMENT_COLLECTIONS.audit).doc(eventId), auditDoc);

    return {
      request: {
        ...request,
        status: 'rejected',
        reviewedAt: nowDate.toISOString(),
        reviewedBy: params.adminUid,
        rejectionReason: params.reason,
        adminNote: params.adminNote ?? null,
        updatedAt: nowDate.toISOString(),
      },
      auditEvent: serializeAuditEvent(eventId, auditDoc),
    };
  });
}
