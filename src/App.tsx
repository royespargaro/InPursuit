import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, User } from './components/Icon';
import Icon from './components/Icon';
import { LanguageToggle } from './components/LanguageToggle';
import type { StarterTemplateOption } from './components/OnboardingCard';
import { SyncIndicator } from './components/SyncIndicator';
import { cx, prettyDate } from './components/ui';
import { useHabits } from './context/HabitContext';
import { useMindWorkspaceOptional } from './modules/mind-architecture/context/MindWorkspaceContext';
import { GoalFeasibilityModal } from './components/GoalFeasibilityModal';
import { assessGoalFeasibility, type GoalFeasibilityAssessment } from './modules/mind-architecture/utils/goalFeasibility';
import { buildGoalPlanBlueprint, createGoalPlanRecords } from './modules/mind-architecture/utils/goalPlanning';



import { useLanguage } from './context/LanguageContext';
import {
  createId,
  exportData,
  inspectBackupText,
  LOCAL_MODE_STORAGE_KEY,
  ONBOARDING_KEY_PREFIX,
  preserveHistoricalStepsOnRestore,
  type ParsedBackup,
} from './services/appStore';
import type { DailyReview, Extraction, Goal, Habit, LifeArea, PlanImportRecord, Project, Task } from './types';
import { isHabitScheduledOnDate, localDateKey, shiftDateKey } from './utils/habitUtils';
import {
  backfillDailyHabitSteps,
  isHabitLogDateEditable,
  lockFinishedHabitSteps,
  updateYesterdayHabitStep,
} from './utils/journeyProgress';
import {
  applyImportedPlanToWorkspace,
  readLastImportRecord,
  undoImportedPlan,
  workspaceHasImportId,
  writeLastImportRecord,
} from './utils/planImportMerge';
import { canActivateProject, MAX_ACTIVE_PROJECTS, promoteDuePlannedProjects } from './utils/projectLimits';
import { TodayView } from './views/TodayView';

import {
  createDefaultOnboardingState,
  shouldAutoLaunchOnboarding,
  type SetupChecklistId,
} from './services/onboardingUtils';

const GoalsView = lazy(() => import('./views/GoalsView').then(m => ({ default: m.GoalsView })));
const ProjectsView = lazy(() => import('./views/ProjectsView').then(m => ({ default: m.ProjectsView })));
const HabitsView = lazy(() => import('./views/HabitsView').then(m => ({ default: m.HabitsView })));
const ReviewView = lazy(() => import('./views/ReviewView').then(m => ({ default: m.ReviewView })));
const SystemView = lazy(() => import('./views/SystemView').then(m => ({ default: m.SystemView })));
const MindArchitectureModule = lazy(() => import('./modules/mind-architecture/MindArchitectureModule'));
const CalendarModule = lazy(() => import('./modules/calendar/CalendarModule'));
const EditorModal = lazy(() => import('./components/EditorModal').then(m => ({ default: m.EditorModal })));
const UltimateGoalModal = lazy(() => import('./components/UltimateGoalModal').then(m => ({ default: m.UltimateGoalModal })));
const LifeAreasModal = lazy(() => import('./components/LifeAreasModal').then(m => ({ default: m.LifeAreasModal })));
const ConfirmModal = lazy(() => import('./components/ConfirmModal').then(m => ({ default: m.ConfirmModal })));
const ConflictModal = lazy(() => import('./components/ConflictModal').then(m => ({ default: m.ConflictModal })));
const SettingsModal = lazy(() => import('./components/SettingsModal').then(m => ({ default: m.SettingsModal })));
const SignInPage = lazy(() => import('./components/SignInPage').then(m => ({ default: m.SignInPage })));
const PlanImportModal = lazy(() => import('./components/PlanImportModal').then(m => ({ default: m.PlanImportModal })));
const OnboardingWizard = lazy(() => import('./components/OnboardingWizard').then(m => ({ default: m.OnboardingWizard })));
const ProductTour = lazy(() => import('./components/ProductTour').then(m => ({ default: m.ProductTour })));
const EnergyFibresBackdrop = lazy(() => import('./components/EnergyFibresBackdrop').then(m => ({ default: m.EnergyFibresBackdrop })));

type View = 'today' | 'calendar' | 'goals' | 'projects' | 'habits' | 'review' | 'mind' | 'system';
type DeleteTarget =
  | { kind: 'task' | 'goal' | 'project' | 'habit'; id: string; title: string }
  | { kind: 'lifeArea'; id: string; title: string; linkedGoals: number }
  | { kind: 'review'; id: string; title: string };

const uid = createId;

function readLocalModeFlag(): boolean {
  try {
    return localStorage.getItem(LOCAL_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeLocalModeFlag(enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(LOCAL_MODE_STORAGE_KEY, '1');
    else localStorage.removeItem(LOCAL_MODE_STORAGE_KEY);
  } catch {
    // Ignore restricted localStorage
  }
}

function readOnboardingDismissed(scope: string): boolean {
  try {
    return localStorage.getItem(`${ONBOARDING_KEY_PREFIX}${scope}`) === '1';
  } catch {
    return false;
  }
}

function writeOnboardingDismissed(scope: string, dismissed: boolean) {
  try {
    const key = `${ONBOARDING_KEY_PREFIX}${scope}`;
    if (dismissed) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch {
    // Ignore storage quota restrictions
  }
}

export default function App() {
  const { locale, l } = useLanguage();
  const mindWorkspace = useMindWorkspaceOptional();

  const {
    data,
    updateData,
    saveData,
    user,
    authReady,
    syncStatus,
    syncError,
    syncErrorKind,
    lastSyncedAt,
    pendingSync,
    pendingChangesCount,
    conflict,
    resolveConflict,
    retrySync,
    storageNotice,
    incompatibleSchema,
    exportRecoveryBackup,
  } = useHabits();

  const [localWorkspaceActive, setLocalWorkspaceActive] = useState<boolean>(readLocalModeFlag);
  const [today, setToday] = useState<string>(() => localDateKey());
  const [view, setView] = useState<View>('today');
  const [lastPlanView, setLastPlanView] = useState<'goals' | 'projects' | 'habits'>('goals');
  const [modal, setModal] = useState<'task' | 'goal' | 'project' | 'habit' | 'review' | 'settings' | 'areas' | 'ultimate' | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [reviewDate, setReviewDate] = useState<string>(() => localDateKey());
  const [toast, setToast] = useState('');
  const [newTaskProjectId, setNewTaskProjectId] = useState<string | null>(null);
  const [failedPhotoUrl, setFailedPhotoUrl] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [pendingRestore, setPendingRestore] = useState<ParsedBackup | null>(null);
  const [showPlanImport, setShowPlanImport] = useState(false);
  const [goalAssessment, setGoalAssessment] = useState<GoalFeasibilityAssessment | null>(null);


  const onboardingScope = user?.uid ?? 'guest';
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(() => readOnboardingDismissed('guest'));
  const [onboardingPinned, setOnboardingPinned] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStage, setWizardStage] = useState<number | undefined>(undefined);
  const [tourOpen, setTourOpen] = useState(false);
  const onboardingCheckedScopeRef = useRef<string | null>(null);
  const [lastImportRecord, setLastImportRecord] = useState<PlanImportRecord | null>(() => readLastImportRecord('guest'));

  const importRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (view === 'goals' || view === 'projects' || view === 'habits') {
      setLastPlanView(view);
    }
  }, [view]);

  useEffect(() => {
    setOnboardingDismissed(readOnboardingDismissed(onboardingScope));
    setOnboardingPinned(false);
    setWizardOpen(false);
    setTourOpen(false);
    onboardingCheckedScopeRef.current = null;
    setLastImportRecord(readLastImportRecord(onboardingScope));
  }, [onboardingScope]);

  // Automatically open 6-stage onboarding once per workspace entry ONLY for genuinely new or in-progress workspaces
  useEffect(() => {
    if (!authReady) return;
    if (!user && !localWorkspaceActive) return;
    if (user && syncStatus === 'hydrating') return;
    if (onboardingCheckedScopeRef.current === onboardingScope) return;
    onboardingCheckedScopeRef.current = onboardingScope;
    if (shouldAutoLaunchOnboarding(data)) {
      setWizardStage(data.onboarding?.currentStage ?? 1);
      setWizardOpen(true);
    }
  }, [authReady, user, localWorkspaceActive, syncStatus, onboardingScope, data]);

  // Clear local mode flag once signed in with Firebase
  useEffect(() => {
    if (user) {
      writeLocalModeFlag(false);
      setLocalWorkspaceActive(false);
    }
  }, [user]);

  // Midnight & tab-focus date transition check
  useEffect(() => {
    const syncDate = () => {
      const current = localDateKey();
      setToday(prev => (prev === current ? prev : current));
    };
    const interval = window.setInterval(syncDate, 60_000);
    window.addEventListener('visibilitychange', syncDate);
    window.addEventListener('focus', syncDate);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('visibilitychange', syncDate);
      window.removeEventListener('focus', syncDate);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Automatically promote planned projects/phases when their startDate arrives (after initial cloud hydration settles)
  useEffect(() => {
    if (!authReady) return;
    if (user && syncStatus === 'hydrating') return;
    const { promotedIds } = promoteDuePlannedProjects(data.projects, today);
    if (promotedIds.length === 0) return;
    updateData(current => {
      const next = promoteDuePlannedProjects(current.projects, today);
      if (next.promotedIds.length === 0) return current;
      return { ...current, projects: next.projects };
    });
  }, [authReady, user, syncStatus, today, data.projects, updateData]);

  // Backfill locked daily habit steps once, then lock newly finished days as the date advances.
  useEffect(() => {
    if (!authReady) return;
    if (!user ? syncStatus !== 'local' : syncStatus !== 'synced') return;
    if (!data.dailyHabitStepsBackfilledAt) {
      updateData(current => {
        if (current.dailyHabitStepsBackfilledAt) return current;
        const result = backfillDailyHabitSteps(current, today);
        return result.changed ? result.data : current;
      });
      return;
    }
    const check = lockFinishedHabitSteps(data, today);
    if (!check.changed) return;
    updateData(current => {
      const result = lockFinishedHabitSteps(current, today);
      return result.changed ? result.data : current;
    });
  }, [authReady, user, syncStatus, today, data, updateData]);

  const avatarPhotoUrl = user?.photoURL && user.photoURL !== failedPhotoUrl ? user.photoURL : null;

  const todayPlan = useMemo(
    () => data.dailyPlans.find(p => p.date === today) ?? { date: today, priorityTaskIds: [] },
    [data.dailyPlans, today],
  );
  const todayTasks = useMemo(
    () => data.tasks.filter(t => t.dueDate === today && t.status !== 'skipped'),
    [data.tasks, today],
  );
  const overdueTasks = useMemo(
    () => data.tasks.filter(t => t.status === 'todo' && t.dueDate !== '' && t.dueDate < today),
    [data.tasks, today],
  );
  const activeHabits = useMemo(
    () => data.habits.filter(h => h.active && isHabitScheduledOnDate(h, today)),
    [data.habits, today],
  );
  const todayHabitLogMap = useMemo(
    () => new Map(data.habitLogs.filter(l => l.date === today).map(l => [l.habitId, l.status])),
    [data.habitLogs, today],
  );
  const completedHabitIds = useMemo(
    () => new Set(activeHabits.filter(h => todayHabitLogMap.get(h.id) === 'done').map(h => h.id)),
    [activeHabits, todayHabitLogMap],
  );
  const skippedHabitIds = useMemo(
    () => new Set(activeHabits.filter(h => todayHabitLogMap.get(h.id) === 'skipped').map(h => h.id)),
    [activeHabits, todayHabitLogMap],
  );
  const doneHabits = completedHabitIds.size;
  const scheduledNonSkippedHabits = useMemo(
    () => activeHabits.filter(h => !skippedHabitIds.has(h.id)).length,
    [activeHabits, skippedHabitIds],
  );
  const priorityTasks = useMemo(
    () =>
      todayPlan.priorityTaskIds
        .map(id => data.tasks.find(t => t.id === id))
        .filter((t): t is Task => !!t && t.status !== 'skipped'),
    [data.tasks, todayPlan.priorityTaskIds],
  );
  const activeGoals = useMemo(() => data.goals.filter(g => g.status === 'active'), [data.goals]);
  const activeProjects = useMemo(() => data.projects.filter(p => p.status === 'active'), [data.projects]);

  const showOnboarding =
    !wizardOpen &&
    (onboardingPinned || (!onboardingDismissed && !data.onboarding && data.goals.length === 0 && data.projects.length === 0 && data.tasks.length === 0));

  const openOnboardingWizard = (stage = 1) => {
    setWizardStage(stage);
    setWizardOpen(true);
    setTourOpen(false);
  };

  const handleRestartOnboarding = () => {
    const now = new Date().toISOString().slice(0, 40);
    updateData(current => ({
      ...current,
      onboarding: {
        ...(current.onboarding ?? createDefaultOnboardingState({ startedAt: now })),
        status: 'in_progress',
        currentStage: 1,
        checklistDismissed: false,
        updatedAt: now,
      },
    }));
    openOnboardingWizard(1);
  };

  const handleStartTour = () => {
    setWizardOpen(false);
    setTourOpen(true);
  };

  const handleChecklistAction = (id: SetupChecklistId, onboardingStage?: number) => {
    if (id === 'review') {
      openModal('review', undefined, today);
      return;
    }
    if (onboardingStage) {
      openOnboardingWizard(onboardingStage);
    }
  };

  const handleDismissChecklist = () => {
    const now = new Date().toISOString().slice(0, 40);
    updateData(current => ({
      ...current,
      onboarding: {
        ...(current.onboarding ?? createDefaultOnboardingState({ startedAt: now, status: 'skipped' })),
        checklistDismissed: true,
        updatedAt: now,
      },
    }));
  };

  const notify = (message: string) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToast(message);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast('');
    }, 2600);
  };

  const dismissOnboarding = () => {
    writeOnboardingDismissed(onboardingScope, true);
    setOnboardingDismissed(true);
    setOnboardingPinned(false);
  };

  const activeLastImport = useMemo(
    () => (lastImportRecord && workspaceHasImportId(data, lastImportRecord.importId) ? lastImportRecord : null),
    [data, lastImportRecord],
  );

  const handleApprovePlanImport = (draft: Extraction) => {
    let createdRecord: PlanImportRecord | null = null;
    updateData(current => {
      const result = applyImportedPlanToWorkspace(current, draft, { today });
      createdRecord = result.record;
      return result.nextData;
    });
    if (!createdRecord) {
      notify(
        l(
          'Workspace is temporarily read-only. Update the app to import this plan.',
          'Ruang kerja sementara hanya-baca. Perbarui aplikasi untuk mengimpor rencana ini.',
        ),
      );
      return;
    }
    writeLastImportRecord(onboardingScope, createdRecord);
    setLastImportRecord(createdRecord);
    const counts = (createdRecord as PlanImportRecord).counts;
    notify(
      l(
        `Imported ${counts.goals} goals, ${counts.phases} phases, ${counts.habits} habits, ${counts.tasks} tasks` +
          (counts.deduped > 0 ? ` (${counts.deduped} deduped)` : ''),
        `Berhasil mengimpor ${counts.goals} tujuan, ${counts.phases} fase, ${counts.habits} kebiasaan, ${counts.tasks} tugas` +
          (counts.deduped > 0 ? ` (${counts.deduped} duplikat dilewati)` : ''),
      ),
    );
    dismissOnboarding();
    setShowPlanImport(false);
  };

  const handleUndoPlanImport = () => {
    if (!activeLastImport) return;
    const importId = activeLastImport.importId;
    updateData(current => undoImportedPlan(current, importId));
    writeLastImportRecord(onboardingScope, null);
    setLastImportRecord(null);
    notify(l('Last plan import undone', 'Impor rencana terakhir dibatalkan'));
  };

  const toggleGoalCriterion = (goalId: string, criterionId: string) => {
    updateData(current => ({
      ...current,
      goals: current.goals.map(goal =>
        goal.id === goalId && goal.successCriteria
          ? {
              ...goal,
              successCriteria: goal.successCriteria.map(c =>
                c.id === criterionId ? { ...c, done: !c.done } : c,
              ),
            }
          : goal,
      ),
    }));
  };

  const applyStarterTemplate = (template: StarterTemplateOption) => {
    const now = new Date().toISOString();
    const canActivate = activeProjects.length < MAX_ACTIVE_PROJECTS;

    updateData(current => {
      let lifeArea = current.lifeAreas.find(a => a.name.toLocaleLowerCase() === template.areaName.toLocaleLowerCase());
      const nextLifeAreas = [...current.lifeAreas];
      if (!lifeArea) {
        lifeArea = { id: uid(), name: template.areaName, description: '', createdAt: now };
        nextLifeAreas.push(lifeArea);
      }

      const goalId = uid();
      const projectId = uid();
      const projectStatus: Project['status'] = current.projects.filter(p => p.status === 'active').length < MAX_ACTIVE_PROJECTS ? 'active' : 'archived';

      const newTasks: Task[] = template.tasks.map((title, idx) => ({
        id: uid(),
        projectId,
        title,
        dueDate: idx < 2 ? today : '',
        priority: idx === 0 ? 'high' : 'medium',
        status: 'todo',
        createdAt: now,
        completedAt: null,
      }));

      return {
        ...current,
        lifeAreas: nextLifeAreas,
        goals: [
          ...current.goals,
          {
            id: goalId,
            lifeAreaId: lifeArea.id,
            title: template.goalTitle,
            outcome: template.goalOutcome,
            targetDate: '',
            status: 'active',
            createdAt: now,
          },
        ],
        projects: [
          ...current.projects,
          {
            id: projectId,
            goalId,
            title: template.projectTitle,
            description: template.projectDescription,
            dueDate: '',
            status: projectStatus,
            createdAt: now,
          },
        ],
        tasks: [...current.tasks, ...newTasks],
      };
    });

    dismissOnboarding();
    notify(
      canActivate
        ? l(
            `Added "${template.label}" starter workspace`,
            `Menambahkan ruang kerja awal "${template.label}"`,
          )
        : l(
            `Added template (project saved archived since ${MAX_ACTIVE_PROJECTS} projects are already active)`,
            `Templat ditambahkan (proyek diarsipkan karena sudah ada ${MAX_ACTIVE_PROJECTS} proyek aktif)`,
          ),
    );
  };

  const finalizeHabitLogChange = (
    current: typeof data,
    habit: Habit,
    date: string,
    nextLogs: typeof data.habitLogs,
  ) => {
    const nextState = { ...current, habitLogs: nextLogs };
    if (date !== shiftDateKey(today, -1)) return nextState;
    const latestHabit = current.habits.find(h => h.id === habit.id) ?? habit;
    const goalId = latestHabit.goalId;
    return goalId ? updateYesterdayHabitStep(nextState, today, [goalId]) : nextState;
  };

  const setHabitStatusOnDate = (habit: Habit, date: string, nextStatus: 'done' | 'skipped' | 'clear') => {
    updateData(current => {
      if (!isHabitLogDateEditable(date, today)) return current;
      const filtered = current.habitLogs.filter(l => !(l.habitId === habit.id && l.date === date));
      const nextLogs =
        nextStatus === 'clear'
          ? filtered
          : [...filtered, { id: uid(), habitId: habit.id, date, status: nextStatus }];
      return finalizeHabitLogChange(current, habit, date, nextLogs);
    });
  };

  const addWeeklyHabitLogOnDate = (habit: Habit, date: string) => {
    updateData(current => {
      if (!isHabitLogDateEditable(date, today)) return current;
      // Clear any skipped marker on that date while keeping existing done completions intact
      const kept = current.habitLogs.filter(
        l => !(l.habitId === habit.id && l.date === date && l.status === 'skipped'),
      );
      return finalizeHabitLogChange(current, habit, date, [
        ...kept,
        { id: uid(), habitId: habit.id, date, status: 'done' as const },
      ]);
    });
  };

  const removeLastDoneHabitLogOnDate = (habit: Habit, date: string) => {
    updateData(current => {
      if (!isHabitLogDateEditable(date, today)) return current;
      let targetIdx = -1;
      for (let i = current.habitLogs.length - 1; i >= 0; i -= 1) {
        const log = current.habitLogs[i];
        if (log.habitId === habit.id && log.date === date && log.status === 'done') {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx === -1) return current;
      return finalizeHabitLogChange(
        current,
        habit,
        date,
        current.habitLogs.filter((_, idx) => idx !== targetIdx),
      );
    });
  };

  const toggleHabit = (habit: Habit) => {
    if (habit.cadence === 'weekly_count') {
      addWeeklyHabitLogOnDate(habit, today);
      return;
    }
    const currentStatus = todayHabitLogMap.get(habit.id);
    setHabitStatusOnDate(habit, today, currentStatus === 'done' ? 'clear' : 'done');
  };

  const decrementHabitToday = (habit: Habit) => {
    removeLastDoneHabitLogOnDate(habit, today);
  };

  const toggleSkipHabit = (habit: Habit) => {
    const currentStatus = todayHabitLogMap.get(habit.id);
    setHabitStatusOnDate(habit, today, currentStatus === 'skipped' ? 'clear' : 'skipped');
  };

  const cycleHabitMatrixDay = (habit: Habit, date: string) => {
    updateData(current => {
      if (!isHabitLogDateEditable(date, today)) return current;
      if (habit.cadence === 'weekly_count') {
        const doneOnDate = current.habitLogs.filter(
          l => l.habitId === habit.id && l.date === date && l.status === 'done',
        ).length;
        if (doneOnDate < 3) {
          const kept = current.habitLogs.filter(
            l => !(l.habitId === habit.id && l.date === date && l.status === 'skipped'),
          );
          return finalizeHabitLogChange(current, habit, date, [
            ...kept,
            { id: uid(), habitId: habit.id, date, status: 'done' },
          ]);
        }
        return finalizeHabitLogChange(
          current,
          habit,
          date,
          current.habitLogs.filter(l => !(l.habitId === habit.id && l.date === date)),
        );
      }
      const existing = current.habitLogs.find(l => l.habitId === habit.id && l.date === date)?.status;
      const filtered = current.habitLogs.filter(l => !(l.habitId === habit.id && l.date === date));
      if (!existing) {
        return finalizeHabitLogChange(current, habit, date, [
          ...filtered,
          { id: uid(), habitId: habit.id, date, status: 'done' },
        ]);
      }
      if (existing === 'done') {
        return finalizeHabitLogChange(current, habit, date, [
          ...filtered,
          { id: uid(), habitId: habit.id, date, status: 'skipped' },
        ]);
      }
      return finalizeHabitLogChange(current, habit, date, filtered);
    });
  };

  const toggleTask = (task: Task) =>
    updateData(current => ({
      ...current,
      tasks: current.tasks.map(t => {
        if (t.id !== task.id) return t;
        const nextDone = t.status !== 'done';
        const hasTarget = typeof t.targetQuantity === 'number' && t.targetQuantity > 0;
        const nextQty = hasTarget
          ? nextDone
            ? t.targetQuantity
            : t.completedQuantity === t.targetQuantity
              ? 0
              : t.completedQuantity
          : t.completedQuantity;
        return {
          ...t,
          status: nextDone ? 'done' : 'todo',
          completedAt: nextDone ? new Date().toISOString() : null,
          ...(typeof nextQty === 'number' ? { completedQuantity: nextQty } : {}),
        };
      }),
    }));

  const adjustTaskQuantity = (task: Task, delta: 1 | -1) => {
    const nowIso = new Date().toISOString();
    updateData(current => ({
      ...current,
      tasks: current.tasks.map(t => {
        if (t.id !== task.id) return t;
        const target = typeof t.targetQuantity === 'number' && t.targetQuantity > 0 ? t.targetQuantity : 0;
        const base =
          typeof t.completedQuantity === 'number'
            ? t.completedQuantity
            : t.status === 'done' && target > 0
              ? target
              : 0;
        const nextQty = target > 0 ? Math.max(0, Math.min(target, base + delta)) : Math.max(0, base + delta);
        if (target > 0) {
          const reachedTarget = nextQty >= target;
          return {
            ...t,
            completedQuantity: nextQty,
            status: reachedTarget ? 'done' : 'todo',
            completedAt: reachedTarget ? (t.completedAt ?? nowIso) : null,
          };
        }
        return {
          ...t,
          completedQuantity: nextQty,
        };
      }),
    }));
  };

  const startPhase = (projectId: string) => {
    if (!canActivateProject(data.projects, projectId)) {
      notify(
        l(
          `Active project limit reached (${MAX_ACTIVE_PROJECTS}). Complete or archive a project first.`,
          `Batas proyek aktif tercapai (${MAX_ACTIVE_PROJECTS}). Selesaikan atau arsipkan proyek terlebih dahulu.`,
        ),
      );
      return;
    }
    let startedTitle = '';
    updateData(current => {
      if (!canActivateProject(current.projects, projectId)) return current;
      return {
        ...current,
        projects: current.projects.map(p => {
          if (p.id !== projectId || p.status !== 'planned') return p;
          startedTitle = p.title;
          return {
            ...p,
            status: 'active' as const,
            ...(!p.startDate || p.startDate > today ? { startDate: today } : {}),
          };
        }),
      };
    });
    if (startedTitle) {
      notify(l(`Started phase "${startedTitle}"`, `Memulai fase "${startedTitle}"`));
    }
  };

  const restoreTask = (task: Task) => {
    updateData(current => ({
      ...current,
      tasks: current.tasks.map(t => (t.id === task.id ? { ...t, status: 'todo', completedAt: null } : t)),
    }));
    notify(l('Task restored to active list', 'Tugas dikembalikan ke daftar aktif'));
  };

  const moveTaskToToday = (taskId: string) => {
    updateData(current => ({
      ...current,
      tasks: current.tasks.map(t => (t.id === taskId ? { ...t, dueDate: today } : t)),
    }));
    notify(l('Moved task to today', 'Tugas dipindahkan ke hari ini'));
  };

  const setPriorities = (ids: string[]) =>
    updateData(current => ({
      ...current,
      dailyPlans: [...current.dailyPlans.filter(p => p.date !== today), { date: today, priorityTaskIds: [...new Set(ids)].slice(0, 3) }],
    }));

  const quickAddTask = (rawTitle: string) => {
    const title = rawTitle.trim().slice(0, 180);
    if (!title) return;
    const newTask: Task = {
      id: uid(),
      projectId: null,
      title,
      dueDate: today,
      priority: 'medium',
      status: 'todo',
      createdAt: new Date().toISOString(),
      completedAt: null,
    };
    updateData(current => ({
      ...current,
      tasks: [newTask, ...current.tasks],
    }));
    notify(l('Added task for today', 'Tugas ditambahkan untuk hari ini'));
  };

  const openModal = (kind: NonNullable<typeof modal>, id?: string, targetReviewDate?: string) => {
    setEditingId(id ?? null);
    if (kind === 'review') setReviewDate(targetReviewDate ?? today);
    setModal(kind);
  };

  const closeModal = () => {
    setModal(null);
    setEditingId(null);
    setNewTaskProjectId(null);
  };

  const requestDelete = (kind: 'task' | 'goal' | 'project' | 'habit', id: string, title: string) => {
    setDeleteTarget({ kind, id, title });
  };

  const confirmDelete = () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    updateData(current => {
      if (target.kind === 'task') {
        return {
          ...current,
          tasks: current.tasks.filter(x => x.id !== target.id),
          dailyPlans: current.dailyPlans.map(p => ({ ...p, priorityTaskIds: p.priorityTaskIds.filter(x => x !== target.id) })),
        };
      }
      if (target.kind === 'goal') {
        const nextDailyHabitSteps = current.dailyHabitSteps
          ? Object.fromEntries(Object.entries(current.dailyHabitSteps).filter(([goalId]) => goalId !== target.id))
          : undefined;
        return {
          ...current,
          goals: current.goals.filter(x => x.id !== target.id),
          projects: current.projects.map(p => (p.goalId === target.id ? { ...p, goalId: null } : p)),
          ...(current.dailyHabitSteps ? { dailyHabitSteps: nextDailyHabitSteps } : {}),
        };
      }
      if (target.kind === 'project') {
        return {
          ...current,
          projects: current.projects.filter(x => x.id !== target.id),
          tasks: current.tasks.map(t => (t.projectId === target.id ? { ...t, projectId: null } : t)),
        };
      }
      if (target.kind === 'lifeArea') {
        return {
          ...current,
          lifeAreas: current.lifeAreas.filter(a => a.id !== target.id),
          goals: current.goals.map(g => (g.lifeAreaId === target.id ? { ...g, lifeAreaId: null } : g)),
        };
      }
      if (target.kind === 'review') {
        return {
          ...current,
          dailyReviews: current.dailyReviews.filter(r => r.date !== target.id),
        };
      }
      const frozen = lockFinishedHabitSteps(current, today).data;
      return {
        ...frozen,
        habits: frozen.habits.filter(x => x.id !== target.id),
        habitLogs: frozen.habitLogs.filter(x => x.habitId !== target.id),
      };
    });
    setDeleteTarget(null);
    notify(
      target.kind === 'lifeArea'
        ? l('Life area deleted', 'Area hidup dihapus')
        : target.kind === 'review'
          ? l('Review deleted', 'Evaluasi dihapus')
          : target.kind === 'task'
            ? l('Task deleted', 'Tugas dihapus')
            : target.kind === 'goal'
              ? l('Goal deleted', 'Tujuan dihapus')
              : target.kind === 'project'
                ? l('Project deleted', 'Proyek dihapus')
                : l('Habit deleted', 'Kebiasaan dihapus'),
    );
  };

  const handleImportSelect = async (file?: File) => {
    if (!file) return;
    try {
      const parsed = inspectBackupText(await file.text());
      setPendingRestore(parsed);
    } catch (error) {
      notify(error instanceof Error ? error.message : l('Backup file could not be read', 'File cadangan tidak dapat dibaca'));
    } finally {
      if (importRef.current) importRef.current.value = '';
    }
  };

  const confirmRestoreBackup = () => {
    if (!pendingRestore) return;
    const archivedNote =
      pendingRestore.archivedExcessProjects > 0
        ? l(
            ` (${pendingRestore.archivedExcessProjects} excess active projects archived to keep focus limit ${MAX_ACTIVE_PROJECTS})`,
            ` (${pendingRestore.archivedExcessProjects} kelebihan proyek aktif diarsipkan demi batas fokus ${MAX_ACTIVE_PROJECTS})`,
          )
        : '';
    const nextWorkspace = preserveHistoricalStepsOnRestore(data, pendingRestore.data);
    saveData(nextWorkspace);
    setPendingRestore(null);
    notify(l(`Backup restored successfully${archivedNote}`, `Cadangan berhasil dipulihkan${archivedNote}`));
  };

  const nav: Array<{
    id: View;
    label: string;
    mobileLabel?: string;
    icon: 'today' | 'calendar' | 'goals' | 'projects' | 'habits' | 'review' | 'mind' | 'system';
    count?: number;
  }> = [
    { id: 'today', label: l('Today', 'Hari Ini'), icon: 'today' },
    { id: 'calendar', label: l('Calendar', 'Kalender'), icon: 'calendar' },
    { id: 'goals', label: l('Goals', 'Tujuan'), icon: 'goals', count: activeGoals.length },
    { id: 'projects', label: l('Projects', 'Proyek'), icon: 'projects', count: activeProjects.length },
    { id: 'habits', label: l('Habits', 'Kebiasaan'), icon: 'habits' },
    { id: 'review', label: l('Review', 'Evaluasi'), icon: 'review' },
    { id: 'mind', label: l('Mind Architecture', 'Arsitektur Pikiran'), mobileLabel: l('Mind', 'Pikiran'), icon: 'mind' },
    { id: 'system', label: l('System', 'Sistem'), icon: 'system' },
  ];
  type PrimaryView = 'today' | 'calendar' | 'plan' | 'review' | 'mind' | 'system';
  const isPlanView = view === 'goals' || view === 'projects' || view === 'habits';
  const activePrimaryView: PrimaryView = isPlanView ? 'plan' : view;
  const primaryNav: Array<{
    id: PrimaryView;
    label: string;
    mobileLabel?: string;
    icon: 'today' | 'calendar' | 'goals' | 'review' | 'mind' | 'system';
  }> = [
    { id: 'today', label: l('Today', 'Hari Ini'), icon: 'today' },
    { id: 'calendar', label: l('Calendar', 'Kalender'), icon: 'calendar' },
    { id: 'plan', label: l('Plan', 'Rencana'), icon: 'goals' },
    { id: 'review', label: l('Review', 'Evaluasi'), icon: 'review' },
    { id: 'mind', label: l('Mind', 'Pikiran'), icon: 'mind' },
    { id: 'system', label: l('System', 'Sistem'), icon: 'system' },
  ];
  const handlePrimaryNavigation = (destination: PrimaryView) => {
    if (destination === 'plan') {
      setView(isPlanView ? view : lastPlanView);
      return;
    }
    setView(destination);
  };
  const currentTitle = nav.find(n => n.id === view)?.label ?? l('Today', 'Hari Ini');

  if (!authReady) {
    return (
      <div className="auth-boot-shell" aria-busy="true">
        <div className="auth-boot-mark">
          <img className="brand-mark" src="/inpursuit-mark.svg" alt="InPursuit" />
        </div>
      </div>
    );
  }

  if (!user && !localWorkspaceActive) {
    return (
      <Suspense
        fallback={(
          <div className="auth-boot-shell" aria-busy="true">
            <div className="auth-boot-mark">
              <img className="brand-mark" src="/inpursuit-mark.svg" alt="InPursuit" />
            </div>
          </div>
        )}
      >
        <SignInPage
          onContinueLocal={() => {
            writeLocalModeFlag(true);
            setLocalWorkspaceActive(true);
          }}
        />
      </Suspense>
    );
  }

  const ambientFormation = view === 'today'
    ? 'vision'
    : view === 'goals' || view === 'projects' || view === 'habits'
      ? 'execution'
      : 'mind';

  return (
    <div className="app-shell">
      <Suspense fallback={null}>
        <EnergyFibresBackdrop
          variant="ambient"
          theme="dark"
          exposure={view === 'today' ? 'standard' : 'soft'}
          formation={ambientFormation}
          subtlety={view === 'today' ? 'default' : 'quiet'}
          paused={view === 'mind' || wizardOpen}
        />
      </Suspense>
      <aside className="sidebar">
        <a className="brand" href="#" aria-label={l('InPursuit home', 'Beranda InPursuit')} onClick={e => { e.preventDefault(); setView('today'); }}>
          <img className="brand-mark" src="/inpursuit-mark.svg" alt="" />
          <img className="brand-wordmark" src="/inpursuit-wordmark.svg" alt="InPursuit" />
        </a>
        <div className="side-label">{l('workspace', 'ruang kerja')}</div>
        <nav className="side-nav" data-tour="nav" aria-label={l('Workspace views', 'Menu ruang kerja')}>
          {primaryNav.map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => handlePrimaryNavigation(item.id)}
              className={cx('nav-item', activePrimaryView === item.id && 'active')}
              aria-current={activePrimaryView === item.id ? 'page' : undefined}
            >
              <span className="nav-item-icon"><Icon name={item.icon} size={17} /></span>
              <span className="nav-item-label">{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="focus-card">
            <div className="focus-icon editorial-index" aria-hidden="true">01</div>
            <div>
              <strong>{l('Make it happen.', 'Wujudkan nyata.')}</strong>
              <p>{l('Small actions. Real evidence.', 'Langkah kecil. Bukti nyata.')}</p>
            </div>
          </div>
          <div className="sidebar-actions">
            <button type="button" onClick={() => setShowPlanImport(true)}>
              <Icon name="file-text" size={15} /> {l('Import plan', 'Impor rencana')}
            </button>
            <button
              type="button"
              onClick={() =>
                exportData(data, {
                  synced: !pendingSync && syncStatus === 'synced',
                  syncVersion: data.syncVersion ?? null,
                  lastSyncedAt,
                })
              }
            >
              <Icon name="download" size={15} /> {l('Export backup', 'Ekspor cadangan')}
            </button>
            <button type="button" onClick={() => importRef.current?.click()}>
              <Icon name="upload" size={15} /> {l('Restore backup', 'Pulihkan cadangan')}
            </button>
          </div>
          <SyncIndicator
            syncStatus={syncStatus}
            syncErrorKind={syncErrorKind}
            lastSyncedAt={lastSyncedAt}
            pendingSync={pendingSync}
            pendingChangesCount={pendingChangesCount}
            onRetry={() => void retrySync()}
            onOpenSettings={() => setModal('settings')}
          />
        </div>
      </aside>

      <main className={cx('main-area', view === 'mind' && 'main-area--full')}>
        <header className="topbar">
          <div className="mobile-brand">
            <img className="brand-mark" src="/inpursuit-mark.svg" alt="" />
            <img className="brand-wordmark" src="/inpursuit-wordmark.svg" alt="InPursuit" />
          </div>
          <div className="breadcrumbs">
            {l('workspace', 'ruang kerja')} <Icon name="chevron-right" size={13} /> <strong>{currentTitle}</strong>
          </div>
          <div className="topbar-right">
            <LanguageToggle />
            {!user && (
              <button
                type="button"
                className="local-badge-btn"
                onClick={() => setModal('settings')}
                title={l(
                  'Local device storage only — sign in via Settings for cloud sync',
                  'Penyimpanan lokal perangkat saja — masuk lewat Pengaturan untuk sinkronisasi cloud',
                )}
              >
                {l('Local only', 'Lokal saja')}
              </button>
            )}
            <span className="date-chip">
              <Icon name="calendar" size={14} />
              {prettyDate(today, { day: 'numeric', month: 'short', year: 'numeric' }, locale)}
            </span>
            <button className="avatar" type="button" data-tour="settings-trigger" onClick={() => setModal('settings')} aria-label={l('Open settings', 'Buka pengaturan')}>
              {avatarPhotoUrl ? (
                <img
                  className="avatar-img"
                  src={avatarPhotoUrl}
                  alt={user?.displayName ?? user?.email ?? l('Account profile', 'Profil akun')}
                  referrerPolicy="no-referrer"
                  onError={() => setFailedPhotoUrl(avatarPhotoUrl)}
                />
              ) : (
                <User size={16} />
              )}
            </button>
          </div>
        </header>

        <input ref={importRef} type="file" accept="application/json" hidden onChange={e => void handleImportSelect(e.target.files?.[0])} />
        <div className={cx('content-wrap', view === 'mind' && 'content-wrap--full')}>
          {isPlanView && (
            <nav className="workspace-subnav" aria-label={l('Plan sections', 'Bagian perencanaan')}>
              {(['goals', 'projects', 'habits'] as const).map(section => {
                const item = nav.find(entry => entry.id === section)!;
                return (
                  <button
                    key={section}
                    type="button"
                    onClick={() => setView(section)}
                    className={cx('workspace-subnav-item', view === section && 'active')}
                    aria-current={view === section ? 'page' : undefined}
                  >
                    <Icon name={item.icon} size={15} />
                    <span>{item.label}</span>
                    {section === 'goals' && <small>{activeGoals.length}</small>}
                    {section === 'projects' && <small>{activeProjects.length}</small>}
                  </button>
                );
              })}
            </nav>
          )}

          {user && incompatibleSchema !== null && (
            <div className="schema-recovery-banner" role="alert">
              <div>
                <strong>{l(`Cloud workspace locked (schema v${incompatibleSchema})`, `Ruang kerja cloud terkunci (skema v${incompatibleSchema})`)}</strong>
                <p>
                  {l(
                    'This account has already been upgraded past v3. Editing and cloud writes are disabled to protect your data—export a recovery backup to inspect or preserve everything.',
                    'Akun ini telah diperbarui melampaui v3. Penyuntingan dan penulisan cloud dinonaktifkan untuk melindungi data Anda—ekspor cadangan pemulihan untuk memeriksa atau menyimpan semuanya.',
                  )}
                </p>
              </div>
              <button
                type="button"
                className="sync-retry-btn"
                onClick={() => {
                  void exportRecoveryBackup()
                    .then(() => notify(l('Recovery backup exported', 'Cadangan pemulihan diekspor')))
                    .catch(err => notify(err instanceof Error ? err.message : l('Recovery export failed', 'Ekspor pemulihan gagal')));
                }}
              >
                {l('Export recovery backup', 'Ekspor cadangan pemulihan')}
              </button>
            </div>
          )}

          {user && incompatibleSchema === null && (syncStatus === 'error' || (syncStatus === 'offline' && pendingSync)) && (
            <div className="mobile-sync-banner" role="status">
              <span>
                {syncStatus === 'offline'
                  ? l(
                      `Offline · ${Math.max(pendingChangesCount, 1)} change${pendingChangesCount === 1 ? '' : 's'} queued on this device`,
                      `Luring · ${Math.max(pendingChangesCount, 1)} perubahan antre di perangkat ini`,
                    )
                  : syncErrorKind === 'quota-exceeded'
                    ? l(
                        'Cloud sync paused (daily Firestore quota exceeded) · changes saved on this device',
                        'Sinkronisasi cloud dijeda (kuota harian Firestore terlampaui) · perubahan tersimpan di perangkat ini',
                      )
                    : syncErrorKind === 'auth-unverified'
                      ? l(
                          'Verify your email to sync changes to cloud · changes saved on this device',
                          'Verifikasi email Anda untuk menyinkronkan ke cloud · perubahan tersimpan di perangkat ini',
                        )
                      : syncErrorKind === 'auth-expired'
                        ? l(
                            'Sign-in session expired · sign in again via Settings (changes saved locally)',
                            'Sesi masuk berakhir · masuk lagi lewat Pengaturan (perubahan tersimpan lokal)',
                          )
                        : syncError || l(
                            'Cloud sync failed · changes saved on this device',
                            'Sinkronisasi cloud gagal · perubahan tersimpan di perangkat ini',
                          )}
              </span>
              {syncErrorKind === 'auth-expired' || syncErrorKind === 'auth-unverified' ? (
                <button type="button" className="sync-retry-btn" onClick={() => setModal('settings')}>
                  {l('Settings', 'Pengaturan')}
                </button>
              ) : (
                <button type="button" className="sync-retry-btn" onClick={() => void retrySync()}>
                  {l('Retry', 'Coba lagi')}
                </button>
              )}
            </div>
          )}

          {view === 'today' && (
            <TodayView
              data={data}
              today={today}
              userId={user?.uid ?? null}
              todayTasks={todayTasks}
              overdueTasks={overdueTasks}
              activeHabits={activeHabits}
              completedHabitIds={completedHabitIds}
              skippedHabitIds={skippedHabitIds}
              doneHabits={doneHabits}
              scheduledHabitsCount={scheduledNonSkippedHabits}
              priorityTasks={priorityTasks}
              priorityIds={todayPlan.priorityTaskIds}
              showOnboarding={showOnboarding}
              onDismissOnboarding={dismissOnboarding}
              onApplyTemplate={applyStarterTemplate}
              onToggleHabit={toggleHabit}
              onDecrementHabit={decrementHabitToday}
              onToggleSkipHabit={toggleSkipHabit}
              onToggleTask={toggleTask}
              onAdjustTaskQuantity={adjustTaskQuantity}
              onRestoreTask={restoreTask}
              onMoveToToday={moveTaskToToday}
              onPriorities={setPriorities}
              onAddTask={() => openModal('task')}
              onQuickAddTask={quickAddTask}
              onEditTask={id => openModal('task', id)}
              onReview={() => openModal('review', undefined, today)}
              onOpenGoals={() => setView('goals')}
              onOpenProjects={() => setView('projects')}
              onEditProject={id => openModal('project', id)}
              onEditGoal={id => openModal('goal', id)}
              onAddGoal={() => openModal('goal')}
              onOpenImportPlan={() => setShowPlanImport(true)}
              onOpenMindArchitecture={() => setView('mind')}
              onOpenCalendar={() => setView('calendar')}
              onOpenUltimateGoal={() => setModal('ultimate')}
              lastImportRecord={activeLastImport}
              onUndoImport={handleUndoPlanImport}
              showSetupChecklist={!wizardOpen && !data.onboarding?.checklistDismissed}
              onChecklistAction={handleChecklistAction}
              onStartTour={handleStartTour}
              onDismissChecklist={handleDismissChecklist}
            />
          )}

          <Suspense fallback={null}>
            {view === 'calendar' && (
              <CalendarModule today={today} />
            )}
            {view === 'goals' && (
              <GoalsView
                goals={data.goals}
                lifeAreas={data.lifeAreas}
                projects={data.projects}
                tasks={data.tasks}
                ultimateGoal={data.ultimateGoal}
                onOpenUltimateGoal={() => setModal('ultimate')}
                onAdd={() => openModal('goal')}
                onEdit={id => openModal('goal', id)}
                onDelete={(id, title) => requestDelete('goal', id, title)}
                onManageAreas={() => setModal('areas')}
                onOpenImportPlan={() => setShowPlanImport(true)}
                onToggleCriterion={toggleGoalCriterion}
              />
            )}
            {view === 'projects' && (
              <ProjectsView
                projects={data.projects}
                goals={data.goals}
                tasks={data.tasks}
                onAdd={() => openModal('project')}
                onEdit={id => openModal('project', id)}
                onDelete={(id, title) => requestDelete('project', id, title)}
                onAddTask={id => {
                  setNewTaskProjectId(id);
                  openModal('task');
                }}
                onToggleTask={toggleTask}
                onAdjustTaskQuantity={adjustTaskQuantity}
                onStartPhase={startPhase}
                onEditTask={id => openModal('task', id)}
              />
            )}
            {view === 'habits' && (
              <HabitsView
                habits={data.habits}
                logs={data.habitLogs}
                completedHabitIds={completedHabitIds}
                scheduledActiveCount={scheduledNonSkippedHabits}
                today={today}
                onAdd={() => openModal('habit')}
                onEdit={id => openModal('habit', id)}
                onDelete={(id, title) => requestDelete('habit', id, title)}
                onToggle={cycleHabitMatrixDay}
              />
            )}
            {view === 'review' && (
              <ReviewView
                data={data}
                today={today}
                onWrite={(targetDate?: string) => openModal('review', undefined, targetDate ?? today)}
                onDeleteReview={date => setDeleteTarget({ kind: 'review', id: date, title: prettyDate(date, undefined, locale) })}
                onOpenSystem={() => setView('system')}
              />
            )}
            {view === 'mind' && (
              <div className="flex flex-1 min-h-0 flex-col" data-tour="mind-view">
                <MindArchitectureModule className="flex-1 min-h-0" />
              </div>
            )}
            {view === 'system' && (
              <SystemView
                onOpenSettings={() => setModal('settings')}
                onExportBackup={() =>
                  exportData(data, {
                    synced: !pendingSync && syncStatus === 'synced',
                    syncVersion: data.syncVersion ?? null,
                    lastSyncedAt,
                  })
                }
                onRestoreBackup={() => importRef.current?.click()}
                onOpenImportPlan={() => setShowPlanImport(true)}
                onOpenMind={() => setView('mind')}
              />
            )}
          </Suspense>
        </div>
      </main>

      <nav className="mobile-nav" data-tour="mobile-nav" aria-label={l('Primary navigation', 'Navigasi utama')}>
        {primaryNav.map(item => (
          <button
            key={item.id}
            type="button"
            onClick={() => handlePrimaryNavigation(item.id)}
            className={cx('mobile-nav-item', activePrimaryView === item.id && 'active')}
            aria-current={activePrimaryView === item.id ? 'page' : undefined}
          >
            <span className="mobile-nav-icon"><Icon name={item.icon} size={19} /></span>
            <span className="mobile-nav-label">{item.mobileLabel ?? item.label}</span>
          </button>
        ))}
      </nav>

      <Suspense fallback={null}>
        {modal && modal !== 'settings' && modal !== 'areas' && modal !== 'ultimate' && (
          <EditorModal
            key={`${modal}:${editingId ?? 'new'}:${newTaskProjectId ?? ''}`}
            kind={modal}
            id={editingId}
            reviewDate={reviewDate}
            today={today}
            data={data}
            activeProjectCount={activeProjects.length}
            newTaskProjectId={newTaskProjectId}
            onClose={closeModal}
            onCreateLifeArea={name => {
              const trimmed = name.trim().slice(0, 160);
              if (!trimmed) return '';
              let resolvedId = '';
              let hitLimit = false;
              updateData(current => {
                const existing = current.lifeAreas.find(a => a.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase());
                if (existing) {
                  resolvedId = existing.id;
                  return current;
                }
                if (current.lifeAreas.length >= 50) {
                  hitLimit = true;
                  return current;
                }
                const createdId = uid();
                resolvedId = createdId;
                return {
                  ...current,
                  lifeAreas: [...current.lifeAreas, { id: createdId, name: trimmed, description: '', createdAt: new Date().toISOString() }],
                };
              });
              if (hitLimit) {
                notify(l('Maximum of 50 life areas reached.', 'Batas maksimal 50 area hidup telah tercapai.'));
              }
              return resolvedId;
            }}
            onDeleteItem={(kind, id, title) => {
              closeModal();
              requestDelete(kind, id, title);
            }}
            onDeleteReview={date => {
              closeModal();
              setDeleteTarget({ kind: 'review', id: date, title: prettyDate(date, undefined, locale) });
            }}
            onSave={(kind, value) => {
              let saved = false;
              let limitBlocked = false;
              updateData(current => {
                if (kind === 'project') {
                  const item = value as Project;
                  if (item.status === 'active' && !canActivateProject(current.projects, item.id)) {
                    limitBlocked = true;
                    return current;
                  }
                  saved = true;
                  return {
                    ...current,
                    projects: current.projects.some(x => x.id === item.id)
                      ? current.projects.map(x => (x.id === item.id ? item : x))
                      : [...current.projects, item],
                  };
                }
                saved = true;
                if (kind === 'task') {
                  const item = value as Task;
                  return {
                    ...current,
                    tasks: current.tasks.some(x => x.id === item.id) ? current.tasks.map(x => (x.id === item.id ? item : x)) : [...current.tasks, item],
                  };
                }
                if (kind === 'goal') {
                  const item = value as Goal;
                  const exists = current.goals.some(x => x.id === item.id);
                  const nextGoals = exists ? current.goals.map(x => (x.id === item.id ? item : x)) : [...current.goals, item];
                  return {
                    ...current,
                    goals: item.isMainSummit
                      ? nextGoals.map(g => (g.id === item.id ? g : { ...g, isMainSummit: undefined }))
                      : nextGoals,
                  };
                }
                if (kind === 'habit') {
                  const item = value as Habit;
                  const frozen = lockFinishedHabitSteps(current, today).data;
                  return {
                    ...frozen,
                    habits: frozen.habits.some(x => x.id === item.id) ? frozen.habits.map(x => (x.id === item.id ? item : x)) : [...frozen.habits, item],
                  };
                }
                const item = value as DailyReview;
                return { ...current, dailyReviews: [...current.dailyReviews.filter(x => x.date !== item.date), item] };
              });
              if (limitBlocked) {
                notify(
                  l(
                    `Active project limit reached (${MAX_ACTIVE_PROJECTS}). Complete or archive a project first.`,
                    `Batas proyek aktif tercapai (${MAX_ACTIVE_PROJECTS}). Selesaikan atau arsipkan proyek terlebih dahulu.`,
                  ),
                );
                return;
              }
              if (!saved) {
                notify(
                  l(
                    'Workspace is temporarily read-only. Update the app to save changes.',
                    'Ruang kerja sementara hanya-baca. Perbarui aplikasi untuk menyimpan perubahan.',
                  ),
                );
                return;
              }
              if (kind === 'goal') {
                const goal = value as Goal;
                const knowledge = mindWorkspace?.activeDataset ?? mindWorkspace?.sampleDataset ?? null;
                setGoalAssessment(assessGoalFeasibility(goal, knowledge));
              }
              closeModal();
              notify(l('Saved', 'Tersimpan'));
            }}
          />
        )}

        {modal === 'ultimate' && (
          <UltimateGoalModal
            ultimateGoal={data.ultimateGoal}
            goals={data.goals}
            onClose={closeModal}
            onSave={next => {
              updateData(current => {
                if (!next) {
                  const { ultimateGoal: _removed, ...rest } = current;
                  return rest;
                }
                return { ...current, ultimateGoal: next };
              });
              notify(next ? l('Ultimate Goal saved', 'Tujuan Akhir tersimpan') : l('Ultimate Goal cleared', 'Tujuan Akhir dihapus'));
            }}
            onEditGoal={goalId => openModal('goal', goalId)}
            onAddGoal={() => openModal('goal')}
          />
        )}

        {modal === 'areas' && (
          <LifeAreasModal
            lifeAreas={data.lifeAreas}
            goals={data.goals}
            onClose={closeModal}
            onAddArea={(name, description) => {
              updateData(current => ({
                ...current,
                lifeAreas: [...current.lifeAreas, { id: uid(), name, description, createdAt: new Date().toISOString() }],
              }));
              notify(l('Life area created', 'Area hidup dibuat'));
            }}
            onUpdateArea={(areaId, name, description) => {
              updateData(current => ({
                ...current,
                lifeAreas: current.lifeAreas.map(a => (a.id === areaId ? { ...a, name, description } : a)),
              }));
              notify(l('Life area updated', 'Area hidup diperbarui'));
            }}
            onRequestDeleteArea={(area: LifeArea, linkedGoals: number) => {
              setDeleteTarget({ kind: 'lifeArea', id: area.id, title: area.name, linkedGoals });
            }}
          />
        )}

        {modal === 'settings' && (
          <SettingsModal
            onClose={closeModal}
            onExportBackup={() =>
              exportData(data, {
                synced: !pendingSync && syncStatus === 'synced',
                syncVersion: data.syncVersion ?? null,
                lastSyncedAt,
              })
            }
            onRestoreBackup={() => importRef.current?.click()}
            onShowOnboarding={() => {
              writeOnboardingDismissed(onboardingScope, false);
              setOnboardingDismissed(false);
              setOnboardingPinned(true);
              setView('today');
            }}
            onRestartOnboarding={handleRestartOnboarding}
            onStartTour={handleStartTour}
            onOpenSignIn={() => {
              writeLocalModeFlag(false);
              setLocalWorkspaceActive(false);
            }}
          />
        )}

        {deleteTarget && (
          <ConfirmModal
            eyebrow={
              deleteTarget.kind === 'lifeArea'
                ? l('delete life area', 'hapus area hidup')
                : deleteTarget.kind === 'review'
                  ? l('delete review', 'hapus evaluasi')
                  : deleteTarget.kind === 'goal'
                    ? l('delete goal', 'hapus tujuan')
                    : deleteTarget.kind === 'project'
                      ? l('delete project', 'hapus proyek')
                      : deleteTarget.kind === 'habit'
                        ? l('delete habit', 'hapus kebiasaan')
                        : l('delete task', 'hapus tugas')
            }
            title={l(`Delete "${deleteTarget.title}"?`, `Hapus "${deleteTarget.title}"?`)}
            body={
              deleteTarget.kind === 'goal'
                ? l('Linked projects will be unlinked (kept intact). This cannot be undone.', 'Proyek terkait akan dilepas tautannya (tetap disimpan). Tindakan ini tidak dapat dibatalkan.')
                : deleteTarget.kind === 'project'
                  ? l('Linked tasks will become personal/unassigned tasks. This cannot be undone.', 'Tugas terkait akan menjadi tugas pribadi/tanpa proyek. Tindakan ini tidak dapat dibatalkan.')
                  : deleteTarget.kind === 'habit'
                    ? l('All historical completion logs for this habit will also be removed.', 'Semua riwayat catatan penyelesaian kebiasaan ini juga akan dihapus.')
                    : deleteTarget.kind === 'lifeArea'
                      ? l(`${deleteTarget.linkedGoals} linked goal(s) will remain active as Unassigned. This cannot be undone.`, `${deleteTarget.linkedGoals} tujuan terkait akan tetap aktif tanpa kategori area. Tindakan ini tidak dapat dibatalkan.`)
                      : deleteTarget.kind === 'review'
                        ? l('This daily reflection entry will be permanently deleted.', 'Catatan refleksi harian ini akan dihapus secara permanen.')
                        : l('This task will be removed from your workspace and any daily plans.', 'Tugas ini akan dihapus dari ruang kerja dan rencana harian Anda.')
            }
            confirmLabel={
              deleteTarget.kind === 'lifeArea'
                ? l('Delete area', 'Hapus area')
                : deleteTarget.kind === 'review'
                  ? l('Delete review', 'Hapus evaluasi')
                  : deleteTarget.kind === 'goal'
                    ? l('Delete goal', 'Hapus tujuan')
                    : deleteTarget.kind === 'project'
                      ? l('Delete project', 'Hapus proyek')
                      : deleteTarget.kind === 'habit'
                        ? l('Delete habit', 'Hapus kebiasaan')
                        : l('Delete task', 'Hapus tugas')
            }
            tone="danger"
            onConfirm={confirmDelete}
            onCancel={() => setDeleteTarget(null)}
          />
        )}

        {pendingRestore && (
          <ConfirmModal
            eyebrow={l('restore backup', 'pulihkan cadangan')}
            title={l('Replace current workspace with backup?', 'Ganti ruang kerja saat ini dengan cadangan?')}
            body={
              pendingRestore.exportedAt
                ? l(
                    `Backup exported on ${new Date(pendingRestore.exportedAt).toLocaleString()}. Continuing will replace your current workspace.`,
                    `Cadangan diekspor pada ${new Date(pendingRestore.exportedAt).toLocaleString('id-ID')}. Melanjutkan akan menggantikan ruang kerja saat ini.`,
                  )
                : l(
                    'Continuing will replace your current workspace with this backup file.',
                    'Melanjutkan akan menggantikan ruang kerja saat ini dengan file cadangan ini.',
                  )
            }
            details={[
              l(
                `${pendingRestore.summary.goals} goals · ${pendingRestore.summary.projects} projects · ${pendingRestore.summary.tasks} tasks`,
                `${pendingRestore.summary.goals} tujuan · ${pendingRestore.summary.projects} proyek · ${pendingRestore.summary.tasks} tugas`,
              ),
              l(
                `${pendingRestore.summary.habits} habits · ${pendingRestore.summary.habitLogs} logs · ${pendingRestore.summary.dailyReviews} reviews`,
                `${pendingRestore.summary.habits} kebiasaan · ${pendingRestore.summary.habitLogs} catatan · ${pendingRestore.summary.dailyReviews} evaluasi`,
              ),
              ...(pendingRestore.rekeyedDuplicateIds > 0
                ? [
                    l(
                      `${pendingRestore.rekeyedDuplicateIds} colliding record ID(s) will be reassigned fresh IDs so nothing is lost.`,
                      `${pendingRestore.rekeyedDuplicateIds} ID data yang bentrok akan diberi ID baru agar tidak ada yang hilang.`,
                    ),
                  ]
                : []),
              ...(pendingRestore.archivedExcessProjects > 0
                ? [
                    l(
                      `${pendingRestore.archivedExcessProjects} excess active project(s) will be archived to keep the ${MAX_ACTIVE_PROJECTS}-project focus limit.`,
                      `${pendingRestore.archivedExcessProjects} kelebihan proyek aktif akan diarsipkan untuk menjaga batas fokus ${MAX_ACTIVE_PROJECTS} proyek.`,
                    ),
                  ]
                : []),
            ]}
            confirmLabel={l('Restore backup', 'Pulihkan cadangan')}
            tone="solid"
            onConfirm={confirmRestoreBackup}
            onCancel={() => setPendingRestore(null)}
          />
        )}

        {conflict && <ConflictModal conflict={conflict} onResolve={resolveConflict} />}

        {showPlanImport && (
          <PlanImportModal
            today={today}
            user={user}
            lastImportRecord={activeLastImport}
            onClose={() => setShowPlanImport(false)}
            onOpenSettings={() => {
              setShowPlanImport(false);
              setModal('settings');
            }}
            onApproveImport={handleApprovePlanImport}
            onUndoLastImport={handleUndoPlanImport}
          />
        )}
      </Suspense>

      {(() => {
        const assessedGoal = goalAssessment ? data.goals.find(item => item.id === goalAssessment.goalId) : undefined;
        if (!goalAssessment || !assessedGoal) return null;
        return (
          <GoalFeasibilityModal
            goal={assessedGoal}
            assessment={goalAssessment}
            onClose={() => setGoalAssessment(null)}
          onEditGoal={() => {
            const goalId = goalAssessment.goalId;
            setGoalAssessment(null);
            openModal('goal', goalId);
          }}
          onCreatePlan={(includeHabits) => {
            const goal = data.goals.find(item => item.id === goalAssessment.goalId);
            if (!goal) {
              setGoalAssessment(null);
              notify(l('Goal was not found. Reopen it to reassess.', 'Tujuan tidak ditemukan. Buka kembali untuk menilai ulang.'));
              return;
            }
            const blueprint = buildGoalPlanBlueprint(goal, goalAssessment);
            if (!includeHabits) blueprint.habits = [];
            const records = createGoalPlanRecords(goal, blueprint, {
              now: new Date(),
              today,
              projectStatus: activeProjects.length < MAX_ACTIVE_PROJECTS ? 'active' : 'planned',
              id: uid,
            });
            updateData(current => ({
              ...current,
              projects: [...current.projects, records.project],
              tasks: [...current.tasks, ...records.tasks],
              habits: [...current.habits, ...records.habits],
            }));
            setGoalAssessment(null);
            setView('projects');
            notify(l(
              `Plan created: 1 project, ${records.tasks.length} tasks, ${records.habits.length} habits`,
              `Rencana dibuat: 1 proyek, ${records.tasks.length} tugas, ${records.habits.length} kebiasaan`,
            ));
          }}
          />
        );
      })()}
      <Suspense fallback={null}>
        {wizardOpen && (
          <OnboardingWizard
            data={data}
            today={today}
            initialStage={wizardStage}
            onUpdateData={updateData}
            onSaveAndExit={() => {
              setWizardOpen(false);
              notify(l('Onboarding progress saved. Resume anytime in Settings.', 'Progres panduan disimpan. Lanjutkan kapan saja di Pengaturan.'));
            }}
            onFinish={({ startTour }) => {
              setWizardOpen(false);
              setView('today');
              writeOnboardingDismissed(onboardingScope, true);
              setOnboardingDismissed(true);
              setOnboardingPinned(false);
              if (startTour) {
                setTourOpen(true);
              } else {
                notify(l('Welcome to InPursuit', 'Selamat datang di InPursuit'));
              }
            }}
          />
        )}
        {tourOpen && (
          <ProductTour
            onNavigateView={targetView => setView(targetView)}
            onComplete={() => {
              const now = new Date().toISOString().slice(0, 40);
              updateData(current => ({
                ...current,
                onboarding: {
                  ...(current.onboarding ?? createDefaultOnboardingState({ startedAt: now, status: 'completed' })),
                  tourCompleted: true,
                  tourSkipped: false,
                  updatedAt: now,
                },
              }));
              setTourOpen(false);
              setView('today');
              notify(l('Tour complete. Restart anytime in Settings.', 'Tur selesai. Mulai ulang kapan saja di Pengaturan.'));
            }}
            onSkip={() => {
              const now = new Date().toISOString().slice(0, 40);
              updateData(current => ({
                ...current,
                onboarding: {
                  ...(current.onboarding ?? createDefaultOnboardingState({ startedAt: now, status: 'skipped' })),
                  tourSkipped: true,
                  updatedAt: now,
                },
              }));
              setTourOpen(false);
            }}
          />
        )}
      </Suspense>

      {toast && <div className="toast" role="status"><CheckCircle2 size={16} />{toast}</div>}
      {storageNotice && <div className="storage-warning" role="status">{storageNotice}</div>}
    </div>
  );
}
