import { useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { useMindWorkspaceOptional } from '../modules/mind-architecture/context/MindWorkspaceContext';
import type { IndexedDataset, KnowledgeDataset } from '../modules/mind-architecture/types/knowledge';
import type { CelestialLayout } from '../modules/mind-architecture/utils/dataset';
import {
  getCachedMindBundle,
  loadMindBundle,
} from '../modules/mind-architecture/utils/datasetCache';
import './film-header.css';

export interface HeroGoalSummary {
  id: string;
  title: string;
  areaName: string;
  percent: number;
  completedTasks: number;
  totalTasks: number;
  targetDate: string;
}

export interface HeroProjectSummary {
  id: string;
  title: string;
  goalId: string | null;
  completedTasks: number;
  totalTasks: number;
  percent: number;
}

export interface HeroNextTask {
  id: string;
  title: string;
  projectId: string | null;
}

interface FilmHeaderProps {
  eyebrow: string;
  title: string;
  subtitle: string;
  scene?: string;
  goals?: HeroGoalSummary[];
  projects?: HeroProjectSummary[];
  nextTask?: HeroNextTask | null;
  doneHabits?: number;
  scheduledHabitsCount?: number;
  datasetUrl?: string;
  initialData?: KnowledgeDataset;
  onReview?: () => void;
  onAddTask?: () => void;
  onEditTask?: (taskId: string) => void;
  onOpenGoals?: () => void;
  onOpenProjects?: () => void;
  onOpenGoal?: (goalId: string) => void;
  onAddGoal?: () => void;
  onOpenMindArchitecture?: () => void;
}

interface ProjectedHeroNode {
  id: string;
  title: string;
  nx: number;
  ny: number;
  radius: number;
  color: string;
  phase: number;
}

interface ProjectedHeroEdge {
  sourceIdx: number;
  targetIdx: number;
  semantic: boolean;
}

interface Point2D {
  x: number;
  y: number;
}

// De Casteljau split for mathematically exact waypoint placement along a cubic Bezier curve
function lerpPoint(a: Point2D, b: Point2D, t: number): Point2D {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function splitCubicBezier(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: number) {
  const clamped = Math.max(0, Math.min(1, t));
  const q0 = lerpPoint(p0, p1, clamped);
  const q1 = lerpPoint(p1, p2, clamped);
  const q2 = lerpPoint(p2, p3, clamped);
  const r0 = lerpPoint(q0, q1, clamped);
  const r1 = lerpPoint(q1, q2, clamped);
  const s = lerpPoint(r0, r1, clamped);
  return {
    left: `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} C ${q0.x.toFixed(2)} ${q0.y.toFixed(2)}, ${r0.x.toFixed(2)} ${r0.y.toFixed(2)}, ${s.x.toFixed(2)} ${s.y.toFixed(2)}`,
    right: `M ${s.x.toFixed(2)} ${s.y.toFixed(2)} C ${r1.x.toFixed(2)} ${r1.y.toFixed(2)}, ${q2.x.toFixed(2)} ${q2.y.toFixed(2)}, ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    full: `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} C ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}, ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    point: s,
  };
}

const CURVE_W = 680;
const CURVE_H = 176;

// Subtle receding Horizon Field perspective plane geometry (Concept 1 influence)
const DEPTH_HORIZON_Y = 230;
const DEPTH_W = 1200;
const DEPTH_H = 420;
const DEPTH_VANISH_X = 600;
const DEPTH_RAYS = Array.from({ length: 15 }, (_, i) => {
  const spread = (i - 7) * 145;
  return {
    id: `r-${i}`,
    x2: DEPTH_VANISH_X + spread,
  };
});
const DEPTH_ROWS = [248, 266, 288, 315, 348, 386];

interface ParallelTrackEntry {
  key: string;
  originLabel: string;
  originQuiet: boolean;
  destLabel: string;
  destPercent: number | null;
  progressPercent: number;
  hasRealTasks: boolean;
  onClick: () => void;
}

export const FilmHeader = ({
  eyebrow,
  title,
  subtitle,
  goals = [],
  projects = [],
  nextTask = null,
  doneHabits = 0,
  scheduledHabitsCount = 0,
  datasetUrl,
  initialData,
  onReview,
  onAddTask,
  onEditTask,
  onOpenGoals,
  onOpenProjects,
  onOpenGoal,
  onAddGoal,
  onOpenMindArchitecture,
}: FilmHeaderProps) => {
  const { l } = useLanguage();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const workspace = useMindWorkspaceOptional();
  const hasSharedWorkspace = Boolean(workspace && !initialData);

  const [fallbackBundle, setFallbackBundle] = useState<{
    indexed: IndexedDataset;
    layout: CelestialLayout;
  } | null>(() => {
    if (!datasetUrl && !initialData) return null;
    const cached = getCachedMindBundle(datasetUrl, initialData);
    return cached ? { indexed: cached.indexed, layout: cached.layout } : null;
  });

  const [hoveredInfo, setHoveredInfo] = useState<{ id: string; title: string } | null>(null);
  const hoveredIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (hasSharedWorkspace) return;
    if (!datasetUrl && !initialData) {
      setFallbackBundle(null);
      return;
    }
    const existing = getCachedMindBundle(datasetUrl, initialData);
    if (existing) {
      setFallbackBundle({ indexed: existing.indexed, layout: existing.layout });
      return;
    }
    if (!datasetUrl) return;

    let cancelled = false;
    void loadMindBundle(datasetUrl)
      .then((loaded) => {
        if (!cancelled && loaded) {
          setFallbackBundle({ indexed: loaded.indexed, layout: loaded.layout });
        }
      })
      .catch(() => {
        // Silently keep clean corridor when offline or in test environments
      });

    return () => {
      cancelled = true;
    };
  }, [hasSharedWorkspace, datasetUrl, initialData]);

  const bundle =
    hasSharedWorkspace && workspace?.indexed && workspace?.layout
      ? { indexed: workspace.indexed, layout: workspace.layout }
      : fallbackBundle;

  // Whisper-quiet ambient Mind Architecture canvas in deep background when loaded
  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    if (!root || !canvas || !bundle) return;

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      return;
    }
    if (!ctx) return;

    const { indexed, layout } = bundle;
    const nodes: ProjectedHeroNode[] = [];
    const nodeIndexById = new Map<string, number>();
    let idx = 0;

    for (const pos of layout.nodes.values()) {
      if (indexed.sensitiveNodeIds.has(pos.node.id)) continue;
      const nx = (pos.x - layout.centerX) / (layout.width * 0.5);
      const ny = (pos.y - layout.centerY) / (layout.height * 0.5);
      nodeIndexById.set(pos.node.id, idx);
      nodes.push({
        id: pos.node.id,
        title: pos.node.title,
        nx,
        ny,
        radius: pos.node.type === 'Discipline' ? 2.4 : 1.2,
        color: pos.node.evidence_grade === 'Q3' ? '#d4ff3a' : '#8b94a5',
        phase: (idx * 0.43) % (Math.PI * 2),
      });
      idx += 1;
    }

    const edges: ProjectedHeroEdge[] = [];
    for (const edge of indexed.raw.edges) {
      if (edge.basis === 'established_academic') continue;
      const si = nodeIndexById.get(edge.source);
      const ti = nodeIndexById.get(edge.target);
      if (si === undefined || ti === undefined) continue;
      edges.push({
        sourceIdx: si,
        targetIdx: ti,
        semantic: edge.basis !== 'structural',
      });
    }

    let width = 960;
    let height = 410;
    let dpr = 1;
    const screenCoords = new Float32Array(nodes.length * 2);

    const draw = () => {
      if (!ctx || width <= 0 || height <= 0) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const cx = width * 0.52;
      const cy = height * 0.36;
      const rx = Math.min(width * 0.38, 420);
      const ry = Math.min(height * 0.32, 130);

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        screenCoords[i * 2] = cx + n.nx * rx;
        screenCoords[i * 2 + 1] = cy + n.ny * ry;
      }

      const hovId = hoveredIdRef.current;
      const hovIdx = hovId !== null ? nodeIndexById.get(hovId) ?? -1 : -1;

      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        if (!e.semantic) continue;
        const touches = hovIdx !== -1 && (e.sourceIdx === hovIdx || e.targetIdx === hovIdx);
        ctx.strokeStyle = touches ? '#d4ff3a' : '#8b94a5';
        ctx.globalAlpha = touches ? 0.55 : 0.08;
        ctx.lineWidth = touches ? 1 : 0.6;
        ctx.beginPath();
        ctx.moveTo(screenCoords[e.sourceIdx * 2], screenCoords[e.sourceIdx * 2 + 1]);
        ctx.lineTo(screenCoords[e.targetIdx * 2], screenCoords[e.targetIdx * 2 + 1]);
        ctx.stroke();
      }

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const isHov = i === hovIdx;
        ctx.fillStyle = isHov ? '#d4ff3a' : n.color;
        ctx.globalAlpha = isHov ? 0.95 : 0.24;
        ctx.beginPath();
        ctx.arc(screenCoords[i * 2], screenCoords[i * 2 + 1], isHov ? n.radius * 1.8 : n.radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    const resize = () => {
      const rect = root.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      width = rect.width;
      height = rect.height;
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      draw();
    };

    resize();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(resize);
      ro.observe(root);
    }

    const onPointerMove = (e: PointerEvent) => {
      const r = root.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      let bestIdx = -1;
      let bestDist2 = 22 * 22;
      for (let i = 0; i < nodes.length; i++) {
        const dx = mx - screenCoords[i * 2];
        const dy = my - screenCoords[i * 2 + 1];
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestIdx = i;
        }
      }
      const nextId = bestIdx >= 0 ? nodes[bestIdx].id : null;
      if (nextId !== hoveredIdRef.current) {
        hoveredIdRef.current = nextId;
        setHoveredInfo(bestIdx >= 0 ? { id: nodes[bestIdx].id, title: nodes[bestIdx].title } : null);
        draw();
      }
    };

    const onPointerLeave = () => {
      if (hoveredIdRef.current !== null) {
        hoveredIdRef.current = null;
        setHoveredInfo(null);
        draw();
      }
    };

    canvas.addEventListener('pointermove', onPointerMove, { passive: true });
    canvas.addEventListener('pointerleave', onPointerLeave, { passive: true });

    return () => {
      ro?.disconnect();
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
    };
  }, [bundle]);

  const handleGoalClick = (goalId: string) => {
    if (onOpenGoal) onOpenGoal(goalId);
    else onOpenGoals?.();
  };

  // Real relationship partitioning — NEVER force unrelated projects into primaryGoal
  const primaryGoal = goals[0] ?? null;
  const secondaryGoals = useMemo(() => goals.slice(1, 3), [goals]);
  const goalById = useMemo(() => new Map(goals.map(g => [g.id, g])), [goals]);

  const linkedProjects = useMemo(
    () => (primaryGoal ? projects.filter(p => p.goalId === primaryGoal.id).slice(0, 3) : []),
    [primaryGoal, projects],
  );
  const leadLinkedProject = linkedProjects[0] ?? null;
  const secondaryLinkedProjects = linkedProjects.slice(1);

  const unrelatedProjects = useMemo(
    () => projects.filter(p => !primaryGoal || p.goalId !== primaryGoal.id),
    [primaryGoal, projects],
  );

  // Build independent parallel rows keeping genuine project -> goal mappings
  const parallelTracks = useMemo<ParallelTrackEntry[]>(() => {
    const rows: ParallelTrackEntry[] = [];
    const representedGoalIds = new Set<string>();

    for (const proj of unrelatedProjects) {
      const targetGoal = proj.goalId ? goalById.get(proj.goalId) ?? null : null;
      if (targetGoal) representedGoalIds.add(targetGoal.id);
      rows.push({
        key: `proj-${proj.id}`,
        originLabel: proj.title,
        originQuiet: false,
        destLabel: targetGoal ? targetGoal.title : l('Independent journey', 'Perjalanan mandiri'),
        destPercent: targetGoal ? targetGoal.percent : null,
        progressPercent: proj.totalTasks > 0 ? proj.percent : 0,
        hasRealTasks: proj.totalTasks > 0,
        onClick: () => {
          if (targetGoal) handleGoalClick(targetGoal.id);
          else if (onOpenProjects) onOpenProjects();
          else onOpenGoals?.();
        },
      });
    }

    // Secondary goals (up to total top-3 goals) without an unrelated project already showing them
    for (const g of secondaryGoals) {
      if (representedGoalIds.has(g.id)) continue;
      rows.push({
        key: `goal-${g.id}`,
        originLabel: g.areaName,
        originQuiet: true,
        destLabel: g.title,
        destPercent: g.percent,
        progressPercent: g.totalTasks > 0 ? g.percent : 0,
        hasRealTasks: g.totalTasks > 0,
        onClick: () => handleGoalClick(g.id),
      });
    }

    return rows.slice(0, 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goalById, l, onOpenGoal, onOpenGoals, onOpenProjects, secondaryGoals, unrelatedProjects]);

  // Exact real progress on the primary converging curve
  const primaryRatio = leadLinkedProject
    ? leadLinkedProject.totalTasks > 0
      ? leadLinkedProject.completedTasks / leadLinkedProject.totalTasks
      : 0
    : primaryGoal && primaryGoal.totalTasks > 0
      ? primaryGoal.completedTasks / primaryGoal.totalTasks
      : 0;

  const primaryDisplayPct = leadLinkedProject
    ? leadLinkedProject.totalTasks > 0
      ? leadLinkedProject.percent
      : null
    : primaryGoal && primaryGoal.totalTasks > 0
      ? primaryGoal.percent
      : null;

  // Sweep from lower-left foreground straight into the right-hand primary terminus center
  const leadCurve = useMemo(
    () =>
      splitCubicBezier(
        { x: 0, y: 128 },
        { x: 195, y: 128 },
        { x: 350, y: 66 },
        { x: CURVE_W, y: 66 },
        primaryRatio,
      ),
    [primaryRatio],
  );

  // Additional projects genuinely linked to the SAME primary goal converge cleanly too
  const secondaryConvergingCurves = useMemo(
    () =>
      secondaryLinkedProjects.map((proj, idx) => {
        const startY = idx === 0 ? 34 : 162;
        const ratio = proj.totalTasks > 0 ? proj.completedTasks / proj.totalTasks : 0;
        const seg = splitCubicBezier(
          { x: 0, y: startY },
          { x: 240, y: startY },
          { x: 450, y: 66 },
          { x: CURVE_W, y: 66 },
          ratio,
        );
        return { proj, seg };
      }),
    [secondaryLinkedProjects],
  );

  // Exact CSS anchor position for the contextual Next Action right under the diamond marker
  const waypointLeftPct = Math.max(16, Math.min(84, (leadCurve.point.x / CURVE_W) * 100));
  const waypointTopPx = leadCurve.point.y;

  // Quiet horizontal cadence ticks for Habit Rhythm (decoupled from goal progress)
  const rhythmTicks = useMemo(() => {
    const count = scheduledHabitsCount > 0 ? Math.min(scheduledHabitsCount, 24) : 12;
    const doneCount =
      scheduledHabitsCount > 0 ? Math.round((doneHabits / scheduledHabitsCount) * count) : 0;
    return Array.from({ length: count }, (_, idx) => ({
      idx,
      done: scheduledHabitsCount > 0 && idx < doneCount,
    }));
  }, [doneHabits, scheduledHabitsCount]);

  const nodeCount = bundle?.indexed.raw.nodes.length ?? 0;
  const edgeCount = bundle?.indexed.raw.edges.length ?? 0;
  const hasMindData = Boolean(bundle && nodeCount > 0);
  const showEmptyCorridor = !primaryGoal && unrelatedProjects.length === 0;

  return (
    <div className="fh-root" ref={rootRef}>
      {/* Subtle Horizon Field receding depth lines (Concept 1 influence) */}
      <div className="fh-depth-plane" aria-hidden="true">
        <svg
          className="fh-depth-svg"
          viewBox={`0 0 ${DEPTH_W} ${DEPTH_H}`}
          preserveAspectRatio="none"
        >
          <defs>
            <linearGradient id="fh-grid-fade" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
              <stop offset="52%" stopColor="#ffffff" stopOpacity="0" />
              <stop offset="72%" stopColor="#ffffff" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0.025" />
            </linearGradient>
            <linearGradient id="fh-horizon-soft" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#d4ff3a" stopOpacity="0" />
              <stop offset="50%" stopColor="#d4ff3a" stopOpacity="0.055" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <rect x="0" y={DEPTH_HORIZON_Y - 120} width={DEPTH_W} height="130" fill="url(#fh-horizon-soft)" opacity="0.5" />
          <line x1="0" y1={DEPTH_HORIZON_Y} x2={DEPTH_W} y2={DEPTH_HORIZON_Y} stroke="rgba(255,255,255,0.05)" strokeWidth="1" />
          <g stroke="url(#fh-grid-fade)" strokeWidth="1">
            {DEPTH_RAYS.map(ray => (
              <line key={ray.id} x1={DEPTH_VANISH_X} y1={DEPTH_HORIZON_Y} x2={ray.x2} y2={DEPTH_H} />
            ))}
            {DEPTH_ROWS.map(y => (
              <line key={`row-${y}`} x1="0" y1={y} x2={DEPTH_W} y2={y} />
            ))}
          </g>
        </svg>
      </div>

      {/* Whisper-quiet live Mind Architecture canvas when loaded (preserves Mind link & test contract) */}
      {bundle && (
        <div
          className={`fh-mind-stage${onOpenMindArchitecture ? ' is-clickable' : ''}`}
          onClick={onOpenMindArchitecture}
        >
          <canvas
            ref={canvasRef}
            className="fh-mind-canvas"
            aria-label={l('Live Architecture of Mind constellation', 'Konstelasi Arsitektur Pikiran langsung')}
          />
        </div>
      )}

      {/* Feather-light top HUD */}
      <header className="fh-hud">
        <div className="fh-hud-left">
          <span className="fh-eyebrow-text">{eyebrow}</span>
          <span className="fh-sep" aria-hidden="true">·</span>
          <span className="fh-greeting">{title}</span>
          {hasMindData && (
            <>
              <span className="fh-sep" aria-hidden="true">·</span>
              <span className="fh-live-label">{l('live mind', 'pikiran aktif')}</span>
              <span className="fh-meta-count">
                {l(`${nodeCount} nodes · ${edgeCount} links`, `${nodeCount} simpul · ${edgeCount} tautan`)}
              </span>
            </>
          )}
          {hoveredInfo && (
            <span className="fh-hover-readout" title={hoveredInfo.title}>
              {hoveredInfo.title}
            </span>
          )}
        </div>

        <div className="fh-hud-right">
          {goals.length > 0 && (
            <span className="fh-hud-count">
              {l(`goals · ${goals.length} active`, `tujuan · ${goals.length} aktif`)}
            </span>
          )}
          {onOpenMindArchitecture && hasMindData && (
            <button
              type="button"
              className="fh-hud-link"
              onClick={onOpenMindArchitecture}
            >
              {l('Explore mind map →', 'Jelajahi peta pikiran →')}
            </button>
          )}
          {goals.length > 0 && (
            <button
              type="button"
              className="fh-hud-link is-accent"
              onClick={onOpenGoals}
            >
              {goals.length > 3
                ? l(`All ${goals.length} goals →`, `Semua ${goals.length} tujuan →`)
                : l('Open goals →', 'Buka tujuan →')}
            </button>
          )}
        </div>
      </header>

      {/* Main Waypoint Corridor Stage */}
      <div className="fh-corridor" aria-label={l('Active goals progress', 'Progres tujuan aktif')}>
        {showEmptyCorridor ? (
          <div className="fh-empty-corridor">
            <div className="fh-empty-line" aria-hidden="true" />
            <div className="fh-empty-grid">
              <div>
                <h1 className="fh-empty-title">
                  {l('A quiet corridor.', 'Ruang yang tenang.')}{' '}
                  <em>{l('Set your destination.', 'Tetapkan tujuanmu.')}</em>
                </h1>
                <p className="fh-empty-sub">
                  <span>{l('No active goals synced yet', 'Belum ada tujuan aktif tersinkron')}</span>
                  {' · '}
                  <span>{subtitle}</span>
                </p>
              </div>
              <div className="fh-empty-actions">
                <button
                  type="button"
                  className="fh-empty-primary"
                  onClick={onAddGoal ?? onOpenGoals}
                >
                  {l('Set first goal →', 'Tetapkan tujuan pertama →')}
                </button>
                {onAddTask && (
                  <button
                    type="button"
                    className="fh-empty-secondary"
                    onClick={onAddTask}
                  >
                    {l('Add task', 'Tambah tugas')}
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="fh-desktop-stage">
            {/* Primary Goal Terminus + ONLY its genuinely linked converging project curve(s) */}
            {primaryGoal && (
              <div className="fh-primary-zone">
                <div className="fh-curve-wrap">
                  <svg
                    className="fh-curve-svg"
                    viewBox={`0 0 ${CURVE_W} ${CURVE_H}`}
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    {/* Additional projects genuinely linked to this SAME primary goal */}
                    {secondaryConvergingCurves.map(({ proj, seg }) => (
                      <g key={proj.id}>
                        <path
                          d={seg.full}
                          fill="none"
                          stroke="rgba(255,255,255,0.14)"
                          strokeWidth="1"
                        />
                        {proj.totalTasks > 0 && proj.completedTasks > 0 && (
                          <path
                            d={seg.left}
                            fill="none"
                            stroke="rgba(212,255,58,0.58)"
                            strokeWidth="1.5"
                            strokeLinecap="round"
                          />
                        )}
                      </g>
                    ))}

                    {/* Primary active trajectory rail */}
                    <path
                      d={leadCurve.full}
                      fill="none"
                      stroke="rgba(255,255,255,0.18)"
                      strokeWidth="1.2"
                    />

                    {/* Completed task segment in restrained electric lime */}
                    {primaryRatio > 0 && (
                      <path
                        d={leadCurve.left}
                        fill="none"
                        stroke="#d4ff3a"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                      />
                    )}

                    {/* Exact diamond waypoint coordinate */}
                    <polygon
                      points={`${leadCurve.point.x},${leadCurve.point.y - 6.5} ${leadCurve.point.x + 6.5},${leadCurve.point.y} ${leadCurve.point.x},${leadCurve.point.y + 6.5} ${leadCurve.point.x - 6.5},${leadCurve.point.y}`}
                      fill={primaryRatio > 0 ? '#d4ff3a' : '#050608'}
                      stroke="#d4ff3a"
                      strokeWidth="1.5"
                    />
                  </svg>

                  {/* Origin label for the linked active project */}
                  <button
                    type="button"
                    className="fh-curve-label"
                    onClick={() => (leadLinkedProject && onOpenProjects ? onOpenProjects() : handleGoalClick(primaryGoal.id))}
                  >
                    <span className="fh-curve-label-title">
                      {leadLinkedProject ? leadLinkedProject.title : primaryGoal.areaName}
                    </span>
                    <span className="fh-curve-label-meta">
                      {leadLinkedProject
                        ? leadLinkedProject.totalTasks > 0
                          ? `${leadLinkedProject.completedTasks}/${leadLinkedProject.totalTasks} ${l('tasks', 'tugas')}`
                          : l('no tasks linked yet', 'belum ada tugas')
                        : primaryGoal.totalTasks > 0
                          ? `${primaryGoal.completedTasks}/${primaryGoal.totalTasks} ${l('tasks', 'tugas')}`
                          : l('no linked project yet', 'belum ada proyek terhubung')}
                    </span>
                  </button>

                  {/* Contextual Next Action anchored right under the real progress waypoint */}
                  <div
                    className="fh-waypoint-anchor"
                    style={{ left: `${waypointLeftPct}%`, top: `${waypointTopPx}px` }}
                  >
                    {primaryDisplayPct !== null && (
                      <span className="fh-waypoint-pct">{primaryDisplayPct}%</span>
                    )}
                    <span className="fh-waypoint-stem" aria-hidden="true" />
                    {nextTask ? (
                      <button
                        type="button"
                        className="fh-next-action"
                        onClick={() => (onEditTask ? onEditTask(nextTask.id) : onAddTask?.())}
                      >
                        <span className="fh-next-prefix">{l('Next', 'Lanjut')}</span>
                        <span className="fh-sep" aria-hidden="true">·</span>
                        <span className="fh-next-title">{nextTask.title}</span>
                        <span className="fh-next-arrow" aria-hidden="true">→</span>
                      </button>
                    ) : onAddTask ? (
                      <button
                        type="button"
                        className="fh-next-action"
                        onClick={onAddTask}
                      >
                        <span className="fh-next-title">{l('Add next task', 'Tambah tugas berikutnya')}</span>
                        <span className="fh-next-arrow" aria-hidden="true">→</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Right-hand Primary Destination Terminus */}
                <div className="fh-terminus">
                  <button
                    type="button"
                    className="fh-terminus-btn"
                    onClick={() => handleGoalClick(primaryGoal.id)}
                  >
                    <h1 className="fh-terminus-title">{primaryGoal.title}</h1>
                    <div className="fh-terminus-meta">
                      <span>{primaryGoal.areaName}</span>
                      {leadLinkedProject && (
                        <>
                          <span className="fh-sep" aria-hidden="true">·</span>
                          <span className="fh-terminus-pct">{primaryGoal.percent}%</span>
                        </>
                      )}
                      <span className="fh-sep" aria-hidden="true">·</span>
                      <span>
                        {primaryGoal.completedTasks}/{primaryGoal.totalTasks} {l('tasks', 'tugas')}
                      </span>
                    </div>
                  </button>
                </div>
              </div>
            )}

            {/* Independent parallel corridor tracks (projects NOT linked to primary goal & secondary goals) */}
            {parallelTracks.length > 0 && (
              <div className="fh-parallel-list">
                {parallelTracks.map(row => (
                  <button
                    key={row.key}
                    type="button"
                    className="fh-parallel-row"
                    onClick={row.onClick}
                  >
                    <span className={`fh-parallel-origin${row.originQuiet ? ' is-quiet' : ''}`}>
                      {row.originLabel}
                    </span>
                    <span className="fh-parallel-track" aria-hidden="true">
                      {row.hasRealTasks && row.progressPercent > 0 && (
                        <i
                          className="fh-parallel-fill"
                          style={{ width: `${Math.min(100, row.progressPercent)}%` }}
                        />
                      )}
                    </span>
                    <span className="fh-parallel-dest">
                      <span>{row.destLabel}</span>
                      {row.destPercent !== null && (
                        <>
                          <span className="fh-sep" aria-hidden="true">·</span>
                          <span className="fh-parallel-dest-pct">{row.destPercent}%</span>
                        </>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Detached Habit Rhythm Baseline — completely separate from goal completion */}
      <footer className="fh-rhythm-bar">
        <div className="fh-rhythm-label">
          <strong>{l('Habits', 'Kebiasaan')}</strong>
          <span className="fh-sep" aria-hidden="true">·</span>
          <span>
            {scheduledHabitsCount > 0
              ? l(`${doneHabits} / ${scheduledHabitsCount} today`, `${doneHabits} / ${scheduledHabitsCount} hari ini`)
              : l('none scheduled', 'belum ada jadwal')}
          </span>
        </div>

        <div className="fh-rhythm-ticks" aria-hidden="true">
          {rhythmTicks.map(tick => (
            <span
              key={tick.idx}
              className={`fh-rhythm-tick${tick.done ? ' is-done' : ''}`}
            />
          ))}
        </div>

        <div className="fh-rhythm-actions">
          {onReview && (
            <button type="button" className="fh-subtle-action" onClick={onReview}>
              {l('Daily review', 'Evaluasi harian')} →
            </button>
          )}
          {onAddTask && !showEmptyCorridor && (
            <button type="button" className="fh-subtle-action" onClick={onAddTask}>
              {l('Add task', 'Tambah tugas')}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
};
