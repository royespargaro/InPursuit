import { deleteApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  handleAdminApprovePaymentHttp,
  handleAdminGetPaymentHttp,
  handleAdminListPaymentsHttp,
  handleAdminRejectPaymentHttp,
  handleCancelMyPaymentRequestHttp,
  handleCreatePaymentRequestHttp,
} from '../../api/_lib/paymentHttp';
import {
  approvePaymentRequest,
  cancelPaymentRequest,
  createPaymentRequest,
  FOUNDER_COUNTER_DOC_ID,
  getAdminPaymentRequestDetail,
  getFounderCapSummary,
  PAYMENT_COLLECTIONS,
  PaymentServiceError,
  rejectPaymentRequest,
} from '../../api/_lib/paymentService';
import { FOUNDER_LIFETIME_MAX_PURCHASES, PLAN_CATALOG } from '../services/planCatalog';

const PROJECT_ID = 'demo-inpursuit';
const ADMIN_APP_NAME = 'payments-emulator-test';
const ADMIN_UID = 'verified-admin-1';
const USER_A = 'buyer-a';
const USER_B = 'buyer-b';

let adminApp: App;
let db: Firestore;

async function clearEmulatorDb() {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (!host) {
    throw new Error('FIRESTORE_EMULATOR_HOST is not set. Run via `npm run test:rules`.');
  }
  const url = `http://${host}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
  const res = await fetch(url, { method: 'DELETE' });
  if (!res.ok) {
    throw new Error(`Failed to clear Firestore emulator database: HTTP ${res.status}`);
  }
}

async function seedAdmin(uid = ADMIN_UID) {
  await db.collection(PAYMENT_COLLECTIONS.admins).doc(uid).set({
    role: 'admin',
    createdAt: '2026-01-01T00:00:00.000Z',
  });
}

describe('PR2 Payment Lifecycle, Atomic Founder Cap & Entitlement Grants (Real Firestore Emulator)', () => {
  beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error('FIRESTORE_EMULATOR_HOST is not set. Run via `npm run test:rules`.');
    }
    const existing = getApps().find(app => app.name === ADMIN_APP_NAME);
    adminApp = existing ?? initializeApp({ projectId: PROJECT_ID }, ADMIN_APP_NAME);
    db = getFirestore(adminApp);
  });

  afterAll(async () => {
    await deleteApp(adminApp);
  });

  beforeEach(async () => {
    await clearEmulatorDb();
    await seedAdmin();
  });

  it('creates authoritative USD payment requests, enforces idempotency, and blocks duplicates', async () => {
    const fixedNow = Date.parse('2026-12-25T10:00:00.000Z');
    const deps = { db, nowMs: () => fixedNow };

    const first = await createPaymentRequest(deps, {
      userId: USER_A,
      planId: 'pro_monthly',
      idempotencyKey: 'idem_monthly_001',
      referenceCode: 'REF-100',
      note: 'Monthly request',
    });
    expect(first.idempotentReplay).toBe(false);
    expect(first.request.amountCents).toBe(PLAN_CATALOG.pro_monthly.amountCents);
    expect(first.request.currency).toBe('USD');
    expect(first.request.status).toBe('pending');
    expect(first.request.billingType).toBe('recurring');

    // Same key + same plan replays existing request without duplicate creation
    const replay = await createPaymentRequest(deps, {
      userId: USER_A,
      planId: 'pro_monthly',
      idempotencyKey: 'idem_monthly_001',
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.request.id).toBe(first.request.id);

    // Same key + different plan fails with 409 IDEMPOTENCY_KEY_CONFLICT
    await expect(
      createPaymentRequest(deps, {
        userId: USER_A,
        planId: 'pro_annual',
        idempotencyKey: 'idem_monthly_001',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_CONFLICT' });

    // Different key + same plan while pending fails with 409 DUPLICATE_PENDING_REQUEST
    await expect(
      createPaymentRequest(deps, {
        userId: USER_A,
        planId: 'pro_monthly',
        idempotencyKey: 'idem_monthly_002',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'DUPLICATE_PENDING_REQUEST' });
  });

  it('enforces valid lifecycle transitions, prevents terminal rewrites, and records immutable audit trail', async () => {
    const fixedNow = Date.parse('2026-12-25T10:00:00.000Z');
    const deps = { db, nowMs: () => fixedNow };

    // Cancel path
    const toCancel = await createPaymentRequest(deps, {
      userId: USER_A,
      planId: 'pro_monthly',
      idempotencyKey: 'idem_cancel_001',
    });
    const cancelled = await cancelPaymentRequest(deps, {
      userId: USER_A,
      requestId: toCancel.request.id,
      reason: 'Changed mind',
    });
    expect(cancelled.status).toBe('cancelled');

    // Cannot approve or re-cancel a cancelled request
    await expect(
      approvePaymentRequest(deps, { adminUid: ADMIN_UID, requestId: toCancel.request.id }),
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_STATE_TRANSITION' });

    // Reject path
    const toReject = await createPaymentRequest(deps, {
      userId: USER_A,
      planId: 'pro_annual',
      idempotencyKey: 'idem_reject_001',
    });
    const rejected = await rejectPaymentRequest(deps, {
      adminUid: ADMIN_UID,
      requestId: toReject.request.id,
      reason: 'Receipt mismatch',
      adminNote: 'Asked user to verify transfer ID',
    });
    expect(rejected.request.status).toBe('rejected');
    expect(rejected.auditEvent.action).toBe('request_rejected');
    expect(rejected.auditEvent.previousStatus).toBe('pending');
    expect(rejected.auditEvent.newStatus).toBe('rejected');
    expect(rejected.auditEvent.adminUid).toBe(ADMIN_UID);
    expect(rejected.auditEvent.amountCents).toBe(PLAN_CATALOG.pro_annual.amountCents);

    // Cannot approve a rejected request
    await expect(
      approvePaymentRequest(deps, { adminUid: ADMIN_UID, requestId: toReject.request.id }),
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_STATE_TRANSITION' });

    // Lazy expiration path
    const toExpire = await createPaymentRequest(deps, {
      userId: USER_B,
      planId: 'pro_monthly',
      idempotencyKey: 'idem_expire_001',
    });
    const afterTtl = fixedNow + 8 * 24 * 60 * 60 * 1000;
    const expireOutcome = await approvePaymentRequest(
      { db, nowMs: () => afterTtl },
      { adminUid: ADMIN_UID, requestId: toExpire.request.id },
    );
    expect(expireOutcome.kind).toBe('expired');
    expect(expireOutcome.request.status).toBe('expired');
    expect(expireOutcome.auditEvent.action).toBe('request_expired');

    // Audit trail for rejected request contains creation + rejection
    const detail = await getAdminPaymentRequestDetail(deps, toReject.request.id);
    expect(detail.auditEvents.map(e => e.action)).toEqual(['request_created', 'request_rejected']);
  });

  it('grants monthly/annual Pro entitlements, extends remaining paid time, and protects Founder Lifetime from downgrade', async () => {
    const startMs = Date.parse('2026-01-31T00:00:00.000Z');
    const deps = { db, nowMs: () => startMs };

    // 1. Monthly grant with end-of-month clamping (Jan 31 + 1 month = Feb 28)
    const monthlyReq = await createPaymentRequest(deps, {
      userId: USER_A,
      planId: 'pro_monthly',
      idempotencyKey: 'idem_grant_m1',
    });
    const monthlyApproved = await approvePaymentRequest(deps, {
      adminUid: ADMIN_UID,
      requestId: monthlyReq.request.id,
      adminNote: 'Confirmed',
    });
    expect(monthlyApproved.kind).toBe('approved');
    if (monthlyApproved.kind !== 'approved') throw new Error('expected approved');
    expect(monthlyApproved.request.grantedEntitlementExpiresAt).toBe('2026-02-28T00:00:00.000Z');

    // Repeated approval fails with ALREADY_APPROVED and does not alter entitlement
    await expect(
      approvePaymentRequest(deps, { adminUid: ADMIN_UID, requestId: monthlyReq.request.id }),
    ).rejects.toMatchObject({ status: 409, code: 'ALREADY_APPROVED' });

    // 2. Annual purchase while monthly is still active EXTENDS from Feb 28, 2026 -> Feb 28, 2027
    const annualReq = await createPaymentRequest(
      { db, nowMs: () => Date.parse('2026-02-10T00:00:00.000Z') },
      { userId: USER_A, planId: 'pro_annual', idempotencyKey: 'idem_grant_a1' },
    );
    const annualApproved = await approvePaymentRequest(
      { db, nowMs: () => Date.parse('2026-02-10T00:00:00.000Z') },
      { adminUid: ADMIN_UID, requestId: annualReq.request.id },
    );
    expect(annualApproved.kind).toBe('approved');
    if (annualApproved.kind !== 'approved') throw new Error('expected approved');
    expect(annualApproved.request.grantedEntitlementExpiresAt).toBe('2027-02-28T00:00:00.000Z');

    // 3. Monthly renewal while annual is active keeps planId 'pro_annual' and extends to Mar 28, 2027
    const extendReq = await createPaymentRequest(
      { db, nowMs: () => Date.parse('2026-03-01T00:00:00.000Z') },
      { userId: USER_A, planId: 'pro_monthly', idempotencyKey: 'idem_grant_m2' },
    );
    await approvePaymentRequest(
      { db, nowMs: () => Date.parse('2026-03-01T00:00:00.000Z') },
      { adminUid: ADMIN_UID, requestId: extendReq.request.id },
    );
    const extendedEnt = (await db.collection(PAYMENT_COLLECTIONS.entitlements).doc(USER_A).get()).data()!;
    expect(extendedEnt.planId).toBe('pro_annual');
    expect((extendedEnt.expiresAt as Timestamp).toDate().toISOString()).toBe('2027-03-28T00:00:00.000Z');

    // 4. Founder Lifetime upgrade sets isLifetime: true, expiresAt: null, and blocks subsequent recurring grants
    const founderReq = await createPaymentRequest(deps, {
      userId: USER_A,
      planId: 'founder_lifetime',
      idempotencyKey: 'idem_grant_f1',
    });
    await approvePaymentRequest(deps, { adminUid: ADMIN_UID, requestId: founderReq.request.id });

    const founderEnt = (await db.collection(PAYMENT_COLLECTIONS.entitlements).doc(USER_A).get()).data()!;
    expect(founderEnt.planId).toBe('founder_lifetime');
    expect(founderEnt.billingType).toBe('one_time');
    expect(founderEnt.isLifetime).toBe(true);
    expect(founderEnt.expiresAt).toBeNull();

    // New monthly request is rejected because account holds active Founder Lifetime
    await expect(
      createPaymentRequest(deps, { userId: USER_A, planId: 'pro_monthly', idempotencyKey: 'idem_after_founder' }),
    ).rejects.toMatchObject({ status: 409, code: 'STRONGER_ENTITLEMENT_EXISTS' });

    // Pre-existing pending monthly request cannot overwrite Founder Lifetime on approval
    await db.collection(PAYMENT_COLLECTIONS.requests).doc('pay_stale_monthly').set({
      id: 'pay_stale_monthly',
      schemaVersion: 2,
      userId: USER_A,
      planId: 'pro_monthly',
      billingType: 'recurring',
      amountCents: 499,
      currency: 'USD',
      status: 'pending',
      referenceCode: null,
      note: null,
      idempotencyKey: 'idem_stale_m',
      createdAt: Timestamp.fromMillis(startMs),
      updatedAt: Timestamp.fromMillis(startMs),
      requestExpiresAt: Timestamp.fromMillis(startMs + 7 * 24 * 60 * 60 * 1000),
    });
    await expect(
      approvePaymentRequest(deps, { adminUid: ADMIN_UID, requestId: 'pay_stale_monthly' }),
    ).rejects.toMatchObject({ status: 409, code: 'STRONGER_ENTITLEMENT_EXISTS' });
  });

  it('atomically enforces the 50-purchase Founder Lifetime cap under concurrent approvals and ignores rejected/repeated requests', async () => {
    const nowMs = Date.parse('2026-12-25T12:00:00.000Z');
    const deps = { db, nowMs: () => nowMs };

    // Create 1 rejected request first — must NOT consume a slot
    const rejectedFounder = await createPaymentRequest(deps, {
      userId: 'founder-rejected',
      planId: 'founder_lifetime',
      idempotencyKey: 'idem_f_rejected',
    });
    await rejectPaymentRequest(deps, {
      adminUid: ADMIN_UID,
      requestId: rejectedFounder.request.id,
      reason: 'Payment not received',
    });
    expect((await getFounderCapSummary(db)).approvedCount).toBe(0);

    // Seed counter at 48 to verify full 50-cap boundary + concurrency cleanly (and verify full 50 count)
    // First test exact 48 -> 49 -> 50 -> 51st fails, AND concurrent race at slot 50!
    const requestIds: string[] = [];
    for (let i = 1; i <= 51; i++) {
      const created = await createPaymentRequest(deps, {
        userId: `founder-user-${i}`,
        planId: 'founder_lifetime',
        idempotencyKey: `idem_founder_cap_${i}`,
      });
      requestIds.push(created.request.id);
    }

    // Approve first 48 sequentially
    for (let i = 0; i < 48; i++) {
      const outcome = await approvePaymentRequest(deps, {
        adminUid: ADMIN_UID,
        requestId: requestIds[i],
      });
      expect(outcome.kind).toBe('approved');
    }

    // Repeated approval on #1 must NOT consume another slot
    await expect(
      approvePaymentRequest(deps, { adminUid: ADMIN_UID, requestId: requestIds[0] }),
    ).rejects.toMatchObject({ status: 409, code: 'ALREADY_APPROVED' });
    expect((await getFounderCapSummary(db)).approvedCount).toBe(48);

    // Now race the final 3 requests (#49, #50, #51) concurrently for only 2 remaining slots!
    const raceResults = await Promise.allSettled([
      approvePaymentRequest(deps, { adminUid: ADMIN_UID, requestId: requestIds[48] }),
      approvePaymentRequest(deps, { adminUid: ADMIN_UID, requestId: requestIds[49] }),
      approvePaymentRequest(deps, { adminUid: ADMIN_UID, requestId: requestIds[50] }),
    ]);

    const succeeded = raceResults.filter(r => r.status === 'fulfilled');
    const failed = raceResults.filter(r => r.status === 'rejected');

    expect(succeeded).toHaveLength(2);
    expect(failed).toHaveLength(1);
    const rejectionReason = (failed[0] as PromiseRejectedResult).reason;
    expect(rejectionReason).toBeInstanceOf(PaymentServiceError);
    expect((rejectionReason as PaymentServiceError).code).toBe('FOUNDER_CAP_REACHED');

    // Verify exact counter == 50, exactly 50 Founder entitlements, and 50 Founder claim docs
    const finalCap = await getFounderCapSummary(db);
    expect(finalCap).toEqual({
      approvedCount: FOUNDER_LIFETIME_MAX_PURCHASES,
      limit: FOUNDER_LIFETIME_MAX_PURCHASES,
      remaining: 0,
    });
    const claimsSnap = await db.collection(PAYMENT_COLLECTIONS.founderClaims).get();
    expect(claimsSnap.size).toBe(FOUNDER_LIFETIME_MAX_PURCHASES);
    const counterDoc = (await db.collection(PAYMENT_COLLECTIONS.counters).doc(FOUNDER_COUNTER_DOC_ID).get()).data()!;
    expect(counterDoc.approvedCount).toBe(50);

    // 52nd new request is blocked immediately at creation time
    await expect(
      createPaymentRequest(deps, {
        userId: 'founder-user-52',
        planId: 'founder_lifetime',
        idempotencyKey: 'idem_founder_cap_52',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'FOUNDER_CAP_REACHED' });
  });

  it('enforces end-to-end HTTP authorization: regular user cannot access admin routes, verified admin can review & approve', async () => {
    const httpDeps = {
      db,
      nowMs: () => Date.parse('2026-12-25T15:00:00.000Z'),
      verifyToken: async (token: string) => {
        if (token === 'admin-tok') return { uid: ADMIN_UID, email: 'admin@example.com', emailVerified: true };
        if (token === 'buyer-tok') return { uid: USER_A, email: 'buyer@example.com', emailVerified: true };
        throw new Error('bad token');
      },
      paymentInstructions: 'Configured ops payment instructions.',
    };

    // Buyer submits request (client never passes amount/currency)
    const createdRes = await handleCreatePaymentRequestHttp(
      {
        method: 'POST',
        authorizationHeader: 'Bearer buyer-tok',
        body: { planId: 'pro_annual', idempotencyKey: 'idem_http_001', referenceCode: 'TRX-HTTP' },
      },
      httpDeps,
    );
    expect(createdRes.status).toBe(201);
    const createdBody = createdRes.body as { request: { id: string; amountCents: number; currency: string }; paymentInstructionsConfigured: boolean };
    expect(createdBody.request.amountCents).toBe(3999);
    expect(createdBody.request.currency).toBe('USD');
    expect(createdBody.paymentInstructionsConfigured).toBe(true);

    // Client tampering attempt fails with 400
    const tamperRes = await handleCreatePaymentRequestHttp(
      {
        method: 'POST',
        authorizationHeader: 'Bearer buyer-tok',
        body: { planId: 'pro_monthly', idempotencyKey: 'idem_http_tamper', amountCents: 1 },
      },
      httpDeps,
    );
    expect(tamperRes.status).toBe(400);

    // Regular buyer blocked from admin endpoints with 403
    expect(
      (await handleAdminListPaymentsHttp({ method: 'GET', authorizationHeader: 'Bearer buyer-tok' }, httpDeps)).status,
    ).toBe(403);
    expect(
      (await handleAdminApprovePaymentHttp({ method: 'POST', authorizationHeader: 'Bearer buyer-tok', params: { id: createdBody.request.id } }, httpDeps)).status,
    ).toBe(403);
    expect(
      (await handleAdminRejectPaymentHttp({ method: 'POST', authorizationHeader: 'Bearer buyer-tok', params: { id: createdBody.request.id }, body: { reason: 'spoof' } }, httpDeps)).status,
    ).toBe(403);

    // Verified admin lists, inspects, and approves
    const listRes = await handleAdminListPaymentsHttp(
      { method: 'GET', authorizationHeader: 'Bearer admin-tok', query: { status: 'pending' } },
      httpDeps,
    );
    expect(listRes.status).toBe(200);
    expect((listRes.body as { requests: unknown[] }).requests).toHaveLength(1);

    const approveRes = await handleAdminApprovePaymentHttp(
      {
        method: 'POST',
        authorizationHeader: 'Bearer admin-tok',
        params: { id: createdBody.request.id },
        body: { adminNote: 'Verified receipt' },
      },
      httpDeps,
    );
    expect(approveRes.status).toBe(200);

    // Buyer cannot cancel an approved request
    const cancelApproved = await handleCancelMyPaymentRequestHttp(
      { method: 'POST', authorizationHeader: 'Bearer buyer-tok', params: { id: createdBody.request.id } },
      httpDeps,
    );
    expect(cancelApproved.status).toBe(409);

    // Admin detail returns immutable audit events
    const detailRes = await handleAdminGetPaymentHttp(
      { method: 'GET', authorizationHeader: 'Bearer admin-tok', params: { id: createdBody.request.id } },
      httpDeps,
    );
    expect(detailRes.status).toBe(200);
    expect((detailRes.body as { auditEvents: Array<{ action: string }> }).auditEvents.map(e => e.action)).toEqual([
      'request_created',
      'request_approved',
    ]);
  });
});
