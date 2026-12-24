import { useMemo, useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, ChevronRight, Compass, Pin, Plus } from 'lucide-react';
import mountainBackdrop from '../assets/images/inpursuit_mountain_backdrop_1798132139104.jpg';
import type { AppData, Goal, Habit, Task } from '../types';
import { isHabitScheduledOnDate } from '../utils/habitUtils';
import {
  computeJourneyProgress,
  formatStepCount,
  getCoreHabits,
  getLinkedStepHabits,
  JOURNEY_HABIT_WEIGHT,
  JOURNEY_PRE_SUMMIT_CAP,
  JOURNEY_TASK_WEIGHT,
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
  onEditProject?: (id: string) => void;
  onOpenGoal: (id: string) => void;
  onAddGoal: () => void;
  onToggleHabit: (habit: Habit) => void;
  onOpenMindArchitecture?: () => void;
  onOpenUltimateGoal?: () => void;
}

interface Point {
  x: number;
  y: number;
}

interface CubicSeg {
  p0: Point;
  c1: Point;
  c2: Point;
  p3: Point;
  len: number;
  samples: Array<{ u: number; dist: number }>;
}

interface PeakSlot {
  id: 'main' | 'left' | 'right';
  summit: Point;
  waypoints: Point[];
  projectTs: number[];
  labelAlign: 'left' | 'center' | 'right' | 'below-right';
  labelOffsetY: number;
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
    labelAlign: 'center',
    labelOffsetY: -54,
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
    labelOffsetY: -54,
  },
  {
    // Peak 2: sunlit right ridge crest (3rd active goal by deadline)
    // Badge sits below-right of the peak crest so it never crowds Peak 0 on narrow phones.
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
    labelAlign: 'below-right',
    labelOffsetY: 16,
  },
];

// Today's ridge: linked non-weekly_count habit orbs sweeping cleanly along the lower foreground flank,
// kept well below Peak 2's dim white trail so the two curves never tangle on mobile or desktop.
const HABIT_PATH_SLOTS: Point[] = [
  { x: 288, y: 548 },
  { x: 374, y: 556 },
  { x: 462, y: 552 },
  { x: 550, y: 540 },
  { x: 636, y: 524 },
  { x: 720, y: 508 },
];

type SelectedDot =
  | { kind: 'project'; id: string }
  | { kind: 'habit'; id: string }
  | null;

const BASE_CAMP: Point = { x: 175, y: 525 };
const HORIZON_STAR: Point = { x: 434, y: 58 };
const ARC_STEPS = 24;

function evalCubic(seg: Pick<CubicSeg, 'p0' | 'c1' | 'c2' | 'p3'>, u: number): Point {
  const m = 1 - u;
  const m2 = m * m;
  const u2 = u * u;
  const b0 = m2 * m;
  const b1 = 3 * m2 * u;
  const b2 = 3 * m * u2;
  const b3 = u2 * u;
  return {
    x: b0 * seg.p0.x + b1 * seg.c1.x + b2 * seg.c2.x + b3 * seg.p3.x,
    y: b0 * seg.p0.y + b1 * seg.c1.y + b2 * seg.c2.y + b3 * seg.p3.y,
  };
}

function evalCubicTangent(seg: Pick<CubicSeg, 'p0' | 'c1' | 'c2' | 'p3'>, u: number): Point {
  const m = 1 - u;
  const b0 = 3 * m * m;
  const b1 = 6 * m * u;
  const b2 = 3 * u * u;
  return {
    x: b0 * (seg.c1.x - seg.p0.x) + b1 * (seg.c2.x - seg.c1.x) + b2 * (seg.p3.x - seg.c2.x),
    y: b0 * (seg.c1.y - seg.p0.y) + b1 * (seg.c2.y - seg.c1.y) + b2 * (seg.p3.y - seg.c2.y),
  };
}

function lerpPt(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/**
 * Build exact Catmull-Rom cubic Bezier segments with arc-length lookup tables.
 * Matches the SVG curve to the sub-pixel in both browsers and jsdom (no DOM getPointAtLength needed).
 */
function buildCubicChain(points: readonly Point[]): CubicSeg[] {
  if (points.length < 2) return [];
  const chain: CubicSeg[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const pm1 = points[i === 0 ? i : i - 1];
    const p0 = points[i];
    const p3 = points[i + 1];
    const p4 = points[i + 2 < points.length ? i + 2 : i + 1];

    const c1: Point = { x: p0.x + (p3.x - pm1.x) / 6, y: p0.y + (p3.y - pm1.y) / 6 };
    const c2: Point = { x: p3.x - (p4.x - p0.x) / 6, y: p3.y - (p4.y - p0.y) / 6 };

    const samples: Array<{ u: number; dist: number }> = [{ u: 0, dist: 0 }];
    let prev = p0;
    let dist = 0;
    for (let s = 1; s <= ARC_STEPS; s += 1) {
      const u = s / ARC_STEPS;
      const pt = evalCubic({ p0, c1, c2, p3 }, u);
      dist += Math.hypot(pt.x - prev.x, pt.y - prev.y);
      samples.push({ u, dist });
      prev = pt;
    }
    chain.push({ p0, c1, c2, p3, len: dist, samples });
  }
  return chain;
}

function locateOnChain(chain: readonly CubicSeg[], t: number): { segIdx: number; u: number } {
  const clamped = Math.max(0, Math.min(1, t));
  if (chain.length === 0) return { segIdx: 0, u: 0 };
  if (clamped <= 0) return { segIdx: 0, u: 0 };
  if (clamped >= 1) return { segIdx: chain.length - 1, u: 1 };

  const totalLen = chain.reduce((sum, seg) => sum + seg.len, 0);
  if (totalLen <= 0) return { segIdx: 0, u: 0 };

  let target = clamped * totalLen;
  for (let i = 0; i < chain.length; i += 1) {
    const seg = chain[i];
    if (target <= seg.len || i === chain.length - 1) {
      for (let s = 1; s < seg.samples.length; s += 1) {
        const a = seg.samples[s - 1];
        const b = seg.samples[s];
        if (target <= b.dist || s === seg.samples.length - 1) {
          const span = b.dist - a.dist;
          const frac = span > 0 ? (target - a.dist) / span : 0;
          return { segIdx: i, u: a.u + (b.u - a.u) * frac };
        }
      }
      return { segIdx: i, u: 1 };
    }
    target -= seg.len;
  }
  return { segIdx: chain.length - 1, u: 1 };
}

function sampleCubicChain(chain: readonly CubicSeg[], t: number): { point: Point; tangent: Point } {
  if (chain.length === 0) return { point: { x: 0, y: 0 }, tangent: { x: 1, y: 0 } };
  const { segIdx, u } = locateOnChain(chain, t);
  const seg = chain[segIdx];
  return {
    point: evalCubic(seg, u),
    tangent: evalCubicTangent(seg, u),
  };
}

function buildFullCubicPath(chain: readonly CubicSeg[]): string {
  if (chain.length === 0) return '';
  let d = `M ${chain[0].p0.x.toFixed(2)} ${chain[0].p0.y.toFixed(2)}`;
  for (const seg of chain) {
    d += ` C ${seg.c1.x.toFixed(2)} ${seg.c1.y.toFixed(2)}, ${seg.c2.x.toFixed(2)} ${seg.c2.y.toFixed(2)}, ${seg.p3.x.toFixed(2)} ${seg.p3.y.toFixed(2)}`;
  }
  return d;
}

/** Exact de Casteljau subdivision so the completed lime path hugs the exact curve up to the hiker's boots. */
function buildPartialCubicPath(chain: readonly CubicSeg[], t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  if (chain.length === 0 || clamped <= 0) return '';
  if (clamped >= 1) return buildFullCubicPath(chain);

  const { segIdx, u } = locateOnChain(chain, clamped);
  let d = `M ${chain[0].p0.x.toFixed(2)} ${chain[0].p0.y.toFixed(2)}`;
  for (let i = 0; i < segIdx; i += 1) {
    const seg = chain[i];
    d += ` C ${seg.c1.x.toFixed(2)} ${seg.c1.y.toFixed(2)}, ${seg.c2.x.toFixed(2)} ${seg.c2.y.toFixed(2)}, ${seg.p3.x.toFixed(2)} ${seg.p3.y.toFixed(2)}`;
  }
  if (u > 0.0005) {
    const seg = chain[segIdx];
    const p01 = lerpPt(seg.p0, seg.c1, u);
    const p12 = lerpPt(seg.c1, seg.c2, u);
    const p23 = lerpPt(seg.c2, seg.p3, u);
    const p012 = lerpPt(p01, p12, u);
    const p123 = lerpPt(p12, p23, u);
    const p0123 = lerpPt(p012, p123, u);
    d += ` C ${p01.x.toFixed(2)} ${p01.y.toFixed(2)}, ${p012.x.toFixed(2)} ${p012.y.toFixed(2)}, ${p0123.x.toFixed(2)} ${p0123.y.toFixed(2)}`;
  }
  return d;
}

const PEAK_CHAINS: readonly CubicSeg[][] = PEAK_SLOTS.map(slot => buildCubicChain(slot.waypoints));
const PEAK_FULL_PATHS: readonly string[] = PEAK_CHAINS.map(chain => buildFullCubicPath(chain));

const pad2 = (n: number) => String(n).padStart(2, '0');

export function PursuitWorldView({
  data,
  today,
  onAddTask,
  onEditTask,
  onOpenGoals,
  onOpenProjects,
  onEditProject,
  onOpenGoal,
  onAddGoal,
  onToggleHabit,
  onOpenUltimateGoal,
}: PursuitWorldViewProps) {
  const { l } = useLanguage();
  const [showHabitDrawer, setShowHabitDrawer] = useState(false);
  const [showFormula, setShowFormula] = useState(false);
  const [focusedGoalId, setFocusedGoalId] = useState<string | null>(null);
  const [selectedDot, setSelectedDot] = useState<SelectedDot>(null);

  const allActiveGoals = useMemo(
    () => data.goals.filter(goal => goal.status === 'active'),
    [data.goals],
  );
  const hiddenGoalsCount = Math.max(0, allActiveGoals.length - MAX_VISIBLE_SUMMITS);

  // Up to MAX_VISIBLE_SUMMITS (3) goals pinned to fixed peaks (main summit first, then by deadline).
  const summits = useMemo(
    () =>
      selectVisibleSummits(data.goals, MAX_VISIBLE_SUMMITS).map((goal, index) => ({
        goal,
        slot: PEAK_SLOTS[index],
        chain: PEAK_CHAINS[index],
        fullPath: PEAK_FULL_PATHS[index],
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

  // All project IDs linked to the focused goal (for strict NEXT STEP scoping).
  const focusedGoalProjectIds = useMemo(() => {
    if (!focusedGoal) return new Set<string>();
    return new Set(data.projects.filter(p => p.goalId === focusedGoal.id).map(p => p.id));
  }, [data.projects, focusedGoal]);

  // Real projects linked to the focused goal placed precisely on the cubic Bezier trail.
  const displayProjects = useMemo(() => {
    if (!focusedSummit) return [];
    const linked = data.projects.filter(p => p.status === 'active' && p.goalId === focusedSummit.goal.id);
    return linked.slice(0, 3).map((project, idx) => {
      const projTasks = data.tasks.filter(t => t.projectId === project.id && t.status !== 'skipped');
      const done = projTasks.filter(t => t.status === 'done').length;
      const pct = projTasks.length > 0 ? Math.round((done / projTasks.length) * 100) : 0;
      const t = focusedSummit.slot.projectTs[idx] ?? 0.5;
      const pos = sampleCubicChain(focusedSummit.chain, t).point;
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

  // Strict per-goal NEXT STEP scoping: never borrow a task from an unrelated goal.
  const nextTask: Task | null = useMemo(() => {
    const open = data.tasks.filter(t => t.status === 'todo');
    const pool = focusedGoal
      ? open.filter(t => t.projectId !== null && focusedGoalProjectIds.has(t.projectId))
      : open;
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
  }, [data.tasks, focusedGoal, focusedGoalProjectIds]);

  // Focused trail geometry (exact cubic Bezier curve + de Casteljau lit segment)
  const activeChain = focusedSummit?.chain ?? PEAK_CHAINS[0];
  const hikerRatio = journey?.position ?? 0;
  const hikerT = 0.14 + hikerRatio * 0.84;
  const hikerSample = useMemo(() => sampleCubicChain(activeChain, hikerT), [activeChain, hikerT]);
  const hikerPos = hikerSample.point;
  // Flip climber silhouette left when climbing right-to-left (or on the upper-left switchback)
  const hikerFaceLeft = hikerSample.tangent.x < -0.15;
  const hikerPct = Math.round(hikerRatio * 100);

  const paceRatio = journey?.hasDeadline ? journey.paceRatio : null;
  const paceT = paceRatio !== null ? 0.14 + paceRatio * 0.84 : null;
  const pacePos = useMemo(
    () => (paceT !== null ? sampleCubicChain(activeChain, paceT).point : null),
    [activeChain, paceT],
  );

  const focusedFullPath = focusedSummit?.fullPath ?? PEAK_FULL_PATHS[0];
  const focusedDonePath = useMemo(() => buildPartialCubicPath(activeChain, hikerT), [activeChain, hikerT]);

  // Today's ridge path (exact smooth cubic curve passing through every habit orb)
  const ridgeHabits = linkedTodayHabits.slice(0, HABIT_PATH_SLOTS.length);
  const habitTrailPath = useMemo(() => {
    if (ridgeHabits.length === 0) return '';
    const pts = [BASE_CAMP, ...HABIT_PATH_SLOTS.slice(0, ridgeHabits.length)];
    return buildFullCubicPath(buildCubicChain(pts));
  }, [ridgeHabits.length]);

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

  // Breakdown values for tap-to-explain formula popover
  const formulaTaskWeight = journey
    ? journey.hasDeadline
      ? journey.mode === 'combined'
        ? JOURNEY_TASK_WEIGHT
        : journey.mode === 'tasks_only'
          ? 1
          : 0
      : journey.totalTasks > 0
        ? 1
        : 0
    : 0;
  const formulaHabitWeight = journey && journey.hasDeadline
    ? journey.mode === 'combined'
      ? JOURNEY_HABIT_WEIGHT
      : journey.mode === 'habits_only'
        ? 1
        : 0
    : 0;
  const formulaTaskContrib = journey ? Math.round(journey.taskRatio * formulaTaskWeight * 100) : 0;
  const formulaHabitContrib = journey && journey.habitShare !== null
    ? Math.round(journey.habitShare * formulaHabitWeight * 100)
    : 0;
  const isCappedPreSummit = Boolean(
    journey
      && focusedGoal?.status !== 'completed'
      && journey.hasDeadline
      && (
        (journey.mode === 'combined' && journey.taskRatio < 1 && (formulaTaskContrib + formulaHabitContrib) > Math.round(JOURNEY_PRE_SUMMIT_CAP * 100))
        || (journey.mode === 'habits_only' && (journey.habitShare ?? 0) > JOURNEY_PRE_SUMMIT_CAP)
      ),
  );

  // Subtle horizon sight-line connecting ONLY the focused peak's flag tip to the distant Ultimate Goal star.
  const ultimateGoal = data.ultimateGoal;
  const hasUltimateGoal = Boolean(
    ultimateGoal && (ultimateGoal.statement.trim() || ultimateGoal.pillars.length > 0),
  );
  const ultimatePreview = ultimateGoal?.pillars.length
    ? ultimateGoal.pillars.slice(0, 3).join(' · ')
    : ultimateGoal?.statement ?? '';

  const horizonRayPath = useMemo(() => {
    if (!focusedSummit) return '';
    const flagHeight = focusedSummit.slot.summit.y - 46;
    const fx = focusedSummit.slot.summit.x;
    const fy = flagHeight;
    const cx = (fx + HORIZON_STAR.x) / 2;
    const cy = Math.min(fy, HORIZON_STAR.y) - 24;
    return `M ${fx.toFixed(1)} ${fy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)}, ${HORIZON_STAR.x} ${HORIZON_STAR.y}`;
  }, [focusedSummit]);

  const handlePeakClick = (goal: Goal) => {
    if (focusedGoal?.id === goal.id) {
      onOpenGoal(goal.id);
    } else {
      setFocusedGoalId(goal.id);
      setSelectedDot(null);
      setShowFormula(false);
    }
  };

  const handleProjectListClick = () => {
    if (onOpenProjects) onOpenProjects();
    else onOpenGoals();
  };

  const handleOpenSelectedProject = (projectId: string) => {
    if (onEditProject) onEditProject(projectId);
    else handleProjectListClick();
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
              {onOpenUltimateGoal && (
                <button
                  type="button"
                  className={`pw-ultimate-link${hasUltimateGoal ? ' is-set' : ''}`}
                  onClick={onOpenUltimateGoal}
                  aria-label={
                    hasUltimateGoal
                      ? l(`Open Ultimate Goal: ${ultimateGoal?.statement || ultimatePreview}`, `Buka Tujuan Akhir: ${ultimateGoal?.statement || ultimatePreview}`)
                      : l('Set your Ultimate Goal', 'Tetapkan Tujuan Akhirmu')
                  }
                >
                  <span className="pw-ultimate-star" aria-hidden="true" />
                  <span className="pw-ultimate-text">
                    {hasUltimateGoal
                      ? `${l('ULTIMATE', 'AKHIR')} · ${ultimatePreview}`
                      : l('SET ULTIMATE GOAL', 'TETAPKAN TUJUAN AKHIR')}
                  </span>
                </button>
              )}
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

              {/* Journey Position & Pace Progress Bar (tap header to reveal formula breakdown) */}
              <div className="pw-progress-block">
                <button
                  type="button"
                  className="pw-progress-toggle"
                  onClick={() => setShowFormula(v => !v)}
                  aria-expanded={showFormula}
                  aria-label={l('Toggle trail position formula breakdown', 'Tampilkan rincian rumus posisi jalur')}
                >
                  <span className="pw-progress-label">
                    {l('TRAIL POSITION', 'POSISI JALUR')}
                    {paceLabelText ? ` · ${paceLabelText.toUpperCase()}` : ''}
                    <ChevronDown size={12} className={`pw-formula-caret${showFormula ? ' is-open' : ''}`} aria-hidden="true" />
                  </span>
                  <strong className="pw-progress-pct">{hikerPct}%</strong>
                </button>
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

                {showFormula && (
                  <div className="pw-formula-box" role="region" aria-label={l('Trail position breakdown', 'Rincian posisi jalur')}>
                    <div className="pw-formula-row">
                      <span>{l('Tasks', 'Tugas')}</span>
                      <b>
                        {taskPct}% ({journey.completedTasks}/{journey.totalTasks})
                        {formulaTaskWeight > 0 ? ` × ${formulaTaskWeight} = ${formulaTaskContrib}%` : ''}
                      </b>
                    </div>
                    <div className="pw-formula-row">
                      <span>{l('Steps', 'Langkah')}</span>
                      <b>
                        {journey.stepTarget !== null
                          ? `${formatStepCount(journey.stepsBanked)}/${journey.stepTarget}${formulaHabitWeight > 0 ? ` × ${formulaHabitWeight} = ${formulaHabitContrib}%` : ''}`
                          : l(`${formatStepCount(journey.stepsBanked)} (running count)`, `${formatStepCount(journey.stepsBanked)} (hitungan berjalan)`)}
                      </b>
                    </div>
                    {journey.hasDeadline && paceRatio !== null && (
                      <div className="pw-formula-row">
                        <span>{l('Pace', 'Ritme')}</span>
                        <b>
                          {l(
                            `Day ${journey.daysElapsed}/${journey.totalDays} (${Math.round(paceRatio * 100)}%)`,
                            `Hari ${journey.daysElapsed}/${journey.totalDays} (${Math.round(paceRatio * 100)}%)`,
                          )}
                        </b>
                      </div>
                    )}
                    {isCappedPreSummit && (
                      <p className="pw-formula-note">
                        {l(
                          `Held at ${Math.round(JOURNEY_PRE_SUMMIT_CAP * 100)}% until all tasks or the goal is completed.`,
                          `Tertahan di ${Math.round(JOURNEY_PRE_SUMMIT_CAP * 100)}% hingga semua tugas atau tujuan selesai.`,
                        )}
                      </p>
                    )}
                  </div>
                )}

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
                <radialGradient id="pw-horizon-aura" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#ffffff" stopOpacity="0.52" />
                  <stop offset="30%" stopColor="#f5f5f3" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="#f5f5f3" stopOpacity="0" />
                </radialGradient>
                <linearGradient id="pw-horizon-ridge" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#f5f5f3" stopOpacity="0.13" />
                  <stop offset="55%" stopColor="#f5f5f3" stopOpacity="0.04" />
                  <stop offset="100%" stopColor="#f5f5f3" stopOpacity="0" />
                </linearGradient>
                <filter id="pw-soft-glow" x="-40%" y="-40%" width="180%" height="180%">
                  <feGaussianBlur stdDeviation="4" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              {/* Distant Ultimate Goal Horizon: ghost ridge, pale beacon star, and faint single sight-line */}
              <g className="pw-horizon-layer">
                <path
                  d="M 248 250 L 326 172 L 368 182 L 434 98 L 494 166 L 542 152 L 620 250 Z"
                  fill="url(#pw-horizon-ridge)"
                />
                {horizonRayPath && (
                  <path
                    d={horizonRayPath}
                    fill="none"
                    stroke="#f5f5f3"
                    strokeOpacity={hasUltimateGoal ? 0.24 : 0.14}
                    strokeWidth="1.1"
                    strokeDasharray="2 7"
                    strokeLinecap="round"
                  />
                )}
                <circle cx={HORIZON_STAR.x} cy={HORIZON_STAR.y} r="44" fill="url(#pw-horizon-aura)" opacity={hasUltimateGoal ? 0.95 : 0.6} />
                <path
                  d={`M ${HORIZON_STAR.x} ${HORIZON_STAR.y - 6.5} L ${HORIZON_STAR.x + 1.8} ${HORIZON_STAR.y - 1.8} L ${HORIZON_STAR.x + 6.5} ${HORIZON_STAR.y} L ${HORIZON_STAR.x + 1.8} ${HORIZON_STAR.y + 1.8} L ${HORIZON_STAR.x} ${HORIZON_STAR.y + 6.5} L ${HORIZON_STAR.x - 1.8} ${HORIZON_STAR.y + 1.8} L ${HORIZON_STAR.x - 6.5} ${HORIZON_STAR.y} L ${HORIZON_STAR.x - 1.8} ${HORIZON_STAR.y - 1.8} Z`}
                  fill="#f5f5f3"
                  fillOpacity={hasUltimateGoal ? 0.92 : 0.56}
                />
              </g>

              {/* Empty state faint preview trail on main peak */}
              {summits.length === 0 && (
                <>
                  <circle cx={PEAK_SLOTS[0].summit.x} cy={PEAK_SLOTS[0].summit.y} r="62" fill="url(#pw-summit-aura)" opacity="0.6" />
                  <path
                    d={PEAK_FULL_PATHS[0]}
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
                .map(({ goal, slot, fullPath }) => (
                  <g key={`dim-peak-${goal.id}`}>
                    <path
                      d={fullPath}
                      fill="none"
                      stroke="#f5f5f3"
                      strokeOpacity="0.28"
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
              <circle cx={BASE_CAMP.x} cy={BASE_CAMP.y} r="14" fill="url(#pw-node-aura)" opacity="0.6" />
              <circle cx={BASE_CAMP.x} cy={BASE_CAMP.y} r="4.8" fill="#d4ff3a" />

              {/* Project milestone orbs along focused peak's exact Bezier curve */}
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
              {/* Tappable Ultimate Goal Horizon Star in the distant sky valley */}
              {onOpenUltimateGoal && (
                <button
                  type="button"
                  className={`pw-horizon-hotspot${hasUltimateGoal ? ' is-set' : ''}`}
                  style={{ left: `${(HORIZON_STAR.x / 1000) * 100}%`, top: `${(HORIZON_STAR.y / 750) * 100}%` }}
                  onClick={onOpenUltimateGoal}
                  aria-label={
                    hasUltimateGoal
                      ? l(`Open Ultimate Goal horizon: ${ultimateGoal?.statement || ultimatePreview}`, `Buka cakrawala Tujuan Akhir: ${ultimateGoal?.statement || ultimatePreview}`)
                      : l('Set Ultimate Goal horizon', 'Tetapkan cakrawala Tujuan Akhir')
                  }
                >
                  <span className="pw-horizon-label">
                    {hasUltimateGoal ? l('ULTIMATE GOAL', 'TUJUAN AKHIR') : l('HORIZON', 'CAKRAWALA')}
                  </span>
                </button>
              )}

              {/* Empty state summit prompt */}
              {summits.length === 0 && (
                <button
                  type="button"
                  className="pw-summit-node is-focused align-center"
                  style={{ left: `${(PEAK_SLOTS[0].summit.x / 1000) * 100}%`, top: `${((PEAK_SLOTS[0].summit.y - 54) / 750) * 100}%` }}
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
                      top: `${((slot.summit.y + slot.labelOffsetY) / 750) * 100}%`,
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

              {/* Smoothly gliding Alpine Hiker locked sub-pixel to the cubic Bezier trail */}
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
                  <span className="pw-hiker-shadow" aria-hidden="true" />
                  <span key={`pulse-${journey?.todayLinkedDone ?? 0}-${taskPct}-${focusedGoal?.id ?? ''}`} className="pw-hiker-pulse" aria-hidden="true" />
                  <svg
                    className={`pw-hiker-figure${hikerFaceLeft ? ' is-flipped' : ''}`}
                    viewBox="0 0 36 52"
                    aria-hidden="true"
                  >
                    {/* Back trekking pole hint for depth */}
                    <path
                      d="M 19.5 23 L 31.8 49.5"
                      stroke="#d4ff3a"
                      strokeOpacity="0.45"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                    />
                    {/* Articulated trekking pole planted squarely on the trail */}
                    <path
                      d="M 23.2 24.5 L 30.8 49.5"
                      stroke="#0a0c10"
                      strokeWidth="2.8"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 23.2 24.5 L 30.8 49.5"
                      stroke="#e8fa94"
                      strokeOpacity="0.88"
                      strokeWidth="1.1"
                      strokeLinecap="round"
                    />
                    {/* Small pole basket near tip */}
                    <line x1="28.3" y1="45.8" x2="31.5" y2="45.1" stroke="#e8fa94" strokeOpacity="0.7" strokeWidth="1" strokeLinecap="round" />

                    {/* Alpine backpack + top bedroll with restrained lime rim */}
                    <path
                      d="M 5.2 17.5 C 4.5 15.8, 6.2 14.5, 8.8 14.5 L 13.8 15 L 14.2 31.2 L 7.6 31 C 5.8 30.8, 4.8 29.5, 5 27.5 Z"
                      fill="#0b0d12"
                      stroke="#d4ff3a"
                      strokeOpacity="0.58"
                      strokeWidth="1"
                    />
                    <rect
                      x="5.6"
                      y="11.8"
                      width="7.4"
                      height="3.6"
                      rx="1.8"
                      transform="rotate(-8 9 13.6)"
                      fill="#12161d"
                      stroke="#e6fa96"
                      strokeOpacity="0.65"
                      strokeWidth="0.9"
                    />

                    {/* Mid-stride rear leg planted on curve (y=49.5) */}
                    <path
                      d="M 15.5 31 L 12.6 40.5 L 8.8 48.8"
                      fill="none"
                      stroke="#07080b"
                      strokeWidth="4.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M 15.5 31 L 12.6 40.5 L 8.8 48.8"
                      fill="none"
                      stroke="#dce8a4"
                      strokeOpacity="0.45"
                      strokeWidth="0.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    {/* Rear boot */}
                    <path d="M 7.2 49.5 L 11.4 49.5 L 10.2 47.4 L 7.6 48 Z" fill="#07080b" stroke="#d4ff3a" strokeOpacity="0.5" strokeWidth="0.8" />

                    {/* Mid-stride leading leg stepping uphill */}
                    <path
                      d="M 18.2 31 L 21.8 39.2 L 22.8 48.6"
                      fill="none"
                      stroke="#07080b"
                      strokeWidth="5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M 18.2 31 L 21.8 39.2 L 22.8 48.6"
                      fill="none"
                      stroke="#f2ffb4"
                      strokeOpacity="0.72"
                      strokeWidth="1"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    {/* Front boot */}
                    <path d="M 21.2 49.5 L 26.8 49.5 L 24.4 47.2 L 21.4 47.6 Z" fill="#07080b" stroke="#f2ffb4" strokeOpacity="0.72" strokeWidth="0.9" />

                    {/* Contoured alpine shell jacket leaning slightly forward */}
                    <path
                      d="M 12.8 14.8 C 14.5 13.4, 18.2 13.5, 20.6 15.4 L 22.4 24.2 L 20.6 32 L 13.6 32 L 12.2 22.5 Z"
                      fill="#07080b"
                    />
                    {/* Rim highlight down leading shoulder & chest */}
                    <path
                      d="M 14.5 14 C 17 13.3, 19.6 14.3, 21 16.5 L 22.2 23.6 L 20.6 31.6"
                      fill="none"
                      stroke="#f4ffba"
                      strokeOpacity="0.82"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    {/* Forward arm gripping trekking pole */}
                    <path
                      d="M 18.8 17.8 L 23.2 24.5"
                      stroke="#07080b"
                      strokeWidth="3.6"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 18.8 17.8 L 23.2 24.5"
                      stroke="#f0ffa8"
                      strokeOpacity="0.78"
                      strokeWidth="1"
                      strokeLinecap="round"
                    />

                    {/* Hooded head softly rim-lit in pale lime-white */}
                    <circle cx="17.8" cy="8.8" r="4.2" fill="#07080b" />
                    <path
                      d="M 15.2 11.4 C 13.8 8.8, 15.4 4.8, 18.8 4.8 C 21.4 4.8, 22.6 7.4, 21.5 10.6"
                      fill="none"
                      stroke="#f6ffc4"
                      strokeOpacity="0.92"
                      strokeWidth="1.25"
                      strokeLinecap="round"
                    />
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
                <button
                  type="button"
                  className="pw-inspector-action"
                  onClick={() => handleOpenSelectedProject(selectedProject.project.id)}
                >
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
                    {hiddenGoalsCount > 0 && (
                      <span className="pw-more-goals">
                        {' '}· {l(`+${hiddenGoalsCount} more`, `+${hiddenGoalsCount} lainnya`)}
                      </span>
                    )}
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
                {(summits.length > 1 || hiddenGoalsCount > 0) && (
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
              {nextTask
                ? nextTask.title
                : focusedGoal
                  ? l(`Add next step for ${focusedGoal.title}`, `Tambah langkah untuk ${focusedGoal.title}`)
                  : l('Choose the one action that matters now', 'Pilih satu langkah penting hari ini')}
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
          <button type="button" className="pw-stat-item" onClick={handleProjectListClick}>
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
