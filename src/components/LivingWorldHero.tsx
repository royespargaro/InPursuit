import { useMemo, useState } from 'react';
import { ArrowUpRight, Plus, Sparkles } from './Icon';
import { cx, prettyDate, shortDate } from './ui';
import { useLanguage } from '../context/LanguageContext';
import type { Goal, Project, Task } from '../types';
import { getGoalProgress } from '../utils/intelligence';

export interface LivingWorldGoalNode {
  goal: Goal;
  areaName: string;
  percent: number;
  completedTasks: number;
  totalTasks: number;
  linkedProjects: number;
}

export interface LivingWorldProjectNode {
  project: Project;
  goalId: string | null;
  doneTasks: number;
  totalTasks: number;
  percent: number;
}

interface LivingWorldHeroProps {
  today: string;
  greeting: string;
  primaryGoal: LivingWorldGoalNode | null;
  otherGoals: LivingWorldGoalNode[];
  activeProjects: LivingWorldProjectNode[];
  nextTask: Task | null;
  overdueCount: number;
  doneHabits: number;
  scheduledHabitsCount: number;
  completedTasksToday: number;
  totalTasksToday: number;
  onEditGoal: (id: string) => void;
  onAddGoal: () => void;
  onOpenGoals: () => void;
  onOpenProjects?: () => void;
  onEditTask: (id: string) => void;
  onAddTask: () => void;
  onReview: () => void;
  onOpenImportPlan?: () => void;
}

type FocusSelection =
  | { kind: 'goal'; id: string }
  | { kind: 'project'; id: string }
  | null;

const CENTER_X = 230;
const CENTER_Y = 192;
const R_OUTER = 154;
const R_MID = 114;
const R_CORE = 72;

function polarPoint(cx: number, cy: number, radius: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

function arcPath(cx: number, cy: number, radius: number, startDeg: number, endDeg: number): string {
  const clamped = Math.max(0.5, Math.min(359.5, endDeg - startDeg));
  const start = polarPoint(cx, cy, radius, startDeg);
  const end = polarPoint(cx, cy, radius, startDeg + clamped);
  const largeArc = clamped > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export function LivingWorldHero({
  today,
  greeting,
  primaryGoal,
  otherGoals,
  activeProjects,
  nextTask,
  overdueCount,
  doneHabits,
  scheduledHabitsCount,
  completedTasksToday,
  totalTasksToday,
  onEditGoal,
  onAddGoal,
  onOpenGoals,
  onOpenProjects,
  onEditTask,
  onAddTask,
  onReview,
  onOpenImportPlan,
}: LivingWorldHeroProps) {
  const { locale, l } = useLanguage();
  const [hoverTarget, setHoverTarget] = useState<FocusSelection>(null);

  const isEmpty = !primaryGoal && activeProjects.length === 0 && !nextTask;

  // Position active projects around the middle orbital track cleanly
  const positionedProjects = useMemo(() => {
    const count = activeProjects.length;
    if (count === 0) return [];
    const baseAngles = count === 1 ? [-38] : count === 2 ? [-52, 52] : [-58, 128, 52];
    return activeProjects.map((entry, idx) => {
      const angle = baseAngles[idx] ?? idx * (360 / count) - 45;
      const point = polarPoint(CENTER_X, CENTER_Y, R_MID, angle);
      const vectorEnd = polarPoint(CENTER_X, CENTER_Y, R_CORE + 8, angle);
      const ratio = entry.totalTasks > 0 ? entry.doneTasks / entry.totalTasks : entry.percent / 100;
      const clampedRatio = Math.max(0, Math.min(1, ratio));
      const progressPoint = {
        x: point.x + (vectorEnd.x - point.x) * clampedRatio,
        y: point.y + (vectorEnd.y - point.y) * clampedRatio,
      };
      return {
        ...entry,
        angle,
        point,
        vectorEnd,
        progressPoint,
      };
    });
  }, [activeProjects]);

  // Position secondary active goals along the outer upper arc
  const positionedOtherGoals = useMemo(() => {
    const subset = otherGoals.slice(0, 5);
    if (subset.length === 0) return [];
    const span = Math.min(150, Math.max(40, (subset.length - 1) * 34));
    return subset.map((entry, idx) => {
      const angle = subset.length === 1 ? 18 : -span / 2 + (span * idx) / (subset.length - 1) + 180;
      const point = polarPoint(CENTER_X, CENTER_Y, R_OUTER, angle);
      return { ...entry, angle, point };
    });
  }, [otherGoals]);

  // Outer habit rhythm ticks — cleanly distinct from goal progress
  const habitTicks = useMemo(() => {
    const count = scheduledHabitsCount;
    if (count <= 0) return [];
    const capped = Math.min(count, 24);
    const doneCapped = Math.round((doneHabits / count) * capped);
    return Array.from({ length: capped }, (_, idx) => {
      const angle = (360 / capped) * idx;
      const inner = polarPoint(CENTER_X, CENTER_Y, R_OUTER + 6, angle);
      const outer = polarPoint(CENTER_X, CENTER_Y, R_OUTER + 14, angle);
      return { idx, inner, outer, done: idx < doneCapped };
    });
  }, [doneHabits, scheduledHabitsCount]);

  // Compass degree markers for quiet architectural precision
  const meridianTicks = useMemo(
    () =>
      Array.from({ length: 36 }, (_, idx) => {
        const angle = idx * 10;
        const major = idx % 9 === 0;
        const inner = polarPoint(CENTER_X, CENTER_Y, R_OUTER - (major ? 7 : 3.5), angle);
        const outer = polarPoint(CENTER_X, CENTER_Y, R_OUTER, angle);
        return { angle, inner, outer, major };
      }),
    [],
  );

  // Determine active project linked to primary goal (or lead active project)
  const leadProject = useMemo(() => {
    if (primaryGoal) {
      const linked = activeProjects.find(p => p.project.goalId === primaryGoal.goal.id);
      if (linked) return linked;
    }
    return activeProjects[0] ?? null;
  }, [activeProjects, primaryGoal]);

  // Dynamic readout for hovered orbital node
  const hoverCaption = useMemo(() => {
    if (!hoverTarget) return null;
    if (hoverTarget.kind === 'goal') {
      const found = primaryGoal?.goal.id === hoverTarget.id
        ? primaryGoal
        : otherGoals.find(g => g.goal.id === hoverTarget.id);
      if (!found) return null;
      return {
        label: found.goal.title,
        meta:
          found.totalTasks > 0
            ? l(
                `${found.percent}% · ${found.completedTasks}/${found.totalTasks} tasks`,
                `${found.percent}% · ${found.completedTasks}/${found.totalTasks} tugas`,
              )
            : l(`${found.areaName} · no tasks linked yet`, `${found.areaName} · belum ada tugas`),
      };
    }
    const found = activeProjects.find(p => p.project.id === hoverTarget.id);
    if (!found) return null;
    return {
      label: found.project.title,
      meta:
        found.totalTasks > 0
          ? l(
              `Journey · ${found.doneTasks}/${found.totalTasks} tasks done`,
              `Perjalanan · ${found.doneTasks}/${found.totalTasks} tugas selesai`,
            )
          : l('Journey · no tasks yet', 'Perjalanan · belum ada tugas'),
    };
  }, [activeProjects, hoverTarget, l, otherGoals, primaryGoal]);

  const primaryPercent = primaryGoal?.percent ?? 0;
  const primaryArcEnd = (primaryPercent / 100) * 359.5;
  const hasGoalProgress = Boolean(primaryGoal && primaryGoal.totalTasks > 0);
  const overallStandLine = primaryGoal
    ? primaryGoal.totalTasks > 0
      ? l(
          `${primaryGoal.completedTasks} of ${primaryGoal.totalTasks} destination tasks complete`,
          `${primaryGoal.completedTasks} dari ${primaryGoal.totalTasks} tugas tujuan selesai`,
        )
      : l('Add a linked project and tasks to measure progress', 'Tambahkan proyek & tugas untuk mengukur progres')
    : totalTasksToday > 0
      ? l(
          `${completedTasksToday} of ${totalTasksToday} today tasks complete`,
          `${completedTasksToday} dari ${totalTasksToday} tugas hari ini selesai`,
        )
      : l('No active destination set yet', 'Belum ada tujuan aktif');

  return (
    <section
      aria-label={l('Living World overview', 'Ringkasan Dunia Hidup')}
      className="relative overflow-hidden border-b border-white/[0.09] pb-10 pt-2 lg:pb-12"
    >
      <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-10">
        {/* Left: Editorial Direction & Immediate Action */}
        <div className="flex flex-col gap-6 lg:col-span-6">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] uppercase tracking-[0.14em] text-[#9aa3b2]">
            <span>{prettyDate(today, { weekday: 'short', day: 'numeric', month: 'short' }, locale)}</span>
            <span aria-hidden="true" className="text-white/25">·</span>
            <span>{greeting}</span>
            {overdueCount > 0 && (
              <>
                <span aria-hidden="true" className="text-white/25">·</span>
                <span className="text-[#f0b35e]">
                  {l(`${overdueCount} overdue`, `${overdueCount} terlambat`)}
                </span>
              </>
            )}
          </div>

          {isEmpty ? (
            <div className="flex flex-col gap-4">
              <h1
                className="font-display text-[clamp(2.25rem,4.5vw,3.6rem)] font-medium leading-[1.03] tracking-[-0.03em] text-[#f4f4ef]"
                style={{ textWrap: 'balance' }}
              >
                {l('Set one destination.', 'Tetapkan satu tujuan.')}{' '}
                <span className="font-editorial italic font-normal text-[#d4ff3a]">
                  {l('Begin the journey.', 'Mulai perjalanan.')}
                </span>
              </h1>
              <p className="max-w-[46ch] text-[15px] leading-[1.6] text-[#9aa3b2]">
                {l(
                  'Your Living World evolves as you turn goals into active projects and finish real tasks. Start with a single destination—everything else stays quiet until you add it.',
                  'Dunia Hidup Anda berkembang saat tujuan diubah menjadi proyek aktif dan tugas nyata diselesaikan. Mulai dari satu tujuan utama—selebihnya tetap tenang sampai Anda menambahkannya.',
                )}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={onAddGoal}
                  className="inline-flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[#d4ff3a] px-5 text-[14px] font-semibold text-[#050608] transition-transform duration-150 hover:bg-[#dcff5e] active:scale-[0.98]"
                >
                  <Plus size={15} />
                  {l('Set your first goal', 'Tetapkan tujuan pertama')}
                </button>
                {onOpenImportPlan && (
                  <button
                    type="button"
                    onClick={onOpenImportPlan}
                    className="inline-flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-white/[0.14] bg-transparent px-4 text-[14px] font-medium text-[#e4e6eb] transition-colors hover:border-white/[0.3] hover:text-white"
                  >
                    <Sparkles size={14} />
                    {l('Import plan', 'Impor rencana')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onAddTask}
                  className="inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap px-1 text-[13px] font-medium text-[#9aa3b2] transition-colors hover:text-[#f4f4ef]"
                >
                  {l('Quick task', 'Tugas cepat')} <ArrowUpRight size={14} />
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-5">
              {/* Primary Destination — Where am I going? */}
              <div>
                <div className="mb-2 flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-[0.16em] text-[#7c8596]">
                  <span>{primaryGoal ? primaryGoal.areaName : l('current focus', 'fokus saat ini')}</span>
                  {primaryGoal?.goal.targetDate && (
                    <>
                      <span aria-hidden="true" className="text-white/20">·</span>
                      <span className="tabular-nums">
                        {l(`target ${shortDate(primaryGoal.goal.targetDate, locale)}`, `target ${shortDate(primaryGoal.goal.targetDate, locale)}`)}
                      </span>
                    </>
                  )}
                </div>
                <h1
                  className="font-display text-[clamp(2rem,4vw,3.3rem)] font-medium leading-[1.06] tracking-[-0.03em] text-[#f4f4ef]"
                  style={{ textWrap: 'balance' }}
                >
                  {primaryGoal ? (
                    <button
                      type="button"
                      onClick={() => onEditGoal(primaryGoal.goal.id)}
                      className="text-left transition-colors hover:text-white focus-visible:outline-2"
                    >
                      {primaryGoal.goal.title}
                    </button>
                  ) : (
                    <>
                      {l('Move forward', 'Terus melangkah')}{' '}
                      <span className="font-editorial italic font-normal text-[#d4ff3a]">
                        {l('deliberately.', 'dengan terarah.')}
                      </span>
                    </>
                  )}
                </h1>
              </div>

              {/* Where do I stand? (Exact real data, hairline layout, zero pills) */}
              <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-white/[0.08] pt-5 sm:grid-cols-3">
                <div>
                  <div className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-[#7c8596]">
                    {primaryGoal ? l('Destination', 'Tujuan') : l('Today', 'Hari ini')}
                  </div>
                  <div className="mt-1 font-display text-[28px] font-medium leading-none tracking-[-0.02em] text-[#f4f4ef] tabular-nums">
                    {primaryGoal ? (
                      hasGoalProgress ? (
                        <>
                          {primaryPercent}
                          <span className="ml-0.5 font-mono text-[13px] text-[#9aa3b2]">%</span>
                        </>
                      ) : (
                        <span className="text-[#6b7382]">—</span>
                      )
                    ) : totalTasksToday > 0 ? (
                      <>
                        {completedTasksToday}
                        <span className="font-mono text-[15px] text-[#7c8596]">/{totalTasksToday}</span>
                      </>
                    ) : (
                      <span className="text-[#6b7382]">—</span>
                    )}
                  </div>
                  <div className="mt-1.5 text-[12px] leading-snug text-[#8b94a5]">
                    {overallStandLine}
                  </div>
                </div>

                <div>
                  <div className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-[#7c8596]">
                    {l('Active journey', 'Perjalanan aktif')}
                  </div>
                  <div className="mt-1.5 truncate text-[14px] font-medium text-[#f4f4ef]">
                    {leadProject ? leadProject.project.title : l('None linked', 'Belum terhubung')}
                  </div>
                  <div className="mt-1 text-[12px] text-[#8b94a5] tabular-nums">
                    {leadProject
                      ? leadProject.totalTasks > 0
                        ? l(
                            `${leadProject.doneTasks}/${leadProject.totalTasks} tasks done`,
                            `${leadProject.doneTasks}/${leadProject.totalTasks} tugas selesai`,
                          )
                        : l('Add tasks to move this forward', 'Tambahkan tugas untuk maju')
                      : l('Start a project to anchor execution', 'Mulai proyek untuk eksekusi')}
                  </div>
                </div>

                <div className="col-span-2 sm:col-span-1">
                  <div className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-[#7c8596]">
                    {l('Habit rhythm', 'Ritme kebiasaan')}
                  </div>
                  <div className="mt-1 font-display text-[28px] font-medium leading-none tracking-[-0.02em] text-[#f4f4ef] tabular-nums">
                    {scheduledHabitsCount > 0 ? (
                      <>
                        {doneHabits}
                        <span className="font-mono text-[15px] text-[#7c8596]">/{scheduledHabitsCount}</span>
                      </>
                    ) : (
                      <span className="text-[#6b7382]">—</span>
                    )}
                  </div>
                  <div className="mt-1.5 text-[12px] leading-snug text-[#8b94a5]">
                    {scheduledHabitsCount > 0
                      ? l('Consistency today', 'Konsistensi hari ini')
                      : l('No habits scheduled', 'Belum ada jadwal')}
                  </div>
                </div>
              </div>

              {/* What should I do next? */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                {nextTask ? (
                  <button
                    type="button"
                    onClick={() => onEditTask(nextTask.id)}
                    className="group inline-flex h-11 min-w-0 max-w-full shrink-0 items-center gap-2.5 rounded-lg bg-[#d4ff3a] px-5 text-[14px] font-semibold text-[#050608] transition-transform duration-150 hover:bg-[#dcff5e] active:scale-[0.98]"
                  >
                    <span className="shrink-0 font-mono text-[10.5px] uppercase tracking-[0.1em] text-[#050608]/70">
                      {l('Next', 'Lanjut')}
                    </span>
                    <span className="max-w-[240px] truncate sm:max-w-[280px]">{nextTask.title}</span>
                    <ArrowUpRight size={15} className="shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={primaryGoal ? onAddTask : onAddGoal}
                    className="inline-flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[#d4ff3a] px-5 text-[14px] font-semibold text-[#050608] transition-transform duration-150 hover:bg-[#dcff5e] active:scale-[0.98]"
                  >
                    <Plus size={15} />
                    {primaryGoal ? l('Add next task', 'Tambah tugas berikutnya') : l('Set a goal', 'Tetapkan tujuan')}
                  </button>
                )}

                <button
                  type="button"
                  onClick={onReview}
                  className="inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.12] px-4 text-[13.5px] font-medium text-[#d5dae3] transition-colors hover:border-white/[0.28] hover:text-white"
                >
                  {l('Log review', 'Catat evaluasi')}
                </button>

                <button
                  type="button"
                  onClick={onOpenGoals}
                  className="inline-flex h-11 shrink-0 items-center gap-1 whitespace-nowrap px-1 text-[13px] font-medium text-[#8b94a5] transition-colors hover:text-[#f4f4ef]"
                >
                  {l('All goals', 'Semua tujuan')} <ArrowUpRight size={13} />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right: Data-Driven Living World Instrument (SVG Celestial Atlas) */}
        <div className="flex flex-col items-center lg:col-span-6">
          <div className="relative w-full max-w-[440px]">
            <svg
              viewBox="0 0 460 384"
              role="img"
              aria-label={
                primaryGoal
                  ? l(
                      `Living World map centered on ${primaryGoal.goal.title} at ${primaryPercent} percent`,
                      `Peta Dunia Hidup berpusat pada ${primaryGoal.goal.title} sebesar ${primaryPercent} persen`,
                    )
                  : l('Living World dormant horizon map', 'Peta cakrawala Dunia Hidup')
              }
              className="block h-auto w-full select-none"
            >
              <defs>
                <radialGradient id="lw-core-glow" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor={primaryGoal ? '#d4ff3a' : '#9aa3b2'} stopOpacity={primaryGoal ? '0.16' : '0.07'} />
                  <stop offset="62%" stopColor={primaryGoal ? '#d4ff3a' : '#9aa3b2'} stopOpacity="0.03" />
                  <stop offset="100%" stopColor="#050608" stopOpacity="0" />
                </radialGradient>
              </defs>

              {/* Soft atmospheric field behind the destination ring */}
              <circle cx={CENTER_X} cy={CENTER_Y} r="136" fill="url(#lw-core-glow)" />

              {/* Subtle architectural crosshairs & horizon planes */}
              <line x1="48" y1={CENTER_Y} x2="412" y2={CENTER_Y} stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
              <line x1={CENTER_X} y1="20" x2={CENTER_X} y2="364" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />

              {/* Outer Horizon Ring */}
              <circle
                cx={CENTER_X}
                cy={CENTER_Y}
                r={R_OUTER}
                fill="none"
                stroke="rgba(255,255,255,0.1)"
                strokeWidth="1"
              />

              {/* Degree Ticks */}
              {meridianTicks.map(tick => (
                <line
                  key={tick.angle}
                  x1={tick.inner.x}
                  y1={tick.inner.y}
                  x2={tick.outer.x}
                  y2={tick.outer.y}
                  stroke={tick.major ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.12)'}
                  strokeWidth={tick.major ? '1.2' : '0.8'}
                />
              ))}

              {/* Habit Rhythm Ring (Outer perimeter ticks — behavioral consistency only) */}
              {habitTicks.map(tick => (
                <line
                  key={tick.idx}
                  x1={tick.inner.x}
                  y1={tick.inner.y}
                  x2={tick.outer.x}
                  y2={tick.outer.y}
                  stroke={tick.done ? '#d4ff3a' : 'rgba(255,255,255,0.16)'}
                  strokeWidth={tick.done ? '2.2' : '1.4'}
                  strokeLinecap="round"
                  className="motion-safe:transition-colors motion-safe:duration-300"
                />
              ))}

              {/* Middle Journey Orbit */}
              <circle
                cx={CENTER_X}
                cy={CENTER_Y}
                r={R_MID}
                fill="none"
                stroke="rgba(255,255,255,0.08)"
                strokeWidth="1"
                strokeDasharray="3 5"
              />

              {/* Active Project Trajectory Vectors */}
              {positionedProjects.map(item => {
                const isHovered = hoverTarget?.kind === 'project' && hoverTarget.id === item.project.id;
                const linkedToPrimary = primaryGoal && item.project.goalId === primaryGoal.goal.id;
                return (
                  <g
                    key={item.project.id}
                    className="cursor-pointer"
                    role="button"
                    tabIndex={0}
                    aria-label={l(
                      `Project ${item.project.title}, ${item.percent}% complete`,
                      `Proyek ${item.project.title}, ${item.percent}% selesai`,
                    )}
                    onMouseEnter={() => setHoverTarget({ kind: 'project', id: item.project.id })}
                    onMouseLeave={() => setHoverTarget(null)}
                    onFocus={() => setHoverTarget({ kind: 'project', id: item.project.id })}
                    onBlur={() => setHoverTarget(null)}
                    onClick={() => (onOpenProjects ? onOpenProjects() : onOpenGoals())}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (onOpenProjects) onOpenProjects();
                        else onOpenGoals();
                      }
                    }}
                  >
                    {/* Trajectory rail from project orbit toward destination */}
                    <line
                      x1={item.point.x}
                      y1={item.point.y}
                      x2={item.vectorEnd.x}
                      y2={item.vectorEnd.y}
                      stroke={linkedToPrimary || isHovered ? 'rgba(212,255,58,0.28)' : 'rgba(255,255,255,0.16)'}
                      strokeWidth="1"
                      strokeDasharray={linkedToPrimary ? undefined : '2 3'}
                    />
                    {/* Completed progress vector */}
                    {(item.doneTasks > 0 || item.percent > 0) && (
                      <line
                        x1={item.point.x}
                        y1={item.point.y}
                        x2={item.progressPoint.x}
                        y2={item.progressPoint.y}
                        stroke="#d4ff3a"
                        strokeWidth={isHovered ? '2.4' : '1.8'}
                        strokeLinecap="round"
                        className="motion-safe:transition-all motion-safe:duration-500"
                      />
                    )}
                    {/* Project node marker */}
                    <circle
                      cx={item.point.x}
                      cy={item.point.y}
                      r={isHovered ? 8.5 : 6.5}
                      fill="#07080b"
                      stroke={linkedToPrimary || isHovered ? '#d4ff3a' : 'rgba(244,244,239,0.65)'}
                      strokeWidth={isHovered ? '1.8' : '1.25'}
                      className="motion-safe:transition-all motion-safe:duration-200"
                    />
                    <circle
                      cx={item.point.x}
                      cy={item.point.y}
                      r={item.doneTasks > 0 ? 2.5 : 1.5}
                      fill={item.doneTasks > 0 ? '#d4ff3a' : '#9aa3b2'}
                    />
                    {/* Short unboxed coordinate label */}
                    <text
                      x={item.point.x + (item.point.x < CENTER_X ? -12 : 12)}
                      y={item.point.y + 3}
                      textAnchor={item.point.x < CENTER_X ? 'end' : 'start'}
                      className="fill-[#c7cdd8] font-sans text-[10.5px] font-medium"
                    >
                      {item.project.title.length > 16 ? `${item.project.title.slice(0, 15)}…` : item.project.title}
                    </text>
                  </g>
                );
              })}

              {/* Secondary Active Goals on Outer Horizon */}
              {positionedOtherGoals.map(item => {
                const isHovered = hoverTarget?.kind === 'goal' && hoverTarget.id === item.goal.id;
                return (
                  <g
                    key={item.goal.id}
                    className="cursor-pointer"
                    role="button"
                    tabIndex={0}
                    aria-label={l(
                      `Goal ${item.goal.title}, ${item.percent}% complete`,
                      `Tujuan ${item.goal.title}, ${item.percent}% selesai`,
                    )}
                    onMouseEnter={() => setHoverTarget({ kind: 'goal', id: item.goal.id })}
                    onMouseLeave={() => setHoverTarget(null)}
                    onFocus={() => setHoverTarget({ kind: 'goal', id: item.goal.id })}
                    onBlur={() => setHoverTarget(null)}
                    onClick={() => onEditGoal(item.goal.id)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onEditGoal(item.goal.id);
                      }
                    }}
                  >
                    <circle
                      cx={item.point.x}
                      cy={item.point.y}
                      r={isHovered ? 6 : 4}
                      fill="#07080b"
                      stroke={isHovered ? '#d4ff3a' : 'rgba(244,244,239,0.55)'}
                      strokeWidth="1.2"
                    />
                    <circle cx={item.point.x} cy={item.point.y} r="1.4" fill="rgba(244,244,239,0.8)" />
                  </g>
                );
              })}

              {/* Central Destination Ring */}
              <circle
                cx={CENTER_X}
                cy={CENTER_Y}
                r={R_CORE}
                fill="rgba(7,8,11,0.75)"
                stroke="rgba(255,255,255,0.14)"
                strokeWidth="1"
              />

              {/* Real Goal Progress Arc */}
              {primaryGoal && primaryPercent > 0 && (
                <path
                  d={arcPath(CENTER_X, CENTER_Y, R_CORE, 0, primaryArcEnd)}
                  fill="none"
                  stroke="#d4ff3a"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  className="motion-safe:transition-all motion-safe:duration-500"
                />
              )}

              {/* North indicator */}
              <polygon
                points={`${CENTER_X},${CENTER_Y - R_CORE - 8} ${CENTER_X - 3.5},${CENTER_Y - R_CORE - 2} ${CENTER_X + 3.5},${CENTER_Y - R_CORE - 2}`}
                fill={primaryGoal ? '#d4ff3a' : 'rgba(255,255,255,0.3)'}
              />

              {/* Center Readout (clickable to edit primary goal or create one) */}
              <g
                className="cursor-pointer"
                role="button"
                tabIndex={0}
                aria-label={
                  primaryGoal
                    ? l(`Open goal ${primaryGoal.goal.title}`, `Buka tujuan ${primaryGoal.goal.title}`)
                    : l('Create first goal', 'Buat tujuan pertama')
                }
                onMouseEnter={() =>
                  primaryGoal ? setHoverTarget({ kind: 'goal', id: primaryGoal.goal.id }) : undefined
                }
                onMouseLeave={() => setHoverTarget(null)}
                onClick={() => (primaryGoal ? onEditGoal(primaryGoal.goal.id) : onAddGoal())}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    if (primaryGoal) onEditGoal(primaryGoal.goal.id);
                    else onAddGoal();
                  }
                }}
              >
                <circle cx={CENTER_X} cy={CENTER_Y} r={R_CORE - 8} fill="transparent" />
                {primaryGoal ? (
                  <>
                    <text
                      x={CENTER_X}
                      y={CENTER_Y - 12}
                      textAnchor="middle"
                      className="fill-[#7c8596] font-mono text-[9.5px] uppercase tracking-[0.18em]"
                    >
                      {l('DEST', 'TUJ')}
                    </text>
                    <text
                      x={CENTER_X}
                      y={CENTER_Y + 14}
                      textAnchor="middle"
                      className="fill-[#f4f4ef] font-display text-[32px] font-medium tabular-nums"
                    >
                      {hasGoalProgress ? `${primaryPercent}%` : '—'}
                    </text>
                    <text
                      x={CENTER_X}
                      y={CENTER_Y + 32}
                      textAnchor="middle"
                      className="fill-[#8b94a5] font-mono text-[9.5px] tabular-nums"
                    >
                      {hasGoalProgress
                        ? `${primaryGoal.completedTasks}/${primaryGoal.totalTasks}`
                        : l('awaiting tasks', 'menunggu tugas')}
                    </text>
                  </>
                ) : (
                  <>
                    <text
                      x={CENTER_X}
                      y={CENTER_Y - 2}
                      textAnchor="middle"
                      className="fill-[#9aa3b2] font-editorial text-[19px] italic"
                    >
                      {l('quiet field', 'ruang tenang')}
                    </text>
                    <text
                      x={CENTER_X}
                      y={CENTER_Y + 18}
                      textAnchor="middle"
                      className="fill-[#6b7382] font-mono text-[9.5px] uppercase tracking-[0.14em]"
                    >
                      {l('0 destinations', '0 tujuan')}
                    </text>
                  </>
                )}
              </g>

              {/* Cardinal labels */}
              <text x={CENTER_X} y="14" textAnchor="middle" className="fill-[#6b7382] font-mono text-[9px] tracking-[0.16em]">
                N · 000°
              </text>
              <text x={CENTER_X} y="378" textAnchor="middle" className="fill-[#596170] font-mono text-[9px] tracking-[0.14em]">
                {scheduledHabitsCount > 0
                  ? l('OUTER RING · HABIT RHYTHM', 'CINCIN LUAR · RITME KEBIASAAN')
                  : l('FIELD READY', 'RUANG SIAP')}
              </text>
            </svg>

            {/* Unboxed precision caption beneath the instrument */}
            <div className="mt-2 flex min-h-[20px] items-center justify-center gap-2 text-center font-mono text-[11px] text-[#8b94a5]">
              {hoverCaption ? (
                <>
                  <span className="truncate text-[#f4f4ef]">{hoverCaption.label}</span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span className="shrink-0 tabular-nums text-[#d4ff3a]">{hoverCaption.meta}</span>
                </>
              ) : isEmpty ? (
                <span>
                  {l('Outer ring activates when habits are scheduled.', 'Cincin luar aktif saat kebiasaan dijadwalkan.')}
                </span>
              ) : (
                <span className="text-[#6b7382]">
                  {l(
                    `${activeProjects.length} active ${activeProjects.length === 1 ? 'journey' : 'journeys'} · ${otherGoals.length + (primaryGoal ? 1 : 0)} ${otherGoals.length + (primaryGoal ? 1 : 0) === 1 ? 'destination' : 'destinations'}`,
                    `${activeProjects.length} perjalanan aktif · ${otherGoals.length + (primaryGoal ? 1 : 0)} tujuan`,
                  )}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function buildLivingWorldData(
  goals: readonly Goal[],
  projects: readonly Project[],
  tasks: readonly Task[],
  lifeAreas: readonly { id: string; name: string }[],
  fallbackAreaLabel: string,
): {
  primaryGoal: LivingWorldGoalNode | null;
  otherGoals: LivingWorldGoalNode[];
  activeProjects: LivingWorldProjectNode[];
} {
  const areaById = new Map(lifeAreas.map(area => [area.id, area.name]));
  const sortedGoals: LivingWorldGoalNode[] = [...goals]
    .filter(g => g.status === 'active')
    .sort((a, b) => {
      if (a.targetDate && b.targetDate) return a.targetDate.localeCompare(b.targetDate);
      if (a.targetDate) return -1;
      if (b.targetDate) return 1;
      return a.createdAt.localeCompare(b.createdAt);
    })
    .map(goal => {
      const progress = getGoalProgress(goal, projects, tasks);
      return {
        goal,
        areaName: (goal.lifeAreaId && areaById.get(goal.lifeAreaId)) || fallbackAreaLabel,
        percent: progress.percent,
        completedTasks: progress.completedTasks,
        totalTasks: progress.totalTasks,
        linkedProjects: progress.linkedProjects,
      };
    });

  const activeProjects: LivingWorldProjectNode[] = projects
    .filter(p => p.status === 'active')
    .slice(0, 3)
    .map(project => {
      const projectTasks = tasks.filter(t => t.projectId === project.id && t.status !== 'skipped');
      const doneTasks = projectTasks.filter(t => t.status === 'done').length;
      const totalTasks = projectTasks.length;
      return {
        project,
        goalId: project.goalId,
        doneTasks,
        totalTasks,
        percent: totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0,
      };
    });

  return {
    primaryGoal: sortedGoals[0] ?? null,
    otherGoals: sortedGoals.slice(1),
    activeProjects,
  };
}

// Keep cx available if needed elsewhere without unused import warnings
export { cx };
