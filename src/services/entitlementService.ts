import { doc, onSnapshot } from 'firebase/firestore';
import type {
  EffectiveEntitlement,
  EntitlementSource,
  EntitlementStatus,
  PaymentPlan,
  PlanBillingType,
  PlanId,
  UserEntitlement,
} from '../types';
import { db } from './firebase';
import { formatPlanPrice, getPlanById, isPlanId, PLAN_CATALOG, type ProFeature } from './planCatalog';

export const MANUAL_PAYMENT_REQUESTS_ENABLED = false;

const VALID_SOURCES = new Set<EntitlementSource>([
  'system',
  'manual_payment',
  'admin_grant',
  'promo',
  'legacy',
  'unknown',
]);

const VALID_BILLING_TYPES = new Set<PlanBillingType>(['none', 'recurring', 'one_time']);

export const DEFAULT_FREE_ENTITLEMENT: EffectiveEntitlement = {
  tier: 'free',
  status: 'active',
  planId: 'free',
  billingType: 'none',
  source: 'system',
  isPro: false,
  isLifetime: false,
  isExpired: false,
  startedAt: null,
  expiresAt: null,
  planLabel: `${PLAN_CATALOG.free.name} · ${formatPlanPrice(PLAN_CATALOG.free)}`,
  updatedBy: null,
};

const STRICT_ISO_DATE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function parseTimestampIso(value: unknown): { iso: string | null; invalid: boolean } {
  if (value === null || value === undefined) {
    return { iso: null, invalid: false };
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const match = STRICT_ISO_DATE_RE.exec(trimmed);
    if (!match) {
      return { iso: null, invalid: true };
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const calendarCheck = new Date(Date.UTC(year, month - 1, day));
    if (
      calendarCheck.getUTCFullYear() !== year ||
      calendarCheck.getUTCMonth() !== month - 1 ||
      calendarCheck.getUTCDate() !== day
    ) {
      return { iso: null, invalid: true };
    }
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) return { iso: null, invalid: true };
    return { iso: new Date(ms).toISOString(), invalid: false };
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      const date = (value as { toDate: () => Date }).toDate();
      if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
        return { iso: null, invalid: true };
      }
      return { iso: date.toISOString(), invalid: false };
    } catch {
      return { iso: null, invalid: true };
    }
  }
  return { iso: null, invalid: true };
}

function parseSource(value: unknown, isLegacyRecord: boolean): EntitlementSource {
  if (typeof value === 'string' && VALID_SOURCES.has(value as EntitlementSource)) {
    return value as EntitlementSource;
  }
  return isLegacyRecord ? 'legacy' : 'unknown';
}

function parseUpdatedBy(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 128) : null;
}

function inferLegacyPlanId(raw: Partial<Record<keyof UserEntitlement, unknown>>): PlanId | null {
  if (typeof raw.planLabel === 'string') {
    const lower = raw.planLabel.toLowerCase();
    if (lower.includes('annual') || lower.includes('year')) return 'pro_annual';
    if (lower.includes('month')) return 'pro_monthly';
  }
  return null;
}

function buildDowngradedEntitlement(params: {
  status: EntitlementStatus;
  source: EntitlementSource;
  isExpired: boolean;
  startedAt: string | null;
  expiresAt: string | null;
  updatedBy: string | null;
  planLabel?: string;
}): EffectiveEntitlement {
  return {
    tier: 'free',
    status: params.status,
    planId: 'free',
    billingType: 'none',
    source: params.source,
    isPro: false,
    isLifetime: false,
    isExpired: params.isExpired,
    startedAt: params.startedAt,
    expiresAt: params.expiresAt,
    planLabel:
      params.planLabel ??
      (params.isExpired
        ? 'Pro expired · Free tier active'
        : params.status === 'revoked'
          ? 'Pro revoked · Free tier active'
          : DEFAULT_FREE_ENTITLEMENT.planLabel),
    updatedBy: params.updatedBy,
  };
}

/**
 * Resolves a raw Firestore entitlement document into a fail-closed runtime entitlement.
 *
 * Security invariants:
 * - Missing, malformed, or contradictory records ALWAYS fail closed to Free.
 * - Client-supplied pricing/currency fields (if any appear on a doc) are completely ignored.
 * - Lifetime access is ONLY granted when explicitly represented as `planId: 'founder_lifetime'`
 *   with `billingType: 'one_time'` (or legacy `isLifetime: true` alongside `planId: 'founder_lifetime'`),
 *   `tier: 'pro'`, `status: 'active'`, and no expiry timestamp.
 * - Recurring Pro and legacy Pro records without a valid future `expiresAt` fail closed to Free
 *   so missing expiry can never accidentally masquerade as lifetime access.
 */
export function resolveEffectiveEntitlement(
  raw: Partial<Record<keyof UserEntitlement, unknown>> | null | undefined,
  nowMs = Date.now(),
): EffectiveEntitlement {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return DEFAULT_FREE_ENTITLEMENT;
  }

  const isLegacyRecord = raw.planId === undefined && raw.billingType === undefined && raw.source === undefined;
  const source = parseSource(raw.source, isLegacyRecord);
  const updatedBy = parseUpdatedBy(raw.updatedBy);
  const parsedStarted = parseTimestampIso(raw.startedAt);
  const startedAt = parsedStarted.invalid ? null : parsedStarted.iso;
  const parsedExpires = parseTimestampIso(raw.expiresAt);
  const expiresAt = parsedExpires.iso;

  // Reject records whose explicit tier is not 'pro' (covers 'free' and malformed tiers)
  if (raw.tier !== 'pro') {
    if (raw.tier === 'free') {
      const explicitStatus: EntitlementStatus =
        raw.status === 'active' || raw.status === 'expired' || raw.status === 'revoked'
          ? raw.status
          : 'active';
      return {
        ...DEFAULT_FREE_ENTITLEMENT,
        status: explicitStatus,
        source: raw.source === undefined ? 'system' : source,
        startedAt,
        updatedBy,
      };
    }
    return DEFAULT_FREE_ENTITLEMENT;
  }

  // Malformed timestamps fail closed immediately
  if (parsedExpires.invalid || parsedStarted.invalid) {
    return buildDowngradedEntitlement({
      status: 'expired',
      source,
      isExpired: true,
      startedAt: null,
      expiresAt: null,
      updatedBy,
    });
  }

  const status: EntitlementStatus =
    raw.status === 'active' || raw.status === 'expired' || raw.status === 'revoked'
      ? raw.status
      : 'expired';

  // Malformed non-boolean isLifetime fails closed immediately
  if (raw.isLifetime !== undefined && typeof raw.isLifetime !== 'boolean') {
    return buildDowngradedEntitlement({
      status: 'expired',
      source,
      isExpired: true,
      startedAt,
      expiresAt,
      updatedBy,
    });
  }

  // Validate explicit planId if provided (null, contradictory 'free', or unknown planId fails closed)
  const hasExplicitPlanId = raw.planId !== undefined;
  if (hasExplicitPlanId && !isPlanId(raw.planId)) {
    return buildDowngradedEntitlement({
      status: 'expired',
      source,
      isExpired: true,
      startedAt,
      expiresAt,
      updatedBy,
    });
  }
  const explicitPlan = hasExplicitPlanId ? getPlanById(raw.planId) : null;
  if (explicitPlan && explicitPlan.tier !== 'pro') {
    return buildDowngradedEntitlement({
      status: 'revoked',
      source,
      isExpired: false,
      startedAt,
      expiresAt,
      updatedBy,
    });
  }

  // Validate explicit billingType if provided (null or unknown fails closed)
  const hasExplicitBilling = raw.billingType !== undefined;
  if (hasExplicitBilling && (typeof raw.billingType !== 'string' || !VALID_BILLING_TYPES.has(raw.billingType as PlanBillingType))) {
    return buildDowngradedEntitlement({
      status: 'expired',
      source,
      isExpired: true,
      startedAt,
      expiresAt,
      updatedBy,
    });
  }
  const explicitBilling = hasExplicitBilling ? (raw.billingType as PlanBillingType) : null;

  // Reject contradictory billingType for a known planId
  if (explicitPlan && explicitBilling && explicitPlan.billingType !== explicitBilling) {
    return buildDowngradedEntitlement({
      status: 'expired',
      source,
      isExpired: true,
      startedAt,
      expiresAt,
      updatedBy,
    });
  }

  // Reject 'none' billingType on a Pro tier record
  if (explicitBilling === 'none') {
    return buildDowngradedEntitlement({
      status: 'expired',
      source,
      isExpired: true,
      startedAt,
      expiresAt,
      updatedBy,
    });
  }

  // Explicit lifetime check: ONLY founder_lifetime with one_time billing (or explicit isLifetime: true + founder_lifetime)
  // and NO expiry timestamp qualifies as lifetime Pro.
  const claimsLifetime =
    explicitPlan?.id === 'founder_lifetime' ||
    explicitBilling === 'one_time' ||
    raw.isLifetime === true;

  if (claimsLifetime) {
    const validLifetimeShape =
      explicitPlan?.id === 'founder_lifetime' &&
      (explicitBilling === null || explicitBilling === 'one_time') &&
      raw.isLifetime !== false &&
      expiresAt === null;

    if (!validLifetimeShape) {
      return buildDowngradedEntitlement({
        status: 'expired',
        source,
        isExpired: true,
        startedAt,
        expiresAt,
        updatedBy,
      });
    }

    if (status !== 'active') {
      return buildDowngradedEntitlement({
        status,
        source,
        isExpired: status === 'expired',
        startedAt,
        expiresAt: null,
        updatedBy,
      });
    }

    return {
      tier: 'pro',
      status: 'active',
      planId: 'founder_lifetime',
      billingType: 'one_time',
      source,
      isPro: true,
      isLifetime: true,
      isExpired: false,
      startedAt,
      expiresAt: null,
      planLabel:
        typeof raw.planLabel === 'string' && raw.planLabel.trim()
          ? raw.planLabel.trim().slice(0, 80)
          : PLAN_CATALOG.founder_lifetime.name,
      updatedBy,
    };
  }

  // Non-lifetime Pro (recurring or legacy Pro) MUST have a valid future expiresAt timestamp.
  const expiresMs = expiresAt ? Date.parse(expiresAt) : null;
  if (expiresMs === null) {
    return buildDowngradedEntitlement({
      status: status === 'revoked' ? 'revoked' : 'expired',
      source,
      isExpired: status !== 'revoked',
      startedAt,
      expiresAt: null,
      updatedBy,
    });
  }

  const timeExpired = expiresMs <= nowMs;
  const isPro = status === 'active' && !timeExpired;
  const isExpired = status === 'expired' || timeExpired;

  if (!isPro) {
    return buildDowngradedEntitlement({
      status: isExpired ? 'expired' : status,
      source,
      isExpired,
      startedAt,
      expiresAt,
      updatedBy,
    });
  }

  const resolvedPlanId: PlanId = explicitPlan?.id ?? inferLegacyPlanId(raw) ?? 'pro_monthly';
  const resolvedPlan = PLAN_CATALOG[resolvedPlanId];

  return {
    tier: 'pro',
    status: 'active',
    planId: resolvedPlanId,
    billingType: resolvedPlan.billingType,
    source,
    isPro: true,
    isLifetime: false,
    isExpired: false,
    startedAt,
    expiresAt,
    planLabel:
      typeof raw.planLabel === 'string' && raw.planLabel.trim()
        ? raw.planLabel.trim().slice(0, 80)
        : resolvedPlan.name,
    updatedBy,
  };
}

/**
 * Centralized runtime Pro check. Re-validates status, plan, lifetime invariants,
 * and expiry timestamp so UI code cannot drift from or bypass entitlement rules.
 */
export function isEntitlementActivePro(
  entitlement: EffectiveEntitlement | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!entitlement || !entitlement.isPro || entitlement.tier !== 'pro' || entitlement.status !== 'active') {
    return false;
  }
  const plan = getPlanById(entitlement.planId);
  if (!plan || plan.tier !== 'pro') {
    return false;
  }
  if (entitlement.isLifetime) {
    return (
      plan.id === 'founder_lifetime' &&
      entitlement.billingType === 'one_time' &&
      entitlement.expiresAt === null
    );
  }
  if (plan.id === 'founder_lifetime' || entitlement.billingType !== 'recurring') {
    return false;
  }
  if (!entitlement.expiresAt) return false;
  const expiresMs = Date.parse(entitlement.expiresAt);
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

export function isLifetimeFounder(entitlement: EffectiveEntitlement | null | undefined): boolean {
  return isEntitlementActivePro(entitlement) && entitlement?.isLifetime === true;
}

export function hasProFeature(
  entitlement: EffectiveEntitlement | null | undefined,
  feature: ProFeature,
  nowMs = Date.now(),
): boolean {
  if (!isEntitlementActivePro(entitlement, nowMs) || !entitlement) {
    return false;
  }
  const plan = getPlanById(entitlement.planId);
  return Boolean(plan && plan.features.includes(feature));
}

export function subscribeToEntitlement(
  uid: string,
  onUpdate: (entitlement: EffectiveEntitlement) => void,
): () => void {
  return onSnapshot(
    doc(db, 'entitlements', uid),
    snapshot => {
      if (!snapshot.exists()) {
        onUpdate(DEFAULT_FREE_ENTITLEMENT);
        return;
      }
      onUpdate(resolveEffectiveEntitlement(snapshot.data() as Partial<Record<keyof UserEntitlement, unknown>>));
    },
    error => {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      if (code !== 'permission-denied') {
        console.warn(
          'Entitlement subscription fell back to Free tier:',
          code || (error instanceof Error ? error.message : 'unknown'),
        );
      }
      // Fail-closed to Free tier on missing rules, permission error, or network error
      onUpdate(DEFAULT_FREE_ENTITLEMENT);
    },
  );
}

export async function submitManualPaymentRequest(
  _uid: string,
  _input: { plan: PaymentPlan; referenceCode: string; note?: string },
): Promise<never> {
  // Fail-closed: client-initiated payment requests are disabled until a trusted server/Cloud Function
  // backend enforces referenceCode uniqueness, rate limiting, and server-side plan verification.
  throw new Error('Pro checkout and manual payment verification are not active yet. Client payment submissions are disabled.');
}
