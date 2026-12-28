import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../context/LanguageContext';
import { createId } from '../services/appStore';
import {
  CURATED_LIFE_AREA_SUGGESTIONS,
  createDefaultOnboardingState,
  createDefaultReviewSchedule,
  findLifeAreaByName,
  TOTAL_ONBOARDING_STAGES,
} from '../services/onboardingUtils';
import type {
  AppData,
  Goal,
  Habit,
  IdentityProfile,
  LifeArea,
  OnboardingState,
  Priority,
  Project,
  ReviewSchedule,
  Task,
  WeekdayKey,
} from '../types';
import { MAX_ACTIVE_PROJECTS } from '../utils/projectLimits';
import { Check, ChevronLeft, ChevronRight, Plus, Trash2, X } from './Icon';
import { EnergyFibresBackdrop } from './EnergyFibresBackdrop';
import { ParticleBrain } from './ParticleBrain';
import { Button, cx } from './ui';
import './onboarding.css';

export interface OnboardingWizardProps {
  data: AppData;
  today: string;
  initialStage?: number;
  onUpdateData: (updater: (current: AppData) => AppData) => void;
  onFinish: (options: { startTour: boolean }) => void;
  onSaveAndExit: () => void;
}

const WEEKDAYS: { id: WeekdayKey; en: string; idLabel: string }[] = [
  { id: 'mon', en: 'Monday', idLabel: 'Senin' },
  { id: 'tue', en: 'Tuesday', idLabel: 'Selasa' },
  { id: 'wed', en: 'Wednesday', idLabel: 'Rabu' },
  { id: 'thu', en: 'Thursday', idLabel: 'Kamis' },
  { id: 'fri', en: 'Friday', idLabel: 'Jumat' },
  { id: 'sat', en: 'Saturday', idLabel: 'Sabtu' },
  { id: 'sun', en: 'Sunday', idLabel: 'Minggu' },
];

type BackdropKind = 'particles' | 'fibres';
type BackdropMode = 'vision' | 'execution' | 'mind';

const STAGE_META = [
  { num: 1, en: 'Identity', id: 'Identitas', backdrop: 'particles' as BackdropKind, mode: 'mind' as BackdropMode },
  { num: 2, en: 'Life Areas', id: 'Area Hidup', backdrop: 'fibres' as BackdropKind, mode: 'execution' as BackdropMode },
  { num: 3, en: 'Vision', id: 'Visi', backdrop: 'particles' as BackdropKind, mode: 'vision' as BackdropMode },
  { num: 4, en: 'Goals', id: 'Tujuan', backdrop: 'fibres' as BackdropKind, mode: 'vision' as BackdropMode },
  { num: 5, en: 'Projects', id: 'Proyek', backdrop: 'particles' as BackdropKind, mode: 'execution' as BackdropMode },
  { num: 6, en: 'Rhythm', id: 'Ritme', backdrop: 'fibres' as BackdropKind, mode: 'mind' as BackdropMode },
] as const;

export function OnboardingWizard({
  data,
  today,
  initialStage,
  onUpdateData,
  onFinish,
  onSaveAndExit,
}: OnboardingWizardProps) {
  const { language, l } = useLanguage();

  const [stage, setStage] = useState<number>(() => {
    const candidate = initialStage ?? data.onboarding?.currentStage ?? 1;
    return Math.max(1, Math.min(TOTAL_ONBOARDING_STAGES, candidate));
  });

  // Stage 1 — Identity & Principles
  const [preferredName, setPreferredName] = useState(data.identity?.preferredName ?? '');
  const [description, setDescription] = useState(data.identity?.description ?? '');
  const [becoming, setBecoming] = useState(data.identity?.becoming ?? '');
  const [coreValues, setCoreValues] = useState<string[]>(data.identity?.coreValues ?? []);
  const [valueInput, setValueInput] = useState('');
  const [principleInput, setPrincipleInput] = useState('');

  // Stage 2 — Life Areas
  const [newAreaName, setNewAreaName] = useState('');
  const [newAreaDesc, setNewAreaDesc] = useState('');
  const [editingAreaId, setEditingAreaId] = useState<string | null>(null);
  const [editAreaName, setEditAreaName] = useState('');
  const [editAreaDesc, setEditAreaDesc] = useState('');

  // Stage 3 — Vision
  const [visionStatement, setVisionStatement] = useState(data.ultimateGoal?.statement ?? '');
  const [visionPillars, setVisionPillars] = useState<string[]>(data.ultimateGoal?.pillars ?? []);
  const [pillarInput, setPillarInput] = useState('');
  const [aspirations, setAspirations] = useState(data.identity?.aspirations ?? '');
  const [successDefinition, setSuccessDefinition] = useState(data.identity?.successDefinition ?? '');

  // Stage 4 — Goals
  const [goalTitle, setGoalTitle] = useState('');
  const [goalOutcome, setGoalOutcome] = useState('');
  const [goalAreaId, setGoalAreaId] = useState<string>(data.lifeAreas[0]?.id ?? '');
  const [goalTargetDate, setGoalTargetDate] = useState('');
  const [goalPriority, setGoalPriority] = useState<Priority>('high');

  // Stage 5 — Projects
  const [projectTitle, setProjectTitle] = useState('');
  const [projectGoalId, setProjectGoalId] = useState<string>(data.goals[0]?.id ?? '');
  const [projectMilestone, setProjectMilestone] = useState('');
  const [projectDueDate, setProjectDueDate] = useState('');
  const [projectFirstTask, setProjectFirstTask] = useState('');

  // Stage 6 — Daily Rhythm
  const [habitName, setHabitName] = useState('');
  const [habitFrequency, setHabitFrequency] = useState<Habit['frequency']>('daily');
  const [habitMinimum, setHabitMinimum] = useState('');
  const [reviewSchedule, setReviewSchedule] = useState<ReviewSchedule>(
    data.reviewSchedule ?? createDefaultReviewSchedule(),
  );
  const [launchTourAfter, setLaunchTourAfter] = useState(true);

  useEffect(() => {
    if (!goalAreaId && data.lifeAreas.length > 0) {
      setGoalAreaId(data.lifeAreas[0].id);
    }
  }, [data.lifeAreas, goalAreaId]);

  useEffect(() => {
    if (!projectGoalId && data.goals.length > 0) {
      setProjectGoalId(data.goals[0].id);
    }
  }, [data.goals, projectGoalId]);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  const mergeOnboarding = (
    current: AppData,
    patch: Partial<OnboardingState>,
    markCompletedStage?: number,
    markSkippedStage?: number,
  ): OnboardingState => {
    const now = new Date().toISOString().slice(0, 40);
    const base = current.onboarding ?? createDefaultOnboardingState({ startedAt: now });
    const completed = new Set(base.completedStages);
    const skipped = new Set(base.skippedStages);
    if (markCompletedStage !== undefined) {
      completed.add(markCompletedStage);
      skipped.delete(markCompletedStage);
    }
    if (markSkippedStage !== undefined) {
      skipped.add(markSkippedStage);
      completed.delete(markSkippedStage);
    }
    return {
      ...base,
      ...patch,
      completedStages: [...completed].sort((a, b) => a - b),
      skippedStages: [...skipped].sort((a, b) => a - b),
      startedAt: base.startedAt ?? now,
      updatedAt: now,
    };
  };

  const buildIdentityPatch = (current: AppData): IdentityProfile | undefined => {
    const now = new Date().toISOString().slice(0, 40);
    const next: IdentityProfile = {
      preferredName: preferredName.trim(),
      description: description.trim(),
      coreValues: [...new Set(coreValues.map(v => v.trim()).filter(Boolean))].slice(0, 12),
      becoming: becoming.trim(),
      aspirations: aspirations.trim(),
      successDefinition: successDefinition.trim(),
      updatedAt: now,
    };
    const hasAny =
      next.preferredName ||
      next.description ||
      next.coreValues.length > 0 ||
      next.becoming ||
      next.aspirations ||
      next.successDefinition;
    return hasAny ? next : current.identity;
  };

  const saveCurrentStageData = (
    targetStage: number,
    options: { skip?: boolean; complete?: boolean; nextStage?: number } = {},
  ) => {
    const now = new Date().toISOString().slice(0, 40);
    onUpdateData(current => {
      let next: AppData = { ...current };

      if (!options.skip && (targetStage === 1 || targetStage === 3)) {
        const identity = buildIdentityPatch(current);
        if (identity) next.identity = identity;
      }

      if (!options.skip && targetStage === 3) {
        const cleanStatement = visionStatement.trim();
        const cleanPillars = [...new Set(visionPillars.map(p => p.trim()).filter(Boolean))].slice(0, 6);
        if (cleanStatement || cleanPillars.length > 0) {
          next.ultimateGoal = { statement: cleanStatement, pillars: cleanPillars, updatedAt: now };
        }
      }

      if (!options.skip && targetStage === 6) {
        next.reviewSchedule = { ...reviewSchedule };
      }

      const stagePatch: Partial<OnboardingState> = options.complete
        ? {
            status: 'completed',
            currentStage: TOTAL_ONBOARDING_STAGES,
            completedAt: now,
          }
        : {
            status: 'in_progress',
            currentStage: options.nextStage ?? targetStage,
          };

      next.onboarding = mergeOnboarding(
        current,
        stagePatch,
        !options.skip ? targetStage : undefined,
        options.skip ? targetStage : undefined,
      );
      return next;
    });
  };

  const handleJumpStage = (dest: number) => {
    if (dest === stage) return;
    saveCurrentStageData(stage, { nextStage: dest });
    setStage(dest);
  };

  const handleBack = () => {
    if (stage <= 1) return;
    const prev = stage - 1;
    saveCurrentStageData(stage, { nextStage: prev });
    setStage(prev);
  };

  const handleSkipStage = () => {
    if (stage >= TOTAL_ONBOARDING_STAGES) {
      saveCurrentStageData(stage, { skip: true, complete: true });
      onFinish({ startTour: launchTourAfter });
      return;
    }
    const next = stage + 1;
    saveCurrentStageData(stage, { skip: true, nextStage: next });
    setStage(next);
  };

  const handleContinue = () => {
    if (stage >= TOTAL_ONBOARDING_STAGES) {
      saveCurrentStageData(stage, { complete: true });
      onFinish({ startTour: launchTourAfter });
      return;
    }
    const next = stage + 1;
    saveCurrentStageData(stage, { nextStage: next });
    setStage(next);
  };

  const handleSaveAndExitClick = () => {
    saveCurrentStageData(stage, { nextStage: stage });
    onSaveAndExit();
  };

  // Stage 1 helpers
  const addCoreValue = () => {
    const clean = valueInput.trim().slice(0, 48);
    if (!clean) return;
    if (!coreValues.some(v => v.toLocaleLowerCase() === clean.toLocaleLowerCase())) {
      setCoreValues(prev => [...prev, clean].slice(0, 12));
    }
    setValueInput('');
  };

  const addPrinciple = () => {
    const clean = principleInput.trim().slice(0, 160);
    if (!clean) return;
    const now = new Date().toISOString().slice(0, 40);
    onUpdateData(current => {
      const os = current.personalOS ?? {
        principles: [],
        decisions: [],
        claims: [],
        reflections: [],
        capacity: { dailyMinutes: 360, focusMinutes: 90, taskEstimates: {} },
      };
      if (os.principles.some(p => p.title.toLocaleLowerCase() === clean.toLocaleLowerCase() || p.statement.toLocaleLowerCase() === clean.toLocaleLowerCase())) {
        return current;
      }
      return {
        ...current,
        personalOS: {
          ...os,
          principles: [
            ...os.principles,
            {
              id: createId(),
              title: clean.slice(0, 160),
              statement: clean,
              reason: '',
              behaviors: '',
              contradictions: '',
              createdAt: now,
              updatedAt: now,
            },
          ],
        },
      };
    });
    setPrincipleInput('');
  };

  const removePrinciple = (id: string) => {
    onUpdateData(current => {
      if (!current.personalOS) return current;
      return {
        ...current,
        personalOS: {
          ...current.personalOS,
          principles: current.personalOS.principles.filter(p => p.id !== id),
        },
      };
    });
  };

  // Stage 2 helpers
  const toggleSuggestedArea = (name: string, desc: string) => {
    onUpdateData(current => {
      const existing = findLifeAreaByName(current, name);
      if (existing) {
        return {
          ...current,
          lifeAreas: current.lifeAreas.filter(a => a.id !== existing.id),
        };
      }
      if (current.lifeAreas.length >= 50) return current;
      const area: LifeArea = {
        id: createId(),
        name,
        description: desc,
        createdAt: new Date().toISOString().slice(0, 40),
      };
      return { ...current, lifeAreas: [...current.lifeAreas, area] };
    });
  };

  const addCustomArea = () => {
    const clean = newAreaName.trim().slice(0, 160);
    if (!clean) return;
    onUpdateData(current => {
      if (findLifeAreaByName(current, clean) || current.lifeAreas.length >= 50) return current;
      const area: LifeArea = {
        id: createId(),
        name: clean,
        description: newAreaDesc.trim().slice(0, 1000),
        createdAt: new Date().toISOString().slice(0, 40),
      };
      return { ...current, lifeAreas: [...current.lifeAreas, area] };
    });
    setNewAreaName('');
    setNewAreaDesc('');
  };

  const saveEditArea = (areaId: string) => {
    const clean = editAreaName.trim().slice(0, 160);
    if (!clean) return;
    onUpdateData(current => ({
      ...current,
      lifeAreas: current.lifeAreas.map(a =>
        a.id === areaId ? { ...a, name: clean, description: editAreaDesc.trim().slice(0, 1000) } : a,
      ),
    }));
    setEditingAreaId(null);
  };

  const removeArea = (areaId: string) => {
    onUpdateData(current => ({
      ...current,
      lifeAreas: current.lifeAreas.filter(a => a.id !== areaId),
      goals: current.goals.map(g => (g.lifeAreaId === areaId ? { ...g, lifeAreaId: null } : g)),
    }));
  };

  // Stage 3 helpers
  const addVisionPillar = () => {
    const clean = pillarInput.trim().slice(0, 40);
    if (!clean || visionPillars.length >= 6) return;
    if (!visionPillars.some(p => p.toLocaleLowerCase() === clean.toLocaleLowerCase())) {
      setVisionPillars(prev => [...prev, clean].slice(0, 6));
    }
    setPillarInput('');
  };

  // Stage 4 helpers
  const addGoal = () => {
    const clean = goalTitle.trim().slice(0, 240);
    if (!clean) return;
    const now = new Date().toISOString().slice(0, 40);
    onUpdateData(current => {
      if (current.goals.some(g => g.title.trim().toLocaleLowerCase() === clean.toLocaleLowerCase())) {
        return current;
      }
      const created: Goal = {
        id: createId(),
        lifeAreaId: goalAreaId || null,
        title: clean,
        outcome: goalOutcome.trim().slice(0, 2000),
        targetDate: goalTargetDate,
        priority: goalPriority,
        status: 'active',
        createdAt: now,
      };
      return { ...current, goals: [...current.goals, created] };
    });
    setGoalTitle('');
    setGoalOutcome('');
    setGoalTargetDate('');
  };

  const removeGoal = (id: string) => {
    onUpdateData(current => ({
      ...current,
      goals: current.goals.filter(g => g.id !== id),
      projects: current.projects.map(p => (p.goalId === id ? { ...p, goalId: null } : p)),
    }));
  };

  // Stage 5 helpers
  const addProject = () => {
    const clean = projectTitle.trim().slice(0, 240);
    if (!clean) return;
    const now = new Date().toISOString().slice(0, 40);
    onUpdateData(current => {
      if (current.projects.some(p => p.title.trim().toLocaleLowerCase() === clean.toLocaleLowerCase())) {
        return current;
      }
      const activeCount = current.projects.filter(p => p.status === 'active').length;
      const projectId = createId();
      const createdProject: Project = {
        id: projectId,
        goalId: projectGoalId || null,
        title: clean,
        description: '',
        exitCondition: projectMilestone.trim().slice(0, 1000) || undefined,
        dueDate: projectDueDate,
        status: activeCount < MAX_ACTIVE_PROJECTS ? 'active' : 'planned',
        createdAt: now,
      };
      const nextTasks: Task[] = [...current.tasks];
      const firstTaskTitle = projectFirstTask.trim().slice(0, 240);
      if (firstTaskTitle) {
        nextTasks.push({
          id: createId(),
          projectId,
          title: firstTaskTitle,
          dueDate: today,
          priority: 'high',
          status: 'todo',
          createdAt: now,
          completedAt: null,
        });
      }
      return {
        ...current,
        projects: [...current.projects, createdProject],
        tasks: nextTasks,
      };
    });
    setProjectTitle('');
    setProjectMilestone('');
    setProjectDueDate('');
    setProjectFirstTask('');
  };

  const removeProject = (id: string) => {
    onUpdateData(current => ({
      ...current,
      projects: current.projects.filter(p => p.id !== id),
      tasks: current.tasks.map(t => (t.projectId === id ? { ...t, projectId: null } : t)),
    }));
  };

  // Stage 6 helpers
  const addHabit = () => {
    const clean = habitName.trim().slice(0, 160);
    if (!clean) return;
    const now = new Date().toISOString().slice(0, 40);
    onUpdateData(current => {
      if (current.habits.some(h => h.name.trim().toLocaleLowerCase() === clean.toLocaleLowerCase())) {
        return current;
      }
      const created: Habit = {
        id: createId(),
        name: clean,
        frequency: habitFrequency,
        active: true,
        minimumVersion: habitMinimum.trim().slice(0, 400) || undefined,
        createdAt: now,
      };
      return { ...current, habits: [...current.habits, created] };
    });
    setHabitName('');
    setHabitMinimum('');
  };

  const removeHabit = (id: string) => {
    onUpdateData(current => ({
      ...current,
      habits: current.habits.filter(h => h.id !== id),
    }));
  };

  const [webglFailed, setWebglFailed] = useState(false);
  const handleFigureError = useCallback(() => {
    // Softly keep particle cloud/brain/rings running if figure video fails to load
  }, []);
  const handleWebGLUnavailable = useCallback(() => {
    setWebglFailed(true);
  }, []);

  const completedSet = new Set(data.onboarding?.completedStages ?? []);
  const skippedSet = new Set(data.onboarding?.skippedStages ?? []);
  const principles = data.personalOS?.principles ?? [];
  const activeStageMeta = STAGE_META.find(m => m.num === stage) ?? STAGE_META[0];
  const stageMode: BackdropMode = activeStageMeta.mode;
  const showFibres = activeStageMeta.backdrop === 'fibres' || webglFailed;
  const showParticles = !webglFailed && activeStageMeta.backdrop === 'particles';

  const content = (
    <div className="ob-overlay" role="dialog" aria-modal="true" aria-label={l('InPursuit Onboarding', 'Panduan Awal InPursuit')}>
      <div className="ob-backdrop" aria-hidden="true" data-ob-backdrop={showFibres ? 'fibres' : stageMode}>
        <EnergyFibresBackdrop
          variant="hero"
          theme="dark"
          exposure="soft"
          formation={stageMode}
          paused={!showFibres}
          className={cx('ob-backdrop-fibres', showFibres && 'is-active')}
        />
        {!webglFailed && (
          <div className={cx('ob-backdrop-particles', showParticles && 'is-active')}>
            <ParticleBrain
              theme="dark"
              mode={stageMode}
              interactive={false}
              paused={!showParticles}
              onFigureError={handleFigureError}
              onWebGLUnavailable={handleWebGLUnavailable}
            />
          </div>
        )}
        <div className="ob-backdrop-scrim" />
      </div>

      <header className="ob-header">
        <div className="ob-brand">
          <img className="ob-brand-mark" src="/inpursuit-mark.svg" alt="" />
          <img className="ob-brand-wordmark" src="/inpursuit-wordmark.svg" alt="InPursuit" />
          <span className="ob-brand-divider" aria-hidden="true" />
          <div className="ob-brand-meta">
            <span>{l('Self-reflection', 'Refleksi diri')}</span>
          </div>
        </div>
        <div className="ob-header-actions">
          <span className="ob-step-counter" aria-live="polite">
            {String(stage).padStart(2, '0')} / {String(TOTAL_ONBOARDING_STAGES).padStart(2, '0')}
          </span>
          <button type="button" className="ob-exit-btn" onClick={handleSaveAndExitClick}>
            {l('Save & exit', 'Simpan & keluar')}
          </button>
        </div>
      </header>

      <nav className="ob-rail" aria-label={l('Onboarding stages', 'Tahapan panduan awal')}>
        {STAGE_META.map(meta => {
          const isActive = stage === meta.num;
          const isDone = completedSet.has(meta.num);
          const isSkipped = skippedSet.has(meta.num) && !isDone;
          return (
            <button
              key={meta.num}
              type="button"
              className={cx('ob-rail-step', isActive && 'is-active', isDone && 'is-done', isSkipped && 'is-skipped')}
              aria-current={isActive ? 'step' : undefined}
              onClick={() => handleJumpStage(meta.num)}
            >
              <span className="ob-rail-label">
                <span className="ob-rail-index">{String(meta.num).padStart(2, '0')}</span>
                <span className="ob-rail-text">{language === 'id' ? meta.id : meta.en}</span>
              </span>
              <span className="ob-rail-bar" aria-hidden="true" />
            </button>
          );
        })}
      </nav>

      <div className="ob-body">
        {stage === 1 && (
          <section className="ob-stage" key="stage-1">
            <div className="ob-stage-head">
              <div className="ob-eyebrow">{l('stage 01 · identity', 'tahap 01 · identitas')}</div>
              <h1 className="ob-title">{l('Who is operating this system?', 'Siapa yang menjalankan sistem ini?')}</h1>
              <p className="ob-lede">
                {l(
                  'Every field is optional. Start with whatever is clear right now—you can refine your identity anytime inside System.',
                  'Semua kolom bersifat opsional. Mulailah dari apa yang sudah jelas sekarang—Anda dapat memperbaruinya kapan saja di menu Sistem.',
                )}
              </p>
            </div>

            <div className="ob-form-grid">
              <div className="ob-field">
                <label htmlFor="ob-name">{l('Preferred name', 'Nama panggilan')}</label>
                <input
                  id="ob-name"
                  className="ob-input"
                  maxLength={80}
                  placeholder={l('How should InPursuit address you?', 'Bagaimana Anda ingin disapa?')}
                  value={preferredName}
                  onChange={e => setPreferredName(e.target.value)}
                />
              </div>

              <div className="ob-field">
                <label htmlFor="ob-becoming">{l('Who you want to become', 'Pribadi yang ingin dibangun')}</label>
                <input
                  id="ob-becoming"
                  className="ob-input"
                  maxLength={1000}
                  placeholder={l('e.g., A calm, reliable builder who ships weekly', 'mis., Pribadi tenang dan konsisten yang merilis karya tiap minggu')}
                  value={becoming}
                  onChange={e => setBecoming(e.target.value)}
                />
              </div>

              <div className="ob-field span-2">
                <label htmlFor="ob-desc">{l('Personal description', 'Deskripsi pribadi')}</label>
                <textarea
                  id="ob-desc"
                  className="ob-textarea"
                  maxLength={1000}
                  placeholder={l('A short snapshot of where you are and what matters right now.', 'Gambaran singkat tentang posisi Anda dan hal terpenting saat ini.')}
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                />
              </div>

              <div className="ob-field span-2">
                <label htmlFor="ob-value-input">{l('Core values', 'Nilai inti')}</label>
                <div className="ob-inline-add">
                  <input
                    id="ob-value-input"
                    className="ob-input"
                    maxLength={48}
                    placeholder={l('Add a value (e.g., Integrity, Clarity, Craft)', 'Tambahkan nilai (mis., Integritas, Kejelasan, Ketelitian)')}
                    value={valueInput}
                    onChange={e => setValueInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCoreValue();
                      }
                    }}
                  />
                  <Button variant="outline" onClick={addCoreValue}><Plus size={14} /> {l('Add', 'Tambah')}</Button>
                </div>
                {coreValues.length > 0 && (
                  <div className="ob-chips">
                    {coreValues.map(val => (
                      <span key={val} className="ob-chip is-selected">
                        {val}
                        <button
                          type="button"
                          className="ob-chip-remove"
                          aria-label={l(`Remove value ${val}`, `Hapus nilai ${val}`)}
                          onClick={() => setCoreValues(prev => prev.filter(v => v !== val))}
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="ob-field span-2">
                <label htmlFor="ob-principle-input">{l('Personal principles (saved to System)', 'Prinsip pribadi (tersimpan di Sistem)')}</label>
                <div className="ob-inline-add">
                  <input
                    id="ob-principle-input"
                    className="ob-input"
                    maxLength={160}
                    placeholder={l('e.g., Protect deep work before opening messages', 'mis., Lindungi fokus mendalam sebelum membuka pesan')}
                    value={principleInput}
                    onChange={e => setPrincipleInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addPrinciple();
                      }
                    }}
                  />
                  <Button variant="outline" onClick={addPrinciple}><Plus size={14} /> {l('Add', 'Tambah')}</Button>
                </div>
                {principles.length > 0 && (
                  <div className="ob-list-section">
                    <div className="ob-card-list">
                      {principles.map(p => (
                        <div key={p.id} className="ob-item-card">
                          <div className="ob-item-copy">
                            <strong>{p.title}</strong>
                          </div>
                          <button
                            type="button"
                            className="ob-mini-btn danger"
                            aria-label={l(`Remove principle ${p.title}`, `Hapus prinsip ${p.title}`)}
                            onClick={() => removePrinciple(p.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        {stage === 2 && (
          <section className="ob-stage" key="stage-2">
            <div className="ob-stage-head">
              <div className="ob-eyebrow">{l('stage 02 · life architecture', 'tahap 02 · arsitektur hidup')}</div>
              <h1 className="ob-title">{l('Design the pillars of your life', 'Rancang pilar-pilar hidup Anda')}</h1>
              <p className="ob-lede">
                {l(
                  'Life areas are the permanent domains you maintain—like Health, Career, or Creativity. They keep goals balanced so progress in one area never quietly erases another.',
                  'Area hidup adalah domain permanen yang Anda jaga—seperti Kesehatan, Karier, atau Kreativitas. Ini menjaga keseimbangan agar progres di satu area tidak mengorbankan area lainnya.',
                )}
              </p>
            </div>

            <div className="ob-field">
              <span className="ob-label">{l('Quick select common life areas', 'Pilih cepat area hidup umum')}</span>
              <div className="ob-chips">
                {CURATED_LIFE_AREA_SUGGESTIONS.map(s => {
                  const displayName = language === 'id' ? s.nameId : s.name;
                  const displayDesc = language === 'id' ? s.descriptionId : s.description;
                  const selected = Boolean(findLifeAreaByName(data, displayName) || findLifeAreaByName(data, s.name));
                  return (
                    <button
                      key={s.name}
                      type="button"
                      className={cx('ob-chip', selected && 'is-selected')}
                      aria-pressed={selected}
                      onClick={() => toggleSuggestedArea(displayName, displayDesc)}
                    >
                      {selected && <Check size={12} />}
                      {displayName}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ob-add-panel">
              <span className="ob-label">{l('Add a custom life area', 'Tambah area hidup khusus')}</span>
              <div className="ob-form-grid">
                <div className="ob-field">
                  <input
                    className="ob-input"
                    maxLength={160}
                    placeholder={l('Area name (e.g., Family)', 'Nama area (mis., Keluarga)')}
                    value={newAreaName}
                    onChange={e => setNewAreaName(e.target.value)}
                  />
                </div>
                <div className="ob-field">
                  <input
                    className="ob-input"
                    maxLength={1000}
                    placeholder={l('Short description (optional)', 'Deskripsi singkat (opsional)')}
                    value={newAreaDesc}
                    onChange={e => setNewAreaDesc(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <Button variant="outline" onClick={addCustomArea} disabled={!newAreaName.trim()}>
                  <Plus size={14} /> {l('Add life area', 'Tambah area hidup')}
                </Button>
              </div>
            </div>

            {data.lifeAreas.length > 0 && (
              <div className="ob-list-section">
                <div className="ob-list-head">
                  <span className="ob-label">{l('Selected life areas', 'Area hidup terpilih')}</span>
                  <span className="count-pill">{data.lifeAreas.length}</span>
                </div>
                <div className="ob-card-list">
                  {data.lifeAreas.map(area => (
                  <div key={area.id} className="ob-item-card">
                    {editingAreaId === area.id ? (
                      <div className="ob-item-copy" style={{ gap: 8 }}>
                        <input
                          className="ob-input"
                          value={editAreaName}
                          onChange={e => setEditAreaName(e.target.value)}
                          aria-label={l('Edit area name', 'Ubah nama area')}
                        />
                        <input
                          className="ob-input"
                          value={editAreaDesc}
                          placeholder={l('Description', 'Deskripsi')}
                          onChange={e => setEditAreaDesc(e.target.value)}
                        />
                        <div className="ob-item-actions">
                          <Button variant="solid" onClick={() => saveEditArea(area.id)}>{l('Save', 'Simpan')}</Button>
                          <Button variant="outline" onClick={() => setEditingAreaId(null)}>{l('Cancel', 'Batal')}</Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="ob-item-copy">
                          <strong>{area.name}</strong>
                          {area.description && <span>{area.description}</span>}
                        </div>
                        <div className="ob-item-actions">
                          <button
                            type="button"
                            className="ob-mini-btn"
                            onClick={() => {
                              setEditingAreaId(area.id);
                              setEditAreaName(area.name);
                              setEditAreaDesc(area.description);
                            }}
                          >
                            {l('Edit', 'Ubah')}
                          </button>
                          <button
                            type="button"
                            className="ob-mini-btn danger"
                            aria-label={l(`Remove ${area.name}`, `Hapus ${area.name}`)}
                            onClick={() => removeArea(area.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))}
                </div>
              </div>
            )}
          </section>
        )}

        {stage === 3 && (
          <section className="ob-stage" key="stage-3">
            <div className="ob-stage-head">
              <div className="ob-eyebrow">{l('stage 03 · vision', 'tahap 03 · visi')}</div>
              <h1 className="ob-title">{l('Define your long-term horizon', 'Tetapkan arah jangka panjang Anda')}</h1>
              <p className="ob-lede">
                {l(
                  'Your Ultimate Goal anchors the Summit hero and Vision Board. Keep it clear, personal, and free of hype.',
                  'Tujuan Akhir Anda menjadi jangkar bagi tampilan Puncak dan Papan Visi. Buatlah jelas, pribadi, dan bermakna.',
                )}
              </p>
            </div>

            <div className="ob-form-grid">
              <div className="ob-field span-2">
                <label htmlFor="ob-vision">{l('Long-term life direction (Ultimate Goal)', 'Arah hidup jangka panjang (Tujuan Akhir)')}</label>
                <textarea
                  id="ob-vision"
                  className="ob-textarea ob-textarea-editorial"
                  maxLength={400}
                  placeholder={l('Describe the life your goals are building toward…', 'Gambarkan kehidupan yang ingin dibangun oleh tujuan-tujuan Anda…')}
                  value={visionStatement}
                  onChange={e => setVisionStatement(e.target.value)}
                />
              </div>

              <div className="ob-field span-2">
                <label htmlFor="ob-pillar-input">{l('Vision pillars (up to 6)', 'Pilar visi (maks 6)')}</label>
                <div className="ob-inline-add">
                  <input
                    id="ob-pillar-input"
                    className="ob-input"
                    maxLength={40}
                    placeholder={l('e.g., Freedom, Health, Mastery', 'mis., Kebebasan, Kesehatan, Penguasaan')}
                    value={pillarInput}
                    onChange={e => setPillarInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addVisionPillar();
                      }
                    }}
                  />
                  <Button variant="outline" onClick={addVisionPillar} disabled={visionPillars.length >= 6}>
                    <Plus size={14} /> {l('Add', 'Tambah')}
                  </Button>
                </div>
                {visionPillars.length > 0 && (
                  <div className="ob-chips">
                    {visionPillars.map(pillar => (
                      <span key={pillar} className="ob-chip is-selected">
                        {pillar}
                        <button
                          type="button"
                          className="ob-chip-remove"
                          aria-label={l(`Remove pillar ${pillar}`, `Hapus pilar ${pillar}`)}
                          onClick={() => setVisionPillars(prev => prev.filter(p => p !== pillar))}
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="ob-field">
                <label htmlFor="ob-aspirations">{l('Personal & professional aspirations', 'Aspirasi pribadi & profesional')}</label>
                <textarea
                  id="ob-aspirations"
                  className="ob-textarea"
                  maxLength={1500}
                  placeholder={l('What do you want to build, learn, or experience over the next 3–5 years?', 'Apa yang ingin Anda bangun, pelajari, atau alami dalam 3–5 tahun ke depan?')}
                  value={aspirations}
                  onChange={e => setAspirations(e.target.value)}
                />
              </div>

              <div className="ob-field">
                <label htmlFor="ob-success">{l('What success means to you', 'Arti sukses menurut Anda')}</label>
                <textarea
                  id="ob-success"
                  className="ob-textarea"
                  maxLength={1500}
                  placeholder={l('Define success on your own terms, not someone else’s.', 'Definisikan kesuksesan berdasarkan ukuran Anda sendiri.')}
                  value={successDefinition}
                  onChange={e => setSuccessDefinition(e.target.value)}
                />
              </div>
            </div>
          </section>
        )}

        {stage === 4 && (
          <section className="ob-stage" key="stage-4">
            <div className="ob-stage-head">
              <div className="ob-eyebrow">{l('stage 04 · goals', 'tahap 04 · tujuan')}</div>
              <h1 className="ob-title">{l('Set measurable outcomes', 'Tetapkan hasil yang terukur')}</h1>
              <p className="ob-lede">
                {l(
                  'A goal captures a result you can verify—not just a busy checklist. Add one or two real goals now, or skip and create them later.',
                  'Tujuan menangkap hasil yang dapat dibuktikan—bukan sekadar daftar kesibukan. Tambahkan satu atau dua tujuan nyata sekarang, atau lewati dulu.',
                )}
              </p>
            </div>

            <div className="ob-explainer">
              <div className="ob-explainer-col">
                <strong>{l('Outcome (Goal)', 'Hasil (Tujuan)')}</strong>
                <p>{l('“Run a 10K under 55 minutes by October.” Clear finish line you can measure.', '“Lari 10K di bawah 55 menit sebelum Oktober.” Garis akhir jelas dan terukur.')}</p>
              </div>
              <div className="ob-explainer-col muted">
                <strong>{l('Activity (Task / Habit)', 'Aktivitas (Tugas / Kebiasaan)')}</strong>
                <p>{l('“Run 3× per week.” Repeatable work that drives the outcome forward.', '“Lari 3× seminggu.” Langkah berulang yang mendorong hasil.')}</p>
              </div>
            </div>

            <div className="ob-add-panel">
              <div className="ob-form-grid">
                <div className="ob-field span-2">
                  <label htmlFor="ob-goal-title">{l('Goal title', 'Judul tujuan')}</label>
                  <input
                    id="ob-goal-title"
                    className="ob-input"
                    maxLength={240}
                    placeholder={l('e.g., Ship v1 of my personal project', 'mis., Rilis v1 proyek pribadi')}
                    value={goalTitle}
                    onChange={e => setGoalTitle(e.target.value)}
                  />
                </div>
                <div className="ob-field span-2">
                  <label htmlFor="ob-goal-outcome">{l('Measurable outcome', 'Hasil terukur')}</label>
                  <input
                    id="ob-goal-outcome"
                    className="ob-input"
                    maxLength={2000}
                    placeholder={l('How will you know this goal is achieved?', 'Bagaimana Anda tahu tujuan ini tercapai?')}
                    value={goalOutcome}
                    onChange={e => setGoalOutcome(e.target.value)}
                  />
                </div>
                <div className="ob-field">
                  <label htmlFor="ob-goal-area">{l('Life area', 'Area hidup')}</label>
                  <select id="ob-goal-area" className="ob-select" value={goalAreaId} onChange={e => setGoalAreaId(e.target.value)}>
                    <option value="">{l('Unassigned', 'Tanpa area')}</option>
                    {data.lifeAreas.map(area => (
                      <option key={area.id} value={area.id}>{area.name}</option>
                    ))}
                  </select>
                </div>
                <div className="ob-field">
                  <label htmlFor="ob-goal-date">{l('Target date', 'Tanggal target')}</label>
                  <input
                    id="ob-goal-date"
                    type="date"
                    className="ob-input"
                    value={goalTargetDate}
                    onChange={e => setGoalTargetDate(e.target.value)}
                  />
                </div>
                <div className="ob-field">
                  <label htmlFor="ob-goal-priority">{l('Priority', 'Prioritas')}</label>
                  <select
                    id="ob-goal-priority"
                    className="ob-select"
                    value={goalPriority}
                    onChange={e => setGoalPriority(e.target.value as Priority)}
                  >
                    <option value="high">{l('High priority', 'Prioritas tinggi')}</option>
                    <option value="medium">{l('Medium priority', 'Prioritas sedang')}</option>
                    <option value="low">{l('Low priority', 'Prioritas rendah')}</option>
                  </select>
                </div>
              </div>
              <div>
                <Button variant="solid" onClick={addGoal} disabled={!goalTitle.trim()}>
                  <Plus size={14} /> {l('Add goal', 'Tambah tujuan')}
                </Button>
              </div>
            </div>

            {data.goals.length > 0 && (
              <div className="ob-list-section">
                <div className="ob-list-head">
                  <span className="ob-label">{l('Your goals', 'Tujuan Anda')}</span>
                  <span className="count-pill">{data.goals.length}</span>
                </div>
                <div className="ob-card-list">
                  {data.goals.map(goal => {
                  const areaName = data.lifeAreas.find(a => a.id === goal.lifeAreaId)?.name;
                  return (
                    <div key={goal.id} className="ob-item-card">
                      <div className="ob-item-copy">
                        <strong>{goal.title}</strong>
                        {goal.outcome && <span>{goal.outcome}</span>}
                        <small className="ob-item-meta">
                          {[areaName, goal.priority, goal.targetDate].filter(Boolean).join(' · ') || l('Active goal', 'Tujuan aktif')}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="ob-mini-btn danger"
                        aria-label={l(`Remove goal ${goal.title}`, `Hapus tujuan ${goal.title}`)}
                        onClick={() => removeGoal(goal.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
                </div>
              </div>
            )}
          </section>
        )}

        {stage === 5 && (
          <section className="ob-stage" key="stage-5">
            <div className="ob-stage-head">
              <div className="ob-eyebrow">{l('stage 05 · projects', 'tahap 05 · proyek')}</div>
              <h1 className="ob-title">{l('Turn goals into active execution', 'Ubah tujuan menjadi eksekusi nyata')}</h1>
              <p className="ob-lede">
                {l(
                  `Projects bridge ambition and daily action. InPursuit limits active projects to ${MAX_ACTIVE_PROJECTS} so your energy stays concentrated on shipping real milestones.`,
                  `Proyek menjembatani ambisi dan aksi harian. InPursuit membatasi proyek aktif hingga ${MAX_ACTIVE_PROJECTS} agar energi Anda tetap fokus.`,
                )}
              </p>
            </div>

            <div className="ob-explainer ob-explainer-single">
              <div className="ob-explainer-col">
                <strong>{l('How it flows', 'Alur eksekusi')}</strong>
                <p>
                  {l(
                    'Goal (outcome) → Project (milestone) → Task (actionable next step) → Today Top-3.',
                    'Tujuan (hasil) → Proyek (tonggak) → Tugas (langkah nyata berikutnya) → 3 Prioritas Hari Ini.',
                  )}
                </p>
              </div>
            </div>

            <div className="ob-add-panel">
              <div className="ob-form-grid">
                <div className="ob-field">
                  <label htmlFor="ob-proj-title">{l('Project title', 'Judul proyek')}</label>
                  <input
                    id="ob-proj-title"
                    className="ob-input"
                    maxLength={240}
                    placeholder={l('e.g., Launch landing page milestone', 'mis., Rilis tonggak halaman utama')}
                    value={projectTitle}
                    onChange={e => setProjectTitle(e.target.value)}
                  />
                </div>
                <div className="ob-field">
                  <label htmlFor="ob-proj-goal">{l('Connected goal', 'Tujuan terkait')}</label>
                  <select id="ob-proj-goal" className="ob-select" value={projectGoalId} onChange={e => setProjectGoalId(e.target.value)}>
                    <option value="">{l('No linked goal', 'Tanpa tujuan terkait')}</option>
                    {data.goals.map(g => (
                      <option key={g.id} value={g.id}>{g.title}</option>
                    ))}
                  </select>
                </div>
                <div className="ob-field">
                  <label htmlFor="ob-proj-milestone">{l('Key milestone / done criteria', 'Tonggak utama / kriteria selesai')}</label>
                  <input
                    id="ob-proj-milestone"
                    className="ob-input"
                    maxLength={1000}
                    placeholder={l('What concrete output marks this done?', 'Hasil konkret apa yang menandakan selesai?')}
                    value={projectMilestone}
                    onChange={e => setProjectMilestone(e.target.value)}
                  />
                </div>
                <div className="ob-field">
                  <label htmlFor="ob-proj-due">{l('Target finish date', 'Tanggal target selesai')}</label>
                  <input
                    id="ob-proj-due"
                    type="date"
                    className="ob-input"
                    value={projectDueDate}
                    onChange={e => setProjectDueDate(e.target.value)}
                  />
                </div>
                <div className="ob-field span-2">
                  <label htmlFor="ob-proj-task">{l('First actionable next step (optional task)', 'Langkah nyata pertama (tugas opsional)')}</label>
                  <input
                    id="ob-proj-task"
                    className="ob-input"
                    maxLength={240}
                    placeholder={l('e.g., Draft outline in 25 minutes', 'mis., Tulis kerangka dalam 25 menit')}
                    value={projectFirstTask}
                    onChange={e => setProjectFirstTask(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <Button variant="solid" onClick={addProject} disabled={!projectTitle.trim()}>
                  <Plus size={14} /> {l('Add project', 'Tambah proyek')}
                </Button>
              </div>
            </div>

            {data.projects.length > 0 && (
              <div className="ob-list-section">
                <div className="ob-list-head">
                  <span className="ob-label">{l('Your projects', 'Proyek Anda')}</span>
                  <span className="count-pill">{data.projects.length}</span>
                </div>
                <div className="ob-card-list">
                  {data.projects.map(project => {
                  const goalName = data.goals.find(g => g.id === project.goalId)?.title;
                  return (
                    <div key={project.id} className="ob-item-card">
                      <div className="ob-item-copy">
                        <strong>{project.title}</strong>
                        {project.exitCondition && <span>{project.exitCondition}</span>}
                        <small className="ob-item-meta">
                          {[project.status, goalName, project.dueDate].filter(Boolean).join(' · ')}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="ob-mini-btn danger"
                        aria-label={l(`Remove project ${project.title}`, `Hapus proyek ${project.title}`)}
                        onClick={() => removeProject(project.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
                </div>
              </div>
            )}
          </section>
        )}

        {stage === 6 && (
          <section className="ob-stage" key="stage-6">
            <div className="ob-stage-head">
              <div className="ob-eyebrow">{l('stage 06 · daily rhythm', 'tahap 06 · ritme harian')}</div>
              <h1 className="ob-title">{l('Anchor your days & reviews', 'Jangkarkan hari & evaluasi Anda')}</h1>
              <p className="ob-lede">
                {l(
                  'Execution compounds when you pair small repeatable habits with an honest morning plan and evening reflection.',
                  'Eksekusi berlipat ganda saat kebiasaan kecil berulang dipadukan dengan rencana pagi dan refleksi malam yang jujur.',
                )}
              </p>
            </div>

            <div className="ob-explainer">
              <div className="ob-explainer-col">
                <strong>{l('Daily planning', 'Perencanaan harian')}</strong>
                <p>{l('Pick your Top-3 tasks each morning inside the Today focus queue so the day never drifts.', 'Pilih 3 prioritas utama setiap pagi di antrean fokus Hari Ini.')}</p>
              </div>
              <div className="ob-explainer-col">
                <strong>{l('Daily reflection', 'Refleksi harian')}</strong>
                <p>{l('Log wins, blockers, and energy in under 2 minutes inside Review to tighten tomorrow.', 'Catat pencapaian, hambatan, dan energi kurang dari 2 menit di Evaluasi.')}</p>
              </div>
            </div>

            <div className="ob-add-panel">
              <span className="ob-label">{l('Add a recurring habit', 'Tambah kebiasaan berulang')}</span>
              <div className="ob-form-grid">
                <div className="ob-field">
                  <input
                    className="ob-input"
                    maxLength={160}
                    placeholder={l('Habit name (e.g., Morning walk)', 'Nama kebiasaan (mis., Jalan pagi)')}
                    value={habitName}
                    onChange={e => setHabitName(e.target.value)}
                  />
                </div>
                <div className="ob-field">
                  <select
                    className="ob-select"
                    value={habitFrequency}
                    onChange={e => setHabitFrequency(e.target.value as Habit['frequency'])}
                    aria-label={l('Habit schedule', 'Jadwal kebiasaan')}
                  >
                    <option value="daily">{l('Every day', 'Setiap hari')}</option>
                    <option value="weekdays">{l('Weekdays', 'Hari kerja')}</option>
                    <option value="weekends">{l('Weekends', 'Akhir pekan')}</option>
                  </select>
                </div>
                <div className="ob-field span-2">
                  <input
                    className="ob-input"
                    maxLength={400}
                    placeholder={l('Rough-day minimum version (optional, e.g., 5 minutes)', 'Versi minimum hari berat (opsional, mis., 5 menit)')}
                    value={habitMinimum}
                    onChange={e => setHabitMinimum(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <Button variant="outline" onClick={addHabit} disabled={!habitName.trim()}>
                  <Plus size={14} /> {l('Add habit', 'Tambah kebiasaan')}
                </Button>
              </div>
            </div>

            {data.habits.length > 0 && (
              <div className="ob-list-section">
                <div className="ob-list-head">
                  <span className="ob-label">{l('Your habits', 'Kebiasaan Anda')}</span>
                  <span className="count-pill">{data.habits.length}</span>
                </div>
                <div className="ob-card-list">
                  {data.habits.map(habit => (
                    <div key={habit.id} className="ob-item-card">
                      <div className="ob-item-copy">
                        <strong>{habit.name}</strong>
                        <small className="ob-item-meta">
                          {[habit.frequency, habit.minimumVersion ? `min: ${habit.minimumVersion}` : ''].filter(Boolean).join(' · ')}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="ob-mini-btn danger"
                        aria-label={l(`Remove habit ${habit.name}`, `Hapus kebiasaan ${habit.name}`)}
                        onClick={() => removeHabit(habit.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="ob-schedule-section">
              <span className="ob-label">{l('Review rhythm', 'Jadwal evaluasi')}</span>
              <div className="ob-form-grid">
              <div className="ob-field">
                <label htmlFor="ob-plan-time">{l('Preferred daily planning time', 'Waktu rencana harian')}</label>
                <input
                  id="ob-plan-time"
                  type="time"
                  className="ob-input"
                  value={reviewSchedule.dailyPlanTime}
                  onChange={e => setReviewSchedule(prev => ({ ...prev, dailyPlanTime: e.target.value }))}
                />
              </div>
              <div className="ob-field">
                <label htmlFor="ob-review-time">{l('Preferred daily review time', 'Waktu evaluasi harian')}</label>
                <input
                  id="ob-review-time"
                  type="time"
                  className="ob-input"
                  value={reviewSchedule.dailyReviewTime}
                  onChange={e => setReviewSchedule(prev => ({ ...prev, dailyReviewTime: e.target.value }))}
                />
              </div>
              <div className="ob-field span-2">
                <label htmlFor="ob-weekly-day">{l('Weekly review day', 'Hari evaluasi mingguan')}</label>
                <select
                  id="ob-weekly-day"
                  className="ob-select"
                  value={reviewSchedule.weeklyReviewDay}
                  onChange={e => setReviewSchedule(prev => ({ ...prev, weeklyReviewDay: e.target.value as WeekdayKey }))}
                >
                  {WEEKDAYS.map(day => (
                    <option key={day.id} value={day.id}>{language === 'id' ? day.idLabel : day.en}</option>
                  ))}
                </select>
              </div>
              </div>
            </div>

            <label className="ob-tour-opt">
              <input
                type="checkbox"
                checked={launchTourAfter}
                onChange={e => setLaunchTourAfter(e.target.checked)}
              />
              <span>{l('Start the quick interactive product tour after entering InPursuit', 'Mulai tur interaktif aplikasi setelah masuk ke InPursuit')}</span>
            </label>
          </section>
        )}
      </div>

      <footer className="ob-footer">
        <div className="ob-footer-left">
          <Button variant="outline" disabled={stage <= 1} onClick={handleBack}>
            <ChevronLeft size={15} /> {l('Back', 'Kembali')}
          </Button>
          <p className="ob-note">{l('Progress saves automatically after every stage.', 'Progres tersimpan otomatis di setiap tahap.')}</p>
        </div>
        <div className="ob-footer-right">
          <button type="button" className="ob-quiet-btn" onClick={handleSkipStage}>
            {stage === TOTAL_ONBOARDING_STAGES ? l('Skip & finish', 'Lewati & selesai') : l('Skip stage', 'Lewati tahap')}
          </button>
          <Button variant="solid" onClick={handleContinue}>
            {stage === TOTAL_ONBOARDING_STAGES
              ? l('Enter InPursuit', 'Masuk ke InPursuit')
              : l('Save & continue', 'Simpan & lanjut')}
            {stage < TOTAL_ONBOARDING_STAGES && <ChevronRight size={15} />}
          </Button>
        </div>
      </footer>
    </div>
  );

  return createPortal(content, document.body);
}
