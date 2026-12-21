import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type {
  ConnectionBasis,
  EvidenceGrade,
  HypothesisDecision,
  IndexedDataset,
  KnowledgeEdge,
} from '../types/knowledge';
import {
  BASIS_META,
  type CelestialLayout,
  type ClusterAnchor,
  type PositionedNode,
} from '../utils/dataset';
import type { BrainProjectionSnapshot, ProjectedAnchor } from './BrainCoreOverlay';

export type ConstellationLens = 'domains' | 'evidence' | 'execution';

export interface SpatialConstellationHandle {
  zoomBy: (factor: number) => void;
  fitUniverse: () => void;
  focusDomain: (domain: string | null) => void;
  focusNode: (nodeId: string, zoomIn?: boolean) => void;
}

export interface SpatialConstellation3DProps {
  dataset: IndexedDataset;
  layout: CelestialLayout;
  selectedNodeId: string | null;
  hoveredNodeId: string | null;
  focusedDomain: string | null;
  activeBasisFilter: Record<ConnectionBasis, boolean>;
  hoveredBasis: ConnectionBasis | null;
  activeGradeFilter: EvidenceGrade | 'ALL';
  activeYearFilter: string | null;
  explorationMode: 'progressive' | 'all' | 'q3';
  hideSensitive: boolean;
  hypothesisDecisions: Record<string, HypothesisDecision>;
  compactPreview?: boolean;
  lens?: ConstellationLens;
  /** Expand vertical ring spacing into an exploded architectural view */
  explodedLayers?: boolean;
  /** Optional real domain evidence/recency intensities (0..1) for Intellectual Weather mode */
  domainWeather?: Record<string, number> | null;
  /** Enables subtle halo modulation derived strictly from real domainWeather data */
  showWeather?: boolean;
  /** Imperative camera projection callback for syncing lightweight SVG overlays */
  onProjectionFrame?: (snapshot: BrainProjectionSnapshot) => void;
  onSelectNode: (nodeId: string | null) => void;
  onHoverNode: (nodeId: string | null) => void;
  onFocusDomain?: (domain: string | null) => void;
  onZoomPercentChange?: (pct: number) => void;
  onWebGLUnavailable?: () => void;
}

interface Node3DRecord {
  pos: PositionedNode;
  domainPos: THREE.Vector3;
  evidencePos: THREE.Vector3;
  executionPos: THREE.Vector3;
  vec: THREE.Vector3; // live morphed position
  baseScale: number;
  isDiamond: boolean;
  isExecution: boolean;
  instanceIdx: number;
  domainColor: THREE.Color;
  evidenceColor: THREE.Color;
  executionColor: THREE.Color;
  matchesEra: boolean;
  isPrimaryHub: boolean;
}

interface ActiveCurveRecord {
  p0: THREE.Vector3;
  p1: THREE.Vector3;
  p2: THREE.Vector3;
  color: THREE.Color;
  seed: number;
}

interface CachedEdgeRecord {
  id: string;
  source: string;
  target: string;
  basis: ConnectionBasis;
  srcRec: Node3DRecord;
  tgtRec: Node3DRecord;
  srcDom: string;
  tgtDom: string;
  color: THREE.Color;
}

const WORLD_SCALE = 0.048;
const DEFAULT_TARGET = new THREE.Vector3(0, 0, 0);
const CAMERA_BY_LENS: Record<ConstellationLens, { full: THREE.Vector3; compact: THREE.Vector3 }> = {
  domains: {
    full: new THREE.Vector3(0, 56, 78),
    compact: new THREE.Vector3(0, 50, 72),
  },
  evidence: {
    full: new THREE.Vector3(16, 22, 90),
    compact: new THREE.Vector3(14, 20, 84),
  },
  execution: {
    full: new THREE.Vector3(-12, 34, 82),
    compact: new THREE.Vector3(-10, 30, 76),
  },
};

// Reusable scratch math objects (zero GC in render loop)
const _mat4 = new THREE.Matrix4();
const _vec3 = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scaleVec = new THREE.Vector3();
const _euler = new THREE.Euler();
const _colorTmp = new THREE.Color();
const _dimColor = new THREE.Color('#191e29');
const _highlightColor = new THREE.Color('#d4ff3a');
const _amberColor = new THREE.Color('#ff8b3d');
const _cobaltColor = new THREE.Color('#89a8ff');
const _sageColor = new THREE.Color('#72e3a8');
const _slateColor = new THREE.Color('#6b7385');
const _hubLineColor = new THREE.Color('#3b465e');

const EVIDENCE_BANDS: ReadonlyArray<{
  grade: EvidenceGrade;
  y: number;
  label: string;
  colorHex: number;
  opacity: number;
}> = [
  { grade: 'Q4', y: 15, label: 'Q4 · Practiced Core', colorHex: 0xf5f5f3, opacity: 0.44 },
  { grade: 'Q3', y: 5, label: 'Q3 · Grounded', colorHex: 0x72e3a8, opacity: 0.36 },
  { grade: 'Q2', y: -5, label: 'Q2 · Developing', colorHex: 0x6ca8dc, opacity: 0.28 },
  { grade: 'Q1', y: -15, label: 'Q1 · Emerging', colorHex: 0xe09f5a, opacity: 0.26 },
];

const EXECUTION_TIERS: ReadonlyArray<{
  y: number;
  rRatio: number;
  label: string;
  colorHex: number;
  opacity: number;
}> = [
  { y: 16, rRatio: 0.56, label: 'Goals · Strategic Arc', colorHex: 0xd4ff3a, opacity: 0.38 },
  { y: 5, rRatio: 0.72, label: 'Projects, Habits & Tasks', colorHex: 0x72e3a8, opacity: 0.28 },
  { y: -8, rRatio: 0.9, label: 'Knowledge Foundation', colorHex: 0x6ca8dc, opacity: 0.22 },
];

const EVIDENCE_Y: Record<EvidenceGrade, number> = {
  Q4: 15,
  Q3: 5,
  Q2: -5,
  Q1: -15,
};

function probeSoftwareWebGL(): { supported: boolean; isSoftwareGl: boolean } {
  if (typeof document === 'undefined') {
    return { supported: false, isSoftwareGl: true };
  }
  try {
    const probeCanvas = document.createElement('canvas');
    const gl =
      probeCanvas.getContext('webgl2') ||
      probeCanvas.getContext('webgl') ||
      probeCanvas.getContext('experimental-webgl');
    if (!gl) return { supported: false, isSoftwareGl: true };
    const glCtx = gl as WebGLRenderingContext;
    const ext = glCtx.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : glCtx.RENDERER;
    const gpu = String(glCtx.getParameter(param) ?? '');
    glCtx.getExtension('WEBGL_lose_context')?.loseContext();
    const isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    return { supported: true, isSoftwareGl };
  } catch {
    return { supported: false, isSoftwareGl: true };
  }
}

function createRadialGlowTexture(innerHex: string, midHex: string): THREE.CanvasTexture {
  const size = 96;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
    grad.addColorStop(0, innerHex);
    grad.addColorStop(0.32, midHex);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function extractNodeYear(
  node: PositionedNode['node'],
  dataset: IndexedDataset
): string | null {
  const candidates = [node.last_observed_at, node.first_observed_at];
  for (const c of candidates) {
    if (c && /^\d{4}/.test(c)) return c.slice(0, 4);
  }
  for (const sid of node.source_ids) {
    const src = dataset.sourceById.get(sid);
    if (src?.date && /^\d{4}/.test(src.date)) {
      return src.date.slice(0, 4);
    }
  }
  return null;
}

function getEvidenceColor(grade: EvidenceGrade): THREE.Color {
  if (grade === 'Q4') return _highlightColor.clone();
  if (grade === 'Q3') return _sageColor.clone();
  if (grade === 'Q2') return _cobaltColor.clone();
  return _amberColor.clone();
}

function getExecutionColor(node: PositionedNode['node']): THREE.Color {
  if (node.type === 'Goal') return _highlightColor.clone();
  if (node.type === 'Project') return _amberColor.clone();
  if (node.type === 'Habit') return _sageColor.clone();
  if (node.type === 'Task') return _cobaltColor.clone();
  if (node.type === 'Discipline') return new THREE.Color('#e8ecf4');
  if (node.type === 'Hypothesis') return _amberColor.clone();
  return _slateColor.clone();
}

function computeAtlasCoords(
  layout: CelestialLayout,
  dataset: IndexedDataset,
  gradeFilter: EvidenceGrade | 'ALL',
  yearFilter: string | null,
  hideSensitive: boolean
): {
  nodeRecords: Map<string, Node3DRecord>;
  sphereList: Node3DRecord[];
  diamondList: Node3DRecord[];
  clusterPosMap: Map<string, { anchor: ClusterAnchor; vec: THREE.Vector3; labelRank: number }>;
  maxRadius: number;
} {
  const clusterPosMap = new Map<
    string,
    { anchor: ClusterAnchor; vec: THREE.Vector3; labelRank: number }
  >();
  const clusterOrder = Array.from(layout.clusters.values()).sort(
    (a, b) => b.nodeCount - a.nodeCount
  );

  let maxRadius = 28;
  clusterOrder.forEach((c, idx) => {
    const dx = (c.x - layout.centerX) * WORLD_SCALE;
    const dz = (c.y - layout.centerY) * WORLD_SCALE;
    const dist = Math.hypot(dx, dz) + c.orbitRadius * WORLD_SCALE;
    if (dist > maxRadius) maxRadius = dist;
    // Calm, flat equatorial ring height so depth is readable from every angle
    const gentleY = c.domain === '(no domain)' ? -3.0 : 0.4;
    clusterPosMap.set(c.domain, {
      anchor: c,
      vec: new THREE.Vector3(dx, gentleY, dz),
      labelRank: idx,
    });
  });
  maxRadius = THREE.MathUtils.clamp(maxRadius, 32, 62);

  const nodeRecords = new Map<string, Node3DRecord>();
  const sphereList: Node3DRecord[] = [];
  const diamondList: Node3DRecord[] = [];

  for (const pos of layout.nodes.values()) {
    if (hideSensitive && dataset.sensitiveNodeIds.has(pos.node.id)) continue;
    const x = (pos.x - layout.centerX) * WORLD_SCALE;
    const z = (pos.y - layout.centerY) * WORLD_SCALE;

    const isDiscipline = pos.node.type === 'Discipline';
    const isSubdiscipline = pos.node.type === 'Subdiscipline';
    const isExecution =
      pos.node.type === 'Goal' ||
      pos.node.type === 'Project' ||
      pos.node.type === 'Task' ||
      pos.node.type === 'Habit';
    const isDiamond =
      pos.node.type === 'Hypothesis' ||
      pos.node.type === 'Goal' ||
      pos.node.type === 'Project';

    // 1. Domains lens: clean shallow orbital plane with subtle elevation by hierarchy
    const domainY = isDiscipline
      ? 2.2
      : isSubdiscipline
        ? 0.9
        : pos.node.type === 'Goal'
          ? 2.8
          : pos.node.evidence_grade === 'Q4'
            ? 1.4
            : pos.node.evidence_grade === 'Q3'
              ? 0.6
              : -0.6;

    // 2. Evidence lens: 4 razor-sharp horizontal epistemic floors (Q4 top → Q1 base)
    const baseEvY = EVIDENCE_Y[pos.node.evidence_grade] ?? -5;
    const evidenceY = baseEvY + (isDiscipline ? 1.4 : isSubdiscipline ? 0.6 : 0);

    // 3. Execution lens: Goals float highest, Projects/Habits mid-high, Knowledge foundation below
    const executionY =
      pos.node.type === 'Goal'
        ? 16
        : pos.node.type === 'Project'
          ? 9
          : pos.node.type === 'Habit'
            ? 4
            : pos.node.type === 'Task'
              ? 1
              : isDiscipline
                ? -5
                : -9;

    const baseScale = isDiscipline
      ? 1.45
      : pos.node.type === 'Goal'
        ? 1.28
        : isSubdiscipline
          ? 0.9
          : pos.node.type === 'Project'
            ? 0.88
            : pos.node.evidence_grade === 'Q4'
              ? 0.72
              : pos.node.evidence_grade === 'Q3'
                ? 0.6
                : pos.node.evidence_grade === 'Q2'
                  ? 0.46
                  : 0.36;

    const nodeYear = yearFilter ? extractNodeYear(pos.node, dataset) : null;
    const matchesGrade = gradeFilter === 'ALL' || pos.node.evidence_grade === gradeFilter;
    const matchesYear = !yearFilter || nodeYear === yearFilter;

    const domainPos = new THREE.Vector3(x, domainY, z);
    const rec: Node3DRecord = {
      pos,
      domainPos,
      evidencePos: new THREE.Vector3(x * 0.9, evidenceY, z * 0.9),
      executionPos: new THREE.Vector3(
        isExecution ? x * 0.78 : x * 0.96,
        executionY,
        isExecution ? z * 0.78 : z * 0.96
      ),
      vec: domainPos.clone(),
      baseScale,
      isDiamond,
      isExecution,
      instanceIdx: isDiamond ? diamondList.length : sphereList.length,
      domainColor: new THREE.Color(
        pos.node.type === 'Goal'
          ? '#d4ff3a'
          : pos.node.type === 'Hypothesis'
            ? '#ff8b3d'
            : pos.color
      ),
      evidenceColor: getEvidenceColor(pos.node.evidence_grade),
      executionColor: getExecutionColor(pos.node),
      matchesEra: matchesGrade && matchesYear,
      isPrimaryHub: isDiscipline || pos.node.type === 'Goal',
    };

    nodeRecords.set(pos.node.id, rec);
    if (isDiamond) diamondList.push(rec);
    else sphereList.push(rec);
  }

  return { nodeRecords, sphereList, diamondList, clusterPosMap, maxRadius };
}

function getTargetPos(
  rec: Node3DRecord,
  lens: ConstellationLens,
  exploded = false,
  out?: THREE.Vector3
): THREE.Vector3 {
  const base =
    lens === 'evidence'
      ? rec.evidencePos
      : lens === 'execution'
        ? rec.executionPos
        : rec.domainPos;
  const yMult = exploded ? (lens === 'domains' ? 1.85 : 1.38) : 1.0;
  if (out) {
    return out.set(base.x, base.y * yMult, base.z);
  }
  return base;
}

function getLensColor(rec: Node3DRecord, lens: ConstellationLens): THREE.Color {
  if (lens === 'evidence') return rec.evidenceColor;
  if (lens === 'execution') return rec.executionColor;
  return rec.domainColor;
}

function createCompassTicksGeometry(radius: number): THREE.BufferGeometry {
  const pts: number[] = [];
  const totalTicks = 72;
  for (let i = 0; i < totalTicks; i++) {
    const a = (i / totalTicks) * Math.PI * 2;
    const isMajor = i % 6 === 0;
    const inner = radius - (isMajor ? 1.8 : 0.75);
    pts.push(
      Math.cos(a) * inner,
      0,
      Math.sin(a) * inner,
      Math.cos(a) * radius,
      0,
      Math.sin(a) * radius
    );
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return g;
}

function createRingLineGeometry(radius: number, segments = 128): THREE.BufferGeometry {
  const pts: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(Math.cos(a) * radius, 0, Math.sin(a) * radius);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return g;
}

function createCrosshairGeometry(radius: number): THREE.BufferGeometry {
  const pts = [
    -radius, 0, 0, radius, 0, 0,
    0, 0, -radius, 0, 0, radius,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return g;
}

export const SpatialConstellation3D = forwardRef<
  SpatialConstellationHandle,
  SpatialConstellation3DProps
>(function SpatialConstellation3D(
  {
    dataset,
    layout,
    selectedNodeId,
    hoveredNodeId,
    focusedDomain,
    activeBasisFilter,
    hoveredBasis,
    activeGradeFilter,
    activeYearFilter,
    explorationMode,
    hideSensitive,
    hypothesisDecisions,
    compactPreview = false,
    lens = 'domains',
    explodedLayers = false,
    domainWeather = null,
    showWeather = false,
    onProjectionFrame,
    onSelectNode,
    onHoverNode,
    onFocusDomain,
    onZoomPercentChange,
    onWebGLUnavailable,
  },
  ref
) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const labelLayerRef = useRef<HTMLDivElement | null>(null);
  const reticleRef = useRef<HTMLDivElement | null>(null);
  const [contextLost, setContextLost] = useState(false);

  const spatialData = useMemo(
    () =>
      computeAtlasCoords(
        layout,
        dataset,
        activeGradeFilter,
        activeYearFilter,
        hideSensitive
      ),
    [layout, dataset, activeGradeFilter, activeYearFilter, hideSensitive]
  );

  // Latest props & callbacks in refs so Three.js scene stays mounted across React updates
  const propsRef = useRef({
    dataset,
    layout,
    spatialData,
    selectedNodeId,
    hoveredNodeId,
    focusedDomain,
    activeBasisFilter,
    hoveredBasis,
    explorationMode,
    hideSensitive,
    hypothesisDecisions,
    compactPreview,
    lens,
    explodedLayers,
    domainWeather,
    showWeather,
    onProjectionFrame,
    onSelectNode,
    onHoverNode,
    onFocusDomain,
    onZoomPercentChange,
    onWebGLUnavailable,
  });
  propsRef.current = {
    dataset,
    layout,
    spatialData,
    selectedNodeId,
    hoveredNodeId,
    focusedDomain,
    activeBasisFilter,
    hoveredBasis,
    explorationMode,
    hideSensitive,
    hypothesisDecisions,
    compactPreview,
    lens,
    explodedLayers,
    domainWeather,
    showWeather,
    onProjectionFrame,
    onSelectNode,
    onHoverNode,
    onFocusDomain,
    onZoomPercentChange,
    onWebGLUnavailable,
  };

  const threeStateRef = useRef<{
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    camGoalPos: THREE.Vector3 | null;
    camGoalTarget: THREE.Vector3 | null;
    requestRender: () => void;
    wakeMotion: (ms?: number) => void;
    rebuildGraphMeshes: () => void;
    updateVisualStates: () => void;
    triggerLensTransition: (nextLens: ConstellationLens) => void;
  } | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      zoomBy: (factor: number) => {
        const st = threeStateRef.current;
        if (!st) return;
        const target = st.camGoalTarget ?? st.controls.target;
        const offset = (st.camGoalPos ?? st.camera.position).clone().sub(target);
        const dist = THREE.MathUtils.clamp(offset.length() / factor, 16, 175);
        offset.setLength(dist);
        st.camGoalTarget = target.clone();
        st.camGoalPos = target.clone().add(offset);
        st.wakeMotion(1000);
      },
      fitUniverse: () => {
        const st = threeStateRef.current;
        if (!st) return;
        const activeLens = propsRef.current.lens;
        st.camGoalTarget = DEFAULT_TARGET.clone();
        st.camGoalPos = (
          propsRef.current.compactPreview
            ? CAMERA_BY_LENS[activeLens].compact
            : CAMERA_BY_LENS[activeLens].full
        ).clone();
        st.wakeMotion(1200);
      },
      focusDomain: (domain: string | null) => {
        const st = threeStateRef.current;
        if (!st) return;
        const activeLens = propsRef.current.lens;
        if (!domain) {
          st.camGoalTarget = DEFAULT_TARGET.clone();
          st.camGoalPos = (
            propsRef.current.compactPreview
              ? CAMERA_BY_LENS[activeLens].compact
              : CAMERA_BY_LENS[activeLens].full
          ).clone();
          st.wakeMotion(1200);
          return;
        }
        const cInfo = propsRef.current.spatialData.clusterPosMap.get(domain);
        if (!cInfo) return;
        const focusCenter = new THREE.Vector3(cInfo.vec.x, 0, cInfo.vec.z);
        const radial = new THREE.Vector3(focusCenter.x, 0, focusCenter.z);
        if (radial.lengthSq() < 0.01) radial.set(0, 0, 1);
        radial.normalize();
        st.camGoalTarget = focusCenter.clone();
        st.camGoalPos = focusCenter
          .clone()
          .addScaledVector(radial, 24)
          .add(new THREE.Vector3(0, activeLens === 'evidence' ? 12 : 22, 16));
        st.wakeMotion(1200);
      },
      focusNode: (nodeId: string, zoomIn = true) => {
        const st = threeStateRef.current;
        if (!st) return;
        const rec = propsRef.current.spatialData.nodeRecords.get(nodeId);
        if (!rec) return;
        st.camGoalTarget = rec.vec.clone();
        const dir = st.camera.position.clone().sub(st.controls.target);
        if (dir.lengthSq() < 0.01) dir.set(0, 0.48, 0.88);
        dir.normalize();
        const desiredDist = zoomIn ? 19 : Math.min(st.camera.position.distanceTo(st.controls.target), 34);
        st.camGoalPos = rec.vec.clone().addScaledVector(dir, desiredDist);
        st.wakeMotion(1200);
      },
    }),
    []
  );

  // Initialize calm Solar Atlas WebGL Scene once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const { supported, isSoftwareGl } = probeSoftwareWebGL();
    if (!supported) {
      propsRef.current.onWebGLUnavailable?.();
      return;
    }

    const isCoarsePointer =
      Boolean(window.matchMedia?.('(pointer: coarse)').matches) || window.innerWidth < 820;
    const reducedMotion = Boolean(
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    );

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl && !isCoarsePointer,
        powerPreference: 'high-performance',
        alpha: false,
      });
    } catch {
      propsRef.current.onWebGLUnavailable?.();
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, isCoarsePointer ? 1.35 : 1.75)
    );
    renderer.setClearColor(0x07080c, 1);

    const rect = container.getBoundingClientRect();
    let viewW = Math.max(240, Math.round(rect.width || 800));
    let viewH = Math.max(200, Math.round(rect.height || 520));
    renderer.setSize(viewW, viewH);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.willChange = 'transform';
    renderer.domElement.setAttribute(
      'aria-label',
      'Interactive 3D Mind Architecture Spatial Constellation'
    );
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x07080c);
    scene.fog = new THREE.FogExp2(0x07080c, 0.0044);

    // Procedural studio environment map for crisp metallic & satin node readability
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmremGenerator.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    roomEnv.dispose();
    pmremGenerator.dispose();

    const initLens = propsRef.current.lens;
    const camera = new THREE.PerspectiveCamera(42, viewW / viewH, 0.5, 420);
    const startCamPos = propsRef.current.compactPreview
      ? CAMERA_BY_LENS[initLens].compact
      : CAMERA_BY_LENS[initLens].full;
    camera.position.copy(startCamPos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.rotateSpeed = 0.68;
    controls.zoomSpeed = 0.85;
    controls.panSpeed = 0.7;
    controls.minDistance = 16;
    controls.maxDistance = 175;
    controls.maxPolarAngle = Math.PI * 0.82;
    const allowIntroSpin = Boolean(
      propsRef.current.compactPreview && !isSoftwareGl && !reducedMotion
    );
    controls.autoRotate = allowIntroSpin;
    controls.autoRotateSpeed = 0.22;
    controls.target.copy(DEFAULT_TARGET);

    // Balanced, calm obsidian studio lighting (cool cobalt fill + warm key + subtle rim)
    const hemiLight = new THREE.HemisphereLight(0xa3baff, 0x090b10, 1.0);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffe7c9, 1.85);
    keyLight.position.set(38, 66, 44);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x6e8fff, 1.15);
    rimLight.position.set(-48, 22, -46);
    scene.add(rimLight);

    // Whisper-quiet far horizon dust (low opacity so foreground stays razor-clean)
    const starCount = 160;
    const starPositions = new Float32Array(starCount * 3);
    let seed = 48271;
    const nextRand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < starCount; i++) {
      const r = 115 + nextRand() * 110;
      const theta = nextRand() * Math.PI * 2;
      const phi = Math.acos(2 * nextRand() - 1);
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = (nextRand() - 0.5) * 85;
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeom = new THREE.BufferGeometry();
    starGeom.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    const glowTex = createRadialGlowTexture('rgba(255,255,255,1)', 'rgba(137,168,255,0.28)');
    const starMat = new THREE.PointsMaterial({
      size: 0.9,
      map: glowTex,
      color: 0x89a8ff,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    scene.add(new THREE.Points(starGeom, starMat));

    // ---- 1. Equatorial Compass Atlas Stage (replaces noisy red wireframe cube) ----
    const atlasGroup = new THREE.Group();
    atlasGroup.position.y = -2.2;
    const staticGeoms: THREE.BufferGeometry[] = [];
    const staticMats: THREE.Material[] = [];

    const maxR = Math.max(36, propsRef.current.spatialData.maxRadius + 4);
    [0.34, 0.66, 1.0].forEach((ratio, idx) => {
      const r = maxR * ratio;
      const g = createRingLineGeometry(r, 128);
      const m = new THREE.LineBasicMaterial({
        color: idx === 1 ? 0x89a8ff : 0x3b4459,
        transparent: true,
        opacity: idx === 1 ? 0.28 : idx === 2 ? 0.22 : 0.16,
        depthWrite: false,
      });
      staticGeoms.push(g);
      staticMats.push(m);
      atlasGroup.add(new THREE.Line(g, m));
    });

    // Precision outer compass azimuth ticks
    const ticksGeom = createCompassTicksGeometry(maxR + 1.4);
    const ticksMat = new THREE.LineBasicMaterial({
      color: 0x67758f,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });
    staticGeoms.push(ticksGeom);
    staticMats.push(ticksMat);
    atlasGroup.add(new THREE.LineSegments(ticksGeom, ticksMat));

    // Subtle hairline cardinal crosshairs
    const crossGeom = createCrosshairGeometry(maxR * 0.98);
    const crossMat = new THREE.LineBasicMaterial({
      color: 0x394154,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
    });
    staticGeoms.push(crossGeom);
    staticMats.push(crossMat);
    atlasGroup.add(new THREE.LineSegments(crossGeom, crossMat));

    // Quiet center anchor ring + precision celestial gimbal ring
    const centerRingGeom = new THREE.RingGeometry(1.15, 1.42, 48);
    centerRingGeom.rotateX(-Math.PI / 2);
    const centerRingMat = new THREE.MeshBasicMaterial({
      color: 0xd4ff3a,
      transparent: true,
      opacity: 0.44,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    staticGeoms.push(centerRingGeom);
    staticMats.push(centerRingMat);
    const centerRingMesh = new THREE.Mesh(centerRingGeom, centerRingMat);
    atlasGroup.add(centerRingMesh);

    const gimbalRingGeom = createRingLineGeometry(4.2, 64);
    const gimbalRingMat = new THREE.LineBasicMaterial({
      color: 0xa99ce2,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    staticGeoms.push(gimbalRingGeom);
    staticMats.push(gimbalRingMat);
    const coreGimbalRing = new THREE.Line(gimbalRingGeom, gimbalRingMat);
    coreGimbalRing.rotation.x = 0.28;
    coreGimbalRing.rotation.z = 0.14;
    atlasGroup.add(coreGimbalRing);

    const outerCelestialGeom = createRingLineGeometry(maxR + 3.4, 128);
    const outerCelestialMat = new THREE.LineBasicMaterial({
      color: 0x6ca8dc,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
    });
    staticGeoms.push(outerCelestialGeom);
    staticMats.push(outerCelestialMat);
    atlasGroup.add(new THREE.Line(outerCelestialGeom, outerCelestialMat));
    scene.add(atlasGroup);

    // ---- 2. Evidence Monolith: 4 Clean Glass Horizon Floors (Q4 top → Q1 base) ----
    const evidencePlanesGroup = new THREE.Group();
    const evRingRadius = maxR * 0.88;
    EVIDENCE_BANDS.forEach((band) => {
      const rg = createRingLineGeometry(evRingRadius, 96);
      rg.translate(0, band.y, 0);
      const rm = new THREE.LineBasicMaterial({
        color: band.colorHex,
        transparent: true,
        opacity: band.opacity,
        depthWrite: false,
      });
      staticGeoms.push(rg);
      staticMats.push(rm);
      evidencePlanesGroup.add(new THREE.Line(rg, rm));

      const innerRg = createRingLineGeometry(evRingRadius * 0.52, 64);
      innerRg.translate(0, band.y, 0);
      const innerRm = new THREE.LineBasicMaterial({
        color: band.colorHex,
        transparent: true,
        opacity: band.opacity * 0.34,
        depthWrite: false,
      });
      staticGeoms.push(innerRg);
      staticMats.push(innerRm);
      evidencePlanesGroup.add(new THREE.Line(innerRg, innerRm));

      const dg = new THREE.CircleGeometry(evRingRadius, 64);
      dg.rotateX(-Math.PI / 2);
      dg.translate(0, band.y, 0);
      const dm = new THREE.MeshBasicMaterial({
        color: band.colorHex,
        transparent: true,
        opacity: 0.026,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      staticGeoms.push(dg);
      staticMats.push(dm);
      evidencePlanesGroup.add(new THREE.Mesh(dg, dm));
    });
    evidencePlanesGroup.visible = initLens === 'evidence';
    scene.add(evidencePlanesGroup);

    // ---- 3. Execution Monolith: 3 Translucent Architectural Tiers (Goals → Active Work → Knowledge) ----
    const executionPlanesGroup = new THREE.Group();
    EXECUTION_TIERS.forEach((tier) => {
      const tierR = maxR * tier.rRatio;
      const rg = createRingLineGeometry(tierR, 96);
      rg.translate(0, tier.y, 0);
      const rm = new THREE.LineBasicMaterial({
        color: tier.colorHex,
        transparent: true,
        opacity: tier.opacity,
        depthWrite: false,
      });
      staticGeoms.push(rg);
      staticMats.push(rm);
      executionPlanesGroup.add(new THREE.Line(rg, rm));

      const dg = new THREE.CircleGeometry(tierR, 64);
      dg.rotateX(-Math.PI / 2);
      dg.translate(0, tier.y, 0);
      const dm = new THREE.MeshBasicMaterial({
        color: tier.colorHex,
        transparent: true,
        opacity: 0.024,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      staticGeoms.push(dg);
      staticMats.push(dm);
      executionPlanesGroup.add(new THREE.Mesh(dg, dm));
    });
    executionPlanesGroup.visible = initLens === 'execution';
    scene.add(executionPlanesGroup);

    // ---- 4. Subtle vertical targeting ring (billboarded to active node) ----
    const reticleGeom = new THREE.RingGeometry(1.42, 1.62, 48);
    const reticleMat = new THREE.MeshBasicMaterial({
      color: 0xd4ff3a,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const reticleMesh = new THREE.Mesh(reticleGeom, reticleMat);
    reticleMesh.visible = false;
    scene.add(reticleMesh);

    // Dynamic Graph Containers
    const graphGroup = new THREE.Group();
    scene.add(graphGroup);

    const sphereGeom = new THREE.SphereGeometry(1, isCoarsePointer ? 10 : 14, isCoarsePointer ? 8 : 10);
    const sphereMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.34,
      metalness: 0.18,
    });

    const diamondGeom = new THREE.OctahedronGeometry(1.12, 0);
    const diamondMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.24,
      metalness: 0.44,
    });

    const ringOrbitGeom = new THREE.TorusGeometry(1.65, 0.055, 8, 36);
    const ringOrbitMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      metalness: 0.65,
      roughness: 0.28,
      transparent: true,
      opacity: 0.85,
    });

    let sphereMesh: THREE.InstancedMesh | null = null;
    let diamondMesh: THREE.InstancedMesh | null = null;
    let clusterRingMesh: THREE.InstancedMesh | null = null;
    let hubStemsMesh: THREE.LineSegments | null = null;
    let mutedEdgesMesh: THREE.LineSegments | null = null;
    let activeEdgesMesh: THREE.LineSegments | null = null;
    let pulsePoints: THREE.Points | null = null;
    let cachedEdges: CachedEdgeRecord[] = [];
    let hubNodesCache: Node3DRecord[] = [];
    let activeCurves: ActiveCurveRecord[] = [];
    let lastActiveSignature = '__dirty__';
    let lastCameraSig = '';
    let morphProgress = 1;
    let morphingNodes = false;
    let explodedScale = propsRef.current.explodedLayers ? 1.38 : 1.0;
    const _targetTmp = new THREE.Vector3();
    let clusterDomLabels: Array<{
      domain: string;
      pos: THREE.Vector3;
      rank: number;
      el: HTMLButtonElement;
    }> = [];
    let evidenceDomLabels: Array<{ y: number; el: HTMLDivElement }> = [];
    let executionDomLabels: Array<{ y: number; rRatio: number; el: HTMLDivElement }> = [];

    // Build quiet Monolith side labels (shown only in Evidence / Execution lenses)
    const labelLayerInit = labelLayerRef.current;
    if (labelLayerInit) {
      evidenceDomLabels = EVIDENCE_BANDS.map((band) => {
        const el = document.createElement('div');
        el.className =
          'pointer-events-none absolute left-0 top-0 whitespace-nowrap font-mono text-[10px] tracking-[0.04em]';
        el.style.color = `#${band.colorHex.toString(16).padStart(6, '0')}`;
        el.style.opacity = '0.84';
        el.style.display = 'none';
        el.style.willChange = 'transform';
        el.textContent = band.label;
        labelLayerInit.appendChild(el);
        return { y: band.y, el };
      });
      executionDomLabels = EXECUTION_TIERS.map((tier) => {
        const el = document.createElement('div');
        el.className =
          'pointer-events-none absolute left-0 top-0 whitespace-nowrap font-mono text-[10px] tracking-[0.04em]';
        el.style.color = `#${tier.colorHex.toString(16).padStart(6, '0')}`;
        el.style.opacity = '0.82';
        el.style.display = 'none';
        el.style.willChange = 'transform';
        el.textContent = tier.label;
        labelLayerInit.appendChild(el);
        return { y: tier.y, rRatio: tier.rRatio, el };
      });
    }

    const pulseMat = new THREE.PointsMaterial({
      size: 1.9,
      map: glowTex,
      vertexColors: true,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const disposeActiveEdges = () => {
      if (activeEdgesMesh) {
        graphGroup.remove(activeEdgesMesh);
        activeEdgesMesh.geometry.dispose();
        (activeEdgesMesh.material as THREE.Material).dispose();
        activeEdgesMesh = null;
      }
      if (pulsePoints) {
        graphGroup.remove(pulsePoints);
        pulsePoints.geometry.dispose();
        pulsePoints = null;
      }
      activeCurves = [];
    };

    const disposeDynamicChildren = () => {
      if (sphereMesh) {
        graphGroup.remove(sphereMesh);
        sphereMesh.dispose();
        sphereMesh = null;
      }
      if (diamondMesh) {
        graphGroup.remove(diamondMesh);
        diamondMesh.dispose();
        diamondMesh = null;
      }
      if (clusterRingMesh) {
        graphGroup.remove(clusterRingMesh);
        clusterRingMesh.dispose();
        clusterRingMesh = null;
      }
      if (hubStemsMesh) {
        graphGroup.remove(hubStemsMesh);
        hubStemsMesh.geometry.dispose();
        (hubStemsMesh.material as THREE.Material).dispose();
        hubStemsMesh = null;
      }
      if (mutedEdgesMesh) {
        graphGroup.remove(mutedEdgesMesh);
        mutedEdgesMesh.geometry.dispose();
        (mutedEdgesMesh.material as THREE.Material).dispose();
        mutedEdgesMesh = null;
      }
      disposeActiveEdges();
      cachedEdges = [];
      hubNodesCache = [];
      lastActiveSignature = '__dirty__';
    };

    const computeArcMid = (p0: THREE.Vector3, p2: THREE.Vector3, srcDom: string, tgtDom: string, out: THREE.Vector3) => {
      out.copy(p0).lerp(p2, 0.5);
      const dist = p0.distanceTo(p2);
      const isCross = srcDom !== tgtDom;
      out.y += isCross ? Math.min(11, dist * 0.2) : Math.min(3.5, dist * 0.12);
      if (isCross) {
        out.x *= 0.9;
        out.z *= 0.9;
      }
    };

    const appendQuadraticArc = (
      positions: number[],
      colors: number[],
      p0: THREE.Vector3,
      p1: THREE.Vector3,
      p2: THREE.Vector3,
      col: THREE.Color,
      segments = 10
    ) => {
      for (let s = 0; s < segments; s++) {
        const t0 = s / segments;
        const t1 = (s + 1) / segments;
        const inv0 = 1 - t0;
        const inv1 = 1 - t1;
        positions.push(
          inv0 * inv0 * p0.x + 2 * inv0 * t0 * p1.x + t0 * t0 * p2.x,
          inv0 * inv0 * p0.y + 2 * inv0 * t0 * p1.y + t0 * t0 * p2.y,
          inv0 * inv0 * p0.z + 2 * inv0 * t0 * p1.z + t0 * t0 * p2.z,
          inv1 * inv1 * p0.x + 2 * inv1 * t1 * p1.x + t1 * t1 * p2.x,
          inv1 * inv1 * p0.y + 2 * inv1 * t1 * p1.y + t1 * t1 * p2.y,
          inv1 * inv1 * p0.z + 2 * inv1 * t1 * p1.z + t1 * t1 * p2.z
        );
        colors.push(col.r, col.g, col.b, col.r, col.g, col.b);
      }
    };

    const rebuildHubStems = () => {
      if (hubStemsMesh) {
        graphGroup.remove(hubStemsMesh);
        hubStemsMesh.geometry.dispose();
        (hubStemsMesh.material as THREE.Material).dispose();
        hubStemsMesh = null;
      }
      if (hubNodesCache.length === 0) return;
      const stemPos: number[] = [];
      const activeLens = propsRef.current.lens;
      const floorY = activeLens === 'evidence' ? -15 * explodedScale : activeLens === 'execution' ? -8 * explodedScale : -2.2;
      for (let i = 0; i < hubNodesCache.length; i++) {
        const r = hubNodesCache[i];
        stemPos.push(r.vec.x, r.vec.y, r.vec.z, r.vec.x, floorY, r.vec.z);
        // Subtle radial celestial spoke anchoring Discipline hubs to the central Core
        if (activeLens === 'domains' && r.pos.node.type === 'Discipline') {
          stemPos.push(r.vec.x, r.vec.y, r.vec.z, 0, 0, 0);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(stemPos, 3));
      hubStemsMesh = new THREE.LineSegments(
        g,
        new THREE.LineBasicMaterial({
          color: _hubLineColor,
          transparent: true,
          opacity: 0.44,
          depthWrite: false,
        })
      );
      graphGroup.add(hubStemsMesh);
    };

    const rebuildMutedEdges = () => {
      if (mutedEdgesMesh) {
        graphGroup.remove(mutedEdgesMesh);
        mutedEdgesMesh.geometry.dispose();
        (mutedEdgesMesh.material as THREE.Material).dispose();
        mutedEdgesMesh = null;
      }
      const mutedPos: number[] = [];
      const mutedCol: number[] = [];
      for (let i = 0; i < cachedEdges.length; i++) {
        const edge = cachedEdges[i];
        if (edge.basis === 'structural') continue;
        computeArcMid(edge.srcRec.vec, edge.tgtRec.vec, edge.srcDom, edge.tgtDom, _mid);
        appendQuadraticArc(mutedPos, mutedCol, edge.srcRec.vec, _mid, edge.tgtRec.vec, edge.color, 6);
      }
      if (mutedPos.length > 0) {
        const mg = new THREE.BufferGeometry();
        mg.setAttribute('position', new THREE.Float32BufferAttribute(mutedPos, 3));
        mg.setAttribute('color', new THREE.Float32BufferAttribute(mutedCol, 3));
        mutedEdgesMesh = new THREE.LineSegments(
          mg,
          new THREE.LineBasicMaterial({
            vertexColors: true,
            transparent: true,
            opacity: 0.14,
            depthWrite: false,
          })
        );
        graphGroup.add(mutedEdgesMesh);
      }
    };

    const syncNodeInstances = () => {
      const {
        spatialData: sd,
        dataset: ds,
        selectedNodeId: selId,
        hoveredNodeId: hovId,
        focusedDomain: focDom,
        explorationMode: expMode,
        activeBasisFilter: basisVis,
        hideSensitive: hideSens,
        lens: activeLens,
      } = propsRef.current;

      const actId = hovId ?? selId;
      const neighborSet = new Set<string>();
      if (actId) {
        neighborSet.add(actId);
        for (const e of ds.edgesByNodeId.get(actId) ?? []) {
          if (!basisVis[e.basis]) continue;
          if (hideSens && (ds.sensitiveNodeIds.has(e.source) || ds.sensitiveNodeIds.has(e.target))) continue;
          neighborSet.add(e.source);
          neighborSet.add(e.target);
        }
      }

      const updateList = (mesh: THREE.InstancedMesh | null, list: Node3DRecord[]) => {
        if (!mesh) return;
        for (let i = 0; i < list.length; i++) {
          const rec = list[i];
          const nid = rec.pos.node.id;
          const isSelected = nid === selId;
          const isHovered = nid === hovId;
          const isNeighbor = neighborSet.has(nid);
          const inDomain =
            !focDom ||
            rec.pos.primaryDomain === focDom ||
            rec.pos.node.domains.includes(focDom);

          let active = rec.matchesEra && inDomain;
          if (actId) {
            active = isNeighbor && rec.matchesEra;
          } else if (activeLens === 'execution') {
            active = active && (rec.isExecution || rec.pos.node.type === 'Discipline');
          } else if (expMode === 'q3') {
            active =
              active &&
              (rec.pos.node.evidence_grade === 'Q3' ||
                rec.pos.node.evidence_grade === 'Q4' ||
                rec.pos.node.type === 'Discipline');
          }

          const scaleMult =
            isSelected || isHovered
              ? 1.62
              : active
                ? activeLens === 'execution' && rec.isExecution
                  ? 1.24
                  : 1.0
                : 0.44;

          if (rec.isDiamond) {
            _euler.set(0.32, i * 0.38, 0.14);
            _quat.setFromEuler(_euler);
          } else {
            _quat.identity();
          }
          _scaleVec.setScalar(rec.baseScale * scaleMult);
          _mat4.compose(rec.vec, _quat, _scaleVec);
          mesh.setMatrixAt(i, _mat4);

          const baseCol = getLensColor(rec, activeLens);
          if (isSelected || isHovered) {
            mesh.setColorAt(i, _highlightColor);
          } else if (active) {
            mesh.setColorAt(i, baseCol);
          } else {
            // Unrelated content gracefully recedes to ~28% contrast (readable, never vanished)
            _colorTmp.copy(baseCol).lerp(_dimColor, 0.72);
            mesh.setColorAt(i, _colorTmp);
          }
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      };

      updateList(sphereMesh, sd.sphereList);
      updateList(diamondMesh, sd.diamondList);

      // Keep discipline/goal orbital halo rings locked to live morphed positions
      // When Intellectual Weather is enabled, subtly scale halos from real evidence/recency ratios
      if (clusterRingMesh && hubNodesCache.length > 0) {
        const weatherMap = propsRef.current.showWeather ? propsRef.current.domainWeather : null;
        for (let i = 0; i < hubNodesCache.length; i++) {
          const rec = hubNodesCache[i];
          const inDomain =
            !focDom ||
            rec.pos.primaryDomain === focDom ||
            rec.pos.node.domains.includes(focDom);
          const highlighted = rec.pos.node.id === actId || (inDomain && !actId);
          const wIntensity = weatherMap ? (weatherMap[rec.pos.primaryDomain] ?? 0) : 0;
          const weatherScale = weatherMap ? 0.86 + wIntensity * 0.42 : 1.0;
          _euler.set(Math.PI / 2, 0, 0);
          _quat.setFromEuler(_euler);
          _scaleVec.setScalar(rec.baseScale * (highlighted ? weatherScale : 0.72));
          _mat4.compose(rec.vec, _quat, _scaleVec);
          clusterRingMesh.setMatrixAt(i, _mat4);
          _colorTmp.copy(getLensColor(rec, activeLens));
          if (!highlighted) _colorTmp.lerp(_dimColor, 0.68);
          clusterRingMesh.setColorAt(i, _colorTmp);
        }
        clusterRingMesh.instanceMatrix.needsUpdate = true;
        if (clusterRingMesh.instanceColor) clusterRingMesh.instanceColor.needsUpdate = true;
      }
    };

    const rebuildGraphMeshes = () => {
      disposeDynamicChildren();
      const {
        spatialData: sd,
        dataset: ds,
        hypothesisDecisions: decisions,
        activeBasisFilter: basisVis,
        explorationMode: expMode,
        hideSensitive: hideSens,
        lens: activeLens,
      } = propsRef.current;

      // Place nodes immediately at current lens target on rebuild
      const exp = propsRef.current.explodedLayers;
      for (const rec of sd.nodeRecords.values()) {
        getTargetPos(rec, activeLens, exp, rec.vec);
      }

      if (sd.sphereList.length > 0) {
        sphereMesh = new THREE.InstancedMesh(sphereGeom, sphereMat, sd.sphereList.length);
        sphereMesh.layers.enable(1);
        graphGroup.add(sphereMesh);
      }

      if (sd.diamondList.length > 0) {
        diamondMesh = new THREE.InstancedMesh(diamondGeom, diamondMat, sd.diamondList.length);
        diamondMesh.layers.enable(1);
        graphGroup.add(diamondMesh);
      }

      hubNodesCache = Array.from(sd.nodeRecords.values()).filter((r) => r.isPrimaryHub);
      if (hubNodesCache.length > 0) {
        clusterRingMesh = new THREE.InstancedMesh(ringOrbitGeom, ringOrbitMat, hubNodesCache.length);
        graphGroup.add(clusterRingMesh);
      }

      // Precompute semantic/structural edge cache (reuses live node.vec references)
      const nextCached: CachedEdgeRecord[] = [];
      ds.raw.edges.forEach((edge: KnowledgeEdge) => {
        if (edge.source === edge.target) return;
        if (!basisVis[edge.basis]) return;
        if (hideSens && (ds.sensitiveNodeIds.has(edge.source) || ds.sensitiveNodeIds.has(edge.target))) return;
        if (expMode === 'q3') {
          const sN = ds.nodeById.get(edge.source);
          const tN = ds.nodeById.get(edge.target);
          if (sN?.evidence_grade !== 'Q3' && tN?.evidence_grade !== 'Q3') return;
        }
        const s = sd.nodeRecords.get(edge.source);
        const t = sd.nodeRecords.get(edge.target);
        if (!s || !t) return;
        const decision = decisions[edge.id];
        if (decision === 'rejected') return;

        const edgeHex =
          decision === 'confirmed'
            ? '#72e3a8'
            : edge.basis === 'explicit'
              ? '#d4ff3a'
              : edge.basis === 'inferred'
                ? '#ff8b3d'
                : BASIS_META[edge.basis].color;

        nextCached.push({
          id: edge.id,
          source: edge.source,
          target: edge.target,
          basis: edge.basis,
          srcRec: s,
          tgtRec: t,
          srcDom: s.pos.primaryDomain,
          tgtDom: t.pos.primaryDomain,
          color: new THREE.Color(edgeHex),
        });
      });
      cachedEdges = nextCached;

      syncNodeInstances();
      sphereMesh?.computeBoundingSphere();
      diamondMesh?.computeBoundingSphere();
      clusterRingMesh?.computeBoundingSphere();
      rebuildHubStems();
      rebuildMutedEdges();

      // Rebuild projected hub labels (clean, minimal, shown even in Overview!)
      const labelLayer = labelLayerRef.current;
      if (labelLayer) {
        for (const old of clusterDomLabels) old.el.remove();
        clusterDomLabels = [];
        lastCameraSig = '';
        const maxLabels = propsRef.current.compactPreview ? 7 : 12;
        for (const [domain, cInfo] of sd.clusterPosMap.entries()) {
          if (domain === '(no domain)') continue;
          if (cInfo.labelRank >= maxLabels) continue;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className =
            'pointer-events-auto absolute left-0 top-0 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border border-white/[0.12] bg-[#07090e]/92 px-2 py-0.5 text-[10px] font-medium tracking-[-0.01em] text-[#e9ecf2] transition-colors hover:border-[#d4ff3a]/70 hover:text-[#d4ff3a]';
          btn.style.willChange = 'transform';
          const shortLabel = cInfo.anchor.theme.shortName;
          const dot = document.createElement('span');
          dot.className = 'mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle';
          dot.style.backgroundColor = cInfo.anchor.theme.color;
          btn.appendChild(dot);
          btn.appendChild(document.createTextNode(shortLabel));
          btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const nextDom = propsRef.current.focusedDomain === domain ? null : domain;
            propsRef.current.onFocusDomain?.(nextDom);
          });
          labelLayer.appendChild(btn);
          clusterDomLabels.push({
            domain,
            pos: new THREE.Vector3(cInfo.vec.x, 4.4, cInfo.vec.z),
            rank: cInfo.labelRank,
            el: btn,
          });
        }
      }
    };

    const updateActiveEdges = (
      actId: string | null,
      focDom: string | null,
      hovBasis: ConnectionBasis | null,
      activeLens: ConstellationLens
    ) => {
      const sig = `${actId ?? ''}|${focDom ?? ''}|${hovBasis ?? ''}|${activeLens}|${morphProgress.toFixed(2)}`;
      if (sig === lastActiveSignature) return;
      lastActiveSignature = sig;

      disposeActiveEdges();

      const activePos: number[] = [];
      const activeCol: number[] = [];
      const activeCurvesNext: ActiveCurveRecord[] = [];

      const showFocusedSet = actId !== null || focDom !== null || hovBasis !== null;
      const showGoalThreads = !showFocusedSet && activeLens === 'execution';

      if (showFocusedSet || showGoalThreads) {
        for (let i = 0; i < cachedEdges.length; i++) {
          const edge = cachedEdges[i];
          const isNodeTouch =
            actId !== null && (edge.source === actId || edge.target === actId);
          const isBasisMatch = hovBasis !== null && edge.basis === hovBasis;
          const isDomainMatch =
            focDom !== null &&
            (edge.srcDom === focDom || edge.tgtDom === focDom) &&
            edge.basis !== 'structural';
          const isGoalBridge =
            showGoalThreads &&
            (edge.srcRec.pos.node.type === 'Goal' ||
              edge.tgtRec.pos.node.type === 'Goal' ||
              (edge.srcRec.isExecution && edge.tgtRec.isExecution));

          if (isNodeTouch || isBasisMatch || isDomainMatch || isGoalBridge) {
            const p0 = edge.srcRec.vec.clone();
            const p2 = edge.tgtRec.vec.clone();
            const p1 = new THREE.Vector3();
            computeArcMid(p0, p2, edge.srcDom, edge.tgtDom, p1);
            const col = actId ? edge.color : isGoalBridge ? _highlightColor : edge.color;
            appendQuadraticArc(activePos, activeCol, p0, p1, p2, col, 12);
            // Keep directional pulse beads restrained (max 14) so motion reads like a signal, not noise
            if (activeCurvesNext.length < 14) {
              activeCurvesNext.push({
                p0,
                p1,
                p2,
                color: col.clone(),
                seed: (activeCurvesNext.length * 0.21) % 1,
              });
            }
          }
        }
      }

      if (activePos.length > 0) {
        const ag = new THREE.BufferGeometry();
        ag.setAttribute('position', new THREE.Float32BufferAttribute(activePos, 3));
        ag.setAttribute('color', new THREE.Float32BufferAttribute(activeCol, 3));
        activeEdgesMesh = new THREE.LineSegments(
          ag,
          new THREE.LineBasicMaterial({
            vertexColors: true,
            transparent: true,
            opacity: actId ? 0.95 : 0.65,
            depthWrite: false,
          })
        );
        graphGroup.add(activeEdgesMesh);
      }

      activeCurves = activeCurvesNext;
      if (activeCurves.length > 0 && !reducedMotion) {
        const pCount = activeCurves.length;
        const pPositions = new Float32Array(pCount * 3);
        const pColors = new Float32Array(pCount * 3);
        for (let i = 0; i < pCount; i++) {
          const c = activeCurves[i];
          pPositions[i * 3] = c.p0.x;
          pPositions[i * 3 + 1] = c.p0.y;
          pPositions[i * 3 + 2] = c.p0.z;
          pColors[i * 3] = c.color.r;
          pColors[i * 3 + 1] = c.color.g;
          pColors[i * 3 + 2] = c.color.b;
        }
        const pg = new THREE.BufferGeometry();
        pg.setAttribute('position', new THREE.BufferAttribute(pPositions, 3));
        pg.setAttribute('color', new THREE.BufferAttribute(pColors, 3));
        pulsePoints = new THREE.Points(pg, pulseMat);
        graphGroup.add(pulsePoints);
      }
    };

    const updateVisualStates = () => {
      const {
        spatialData: sd,
        selectedNodeId: selId,
        hoveredNodeId: hovId,
        focusedDomain: focDom,
        hoveredBasis: hovBasis,
        lens: activeLens,
      } = propsRef.current;

      atlasGroup.visible = activeLens === 'domains';
      evidencePlanesGroup.visible = activeLens === 'evidence';
      executionPlanesGroup.visible = activeLens === 'execution';

      syncNodeInstances();

      const actId = hovId ?? selId;
      if (mutedEdgesMesh) {
        (mutedEdgesMesh.material as THREE.LineBasicMaterial).opacity = actId
          ? 0.035
          : focDom
            ? 0.055
            : activeLens === 'execution'
              ? 0.06
              : 0.12;
      }

      updateActiveEdges(actId, focDom, hovBasis, activeLens);

      // Update cluster label styling
      for (const item of clusterDomLabels) {
        const isActive = focDom === item.domain;
        const dimmed = focDom !== null && !isActive;
        item.el.style.opacity = activeLens === 'evidence' ? '0' : dimmed ? '0.26' : '0.96';
        item.el.style.borderColor = isActive
          ? 'rgba(212, 255, 58, 0.7)'
          : 'rgba(255, 255, 255, 0.12)';
      }

      // Position targeting ring on hovered or selected node
      const targetId = hovId ?? selId;
      const targetRec = targetId ? sd.nodeRecords.get(targetId) : undefined;
      if (targetRec) {
        reticleMesh.visible = true;
        reticleMesh.position.copy(targetRec.vec);
        reticleMesh.scale.setScalar(Math.max(1.25, targetRec.baseScale * 1.45));
      } else {
        reticleMesh.visible = false;
      }
      lastCameraSig = '';
    };

    const triggerLensTransition = (nextLens: ConstellationLens) => {
      morphingNodes = !reducedMotion;
      morphProgress = reducedMotion ? 1 : 0;
      if (reducedMotion) {
        for (const rec of propsRef.current.spatialData.nodeRecords.values()) {
          getTargetPos(rec, nextLens, propsRef.current.explodedLayers, rec.vec);
        }
        explodedScale = propsRef.current.explodedLayers ? 1.38 : 1.0;
        evidencePlanesGroup.scale.y = explodedScale;
        executionPlanesGroup.scale.y = explodedScale;
        rebuildHubStems();
        rebuildMutedEdges();
      }
      updateVisualStates();
      const st = threeStateRef.current;
      if (st && !propsRef.current.focusedDomain && !propsRef.current.selectedNodeId) {
        st.camGoalTarget = DEFAULT_TARGET.clone();
        st.camGoalPos = (
          propsRef.current.compactPreview
            ? CAMERA_BY_LENS[nextLens].compact
            : CAMERA_BY_LENS[nextLens].full
        ).clone();
      }
      wakeMotion(1800);
    };

    // Frame pacing & bounded kinetic render scheduler (0% idle GPU when resting)
    let rafId = 0;
    let timerId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let lastTime = performance.now();
    let lastZoomReported = -1;
    let autoRotateUntil = allowIntroSpin ? performance.now() + 4200 : 0;
    let kineticUntil = allowIntroSpin ? performance.now() + 4200 : 0;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (!gl || typeof gl.fenceSync !== 'function') {
        timerId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (state === gl.UNSIGNALED) {
          timerId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          timerId = window.setTimeout(cb, 80);
        }
      };
      timerId = window.setTimeout(poll, 5);
    };

    const projectDomOverlays = (w: number, h: number) => {
      const focusId = propsRef.current.hoveredNodeId ?? propsRef.current.selectedNodeId ?? '';
      const activeLens = propsRef.current.lens;
      const focDom = propsRef.current.focusedDomain ?? '';
      const exp = propsRef.current.explodedLayers ? '1' : '0';
      const camSig = `${camera.position.x.toFixed(1)},${camera.position.y.toFixed(1)},${camera.position.z.toFixed(1)},${controls.target.x.toFixed(1)},${controls.target.y.toFixed(1)},${controls.target.z.toFixed(1)},${w}x${h},${focusId},${activeLens},${focDom},${exp},${explodedScale.toFixed(2)}`;
      if (camSig === lastCameraSig) return;
      lastCameraSig = camSig;

      // Project cluster hub labels with simple bounding-box collision culling so text never piles up
      const placedBoxes: Array<{ l: number; r: number; t: number; b: number }> = [];
      for (let i = 0; i < clusterDomLabels.length; i++) {
        const item = clusterDomLabels[i];
        if (activeLens === 'evidence') {
          item.el.style.display = 'none';
          continue;
        }
        _vec3.copy(item.pos).project(camera);
        if (_vec3.z > 1 || _vec3.z < -1) {
          item.el.style.display = 'none';
          continue;
        }
        const sx = (_vec3.x * 0.5 + 0.5) * w;
        const sy = (-_vec3.y * 0.5 + 0.5) * h;
        if (sx < 40 || sx > w - 40 || sy < 28 || sy > h - 42) {
          item.el.style.display = 'none';
          continue;
        }
        const halfW = 54;
        const box = { l: sx - halfW, r: sx + halfW, t: sy - 24, b: sy + 2 };
        const overlaps = placedBoxes.some(
          (p) => !(box.r < p.l || box.l > p.r || box.b < p.t || box.t > p.b)
        );
        if (overlaps && propsRef.current.focusedDomain !== item.domain) {
          item.el.style.display = 'none';
          continue;
        }
        placedBoxes.push(box);
        item.el.style.display = 'block';
        item.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
      }

      // Project 4 clean floor labels when in Evidence lens
      for (let i = 0; i < evidenceDomLabels.length; i++) {
        const item = evidenceDomLabels[i];
        if (activeLens !== 'evidence') {
          item.el.style.display = 'none';
          continue;
        }
        _vec3.set(-evRingRadius * 0.92, item.y * explodedScale + 0.6, 0).project(camera);
        if (_vec3.z > 1 || _vec3.z < -1) {
          item.el.style.display = 'none';
          continue;
        }
        const sx = Math.max(12, Math.min(w - 140, (_vec3.x * 0.5 + 0.5) * w));
        const sy = (-_vec3.y * 0.5 + 0.5) * h;
        item.el.style.display = 'block';
        item.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(0, -50%)`;
      }

      // Project 3 architectural tier labels when in Execution lens
      for (let i = 0; i < executionDomLabels.length; i++) {
        const item = executionDomLabels[i];
        if (activeLens !== 'execution') {
          item.el.style.display = 'none';
          continue;
        }
        _vec3.set(-maxR * item.rRatio * 0.94, item.y * explodedScale + 0.6, 0).project(camera);
        if (_vec3.z > 1 || _vec3.z < -1) {
          item.el.style.display = 'none';
          continue;
        }
        const sx = Math.max(12, Math.min(w - 165, (_vec3.x * 0.5 + 0.5) * w));
        const sy = (-_vec3.y * 0.5 + 0.5) * h;
        item.el.style.display = 'block';
        item.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(0, -50%)`;
      }

      // Focus targeting DOM ring
      const retEl = reticleRef.current;
      if (retEl) {
        const focusRec = focusId
          ? propsRef.current.spatialData.nodeRecords.get(focusId)
          : undefined;
        if (!focusRec) {
          retEl.style.display = 'none';
        } else {
          _vec3.copy(focusRec.vec).project(camera);
          if (_vec3.z > 1 || _vec3.z < -1) {
            retEl.style.display = 'none';
          } else {
            const sx = (_vec3.x * 0.5 + 0.5) * w;
            const sy = (-_vec3.y * 0.5 + 0.5) * h;
            retEl.style.display = 'block';
            retEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
          }
        }
      }

      // Emit imperative screen-space projection snapshot to translucent BrainCoreOverlay
      const emitProjection = propsRef.current.onProjectionFrame;
      if (emitProjection) {
        _vec3.set(0, 0, 0).project(camera);
        const coreX = (_vec3.x * 0.5 + 0.5) * w;
        const coreY = (-_vec3.y * 0.5 + 0.5) * h;

        const brainWorldY =
          activeLens === 'evidence'
            ? 22 * explodedScale
            : activeLens === 'execution'
              ? 20 * explodedScale
              : 13 * explodedScale;
        _vec3.set(0, brainWorldY, 0).project(camera);
        const brainX = (_vec3.x * 0.5 + 0.5) * w;
        const brainY = (-_vec3.y * 0.5 + 0.5) * h;

        const offset = camera.position.clone().sub(controls.target);
        const dist = Math.max(16, offset.length());
        const baseCamDist = propsRef.current.compactPreview ? 88 : 96;
        const scale = THREE.MathUtils.clamp(baseCamDist / dist, 0.58, 1.38);
        const yaw = THREE.MathUtils.clamp(offset.x / dist, -1, 1);
        const pitch = THREE.MathUtils.clamp(offset.y / dist - 0.35, -1, 1);

        const projectedHubs: ProjectedAnchor[] = [];
        for (const [domain, cInfo] of propsRef.current.spatialData.clusterPosMap.entries()) {
          if (domain === '(no domain)') continue;
          if (projectedHubs.length >= 12) break;
          _vec3.copy(cInfo.vec).project(camera);
          if (_vec3.z > 1 || _vec3.z < -1) continue;
          projectedHubs.push({
            id: `hub:${domain}`,
            label: cInfo.anchor.theme.shortName,
            domain,
            color: cInfo.anchor.theme.color,
            x: (_vec3.x * 0.5 + 0.5) * w,
            y: (-_vec3.y * 0.5 + 0.5) * h,
            isActive: propsRef.current.focusedDomain === domain,
          });
        }
        // Include up to 4 top diamond goals/hypotheses for delicate Core tethers
        const diamonds = propsRef.current.spatialData.diamondList;
        let addedDiamonds = 0;
        for (let i = 0; i < diamonds.length && addedDiamonds < 4; i++) {
          const rec = diamonds[i];
          if (rec.pos.node.type !== 'Goal' && rec.pos.node.type !== 'Hypothesis') continue;
          _vec3.copy(rec.vec).project(camera);
          if (_vec3.z > 1 || _vec3.z < -1) continue;
          addedDiamonds += 1;
          projectedHubs.push({
            id: rec.pos.node.id,
            label: rec.pos.node.title,
            domain: rec.pos.primaryDomain,
            color: rec.pos.node.type === 'Goal' ? '#d4ff3a' : '#ff8b3d',
            x: (_vec3.x * 0.5 + 0.5) * w,
            y: (-_vec3.y * 0.5 + 0.5) * h,
            isDiamond: true,
            isActive: focusId === rec.pos.node.id,
          });
        }

        let focusNode: BrainProjectionSnapshot['focusNode'] = null;
        if (focusId) {
          const focusRec = propsRef.current.spatialData.nodeRecords.get(focusId);
          if (focusRec) {
            _vec3.copy(focusRec.vec).project(camera);
            if (_vec3.z <= 1 && _vec3.z >= -1) {
              focusNode = {
                x: (_vec3.x * 0.5 + 0.5) * w,
                y: (-_vec3.y * 0.5 + 0.5) * h,
                color: '#' + getLensColor(focusRec, activeLens).getHexString(),
                domain: focusRec.pos.primaryDomain,
              };
            }
          }
        }

        emitProjection({
          width: w,
          height: h,
          coreX,
          coreY,
          brainX,
          brainY,
          scale,
          yaw,
          pitch,
          hubs: projectedHubs,
          focusNode,
        });
      }
    };

    const drawFrame = (now: number) => {
      rafId = 0;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      if (controls.autoRotate && now > autoRotateUntil) {
        controls.autoRotate = false;
      }

      let keepAnimating = false;

      // Smooth damped vertical exploded-ring expansion when Layers Show is expanded
      const targetExploded = propsRef.current.explodedLayers ? 1.38 : 1.0;
      if (Math.abs(explodedScale - targetExploded) > 0.004) {
        explodedScale = reducedMotion
          ? targetExploded
          : THREE.MathUtils.damp(explodedScale, targetExploded, 7.5, dt);
        evidencePlanesGroup.scale.y = explodedScale;
        executionPlanesGroup.scale.y = explodedScale;
        atlasGroup.position.y = -2.2 - (explodedScale - 1.0) * 8.5;
        keepAnimating = true;
      }

      // Smooth damped node morph between Domains ↔ Evidence ↔ Execution lenses & exploded height
      if (morphingNodes) {
        const activeLens = propsRef.current.lens;
        const exp = propsRef.current.explodedLayers;
        let maxDelta = 0;
        for (const rec of propsRef.current.spatialData.nodeRecords.values()) {
          const tgt = getTargetPos(rec, activeLens, exp, _targetTmp);
          const nx = THREE.MathUtils.damp(rec.vec.x, tgt.x, 7.5, dt);
          const ny = THREE.MathUtils.damp(rec.vec.y, tgt.y, 7.5, dt);
          const nz = THREE.MathUtils.damp(rec.vec.z, tgt.z, 7.5, dt);
          const d = Math.abs(nx - tgt.x) + Math.abs(ny - tgt.y) + Math.abs(nz - tgt.z);
          if (d > maxDelta) maxDelta = d;
          rec.vec.set(nx, ny, nz);
        }
        morphProgress = Math.min(1, morphProgress + dt * 2.5);
        syncNodeInstances();
        rebuildHubStems();
        rebuildMutedEdges();
        lastActiveSignature = '__dirty__';
        updateActiveEdges(
          propsRef.current.hoveredNodeId ?? propsRef.current.selectedNodeId,
          propsRef.current.focusedDomain,
          propsRef.current.hoveredBasis,
          activeLens
        );
        if (maxDelta < 0.06) {
          for (const rec of propsRef.current.spatialData.nodeRecords.values()) {
            getTargetPos(rec, activeLens, exp, rec.vec);
          }
          morphingNodes = false;
          morphProgress = 1;
          syncNodeInstances();
          rebuildHubStems();
          rebuildMutedEdges();
          lastActiveSignature = '__dirty__';
          updateActiveEdges(
            propsRef.current.hoveredNodeId ?? propsRef.current.selectedNodeId,
            propsRef.current.focusedDomain,
            propsRef.current.hoveredBasis,
            activeLens
          );
        } else {
          keepAnimating = true;
        }
      }

      const st = threeStateRef.current;
      if (st && st.camGoalPos && st.camGoalTarget) {
        if (reducedMotion) {
          camera.position.copy(st.camGoalPos);
          controls.target.copy(st.camGoalTarget);
          st.camGoalPos = null;
          st.camGoalTarget = null;
        } else {
          camera.position.x = THREE.MathUtils.damp(camera.position.x, st.camGoalPos.x, 7.5, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, st.camGoalPos.y, 7.5, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, st.camGoalPos.z, 7.5, dt);
          controls.target.x = THREE.MathUtils.damp(controls.target.x, st.camGoalTarget.x, 7.5, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, st.camGoalTarget.y, 7.5, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, st.camGoalTarget.z, 7.5, dt);
          if (
            camera.position.distanceTo(st.camGoalPos) < 0.1 &&
            controls.target.distanceTo(st.camGoalTarget) < 0.1
          ) {
            camera.position.copy(st.camGoalPos);
            controls.target.copy(st.camGoalTarget);
            st.camGoalPos = null;
            st.camGoalTarget = null;
          } else {
            keepAnimating = true;
          }
        }
      }

      const controlsMoved = controls.update();
      if (controlsMoved || controls.autoRotate) {
        keepAnimating = true;
      }

      const kineticActive =
        now < kineticUntil && !reducedMotion && !isSoftwareGl && !document.hidden;
      if (kineticActive) {
        const elapsed = now * 0.001;
        // Subtle calm breath on center origin ring + slow celestial gimbal sweep
        const breath = 1 + Math.sin(elapsed * 1.45) * 0.06;
        centerRingMesh.scale.setScalar(breath);
        coreGimbalRing.rotation.y = elapsed * 0.14;

        if (reticleMesh.visible) {
          reticleMesh.lookAt(camera.position);
          reticleMesh.rotation.z = elapsed * 0.65;
        }
        if (pulsePoints && activeCurves.length > 0) {
          const posAttr = pulsePoints.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          for (let i = 0; i < activeCurves.length; i++) {
            const c = activeCurves[i];
            const t = (elapsed * 0.42 + c.seed) % 1;
            const inv = 1 - t;
            arr[i * 3] = inv * inv * c.p0.x + 2 * inv * t * c.p1.x + t * t * c.p2.x;
            arr[i * 3 + 1] = inv * inv * c.p0.y + 2 * inv * t * c.p1.y + t * t * c.p2.y;
            arr[i * 3 + 2] = inv * inv * c.p0.z + 2 * inv * t * c.p1.z + t * t * c.p2.z;
          }
          posAttr.needsUpdate = true;
        }
        keepAnimating = true;
      } else if (reticleMesh.visible) {
        reticleMesh.lookAt(camera.position);
      }

      const camDist = camera.position.distanceTo(controls.target);
      const pct = Math.round(THREE.MathUtils.clamp((96 / Math.max(16, camDist)) * 100, 35, 320));
      if (Math.abs(pct - lastZoomReported) >= 3) {
        lastZoomReported = pct;
        propsRef.current.onZoomPercentChange?.(pct);
      }

      projectDomOverlays(viewW, viewH);
      renderer.render(scene, camera);

      const finishFrame = () => {
        renderBusy = false;
        if (renderDirty || (keepAnimating && !document.hidden)) {
          requestRender();
        }
      };

      if (isSoftwareGl) {
        afterDraw(finishFrame);
      } else {
        finishFrame();
      }
    };

    const requestRender = () => {
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      rafId = requestAnimationFrame((ts) => {
        renderDirty = false;
        drawFrame(ts);
      });
    };

    const wakeMotion = (ms = 1200) => {
      if (!reducedMotion && !isSoftwareGl) {
        kineticUntil = Math.max(kineticUntil, performance.now() + ms);
      }
      requestRender();
    };

    threeStateRef.current = {
      camera,
      controls,
      camGoalPos: null,
      camGoalTarget: null,
      requestRender,
      wakeMotion,
      rebuildGraphMeshes,
      updateVisualStates,
      triggerLensTransition,
    };

    rebuildGraphMeshes();
    updateVisualStates();
    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }
    requestRender();

    const onControlStart = () => {
      if (threeStateRef.current) {
        threeStateRef.current.camGoalPos = null;
        threeStateRef.current.camGoalTarget = null;
      }
      controls.autoRotate = false;
      wakeMotion(1400);
    };
    const onControlChange = () => requestRender();
    controls.addEventListener('start', onControlStart);
    controls.addEventListener('change', onControlChange);

    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(1);
    const pointerNdc = new THREE.Vector2();
    let pointerDownPos: { x: number; y: number } | null = null;
    let lastHoverCheck = 0;

    const pickNodeAt = (clientX: number, clientY: number): string | null => {
      const r = renderer.domElement.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      pointerNdc.x = ((clientX - r.left) / r.width) * 2 - 1;
      pointerNdc.y = -((clientY - r.top) / r.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);

      const targets: THREE.Object3D[] = [];
      if (sphereMesh) targets.push(sphereMesh);
      if (diamondMesh) targets.push(diamondMesh);
      if (targets.length === 0) return null;

      const hits = raycaster.intersectObjects(targets, false);
      if (hits.length === 0) return null;
      const first = hits[0];
      if (first.instanceId === undefined) return null;
      const sd = propsRef.current.spatialData;
      const rec =
        first.object === diamondMesh
          ? sd.diamondList[first.instanceId]
          : sd.sphereList[first.instanceId];
      return rec ? rec.pos.node.id : null;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (pointerDownPos) return;
      const now = performance.now();
      if (now - lastHoverCheck < 50) return;
      lastHoverCheck = now;

      const hitId = pickNodeAt(e.clientX, e.clientY);
      renderer.domElement.style.cursor = hitId ? 'pointer' : 'grab';
      if (hitId !== propsRef.current.hoveredNodeId) {
        propsRef.current.onHoverNode(hitId);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!pointerDownPos) return;
      const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      pointerDownPos = null;
      if (dist > 5) return;

      const hitId = pickNodeAt(e.clientX, e.clientY);
      if (hitId) {
        propsRef.current.onSelectNode(hitId);
      } else if (!propsRef.current.compactPreview && propsRef.current.selectedNodeId) {
        propsRef.current.onSelectNode(null);
      }
    };

    const onDoubleClick = (e: MouseEvent) => {
      const hitId = pickNodeAt(e.clientX, e.clientY);
      if (hitId) {
        propsRef.current.onSelectNode(hitId);
        const rec = propsRef.current.spatialData.nodeRecords.get(hitId);
        if (rec && threeStateRef.current) {
          threeStateRef.current.camGoalTarget = rec.vec.clone();
          const dir = camera.position.clone().sub(controls.target).normalize();
          threeStateRef.current.camGoalPos = rec.vec.clone().addScaledVector(dir, 18);
          wakeMotion(1400);
        }
      } else if (threeStateRef.current) {
        const activeLens = propsRef.current.lens;
        threeStateRef.current.camGoalTarget = DEFAULT_TARGET.clone();
        threeStateRef.current.camGoalPos = (
          propsRef.current.compactPreview
            ? CAMERA_BY_LENS[activeLens].compact
            : CAMERA_BY_LENS[activeLens].full
        ).clone();
        wakeMotion(1400);
      }
    };

    const canvasEl = renderer.domElement;
    canvasEl.style.cursor = 'grab';
    canvasEl.addEventListener('pointerdown', onPointerDown);
    canvasEl.addEventListener('pointermove', onPointerMove);
    canvasEl.addEventListener('pointerup', onPointerUp);
    canvasEl.addEventListener('dblclick', onDoubleClick);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const onContextRestored = () => {
      setContextLost(false);
      requestRender();
    };
    canvasEl.addEventListener('webglcontextlost', onContextLost);
    canvasEl.addEventListener('webglcontextrestored', onContextRestored);

    const onResize = () => {
      const r = container.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      viewW = Math.max(1, r.width);
      viewH = Math.max(1, r.height);
      camera.aspect = viewW / viewH;
      camera.updateProjectionMatrix();
      renderer.setSize(viewW, viewH);
      lastCameraSig = '';
      requestRender();
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    ro?.observe(container);

    const onVisibility = () => {
      if (!document.hidden) requestRender();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      ro?.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
      if (timerId) clearTimeout(timerId);
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('change', onControlChange);
      controls.dispose();

      canvasEl.removeEventListener('pointerdown', onPointerDown);
      canvasEl.removeEventListener('pointermove', onPointerMove);
      canvasEl.removeEventListener('pointerup', onPointerUp);
      canvasEl.removeEventListener('dblclick', onDoubleClick);
      canvasEl.removeEventListener('webglcontextlost', onContextLost);
      canvasEl.removeEventListener('webglcontextrestored', onContextRestored);

      if (labelLayerRef.current) {
        labelLayerRef.current.innerHTML = '';
      }
      clusterDomLabels = [];
      evidenceDomLabels = [];
      executionDomLabels = [];

      disposeDynamicChildren();
      starGeom.dispose();
      starMat.dispose();
      glowTex.dispose();
      staticGeoms.forEach((g) => g.dispose());
      staticMats.forEach((m) => m.dispose());
      reticleGeom.dispose();
      reticleMat.dispose();
      sphereGeom.dispose();
      sphereMat.dispose();
      diamondGeom.dispose();
      diamondMat.dispose();
      ringOrbitGeom.dispose();
      ringOrbitMat.dispose();
      pulseMat.dispose();
      envTarget.dispose();
      renderer.dispose();
      if (canvasEl.parentNode === container) {
        container.removeChild(canvasEl);
      }
      threeStateRef.current = null;
    };
  }, []);

  // Rebuild heavy structural graph geometry ONLY when nodes/filters/decisions change
  useEffect(() => {
    const st = threeStateRef.current;
    if (!st) return;
    st.rebuildGraphMeshes();
    st.updateVisualStates();
    st.wakeMotion(1000);
  }, [
    spatialData,
    activeBasisFilter,
    explorationMode,
    hideSensitive,
    hypothesisDecisions,
  ]);

  // Smooth damped morph when switching between Domains ↔ Evidence ↔ Execution lenses or exploded view
  useEffect(() => {
    const st = threeStateRef.current;
    if (!st) return;
    st.triggerLensTransition(lens);
  }, [lens, explodedLayers]);

  // Update active highlights, spotlight arcs, weather halos, and reticle in-place
  useEffect(() => {
    const st = threeStateRef.current;
    if (!st) return;
    st.updateVisualStates();
    st.wakeMotion(hoveredNodeId || selectedNodeId || focusedDomain || hoveredBasis || lens === 'execution' || explodedLayers || showWeather ? 1600 : 0);
  }, [selectedNodeId, hoveredNodeId, focusedDomain, hoveredBasis, explorationMode, lens, explodedLayers, showWeather, domainWeather]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#07080c] select-none">
      {/* Isolated WebGL mount container */}
      <div ref={mountRef} className="absolute inset-0 h-full w-full will-change-transform" />

      {/* Projected DOM labels & focus reticle */}
      <div
        ref={labelLayerRef}
        className="pointer-events-none absolute inset-0 overflow-hidden z-10 will-change-transform"
      />
      <div
        ref={reticleRef}
        aria-hidden="true"
        style={{ display: 'none', willChange: 'transform' }}
        className="pointer-events-none absolute left-0 top-0 z-10 h-12 w-12 rounded-full border border-[#d4ff3a]/85 shadow-[0_0_20px_rgba(212,255,58,0.22)] will-change-transform"
      >
        <span className="absolute inset-x-1/2 -top-1.5 h-2 w-[1px] bg-[#d4ff3a]" />
        <span className="absolute inset-x-1/2 -bottom-1.5 h-2 w-[1px] bg-[#d4ff3a]" />
        <span className="absolute inset-y-1/2 -left-1.5 h-[1px] w-2 bg-[#d4ff3a]" />
        <span className="absolute inset-y-1/2 -right-1.5 h-[1px] w-2 bg-[#d4ff3a]" />
      </div>

      {contextLost && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#05070b]/95 p-6 text-center">
          <p className="font-mono text-xs text-[#d4ff3a]">
            Restoring 3D spatial context…
          </p>
        </div>
      )}
    </div>
  );
});
