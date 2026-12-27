import type {
  AppData,
  IdentityProfile,
  OnboardingBundleDoc,
  OnboardingState,
  OnboardingStatus,
  ReviewSchedule,
  WeekdayKey,
} from '../types';

export const TOTAL_ONBOARDING_STAGES = 6;

export interface LifeAreaSuggestion {
  name: string;
  nameId: string;
  description: string;
  descriptionId: string;
}

export const CURATED_LIFE_AREA_SUGGESTIONS: readonly LifeAreaSuggestion[] = [
  {
    name: 'Health',
    nameId: 'Kesehatan',
    description: 'Physical energy, sleep, movement, and mental resilience.',
    descriptionId: 'Energi fisik, tidur, olahraga, dan ketahanan mental.',
  },
  {
    name: 'Career',
    nameId: 'Karier',
    description: 'Meaningful craft, leadership, and professional trajectory.',
    descriptionId: 'Karya bermakna, kepemimpinan, dan arah profesional.',
  },
  {
    name: 'Business',
    nameId: 'Bisnis',
    description: 'Building and operating durable products or ventures.',
    descriptionId: 'Membangun dan menjalankan produk atau usaha berkelanjutan.',
  },
  {
    name: 'Wealth',
    nameId: 'Keuangan',
    description: 'Financial stability, savings, and long-term assets.',
    descriptionId: 'Stabilitas keuangan, tabungan, dan aset jangka panjang.',
  },
  {
    name: 'Education',
    nameId: 'Pendidikan',
    description: 'Learning, reading, research, and practical mastery.',
    descriptionId: 'Belajar, membaca, riset, dan penguasaan keterampilan praktis.',
  },
  {
    name: 'Relationships',
    nameId: 'Relasi',
    description: 'Family, friendships, partnership, and community.',
    descriptionId: 'Keluarga, persahabatan, pasangan, dan komunitas.',
  },
  {
    name: 'Creativity',
    nameId: 'Kreativitas',
    description: 'Writing, design, art, music, and self-expression.',
    descriptionId: 'Menulis, desain, seni, musik, dan ekspresi diri.',
  },
  {
    name: 'Mind & Spirit',
    nameId: 'Batin & Makna',
    description: 'Values, reflection, calm focus, and personal philosophy.',
    descriptionId: 'Nilai hidup, refleksi, ketenangan fokus, dan filosofi pribadi.',
  },
] as const;

const VALID_WEEKDAYS = new Set<WeekdayKey>(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const VALID_STATUSES = new Set<OnboardingStatus>(['not_started', 'in_progress', 'skipped', 'completed']);

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const clamp = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

export function createDefaultIdentityProfile(now = new Date().toISOString()): IdentityProfile {
  return {
    preferredName: '',
    description: '',
    coreValues: [],
    becoming: '',
    aspirations: '',
    successDefinition: '',
    updatedAt: now.slice(0, 40),
  };
}

export function createDefaultReviewSchedule(): ReviewSchedule {
  return {
    dailyPlanTime: '08:00',
    dailyReviewTime: '21:00',
    weeklyReviewDay: 'sun',
    enabled: true,
  };
}

export function createDefaultOnboardingState(
  overrides: Partial<OnboardingState> = {},
): OnboardingState {
  const now = new Date().toISOString().slice(0, 40);
  return {
    version: 1,
    status: 'not_started',
    currentStage: 1,
    skippedStages: [],
    completedStages: [],
    tourCompleted: false,
    tourSkipped: false,
    checklistDismissed: false,
    updatedAt: now,
    ...overrides,
  };
}

export function sanitizeIdentityProfile(raw: unknown): IdentityProfile | undefined {
  if (!isRecord(raw)) return undefined;
  const preferredName = clamp(raw.preferredName, 80).trim();
  const description = clamp(raw.description, 1000).trim();
  const becoming = clamp(raw.becoming, 1000).trim();
  const aspirations = clamp(raw.aspirations, 1500).trim();
  const successDefinition = clamp(raw.successDefinition, 1500).trim();
  const coreValues = Array.isArray(raw.coreValues)
    ? [...new Set(raw.coreValues.filter((x): x is string => typeof x === 'string').map(x => x.trim().slice(0, 48)).filter(Boolean))].slice(0, 12)
    : [];
  const updatedAt = clamp(raw.updatedAt, 40) || new Date().toISOString().slice(0, 40);
  if (!preferredName && !description && !becoming && !aspirations && !successDefinition && coreValues.length === 0) {
    return undefined;
  }
  return {
    preferredName,
    description,
    coreValues,
    becoming,
    aspirations,
    successDefinition,
    updatedAt,
  };
}

export function sanitizeReviewSchedule(raw: unknown): ReviewSchedule | undefined {
  if (!isRecord(raw)) return undefined;
  const rawPlan = clamp(raw.dailyPlanTime, 5).trim();
  const rawReview = clamp(raw.dailyReviewTime, 5).trim();
  const dailyPlanTime = rawPlan === '' || TIME_RE.test(rawPlan) ? rawPlan : '08:00';
  const dailyReviewTime = rawReview === '' || TIME_RE.test(rawReview) ? rawReview : '21:00';
  const weeklyReviewDay: WeekdayKey =
    typeof raw.weeklyReviewDay === 'string' && VALID_WEEKDAYS.has(raw.weeklyReviewDay as WeekdayKey)
      ? (raw.weeklyReviewDay as WeekdayKey)
      : 'sun';
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : true;
  return { dailyPlanTime, dailyReviewTime, weeklyReviewDay, enabled };
}

function sanitizeStageList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const set = new Set<number>();
  for (const item of raw) {
    if (typeof item === 'number' && Number.isInteger(item) && item >= 1 && item <= TOTAL_ONBOARDING_STAGES) {
      set.add(item);
    }
  }
  return [...set].sort((a, b) => a - b);
}

export function sanitizeOnboardingState(raw: unknown): OnboardingState | undefined {
  if (!isRecord(raw)) return undefined;
  const status: OnboardingStatus =
    typeof raw.status === 'string' && VALID_STATUSES.has(raw.status as OnboardingStatus)
      ? (raw.status as OnboardingStatus)
      : 'not_started';
  const rawStage = typeof raw.currentStage === 'number' && Number.isInteger(raw.currentStage) ? raw.currentStage : 1;
  const currentStage = Math.max(1, Math.min(TOTAL_ONBOARDING_STAGES, rawStage));
  const skippedStages = sanitizeStageList(raw.skippedStages);
  const completedStages = sanitizeStageList(raw.completedStages);
  const tourCompleted = Boolean(raw.tourCompleted);
  const tourSkipped = Boolean(raw.tourSkipped);
  const checklistDismissed = Boolean(raw.checklistDismissed);
  const updatedAt = clamp(raw.updatedAt, 40) || new Date().toISOString().slice(0, 40);
  const startedAt = typeof raw.startedAt === 'string' && raw.startedAt.trim() ? clamp(raw.startedAt.trim(), 40) : undefined;
  const completedAt = typeof raw.completedAt === 'string' && raw.completedAt.trim() ? clamp(raw.completedAt.trim(), 40) : undefined;

  return {
    version: 1,
    status,
    currentStage,
    skippedStages,
    completedStages,
    tourCompleted,
    tourSkipped,
    checklistDismissed,
    ...(startedAt ? { startedAt } : {}),
    ...(completedAt ? { completedAt } : {}),
    updatedAt,
  };
}

export function buildOnboardingBundleDoc(data: AppData): OnboardingBundleDoc | undefined {
  const identity = sanitizeIdentityProfile(data.identity);
  const reviewSchedule = sanitizeReviewSchedule(data.reviewSchedule);
  const onboarding = sanitizeOnboardingState(data.onboarding);
  if (!identity && !reviewSchedule && !onboarding) return undefined;
  const updatedAt = (
    onboarding?.updatedAt ||
    identity?.updatedAt ||
    data.updatedAt ||
    new Date().toISOString()
  ).slice(0, 40);
  return {
    ...(identity ? { identity } : {}),
    ...(reviewSchedule ? { reviewSchedule } : {}),
    ...(onboarding ? { onboarding } : {}),
    updatedAt,
  };
}

export function hasExistingWorkspaceData(data: AppData): boolean {
  if (
    data.lifeAreas.length > 0 ||
    data.goals.length > 0 ||
    data.projects.length > 0 ||
    data.tasks.length > 0 ||
    data.habits.length > 0 ||
    data.dailyReviews.length > 0
  ) {
    return true;
  }
  if (data.ultimateGoal && (data.ultimateGoal.statement.trim() || data.ultimateGoal.pillars.length > 0)) {
    return true;
  }
  const os = data.personalOS;
  if (
    os &&
    (os.principles.length > 0 || os.decisions.length > 0 || os.claims.length > 0 || os.reflections.length > 0)
  ) {
    return true;
  }
  return Boolean(data.identity && (data.identity.preferredName || data.identity.description || data.identity.coreValues.length > 0 || data.identity.becoming));
}

/**
 * Determines whether the 6-stage onboarding wizard should open automatically.
 * - Resumes automatically if onboarding is 'in_progress'.
 * - Launches automatically ONLY for genuinely empty workspaces with no prior status.
 * - Never forces existing populated accounts into first-time onboarding.
 */
export function shouldAutoLaunchOnboarding(data: AppData): boolean {
  const status = data.onboarding?.status;
  if (status === 'in_progress') return true;
  if (status === 'completed' || status === 'skipped') return false;
  return !hasExistingWorkspaceData(data);
}

export type SetupChecklistId =
  | 'identity'
  | 'life_areas'
  | 'vision'
  | 'goal'
  | 'project'
  | 'habit'
  | 'review';

export interface SetupChecklistItem {
  id: SetupChecklistId;
  completed: boolean;
  labelEn: string;
  labelId: string;
  hintEn: string;
  hintId: string;
  onboardingStage?: number;
}

export interface SetupChecklistSummary {
  items: SetupChecklistItem[];
  completedCount: number;
  totalCount: number;
  percent: number;
  allComplete: boolean;
}

/**
 * Computes setup checklist progress strictly from actual application data.
 * Never marks an item complete simply because a user clicked Next.
 */
export function computeSetupChecklist(data: AppData): SetupChecklistSummary {
  const hasIdentity = Boolean(
    data.identity?.preferredName?.trim() ||
      data.identity?.description?.trim() ||
      data.identity?.becoming?.trim() ||
      (data.identity?.coreValues?.length ?? 0) > 0 ||
      (data.personalOS?.principles?.length ?? 0) > 0,
  );
  const hasLifeAreas = data.lifeAreas.length > 0;
  const hasVision = Boolean(
    data.ultimateGoal?.statement?.trim() ||
      (data.ultimateGoal?.pillars?.length ?? 0) > 0 ||
      data.identity?.aspirations?.trim() ||
      data.identity?.successDefinition?.trim(),
  );
  const hasGoal = data.goals.length > 0;
  const hasProject = data.projects.length > 0;
  const hasHabit = data.habits.length > 0;
  const hasReview = data.dailyReviews.some(r => Boolean(r.wins.trim() || r.blockers.trim() || r.notes.trim()));

  const items: SetupChecklistItem[] = [
    {
      id: 'identity',
      completed: hasIdentity,
      labelEn: 'Complete personal identity',
      labelId: 'Lengkapi identitas pribadi',
      hintEn: 'Add your name, values, principles, or who you are becoming.',
      hintId: 'Tambahkan nama, nilai, prinsip, atau pribadi yang ingin dibangun.',
      onboardingStage: 1,
    },
    {
      id: 'life_areas',
      completed: hasLifeAreas,
      labelEn: 'Establish life areas',
      labelId: 'Tetapkan area hidup',
      hintEn: 'Create at least one pillar to organize your goals.',
      hintId: 'Buat minimal satu pilar untuk menata tujuan Anda.',
      onboardingStage: 2,
    },
    {
      id: 'vision',
      completed: hasVision,
      labelEn: 'Define personal vision',
      labelId: 'Tetapkan visi pribadi',
      hintEn: 'Write your Ultimate Goal or long-term direction.',
      hintId: 'Tulis Tujuan Akhir atau arah hidup jangka panjang Anda.',
      onboardingStage: 3,
    },
    {
      id: 'goal',
      completed: hasGoal,
      labelEn: 'Create first goal',
      labelId: 'Buat tujuan pertama',
      hintEn: 'Define one measurable outcome you want to reach.',
      hintId: 'Tetapkan satu hasil terukur yang ingin dicapai.',
      onboardingStage: 4,
    },
    {
      id: 'project',
      completed: hasProject,
      labelEn: 'Create first project',
      labelId: 'Buat proyek pertama',
      hintEn: 'Turn a goal into a concrete project or milestone.',
      hintId: 'Ubah tujuan menjadi proyek atau tonggak nyata.',
      onboardingStage: 5,
    },
    {
      id: 'habit',
      completed: hasHabit,
      labelEn: 'Establish first habit',
      labelId: 'Bangun kebiasaan pertama',
      hintEn: 'Add one repeatable routine to anchor your days.',
      hintId: 'Tambahkan satu rutinitas berulang sebagai jangkar harian.',
      onboardingStage: 6,
    },
    {
      id: 'review',
      completed: hasReview,
      labelEn: 'Complete first daily review',
      labelId: 'Selesaikan evaluasi harian pertama',
      hintEn: 'Record your wins, blockers, and energy after a day.',
      hintId: 'Catat pencapaian, hambatan, dan energi di akhir hari.',
    },
  ];

  const completedCount = items.filter(i => i.completed).length;
  const totalCount = items.length;
  return {
    items,
    completedCount,
    totalCount,
    percent: Math.round((completedCount / totalCount) * 100),
    allComplete: completedCount === totalCount,
  };
}

/**
 * Counts user-owned workspace records shown in destructive reset confirmations.
 */
export function countWorkspaceRecords(data: AppData) {
  return {
    lifeAreas: data.lifeAreas.length,
    goals: data.goals.length,
    projects: data.projects.length,
    tasks: data.tasks.length,
    habits: data.habits.length,
    habitLogs: data.habitLogs.length,
    dailyReviews: data.dailyReviews.length,
    principles: data.personalOS?.principles.length ?? 0,
    decisions: data.personalOS?.decisions.length ?? 0,
    claims: data.personalOS?.claims.length ?? 0,
    reflections: data.personalOS?.reflections.length ?? 0,
  };
}

/**
 * Merges a life area into the list idempotently (case-insensitive match by name)
 * so restarting onboarding never creates duplicate life areas.
 */
export function findLifeAreaByName(data: AppData, name: string) {
  const normalized = name.trim().toLocaleLowerCase();
  if (!normalized) return undefined;
  return data.lifeAreas.find(area => area.name.trim().toLocaleLowerCase() === normalized);
}
