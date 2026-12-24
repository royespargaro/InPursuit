import { useState, type FormEvent } from 'react';
import { useLanguage } from '../context/LanguageContext';
import type { AppData, DailyReview, Goal, Habit, Priority, Project, Status, Task, WeekdayKey } from '../types';
import { createId, WORKSPACE_LIMITS } from '../services/appStore';
import { canActivateProject, MAX_ACTIVE_PROJECTS } from '../utils/projectLimits';
import { shiftDateKey } from '../utils/habitUtils';
import { Check } from './Icon';
import { Button, Field, Modal } from './ui';

interface EditorModalProps {
  kind: 'task' | 'goal' | 'project' | 'habit' | 'review';
  id: string | null;
  reviewDate: string;
  today: string;
  data: AppData;
  activeProjectCount: number;
  newTaskProjectId: string | null;
  onClose: () => void;
  onCreateLifeArea: (name: string) => string;
  onDeleteItem: (kind: 'task' | 'goal' | 'project' | 'habit', id: string, title: string) => void;
  onDeleteReview?: (date: string) => void;
  onSave: (kind: 'task' | 'goal' | 'project' | 'habit' | 'review', value: Task | Goal | Project | Habit | DailyReview) => void;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAYS: WeekdayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const WEEKDAY_LABELS_ID: Record<WeekdayKey, string> = {
  mon: 'Sen',
  tue: 'Sel',
  wed: 'Rab',
  thu: 'Kam',
  fri: 'Jum',
  sat: 'Sab',
  sun: 'Min',
};

export function EditorModal({
  kind,
  id,
  reviewDate,
  today,
  data,
  activeProjectCount,
  newTaskProjectId,
  onClose,
  onCreateLifeArea,
  onDeleteItem,
  onDeleteReview,
  onSave,
}: EditorModalProps) {
  const { l } = useLanguage();
  const existingTask = data.tasks.find(x => x.id === id);
  const existingGoal = data.goals.find(x => x.id === id);
  const existingProject = data.projects.find(x => x.id === id);
  const existingHabit = data.habits.find(x => x.id === id);

  const initialReviewDate = reviewDate && reviewDate <= today ? reviewDate : today;
  const [selectedReviewDate, setSelectedReviewDate] = useState(initialReviewDate);
  const existingReview = data.dailyReviews.find(x => x.date === selectedReviewDate);

  // Only new tasks default to today; new goals and projects have optional empty deadlines unless edited
  const initialDueDate =
    kind === 'task'
      ? (existingTask ? existingTask.dueDate : today)
      : kind === 'project'
        ? (existingProject ? existingProject.dueDate : '')
        : (existingGoal ? existingGoal.targetDate : '');

  const [title, setTitle] = useState(existingTask?.title ?? existingGoal?.title ?? existingProject?.title ?? existingHabit?.name ?? '');
  const [description, setDescription] = useState(existingProject?.description ?? existingGoal?.outcome ?? '');
  const [successCriteriaText, setSuccessCriteriaText] = useState(existingGoal?.successCriteria?.map(item => item.text).join('\n') ?? '');
  const [dueDate, setDueDate] = useState(initialDueDate);
  const [priority, setPriority] = useState<Priority>(existingTask?.priority ?? 'medium');
  const [targetQuantity, setTargetQuantity] = useState<string>(
    typeof existingTask?.targetQuantity === 'number' && existingTask.targetQuantity > 0
      ? String(existingTask.targetQuantity)
      : '',
  );
  const [projectId, setProjectId] = useState(existingTask?.projectId ?? newTaskProjectId ?? '');
  const [goalId, setGoalId] = useState(existingProject?.goalId ?? '');
  const [lifeAreaId, setLifeAreaId] = useState(existingGoal?.lifeAreaId ?? '');
  const [newAreaName, setNewAreaName] = useState('');
  const [newAreaError, setNewAreaError] = useState('');
  const [addingArea, setAddingArea] = useState(false);
  const [status, setStatus] = useState(existingTask?.status ?? 'todo');
  const [goalStatus, setGoalStatus] = useState<Status>(existingGoal?.status ?? 'active');
  const [goalStartDate, setGoalStartDate] = useState<string>(existingGoal?.startDate ?? '');
  const [isMainSummit, setIsMainSummit] = useState<boolean>(Boolean(existingGoal?.isMainSummit));
  const [ultimateLink, setUltimateLink] = useState<string>(existingGoal?.ultimateLink ?? '');
  const [projectStatus, setProjectStatus] = useState<Project['status']>(existingProject?.status ?? 'active');
  const [formError, setFormError] = useState('');
  const [frequency, setFrequency] = useState<Habit['frequency']>(existingHabit?.frequency ?? 'daily');
  const [habitCadence, setHabitCadence] = useState<'daily' | 'weekly_count' | 'specific_days'>(
    existingHabit?.cadence === 'weekly_count'
      ? 'weekly_count'
      : existingHabit?.cadence === 'specific_days'
        ? 'specific_days'
        : 'daily',
  );
  const [habitDays, setHabitDays] = useState<WeekdayKey[]>(existingHabit?.days ?? ['mon', 'wed', 'fri']);
  const [habitTargetCount, setHabitTargetCount] = useState(String(existingHabit?.targetCount ?? 3));
  const [minimumVersion, setMinimumVersion] = useState(existingHabit?.minimumVersion ?? '');
  const [habitGoalId, setHabitGoalId] = useState(existingHabit?.goalId ?? '');
  const [habitCue, setHabitCue] = useState(existingHabit?.cue ?? '');
  const [habitFriction, setHabitFriction] = useState(existingHabit?.friction ?? '');
  const [habitRecoveryPlan, setHabitRecoveryPlan] = useState(existingHabit?.recoveryPlan ?? '');
  const [active, setActive] = useState(existingHabit?.active ?? true);
  const [wins, setWins] = useState(existingReview?.wins ?? '');
  const [blockers, setBlockers] = useState(existingReview?.blockers ?? '');
  const [notes, setNotes] = useState(existingReview?.notes ?? '');
  const [energy, setEnergy] = useState(existingReview?.energy ?? 3);

  const kindLabel =
    kind === 'task'
      ? l('task', 'tugas')
      : kind === 'goal'
        ? l('goal', 'tujuan')
        : kind === 'project'
          ? l('project', 'proyek')
          : kind === 'habit'
            ? l('habit', 'kebiasaan')
            : l('review', 'evaluasi');

  const statusText = (value: string) =>
    value === 'active'
      ? l('active', 'aktif')
      : value === 'planned'
        ? l('planned', 'direncanakan')
        : value === 'completed'
          ? l('completed', 'selesai')
          : value === 'archived'
            ? l('archived', 'diarsipkan')
            : value;

  const handleReviewDateChange = (nextDate: string) => {
    setSelectedReviewDate(nextDate);
    const match = data.dailyReviews.find(r => r.date === nextDate);
    setWins(match?.wins ?? '');
    setBlockers(match?.blockers ?? '');
    setNotes(match?.notes ?? '');
    setEnergy(match?.energy ?? 3);
    setFormError(
      nextDate > today
        ? l('Future-dated reviews are not allowed. Choose today or an earlier date.', 'Evaluasi bertanggal masa depan tidak diperbolehkan. Pilih hari ini atau tanggal sebelumnya.')
        : '',
    );
  };

  // Preserve non-active currently assigned parents in dropdowns so editing doesn't erase relationships
  const selectableProjects = data.projects.filter(p => p.status === 'active' || p.id === projectId);
  const selectableGoals = data.goals.filter(g => g.status === 'active' || g.id === goalId);

  const isReview = kind === 'review';
  const heading = isReview ? l('Daily review', 'Evaluasi harian') : `${id ? l('Edit', 'Ubah') : l('Create', 'Buat')} ${kindLabel}`;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setFormError('');
    const now = new Date().toISOString();

    if (kind === 'review') {
      if (!DATE_RE.test(selectedReviewDate)) {
        setFormError(l('Please select a valid review date.', 'Pilih tanggal evaluasi yang valid.'));
        return;
      }
      if (selectedReviewDate > today) {
        setFormError(l('Future-dated reviews cannot be saved. Select today or an earlier date.', 'Evaluasi bertanggal masa depan tidak dapat disimpan. Pilih hari ini atau tanggal sebelumnya.'));
        return;
      }
      if (!wins.trim() && !blockers.trim() && !notes.trim()) {
        setFormError(l('Write at least one win, blocker, or adjustment before saving your review.', 'Tulis minimal satu capaian, hambatan, atau penyesuaian sebelum menyimpan evaluasi.'));
        return;
      }
      onSave(kind, {
        date: selectedReviewDate,
        wins: wins.trim(),
        blockers: blockers.trim(),
        notes: notes.trim(),
        energy,
      });
      return;
    }

    if (!title.trim()) {
      setFormError(l('Title cannot be empty.', 'Judul tidak boleh kosong.'));
      return;
    }

    if (kind === 'project' && projectStatus === 'active' && !canActivateProject(data.projects, existingProject?.id)) {
      setFormError(
        l(
          `The ${MAX_ACTIVE_PROJECTS}-project focus limit is reached. Complete or archive a project first.`,
          `Batas fokus ${MAX_ACTIVE_PROJECTS} proyek aktif telah tercapai. Selesaikan atau arsipkan satu proyek terlebih dahulu.`,
        ),
      );
      return;
    }

    if ((kind === 'task' || kind === 'goal' || kind === 'project') && dueDate && !DATE_RE.test(dueDate)) {
      setFormError(l('Please enter a valid date.', 'Masukkan tanggal yang valid.'));
      return;
    }

    if (kind === 'project' && existingProject?.startDate && dueDate && dueDate < existingProject.startDate) {
      setFormError(l('Due date cannot be earlier than the project start date.', 'Tenggat proyek tidak boleh lebih awal dari tanggal mulai.'));
      return;
    }

    if (kind === 'task') {
      const trimmedQty = targetQuantity.trim();
      let nextTargetQty: number | undefined;
      if (trimmedQty !== '') {
        const parsedQty = Number(trimmedQty);
        if (!Number.isFinite(parsedQty) || parsedQty < 1 || parsedQty > 1_000_000) {
          setFormError(l('Target quantity must be a whole number of at least 1, or left blank.', 'Target kuantitas harus berupa angka minimal 1, atau dikosongkan.'));
          return;
        }
        nextTargetQty = Math.round(parsedQty);
      }
      const nextTask: Task = {
        ...existingTask,
        id: existingTask?.id ?? createId(),
        title: title.trim(),
        projectId: projectId || null,
        dueDate,
        priority,
        status,
        createdAt: existingTask?.createdAt ?? now,
        completedAt: status === 'done' ? existingTask?.completedAt ?? now : null,
      };
      if (nextTargetQty !== undefined) {
        nextTask.targetQuantity = nextTargetQty;
      } else {
        delete nextTask.targetQuantity;
        delete nextTask.completedQuantity;
      }
      onSave(kind, nextTask);
    }
    if (kind === 'goal') {
      const usedCriterionIds = new Set<string>();
      const nextCriteria = successCriteriaText
        .split('\n')
        .map(text => text.trim())
        .filter(Boolean)
        .map(text => {
          const previous = existingGoal?.successCriteria?.find(
            item => item.text === text && !usedCriterionIds.has(item.id),
          );
          if (previous) {
            usedCriterionIds.add(previous.id);
            return previous;
          }
          const newId = createId();
          usedCriterionIds.add(newId);
          return { id: newId, text, done: false };
        });
      onSave(kind, {
        ...existingGoal,
        id: existingGoal?.id ?? createId(),
        lifeAreaId: lifeAreaId || null,
        title: title.trim(),
        outcome: description.trim(),
        targetDate: dueDate,
        startDate: goalStartDate || undefined,
        status: goalStatus,
        createdAt: existingGoal?.createdAt ?? now,
        isMainSummit: isMainSummit || undefined,
        ultimateLink: ultimateLink.trim() || undefined,
        successCriteria: nextCriteria,
      });
    }
    if (kind === 'project') {
      onSave(kind, {
        ...existingProject,
        id: existingProject?.id ?? createId(),
        title: title.trim(),
        description: description.trim(),
        dueDate,
        goalId: goalId || null,
        status: projectStatus,
        createdAt: existingProject?.createdAt ?? now,
      });
    }
    if (kind === 'habit') {
      if (habitCadence === 'weekly_count') {
        const parsedCount = Number(habitTargetCount);
        if (!habitTargetCount.trim() || !Number.isFinite(parsedCount) || parsedCount < 1 || parsedCount > 14) {
          setFormError(l('Target sessions per week must be between 1 and 14.', 'Target sesi per minggu harus antara 1 sampai 14.'));
          return;
        }
      }
      if (habitCadence === 'specific_days' && habitDays.length === 0) {
        setFormError(l('Select at least one day of the week.', 'Pilih minimal satu hari dalam seminggu.'));
        return;
      }
      const nextMinimum = minimumVersion.trim();
      const nextHabit: Habit = {
        ...existingHabit,
        id: existingHabit?.id ?? createId(),
        name: title.trim(),
        frequency: habitCadence === 'weekly_count' ? 'daily' : habitCadence === 'specific_days' ? 'daily' : frequency,
        active,
        goalId: habitGoalId || null,
        createdAt: existingHabit?.createdAt ?? now,
      };
      if (habitCadence === 'weekly_count') {
        nextHabit.cadence = 'weekly_count';
        nextHabit.targetCount = Math.max(1, Math.min(14, Math.round(Number(habitTargetCount))));
        delete nextHabit.days;
      } else if (habitCadence === 'specific_days') {
        nextHabit.cadence = 'specific_days';
        nextHabit.days = [...new Set(habitDays)];
        delete nextHabit.targetCount;
      } else {
        delete nextHabit.cadence;
        delete nextHabit.targetCount;
        delete nextHabit.days;
      }
      const optionalHabitFields = [
        ['minimumVersion', nextMinimum],
        ['cue', habitCue.trim()],
        ['friction', habitFriction.trim()],
        ['recoveryPlan', habitRecoveryPlan.trim()],
      ] as const;
      for (const [key, value] of optionalHabitFields) {
        if (value) nextHabit[key] = value;
        else delete nextHabit[key];
      }
      onSave(kind, nextHabit);
    }
  };

  const handleCreateInlineArea = () => {
    const trimmed = newAreaName.trim();
    if (!trimmed) {
      setNewAreaError(l('Enter a life area name.', 'Masukkan nama area hidup.'));
      return;
    }
    if (data.lifeAreas.length >= WORKSPACE_LIMITS.lifeAreas) {
      setNewAreaError(l(`Maximum of ${WORKSPACE_LIMITS.lifeAreas} life areas reached.`, `Batas maksimal ${WORKSPACE_LIMITS.lifeAreas} area hidup telah tercapai.`));
      return;
    }
    if (data.lifeAreas.some(a => a.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase())) {
      setNewAreaError(l('A life area with this name already exists.', 'Area hidup dengan nama ini sudah ada.'));
      return;
    }
    const createdId = onCreateLifeArea(trimmed.slice(0, 160));
    if (createdId) {
      setLifeAreaId(createdId);
      setNewAreaName('');
      setNewAreaError('');
      setAddingArea(false);
    } else {
      setNewAreaError(l('Could not add life area.', 'Tidak dapat menambahkan area hidup.'));
    }
  };

  return (
    <Modal title={heading} onClose={onClose}>
      <form className="editor-form" onSubmit={submit} noValidate>
        {kind !== 'review' && (
          <Field label={kind === 'habit' ? l('Habit name', 'Nama kebiasaan') : l('Title', 'Judul')}>
            <input
              autoFocus
              required
              maxLength={kind === 'habit' ? 160 : 240}
              value={title}
              onChange={e => { setTitle(e.target.value); if (formError) setFormError(''); }}
              placeholder={
                kind === 'task'
                  ? l('What needs to get done?', 'Apa yang perlu diselesaikan?')
                  : kind === 'goal'
                    ? l('What outcome are you aiming for?', 'Hasil apa yang ingin Anda capai?')
                    : kind === 'project'
                      ? l('Name this project', 'Beri nama proyek ini')
                      : l('e.g. Review 3 vacancies and submit 1 application', 'mis. Tinjau 3 lowongan dan kirim 1 lamaran')
              }
            />
          </Field>
        )}

        {(kind === 'goal' || kind === 'project') && (
          <Field label={kind === 'goal' ? l('What does success look like?', 'Seperti apa bentuk keberhasilannya?') : l('Description', 'Deskripsi')}>
            <textarea
              rows={3}
              maxLength={2000}
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder={l('Make the outcome concrete...', 'Jadikan hasilnya konkret...')}
            />
          </Field>
        )}

        {kind === 'goal' && (
          <>
            <Field label={l('Success criteria (one per line)', 'Kriteria keberhasilan (satu per baris)')}>
              <textarea
                rows={2}
                value={successCriteriaText}
                onChange={e => setSuccessCriteriaText(e.target.value)}
                placeholder={l('e.g. Receive a signed offer from a remote employer', 'mis. Menerima tawaran kerja tertulis dari perusahaan remote')}
              />
            </Field>
            <Field label={l('How does this serve your Ultimate Goal? (optional)', 'Bagaimana ini mendukung Tujuan Akhirmu? (opsional)')}>
              <input
                type="text"
                maxLength={240}
                value={ultimateLink}
                onChange={e => setUltimateLink(e.target.value)}
                placeholder={l('e.g. Builds skills and stability for the bigger picture', 'mis. Membangun keahlian dan fondasi untuk visi besar')}
              />
            </Field>
            <Field label={l('Life area', 'Area hidup')}>
              <div className="inline-select-row">
                <select value={lifeAreaId} onChange={e => setLifeAreaId(e.target.value)}>
                  <option value="">{l('Unassigned', 'Belum ditetapkan')}</option>
                  {data.lifeAreas.map(area => (
                    <option key={area.id} value={area.id}>{area.name}</option>
                  ))}
                </select>
                <button type="button" className="text-action" onClick={() => { setAddingArea(v => !v); setNewAreaError(''); }}>
                  {addingArea ? l('Cancel', 'Batal') : l('+ Area', '+ Area')}
                </button>
              </div>
            </Field>
            {addingArea && (
              <>
                <div className="inline-create-area">
                  <input
                    type="text"
                    maxLength={160}
                    value={newAreaName}
                    placeholder={l('New life area name', 'Nama area hidup baru')}
                    onChange={e => { setNewAreaName(e.target.value); if (newAreaError) setNewAreaError(''); }}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleCreateInlineArea();
                      }
                    }}
                  />
                  <Button
                    variant="outline"
                    onClick={handleCreateInlineArea}
                  >
                    {l('Add', 'Tambah')}
                  </Button>
                </div>
                {newAreaError && <p className="form-error" role="alert">{newAreaError}</p>}
              </>
            )}
            <Field label={l('Status', 'Status')}>
              <select value={goalStatus} onChange={e => setGoalStatus(e.target.value as Status)}>
                <option value="active">{l('Active', 'Aktif')}</option>
                <option value="completed">{l('Completed', 'Selesai')}</option>
                <option value="archived">{l('Archived', 'Diarsipkan')}</option>
              </select>
            </Field>
            <label className="flex cursor-pointer items-center gap-2.5 py-1.5 text-[13px] text-[#f5f5f3]">
              <input
                type="checkbox"
                checked={isMainSummit}
                onChange={e => setIsMainSummit(e.target.checked)}
                className="h-4 w-4 accent-[#d4ff3a]"
              />
              <span>{l('Pin as main summit', 'Sematkan sebagai puncak utama')}</span>
            </label>
          </>
        )}

        {kind === 'goal' && (
          <Field label={l('Start date (optional)', 'Tanggal mulai (opsional)')}>
            <div className="inline-select-row">
              <input type="date" value={goalStartDate} onChange={e => setGoalStartDate(e.target.value)} />
              {goalStartDate && (
                <button type="button" className="text-action" onClick={() => setGoalStartDate('')}>
                  {l('Clear', 'Hapus')}
                </button>
              )}
            </div>
          </Field>
        )}

        {(kind === 'task' || kind === 'goal' || kind === 'project') && (
          <Field label={kind === 'goal' ? l('Target date (optional)', 'Tanggal target (opsional)') : l('Due date (optional)', 'Tenggat waktu (opsional)')}>
            <div className="inline-select-row">
              <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} />
              {dueDate && (
                <button type="button" className="text-action" onClick={() => setDueDate('')}>
                  {l('Clear', 'Hapus')}
                </button>
              )}
            </div>
            {kind === 'goal' && (
              <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={l('Quick deadline presets', 'Pilihan cepat tenggat')}>
                {[30, 60, 90].map(days => {
                  const baseDate = goalStartDate || (existingGoal?.createdAt ? existingGoal.createdAt.slice(0, 10) : today);
                  const preset = shiftDateKey(baseDate, days);
                  const active = dueDate === preset;
                  return (
                    <button
                      key={days}
                      type="button"
                      onClick={() => setDueDate(preset)}
                      className={`rounded-full border px-2.5 py-1 font-mono text-[10px] tracking-[0.08em] transition ${
                        active
                          ? 'border-[#d4ff3a]/60 bg-[#d4ff3a]/15 text-[#d4ff3a]'
                          : 'border-white/15 bg-white/[0.03] text-[#9ba3b0] hover:border-white/35 hover:text-[#f5f5f3]'
                      }`}
                    >
                      {days}d
                    </button>
                  );
                })}
              </div>
            )}
          </Field>
        )}

        {kind === 'task' && (
          <>
            <Field label={l('Project', 'Proyek')}>
              <select value={projectId} onChange={e => setProjectId(e.target.value)}>
                <option value="">{l('Personal / unassigned', 'Pribadi / tanpa proyek')}</option>
                {selectableProjects.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.status === 'active' ? p.title : `${p.title} (${statusText(p.status)})`}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={l('Priority', 'Prioritas')}>
              <select value={priority} onChange={e => setPriority(e.target.value as Priority)}>
                <option value="high">{l('High', 'Tinggi')}</option>
                <option value="medium">{l('Medium', 'Sedang')}</option>
                <option value="low">{l('Low', 'Rendah')}</option>
              </select>
            </Field>
            <Field label={l('Target quantity (optional)', 'Target kuantitas (opsional)')}>
              <input
                type="number"
                min={1}
                placeholder={l('e.g. 30 (leave blank for single checkoff)', 'mis. 30 (kosongkan untuk centang tunggal)')}
                value={targetQuantity}
                onChange={e => setTargetQuantity(e.target.value)}
              />
            </Field>
            <Field label={l('Status', 'Status')}>
              <select value={status} onChange={e => setStatus(e.target.value as typeof status)}>
                <option value="todo">{l('To do', 'Belum selesai')}</option>
                <option value="done">{l('Completed', 'Selesai')}</option>
                <option value="skipped">{l('Skipped', 'Dilewati')}</option>
              </select>
            </Field>
          </>
        )}

        {kind === 'project' && (
          <>
            <Field label={l('Connect to a goal', 'Hubungkan ke tujuan')}>
              <select value={goalId} onChange={e => setGoalId(e.target.value)}>
                <option value="">{l('No linked goal', 'Tidak terhubung ke tujuan')}</option>
                {selectableGoals.map(g => (
                  <option key={g.id} value={g.id}>
                    {g.status === 'active' ? g.title : `${g.title} (${statusText(g.status)})`}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={l('Status', 'Status')}>
              <select
                value={projectStatus}
                onChange={e => {
                  setProjectStatus(e.target.value as Project['status']);
                  setFormError('');
                }}
              >
                <option value="active">{l('Active', 'Aktif')}</option>
                <option value="planned">{l('Planned', 'Direncanakan')}</option>
                <option value="completed">{l('Completed', 'Selesai')}</option>
                <option value="archived">{l('Archived', 'Diarsipkan')}</option>
              </select>
            </Field>
            {activeProjectCount >= MAX_ACTIVE_PROJECTS && projectStatus === 'active' && existingProject?.status !== 'active' && (
              <p className="form-error" role="status">
                {l(
                  `${MAX_ACTIVE_PROJECTS} active projects max. Complete or archive one to activate this project.`,
                  `Maksimal ${MAX_ACTIVE_PROJECTS} proyek aktif. Selesaikan atau arsipkan salah satu untuk mengaktifkan proyek ini.`,
                )}
              </p>
            )}
          </>
        )}

        {kind === 'habit' && (
          <>
            <p className="habit-form-guidance">{l('A habit is a repeatable action, not a life area or broad ambition. Name the behavior and its finish line.', 'Kebiasaan adalah tindakan berulang, bukan area hidup atau ambisi besar. Tulis perilaku dan tanda selesai yang jelas.')}</p>
            <Field label={l('Linked goal (optional)', 'Tujuan terkait (opsional)')}>
              <select value={habitGoalId} onChange={e => setHabitGoalId(e.target.value)}>
                <option value="">{l('No linked goal', 'Tanpa tujuan terkait')}</option>
                {data.goals.filter(g => g.status === 'active' || g.id === habitGoalId).map(g => (
                  <option key={g.id} value={g.id}>{g.title}</option>
                ))}
              </select>
            </Field>
            <Field label={l('Schedule type', 'Jenis jadwal')}>
              <select
                value={habitCadence}
                onChange={e => {
                  setHabitCadence(e.target.value as 'daily' | 'weekly_count' | 'specific_days');
                  setFormError('');
                }}
              >
                <option value="daily">{l('Every day / pattern', 'Setiap hari / pola')}</option>
                <option value="weekly_count">{l('A number of times per week', 'Beberapa kali per minggu')}</option>
                <option value="specific_days">{l('Specific days of the week', 'Hari tertentu')}</option>
              </select>
            </Field>
            {habitCadence === 'weekly_count' && (
              <Field label={l('Target sessions per week', 'Target sesi per minggu')}>
                <input
                  type="number"
                  min={1}
                  max={14}
                  step={1}
                  value={habitTargetCount}
                  onChange={e => { setHabitTargetCount(e.target.value); if (formError) setFormError(''); }}
                />
              </Field>
            )}
            {habitCadence === 'specific_days' && (
              <Field label={l('Select days', 'Pilih hari')}>
                <div className="import-days-row" role="group" aria-label={l('Select habit days', 'Pilih hari kebiasaan')}>
                  {WEEKDAYS.map(day => {
                    const selected = habitDays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={selected}
                        className={`day-toggle-btn${selected ? ' active' : ''}`}
                        onClick={() => {
                          setHabitDays(prev => (prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day]));
                          if (formError) setFormError('');
                        }}
                      >
                        {l(day, WEEKDAY_LABELS_ID[day])}
                      </button>
                    );
                  })}
                </div>
              </Field>
            )}
            {habitCadence === 'daily' && <Field label={l('Frequency', 'Frekuensi')}>
              <select value={frequency} onChange={e => setFrequency(e.target.value as Habit['frequency'])}>
                <option value="daily">{l('Every day', 'Setiap hari')}</option>
                <option value="weekdays">{l('Weekdays', 'Hari kerja')}</option>
                <option value="weekends">{l('Weekends', 'Akhir pekan')}</option>
              </select>
            </Field>}
            <Field label={l('Minimum version (for rough days)', 'Versi minimum (untuk hari berat)')}>
              <input
                type="text"
                maxLength={300}
                value={minimumVersion}
                onChange={e => setMinimumVersion(e.target.value)}
                placeholder={l('e.g. 5 minutes stretching', 'mis. Peregangan 5 menit')}
              />
            </Field>
            <Field label={l('Cue · When or after what?', 'Pemicu · Kapan atau setelah apa?')}>
              <input type="text" maxLength={300} value={habitCue} onChange={e => setHabitCue(e.target.value)} placeholder={l('e.g. After breakfast', 'mis. Setelah sarapan')} />
            </Field>
            <Field label={l('Likely friction (optional)', 'Hambatan yang mungkin (opsional)')}>
              <input type="text" maxLength={300} value={habitFriction} onChange={e => setHabitFriction(e.target.value)} placeholder={l('e.g. I tend to delay starting', 'mis. Saya sering menunda mulai')} />
            </Field>
            <Field label={l('Recovery plan (optional)', 'Rencana kembali (opsional)')}>
              <textarea rows={2} maxLength={400} value={habitRecoveryPlan} onChange={e => setHabitRecoveryPlan(e.target.value)} placeholder={l('If I miss a day, I will...', 'Jika melewatkan satu hari, saya akan...')} />
            </Field>
            <label className="toggle-field">
              <input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> {l('Active habit', 'Kebiasaan aktif')}
            </label>
          </>
        )}

        {kind === 'review' && (
          <>
            <div className="review-form-intro">
              <Field label={l('Review date', 'Tanggal evaluasi')}>
                <input
                  type="date"
                  max={today}
                  value={selectedReviewDate}
                  onChange={e => handleReviewDateChange(e.target.value)}
                />
              </Field>
              <p>{l('Be honest, not impressive. This is information, not a performance review.', 'Jujurlah, bukan mengesankan. Ini catatan informasi, bukan penilaian kinerja.')}</p>
            </div>
            <Field label={l('What went well?', 'Apa yang berjalan baik?')}>
              <textarea
                rows={3}
                maxLength={4000}
                value={wins}
                onChange={e => setWins(e.target.value)}
                placeholder={l('What did you actually move forward?', 'Apa yang benar-benar berhasil Anda majukan?')}
              />
            </Field>
            <Field label={l('What got in the way?', 'Apa yang menjadi hambatan?')}>
              <textarea
                rows={3}
                maxLength={4000}
                value={blockers}
                onChange={e => setBlockers(e.target.value)}
                placeholder={l('Where did reality differ from the plan?', 'Di mana kenyataan berbeda dari rencana?')}
              />
            </Field>
            <Field label={l('What will you adjust tomorrow?', 'Apa yang akan Anda sesuaikan besok?')}>
              <textarea
                rows={3}
                maxLength={4000}
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder={l('One concrete adjustment...', 'Satu penyesuaian konkret...')}
              />
            </Field>
            <Field label={`${l('Energy level', 'Tingkat energi')} · ${energy}/5`}>
              <input type="range" min="1" max="5" value={energy} onChange={e => setEnergy(Number(e.target.value))} />
            </Field>
          </>
        )}

        {formError && <p className="form-error" role="alert">{formError}</p>}

        <div className="modal-actions">
          {id && kind !== 'review' && (
            <Button
              variant="danger"
              className="modal-delete-left"
              onClick={() => onDeleteItem(kind, id, title || l('this item', 'item ini'))}
            >
              {l('Delete', 'Hapus')}
            </Button>
          )}
          {kind === 'review' && existingReview && onDeleteReview && (
            <Button
              variant="danger"
              className="modal-delete-left"
              onClick={() => onDeleteReview(selectedReviewDate)}
            >
              {l('Delete', 'Hapus')}
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>{l('Cancel', 'Batal')}</Button>
          <Button variant="solid" type="submit">
            <Check size={15} /> {l(`Save ${kindLabel}`, `Simpan ${kindLabel}`)}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
