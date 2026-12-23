import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Box,
  Check,
  Compass,
  Layers,
  Map as MapIcon,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { AppData } from '../../../../types';
import type {
  ConnectionBasis,
  EvidenceGrade,
  HypothesisDecision,
  IndexedDataset,
  MindWorkspaceProfile,
  RecentExplorationEntry,
  ViewId,
} from '../../types/knowledge';
import type { MindSyncState } from '../../context/MindWorkspaceContext';
import { CognitiveArchitecturePanel } from '../CognitiveArchitecturePanel';
import { ContradictionEnginePanel } from '../ContradictionEnginePanel';
import { ContextualRetrievalPanel } from '../ContextualRetrievalPanel';
import { ExecutionIntelligencePanel } from '../ExecutionIntelligencePanel';
import { ScrubFigure } from '../../../../components/ScrubFigure';
import { computeMindInsights } from '../../services/mindBuilder';
import { computeIntellectualWeather } from '../../utils/observatoryDiagnostics';
import {
  BrainCoreOverlay,
  type BrainCoreOverlayHandle,
  type BrainProjectionSnapshot,
} from '../BrainCoreOverlay';
import type {
  ConstellationLens,
  SpatialConstellationHandle,
} from '../SpatialConstellation3D';

const SpatialConstellation3D = lazy(() =>
  import('../SpatialConstellation3D').then((m) => ({ default: m.SpatialConstellation3D }))
);
import {
  computeCelestialLayout,
  getDomainTheme,
  GRADE_META,
  type CelestialLayout,
} from '../../utils/dataset';
import { detectWebGLSupport } from '../../utils/webglSupport';

const OVERVIEW_BASIS_FILTER: Record<ConnectionBasis, boolean> = {
  explicit: true,
  user_suggested: true,
  co_discussed: true,
  inferred: true,
  structural: true,
  established_academic: false,
};

type IntelTabId = 'architecture' | 'retrieval' | 'execution' | 'integrity';

const LENS_META: ReadonlyArray<{
  id: ConstellationLens;
  label: string;
  caption: string;
}> = [
  {
    id: 'domains',
    label: 'Domains',
    caption: 'Radial atlas grouped by intellectual domain — select a hub or drag to focus.',
  },
  {
    id: 'evidence',
    label: 'Evidence',
    caption: 'Layered by confidence — Q4 practiced core at top, Q1 emerging ideas below.',
  },
  {
    id: 'execution',
    label: 'Execution',
    caption: 'Connects active goals and projects on top to the knowledge beneath them.',
  },
];

const EVIDENCE_ORDER: EvidenceGrade[] = ['Q4', 'Q3', 'Q2', 'Q1'];
const EVIDENCE_COLORS: Record<EvidenceGrade, string> = {
  Q4: '#f5f5f3',
  Q3: '#72e3a8',
  Q2: '#6ca8dc',
  Q1: '#e09f5a',
};

const EVIDENCE_LABELS: Record<EvidenceGrade, string> = {
  Q4: 'Q4 · Practiced Core',
  Q3: 'Q3 · Grounded',
  Q2: 'Q2 · Developing',
  Q1: 'Q1 · Emerging',
};

interface OverviewViewProps {
  dataset: IndexedDataset;
  executionData: AppData | null;
  layout?: CelestialLayout | null;
  profile: MindWorkspaceProfile;
  syncState: MindSyncState;
  syncNotice: string | null;
  hideSensitive: boolean;
  hypothesisDecisions: Record<string, HypothesisDecision>;
  recentExplorations: RecentExplorationEntry[];
  canSeedFromGoals: boolean;
  onUpdateHypothesis: (edgeId: string, decision: HypothesisDecision) => void;
  onFocusNodeInGraph: (nodeId: string, targetView?: ViewId) => void;
  onContinueExploring: (preferredNodeId?: string) => void;
  onNavigateView: (view: ViewId) => void;
  onOpenCustomize: (initialTab?: 'setup' | 'node' | 'edge' | 'notes') => void;
}

const SYNC_STATUS_LABELS: Record<MindSyncState, string> = {
  synced: 'Synced',
  syncing: 'Syncing…',
  local: 'Device storage',
  offline: 'Offline cache',
  error: 'Saved locally',
};

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'Recently';
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `${diffH}h ago`;
  const diffD = Math.round(diffH / 24);
  return `${diffD}d ago`;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  dataset,
  executionData,
  layout: externalLayout,
  profile,
  syncState,
  syncNotice,
  hideSensitive,
  hypothesisDecisions,
  recentExplorations,
  canSeedFromGoals,
  onUpdateHypothesis,
  onFocusNodeInGraph,
  onContinueExploring,
  onNavigateView,
  onOpenCustomize,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const spatialRef = useRef<SpatialConstellationHandle | null>(null);
  const brainOverlayRef = useRef<BrainCoreOverlayHandle | null>(null);
  const [webglAvailable, setWebglAvailable] = useState<boolean>(() => detectWebGLSupport());
  const [stageMode, setStageMode] = useState<'3d' | '2d'>(() => (detectWebGLSupport() ? '3d' : '2d'));
  const handleProjectionFrame = useCallback((snapshot: BrainProjectionSnapshot) => {
    brainOverlayRef.current?.updateProjection(snapshot);
  }, []);
  const [lens, setLens] = useState<ConstellationLens>('domains');
  const [showWeather, setShowWeather] = useState<boolean>(false);
  const [intelTab, setIntelTab] = useState<IntelTabId>('architecture');
  const [focusedDomain, setFocusedDomain] = useState<string>('all');
  const [hoveredNode, setHoveredNode] = useState<{
    id: string;
    title: string;
    domain: string;
    grade: string;
    connections: number;
  } | null>(null);

  const layout = useMemo(
    () => externalLayout ?? computeCelestialLayout(dataset),
    [externalLayout, dataset]
  );

  const insights = useMemo(
    () => computeMindInsights(dataset, hypothesisDecisions, hideSensitive),
    [dataset, hypothesisDecisions, hideSensitive]
  );

  const weatherSummary = useMemo(
    () => computeIntellectualWeather(dataset, hideSensitive),
    [dataset, hideSensitive]
  );

  const domainWeatherMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const [domain, metrics] of Object.entries(weatherSummary.byDomain)) {
      map[domain] = metrics.intensity;
    }
    return map;
  }, [weatherSummary]);

  const domainButtons = useMemo(() => {
    const counts = new Map<string, number>();
    for (const node of dataset.raw.nodes) {
      if (hideSensitive && dataset.sensitiveNodeIds.has(node.id)) continue;
      const dom = node.domains[0];
      if (!dom) continue;
      counts.set(dom, (counts.get(dom) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([domain, count]) => ({
        domain,
        count,
        theme: getDomainTheme(domain),
      }));
  }, [dataset, hideSensitive]);

  const pendingInferredEdges = useMemo(() => {
    return dataset.raw.edges.filter((edge) => {
      if (edge.basis !== 'inferred') return false;
      const decision = hypothesisDecisions[edge.id];
      return decision !== 'confirmed' && decision !== 'rejected';
    });
  }, [dataset, hypothesisDecisions]);

  const recentItems = useMemo(() => {
    const validRecent = recentExplorations
      .map((entry) => {
        const node = dataset.nodeById.get(entry.nodeId);
        if (!node) return null;
        if (hideSensitive && dataset.sensitiveNodeIds.has(node.id)) return null;
        return {
          nodeId: node.id,
          title: node.title,
          type: node.type,
          domain: node.domains[0] ?? entry.domain ?? 'Unmapped',
          grade: node.evidence_grade,
          metaLabel: formatRelativeTime(entry.visitedAt),
          isSuggested: false,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .slice(0, 5);

    if (validRecent.length > 0) return validRecent;

    return dataset.raw.nodes
      .filter((n) => {
        if (hideSensitive && dataset.sensitiveNodeIds.has(n.id)) return false;
        return n.type !== 'Discipline' && (n.evidence_grade === 'Q4' || n.evidence_grade === 'Q3');
      })
      .sort((a, b) => (b.mentions ?? 0) - (a.mentions ?? 0))
      .slice(0, 4)
      .map((node) => ({
        nodeId: node.id,
        title: node.title,
        type: node.type,
        domain: node.domains[0] ?? 'Unmapped',
        grade: node.evidence_grade,
        metaLabel: 'Core anchor',
        isSuggested: true,
      }));
  }, [dataset, hideSensitive, recentExplorations]);

  const lastExploredId = recentItems[0]?.nodeId;

  const canvasSizeRef = useRef<{ w: number; h: number; dpr: number }>({ w: 0, h: 0, dpr: 1 });
  const hoveredIdRef = useRef<string | null>(null);
  hoveredIdRef.current = hoveredNode?.id ?? null;

  const screenNodesRef = useRef<
    Array<{
      id: string;
      title: string;
      domain: string;
      grade: string;
      connections: number;
      x: number;
      y: number;
      r: number;
    }>
  >([]);

  // Crisp 2D Solar Atlas supporting Domains, Evidence, and Execution lenses
  const drawPreview = useCallback(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      return;
    }
    if (!ctx) return;

    const width =
      canvasSizeRef.current.w ||
      Math.max(280, Math.round(stage.clientWidth || canvas.clientWidth || 720));
    const height =
      canvasSizeRef.current.h ||
      Math.max(240, Math.round(stage.clientHeight || canvas.clientHeight || 360));
    const dpr = Math.min(window.devicePixelRatio || 1, width < 640 ? 1.5 : 2);
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const padX = width < 540 ? 20 : 40;
    const padY = 28;
    const availW = Math.max(120, width - padX * 2);
    const availH = Math.max(120, height - padY * 2);

    let minX = layout.width * 0.1;
    let maxX = layout.width * 0.9;
    let minY = layout.height * 0.1;
    let maxY = layout.height * 0.9;

    if (focusedDomain !== 'all' && lens === 'domains') {
      const anchor = layout.clusters.get(focusedDomain);
      if (anchor) {
        const span = Math.max(260, anchor.orbitRadius * 2.2);
        minX = anchor.x - span;
        maxX = anchor.x + span;
        minY = anchor.y - span;
        maxY = anchor.y + span;
      }
    } else if (layout.nodes.size > 0) {
      let bMinX = Infinity;
      let bMaxX = -Infinity;
      let bMinY = Infinity;
      let bMaxY = -Infinity;
      for (const cluster of layout.clusters.values()) {
        bMinX = Math.min(bMinX, cluster.x - cluster.orbitRadius);
        bMaxX = Math.max(bMaxX, cluster.x + cluster.orbitRadius);
        bMinY = Math.min(bMinY, cluster.y - cluster.orbitRadius);
        bMaxY = Math.max(bMaxY, cluster.y + cluster.orbitRadius);
      }
      if (Number.isFinite(bMinX)) {
        minX = bMinX - 40;
        maxX = bMaxX + 40;
        minY = bMinY - 40;
        maxY = bMaxY + 40;
      }
    }

    const spanW = Math.max(200, maxX - minX);
    const spanH = Math.max(200, maxY - minY);
    const scale = Math.min(availW / spanW, availH / spanH);
    const offsetX = padX + (availW - spanW * scale) / 2 - minX * scale;
    const offsetY = padY + (availH - spanH * scale) / 2 - minY * scale;

    const projectNode = (pos: { x: number; y: number; node: { id: string; evidence_grade: EvidenceGrade; type: string } }) => {
      if (lens === 'evidence') {
        const nx = (pos.x - minX) / spanW;
        const idx = Math.max(0, EVIDENCE_ORDER.indexOf(pos.node.evidence_grade));
        const bandH = availH / 4;
        const hashJitter = (((pos.node.id.charCodeAt(pos.node.id.length - 1) || 0) % 13) - 6) * 2.2;
        return {
          x: padX + 120 * (width >= 640 ? 1 : 0.08) + nx * (availW - (width >= 640 ? 140 : 20)),
          y: padY + idx * bandH + bandH * 0.5 + hashJitter,
        };
      }
      if (lens === 'execution') {
        const nx = (pos.x - minX) / spanW;
        const tierRatio =
          pos.node.type === 'Goal'
            ? 0.16
            : pos.node.type === 'Project'
              ? 0.36
              : pos.node.type === 'Habit'
                ? 0.52
                : pos.node.type === 'Task'
                  ? 0.64
                  : 0.84;
        const hashJitter = (((pos.node.id.charCodeAt(pos.node.id.length - 1) || 0) % 11) - 5) * 2.4;
        return {
          x: padX + (width >= 640 ? 105 : 14) + nx * (availW - (width >= 640 ? 125 : 28)),
          y: padY + availH * tierRatio + hashJitter,
        };
      }
      return {
        x: offsetX + pos.x * scale,
        y: offsetY + pos.y * scale,
      };
    };

    // Background guide geometry tailored to active lens
    const cxCore = offsetX + layout.centerX * scale;
    const cyCore = offsetY + layout.centerY * scale;

    if (lens === 'domains') {
      if (focusedDomain === 'all') {
        for (const rScale of [0.36, 0.68, 1.0]) {
          ctx.strokeStyle = rScale === 0.68 ? 'rgba(137, 168, 255, 0.2)' : 'rgba(59, 68, 89, 0.26)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(cxCore, cyCore, Math.min(availW, availH) * 0.45 * rScale, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      for (const cluster of layout.clusters.values()) {
        if (focusedDomain !== 'all' && cluster.domain !== focusedDomain) continue;
        if (cluster.domain === '(no domain)') continue;
        const cx = offsetX + cluster.x * scale;
        const cy = offsetY + cluster.y * scale;
        const r = Math.max(12, cluster.orbitRadius * scale);

        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.strokeStyle = `${cluster.theme.color}38`;
        ctx.lineWidth = 1;
        ctx.stroke();

        if (width >= 420) {
          ctx.fillStyle = 'rgba(233, 236, 242, 0.82)';
          ctx.font = '500 10px "Instrument Sans", system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(cluster.theme.shortName, cx, Math.max(14, cy - r - 6));
        }
      }
    } else if (lens === 'evidence') {
      const bandH = availH / 4;
      EVIDENCE_ORDER.forEach((grade, idx) => {
        const y = padY + idx * bandH + bandH * 0.5;
        ctx.strokeStyle = `${EVIDENCE_COLORS[grade]}44`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padX, y);
        ctx.lineTo(width - padX, y);
        ctx.stroke();
        if (width >= 640) {
          ctx.fillStyle = EVIDENCE_COLORS[grade];
          ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
          ctx.textAlign = 'left';
          ctx.fillText(EVIDENCE_LABELS[grade], padX, y - 8);
        }
      });
    } else {
      const tiers = [
        { y: 0.16, label: 'Goals', color: '#d4ff3a' },
        { y: 0.36, label: 'Projects', color: '#ff8b3d' },
        { y: 0.58, label: 'Habits & Tasks', color: '#72e3a8' },
        { y: 0.84, label: 'Knowledge Base', color: '#89a8ff' },
      ];
      tiers.forEach((tier) => {
        const y = padY + availH * tier.y;
        ctx.strokeStyle = `${tier.color}3a`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padX, y);
        ctx.lineTo(width - padX, y);
        ctx.stroke();
        if (width >= 640) {
          ctx.fillStyle = tier.color;
          ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
          ctx.textAlign = 'left';
          ctx.fillText(tier.label, padX, y - 8);
        }
      });
    }

    const hovId = hoveredIdRef.current;
    const nodeScreenMap = new Map<string, { x: number; y: number }>();
    for (const pos of layout.nodes.values()) {
      if (hideSensitive && dataset.sensitiveNodeIds.has(pos.node.id)) continue;
      nodeScreenMap.set(pos.node.id, projectNode(pos));
    }

    // Draw spotlight edges only when hovered, or whisper-quiet structural links
    for (const edge of dataset.raw.edges) {
      if (hideSensitive && (dataset.sensitiveNodeIds.has(edge.source) || dataset.sensitiveNodeIds.has(edge.target))) {
        continue;
      }
      if (hypothesisDecisions[edge.id] === 'rejected') continue;
      const p0 = nodeScreenMap.get(edge.source);
      const p1 = nodeScreenMap.get(edge.target);
      if (!p0 || !p1) continue;

      const s = layout.nodes.get(edge.source);
      const t = layout.nodes.get(edge.target);
      if (!s || !t) continue;
      const touchesHover = hovId !== null && (edge.source === hovId || edge.target === hovId);
      const touchesDomain =
        focusedDomain === 'all' || s.primaryDomain === focusedDomain || t.primaryDomain === focusedDomain;

      if (!touchesHover) {
        if (!touchesDomain || edge.basis === 'structural') continue;
        if (lens === 'evidence') continue;
      }

      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.strokeStyle = touchesHover
        ? edge.basis === 'inferred'
          ? '#ff8b3d'
          : edge.basis === 'user_suggested' || hypothesisDecisions[edge.id] === 'confirmed'
            ? '#72e3a8'
            : '#d4ff3a'
        : 'rgba(137, 168, 255, 0.14)';
      ctx.globalAlpha = touchesHover ? 0.92 : hovId ? 0.04 : 0.7;
      ctx.lineWidth = touchesHover ? 1.5 : 0.7;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Draw crisp nodes using shape = role & color = active lens
    const projected: typeof screenNodesRef.current = [];
    for (const pos of layout.nodes.values()) {
      if (hideSensitive && dataset.sensitiveNodeIds.has(pos.node.id)) continue;
      const pt = nodeScreenMap.get(pos.node.id);
      if (!pt) continue;
      const inFocus = focusedDomain === 'all' || pos.primaryDomain === focusedDomain;
      const isHovered = hovId === pos.node.id;
      const isGoal = pos.node.type === 'Goal';
      const isDiamond = pos.node.type === 'Hypothesis' || isGoal || pos.node.type === 'Project';
      const isDiscipline = pos.node.type === 'Discipline';

      const baseR = isDiscipline ? 5.2 : isGoal ? 4.8 : isDiamond ? 3.5 : pos.node.evidence_grade === 'Q4' ? 3.2 : 2.3;
      const nr = isHovered ? baseR * 1.45 : baseR;

      const nodeColor = isHovered
        ? '#d4ff3a'
        : lens === 'evidence'
          ? EVIDENCE_COLORS[pos.node.evidence_grade]
          : lens === 'execution'
            ? isGoal
              ? '#d4ff3a'
              : pos.node.type === 'Project'
                ? '#ff8b3d'
                : pos.node.type === 'Habit'
                  ? '#72e3a8'
                  : pos.node.type === 'Task'
                    ? '#89a8ff'
                    : '#5f687a'
            : isGoal
              ? '#d4ff3a'
              : pos.node.type === 'Hypothesis'
                ? '#ff8b3d'
                : pos.color;

      ctx.globalAlpha = isHovered
        ? 1
        : hovId
          ? 0.22
          : inFocus
            ? 0.9
            : 0.14;

      if (isDiamond) {
        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = nodeColor;
        ctx.fillRect(-nr * 0.85, -nr * 0.85, nr * 1.7, nr * 1.7);
        ctx.restore();
      } else {
        ctx.fillStyle = nodeColor;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, nr, 0, Math.PI * 2);
        ctx.fill();
      }

      if (isDiscipline || isGoal || isHovered) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, nr * 1.85, 0, Math.PI * 2);
        ctx.strokeStyle = isHovered ? '#d4ff3a' : `${nodeColor}66`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      projected.push({
        id: pos.node.id,
        title: pos.node.title,
        domain: pos.primaryDomain,
        grade: pos.node.evidence_grade,
        connections: (dataset.edgesByNodeId.get(pos.node.id) ?? []).length,
        x: pt.x,
        y: pt.y,
        r: Math.max(8, nr + 6),
      });
    }
    ctx.globalAlpha = 1;
    screenNodesRef.current = projected;

    // Sync translucent BrainCoreOverlay with 2D preview projection
    const brainOverlay = brainOverlayRef.current;
    if (brainOverlay) {
      const hubs2d = Array.from(layout.clusters.values())
        .filter((c) => c.domain !== '(no domain)')
        .slice(0, 10)
        .map((c) => ({
          id: `hub:${c.domain}`,
          label: c.theme.shortName,
          domain: c.domain,
          color: c.theme.color,
          x: offsetX + c.x * scale,
          y: offsetY + c.y * scale,
          isActive: focusedDomain === c.domain,
        }));
      const hovItem = hovId ? projected.find((p) => p.id === hovId) : undefined;
      brainOverlay.updateProjection({
        width,
        height,
        coreX: lens === 'domains' ? cxCore : width * 0.5,
        coreY: lens === 'domains' ? cyCore : height * 0.42,
        brainX: lens === 'domains' ? cxCore : width * 0.5,
        brainY: lens === 'domains' ? cyCore : height * 0.4,
        scale: width < 640 ? 0.85 : 1.0,
        yaw: 0,
        pitch: 0,
        hubs: hubs2d,
        focusNode: hovItem
          ? {
              x: hovItem.x,
              y: hovItem.y,
              color: getDomainTheme(hovItem.domain).color,
              domain: hovItem.domain,
            }
          : null,
      });
    }
  }, [dataset, focusedDomain, hideSensitive, hypothesisDecisions, layout, lens]);

  const is3DStageActive = stageMode === '3d' && webglAvailable && dataset.raw.nodes.length > 0;

  useEffect(() => {
    if (is3DStageActive) return;
    const stage = stageRef.current;
    if (!stage) return;
    const syncAndDraw = () => {
      const rect = stage.getBoundingClientRect();
      canvasSizeRef.current = {
        w: Math.max(280, Math.round(rect.width || 720)),
        h: Math.max(240, Math.round(rect.height || 360)),
        dpr: Math.min(window.devicePixelRatio || 1, (rect.width || 720) < 640 ? 1.5 : 2),
      };
      drawPreview();
    };
    syncAndDraw();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncAndDraw);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [drawPreview, is3DStageActive]);

  useEffect(() => {
    if (is3DStageActive) return;
    drawPreview();
  }, [hoveredNode?.id, drawPreview, is3DStageActive]);

  useEffect(() => {
    if (!is3DStageActive) return;
    spatialRef.current?.focusDomain(focusedDomain === 'all' ? null : focusedDomain);
  }, [focusedDomain, is3DStageActive]);

  const handleSpatialHover = useCallback(
    (nodeId: string | null) => {
      if (!nodeId) {
        setHoveredNode(null);
        return;
      }
      const node = dataset.nodeById.get(nodeId);
      if (!node) {
        setHoveredNode(null);
        return;
      }
      setHoveredNode({
        id: node.id,
        title: node.title,
        domain: node.domains[0] ?? 'Unmapped',
        grade: node.evidence_grade,
        connections: (dataset.edgesByNodeId.get(node.id) ?? []).length,
      });
    },
    [dataset]
  );

  const handleSpatialSelect = useCallback(
    (nodeId: string | null) => {
      if (nodeId) {
        onFocusNodeInGraph(nodeId, 'graph');
      }
    },
    [onFocusNodeInGraph]
  );

  const handleWebGLUnavailable = useCallback(() => {
    setWebglAvailable(false);
    setStageMode('2d');
  }, []);

  const findHitNode = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;

    let best: (typeof screenNodesRef.current)[number] | null = null;
    let bestD2 = 18 * 18;
    for (const item of screenNodesRef.current) {
      const dx = mx - item.x;
      const dy = my - item.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = item;
      }
    }
    return best;
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const hit = findHitNode(e.clientX, e.clientY);
    if ((hit?.id ?? null) !== (hoveredNode?.id ?? null)) {
      setHoveredNode(
        hit
          ? {
              id: hit.id,
              title: hit.title,
              domain: hit.domain,
              grade: hit.grade,
              connections: hit.connections,
            }
          : null
      );
    }
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = findHitNode(e.clientX, e.clientY);
    if (hit) {
      onFocusNodeInGraph(hit.id, 'graph');
    } else {
      onContinueExploring(lastExploredId);
    }
  };

  const modeSummary =
    profile.mode === 'custom'
      ? `Personal workspace · ${SYNC_STATUS_LABELS[syncState]}`
      : `Reference archive · Sample v${dataset.raw.version}`;

  const activeLensMeta = LENS_META.find((item) => item.id === lens) ?? LENS_META[0];

  return (
    <div className="mx-auto w-full max-w-[1280px] px-4 py-6 sm:px-6 lg:px-9 lg:py-8 space-y-6">
      {/* 1. Calm Editorial Masthead with interactive Mind intro figure */}
      <header className="mind-page-masthead relative flex flex-col gap-5 overflow-hidden rounded-[22px] border border-white/[0.08] bg-[#0b0d13] p-5 sm:p-7 lg:flex-row lg:items-end lg:justify-between">
        <ScrubFigure
          variant="mind-intro"
          className="mind-masthead-figure"
          ariaLabel="Translucent Mind Architecture sculpture"
        />
        <div className="mind-masthead-scrim" aria-hidden="true" />
        <div className="relative z-10 min-w-0 max-w-2xl">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] tracking-[0.04em] text-[#9ba3b0]">
            <span className="text-[#d4ff3a]">Mind Architecture</span>
            <span aria-hidden="true">·</span>
            <span>{modeSummary}</span>
            {syncNotice && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#ff8b3d]">{syncNotice}</span>
              </>
            )}
          </div>
          <h1 className="mt-2 font-display text-[clamp(28px,3.6vw,44px)] font-normal tracking-[-0.03em] leading-[1.04] text-[#f5f5f3] text-balance">
            {profile.title}
          </h1>
          <p className="mt-2.5 max-w-[64ch] text-[13.5px] leading-[1.6] text-[#9ba3b0]">
            {profile.subtitle}
          </p>
        </div>

        <div className="relative z-10 flex flex-wrap items-center gap-2 w-full lg:w-auto shrink-0">
          <button
            type="button"
            onClick={() => onOpenCustomize('setup')}
            className="inline-flex min-h-[42px] sm:min-h-[40px] flex-1 sm:flex-none items-center justify-center gap-2 rounded-lg border border-white/[0.12] bg-white/[0.03] px-3.5 sm:px-4 py-2 text-xs font-medium text-[#f5f5f3] hover:border-white/25 hover:bg-white/[0.07] transition-colors whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#9ba3b0]" />
            <span>Customize</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenCustomize('node')}
            className="inline-flex min-h-[42px] sm:min-h-[40px] flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.03] px-3.5 sm:px-4 py-2 text-xs font-medium text-[#f5f5f3] hover:border-[#d4ff3a]/50 hover:text-[#d4ff3a] transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5 text-[#d4ff3a]" />
            <span>Add Entry</span>
          </button>

          <button
            type="button"
            onClick={() => onContinueExploring(lastExploredId)}
            className="inline-flex min-h-[44px] sm:min-h-[40px] w-full sm:w-auto items-center justify-center gap-2 rounded-lg bg-[#d4ff3a] px-4 py-2 text-xs font-semibold text-black hover:bg-[#e2ff6e] transition-colors whitespace-nowrap shrink-0"
          >
            <span>Continue Exploring</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* 2. Solar Atlas Centerpiece + Lens Controls + 4 Metrics Strip */}
      <section
        aria-label="Knowledge graph centerpiece"
        className="overflow-hidden rounded-[22px] border border-white/[0.09] bg-[#07080c]"
      >
        {/* Top Stage Control Bar: Lens Switcher + 3D/2D + Reset + Full Map */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.08] bg-[#0b0d13] px-3.5 py-2.5 sm:px-6">
          <div
            role="tablist"
            aria-label="Knowledge map lens"
            className="inline-flex w-full sm:w-auto items-center gap-1 overflow-x-auto no-scrollbar rounded-lg border border-white/[0.08] bg-[#07080c] p-0.5"
          >
            {LENS_META.map((item) => {
              const active = lens === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setLens(item.id);
                    if (item.id === 'evidence') setFocusedDomain('all');
                  }}
                  className={`min-h-[38px] sm:min-h-[32px] flex-1 sm:flex-none rounded-md px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#d4ff3a]/14 text-[#e9ff99]'
                      : 'text-[#9ba3b0] hover:text-[#f5f5f3]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="flex w-full sm:w-auto items-center justify-between sm:justify-end gap-2 shrink-0">
            {webglAvailable && dataset.raw.nodes.length > 0 && (
              <div className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#05070b] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setStageMode('3d')}
                  aria-pressed={stageMode === '3d'}
                  className={`inline-flex min-h-[28px] items-center gap-1 rounded-md px-2.5 py-0.5 font-mono transition-colors ${
                    stageMode === '3d'
                      ? 'bg-white/[0.09] text-[#f5f5f3]'
                      : 'text-[#8c96a4] hover:text-[#f5f5f3]'
                  }`}
                >
                  <Box className="h-3 w-3" />
                  <span>3D</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStageMode('2d')}
                  aria-pressed={stageMode === '2d'}
                  className={`inline-flex min-h-[28px] items-center gap-1 rounded-md px-2.5 py-0.5 font-mono transition-colors ${
                    stageMode === '2d'
                      ? 'bg-white/[0.09] text-[#f5f5f3]'
                      : 'text-[#8c96a4] hover:text-[#f5f5f3]'
                  }`}
                >
                  <MapIcon className="h-3 w-3" />
                  <span>2D</span>
                </button>
              </div>
            )}

            {weatherSummary.hasAnySignal && (
              <button
                type="button"
                aria-pressed={showWeather}
                onClick={() => setShowWeather((v) => !v)}
                title={`Evidence field derived from Q3/Q4 density, semantic links, and dated sources${weatherSummary.maxLatestDate ? ` (latest ${weatherSummary.maxLatestDate})` : ''}`}
                className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] transition-colors whitespace-nowrap shrink-0 ${
                  showWeather
                    ? 'border-[#72e3a8]/50 bg-[#72e3a8]/12 text-[#72e3a8]'
                    : 'border-white/[0.08] bg-[#07080c] text-[#9ba3b0] hover:text-[#f5f5f3]'
                }`}
              >
                <Activity className="h-3 w-3 shrink-0" />
                <span className="hidden sm:inline">Evidence Field</span>
              </button>
            )}

            {is3DStageActive && (
              <button
                type="button"
                onClick={() => {
                  setFocusedDomain('all');
                  spatialRef.current?.fitUniverse();
                }}
                title="Reset 3D camera"
                className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-white/[0.08] bg-[#07080c] px-2.5 py-1 font-mono text-[11px] text-[#9ba3b0] hover:border-white/25 hover:text-[#f5f5f3] transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3 w-3" />
                <span className="hidden sm:inline">Reset</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onNavigateView('graph')}
              className="inline-flex min-h-[32px] items-center gap-1 px-1.5 font-mono text-[11px] text-[#d4ff3a] hover:underline whitespace-nowrap shrink-0"
            >
              <span>Full Map</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Quiet Domain Filter Strip (hidden only when viewing Evidence floors) */}
        {lens !== 'evidence' && domainButtons.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar border-b border-white/[0.06] bg-[#07090d] px-4 py-2 sm:px-6">
            <button
              type="button"
              onClick={() => setFocusedDomain('all')}
              className={`min-h-[28px] rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                focusedDomain === 'all'
                  ? 'bg-white/[0.1] text-[#f5f5f3]'
                  : 'text-[#8c96a4] hover:text-[#f5f5f3]'
              }`}
            >
              All domains
            </button>
            {domainButtons.map(({ domain, theme }) => {
              const active = focusedDomain === domain;
              return (
                <button
                  key={domain}
                  type="button"
                  onClick={() => setFocusedDomain(active ? 'all' : domain)}
                  className={`inline-flex min-h-[28px] items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#d4ff3a]/14 text-[#e9ff99] font-medium'
                      : 'text-[#8c96a4] hover:text-[#f5f5f3]'
                  }`}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: theme.color }}
                  />
                  <span>{theme.shortName}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Unobstructed Solar Atlas Stage */}
        <div
          ref={stageRef}
          className="relative h-[285px] sm:h-[390px] lg:h-[440px] w-full overflow-hidden will-change-transform bg-[#07080c]"
        >
          {is3DStageActive ? (
            <Suspense
              fallback={
                <div className="flex h-full w-full items-center justify-center bg-[#07080c] font-mono text-xs text-white/45">
                  Loading 3D constellation…
                </div>
              }
            >
              <SpatialConstellation3D
                ref={spatialRef}
                dataset={dataset}
                layout={layout}
                selectedNodeId={null}
                hoveredNodeId={hoveredNode?.id ?? null}
                focusedDomain={focusedDomain === 'all' ? null : focusedDomain}
                activeBasisFilter={OVERVIEW_BASIS_FILTER}
                hoveredBasis={null}
                activeGradeFilter="ALL"
                activeYearFilter={null}
                explorationMode="progressive"
                hideSensitive={hideSensitive}
                hypothesisDecisions={hypothesisDecisions}
                compactPreview
                lens={lens}
                domainWeather={domainWeatherMap}
                showWeather={showWeather}
                onProjectionFrame={handleProjectionFrame}
                onSelectNode={handleSpatialSelect}
                onHoverNode={handleSpatialHover}
                onFocusDomain={(dom) => setFocusedDomain(dom ?? 'all')}
                onWebGLUnavailable={handleWebGLUnavailable}
              />
            </Suspense>
          ) : (
            <canvas
              ref={canvasRef}
              onPointerMove={handleCanvasPointerMove}
              onPointerLeave={() => setHoveredNode(null)}
              onClick={handleCanvasClick}
              aria-label="Interactive knowledge graph constellation"
              className="block h-full w-full cursor-pointer will-change-transform"
            />
          )}

          {dataset.raw.nodes.length > 0 && (
            <BrainCoreOverlay
              ref={brainOverlayRef}
              lens={lens}
              focusedDomain={focusedDomain === 'all' ? null : focusedDomain}
              activeNode={hoveredNode ? dataset.nodeById.get(hoveredNode.id) ?? null : null}
              activeBasisFilter={OVERVIEW_BASIS_FILTER}
              compact
              domainWeather={domainWeatherMap}
              showWeather={showWeather}
            />
          )}

          {dataset.raw.nodes.length === 0 && (
            <div className="absolute inset-0 z-20 flex items-center justify-center p-6">
              <div className="max-w-md text-center space-y-4">
                <p className="font-mono text-[11px] tracking-[0.08em] text-[#d4ff3a]">
                  Empty Personal Constellation
                </p>
                <h2 className="font-display text-lg font-semibold text-[#f5f5f3] text-balance">
                  Start mapping your own ideas, disciplines, and questions
                </h2>
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  {canSeedFromGoals && (
                    <p className="max-w-xs text-xs leading-relaxed text-[#9ba3b0]">
                      Your goals and execution data sync into this constellation automatically.
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenCustomize('node')}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/20 bg-white/[0.06] px-4 py-2 text-xs font-medium text-[#f5f5f3] hover:border-[#d4ff3a]/50 transition-colors"
                  >
                    <Plus className="h-3.5 w-3.5 text-[#d4ff3a]" />
                    <span>Add First Node</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenCustomize('notes')}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/20 bg-white/[0.06] px-4 py-2 text-xs font-medium text-[#f5f5f3] hover:border-white/40 transition-colors"
                  >
                    <span>Extract from Notes</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenCustomize('setup')}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/20 bg-white/[0.06] px-4 py-2 text-xs font-medium text-[#f5f5f3] hover:border-white/40 transition-colors"
                  >
                    <span>Import Mind JSON</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Inline Context & Honest Legend Readout Bar (Zero Floating Tooltip Clutter) */}
        <div className="flex flex-col gap-2 border-t border-white/[0.07] bg-[#080a0f] px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="min-w-0 flex-1 text-xs">
            {hoveredNode ? (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[#f5f5f3]">
                <span className="font-medium break-words max-w-full sm:max-w-[340px]">{hoveredNode.title}</span>
                <span className="text-[#6b7385]" aria-hidden="true">·</span>
                <span className="font-mono text-[11px] text-[#9ba3b0]">
                  {getDomainTheme(hoveredNode.domain).shortName}
                </span>
                <span className="text-[#6b7385]" aria-hidden="true">·</span>
                <span className="font-mono text-[11px] text-[#d4ff3a]">
                  {hoveredNode.grade}
                </span>
                <span className="text-[#6b7385]" aria-hidden="true">·</span>
                <span className="font-mono text-[11px] text-[#9ba3b0] tabular-nums">
                  {hoveredNode.connections} connections
                </span>
              </div>
            ) : (
              <p className="text-[#9ba3b0] line-clamp-2 sm:truncate">{activeLensMeta.caption}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-[#8c96a4] shrink-0">
            <span className="whitespace-nowrap">● Concept</span>
            <span className="whitespace-nowrap">◆ Goal / Hypothesis</span>
            <span className="whitespace-nowrap">◎ Hub</span>
          </div>
        </div>

        {/* 3. Metrics: 4 Crisp Tabular Slots */}
        <div className="grid grid-cols-2 lg:grid-cols-4 border-t border-white/[0.08] bg-[#0b0d13]">
          <div className="p-4 sm:p-5 border-b lg:border-b-0 border-r border-white/[0.07]">
            <p className="font-mono text-[11px] text-[#8c96a4]">Nodes</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#f5f5f3]">
              {insights.nodeCount}
            </p>
            <p className="mt-1 text-xs text-[#8c96a4]">
              {insights.domainCount} domains mapped
            </p>
          </div>

          <div className="p-4 sm:p-5 border-b lg:border-b-0 lg:border-r border-white/[0.07]">
            <p className="font-mono text-[11px] text-[#8c96a4]">Connections</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#f5f5f3]">
              {insights.connectionCount}
            </p>
            <p className="mt-1 text-xs text-[#8c96a4]">
              {insights.semanticCount} semantic · {insights.structuralCount} structural
            </p>
          </div>

          <div className="p-4 sm:p-5 border-r border-white/[0.07]">
            <p className="font-mono text-[11px] text-[#8c96a4]">Sources</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#f5f5f3]">
              {insights.sourceCount}
            </p>
            <p className="mt-1 text-xs text-[#8c96a4]">Provenance records</p>
          </div>

          <div className="p-4 sm:p-5">
            <p className="font-mono text-[11px] text-[#8c96a4]">Practiced Core (Q3/Q4)</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#d4ff3a]">
              {insights.practicedCount}
            </p>
            <p className="mt-1 text-xs text-[#8c96a4]">
              {insights.practicedPct}% of knowledge base
            </p>
          </div>
        </div>
      </section>

      {/* 4. Review Panel + Key Insight + Recent Exploration */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section
          aria-label="Inferred connections review panel"
          className="lg:col-span-7 flex flex-col justify-between rounded-2xl border border-white/[0.08] bg-[#0b0d13] p-5 sm:p-6"
        >
          <div>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-mono text-[11px] text-[#ff8b3d]">Synthesis Review</p>
                <h2 className="mt-1 font-display text-base sm:text-lg font-semibold tracking-tight text-[#f5f5f3]">
                  <span className="font-mono tabular-nums">{insights.inferredPendingCount}</span>{' '}
                  inferred connections awaiting review
                </h2>
              </div>

              <button
                type="button"
                onClick={() => onNavigateView('evidence')}
                className="inline-flex items-center gap-1 font-mono text-[11px] text-[#9ba3b0] hover:text-[#d4ff3a] transition-colors whitespace-nowrap shrink-0"
              >
                <span>Evidence Ledger</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {pendingInferredEdges.length === 0 ? (
              <div className="mt-5 rounded-xl border border-white/[0.07] bg-white/[0.02] p-4 text-xs text-[#9ba3b0]">
                {insights.inferredTotal === 0
                  ? 'No unreviewed inferred links yet. Add connections or import notes to synthesize cross-domain links.'
                  : `All ${insights.inferredTotal} inferred hypotheses have been reviewed (${insights.confirmedInferredCount} confirmed).`}
              </div>
            ) : (
              <div className="mt-4 divide-y divide-white/[0.07] border-t border-white/[0.07]">
                {pendingInferredEdges.slice(0, 4).map((edge) => {
                  const srcNode = dataset.nodeById.get(edge.source);
                  const tgtNode = dataset.nodeById.get(edge.target);
                  return (
                    <div
                      key={edge.id}
                      className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-[#f5f5f3]">
                          <button
                            type="button"
                            onClick={() => onFocusNodeInGraph(edge.source, 'graph')}
                            className="hover:text-[#d4ff3a] transition-colors text-left truncate max-w-[220px]"
                          >
                            {srcNode?.title ?? edge.source}
                          </button>
                          <span className="font-mono text-[10px] text-[#ff8b3d]">
                            → {edge.relationship} →
                          </span>
                          <button
                            type="button"
                            onClick={() => onFocusNodeInGraph(edge.target, 'graph')}
                            className="hover:text-[#d4ff3a] transition-colors text-left truncate max-w-[220px]"
                          >
                            {tgtNode?.title ?? edge.target}
                          </button>
                        </div>
                        <p className="mt-1 text-xs text-[#9ba3b0] line-clamp-2 leading-relaxed">
                          {edge.explanation}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => onUpdateHypothesis(edge.id, 'confirmed')}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#72e3a8]/40 bg-[#72e3a8]/10 px-3 py-1 text-[11px] font-medium text-[#72e3a8] hover:bg-[#72e3a8]/20 transition-colors"
                        >
                          <Check className="h-3 w-3" />
                          <span>Confirm</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateHypothesis(edge.id, 'rejected')}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/[0.12] bg-white/[0.03] px-3 py-1 text-[11px] text-[#9ba3b0] hover:border-[#ff8b3d]/50 hover:text-[#ff8b3d] transition-colors"
                        >
                          <X className="h-3 w-3" />
                          <span>Dismiss</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3.5 font-mono text-[11px] text-[#8c96a4]">
            <span>
              {insights.confirmedInferredCount} confirmed · {insights.inferredPendingCount} pending
            </span>
            {pendingInferredEdges.length > 4 && (
              <button
                type="button"
                onClick={() => onNavigateView('evidence')}
                className="text-[#d4ff3a] hover:underline"
              >
                Review remaining {pendingInferredEdges.length - 4} →
              </button>
            )}
          </div>
        </section>

        <div className="lg:col-span-5 flex flex-col gap-6">
          <section
            aria-label="Key insight"
            className="rounded-2xl border border-[#8fc3df]/20 bg-[#0b0d13] p-5 sm:p-6"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="font-mono text-[11px] text-[#8fc3df]">Key Insight</p>
              <button
                type="button"
                onClick={() => onNavigateView('patterns')}
                className="inline-flex items-center gap-1 font-mono text-[11px] text-[#9ba3b0] hover:text-[#d4ff3a] transition-colors"
              >
                <Layers className="h-3 w-3" />
                <span>Patterns</span>
              </button>
            </div>
            <h2 className="mt-2 font-display text-base font-semibold leading-snug text-[#f5f5f3] text-balance">
              {insights.headlineInsight}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-[#9ba3b0]">
              {insights.detailInsight}
            </p>
          </section>

          <section
            aria-label="Recent exploration"
            className="flex-1 rounded-2xl border border-white/[0.08] bg-[#0b0d13] p-5 sm:p-6"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="font-mono text-[11px] text-[#d4ff3a]">Recent Exploration</p>
              <button
                type="button"
                onClick={() => onNavigateView('atlas')}
                className="inline-flex items-center gap-1 font-mono text-[11px] text-[#9ba3b0] hover:text-[#d4ff3a] transition-colors"
              >
                <Compass className="h-3 w-3" />
                <span>Atlas</span>
              </button>
            </div>

            {recentItems.length === 0 ? (
              <p className="mt-4 text-xs text-[#9ba3b0]">
                Open any node in the graph to build your recent exploration trail.
              </p>
            ) : (
              <div className="mt-3 divide-y divide-white/[0.07]">
                {recentItems.map((item) => {
                  const theme = getDomainTheme(item.domain);
                  const grade = GRADE_META[item.grade as keyof typeof GRADE_META];
                  return (
                    <button
                      key={item.nodeId}
                      type="button"
                      onClick={() => onFocusNodeInGraph(item.nodeId, 'graph')}
                      className="flex w-full items-center justify-between gap-3 py-2.5 text-left hover:bg-white/[0.03] -mx-2 px-2 rounded-lg transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-[#f5f5f3]">
                          {item.title}
                        </div>
                        <p className="mt-0.5 font-mono text-[10px] text-[#8c96a4] truncate">
                          {theme.shortName} · {item.type} ·{' '}
                          <span style={{ color: grade?.color }}>{item.grade}</span>
                        </p>
                      </div>
                      <span className="font-mono text-[10px] text-[#8c96a4] whitespace-nowrap shrink-0">
                        {item.metaLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="mt-4 pt-3 border-t border-white/[0.07] flex justify-end">
              <button
                type="button"
                onClick={() => onContinueExploring(lastExploredId)}
                className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#d4ff3a] hover:underline"
              >
                <span>Continue Exploring</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </section>
        </div>
      </div>

      {/* 5. Consolidated Deep Intelligence Switcher (calm, single-panel depth instead of 3 stacked blocks) */}
      <section aria-label="Deep intelligence modules" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
          <div role="tablist" aria-label="Intelligence views" className="flex items-center gap-1 overflow-x-auto no-scrollbar">
            {(
              [
                { id: 'architecture', label: 'Cognitive Architecture' },
                { id: 'retrieval', label: 'Contextual Retrieval' },
                { id: 'execution', label: 'Execution Intelligence' },
                { id: 'integrity', label: 'Integrity Diagnostics' },
              ] as const
            ).map((tab) => {
              const active = intelTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setIntelTab(tab.id)}
                  className={`min-h-[42px] sm:min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-white/[0.09] text-[#f5f5f3]'
                      : 'text-[#8c96a4] hover:text-[#f5f5f3]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {intelTab === 'architecture' && (
          <CognitiveArchitecturePanel
            dataset={dataset}
            hideSensitive={hideSensitive}
            onNavigateView={onNavigateView}
          />
        )}
        {intelTab === 'retrieval' && (
          <ContextualRetrievalPanel
            dataset={dataset}
            hideSensitive={hideSensitive}
            hypothesisDecisions={hypothesisDecisions}
            onFocusNodeInGraph={(nodeId) => onFocusNodeInGraph(nodeId, 'graph')}
          />
        )}
        {intelTab === 'execution' && (
          <ExecutionIntelligencePanel
            appData={executionData}
            dataset={dataset.raw}
            decisions={hypothesisDecisions}
            hideSensitive={hideSensitive}
            sensitiveNodeIds={dataset.sensitiveNodeIds}
            onFocusNode={(nodeId) => onFocusNodeInGraph(nodeId, 'graph')}
          />
        )}
        {intelTab === 'integrity' && (
          <ContradictionEnginePanel
            dataset={dataset}
            hypothesisDecisions={hypothesisDecisions}
            hideSensitive={hideSensitive}
            onFocusNodeInGraph={(nodeId) => onFocusNodeInGraph(nodeId, 'graph')}
            compact
          />
        )}
      </section>
    </div>
  );
};
