import { useMemo, useState } from 'react';
import { ArrowUpRight, Check, ChevronRight, Compass, Plus } from 'lucide-react';
import mountainBackdrop from '../assets/images/inpursuit_mountain_backdrop_1798132139104.jpg';
import type { AppData, Goal, Habit, Task } from '../types';
import { getGoalProgress } from '../utils/intelligence';
import { isHabitScheduledOnDate } from '../utils/habitUtils';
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

// Coordinate geometry tuned to the 4:3 dark mountain backdrop (1000x750):
// Rocky foreground ridge on bottom-left (~255, 472) rising through valleys to summit peak (648, 180)
const SUMMIT: Point = { x: 648, y: 180 };

// Winding main trail up the mountain ridge to the summit
const MAIN_TRAIL_WAYPOINTS: Point[] = [
  { x: 112, y: 585 },
  { x: 175, y: 525 }, // Rocky outcrop base
  { x: 255, y: 472 }, // Foreground ridge crest
  { x: 355, y: 422 }, // Lower slope
  { x: 485, y: 372 }, // Mid valley sweep
  { x: 632, y: 325 }, // Right bend near mist
  { x: 582, y: 268 }, // Upper switchback
  { x: 648, y: 180 }, // Summit flag
];

const PROJECT_NODE_SLOTS: Array<{
  pos: Point;
  branchTo: Point;
  labelSide: 'left' | 'right';
}> = [
  { pos: { x: 355, y: 422 }, branchTo: { x: 400, y: 398 }, labelSide: 'left' },
  { pos: { x: 470, y: 332 }, branchTo: { x: 632, y: 325 }, labelSide: 'left' },
  { pos: { x: 582, y: 268 }, branchTo: { x: 615, y: 224 }, labelSide: 'left' },
];

// Secondary sweeping habit ridge path across the lower foreground flank
const HABIT_PATH_SLOTS: Point[] = [
  { x: 300, y: 505 },
  { x: 402, y: 474 },
  { x: 486, y: 446 },
  { x: 572, y: 416 },
  { x: 660, y: 390 },
  { x: 742, y: 368 },
];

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
    const dx = points[i + 1].x - points[i].x;
    const dy = points[i + 1].y - points[i].y;
    const len = Math.hypot(dx, dy);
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

function parseUtcDate(isoOrDate: string): number | null {
  const match = isoOrDate.slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const [, y, m, d] = match;
  return Date.UTC(Number(y), Number(m) - 1, Number(d));
}

function computeGoalDistance(goal: Goal | null, today: string): {
  hasDeadline: boolean;
  daysRemaining: number | null;
  totalDays: number | null;
} {
  if (!goal?.targetDate) {
    return { hasDeadline: false, daysRemaining: null, totalDays: null };
  }
  const todayMs = parseUtcDate(today);
  const targetMs = parseUtcDate(goal.targetDate);
  if (todayMs === null || targetMs === null) {
    return { hasDeadline: false, daysRemaining: null, totalDays: null };
  }
  const startMs = parseUtcDate(goal.createdAt) ?? todayMs;
  const msPerDay = 86_400_000;
  const daysRemaining = Math.round((targetMs - todayMs) / msPerDay);
  const totalDays = Math.max(1, Math.round((targetMs - startMs) / msPerDay));
  return { hasDeadline: true, daysRemaining, totalDays };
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

  const activeGoals = useMemo(
    () =>
      data.goals
        .filter(goal => goal.status === 'active')
        .sort((a, b) => {
          if (a.targetDate && b.targetDate) return a.targetDate.localeCompare(b.targetDate);
          if (a.targetDate) return -1;
          if (b.targetDate) return 1;
          return a.createdAt.localeCompare(b.createdAt);
        }),
    [data.goals],
  );

  const primaryGoal = activeGoals[0] ?? null;
  const goalProgress = useMemo(
    () => (primaryGoal ? getGoalProgress(primaryGoal, data.projects, data.tasks) : null),
    [data.projects, data.tasks, primaryGoal],
  );
  const distance = useMemo(() => computeGoalDistance(primaryGoal, today), [primaryGoal, today]);

  // Up to 3 active projects linked to primary goal (falling back to top active projects if none are explicitly linked)
  const displayProjects = useMemo(() => {
    const allActive = data.projects.filter(p => p.status === 'active');
    const linked = primaryGoal ? allActive.filter(p => p.goalId === primaryGoal.id) : allActive;
    const pool = linked.length > 0 ? linked : allActive;
    return pool.slice(0, 3).map((project, idx) => {
      const projTasks = data.tasks.filter(t => t.projectId === project.id && t.status !== 'skipped');
      const done = projTasks.filter(t => t.status === 'done').length;
      const pct = projTasks.length > 0 ? Math.round((done / projTasks.length) * 100) : 0;
      return {
        project,
        done,
        total: projTasks.length,
        percent: pct,
        slot: PROJECT_NODE_SLOTS[idx] ?? PROJECT_NODE_SLOTS[0],
      };
    });
  }, [data.projects, data.tasks, primaryGoal]);

  const scheduledHabits = useMemo(
    () => data.habits.filter(h => h.active && isHabitScheduledOnDate(h, today)),
    [data.habits, today],
  );
  const completedHabitIds = useMemo(
    () => new Set(data.habitLogs.filter(log => log.date === today && log.status === 'done').map(log => log.habitId)),
    [data.habitLogs, today],
  );
  const doneHabits = scheduledHabits.filter(h => completedHabitIds.has(h.id)).length;
  const openTasksCount = data.tasks.filter(t => t.status === 'todo').length;
  const activeProjectsCount = data.projects.filter(p => p.status === 'active').length;

  const nextTask: Task | null = useMemo(() => {
    const open = data.tasks.filter(t => t.status === 'todo');
    const linked = primaryGoal
      ? open.filter(t => !t.projectId || displayProjects.some(p => p.project.id === t.projectId))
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
  }, [data.tasks, displayProjects, primaryGoal]);

  // Real model: Goal deadline = distance, Projects = path to complete, Habits = steps that move the hiker!
  const hasTasks = (goalProgress?.totalTasks ?? 0) > 0;
  const hasHabits = scheduledHabits.length > 0;
  const taskPercent = goalProgress?.percent ?? 0;
  const pathRatio = hasTasks ? taskPercent / 100 : 0;
  const habitStepRatio = hasHabits ? doneHabits / scheduledHabits.length : 0;

  // Blend path completion and daily habit steps so EVERY checked habit visibly advances the hiker!
  const hikerRatio = hasTasks && hasHabits
    ? pathRatio * 0.55 + habitStepRatio * 0.45
    : hasHabits
      ? habitStepRatio
      : pathRatio;

  const clampedJourney = Math.max(0, Math.min(1, hikerRatio));
  const hikerT = 0.14 + clampedJourney * 0.84;
  const hikerPos = useMemo(() => samplePolyline(MAIN_TRAIL_WAYPOINTS, hikerT), [hikerT]);
  const mainTrailFullPath = useMemo(() => buildSmoothPath(MAIN_TRAIL_WAYPOINTS), []);
  const mainTrailDonePath = useMemo(() => buildPartialPolylinePath(MAIN_TRAIL_WAYPOINTS, hikerT), [hikerT]);

  // Secondary curved habit path along the lower foreground ridge
  const habitTrailPoints = useMemo(() => {
    const count = Math.min(scheduledHabits.length, HABIT_PATH_SLOTS.length);
    if (count === 0) return HABIT_PATH_SLOTS.slice(0, 3);
    return [{ x: 175, y: 525 }, ...HABIT_PATH_SLOTS.slice(0, count)];
  }, [scheduledHabits.length]);
  const habitTrailPath = useMemo(() => buildSmoothPath(habitTrailPoints), [habitTrailPoints]);

  const distanceLabel = distance.hasDeadline && distance.daysRemaining !== null
    ? distance.daysRemaining > 0
      ? l(`${distance.daysRemaining} days left`, `${distance.daysRemaining} hari lagi`)
      : distance.daysRemaining === 0
        ? l('Summit day', 'Hari puncak')
        : l(`${Math.abs(distance.daysRemaining)}d past deadline`, `Lewat ${Math.abs(distance.daysRemaining)} hari`)
    : l('Open horizon', 'Tanpa tenggat');

  const summitSubLabel = distance.hasDeadline && distance.daysRemaining !== null
    ? distance.daysRemaining > 0
      ? l(`${distance.daysRemaining}D DISTANCE`, `JARAK ${distance.daysRemaining}H`)
      : distance.daysRemaining === 0
        ? l('DUE TODAY', 'HARI INI')
        : l(`${Math.abs(distance.daysRemaining)}D OVER`, `+${Math.abs(distance.daysRemaining)}H`)
    : null;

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
      {/* Top Hero Header */}
      <div className="pw-hero-copy">
        {primaryGoal ? (
          <>
            <div className="pw-eyebrow-row">
              <span className="pw-eyebrow-chip">
                <span className="pw-eyebrow-dot" aria-hidden="true" />
                {l('SUMMIT DISTANCE', 'JARAK PUNCAK')} · {distanceLabel.toUpperCase()}
              </span>
            </div>
            <h1 className="pw-title">
              {primaryGoal.title}
              <span>.</span>
            </h1>
            <p className="pw-subtitle">
              {primaryGoal.outcome || l('Projects form the path. Daily habits move you forward.', 'Proyek membentuk jalurnya. Kebiasaan harian melangkahkanmu maju.')}
            </p>
            <div className="pw-progress-block">
              <div className="pw-progress-head">
                <span className="pw-progress-label">
                  {l('PATH PROGRESS', 'PROGRES JALUR')}
                  {hasHabits ? ` · ${l(`${pad2(doneHabits)}/${pad2(scheduledHabits.length)} STEPS`, `${pad2(doneHabits)}/${pad2(scheduledHabits.length)} LANGKAH`)}` : ''}
                </span>
                <strong className="pw-progress-pct">{taskPercent}%</strong>
              </div>
              <div className="pw-progress-track">
                <span
                  className="pw-progress-fill"
                  style={{ width: `${Math.max(clampedJourney > 0 ? 4 : 0, Math.round(clampedJourney * 100))}%` }}
                />
              </div>
            </div>
            <div className="pw-hero-actions">
              <button
                type="button"
                className="pw-explore-pill"
                onClick={() => onOpenGoal(primaryGoal.id)}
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
                'Set a goal deadline for distance, projects for the path, and habits for every step forward.',
                'Tetapkan tenggat tujuan sebagai jarak, proyek sebagai jalur, dan kebiasaan sebagai setiap langkah.',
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
            {l(
              'DEADLINE IS THE DISTANCE. PROJECTS ARE THE PATH. HABITS ARE THE STEPS.',
              'TENGGAT ADALAH JARAK. PROYEK ADALAH JALUR. KEBIASAAN ADALAH LANGKAH.',
            )}
          </span>
        </div>
      </div>

      {/* THE LIVING MOUNTAIN WORLD */}
      <div className="pw-mountain-stage" aria-label={l('Interactive mountain journey map', 'Peta perjalanan gunung interaktif')}>
        <img
          src={mountainBackdrop}
          alt=""
          aria-hidden="true"
          className="pw-mountain-img"
        />
        <div className="pw-mountain-vignette" aria-hidden="true" />

        {/* Live SVG Trails, Glowing Orbs & Summit Flag */}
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
              <stop offset="0%" stopColor="#f2ff9a" stopOpacity="0.9" />
              <stop offset="45%" stopColor="#d4ff3a" stopOpacity="0.35" />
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

          {/* Summit Aura */}
          <circle cx={SUMMIT.x} cy={SUMMIT.y} r="72" fill="url(#pw-summit-aura)" />

          {/* Lower dashed habit ridge trail */}
          {habitTrailPath && (
            <>
              <path
                d={habitTrailPath}
                fill="none"
                stroke="#d4ff3a"
                strokeOpacity="0.24"
                strokeWidth="3.5"
                filter="url(#pw-soft-glow)"
              />
              <path
                d={habitTrailPath}
                fill="none"
                stroke="#e8f59f"
                strokeOpacity="0.58"
                strokeWidth="1.6"
                strokeDasharray="6 7"
              />
            </>
          )}

          {/* Main winding trail to summit (remaining dashed path) */}
          <path
            d={mainTrailFullPath}
            fill="none"
            stroke="#e9f49e"
            strokeOpacity="0.46"
            strokeWidth="2"
            strokeDasharray="8 9"
          />

          {/* Soft ambient glow along the trail */}
          <path
            d={mainTrailFullPath}
            fill="none"
            stroke="#d4ff3a"
            strokeOpacity="0.16"
            strokeWidth="10"
            filter="url(#pw-soft-glow)"
          />

          {/* Solid lit completed segment up to the hiker */}
          {mainTrailDonePath && (
            <path
              d={mainTrailDonePath}
              fill="none"
              stroke="#ecff7e"
              strokeWidth="3.2"
              strokeLinecap="round"
              filter="url(#pw-soft-glow)"
            />
          )}

          {/* Starting ridge beacon */}
          <circle cx="175" cy="525" r="14" fill="url(#pw-node-aura)" opacity="0.65" />
          <circle cx="175" cy="525" r="5" fill="#d4ff3a" />

          {/* Project branch dashed connector lines to main winding trail */}
          {displayProjects.map(item => (
            <line
              key={`branch-${item.project.id}`}
              x1={item.slot.pos.x}
              y1={item.slot.pos.y}
              x2={item.slot.branchTo.x}
              y2={item.slot.branchTo.y}
              stroke="#e9f49e"
              strokeOpacity="0.58"
              strokeWidth="1.5"
              strokeDasharray="5 5"
            />
          ))}

          {/* Summit Glowing Flag */}
          <g transform={`translate(${SUMMIT.x}, ${SUMMIT.y})`} filter="url(#pw-soft-glow)">
            <line x1="0" y1="0" x2="0" y2="-46" stroke="#f9ffbe" strokeWidth="2.4" strokeLinecap="round" />
            <path
              d="M 0 -46 C 12 -49, 22 -41, 34 -44 L 31 -22 C 20 -20, 11 -26, 0 -23 Z"
              fill="#ecff75"
            />
          </g>

          {/* Connector line from summit flag to Summit card */}
          <line x1={SUMMIT.x + 34} y1={SUMMIT.y - 34} x2={SUMMIT.x + 62} y2={SUMMIT.y - 34} stroke="#f2ff9e" strokeOpacity="0.58" strokeWidth="1.3" />

          {/* Glowing Orbs for Project Milestones */}
          {displayProjects.map(item => (
            <g key={`orb-${item.project.id}`}>
              <circle cx={item.slot.pos.x} cy={item.slot.pos.y} r="22" fill="url(#pw-node-aura)" opacity="0.85" />
              <circle cx={item.slot.pos.x} cy={item.slot.pos.y} r="10.5" fill="#090b0f" fillOpacity="0.78" stroke="#f4ffaa" strokeWidth="1.8" />
              <circle cx={item.slot.pos.x} cy={item.slot.pos.y} r="5.5" fill="#f7ffd1" />
            </g>
          ))}

          {/* Glowing Orbs for Daily Habits */}
          {scheduledHabits.slice(0, HABIT_PATH_SLOTS.length).map((habit, idx) => {
            const pt = HABIT_PATH_SLOTS[idx];
            const done = completedHabitIds.has(habit.id);
            return (
              <g key={`h-orb-${habit.id}`}>
                <circle cx={pt.x} cy={pt.y} r={done ? 18 : 13} fill="url(#pw-node-aura)" opacity={done ? 0.92 : 0.4} />
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r="8"
                  fill={done ? '#d4ff3a' : '#090b0f'}
                  stroke="#e7f78e"
                  strokeOpacity={done ? 1 : 0.72}
                  strokeWidth="1.6"
                />
                {done && <circle cx={pt.x} cy={pt.y} r="3.4" fill="#000" />}
              </g>
            );
          })}
        </svg>

        {/* Interactive HTML Overlays (Crisp Typography, Smooth Hiker Glide & Accessible Hit Areas) */}
        <div className="pw-overlay-layer">
          {/* Interactive Summit Goal Label */}
          <button
            type="button"
            className="pw-summit-card"
            style={{ left: `${((SUMMIT.x + 62) / 1000) * 100}%`, top: `${((SUMMIT.y - 54) / 750) * 100}%` }}
            onClick={() => (primaryGoal ? onOpenGoal(primaryGoal.id) : onAddGoal())}
            aria-label={
              primaryGoal
                ? l(`Open summit goal: ${primaryGoal.title}`, `Buka tujuan puncak: ${primaryGoal.title}`)
                : l('Create your summit goal', 'Buat tujuan puncakmu')
            }
          >
            <span className="pw-summit-title">{primaryGoal ? primaryGoal.title.toUpperCase() : l('YOUR SUMMIT', 'PUNCAKMU')}</span>
            {summitSubLabel && <span className="pw-summit-distance">{summitSubLabel}</span>}
          </button>

          {/* Animated HTML Hiker Marker — glides smoothly up the trail EVERY time a habit or task is checked! */}
          <div
            className="pw-hiker-marker"
            style={{
              left: `${(hikerPos.x / 1000) * 100}%`,
              top: `${(hikerPos.y / 750) * 100}%`,
            }}
            data-step-count={doneHabits}
            aria-label={l(
              `Current position: ${Math.round(clampedJourney * 100)}% along trail, ${doneHabits} of ${scheduledHabits.length} habit steps completed today`,
              `Posisi saat ini: ${Math.round(clampedJourney * 100)}% di jalur, ${doneHabits} dari ${scheduledHabits.length} langkah kebiasaan selesai hari ini`,
            )}
          >
            <span key={`pulse-${doneHabits}-${taskPercent}`} className="pw-hiker-pulse" aria-hidden="true" />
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
              <span>{l('YOU ARE HERE', 'KAMU DI SINI')}</span>
              {hasHabits && (
                <small>{l(`STEP ${pad2(doneHabits)}/${pad2(scheduledHabits.length)}`, `LANGKAH ${pad2(doneHabits)}/${pad2(scheduledHabits.length)}`)}</small>
              )}
            </div>
          </div>

          {/* Interactive Project Milestone Labels */}
          {displayProjects.map(item => {
            const leftPct = (item.slot.pos.x / 1000) * 100;
            const topPct = (item.slot.pos.y / 750) * 100;
            return (
              <button
                key={item.project.id}
                type="button"
                className={`pw-map-pill pw-project-pill${item.slot.labelSide === 'left' ? ' is-left' : ' is-right'}`}
                style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                onClick={handleProjectClick}
                aria-label={l(
                  `Open project ${item.project.title}, ${item.percent}% complete`,
                  `Buka proyek ${item.project.title}, ${item.percent}% selesai`,
                )}
              >
                <span className="pw-map-pill-title">{item.project.title}</span>
                {item.total > 0 && (
                  <span className="pw-map-pill-sub">
                    {l(`${item.percent}% complete`, `${item.percent}% selesai`)}
                  </span>
                )}
              </button>
            );
          })}

          {/* Interactive Daily Habit Markers (Click directly on the mountain to take a step!) */}
          {scheduledHabits.slice(0, HABIT_PATH_SLOTS.length).map((habit, idx) => {
            const pt = HABIT_PATH_SLOTS[idx];
            const done = completedHabitIds.has(habit.id);
            const leftPct = (pt.x / 1000) * 100;
            const topPct = (pt.y / 750) * 100;
            return (
              <button
                key={habit.id}
                type="button"
                className={`pw-habit-hotspot${done ? ' is-done' : ''}`}
                style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                onClick={() => onToggleHabit(habit)}
                aria-pressed={done}
                aria-label={
                  done
                    ? l(`Uncheck habit ${habit.name}`, `Batalkan kebiasaan ${habit.name}`)
                    : l(`Complete habit ${habit.name}`, `Selesaikan kebiasaan ${habit.name}`)
                }
              >
                <span className="pw-habit-orb-hit" aria-hidden="true" />
                {(idx < 3 || idx === scheduledHabits.slice(0, HABIT_PATH_SLOTS.length).length - 1) && (
                  <span className="pw-map-pill pw-habit-pill">{habit.name}</span>
                )}
              </button>
            );
          })}

          {/* Bottom-right mountain caption */}
          <div className="pw-terrain-caption">
            <span className="pw-caption-rule" aria-hidden="true" />
            <span>
              {l('PROJECTS ARE THE PATH.', 'PROYEK ADALAH JALURNYA.')}
              <br />
              {l('HABITS ARE THE STEPS.', 'KEBIASAAN ADALAH LANGKAHNYA.')}
            </span>
          </div>
        </div>
      </div>

      {/* NEXT STEP ACTION BAR */}
      <button type="button" className="pw-next-bar" onClick={handleNextStepClick}>
        <span className="pw-next-icon" aria-hidden="true">
          <ArrowUpRight size={19} />
        </span>
        <span className="pw-next-copy">
          <span className="pw-next-label">{l('NEXT STEP', 'LANGKAH BERIKUTNYA')}</span>
          <strong className="pw-next-title">
            {nextTask ? nextTask.title : l('Choose the one action that matters now', 'Pilih satu langkah penting hari ini')}
          </strong>
        </span>
        <ChevronRight size={20} className="pw-next-chevron" aria-hidden="true" />
      </button>

      {/* 3-COLUMN MINIMAL STATS */}
      <div className="pw-stats-row">
        <button type="button" className="pw-stat-item" onClick={onOpenGoals}>
          <strong>{pad2(activeGoals.length)}</strong>
          <span>{activeGoals.length === 1 ? l('GOAL', 'TUJUAN') : l('GOALS', 'TUJUAN')}</span>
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

      {/* DAILY RHYTHM FOOTER CARD */}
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
                <span>{pad2(doneHabits)}</span>/{pad2(scheduledHabits.length)}
              </strong>
              <small>{l('STEPS TAKEN TODAY', 'LANGKAH HARI INI')}</small>
            </div>
            <span
              className={`pw-rhythm-ring${scheduledHabits.length > 0 && doneHabits === scheduledHabits.length ? ' is-complete' : ''}`}
              aria-hidden="true"
            >
              <Check size={19} />
            </span>
          </div>
        </button>

        {showHabitDrawer && (
          <div className="pw-rhythm-drawer" role="group" aria-label={l('Today scheduled habits', 'Kebiasaan terjadwal hari ini')}>
            {scheduledHabits.length > 0 ? (
              scheduledHabits.map(habit => {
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
                    <span>{habit.name}</span>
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
    </section>
  );
}
