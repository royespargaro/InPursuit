import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FREE_ENTITLEMENT,
  hasProFeature,
  isEntitlementActivePro,
  isLifetimeFounder,
  MANUAL_PAYMENT_REQUESTS_ENABLED,
  resolveEffectiveEntitlement,
  submitManualPaymentRequest,
} from '../services/entitlementService';
import {
  CANONICAL_CURRENCY,
  FOUNDER_LIFETIME_MAX_PURCHASES,
  formatPlanPrice,
  getOrderedPlans,
  getPlanById,
  isPlanId,
  isProPlanId,
  PLAN_CATALOG,
  PLAN_IDS,
} from '../services/planCatalog';
import type { EffectiveEntitlement } from '../types';

describe('planCatalog', () => {
  it('defines all four canonical USD plans with integer minor units and separated metadata', () => {
    expect(PLAN_IDS).toEqual(['free', 'pro_monthly', 'pro_annual', 'founder_lifetime']);
    expect(CANONICAL_CURRENCY).toBe('USD');
    expect(FOUNDER_LIFETIME_MAX_PURCHASES).toBe(50);

    expect(PLAN_CATALOG.free).toMatchObject({
      id: 'free',
      tier: 'free',
      billingType: 'none',
      currency: 'USD',
      amountCents: 0,
      amount: 0,
      duration: { kind: 'permanent' },
      isProposedPricing: true,
    });
    expect(PLAN_CATALOG.pro_monthly).toMatchObject({
      id: 'pro_monthly',
      tier: 'pro',
      billingType: 'recurring',
      currency: 'USD',
      amountCents: 499,
      amount: 4.99,
      duration: { kind: 'period', months: 1 },
      isProposedPricing: true,
    });
    expect(PLAN_CATALOG.pro_annual).toMatchObject({
      id: 'pro_annual',
      tier: 'pro',
      billingType: 'recurring',
      currency: 'USD',
      amountCents: 3999,
      amount: 39.99,
      duration: { kind: 'period', months: 12 },
      isProposedPricing: true,
    });
    expect(PLAN_CATALOG.founder_lifetime).toMatchObject({
      id: 'founder_lifetime',
      tier: 'pro',
      billingType: 'one_time',
      currency: 'USD',
      amountCents: 6900,
      amount: 69,
      duration: { kind: 'lifetime' },
      purchaseLimit: 50,
      isProposedPricing: true,
    });
  });

  it('formats canonical USD prices consistently and guards plan ID lookups', () => {
    expect(formatPlanPrice('free')).toBe('$0');
    expect(formatPlanPrice('pro_monthly')).toBe('$4.99/mo');
    expect(formatPlanPrice('pro_annual')).toBe('$39.99/yr');
    expect(formatPlanPrice('founder_lifetime')).toBe('$69 one-time');
    expect(formatPlanPrice('pro_monthly', { language: 'id' })).toBe('$4.99/bln');
    expect(formatPlanPrice('pro_annual', { language: 'id' })).toBe('$39.99/thn');
    expect(formatPlanPrice('founder_lifetime', { language: 'id' })).toBe('$69 sekali bayar');
    expect(getOrderedPlans().map(p => p.id)).toEqual(PLAN_IDS);
    for (const plan of getOrderedPlans()) {
      expect(plan.amount).toBe(plan.amountCents / 100);
      expect(plan.isProposedPricing).toBe(true);
      expect(Number.isInteger(plan.amountCents)).toBe(true);
    }
    expect(isPlanId('founder_lifetime')).toBe(true);
    expect(isPlanId('enterprise')).toBe(false);
    expect(isPlanId('__proto__')).toBe(false);
    expect(isPlanId('constructor')).toBe(false);
    expect(isPlanId('toString')).toBe(false);
    expect(isProPlanId('free')).toBe(false);
    expect(isProPlanId('pro_annual')).toBe(true);
    expect(getPlanById('unknown')).toBeNull();
    expect(getPlanById('constructor')).toBeNull();
  });
});

describe('entitlementService', () => {
  it('resolves Free entitlement cleanly and distinguishes it from lifetime Founder', () => {
    expect(resolveEffectiveEntitlement(null)).toEqual(DEFAULT_FREE_ENTITLEMENT);
    expect(resolveEffectiveEntitlement(undefined)).toEqual(DEFAULT_FREE_ENTITLEMENT);

    const explicitFree = resolveEffectiveEntitlement({
      tier: 'free',
      status: 'active',
      planId: 'free',
      billingType: 'none',
      source: 'system',
      expiresAt: null,
      updatedBy: 'system',
    });
    expect(explicitFree.tier).toBe('free');
    expect(explicitFree.planId).toBe('free');
    expect(explicitFree.billingType).toBe('none');
    expect(explicitFree.isPro).toBe(false);
    expect(explicitFree.isLifetime).toBe(false);
    expect(explicitFree.expiresAt).toBeNull();
    expect(isEntitlementActivePro(explicitFree)).toBe(false);
    expect(isLifetimeFounder(explicitFree)).toBe(false);
    expect(hasProFeature(explicitFree, 'unlimited_active_projects')).toBe(false);

    // Contradictory fields attached to tier: 'free' can never grant Pro or lifetime access
    const freeWithContradictions = resolveEffectiveEntitlement({
      tier: 'free',
      status: 'active',
      planId: 'founder_lifetime',
      billingType: 'one_time',
      isLifetime: true,
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    expect(freeWithContradictions.isPro).toBe(false);
    expect(freeWithContradictions.isLifetime).toBe(false);
    expect(freeWithContradictions.tier).toBe('free');
    expect(freeWithContradictions.planId).toBe('free');
    expect(freeWithContradictions.billingType).toBe('none');
    expect(freeWithContradictions.expiresAt).toBeNull();
  });

  it('grants active monthly Pro access and preserves extended metadata', () => {
    const now = Date.parse('2026-11-14T00:00:00.000Z');
    const result = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        planId: 'pro_monthly',
        billingType: 'recurring',
        source: 'manual_payment',
        startedAt: '2026-11-14T00:00:00.000Z',
        expiresAt: '2026-12-14T00:00:00.000Z',
        updatedBy: 'admin-uid-1',
      },
      now,
    );

    expect(result).toMatchObject({
      tier: 'pro',
      status: 'active',
      planId: 'pro_monthly',
      billingType: 'recurring',
      source: 'manual_payment',
      isPro: true,
      isLifetime: false,
      isExpired: false,
      startedAt: '2026-11-14T00:00:00.000Z',
      expiresAt: '2026-12-14T00:00:00.000Z',
      planLabel: 'Pro Monthly',
      updatedBy: 'admin-uid-1',
    });
    expect(isEntitlementActivePro(result, now)).toBe(true);
    expect(isLifetimeFounder(result)).toBe(false);
    expect(hasProFeature(result, 'extended_ai_plan_import', now)).toBe(true);
  });

  it('grants active annual Pro access', () => {
    const now = Date.parse('2026-11-14T00:00:00.000Z');
    const result = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        planId: 'pro_annual',
        billingType: 'recurring',
        source: 'admin_grant',
        startedAt: '2026-11-14T00:00:00.000Z',
        expiresAt: '2027-11-14T00:00:00.000Z',
        updatedBy: 'admin-uid-1',
      },
      now,
    );

    expect(result.isPro).toBe(true);
    expect(result.planId).toBe('pro_annual');
    expect(result.billingType).toBe('recurring');
    expect(result.isLifetime).toBe(false);
    expect(result.planLabel).toBe('Pro Annual');
    expect(isEntitlementActivePro(result, now)).toBe(true);
    expect(hasProFeature(result, 'priority_cloud_sync', now)).toBe(true);
  });

  it('downgrades cleanly to Free when Pro subscription has expired or status is expired', () => {
    const now = Date.parse('2026-12-15T00:00:00.000Z');
    const timeExpired = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        planId: 'pro_monthly',
        billingType: 'recurring',
        source: 'manual_payment',
        expiresAt: '2026-12-14T00:00:00.000Z',
      },
      now,
    );

    expect(timeExpired.isPro).toBe(false);
    expect(timeExpired.isLifetime).toBe(false);
    expect(timeExpired.tier).toBe('free');
    expect(timeExpired.planId).toBe('free');
    expect(timeExpired.isExpired).toBe(true);
    expect(timeExpired.status).toBe('expired');
    expect(isEntitlementActivePro(timeExpired, now)).toBe(false);

    const statusExpired = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'expired',
        planId: 'pro_annual',
        billingType: 'recurring',
        expiresAt: '2027-12-14T00:00:00.000Z',
      },
      now,
    );
    expect(statusExpired.isPro).toBe(false);
    expect(statusExpired.status).toBe('expired');
    expect(statusExpired.isExpired).toBe(true);
  });

  it('revokes recurring Pro and Founder Lifetime immediately when status is revoked', () => {
    const now = Date.parse('2026-11-14T00:00:00.000Z');
    const revokedMonthly = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'revoked',
        planId: 'pro_monthly',
        billingType: 'recurring',
        expiresAt: '2027-11-14T00:00:00.000Z',
      },
      now,
    );
    expect(revokedMonthly.isPro).toBe(false);
    expect(revokedMonthly.isLifetime).toBe(false);
    expect(revokedMonthly.status).toBe('revoked');

    const revokedFounder = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'revoked',
        planId: 'founder_lifetime',
        billingType: 'one_time',
        isLifetime: true,
        expiresAt: null,
      },
      now,
    );
    expect(revokedFounder.isPro).toBe(false);
    expect(revokedFounder.isLifetime).toBe(false);
    expect(revokedFounder.tier).toBe('free');
    expect(revokedFounder.status).toBe('revoked');
    expect(isLifetimeFounder(revokedFounder)).toBe(false);
  });

  it('represents Lifetime Founder explicitly and never confuses it with Free', () => {
    const farFutureMs = Date.parse('2099-01-01T00:00:00.000Z');
    const founder = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        planId: 'founder_lifetime',
        billingType: 'one_time',
        source: 'manual_payment',
        isLifetime: true,
        startedAt: '2026-12-25T00:00:00.000Z',
        expiresAt: null,
        updatedBy: 'admin-founder',
      },
      farFutureMs,
    );

    expect(founder).toMatchObject({
      tier: 'pro',
      status: 'active',
      planId: 'founder_lifetime',
      billingType: 'one_time',
      source: 'manual_payment',
      isPro: true,
      isLifetime: true,
      isExpired: false,
      expiresAt: null,
      planLabel: 'Founder Lifetime',
      updatedBy: 'admin-founder',
    });
    expect(isEntitlementActivePro(founder, farFutureMs)).toBe(true);
    expect(isLifetimeFounder(founder)).toBe(true);
    expect(hasProFeature(founder, 'extended_mind_architecture', farFutureMs)).toBe(true);
  });

  it('fails closed on malformed, contradictory, or client-tampered entitlement records', () => {
    const now = Date.parse('2026-11-14T00:00:00.000Z');
    const cases: Array<Record<string, unknown>> = [
      // Unknown tier
      { tier: 'enterprise', status: 'active', expiresAt: '2099-01-01T00:00:00.000Z' },
      // Contradictory planId 'free' on tier 'pro'
      { tier: 'pro', status: 'active', planId: 'free', expiresAt: '2099-01-01T00:00:00.000Z' },
      // Unknown planId
      { tier: 'pro', status: 'active', planId: 'vip_hack', expiresAt: '2099-01-01T00:00:00.000Z' },
      // Recurring plan with missing expiry (must NOT become lifetime!)
      { tier: 'pro', status: 'active', planId: 'pro_monthly', billingType: 'recurring', expiresAt: null },
      // Recurring plan with contradictory one_time billing
      { tier: 'pro', status: 'active', planId: 'pro_annual', billingType: 'one_time', expiresAt: null },
      // isLifetime true without founder_lifetime planId
      { tier: 'pro', status: 'active', planId: 'pro_monthly', isLifetime: true, expiresAt: null },
      // Founder lifetime with contradictory non-null expiresAt
      { tier: 'pro', status: 'active', planId: 'founder_lifetime', billingType: 'one_time', expiresAt: '2027-01-01T00:00:00.000Z' },
      // Founder lifetime with contradictory isLifetime: false
      { tier: 'pro', status: 'active', planId: 'founder_lifetime', billingType: 'one_time', isLifetime: false, expiresAt: null },
      // Malformed expiry string
      { tier: 'pro', status: 'active', planId: 'pro_monthly', expiresAt: 'not-a-date' },
      // Malformed startedAt string
      { tier: 'pro', status: 'active', planId: 'founder_lifetime', billingType: 'one_time', startedAt: 'invalid', expiresAt: null },
      // Unknown status
      { tier: 'pro', status: 'trialing_forever', planId: 'pro_monthly', expiresAt: '2099-01-01T00:00:00.000Z' },
      // Client-injected price/currency ignored when missing valid expiry
      { tier: 'pro', status: 'active', planId: 'pro_annual', amountCents: 0, currency: 'FREE', expiresAt: null },
      // Empty string or loose non-ISO timestamps
      { tier: 'pro', status: 'active', planId: 'founder_lifetime', billingType: 'one_time', expiresAt: '' },
      { tier: 'pro', status: 'active', planId: 'founder_lifetime', billingType: 'one_time', startedAt: '', expiresAt: null },
      { tier: 'pro', status: 'active', planId: 'pro_monthly', expiresAt: '1' },
      { tier: 'pro', status: 'active', planId: 'pro_monthly', expiresAt: '12345' },
      { tier: 'pro', status: 'active', planId: 'pro_monthly', expiresAt: '2027-02-31T00:00:00.000Z' },
      { tier: 'pro', status: 'active', planId: 'pro_monthly', expiresAt: { toDate: () => { throw new Error('boom'); } } },
      // Non-boolean malformed isLifetime
      { tier: 'pro', status: 'active', planId: 'founder_lifetime', billingType: 'one_time', isLifetime: 'true', expiresAt: null },
      { tier: 'pro', status: 'active', planId: 'pro_monthly', billingType: 'recurring', isLifetime: 'true', expiresAt: '2027-01-01T00:00:00.000Z' },
      // Explicit null planId or billingType
      { tier: 'pro', status: 'active', planId: null, expiresAt: '2099-01-01T00:00:00.000Z' },
      { tier: 'pro', status: 'active', billingType: null, expiresAt: '2099-01-01T00:00:00.000Z' },
      // billingType invariants without planId
      { tier: 'pro', status: 'active', billingType: 'one_time', expiresAt: null },
      { tier: 'pro', status: 'active', billingType: 'recurring', expiresAt: null },
      { tier: 'pro', status: 'active', billingType: 'none', expiresAt: '2099-01-01T00:00:00.000Z' },
    ];

    for (const raw of cases) {
      const resolved = resolveEffectiveEntitlement(raw as never, now);
      expect(resolved.isPro).toBe(false);
      expect(resolved.isLifetime).toBe(false);
      expect(resolved.tier).toBe('free');
      expect(isEntitlementActivePro(resolved, now)).toBe(false);
    }

    // Also guard centralized runtime check against tampered EffectiveEntitlement objects
    const spoofedRecurringNoExpiry: EffectiveEntitlement = {
      ...DEFAULT_FREE_ENTITLEMENT,
      tier: 'pro',
      status: 'active',
      planId: 'pro_monthly',
      billingType: 'recurring',
      isPro: true,
      isLifetime: false,
      expiresAt: null,
    };
    expect(isEntitlementActivePro(spoofedRecurringNoExpiry, now)).toBe(false);
    expect(hasProFeature(spoofedRecurringNoExpiry, 'unlimited_active_projects', now)).toBe(false);

    const spoofedFreeAsPro: EffectiveEntitlement = {
      ...DEFAULT_FREE_ENTITLEMENT,
      tier: 'pro',
      status: 'active',
      planId: 'free',
      billingType: 'none',
      isPro: true,
      isLifetime: false,
      expiresAt: '2099-01-01T00:00:00.000Z',
    };
    expect(isEntitlementActivePro(spoofedFreeAsPro, now)).toBe(false);
  });

  it('maintains compatibility with legacy entitlement records, Firestore Timestamp-like objects, and omitted optional fields', () => {
    const now = Date.parse('2026-11-14T00:00:00.000Z');
    const legacyAnnual = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        expiresAt: { toDate: () => new Date('2027-01-01T00:00:00.000Z') },
        planLabel: 'Annual Pro',
        updatedBy: 'legacy-admin',
      },
      now,
    );
    expect(legacyAnnual.isPro).toBe(true);
    expect(legacyAnnual.isLifetime).toBe(false);
    expect(legacyAnnual.source).toBe('legacy');
    expect(legacyAnnual.planId).toBe('pro_annual');
    expect(legacyAnnual.billingType).toBe('recurring');
    expect(legacyAnnual.expiresAt).toBe('2027-01-01T00:00:00.000Z');
    expect(legacyAnnual.updatedBy).toBe('legacy-admin');

    // Legacy active Pro with valid future ISO string and ambiguous/missing planLabel
    const legacyIsoAmbiguous = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        expiresAt: '2027-03-01T00:00:00.000Z',
        planLabel: 'Pro',
      },
      now,
    );
    expect(legacyIsoAmbiguous.isPro).toBe(true);
    expect(legacyIsoAmbiguous.isLifetime).toBe(false);
    expect(legacyIsoAmbiguous.source).toBe('legacy');
    expect(legacyIsoAmbiguous.planId).toBe('pro_monthly');
    expect(legacyIsoAmbiguous.billingType).toBe('recurring');

    const legacyIsoNoLabel = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        expiresAt: '2027-03-01T00:00:00.000Z',
      },
      now,
    );
    expect(legacyIsoNoLabel.isPro).toBe(true);
    expect(legacyIsoNoLabel.isLifetime).toBe(false);
    expect(legacyIsoNoLabel.source).toBe('legacy');
    expect(legacyIsoNoLabel.updatedBy).toBeNull();
    expect(legacyIsoNoLabel.startedAt).toBeNull();

    // Legacy expired Pro
    const legacyExpired = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        expiresAt: '2026-01-01T00:00:00.000Z',
        planLabel: 'Monthly Pro',
      },
      now,
    );
    expect(legacyExpired.isPro).toBe(false);
    expect(legacyExpired.isLifetime).toBe(false);
    expect(legacyExpired.isExpired).toBe(true);
    expect(legacyExpired.status).toBe('expired');
    expect(legacyExpired.source).toBe('legacy');

    // Legacy revoked Pro
    const legacyRevoked = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'revoked',
        expiresAt: '2027-03-01T00:00:00.000Z',
      },
      now,
    );
    expect(legacyRevoked.isPro).toBe(false);
    expect(legacyRevoked.isLifetime).toBe(false);
    expect(legacyRevoked.status).toBe('revoked');
    expect(legacyRevoked.source).toBe('legacy');

    // Legacy Pro with null expiresAt MUST fail closed (cannot masquerade as lifetime Founder)
    const legacyNoExpiry = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        expiresAt: null,
        planLabel: 'Pro',
      },
      now,
    );
    expect(legacyNoExpiry.isPro).toBe(false);
    expect(legacyNoExpiry.isLifetime).toBe(false);

    // Malformed legacy record (invalid timestamp object)
    const legacyMalformed = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        expiresAt: { toDate: () => new Date('invalid') },
      },
      now,
    );
    expect(legacyMalformed.isPro).toBe(false);
    expect(legacyMalformed.isLifetime).toBe(false);

    // Explicit Founder Lifetime remains active even if optional fields are omitted
    const founderOmittedOptionals = resolveEffectiveEntitlement(
      {
        tier: 'pro',
        status: 'active',
        planId: 'founder_lifetime',
        expiresAt: null,
      },
      now,
    );
    expect(founderOmittedOptionals.isPro).toBe(true);
    expect(founderOmittedOptionals.isLifetime).toBe(true);
    expect(founderOmittedOptionals.planId).toBe('founder_lifetime');
    expect(founderOmittedOptionals.billingType).toBe('one_time');
    expect(isLifetimeFounder(founderOmittedOptionals)).toBe(true);
  });

  it('fails closed on client-initiated manual payment submissions', async () => {
    expect(MANUAL_PAYMENT_REQUESTS_ENABLED).toBe(false);
    await expect(
      submitManualPaymentRequest('uid-1', { plan: 'monthly', referenceCode: 'TRX-123' }),
    ).rejects.toThrow('disabled');
  });
});
