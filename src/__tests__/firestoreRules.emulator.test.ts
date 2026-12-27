import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const PROJECT_ID = 'demo-inpursuit';
const USER_A = 'user-a';
const USER_B = 'user-b';
const ADMIN_UID = 'admin-uid';
const UNVERIFIED_ADMIN_UID = 'unverified-admin-uid';

const FUTURE_TS = Timestamp.fromDate(new Date('2028-01-01T00:00:00.000Z'));
const STARTED_TS = Timestamp.fromDate(new Date('2026-12-01T00:00:00.000Z'));
const PAST_TS = Timestamp.fromDate(new Date('2026-01-01T00:00:00.000Z'));

let testEnv: RulesTestEnvironment;

function parseEmulatorHost(): { host: string; port: number } {
  const raw = process.env.FIRESTORE_EMULATOR_HOST;
  if (!raw) {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST is not set. Run emulator tests via `npm run test:rules` (firebase emulators:exec).',
    );
  }
  const [host, portStr] = raw.split(':');
  const port = Number(portStr);
  if (!host || !Number.isInteger(port) || port <= 0) {
    throw new Error(`Invalid FIRESTORE_EMULATOR_HOST value: ${raw}`);
  }
  return { host, port };
}

function adminDb() {
  return testEnv
    .authenticatedContext(ADMIN_UID, { email_verified: true, email: 'admin@example.com' })
    .firestore();
}

function unverifiedAdminDb() {
  return testEnv
    .authenticatedContext(UNVERIFIED_ADMIN_UID, { email_verified: false, email: 'unverified@example.com' })
    .firestore();
}

function userDb(uid: string) {
  return testEnv
    .authenticatedContext(uid, { email_verified: true, email: `${uid}@example.com` })
    .firestore();
}

function unauthDb() {
  return testEnv.unauthenticatedContext().firestore();
}

async function seedAdmins() {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'admins', ADMIN_UID), { role: 'admin', createdAt: '2026-01-01T00:00:00.000Z' });
    await setDoc(doc(db, 'admins', UNVERIFIED_ADMIN_UID), { role: 'admin', createdAt: '2026-01-01T00:00:00.000Z' });
  });
}

describe('firestore.rules — Real Firestore Emulator Verification (PR1 Monetization)', () => {
  beforeAll(async () => {
    const { host, port } = parseEmulatorHost();
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        host,
        port,
        rules: readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8'),
      },
    });
  });

  afterAll(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await seedAdmins();
  });

  describe('Global default deny & /admins isolation', () => {
    it('denies reads and writes to unmatched paths', async () => {
      await assertFails(getDoc(doc(unauthDb(), 'arbitrary', 'doc1')));
      await assertFails(setDoc(doc(userDb(USER_A), 'arbitrary', 'doc1'), { hello: 'world' }));
      await assertFails(setDoc(doc(adminDb(), 'arbitrary', 'doc1'), { hello: 'world' }));
    });

    it('lets a user read only their own /admins doc and forbids list/write', async () => {
      await assertSucceeds(getDoc(doc(userDb(ADMIN_UID), 'admins', ADMIN_UID)));
      await assertFails(getDoc(doc(userDb(USER_A), 'admins', ADMIN_UID)));
      await assertFails(getDocs(collection(adminDb(), 'admins')));
      await assertFails(setDoc(doc(userDb(USER_A), 'admins', USER_A), { role: 'admin' }));
      await assertFails(setDoc(doc(adminDb(), 'admins', USER_A), { role: 'admin' }));
    });
  });

  describe('Unauthenticated users', () => {
    it('cannot read, list, or write entitlements', async () => {
      await testEnv.withSecurityRulesDisabled(async ctx => {
        await setDoc(doc(ctx.firestore(), 'entitlements', USER_A), {
          tier: 'free',
          status: 'active',
          planId: 'free',
          billingType: 'none',
          source: 'system',
          expiresAt: null,
          updatedAt: STARTED_TS,
          updatedBy: ADMIN_UID,
        });
      });

      const db = unauthDb();
      await assertFails(getDoc(doc(db, 'entitlements', USER_A)));
      await assertFails(getDocs(collection(db, 'entitlements')));
      await assertFails(
        setDoc(doc(db, 'entitlements', USER_A), {
          tier: 'pro',
          status: 'active',
          planId: 'founder_lifetime',
          billingType: 'one_time',
          isLifetime: true,
          expiresAt: null,
          updatedAt: serverTimestamp(),
          updatedBy: 'attacker',
        }),
      );
      await assertFails(updateDoc(doc(db, 'entitlements', USER_A), { tier: 'pro' }));
      await assertFails(deleteDoc(doc(db, 'entitlements', USER_A)));
    });

    it('cannot read or create payment requests', async () => {
      const db = unauthDb();
      await assertFails(getDoc(doc(db, 'paymentRequests', 'req-1')));
      await assertFails(
        setDoc(doc(db, 'paymentRequests', 'req-1'), {
          userId: USER_A,
          plan: 'monthly',
          amountIdr: 29000,
          referenceCode: 'TRX-UNAUTH',
          status: 'pending',
          createdAt: '2026-12-25T00:00:00.000Z',
        }),
      );
    });
  });

  describe('Regular authenticated users', () => {
    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async ctx => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'entitlements', USER_A), {
          tier: 'pro',
          status: 'active',
          planId: 'pro_annual',
          billingType: 'recurring',
          source: 'admin_grant',
          startedAt: STARTED_TS,
          expiresAt: FUTURE_TS,
          isLifetime: false,
          updatedAt: STARTED_TS,
          updatedBy: ADMIN_UID,
        });
        await setDoc(doc(db, 'entitlements', USER_B), {
          tier: 'free',
          status: 'active',
          planId: 'free',
          billingType: 'none',
          source: 'system',
          expiresAt: null,
          isLifetime: false,
          updatedAt: STARTED_TS,
          updatedBy: ADMIN_UID,
        });
        await setDoc(doc(db, 'paymentRequests', 'req-b'), {
          userId: USER_B,
          plan: 'monthly',
          amountIdr: 29000,
          referenceCode: 'TRX-B',
          status: 'pending',
          createdAt: '2026-12-25T00:00:00.000Z',
        });
      });
    });

    it('can read their own entitlement only and cannot list or read another user entitlement', async () => {
      const dbA = userDb(USER_A);
      const snap = await assertSucceeds(getDoc(doc(dbA, 'entitlements', USER_A)));
      expect(snap.exists()).toBe(true);
      expect(snap.data()?.planId).toBe('pro_annual');

      await assertFails(getDoc(doc(dbA, 'entitlements', USER_B)));
      await assertFails(getDocs(collection(dbA, 'entitlements')));
    });

    it('cannot create, update, or delete their own or another user entitlement', async () => {
      const dbA = userDb(USER_A);
      await assertFails(
        setDoc(doc(dbA, 'entitlements', 'user-new'), {
          tier: 'pro',
          status: 'active',
          planId: 'founder_lifetime',
          billingType: 'one_time',
          source: 'manual_payment',
          isLifetime: true,
          expiresAt: null,
          updatedAt: serverTimestamp(),
          updatedBy: USER_A,
        }),
      );
      await assertFails(
        updateDoc(doc(dbA, 'entitlements', USER_A), {
          planId: 'founder_lifetime',
          billingType: 'one_time',
          isLifetime: true,
          expiresAt: null,
          updatedAt: serverTimestamp(),
          updatedBy: USER_A,
        }),
      );
      await assertFails(deleteDoc(doc(dbA, 'entitlements', USER_A)));
      await assertFails(updateDoc(doc(dbA, 'entitlements', USER_B), { tier: 'pro' }));
    });

    it('cannot create payment requests or read another user payment request', async () => {
      const dbA = userDb(USER_A);
      await assertFails(
        setDoc(doc(dbA, 'paymentRequests', 'req-a'), {
          userId: USER_A,
          plan: 'monthly',
          amountIdr: 29000,
          referenceCode: 'TRX-A-1',
          status: 'pending',
          createdAt: '2026-12-25T00:00:00.000Z',
        }),
      );
      await assertFails(getDoc(doc(dbA, 'paymentRequests', 'req-b')));
      await assertFails(getDocs(query(collection(dbA, 'paymentRequests'), where('userId', '==', USER_B))));
    });

    it('blocks unverified admins from exercising admin privileges', async () => {
      const db = unverifiedAdminDb();
      await assertFails(getDocs(collection(db, 'entitlements')));
      await assertFails(
        setDoc(doc(db, 'entitlements', USER_B), {
          tier: 'pro',
          status: 'active',
          planId: 'pro_monthly',
          billingType: 'recurring',
          source: 'admin_grant',
          expiresAt: FUTURE_TS,
          updatedAt: serverTimestamp(),
          updatedBy: UNVERIFIED_ADMIN_UID,
        }),
      );
    });
  });

  describe('Authorized verified admins', () => {
    it('can create, read, list, update, revoke, and delete valid entitlement records', async () => {
      const db = adminDb();

      // Valid Free
      await assertSucceeds(
        setDoc(doc(db, 'entitlements', 'u-free'), {
          tier: 'free',
          status: 'active',
          planId: 'free',
          billingType: 'none',
          source: 'system',
          expiresAt: null,
          isLifetime: false,
          updatedAt: serverTimestamp(),
          updatedBy: ADMIN_UID,
        }),
      );

      // Valid Pro Monthly
      await assertSucceeds(
        setDoc(doc(db, 'entitlements', 'u-monthly'), {
          tier: 'pro',
          status: 'active',
          planId: 'pro_monthly',
          billingType: 'recurring',
          source: 'admin_grant',
          startedAt: STARTED_TS,
          expiresAt: FUTURE_TS,
          isLifetime: false,
          planLabel: 'Pro Monthly',
          updatedAt: serverTimestamp(),
          updatedBy: ADMIN_UID,
        }),
      );

      // Valid Pro Annual
      await assertSucceeds(
        setDoc(doc(db, 'entitlements', 'u-annual'), {
          tier: 'pro',
          status: 'active',
          planId: 'pro_annual',
          billingType: 'recurring',
          source: 'promo',
          startedAt: STARTED_TS,
          expiresAt: FUTURE_TS,
          isLifetime: false,
          updatedAt: serverTimestamp(),
          updatedBy: ADMIN_UID,
        }),
      );

      // Valid Founder Lifetime
      await assertSucceeds(
        setDoc(doc(db, 'entitlements', 'u-founder'), {
          tier: 'pro',
          status: 'active',
          planId: 'founder_lifetime',
          billingType: 'one_time',
          source: 'manual_payment',
          startedAt: STARTED_TS,
          expiresAt: null,
          isLifetime: true,
          planLabel: 'Founder Lifetime',
          paymentRef: 'REF-001',
          updatedAt: serverTimestamp(),
          updatedBy: ADMIN_UID,
        }),
      );

      const listSnap = await assertSucceeds(getDocs(collection(db, 'entitlements')));
      expect(listSnap.size).toBe(4);

      // Revoke Founder Lifetime
      await assertSucceeds(
        updateDoc(doc(db, 'entitlements', 'u-founder'), {
          status: 'revoked',
          updatedAt: serverTimestamp(),
          updatedBy: ADMIN_UID,
        }),
      );

      // Delete entitlement
      await assertSucceeds(deleteDoc(doc(db, 'entitlements', 'u-free')));
    });

    it('rejects contradictory, malformed, and shadow-field entitlement writes', async () => {
      const db = adminDb();
      const badPayloads: Array<[string, Record<string, unknown>]> = [
        [
          'free-with-tier-pro',
          { tier: 'pro', status: 'active', planId: 'free', billingType: 'none', updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'free-with-expiry',
          { tier: 'free', status: 'active', planId: 'free', billingType: 'none', expiresAt: FUTURE_TS, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'free-with-isLifetime',
          { tier: 'free', status: 'active', planId: 'free', billingType: 'none', isLifetime: true, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'pro-monthly-one-time',
          { tier: 'pro', status: 'active', planId: 'pro_monthly', billingType: 'one_time', expiresAt: FUTURE_TS, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'pro-annual-isLifetime-true',
          { tier: 'pro', status: 'active', planId: 'pro_annual', billingType: 'recurring', isLifetime: true, expiresAt: FUTURE_TS, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'unknown-planId',
          { tier: 'pro', status: 'active', planId: 'vip_hack', expiresAt: FUTURE_TS, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'unknown-source',
          { tier: 'free', status: 'active', source: 'unknown', updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'unknown-status',
          { tier: 'pro', status: 'trialing', planId: 'pro_monthly', expiresAt: FUTURE_TS, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'shadow-price-field',
          { tier: 'pro', status: 'active', planId: 'pro_monthly', expiresAt: FUTURE_TS, amountCents: 0, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'non-boolean-isLifetime',
          { tier: 'pro', status: 'active', planId: 'founder_lifetime', billingType: 'one_time', isLifetime: 'true', expiresAt: null, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'string-startedAt',
          { tier: 'pro', status: 'active', planId: 'founder_lifetime', billingType: 'one_time', startedAt: '2026-12-01T00:00:00.000Z', updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
      ];

      for (const [id, payload] of badPayloads) {
        await assertFails(setDoc(doc(db, 'entitlements', id), payload));
      }
    });

    it('rejects invalid Founder Lifetime records', async () => {
      const db = adminDb();
      const badFounders: Array<[string, Record<string, unknown>]> = [
        [
          'founder-with-expiry',
          {
            tier: 'pro',
            status: 'active',
            planId: 'founder_lifetime',
            billingType: 'one_time',
            isLifetime: true,
            expiresAt: FUTURE_TS,
            updatedAt: STARTED_TS,
            updatedBy: ADMIN_UID,
          },
        ],
        [
          'founder-with-isLifetime-false',
          {
            tier: 'pro',
            status: 'active',
            planId: 'founder_lifetime',
            billingType: 'one_time',
            isLifetime: false,
            expiresAt: null,
            updatedAt: STARTED_TS,
            updatedBy: ADMIN_UID,
          },
        ],
        [
          'founder-with-recurring-billing',
          {
            tier: 'pro',
            status: 'active',
            planId: 'founder_lifetime',
            billingType: 'recurring',
            isLifetime: true,
            expiresAt: null,
            updatedAt: STARTED_TS,
            updatedBy: ADMIN_UID,
          },
        ],
        [
          'founder-with-tier-free',
          {
            tier: 'free',
            status: 'active',
            planId: 'founder_lifetime',
            billingType: 'one_time',
            isLifetime: true,
            expiresAt: null,
            updatedAt: STARTED_TS,
            updatedBy: ADMIN_UID,
          },
        ],
      ];

      for (const [id, payload] of badFounders) {
        await assertFails(setDoc(doc(db, 'entitlements', id), payload));
      }
    });

    it('rejects recurring Pro records without a valid Firestore Timestamp expiration', async () => {
      const db = adminDb();
      const missingExpiryCases: Array<[string, Record<string, unknown>]> = [
        [
          'monthly-no-expiresAt',
          { tier: 'pro', status: 'active', planId: 'pro_monthly', billingType: 'recurring', updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'annual-null-expiresAt',
          { tier: 'pro', status: 'active', planId: 'pro_annual', billingType: 'recurring', expiresAt: null, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'monthly-string-expiresAt',
          { tier: 'pro', status: 'active', planId: 'pro_monthly', billingType: 'recurring', expiresAt: '2028-01-01T00:00:00.000Z', updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'omitted-planId-recurring-no-expiry',
          { tier: 'pro', status: 'active', billingType: 'recurring', updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
      ];

      for (const [id, payload] of missingExpiryCases) {
        await assertFails(setDoc(doc(db, 'entitlements', id), payload));
      }
    });

    it('forbids creating paymentRequests even for admins, while permitting valid review of pre-existing pending requests', async () => {
      const db = adminDb();
      await assertFails(
        setDoc(doc(db, 'paymentRequests', 'req-admin'), {
          userId: USER_A,
          plan: 'monthly',
          amountIdr: 29000,
          referenceCode: 'TRX-ADMIN',
          status: 'pending',
          createdAt: '2026-12-25T00:00:00.000Z',
        }),
      );

      await testEnv.withSecurityRulesDisabled(async ctx => {
        await setDoc(doc(ctx.firestore(), 'paymentRequests', 'req-legacy'), {
          userId: USER_A,
          plan: 'annual',
          amountIdr: 249000,
          referenceCode: 'TRX-LEGACY',
          status: 'pending',
          createdAt: '2026-12-20T00:00:00.000Z',
        });
      });

      // Cannot alter amountIdr during approval
      await assertFails(
        updateDoc(doc(db, 'paymentRequests', 'req-legacy'), {
          amountIdr: 1,
          status: 'approved',
          reviewedAt: serverTimestamp(),
          reviewedBy: ADMIN_UID,
        }),
      );

      // Valid admin approval with server timestamp
      await assertSucceeds(
        updateDoc(doc(db, 'paymentRequests', 'req-legacy'), {
          status: 'approved',
          reviewedAt: serverTimestamp(),
          reviewedBy: ADMIN_UID,
          adminNote: 'Verified manually',
        }),
      );

      // Cannot re-review an already approved request
      await assertFails(
        updateDoc(doc(db, 'paymentRequests', 'req-legacy'), {
          status: 'rejected',
          reviewedAt: serverTimestamp(),
          reviewedBy: ADMIN_UID,
        }),
      );
    });
  });

  describe('Legacy compatibility & anti-exploitation invariants', () => {
    it('keeps valid legacy entitlement records (missing optional PR1 fields) readable and updatable by admin', async () => {
      await testEnv.withSecurityRulesDisabled(async ctx => {
        await setDoc(doc(ctx.firestore(), 'entitlements', 'legacy-active'), {
          tier: 'pro',
          status: 'active',
          expiresAt: FUTURE_TS,
          planLabel: 'Annual Pro',
          updatedAt: '2026-06-01T00:00:00.000Z',
          updatedBy: 'legacy-admin',
        });
        await setDoc(doc(ctx.firestore(), 'entitlements', 'legacy-expired'), {
          tier: 'pro',
          status: 'active',
          expiresAt: PAST_TS,
          updatedAt: '2025-12-01T00:00:00.000Z',
          updatedBy: 'legacy-admin',
        });
      });

      // Owner can read own legacy records
      const activeSnap = await assertSucceeds(getDoc(doc(userDb('legacy-active'), 'entitlements', 'legacy-active')));
      expect(activeSnap.data()?.planLabel).toBe('Annual Pro');
      const expiredSnap = await assertSucceeds(getDoc(doc(userDb('legacy-expired'), 'entitlements', 'legacy-expired')));
      expect(expiredSnap.data()?.status).toBe('active');

      // Admin can still create/update a genuine legacy-shape record missing optional PR1 fields
      await assertSucceeds(
        setDoc(doc(adminDb(), 'entitlements', 'legacy-minimal'), {
          tier: 'pro',
          status: 'active',
          expiresAt: FUTURE_TS,
          updatedAt: '2026-06-01T00:00:00.000Z',
          updatedBy: ADMIN_UID,
        }),
      );
      await assertSucceeds(
        updateDoc(doc(adminDb(), 'entitlements', 'legacy-active'), {
          status: 'revoked',
          updatedAt: serverTimestamp(),
          updatedBy: ADMIN_UID,
        }),
      );
    });

    it('blocks malformed new records from exploiting legacy omitted-planId compatibility', async () => {
      const db = adminDb();
      const exploitAttempts: Array<[string, Record<string, unknown>]> = [
        [
          'one-time-without-planId',
          { tier: 'pro', status: 'active', billingType: 'one_time', updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'recurring-without-planId-no-expiry',
          { tier: 'pro', status: 'active', billingType: 'recurring', updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'none-billing-on-pro-without-planId',
          { tier: 'pro', status: 'active', billingType: 'none', updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'recurring-billing-on-free-without-planId',
          { tier: 'free', status: 'active', billingType: 'recurring', expiresAt: FUTURE_TS, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'isLifetime-true-without-planId',
          { tier: 'pro', status: 'active', isLifetime: true, expiresAt: null, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'explicit-null-planId',
          { tier: 'pro', status: 'active', planId: null, expiresAt: FUTURE_TS, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
        [
          'explicit-null-billingType',
          { tier: 'pro', status: 'active', billingType: null, expiresAt: FUTURE_TS, updatedAt: STARTED_TS, updatedBy: ADMIN_UID },
        ],
      ];

      for (const [id, payload] of exploitAttempts) {
        await assertFails(setDoc(doc(db, 'entitlements', id), payload));
      }
    });
  });

  describe('PR2 server-authoritative payment & audit collection isolation', () => {
    beforeEach(async () => {
      await testEnv.withSecurityRulesDisabled(async ctx => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'paymentRequests', 'pay-v2-1'), {
          id: 'pay-v2-1',
          schemaVersion: 2,
          userId: USER_A,
          planId: 'pro_monthly',
          billingType: 'recurring',
          amountCents: 499,
          currency: 'USD',
          status: 'pending',
          idempotencyKey: 'idem_rule_1',
          createdAt: STARTED_TS,
          updatedAt: STARTED_TS,
          requestExpiresAt: FUTURE_TS,
        });
        await setDoc(doc(db, 'paymentAuditEvents', 'evt-1'), {
          eventId: 'evt-1',
          paymentRequestId: 'pay-v2-1',
          userId: USER_A,
          adminUid: null,
          action: 'request_created',
          previousStatus: null,
          newStatus: 'pending',
          planId: 'pro_monthly',
          amountCents: 499,
          currency: 'USD',
          timestamp: STARTED_TS,
        });
        await setDoc(doc(db, 'systemCounters', 'founder_lifetime'), {
          approvedCount: 1,
          limit: 50,
          updatedAt: STARTED_TS,
        });
        await setDoc(doc(db, 'founderClaims', USER_A), {
          userId: USER_A,
          paymentRequestId: 'pay-v2-1',
          grantedAt: STARTED_TS,
        });
        await setDoc(doc(db, 'paymentIdempotency', 'user-a__idem_rule_1'), {
          paymentRequestId: 'pay-v2-1',
        });
        await setDoc(doc(db, 'activePaymentLocks', 'user-a__pro_monthly'), {
          paymentRequestId: 'pay-v2-1',
        });
      });
    });

    it('forbids client-side updates or deletes on v2 paymentRequests even for verified admins', async () => {
      await assertSucceeds(getDoc(doc(userDb(USER_A), 'paymentRequests', 'pay-v2-1')));
      await assertFails(getDoc(doc(userDb(USER_B), 'paymentRequests', 'pay-v2-1')));
      await assertFails(updateDoc(doc(userDb(USER_A), 'paymentRequests', 'pay-v2-1'), { status: 'approved' }));
      await assertFails(updateDoc(doc(adminDb(), 'paymentRequests', 'pay-v2-1'), { status: 'approved' }));
      await assertFails(deleteDoc(doc(adminDb(), 'paymentRequests', 'pay-v2-1')));
    });

    it('keeps paymentAuditEvents strictly admin read-only and immutable from clients', async () => {
      await assertFails(getDoc(doc(unauthDb(), 'paymentAuditEvents', 'evt-1')));
      await assertFails(getDoc(doc(userDb(USER_A), 'paymentAuditEvents', 'evt-1')));
      await assertFails(getDocs(collection(userDb(USER_A), 'paymentAuditEvents')));
      await assertSucceeds(getDoc(doc(adminDb(), 'paymentAuditEvents', 'evt-1')));
      await assertSucceeds(getDocs(collection(adminDb(), 'paymentAuditEvents')));
      await assertFails(setDoc(doc(adminDb(), 'paymentAuditEvents', 'evt-2'), { action: 'request_approved' }));
      await assertFails(updateDoc(doc(adminDb(), 'paymentAuditEvents', 'evt-1'), { action: 'request_rejected' }));
      await assertFails(deleteDoc(doc(adminDb(), 'paymentAuditEvents', 'evt-1')));
    });

    it('protects systemCounters, founderClaims, paymentIdempotency, and activePaymentLocks', async () => {
      // systemCounters: admin get-only, never list or write
      await assertFails(getDoc(doc(userDb(USER_A), 'systemCounters', 'founder_lifetime')));
      await assertSucceeds(getDoc(doc(adminDb(), 'systemCounters', 'founder_lifetime')));
      await assertFails(getDocs(collection(adminDb(), 'systemCounters')));
      await assertFails(updateDoc(doc(adminDb(), 'systemCounters', 'founder_lifetime'), { approvedCount: 0 }));

      // founderClaims: owner/admin get-only, never list or write
      await assertSucceeds(getDoc(doc(userDb(USER_A), 'founderClaims', USER_A)));
      await assertFails(getDoc(doc(userDb(USER_B), 'founderClaims', USER_A)));
      await assertSucceeds(getDoc(doc(adminDb(), 'founderClaims', USER_A)));
      await assertFails(getDocs(collection(adminDb(), 'founderClaims')));
      await assertFails(setDoc(doc(adminDb(), 'founderClaims', USER_B), { userId: USER_B }));

      // Server-internal collections: completely inaccessible even to verified admins
      await assertFails(getDoc(doc(adminDb(), 'paymentIdempotency', 'user-a__idem_rule_1')));
      await assertFails(setDoc(doc(adminDb(), 'paymentIdempotency', 'k'), { x: 1 }));
      await assertFails(getDoc(doc(adminDb(), 'activePaymentLocks', 'user-a__pro_monthly')));
      await assertFails(deleteDoc(doc(adminDb(), 'activePaymentLocks', 'user-a__pro_monthly')));
    });
  });

  describe('Locked daily habit steps & v4 meta rules', () => {
    it('allows verified owner CRUD on /users/{uid}/habitSteps/{goalId} and blocks others, unauth, and malformed docs', async () => {
      const dbA = userDb(USER_A);
      const dbB = userDb(USER_B);
      const unauth = unauthDb();
      const unverifiedA = testEnv
        .authenticatedContext(USER_A, { email_verified: false, email: 'a@example.com' })
        .firestore();

      const validStepDoc = {
        goalId: 'g-1',
        steps: { '2026-12-22': 0.5, '2026-12-23': 1 },
        updatedAt: '2026-12-24T10:00:00.000Z',
      };

      await assertSucceeds(setDoc(doc(dbA, 'users', USER_A, 'habitSteps', 'g-1'), validStepDoc));
      await assertSucceeds(getDoc(doc(dbA, 'users', USER_A, 'habitSteps', 'g-1')));
      await assertSucceeds(
        updateDoc(doc(dbA, 'users', USER_A, 'habitSteps', 'g-1'), {
          'steps.2026-12-23': 0.75,
          updatedAt: '2026-12-24T10:05:00.000Z',
        }),
      );

      // Unverified owner cannot write; other user and unauthenticated cannot read or write
      await assertFails(setDoc(doc(unverifiedA, 'users', USER_A, 'habitSteps', 'g-2'), { ...validStepDoc, goalId: 'g-2' }));
      await assertFails(updateDoc(doc(unverifiedA, 'users', USER_A, 'habitSteps', 'g-1'), { 'steps.2026-12-23': 0.25 }));
      await assertFails(deleteDoc(doc(unverifiedA, 'users', USER_A, 'habitSteps', 'g-1')));
      await assertFails(getDoc(doc(dbB, 'users', USER_A, 'habitSteps', 'g-1')));
      await assertFails(setDoc(doc(dbB, 'users', USER_A, 'habitSteps', 'g-2'), { ...validStepDoc, goalId: 'g-2' }));
      await assertFails(getDoc(doc(unauth, 'users', USER_A, 'habitSteps', 'g-1')));

      // Mismatched goalId or unexpected keys denied
      await assertFails(
        setDoc(doc(dbA, 'users', USER_A, 'habitSteps', 'g-2'), {
          goalId: 'g-wrong',
          steps: { '2026-12-22': 1 },
          updatedAt: '2026-12-24T10:00:00.000Z',
        }),
      );
      await assertFails(
        setDoc(doc(dbA, 'users', USER_A, 'habitSteps', 'g-3'), {
          goalId: 'g-3',
          steps: { '2026-12-22': 1 },
          role: 'admin',
        }),
      );
      await assertFails(
        updateDoc(doc(dbA, 'users', USER_A, 'habitSteps', 'g-1'), {
          goalId: 'g-other',
        }),
      );

      await assertSucceeds(deleteDoc(doc(dbA, 'users', USER_A, 'habitSteps', 'g-1')));
    });

    it('accepts dailyHabitStepsBackfilledAt on v4 meta doc while rejecting unknown fields', async () => {
      const dbA = userDb(USER_A);
      await assertSucceeds(
        setDoc(doc(dbA, 'users', USER_A), {
          schemaVersion: 4,
          migrationStatus: 'completed',
          updatedAt: '2026-12-24T10:00:00.000Z',
          dailyHabitStepsBackfilledAt: '2026-12-24T10:00:00.000Z',
        }),
      );
      await assertSucceeds(
        setDoc(
          doc(dbA, 'users', USER_A),
          {
            updatedAt: '2026-12-24T10:05:00.000Z',
            dailyHabitStepsBackfilledAt: '2026-12-24T10:05:00.000Z',
          },
          { merge: true },
        ),
      );
      await assertFails(
        updateDoc(doc(dbA, 'users', USER_A), {
          unexpectedField: 'nope',
        }),
      );
    });

    it('supports fully populated V3 and V4 root updates, deleteField() removals, and V3->V4 migration while rejecting invalid/unauthorized writes', async () => {
      const dbA = userDb(USER_A);
      const dbB = userDb(USER_B);
      const unverifiedA = testEnv
        .authenticatedContext(USER_A, { email_verified: false, email: 'a@example.com' })
        .firestore();

      const fullV3Doc = {
        schemaVersion: 3,
        syncVersion: 12,
        lifeAreas: [{ id: 'a1', name: 'Craft', description: '', createdAt: '2026-01-01T00:00:00.000Z' }],
        goals: [{ id: 'g1', lifeAreaId: 'a1', title: 'Ship', outcome: 'Done', targetDate: '2027-01-01', status: 'active', createdAt: '2026-01-01T00:00:00.000Z' }],
        projects: [{ id: 'p1', goalId: 'g1', title: 'Core', description: '', dueDate: '', status: 'active', createdAt: '2026-01-01T00:00:00.000Z' }],
        tasks: [{ id: 't1', projectId: 'p1', title: 'Task 1', dueDate: '2026-12-26', priority: 'high', status: 'todo', createdAt: '2026-01-01T00:00:00.000Z', completedAt: null }],
        habits: [{ id: 'h1', name: 'Read', frequency: 'daily', active: true, createdAt: '2026-01-01T00:00:00.000Z' }],
        habitLogs: [{ id: 'hl1', habitId: 'h1', date: '2026-12-25', status: 'done' }],
        dailyPlans: [{ date: '2026-12-26', priorityTaskIds: ['t1'] }],
        dailyReviews: [{ date: '2026-12-25', wins: 'Shipped', blockers: '', notes: '', energy: 4 }],
        dailyHabitSteps: { g1: { '2026-12-25': 1 } },
        dailyHabitStepsBackfilledAt: '2026-12-25T08:00:00.000Z',
        personalOS: {
          principles: [{ id: 'pr1', title: 'Focus' }],
          decisions: [{ id: 'd1', title: 'Decide' }],
          claims: [{ id: 'c1', claim: 'Claim' }],
          reflections: [{ id: 'r1', answer: 'Reflect' }],
          capacity: { dailyMinutes: 360, focusMinutes: 90, taskEstimates: { t1: 45 } },
        },
        ultimateGoal: {
          statement: 'Build enduring craft and serve people well',
          pillars: ['Craft', 'Health', 'Family', 'Learning', 'Service', 'Stewardship'],
          updatedAt: '2026-12-25T08:00:00.000Z',
        },
        tombstones: {
          lifeAreas: { a0: '2026-12-01T00:00:00.000Z' },
          goals: { g0: '2026-12-01T00:00:00.000Z' },
          projects: { p0: '2026-12-01T00:00:00.000Z' },
          tasks: { t0: '2026-12-01T00:00:00.000Z' },
          habits: { h0: '2026-12-01T00:00:00.000Z' },
          dailyPlans: { '2026-12-01': '2026-12-01T00:00:00.000Z' },
          dailyReviews: { '2026-12-01': '2026-12-01T00:00:00.000Z' },
          principles: { pr0: '2026-12-01T00:00:00.000Z' },
          decisions: { d0: '2026-12-01T00:00:00.000Z' },
          claims: { c0: '2026-12-01T00:00:00.000Z' },
          reflections: { r0: '2026-12-01T00:00:00.000Z' },
        },
        lastModifiedByDevice: 'device-1',
        updatedAt: '2026-12-26T00:00:00.000Z',
      };

      // Create & update fully populated V3 workspace
      await assertSucceeds(setDoc(doc(dbA, 'users', USER_A), fullV3Doc));
      await assertSucceeds(
        updateDoc(doc(dbA, 'users', USER_A), {
          syncVersion: 13,
          updatedAt: '2026-12-26T01:00:00.000Z',
        }),
      );

      // Permitted optional field deletions via deleteField() on V3
      await assertSucceeds(
        updateDoc(doc(dbA, 'users', USER_A), {
          ultimateGoal: deleteField(),
          dailyHabitStepsBackfilledAt: deleteField(),
          tombstones: deleteField(),
          updatedAt: '2026-12-26T02:00:00.000Z',
        }),
      );

      // Reject unknown field, malformed V3 fields, required-key deletion, cross-user, and unverified writes
      await assertFails(updateDoc(doc(dbA, 'users', USER_A), { unexpectedField: 'nope' }));
      await assertFails(updateDoc(doc(dbA, 'users', USER_A), { isAdmin: true }));
      await assertFails(updateDoc(doc(dbA, 'users', USER_A), { syncVersion: -1 }));
      await assertFails(updateDoc(doc(dbA, 'users', USER_A), { dailyHabitStepsBackfilledAt: 'x'.repeat(45) }));
      await assertFails(updateDoc(doc(dbA, 'users', USER_A), { schemaVersion: 99 }));
      await assertFails(updateDoc(doc(dbA, 'users', USER_A), { goals: deleteField() }));
      await assertFails(updateDoc(doc(dbB, 'users', USER_A), { syncVersion: 14 }));
      await assertFails(updateDoc(doc(unverifiedA, 'users', USER_A), { syncVersion: 14 }));

      // Valid V3 -> V4 migration overwrite removes legacy V3 keys cleanly
      const fullV4Meta = {
        schemaVersion: 4,
        migrationStatus: 'completed',
        migratedFromSchema: 3,
        ultimateGoal: {
          statement: 'Stay focused',
          pillars: ['Craft', 'Health', 'Family', 'Learning', 'Service', 'Stewardship'],
          updatedAt: '2026-12-26T03:00:00.000Z',
        },
        dailyHabitStepsBackfilledAt: '2026-12-26T03:00:00.000Z',
        updatedAt: '2026-12-26T03:00:00.000Z',
      };
      await assertSucceeds(setDoc(doc(dbA, 'users', USER_A), fullV4Meta));

      // Permitted optional field deletions via deleteField() on V4 meta
      await assertSucceeds(
        updateDoc(doc(dbA, 'users', USER_A), {
          ultimateGoal: deleteField(),
          dailyHabitStepsBackfilledAt: deleteField(),
          updatedAt: '2026-12-26T04:00:00.000Z',
        }),
      );

      // Block V4 -> V3 downgrade, unknown fields, malformed meta, required-key deletion, cross-user, and unverified writes
      await assertFails(setDoc(doc(dbA, 'users', USER_A), fullV3Doc));
      await assertFails(updateDoc(doc(dbA, 'users', USER_A), { unexpectedField: 'nope' }));
      await assertFails(updateDoc(doc(dbA, 'users', USER_A), { migrationStatus: 'broken' }));
      await assertFails(updateDoc(doc(dbA, 'users', USER_A), { updatedAt: deleteField() }));
      await assertFails(updateDoc(doc(dbA, 'users', USER_A), { dailyHabitStepsBackfilledAt: 'z'.repeat(45) }));
      await assertFails(
        updateDoc(doc(dbA, 'users', USER_A), {
          ultimateGoal: { statement: 'Bad', pillars: ['p'.repeat(50)], updatedAt: '2026-12-26T05:00:00.000Z' },
        }),
      );
      await assertFails(updateDoc(doc(dbB, 'users', USER_A), { updatedAt: '2026-12-26T05:00:00.000Z' }));
      await assertFails(updateDoc(doc(unverifiedA, 'users', USER_A), { updatedAt: '2026-12-26T05:00:00.000Z' }));
    });
  });
});
