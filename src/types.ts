export type ID = string;
export type Status = 'active' | 'completed' | 'archived';
export type ProjectStatus = Status | 'planned';
export type TaskStatus = 'todo' | 'done' | 'skipped';
export type Priority = 'high' | 'medium' | 'low';
export type SyncStatus = 'local' | 'hydrating' | 'syncing' | 'synced' | 'offline' | 'error' | 'conflict' | 'deleting';
export type SyncErrorKind =
  | 'none'
  | 'offline'
  | 'auth-expired'
  | 'auth-unverified'
  | 'permission-denied'
  | 'quota-exceeded'
  | 'server-error'
  | 'validation-error'
  | 'incompatible-schema'
  | 'conflict';
export type AccountDeletionPhase =
  | 'idle'
  | 'reauthenticating'
  | 'deleting-firestore'
  | 'deleting-auth'
  | 'partial-failure'
  | 'completed';

export type WeekdayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export type HabitCadence = 'daily' | 'weekly_count' | 'specific_days';

export interface SuccessCriterion {
  id: ID;
  text: string;
  done?: boolean;
  importId?: string;
  sourceQuote?: string;
}

export interface PlanPrinciple {
  id: ID;
  text: string;
  importId?: string;
  sourceQuote?: string;
}

export interface LifeArea {
  id: ID;
  name: string;
  description: string;
  createdAt: string;
}

export interface Goal {
  id: ID;
  lifeAreaId: ID | null;
  title: string;
  outcome: string;
  targetDate: string;
  startDate?: string;
  status: Status;
  createdAt: string;
  pillarWeightPct?: number;
  isMainSummit?: boolean;
  ultimateLink?: string;
  priority?: Priority;
  successCriteria?: SuccessCriterion[];
  principles?: PlanPrinciple[];
  importId?: string;
  sourceQuote?: string;
}

export interface UltimateGoal {
  statement: string;
  pillars: string[];
  updatedAt: string;
}

export interface IdentityProfile {
  preferredName: string;
  description: string;
  coreValues: string[];
  becoming: string;
  aspirations: string;
  successDefinition: string;
  updatedAt: string;
}

export interface ReviewSchedule {
  dailyPlanTime: string;
  dailyReviewTime: string;
  weeklyReviewDay: WeekdayKey;
  enabled: boolean;
}

export type OnboardingStatus = 'not_started' | 'in_progress' | 'skipped' | 'completed';

export interface OnboardingState {
  version: 1;
  status: OnboardingStatus;
  currentStage: number;
  skippedStages: number[];
  completedStages: number[];
  tourCompleted: boolean;
  tourSkipped: boolean;
  checklistDismissed: boolean;
  startedAt?: string;
  completedAt?: string;
  updatedAt: string;
}

export interface OnboardingBundleDoc {
  identity?: IdentityProfile;
  reviewSchedule?: ReviewSchedule;
  onboarding?: OnboardingState;
  updatedAt: string;
}

export type VisionBoardSourceType = 'upload' | 'pinterest' | 'url' | 'unsplash' | 'pexels';

export interface VisionBoardItem {
  id: ID;
  imageUrl: string;
  caption?: string;
  sourceUrl?: string;
  sourceType: VisionBoardSourceType;
  attribution?: string;
  goalId?: ID | null;
  pillar?: string;
  order: number;
  createdAt: string;
  updatedAt?: string;
}

export interface Project {
  id: ID;
  goalId: ID | null;
  title: string;
  description: string;
  dueDate: string;
  status: ProjectStatus;
  createdAt: string;
  startDate?: string;
  theme?: string;
  exitCondition?: string;
  isPhase?: boolean;
  importId?: string;
  sourceQuote?: string;
}

export interface Task {
  id: ID;
  projectId: ID | null;
  title: string;
  dueDate: string;
  priority: Priority;
  status: TaskStatus;
  createdAt: string;
  completedAt: string | null;
  targetQuantity?: number;
  completedQuantity?: number;
  estimatedMinutes?: number;
  importId?: string;
  sourceQuote?: string;
}

export interface Habit {
  id: ID;
  name: string;
  frequency: 'daily' | 'weekdays' | 'weekends';
  active: boolean;
  createdAt: string;
  cadence?: HabitCadence;
  targetCount?: number;
  days?: WeekdayKey[];
  timeBlock?: { start: string; end: string };
  minimumVersion?: string;
  goalId?: ID | null;
  cue?: string;
  friction?: string;
  difficulty?: number;
  recoveryPlan?: string;
  importId?: string;
  sourceQuote?: string;
}

export interface HabitLog {
  id: ID;
  habitId: ID;
  date: string;
  status: 'done' | 'skipped';
}

export interface DailyPlan {
  date: string;
  priorityTaskIds: ID[];
}

export interface DailyReview {
  date: string;
  wins: string;
  blockers: string;
  notes: string;
  energy: number;
}


export interface PersonalPrinciple {
  id: ID;
  title: string;
  statement: string;
  reason: string;
  behaviors: string;
  contradictions: string;
  createdAt: string;
  updatedAt: string;
}

export interface DecisionEntry {
  id: ID;
  title: string;
  context: string;
  options: string;
  choice: string;
  assumptions: string;
  prediction: string;
  reviewAt: string;
  outcome: string;
  createdAt: string;
  reviewedAt?: string;
}

export interface KnowledgeClaim {
  id: ID;
  claim: string;
  domain: string;
  source: string;
  evidence: string;
  confidence: number;
  status: 'provisional' | 'confirmed' | 'disputed' | 'outdated';
  createdAt: string;
  verifiedAt?: string;
}

export interface GuidedReflection {
  id: ID;
  date: string;
  prompt: string;
  answer: string;
  interpretation: string;
  interpretationStatus: 'hypothesis' | 'user-confirmed' | 'rejected';
  createdAt: string;
}

export interface PersonalOSData {
  principles: PersonalPrinciple[];
  decisions: DecisionEntry[];
  claims: KnowledgeClaim[];
  reflections: GuidedReflection[];
  capacity: {
    dailyMinutes: number;
    focusMinutes: number;
    taskEstimates: Record<string, number>;
  };
}

export interface WorkspaceTombstones {
  lifeAreas?: Record<string, string>;
  goals?: Record<string, string>;
  projects?: Record<string, string>;
  tasks?: Record<string, string>;
  habits?: Record<string, string>;
  dailyPlans?: Record<string, string>;
  dailyReviews?: Record<string, string>;
  principles?: Record<string, string>;
  decisions?: Record<string, string>;
  claims?: Record<string, string>;
  reflections?: Record<string, string>;
}

/** Locked daily habit steps per goalId -> dateKey (YYYY-MM-DD) -> step in [0, 1]. */
export type DailyHabitStepsMap = Record<ID, Record<string, number>>;

export interface AppData {
  schemaVersion: 3;
  syncVersion?: number;
  lifeAreas: LifeArea[];
  goals: Goal[];
  projects: Project[];
  tasks: Task[];
  habits: Habit[];
  habitLogs: HabitLog[];
  dailyPlans: DailyPlan[];
  dailyReviews: DailyReview[];
  dailyHabitSteps?: DailyHabitStepsMap;
  dailyHabitStepsBackfilledAt?: string;
  personalOS?: PersonalOSData;
  ultimateGoal?: UltimateGoal;
  identity?: IdentityProfile;
  reviewSchedule?: ReviewSchedule;
  onboarding?: OnboardingState;
  tombstones?: WorkspaceTombstones;
  lastModifiedByDevice?: string;
  updatedAt?: string;
}

export interface ExtractionGoal {
  title: string;
  life_area?: string;
  pillar_weight_pct?: number;
  description?: string;
  source_quote: string;
}

export interface ExtractionPhase {
  title: string;
  start: string;
  end: string;
  theme?: string;
  exit_condition?: string;
  source_quote: string;
}

export interface ExtractionHabit {
  title: string;
  goal_ref?: string;
  cadence: HabitCadence;
  target_count?: number;
  days?: WeekdayKey[];
  time_block?: { start: string; end: string };
  minimum_version?: string;
  source_quote: string;
}

export interface ExtractionTask {
  title: string;
  goal_ref?: string;
  phase_ref?: string;
  due?: string;
  priority?: Priority;
  target_quantity?: number;
  source_quote: string;
}

export interface ExtractionSuccessCriterion {
  goal_ref?: string;
  text: string;
  source_quote: string;
}

export interface ExtractionPrinciple {
  text: string;
  source_quote: string;
}

export interface ExtractionClarification {
  question: string;
  related_quote: string;
}

export interface Extraction {
  goals: ExtractionGoal[];
  phases: ExtractionPhase[];
  habits: ExtractionHabit[];
  tasks: ExtractionTask[];
  success_criteria: ExtractionSuccessCriterion[];
  principles: ExtractionPrinciple[];
  clarifications: ExtractionClarification[];
}

export interface PlanImportRecord {
  importId: string;
  importedAt: string;
  counts: {
    goals: number;
    phases: number;
    habits: number;
    tasks: number;
    successCriteria: number;
    principles: number;
    deduped: number;
  };
}

export interface WorkspaceMetaV4 {
  schemaVersion: 4;
  migrationStatus: 'pending' | 'completed';
  migratedFromSchema?: 3;
  ultimateGoal?: UltimateGoal;
  dailyHabitStepsBackfilledAt?: string;
  updatedAt: string;
}

export interface HabitStepDoc {
  goalId: ID;
  steps: Record<string, number>;
  updatedAt?: string;
}

export interface HabitLogMonthDoc {
  month: string;
  logs: Record<string, HabitLog>;
  updatedAt?: string;
}

export interface BackupEnvelope {
  format: 'inpursuit-backup';
  backupVersion: 1;
  exportedAt: string;
  syncMetadata?: {
    synced: boolean;
    syncVersion: number | null;
    lastSyncedAt: string | null;
  };
  data: AppData;
}

export interface WorkspaceSummary {
  lifeAreas: number;
  goals: number;
  projects: number;
  tasks: number;
  habits: number;
  habitLogs: number;
  dailyReviews: number;
  updatedAt?: string;
}

export interface SyncMeta {
  pendingSync: boolean;
  lastSyncedAt: string | null;
  lastUpdatedByTab?: string | null;
  remoteSyncVersion?: number | null;
  localRevision?: number;
  lastSyncedRevision?: number;
  lastSyncedHash?: string | null;
  pendingChangesCount?: number;
  lastErrorKind?: SyncErrorKind;
  lastErrorMessage?: string | null;
  quotaCooldownUntil?: number | null;
  deviceId?: string | null;
}

export type EntitlementTier = 'free' | 'pro';
export type EntitlementStatus = 'active' | 'expired' | 'revoked';
export type PlanId = 'free' | 'pro_monthly' | 'pro_annual' | 'founder_lifetime';
export type PlanBillingType = 'none' | 'recurring' | 'one_time';
export type PlanCurrency = 'USD';
export type EntitlementSource = 'system' | 'manual_payment' | 'admin_grant' | 'promo' | 'legacy' | 'unknown';

export interface UserEntitlement {
  tier: EntitlementTier;
  status: EntitlementStatus;
  planId?: PlanId;
  billingType?: PlanBillingType;
  source?: EntitlementSource;
  startedAt?: string | null;
  expiresAt: string | null;
  isLifetime?: boolean;
  planLabel?: string;
  paymentRef?: string;
  updatedAt: string;
  updatedBy: string;
}

export interface EffectiveEntitlement {
  tier: EntitlementTier;
  status: EntitlementStatus;
  planId: PlanId;
  billingType: PlanBillingType;
  source: EntitlementSource;
  isPro: boolean;
  isLifetime: boolean;
  isExpired: boolean;
  startedAt: string | null;
  expiresAt: string | null;
  planLabel: string;
  updatedBy: string | null;
}

export type PaymentPlan = 'monthly' | 'annual';
export type PaymentRequestStatus = 'pending' | 'approved' | 'rejected';

export interface PaymentRequest {
  id?: string;
  userId: string;
  plan: PaymentPlan;
  amountIdr: number;
  referenceCode: string;
  note?: string;
  status: PaymentRequestStatus;
  createdAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  adminNote?: string;
}

export type PurchasablePlanId = Exclude<PlanId, 'free'>;
export type PaymentRequestV2Status = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired';
export type PaymentAuditAction =
  | 'request_created'
  | 'request_approved'
  | 'request_rejected'
  | 'request_cancelled'
  | 'request_expired';

export interface PaymentRequestV2 {
  id: string;
  schemaVersion: 2;
  userId: string;
  planId: PurchasablePlanId;
  billingType: Exclude<PlanBillingType, 'none'>;
  amountCents: number;
  currency: PlanCurrency;
  status: PaymentRequestV2Status;
  referenceCode: string | null;
  note: string | null;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
  requestExpiresAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  adminNote: string | null;
  rejectionReason: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  grantedEntitlementExpiresAt: string | null;
}

export interface PaymentAuditEvent {
  eventId: string;
  paymentRequestId: string;
  userId: string;
  adminUid: string | null;
  action: PaymentAuditAction;
  previousStatus: PaymentRequestV2Status | null;
  newStatus: PaymentRequestV2Status;
  planId: PurchasablePlanId;
  amountCents: number;
  currency: PlanCurrency;
  timestamp: string;
  reason: string | null;
  adminNote: string | null;
}

export interface FounderCapSummary {
  approvedCount: number;
  limit: number;
  remaining: number;
}
