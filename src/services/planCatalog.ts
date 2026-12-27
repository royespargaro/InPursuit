import type { EntitlementTier, PlanBillingType, PlanCurrency, PlanId } from '../types';

export const CANONICAL_CURRENCY: PlanCurrency = 'USD';
export const FOUNDER_LIFETIME_MAX_PURCHASES = 50;

export type ProFeature =
  | 'unlimited_active_projects'
  | 'extended_ai_plan_import'
  | 'extended_mind_architecture'
  | 'priority_cloud_sync';

export type PlanDuration =
  | { readonly kind: 'permanent' }
  | { readonly kind: 'period'; readonly months: 1 | 12 }
  | { readonly kind: 'lifetime' };

export interface PlanDefinition {
  readonly id: PlanId;
  readonly tier: EntitlementTier;
  readonly name: string;
  readonly shortName: string;
  readonly description: string;
  readonly billingType: PlanBillingType;
  readonly currency: PlanCurrency;
  /** Canonical integer minor units (USD cents) to prevent floating-point drift. */
  readonly amountCents: number;
  /** Canonical decimal display amount in `currency`. */
  readonly amount: number;
  readonly intervalLabel: string | null;
  readonly duration: PlanDuration;
  readonly purchaseLimit?: number;
  /** Proposed initial prices; not yet validated against live checkout traffic. */
  readonly isProposedPricing: true;
  readonly features: readonly ProFeature[];
}

export const PLAN_IDS: readonly PlanId[] = [
  'free',
  'pro_monthly',
  'pro_annual',
  'founder_lifetime',
] as const;

const ALL_PRO_FEATURES: readonly ProFeature[] = [
  'unlimited_active_projects',
  'extended_ai_plan_import',
  'extended_mind_architecture',
  'priority_cloud_sync',
] as const;

export const PLAN_CATALOG: Readonly<Record<PlanId, PlanDefinition>> = {
  free: {
    id: 'free',
    tier: 'free',
    name: 'Free',
    shortName: 'Free',
    description: 'Permanent core execution OS with portable JSON backups.',
    billingType: 'none',
    currency: CANONICAL_CURRENCY,
    amountCents: 0,
    amount: 0,
    intervalLabel: null,
    duration: { kind: 'permanent' },
    isProposedPricing: true,
    features: [],
  },
  pro_monthly: {
    id: 'pro_monthly',
    tier: 'pro',
    name: 'Pro Monthly',
    shortName: 'Monthly',
    description: 'Flexible monthly Pro access.',
    billingType: 'recurring',
    currency: CANONICAL_CURRENCY,
    amountCents: 499,
    amount: 4.99,
    intervalLabel: 'mo',
    duration: { kind: 'period', months: 1 },
    isProposedPricing: true,
    features: ALL_PRO_FEATURES,
  },
  pro_annual: {
    id: 'pro_annual',
    tier: 'pro',
    name: 'Pro Annual',
    shortName: 'Annual',
    description: 'Discounted annual Pro access.',
    billingType: 'recurring',
    currency: CANONICAL_CURRENCY,
    amountCents: 3999,
    amount: 39.99,
    intervalLabel: 'yr',
    duration: { kind: 'period', months: 12 },
    isProposedPricing: true,
    features: ALL_PRO_FEATURES,
  },
  founder_lifetime: {
    id: 'founder_lifetime',
    tier: 'pro',
    name: 'Founder Lifetime',
    shortName: 'Founder',
    description: `One-time lifetime Pro access, limited to ${FOUNDER_LIFETIME_MAX_PURCHASES} purchases.`,
    billingType: 'one_time',
    currency: CANONICAL_CURRENCY,
    amountCents: 6900,
    amount: 69,
    intervalLabel: 'one-time',
    duration: { kind: 'lifetime' },
    purchaseLimit: FOUNDER_LIFETIME_MAX_PURCHASES,
    isProposedPricing: true,
    features: ALL_PRO_FEATURES,
  },
} as const;

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === 'string' && (PLAN_IDS as readonly string[]).includes(value);
}

export function isProPlanId(value: unknown): value is Exclude<PlanId, 'free'> {
  return isPlanId(value) && value !== 'free';
}

export function getPlanById(id: unknown): PlanDefinition | null {
  return isPlanId(id) ? PLAN_CATALOG[id] : null;
}

export function getOrderedPlans(): readonly PlanDefinition[] {
  return PLAN_IDS.map(id => PLAN_CATALOG[id]);
}

export function formatPlanPrice(
  planOrId: PlanDefinition | PlanId,
  options: { includeInterval?: boolean; language?: 'en' | 'id' } = {},
): string {
  const plan = typeof planOrId === 'string' ? PLAN_CATALOG[planOrId] : planOrId;
  const { includeInterval = true, language = 'en' } = options;

  const isWholeDollar = plan.amountCents % 100 === 0;
  const formattedAmount = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: plan.currency,
    minimumFractionDigits: isWholeDollar ? 0 : 2,
    maximumFractionDigits: isWholeDollar ? 0 : 2,
  }).format(plan.amountCents / 100);

  if (!includeInterval || !plan.intervalLabel) {
    return formattedAmount;
  }
  if (plan.billingType === 'one_time') {
    return language === 'id' ? `${formattedAmount} sekali bayar` : `${formattedAmount} one-time`;
  }
  const interval =
    language === 'id'
      ? plan.intervalLabel === 'mo'
        ? 'bln'
        : plan.intervalLabel === 'yr'
          ? 'thn'
          : plan.intervalLabel
      : plan.intervalLabel;
  return `${formattedAmount}/${interval}`;
}
