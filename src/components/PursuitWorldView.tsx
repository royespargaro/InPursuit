import { useMemo, useState } from 'react';
import { ArrowUpRight, Check, ChevronRight, Compass, Pin, Plus } from 'lucide-react';
import mountainBackdrop from '../assets/images/inpursuit_mountain_backdrop_1798132139104.jpg';
import type { AppData, Goal, Habit, Task } from '../types';
import { isHabitScheduledOnDate } from '../utils/habitUtils';
import {
  computeJourneyProgress,
  formatStepCount,
  getCoreHabits,
  getLinkedStepHabits,
  MAX_VISIBLE_SUMMITS,
  selectVisibleSummits,
} from '../utils/journeyProgress';
import { useLanguage } from '../context/LanguageContext';
import './pursuit-world.css';

interface PursuitWorldViewProps {
  data: AppData;
  today: string;
  onReview: () => void;
  onAddTask: () => void;
  onEditTask?: (id: string) => void;
  onOpenGoals: () => void;
  onOpenProjects?: () => void;
  onOpenGoal: (id: string) => void;
  onAddGoal: () => void;
  onToggleHabit: (habit: Habit) => void;
  onOpenMindArchitecture?: () => void;
}

interface Point {
  x: number;
  y: number;
}

interface PeakSlot {
  id: 'main' | 'left' | 'right';
  summit: Point;
  waypoints: Point[];
  projectTs: number[];
  labelAlign: 'left' | 'center' | 'right';
}

// Three FIXED mountain peaks aligned to the 4:3 backdrop (1000x750).
// Switching focus never moves a goal to a different peak.
const PEAK_SLOTS: readonly PeakSlot[] = [
  {
    // Peak 0: commanding center-right sunlit summit (pinned main summit)
    id: 'main',
    summit: { x: 648, y: 180 },
    waypoints: [
      { x: 112, y: 585 },
      { x: 175, y: 525 },
      { x: 255, y: 472 },
      { x: 355, y: 422 },
      { x: 485, y: 372 },
      { x: 632, y: 325 },
      { x: 582, y: 268 },
      { x: 648, y: 180 },
    ],
    projectTs: [0.36, 0.56, 0.74],
    labelAlign: 'right',
  },
  {
    // Peak 1: prominent upper-left peak (2nd active goal by deadline)
    id: 'left',
    summit: { x: 220, y: 180 },
    waypoints: [
      { x: 112, y: 585 },
      { x: 175, y: 525 },
      { x: 148, y: 432 },
      { x: 188, y: 344 },
      { x: 174, y: 266 },
      { x: 220, y: 180 },
    ],
    projectTs: [0.34, 0.56, 0.76],
    labelAlign: 'center',
  },
  {
    // Peak 2: sunlit right ridge crest (3rd active goal by deadline)
    id: 'right',
    summit: { x: 782, y: 262 },
    waypoints: [
      { x: 112, y: 585 },
      { x: 175, y: 525 },
      { x: 342, y: 500 },
      { x: 560, y: 448 },
      { x: 738, y: 392 },
      { x: 830, y: 332 },
      { x: 782, y: 262 },
    ],
    projectTs: [0.38, 0.58, 0.78],
    labelAlign: 'right',
  },
];

// Today's ridge: linked non-weekly_count habit orbs along the lower foreground flank
const HABIT_PATH_SLOTS: Point[] = [
  { x: 300, y: 505 },
  { x: 402, y: 474 },
  { x: 486, y: 446 },
  { x: 572, y: 416 },
  { x: 660, y: 390 },
  { x: 742, y: 368 },
];

type SelectedDot =
  | { kind: 'project'; id: string }
  | { kind: 'habit'; id: string }
  | null;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function samplePolyline(points: Point[], t: number): Point {
  const clamped = Math.max(0, Math.min(1, t));
  if (points.length === 0) return { x: 0, y: 0 };
  if (points.length === 1 || clamped <= 0) return points[0];
  if (clamped >= 1) return points[points.length - 1];

  const lengths: number[] = [];
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const len = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    lengths.push(len);
    total += len;
  }

  let target = clamped * total;
  for (let i = 0; i < lengths.length; i += 1) {
    if (target <= lengths[i] || i === lengths.length - 1) {
      const localT = lengths[i] > 0 ? target / lengths[i] : 0;
      return {
        x: lerp(points[i].x, points[i + 1].x, localT),
        y: lerp(points[i].y, points[i + 1].y, localT),
      };
    }
    target -= lengths[i];
  }
  return points[points.length - 1];
}

function buildSmoothPath(points: Point[]): string {
  if (points.length < 2) return '';
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i === 0 ? i : i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2 < points.length ? i + 2 : i + 1];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function buildPartialPolylinePath(points: Point[], t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  if (points.length < 2 || clamped <= 0) return '';
  if (clamped >= 1) return buildSmoothPath(points);

  const lengths: number[] = [];
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const len = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
    lengths.push(len);
    total += len;
  }

  let remaining = clamped * total;
  const sub: Point[] = [points[0]];
  for (let i = 0; i < lengths.length; i += 1) {
    if (remaining <= lengths[i]) {
      const localT = lengths[i] > 0 ? remaining / lengths[i] : 0;
      sub.push({
        x: lerp(points[i].x, points[i + 1].x, localT),
        y: lerp(points[i].y, points[i + 1].y, localT),
      });
      break;
    }
    sub.push(points[i + 1]);
    remaining -= lengths[i];
  }
  return buildSmoothPath(sub);
}

const pad2 = (n: number) => String(n).padStart(2, '0');

export function PursuitWorldView({
  data,
  today,
  onAddTask,
  onEditTask,
  onOpenGoals,
  onOpenProjects,
  onOpenGoal,
  onAddGoal,
  onToggleHabit,
}: PursuitWorldViewProps) {
  const { l } = useLanguage();
  const [showHabitDrawer, setShowHabitDrawer] = useState(false);
  const [focusedGoalId, setFocusedGoalId] = useState<string | null>(null);
  const [selectedDot, setSelectedDot] = useState<SelectedDot>(null);

  const allActiveGoals = useMemo(
    () => data.goals.filter(goal => goal.status === 'active'),
    [data.goals],
  );

  // Up to MAX_VISIBLE_SUMMITS (3) goals pinned to fixed peaks (main summit first, then by deadline).
  const summits = useMemo(
    () =>
      selectVisibleSummits(data.goals, MAX_VISIBLE_SUMMITS).map((goal, index) => ({
        goal,
        slot: PEAK_SLOTS[index],
        isMainPeak: index === 0,
      })),
    [data.goals],
  );

  // Active focus defaults to Peak 0 (main summit). Switching focus NEVER re-orders or moves goals!
  const focusedSummit = useMemo(() => {
    if (summits.length === 0) return null;
    if (focusedGoalId) {
      const match = summits.find(s => s.goal.id === focusedGoalId);
      if (match) return match;
    }
    return summits[0];
  }, [focusedGoalId, summits]);

  const focusedGoal: Goal | null = focusedSummit?.goal ?? null;

  const journey = useMemo(
    () =>
      focusedGoal
        ? computeJourneyProgress(focusedGoal, data.projects, data.tasks, data.habits, data.habitLogs, today)
        : null,
    [data.habitLogs, data.habits, data.projects, data.tasks, focusedGoal, today],
  );

  // Real projects linked to the focused goal placed accurately along the focused peak's trail.
  const displayProjects = useMemo(() => {
    if (!focusedSummit) return [];
    const linked = data.projects.filter(p => p.status === 'active' && p.goalId === focusedSummit.goal.id);
    return linked.slice(0, 3).map((project, idx) => {
      const projTasks = data.tasks.filter(t => t.projectId === project.id && t.status !== 'skipped');
      const done = projTasks.filter(t => t.status === 'done').length;
      const pct = projTasks.length > 0 ? Math.round((done / projTasks.length) * 100) : 0;
      const t = focusedSummit.slot.projectTs[idx] ?? 0.5;
      const pos = samplePolyline(focusedSummit.slot.waypoints, t);
      return { project, done, total: projTasks.length, percent: pct, pos };
    });
  }, [data.projects, data.tasks, focusedSummit]);

  // Linked non-weekly_count habits due today power "Today's ridge" and move the hiker.
  const linkedTodayHabits = useMemo(() => {
    if (!focusedGoal) return [];
    return getLinkedStepHabits(data.habits, focusedGoal.id).filter(h => isHabitScheduledOnDate(h, today));
  }, [data.habits, focusedGoal, today]);

  // Core unlinked habits appear in Daily Rhythm without moving the mountain.
  const coreTodayHabits = useMemo(
    () => getCoreHabits(data.habits).filter(h => isHabitScheduledOnDate(h, today)),
    [data.habits, today],
  );

  const rhythmItems = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ habit: Habit; isStepHabit: boolean }> = [];
    for (const habit of linkedTodayHabits) {
      seen.add(habit.id);
      list.push({ habit, isStepHabit: true });
    }
    for (const habit of coreTodayHabits) {
      if (seen.has(habit.id)) continue;
      seen.add(habit.id);
      list.push({ habit, isStepHabit: false });
    }
    if (focusedGoal) {
      for (const habit of data.habits) {
        if (
          habit.active &&
          habit.goalId === focusedGoal.id &&
          habit.cadence === 'weekly_count' &&
          isHabitScheduledOnDate(habit, today) &&
          !seen.has(habit.id)
        ) {
          seen.add(habit.id);
          list.push({ habit, isStepHabit: false });
        }
      }
    }
    return list;
  }, [coreTodayHabits, data.habits, focusedGoal, linkedTodayHabits, today]);

  const completedHabitIds = useMemo(
    () => new Set(data.habitLogs.filter(log => log.date === today && log.status === 'done').map(log => log.habitId)),
    [data.habitLogs, today],
  );
  const doneRhythmHabits = rhythmItems.filter(item => completedHabitIds.has(item.habit.id)).length;
  const openTasksCount = data.tasks.filter(t => t.status === 'todo').length;
  const activeProjectsCount = data.projects.filter(p => p.status === 'active').length;

  const nextTask: Task | null = useMemo(() => {
    const open = data.tasks.filter(t => t.status === 'todo');
    const linked = focusedGoal
      ? open.filter(t => displayProjects.some(p => p.project.id === t.projectId))
      : open;
    const pool = linked.length > 0 ? linked : open;
    return (
      [...pool].sort((a, b) => {
        if (a.priority !== b.priority) {
          const rank = (p: Task['priority']) => (p === 'high' ? 0 : p === 'medium' ? 1 : 2);
          return rank(a.priority) - rank(b.priority);
        }
        if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
        if (a.dueDate) return -1;
        if (b.dueDate) return 1;
        return a.createdAt.localeCompare(b.createdAt);
      })[0] ?? null
    );
  }, [data.tasks, displayProjects, focusedGoal]);

  // Focused trail geometry
  const activeWaypoints = focusedSummit?.slot.waypoints ?? PEAK_SLOTS[0].waypoints;
  const hikerRatio = journey?.position ?? 0;
  const hikerT = 0.14 + hikerRatio * 0.84;
  const hikerPos = useMemo(() => samplePolyline(activeWaypoints, hikerT), [activeWaypoints, hikerT]);
  const hikerPct = Math.round(hikerRatio * 100);

  const paceRatio = journey?.hasDeadline ? journey.paceRatio : null;
  const paceT = paceRatio !== null ? 0.14 + paceRatio * 0.84 : null;
  const pacePos = useMemo(
    () => (paceT !== null ? samplePolyline(activeWaypoints, paceT) : null),
    [activeWaypoints, paceT],
  );

  const focusedFullPath = useMemo(() => buildSmoothPath(activeWaypoints), [activeWaypoints]);
  const focusedDonePath = useMemo(() => buildPartialPolylinePath(activeWaypoints, hikerT), [activeWaypoints, hikerT]);

  // Today's ridge path (only linked non-weekly_count habits due today)
  const ridgeHabits = linkedTodayHabits.slice(0, HABIT_PATH_SLOTS.length);
  const habitTrailPoints = useMemo(() => {
    if (ridgeHabits.length === 0) return [];
    return [{ x: 175, y: 525 }, ...HABIT_PATH_SLOTS.slice(0, ridgeHabits.length)];
  }, [ridgeHabits.length]);
  const habitTrailPath = useMemo(() => buildSmoothPath(habitTrailPoints), [habitTrailPoints]);

  // Resolve compact detail card content from selected tappable dot
  const selectedProject = selectedDot?.kind === 'project'
    ? displayProjects.find(p => p.project.id === selectedDot.id) ?? null
    : null;
  const selectedHabit = selectedDot?.kind === 'habit'
    ? ridgeHabits.find(h => h.id === selectedDot.id) ?? null
    : null;

  const distanceChipText = journey?.hasDeadline && journey.daysRemaining !== null
    ? journey.daysRemaining > 0
      ? l(`DAY ${journey.daysElapsed}/${journey.totalDays} · ${journey.daysRemaining}D LEFT`, `HARI ${journey.daysElapsed}/${journey.totalDays} · ${journey.daysRemaining}H LAGI`)
      : journey.daysRemaining === 0
        ? l(`DAY ${journey.totalDays}/${journey.totalDays} · SUMMIT DAY`, `HARI ${journey.totalDays}/${journey.totalDays} · HARI PUNCAK`)
        : l(`${Math.abs(journey.daysRemaining)}D PAST DEADLINE`, `LEWAT ${Math.abs(journey.daysRemaining)}H`)
    : l('OPEN HORIZON', 'TANPA TENGGAT');

  const paceLabelText = journey?.paceStatus && paceRatio !== null
    ? journey.paceStatus === 'ahead'
      ? l(`Ahead (+${journey.paceDeltaPct}%)`, `Unggul (+${journey.paceDeltaPct}%)`)
      : journey.paceStatus === 'behind'
        ? l(`Behind (${journey.paceDeltaPct}%)`, `Tertinggal (${journey.paceDeltaPct}%)`)
        : l('On pace', 'Sesuai jadwal')
    : null;

  const taskPct = journey ? Math.round(journey.taskRatio * 100) : 0;
  const stepsSummary = journey
    ? journey.stepTarget !== null
      ? l(`${formatStepCount(journey.stepsBanked)}/${journey.stepTarget} steps`, `${formatStepCount(journey.stepsBanked)}/${journey.stepTarget} langkah`)
      : l(`${formatStepCount(journey.stepsBanked)} steps banked`, `${formatStepCount(journey.stepsBanked)} langkah tersimpan`)
    : '';

  const handlePeakClick = (goal: Goal) => {
    if (focusedGoal?.id === goal.id) {
      onOpenGoal(goal.id);
    } else {
      setFocusedGoalId(goal.id);
      setSelectedDot(null);
    }
  };

  const handleProjectClick = () => {
    if (onOpenProjects) onOpenProjects();
    else onOpenGoals();
  };

  const handleNextStepClick = () => {
    if (nextTask && onEditTask) onEditTask(nextTask.id);
    else onAddTask();
  };

  return (
    <section className="pw-root" aria-label={l('Your journey', 'Perjalananmu')}>
      {/* Main Hero Grid: side-by-side on desktop, tight full-bleed stack on mobile */}
      <div className="pw-main-grid">
        <div className="pw-hero-copy">
          {focusedGoal && journey ? (
            <>
              <div className="pw-eyebrow-row">
                <span className="pw-eyebrow-chip">
                  <span className="pw-eyebrow-dot" aria-hidden="true" />
                  {focusedSummit?.isMainPeak ? l('MAIN SUMMIT · ', 'PUNCAK UTAMA · ') : ''}
                  {distanceChipText}
                </span>
              </div>
              <h1 className="pw-title">
                {focusedGoal.title}
                <span>.</span>
              </h1>
              <p className="pw-subtitle">
                {focusedGoal.outcome || l('Projects form the path. Linked habits bank daily steps.', 'Proyek membentuk jalur. Kebiasaan terhubung menabung langkah.')}
              </p>

              {/* Journey Position & Pace Progress Bar */}
              <div className="pw-progress-block">
                <div className="pw-progress-head">
                  <span className="pw-progress-label">
                    {l('TRAIL POSITION', 'POSISI JALUR')}
                    {paceLabelText ? ` · ${paceLabelText.toUpperCase()}` : ''}
                  </span>
                  <strong className="pw-progress-pct">{hikerPct}%</strong>
                </div>
                <div className="pw-progress-track">
                  <span
                    className="pw-progress-fill"
                    style={{ width: `${Math.max(hikerPct > 0 ? 3 : 0, hikerPct)}%` }}
                  />
                  {paceRatio !== null && (
                    <span
                      className="pw-pace-tick"
                      style={{ left: `${Math.max(1, Math.min(99, paceRatio * 100))}%` }}
                      title={l(`Pace marker: ${Math.round(paceRatio * 100)}% elapsed`, `Penanda ritme: ${Math.round(paceRatio * 100)}% waktu berjalan`)}
                      aria-hidden="true"
                    />
                  )}
                </div>

                <div className="pw-metrics-strip">
                  <span>
                    <b>{taskPct}%</b> {l(`tasks (${journey.completedTasks}/${journey.totalTasks})`, `tugas (${journey.completedTasks}/${journey.totalTasks})`)}
                  </span>
                  <span className="pw-dot-sep" aria-hidden="true">·</span>
                  <span>
                    <b>{stepsSummary}</b>
                  </span>
                  {paceRatio !== null && (
                    <>
                      <span className="pw-dot-sep" aria-hidden="true">·</span>
                      <span className="pw-pace-tag">
                        {l(`Pace ${Math.round(paceRatio * 100)}%`, `Ritme ${Math.round(paceRatio * 100)}%`)}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="pw-hero-actions">
                <button
                  type="button"
                  className="pw-explore-pill"
                  onClick={() => onOpenGoal(focusedGoal.id)}
                >
                  <span>{l('Explore this destination', 'Jelajahi tujuan ini')}</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="pw-eyebrow-row">
                <span className="pw-eyebrow-chip">
                  <span className="pw-eyebrow-dot" aria-hidden="true" />
                  {l('OPEN HORIZON', 'CAKRAWALA TERBUKA')}
                </span>
              </div>
              <h1 className="pw-title">
                {l('Begin your climb', 'Mulai pendakianmu')}
                <span>.</span>
              </h1>
              <p className="pw-subtitle">
                {l(
                  'Pin one main summit, track up to three peaks, link projects for the path, and link habits to bank steps.',
                  'Sematkan satu puncak utama, pantau hingga tiga puncak, hubungkan proyek sebagai jalur, dan kebiasaan sebagai langkah.',
                )}
              </p>
              <div className="pw-hero-actions">
                <button
                  type="button"
                  className="pw-explore-pill is-accent"
                  onClick={onAddGoal}
                >
                  <span>{l('Set your first goal', 'Tetapkan tujuan pertamamu')}</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </button>
              </div>
            </>
          )}

          <div className="pw-motto">
            <span className="pw-motto-icon" aria-hidden="true">
              <Compass size={12} />
            </span>
            <span>
              {focusedGoal && !journey?.hasDeadline && journey?.mode === 'habits_only'
                ? l('ADD A DEADLINE TO TURN HABIT STEPS INTO CLIMB PROGRESS.', 'TAMBAH TENGGAT AGAR LANGKAH KEBIASAAN MENGGERAKKAN PENDAKIAN.')
                : l('LIME MARKS YOUR FOCUSED PATH. TAP ANY PEAK TO SWITCH.', 'HIJAU LIMAU MENANDAI JALUR FOKUS. KETUK PUNCAK LAIN UNTUK BERPINDAH.')}
            </span>
          </div>
        </div>

        {/* MOUNTAIN STAGE + ONE COMPACT INSPECTOR CARD BELOW */}
        <div className="pw-stage-col">
          <div className="pw-mountain-stage" aria-label={l('Interactive mountain journey map', 'Peta perjalanan gunung interaktif')}>
            <img
              src={mountainBackdrop}
              alt=""
              aria-hidden="true"
              className="pw-mountain-img"
            />
            <div className="pw-mountain-vignette" aria-hidden="true" />

            {/* Live SVG: Dim white paths for unfocused peaks, luminous lime path for focused peak */}
            <svg
              className="pw-mountain-svg"
              viewBox="0 0 1000 750"
              preserveAspectRatio="xMidYMid slice"
              aria-hidden="true"
            >
              <defs>
                <radialGradient id="pw-summit-aura" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#f5ff9e" stopOpacity="0.82" />
                  <stop offset="32%" stopColor="#d4ff3a" stopOpacity="0.34" />
                  <stop offset="100%" stopColor="#d4ff3a" stopOpacity="0" />
                </radialGradient>
                <radialGradient id="pw-node-aura" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#f2ff9a" stopOpacity="0.88" />
                  <stop offset="45%" stopColor="#d4ff3a" stopOpacity="0.34" />
                  <stop offset="100%" stopColor="#d4ff3a" stopOpacity="0" />
                </radialGradient>
                <filter id="pw-soft-glow" x="-40%" y="-40%" width="180%" height="180%">
                  <feGaussianBlur stdDeviation="4" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              {/* Empty state faint lime preview trail on main peak */}
              {summits.length === 0 && (
                <>
                  <circle cx={PEAK_SLOTS[0].summit.x} cy={PEAK_SLOTS[0].summit.y} r="62" fill="url(#pw-summit-aura)" opacity="0.6" />
                  <path
                    d={buildSmoothPath(PEAK_SLOTS[0].waypoints)}
                    fill="none"
                    stroke="#f5f5f3"
                    strokeOpacity="0.28"
                    strokeWidth="1.8"
                    strokeDasharray="7 9"
                  />
                </>
              )}

              {/* Unfocused peaks first: dim white dashed trails & quiet white summit flags */}
              {summits
                .filter(s => s.goal.id !== focusedGoal?.id)
                .map(({ goal, slot }) => (
                  <g key={`dim-peak-${goal.id}`}>
                    <path
                      d={buildSmoothPath(slot.waypoints)}
                      fill="none"
                      stroke="#f5f5f3"
                      strokeOpacity="0.3"
                      strokeWidth="1.5"
                      strokeDasharray="6 9"
                    />
                    <g transform={`translate(${slot.summit.x}, ${slot.summit.y})`}>
                      <line x1="0" y1="0" x2="0" y2="-34" stroke="#f5f5f3" strokeOpacity="0.55" strokeWidth="1.8" strokeLinecap="round" />
                      <path
                        d="M 0 -34 C 9 -36, 17 -30, 26 -32 L 24 -16 C 16 -14, 9 -19, 0 -17 Z"
                        fill="#f5f5f3"
                        fillOpacity="0.48"
                      />
                    </g>
                  </g>
                ))}

              {/* Focused peak: luminous lime trail, aura, and glowing summit flag */}
              {focusedSummit && (
                <>
                  <circle cx={focusedSummit.slot.summit.x} cy={focusedSummit.slot.summit.y} r="72" fill="url(#pw-summit-aura)" />
                  <path
                    d={focusedFullPath}
                    fill="none"
                    stroke="#e9f49e"
                    strokeOpacity="0.48"
                    strokeWidth="2"
                    strokeDasharray="8 9"
                  />
                  <path
                    d={focusedFullPath}
                    fill="none"
                    stroke="#d4ff3a"
                    strokeOpacity="0.18"
                    strokeWidth="9"
                    filter="url(#pw-soft-glow)"
                  />
                  {focusedDonePath && (
                    <path
                      d={focusedDonePath}
                      fill="none"
                      stroke="#ecff7e"
                      strokeWidth="3.2"
                      strokeLinecap="round"
                      filter="url(#pw-soft-glow)"
                    />
                  )}
                  <g transform={`translate(${focusedSummit.slot.summit.x}, ${focusedSummit.slot.summit.y})`} filter="url(#pw-soft-glow)">
                    <line x1="0" y1="0" x2="0" y2="-46" stroke="#f9ffbe" strokeWidth="2.4" strokeLinecap="round" />
                    <path
                      d="M 0 -46 C 12 -49, 22 -41, 34 -44 L 31 -22 C 20 -20, 11 -26, 0 -23 Z"
                      fill="#ecff75"
                    />
                  </g>
                </>
              )}

              {/* Today's ridge path (linked habits only) */}
              {habitTrailPath && (
                <>
                  <path
                    d={habitTrailPath}
                    fill="none"
                    stroke="#d4ff3a"
                    strokeOpacity="0.22"
                    strokeWidth="3.2"
                    filter="url(#pw-soft-glow)"
                  />
                  <path
                    d={habitTrailPath}
                    fill="none"
                    stroke="#e8f59f"
                    strokeOpacity="0.56"
                    strokeWidth="1.5"
                    strokeDasharray="5 7"
                  />
                </>
              )}

              {/* Base camp beacon */}
              <circle cx="175" cy="525" r="14" fill="url(#pw-node-aura)" opacity="0.6" />
              <circle cx="175" cy="525" r="4.8" fill="#d4ff3a" />

              {/* Project milestone orbs along focused peak's trail */}
              {displayProjects.map(item => {
                const isSelected = selectedDot?.kind === 'project' && selectedDot.id === item.project.id;
                return (
                  <g key={`orb-${item.project.id}`}>
                    <circle cx={item.pos.x} cy={item.pos.y} r={isSelected ? 26 : 19} fill="url(#pw-node-aura)" opacity={isSelected ? 1 : 0.72} />
                    <circle
                      cx={item.pos.x}
                      cy={item.pos.y}
                      r={isSelected ? 11.5 : 9}
                      fill="#090b0f"
                      fillOpacity="0.86"
                      stroke="#d4ff3a"
                      strokeWidth={isSelected ? 2.4 : 1.8}
                    />
                    <circle cx={item.pos.x} cy={item.pos.y} r={isSelected ? 5.5 : 4.2} fill="#f7ffd1" />
                  </g>
                );
              })}

              {/* Today's ridge habit orbs */}
              {ridgeHabits.map((habit, idx) => {
                const pt = HABIT_PATH_SLOTS[idx];
                const done = completedHabitIds.has(habit.id);
                const isSelected = selectedDot?.kind === 'habit' && selectedDot.id === habit.id;
                return (
                  <g key={`h-orb-${habit.id}`}>
                    <circle cx={pt.x} cy={pt.y} r={done || isSelected ? 19 : 13} fill="url(#pw-node-aura)" opacity={done || isSelected ? 0.9 : 0.42} />
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r="8"
                      fill={done ? '#d4ff3a' : '#090b0f'}
                      stroke={isSelected ? '#ffffff' : '#e7f78e'}
                      strokeOpacity={done || isSelected ? 1 : 0.72}
                      strokeWidth={isSelected ? 2.2 : 1.6}
                    />
                    {done && <circle cx={pt.x} cy={pt.y} r="3.2" fill="#000" />}
                  </g>
                );
              })}
            </svg>

            {/* Interactive HTML Overlays */}
            <div className="pw-overlay-layer">
              {/* Empty state summit prompt */}
              {summits.length === 0 && (
                <button
                  type="button"
                  className="pw-summit-node is-focused align-right"
                  style={{ left: `${(PEAK_SLOTS[0].summit.x / 1000) * 100}%`, top: `${((PEAK_SLOTS[0].summit.y - 52) / 750) * 100}%` }}
                  onClick={onAddGoal}
                  aria-label={l('Create your summit goal', 'Buat tujuan puncakmu')}
                >
                  <span className="pw-summit-name">{l('YOUR SUMMIT', 'PUNCAKMU')}</span>
                </button>
              )}

              {/* Up to 3 Fixed Summit Peak Buttons */}
              {summits.map(({ goal, slot, isMainPeak }) => {
                const isFocused = goal.id === focusedGoal?.id;
                return (
                  <button
                    key={goal.id}
                    type="button"
                    className={`pw-summit-node${isFocused ? ' is-focused' : ' is-dim'} align-${slot.labelAlign}`}
                    style={{
                      left: `${(slot.summit.x / 1000) * 100}%`,
                      top: `${((slot.summit.y - 54) / 750) * 100}%`,
                    }}
                    onClick={() => handlePeakClick(goal)}
                    aria-pressed={isFocused}
                    aria-label={
                      isFocused
                        ? l(`Open summit goal: ${goal.title}`, `Buka tujuan puncak: ${goal.title}`)
                        : l(`Focus summit goal: ${goal.title}`, `Fokuskan tujuan puncak: ${goal.title}`)
                    }
                  >
                    <span className="pw-summit-name">
                      {isMainPeak && <Pin size={9} className="pw-summit-pin" aria-hidden="true" />}
                      {goal.title}
                    </span>
                  </button>
                );
              })}

              {/* Pace Marker (shown ONLY when focused goal has a deadline) */}
              {pacePos && paceRatio !== null && journey && (
                <div
                  className="pw-pace-marker"
                  style={{
                    left: `${(pacePos.x / 1000) * 100}%`,
                    top: `${(pacePos.y / 750) * 100}%`,
                  }}
                  aria-label={l(
                    `Pace marker at ${Math.round(paceRatio * 100)}% of deadline elapsed`,
                    `Penanda ritme pada ${Math.round(paceRatio * 100)}% waktu berjalan`,
                  )}
                >
                  <span className="pw-pace-diamond" aria-hidden="true" />
                  <span className="pw-pace-pill">
                    {l(`PACE ${Math.round(paceRatio * 100)}%`, `RITME ${Math.round(paceRatio * 100)}%`)}
                  </span>
                </div>
              )}

              {/* Smoothly gliding Hiker Marker on focused peak */}
              {focusedSummit && (
                <div
                  className="pw-hiker-marker"
                  style={{
                    left: `${(hikerPos.x / 1000) * 100}%`,
                    top: `${(hikerPos.y / 750) * 100}%`,
                  }}
                  data-position={hikerRatio.toFixed(4)}
                  data-steps-banked={formatStepCount(journey?.stepsBanked ?? 0)}
                  aria-label={l(
                    `Current position: ${hikerPct}% along trail${journey ? `, ${formatStepCount(journey.stepsBanked)} habit steps banked` : ''}`,
                    `Posisi saat ini: ${hikerPct}% di jalur${journey ? `, ${formatStepCount(journey.stepsBanked)} langkah kebiasaan tersimpan` : ''}`,
                  )}
                >
                  <span key={`pulse-${journey?.todayLinkedDone ?? 0}-${taskPct}-${focusedGoal?.id ?? ''}`} className="pw-hiker-pulse" aria-hidden="true" />
                  <svg className="pw-hiker-figure" viewBox="0 0 24 44" aria-hidden="true">
                    <circle cx="12" cy="7" r="4" fill="#07080a" stroke="#f0f9b4" strokeOpacity="0.85" strokeWidth="1" />
                    <path
                      d="M 8 13 L 16 13 L 17.5 27 L 6.5 27 Z"
                      fill="#07080a"
                      stroke="#f0f9b4"
                      strokeOpacity="0.7"
                      strokeWidth="0.9"
                    />
                    <rect x="2.6" y="13.5" width="5" height="11.2" rx="2" fill="#07080a" stroke="#d4ff3a" strokeOpacity="0.65" strokeWidth="0.8" />
                    <path d="M 9 27 L 5.5 41 M 15 27 L 18 41" stroke="#07080a" strokeWidth="3.6" strokeLinecap="round" />
                    <path d="M 9 27 L 5.5 41 M 15 27 L 18 41" stroke="#d4ff3a" strokeOpacity="0.65" strokeWidth="0.9" strokeLinecap="round" />
                  </svg>
                  <div className="pw-here-label">
                    <span>{l('YOU', 'KAMU')} · {hikerPct}%</span>
                  </div>
                </div>
              )}

              {/* Tappable Project Milestone Dots (zero cluttered text pills on the mountain!) */}
              {displayProjects.map(item => {
                const isSelected = selectedDot?.kind === 'project' && selectedDot.id === item.project.id;
                return (
                  <button
                    key={item.project.id}
                    type="button"
                    className={`pw-dot-hotspot${isSelected ? ' is-selected' : ''}`}
                    style={{ left: `${(item.pos.x / 1000) * 100}%`, top: `${(item.pos.y / 750) * 100}%` }}
                    onClick={() => setSelectedDot(isSelected ? null : { kind: 'project', id: item.project.id })}
                    aria-pressed={isSelected}
                    aria-label={l(
                      `Select project ${item.project.title}, ${item.percent}% complete`,
                      `Pilih proyek ${item.project.title}, ${item.percent}% selesai`,
                    )}
                  />
                );
              })}

              {/* Tappable Linked Habit Orbs on Today's Ridge */}
              {ridgeHabits.map((habit, idx) => {
                const pt = HABIT_PATH_SLOTS[idx];
                const done = completedHabitIds.has(habit.id);
                const isSelected = selectedDot?.kind === 'habit' && selectedDot.id === habit.id;
                return (
                  <button
                    key={habit.id}
                    type="button"
                    className={`pw-dot-hotspot pw-habit-dot${done ? ' is-done' : ''}${isSelected ? ' is-selected' : ''}`}
                    style={{ left: `${(pt.x / 1000) * 100}%`, top: `${(pt.y / 750) * 100}%` }}
                    onClick={() => {
                      setSelectedDot({ kind: 'habit', id: habit.id });
                      onToggleHabit(habit);
                    }}
                    aria-pressed={done}
                    aria-label={
                      done
                        ? l(`Uncheck habit ${habit.name}`, `Batalkan kebiasaan ${habit.name}`)
                        : l(`Complete habit ${habit.name}`, `Selesaikan kebiasaan ${habit.name}`)
                    }
                  />
                );
              })}

              {/* Subtle bottom-right Today's Ridge caption */}
              <div className="pw-terrain-caption">
                <span className="pw-caption-rule" aria-hidden="true" />
                <span>
                  {journey && journey.todayLinkedDue > 0
                    ? l(
                        `TODAY'S RIDGE · ${formatStepCount(journey.todayStep)}/1 STEP`,
                        `JALUR HARI INI · ${formatStepCount(journey.todayStep)}/1 LANGKAH`,
                      )
                    : l('TAP A PEAK OR DOT', 'KETUK PUNCAK ATAU TITIK')}
                  <br />
                  {journey && journey.todayLinkedDue > 0
                    ? l(
                        `${journey.todayLinkedDone}/${journey.todayLinkedDue} LINKED HABITS`,
                        `${journey.todayLinkedDone}/${journey.todayLinkedDue} KEBIASAAN TERHUBUNG`,
                      )
                    : l('TO INSPECT PROGRESS.', 'UNTUK MELIHAT PROGRES.')}
                </span>
              </div>
            </div>
          </div>

          {/* ONE Compact Detail Card below the mountain for tapped dots */}
          <div className="pw-inspector-card" aria-live="polite">
            {selectedProject ? (
              <>
                <div className="pw-inspector-copy">
                  <span className="pw-inspector-kicker">{l('PROJECT ON PATH', 'PROYEK DI JALUR')}</span>
                  <strong>{selectedProject.project.title}</strong>
                  <small>
                    {l(
                      `${selectedProject.percent}% complete · ${selectedProject.done}/${selectedProject.total} tasks`,
                      `${selectedProject.percent}% selesai · ${selectedProject.done}/${selectedProject.total} tugas`,
                    )}
                  </small>
                </div>
                <button type="button" className="pw-inspector-action" onClick={handleProjectClick}>
                  {l('Open', 'Buka')} <ArrowUpRight size={13} aria-hidden="true" />
                </button>
              </>
            ) : selectedHabit ? (
              <>
                <div className="pw-inspector-copy">
                  <span className="pw-inspector-kicker">{l("TODAY'S RIDGE STEP", 'LANGKAH JALUR HARI INI')}</span>
                  <strong>{selectedHabit.name}</strong>
                  <small>
                    {completedHabitIds.has(selectedHabit.id)
                      ? l('Completed today · counted toward your step', 'Selesai hari ini · dihitung ke langkahmu')
                      : l('Due today · tap to bank part of today’s step', 'Jadwal hari ini · ketuk untuk menabung langkah')}
                  </small>
                </div>
                <button
                  type="button"
                  className={`pw-inspector-action${completedHabitIds.has(selectedHabit.id) ? ' is-done' : ''}`}
                  onClick={() => onToggleHabit(selectedHabit)}
                >
                  {completedHabitIds.has(selectedHabit.id) ? l('Undo', 'Batal') : l('Complete', 'Selesai')}
                </button>
              </>
            ) : (
              <>
                <div className="pw-inspector-copy">
                  <span className="pw-inspector-kicker">
                    {summits.length > 1
                      ? l(`${summits.length} SUMMITS VISIBLE`, `${summits.length} PUNCAK TERLIHAT`)
                      : l('MOUNTAIN MAP', 'PETA GUNUNG')}
                  </span>
                  <strong>
                    {focusedGoal
                      ? l(
                          `${displayProjects.length} ${displayProjects.length === 1 ? 'project' : 'projects'} · ${ridgeHabits.length} ${ridgeHabits.length === 1 ? 'habit' : 'habits'} on today’s ridge`,
                          `${displayProjects.length} proyek · ${ridgeHabits.length} kebiasaan di jalur hari ini`,
                        )
                      : l('Add a goal to place your first peak.', 'Tambah tujuan untuk menempatkan puncak pertamamu.')}
                  </strong>
                </div>
                {summits.length > 1 && (
                  <button type="button" className="pw-inspector-action is-ghost" onClick={onOpenGoals}>
                    {l('All goals', 'Semua')}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Compact Action & Rhythm Strip */}
      <div className="pw-bottom-strip">
        <button type="button" className="pw-next-bar" onClick={handleNextStepClick}>
          <span className="pw-next-icon" aria-hidden="true">
            <ArrowUpRight size={18} />
          </span>
          <span className="pw-next-copy">
            <span className="pw-next-label">{l('NEXT STEP', 'LANGKAH BERIKUTNYA')}</span>
            <strong className="pw-next-title">
              {nextTask ? nextTask.title : l('Choose the one action that matters now', 'Pilih satu langkah penting hari ini')}
            </strong>
          </span>
          <ChevronRight size={18} className="pw-next-chevron" aria-hidden="true" />
        </button>

        <div className="pw-stats-row">
          <button type="button" className="pw-stat-item" onClick={onOpenGoals}>
            <strong>{pad2(allActiveGoals.length)}</strong>
            <span>{allActiveGoals.length === 1 ? l('GOAL', 'TUJUAN') : l('GOALS', 'TUJUAN')}</span>
          </button>
          <span className="pw-stat-divider" aria-hidden="true" />
          <button type="button" className="pw-stat-item" onClick={handleProjectClick}>
            <strong>{pad2(activeProjectsCount)}</strong>
            <span>{activeProjectsCount === 1 ? l('PROJECT', 'PROYEK') : l('PROJECTS', 'PROYEK')}</span>
          </button>
          <span className="pw-stat-divider" aria-hidden="true" />
          <button type="button" className="pw-stat-item" onClick={onAddTask}>
            <strong>{pad2(openTasksCount)}</strong>
            <span>{l('OPEN TASKS', 'TUGAS TERBUKA')}</span>
          </button>
        </div>

        <div className="pw-rhythm-card">
          <button
            type="button"
            className="pw-rhythm-summary"
            onClick={() => setShowHabitDrawer(v => !v)}
            aria-expanded={showHabitDrawer}
          >
            <div className="pw-rhythm-copy">
              <span className="pw-rhythm-kicker">{l('DAILY RHYTHM', 'RITME HARIAN')}</span>
              <h2 className="pw-rhythm-headline">{l('Every habit is a step forward.', 'Setiap kebiasaan adalah satu langkah maju.')}</h2>
            </div>
            <div className="pw-rhythm-right">
              <div className="pw-rhythm-counter">
                <strong>
                  <span>{pad2(doneRhythmHabits)}</span>/{pad2(rhythmItems.length)}
                </strong>
                <small>{l('HABITS DONE TODAY', 'KEBIASAAN HARI INI')}</small>
              </div>
              <span
                className={`pw-rhythm-ring${rhythmItems.length > 0 && doneRhythmHabits === rhythmItems.length ? ' is-complete' : ''}`}
                aria-hidden="true"
              >
                <Check size={18} />
              </span>
            </div>
          </button>

          {showHabitDrawer && (
            <div className="pw-rhythm-drawer" role="group" aria-label={l('Today scheduled habits', 'Kebiasaan terjadwal hari ini')}>
              {rhythmItems.length > 0 ? (
                rhythmItems.map(({ habit, isStepHabit }) => {
                  const done = completedHabitIds.has(habit.id);
                  return (
                    <button
                      key={habit.id}
                      type="button"
                      className={`pw-drawer-habit${done ? ' is-done' : ''}`}
                      onClick={() => onToggleHabit(habit)}
                      aria-pressed={done}
                    >
                      <span className="pw-drawer-check">{done && <Check size={12} />}</span>
                      <span className="pw-drawer-label">{habit.name}</span>
                      <small className={`pw-drawer-tag${isStepHabit ? ' is-step' : ''}`}>
                        {isStepHabit ? l('Step', 'Langkah') : l('Core', 'Inti')}
                      </small>
                    </button>
                  );
                })
              ) : (
                <div className="pw-drawer-empty">
                  <Plus size={14} />
                  <span>{l('No habits scheduled today.', 'Tidak ada kebiasaan terjadwal hari ini.')}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
