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
  onSelectNode: (nodeId: string | null) => void;
  onHoverNode: (nodeId: string | null) => void;
  onFocusDomain?: (domain: string | null) => void;
  onZoomPercentChange?: (pct: number) => void;
  onWebGLUnavailable?: () => void;
}

interface Node3DRecord {
  pos: PositionedNode;
  vec: THREE.Vector3;
  baseScale: number;
  isDiamond: boolean;
  instanceIdx: number;
  color: THREE.Color;
  matchesEra: boolean;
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
  p0: THREE.Vector3;
  p1: THREE.Vector3;
  p2: THREE.Vector3;
  srcDom: string;
  tgtDom: string;
  color: THREE.Color;
}

const WORLD_SCALE = 0.052;
const DEFAULT_CAMERA_POS = new THREE.Vector3(0, 52, 92);
const DEFAULT_TARGET = new THREE.Vector3(0, 0, 0);
const COMPACT_CAMERA_POS = new THREE.Vector3(0, 44, 84);

// Reusable scratch math objects (zero GC in render loop)
const _mat4 = new THREE.Matrix4();
const _vec3 = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scaleVec = new THREE.Vector3();
const _euler = new THREE.Euler();
const _colorTmp = new THREE.Color();
const _dimColor = new THREE.Color('#1c202b');
const _highlightColor = new THREE.Color('#d4ff3a');
const _coreAccent = new THREE.Color('#ff8b3d');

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
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0, innerHex);
    grad.addColorStop(0.35, midHex);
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

function compute3DCoords(
  layout: CelestialLayout,
  dataset: IndexedDataset,
  gradeFilter: EvidenceGrade | 'ALL',
  yearFilter: string | null,
  hideSensitive: boolean
): {
  nodeRecords: Map<string, Node3DRecord>;
  sphereList: Node3DRecord[];
  diamondList: Node3DRecord[];
  clusterPosMap: Map<string, { anchor: ClusterAnchor; vec: THREE.Vector3 }>;
} {
  const clusterPosMap = new Map<string, { anchor: ClusterAnchor; vec: THREE.Vector3 }>();
  const clusterOrder = Array.from(layout.clusters.values());

  clusterOrder.forEach((c, idx) => {
    const dx = (c.x - layout.centerX) * WORLD_SCALE;
    const dz = (c.y - layout.centerY) * WORLD_SCALE;
    const wave =
      c.domain === '(no domain)'
        ? -6.5
        : Math.sin(idx * 0.95) * 6.2 + (idx % 2 === 0 ? 2.4 : -2.2);
    clusterPosMap.set(c.domain, {
      anchor: c,
      vec: new THREE.Vector3(dx, wave, dz),
    });
  });

  const nodeRecords = new Map<string, Node3DRecord>();
  const sphereList: Node3DRecord[] = [];
  const diamondList: Node3DRecord[] = [];

  for (const pos of layout.nodes.values()) {
    if (hideSensitive && dataset.sensitiveNodeIds.has(pos.node.id)) continue;
    const cInfo = clusterPosMap.get(pos.primaryDomain);
    const clusterY = cInfo ? cInfo.vec.y : 0;

    // 3D stratification by evidence grade & hierarchy level + radial tilt around cluster
    const gradeLift =
      pos.node.evidence_grade === 'Q4'
        ? 5.2
        : pos.node.evidence_grade === 'Q3'
          ? 2.8
          : pos.node.evidence_grade === 'Q2'
            ? 0.4
            : -2.4;

    const localDx = cInfo ? (pos.x - cInfo.anchor.x) * WORLD_SCALE : (pos.x - layout.centerX) * WORLD_SCALE;
    const localDz = cInfo ? (pos.y - cInfo.anchor.y) * WORLD_SCALE : (pos.y - layout.centerY) * WORLD_SCALE;
    const tiltY = localDx * 0.22 - localDz * 0.16;

    const x = (pos.x - layout.centerX) * WORLD_SCALE;
    const z = (pos.y - layout.centerY) * WORLD_SCALE;
    const y =
      pos.node.type === 'Discipline'
        ? clusterY + 1.2
        : clusterY + gradeLift + tiltY * 0.55;

    const isDiamond =
      pos.node.type === 'Hypothesis' ||
      pos.node.type === 'Goal' ||
      pos.node.type === 'Project';

    const baseScale =
      pos.node.type === 'Discipline'
        ? 1.55
        : pos.node.type === 'Subdiscipline'
          ? 0.92
          : pos.node.evidence_grade === 'Q4'
            ? 0.78
            : pos.node.evidence_grade === 'Q3'
              ? 0.66
              : pos.node.evidence_grade === 'Q2'
                ? 0.5
                : 0.4;

    const nodeYear = yearFilter ? extractNodeYear(pos.node, dataset) : null;
    const matchesGrade = gradeFilter === 'ALL' || pos.node.evidence_grade === gradeFilter;
    const matchesYear = !yearFilter || nodeYear === yearFilter;

    const rec: Node3DRecord = {
      pos,
      vec: new THREE.Vector3(x, y, z),
      baseScale,
      isDiamond,
      instanceIdx: isDiamond ? diamondList.length : sphereList.length,
      color: new THREE.Color(
        pos.node.type === 'Hypothesis' ? '#ff9b4a' : pos.color
      ),
      matchesEra: matchesGrade && matchesYear,
    };

    nodeRecords.set(pos.node.id, rec);
    if (isDiamond) diamondList.push(rec);
    else sphereList.push(rec);
  }

  return { nodeRecords, sphereList, diamondList, clusterPosMap };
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
      compute3DCoords(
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
    onSelectNode,
    onHoverNode,
    onFocusDomain,
    onZoomPercentChange,
    onWebGLUnavailable,
  };

  // Three.js imperative state refs
  const threeStateRef = useRef<{
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    camGoalPos: THREE.Vector3 | null;
    camGoalTarget: THREE.Vector3 | null;
    requestRender: () => void;
    wakeMotion: (ms?: number) => void;
    rebuildGraphMeshes: () => void;
    updateVisualStates: () => void;
  } | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      zoomBy: (factor: number) => {
        const st = threeStateRef.current;
        if (!st) return;
        const target = st.camGoalTarget ?? st.controls.target;
        const offset = (st.camGoalPos ?? st.camera.position).clone().sub(target);
        const dist = THREE.MathUtils.clamp(offset.length() / factor, 14, 195);
        offset.setLength(dist);
        st.camGoalTarget = target.clone();
        st.camGoalPos = target.clone().add(offset);
        st.wakeMotion(1100);
      },
      fitUniverse: () => {
        const st = threeStateRef.current;
        if (!st) return;
        st.camGoalTarget = DEFAULT_TARGET.clone();
        st.camGoalPos = (
          propsRef.current.compactPreview ? COMPACT_CAMERA_POS : DEFAULT_CAMERA_POS
        ).clone();
        st.wakeMotion(1400);
      },
      focusDomain: (domain: string | null) => {
        const st = threeStateRef.current;
        if (!st) return;
        if (!domain) {
          st.camGoalTarget = DEFAULT_TARGET.clone();
          st.camGoalPos = (
            propsRef.current.compactPreview ? COMPACT_CAMERA_POS : DEFAULT_CAMERA_POS
          ).clone();
          st.wakeMotion(1400);
          return;
        }
        const cInfo = propsRef.current.spatialData.clusterPosMap.get(domain);
        if (!cInfo) return;
        const radial = new THREE.Vector3(cInfo.vec.x, 0, cInfo.vec.z);
        if (radial.lengthSq() < 0.01) radial.set(0, 0, 1);
        radial.normalize();
        st.camGoalTarget = cInfo.vec.clone();
        st.camGoalPos = cInfo.vec
          .clone()
          .addScaledVector(radial, 24)
          .add(new THREE.Vector3(0, 14, 18));
        st.wakeMotion(1400);
      },
      focusNode: (nodeId: string, zoomIn = true) => {
        const st = threeStateRef.current;
        if (!st) return;
        const rec = propsRef.current.spatialData.nodeRecords.get(nodeId);
        if (!rec) return;
        st.camGoalTarget = rec.vec.clone();
        const dir = st.camera.position.clone().sub(st.controls.target);
        if (dir.lengthSq() < 0.01) dir.set(0, 0.45, 0.9);
        dir.normalize();
        const desiredDist = zoomIn ? 18 : Math.min(st.camera.position.distanceTo(st.controls.target), 32);
        st.camGoalPos = rec.vec.clone().addScaledVector(dir, desiredDist);
        st.wakeMotion(1400);
      },
    }),
    []
  );

  // Initialize WebGL Scene once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const { supported, isSoftwareGl } = probeSoftwareWebGL();
    // Quality tier: cheaper rendering on phones, weak devices, software GL, or when forced via
    // localStorage 'inpursuit.mind3d.quality' = 'low' | 'high'. Also degrades automatically if frames are slow.
    const navInfo = navigator as Navigator & { deviceMemory?: number };
    const coarsePointer =
      Boolean(window.matchMedia?.('(pointer: coarse)').matches) || window.innerWidth < 820;
    const weakDevice = (navInfo.hardwareConcurrency ?? 8) <= 4 || (navInfo.deviceMemory ?? 8) <= 4;
    let forcedQuality: string | null = null;
    try {
      forcedQuality = window.localStorage.getItem('inpursuit.mind3d.quality');
    } catch {
      forcedQuality = null;
    }
    let lite = forcedQuality === 'high' ? false : isSoftwareGl || coarsePointer || weakDevice || forcedQuality === 'low';
    if (!supported) {
      propsRef.current.onWebGLUnavailable?.();
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl && !lite,
        powerPreference: 'high-performance',
        alpha: false,
      });
    } catch {
      propsRef.current.onWebGLUnavailable?.();
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = lite ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.16;
    const pixelRatioCap = isSoftwareGl ? 1 : lite ? 1.25 : 1.5;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelRatioCap));
    renderer.setClearColor(0x020305, 1);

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
    scene.background = new THREE.Color(0x020305);
    scene.fog = new THREE.FogExp2(0x020305, 0.004);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget: THREE.WebGLRenderTarget | null = lite ? null : pmremGenerator.fromScene(roomEnv, 0.04);
    scene.environment = envTarget ? envTarget.texture : null;
    roomEnv.dispose();
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(46, viewW / viewH, 0.5, 450);
    const startCamPos = propsRef.current.compactPreview
      ? COMPACT_CAMERA_POS
      : DEFAULT_CAMERA_POS;
    camera.position.copy(startCamPos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl && !lite;
    controls.dampingFactor = 0.075;
    controls.rotateSpeed = 0.72;
    controls.zoomSpeed = 0.85;
    controls.panSpeed = 0.75;
    controls.minDistance = 14;
    controls.maxDistance = 195;
    controls.maxPolarAngle = Math.PI * 0.88;
    const allowIntroSpin = Boolean(propsRef.current.compactPreview && !isSoftwareGl && !reducedMotion);
    controls.autoRotate = allowIntroSpin;
    controls.autoRotateSpeed = 0.28;
    controls.target.copy(DEFAULT_TARGET);

    // Three-point lighting matching InPursuit obsidian / ember-orange / cobalt contrast
    const hemiLight = new THREE.HemisphereLight(0x89a8ff, 0x05060a, 0.95);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffb87a, 2.0);
    keyLight.position.set(42, 68, 48);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x4d73ff, 1.45);
    rimLight.position.set(-55, -24, -48);
    if (!lite) scene.add(rimLight);

    const coreLight = new THREE.PointLight(0xff8b3d, 26, 95, 1.4);
    coreLight.position.set(0, 2, 0);
    if (!lite) scene.add(coreLight);

    // Procedural starfield + orbital reference grid
    const starCount = 360;
    const starPositions = new Float32Array(starCount * 3);
    const starColors = new Float32Array(starCount * 3);
    let seed = 48271;
    const nextRand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    const starPalette = [
      new THREE.Color('#d4ff3a'),
      new THREE.Color('#ff8b3d'),
      new THREE.Color('#89a8ff'),
      new THREE.Color('#f5f5f3'),
      new THREE.Color('#9ba3b0'),
    ];
    for (let i = 0; i < starCount; i++) {
      const r = 75 + nextRand() * 145;
      const theta = nextRand() * Math.PI * 2;
      const phi = Math.acos(2 * nextRand() - 1);
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = (nextRand() - 0.5) * 90;
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      const col = starPalette[i % starPalette.length];
      starColors[i * 3] = col.r;
      starColors[i * 3 + 1] = col.g;
      starColors[i * 3 + 2] = col.b;
    }
    const starGeom = new THREE.BufferGeometry();
    starGeom.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    starGeom.setAttribute('color', new THREE.BufferAttribute(starColors, 3));
    const glowTex = createRadialGlowTexture('rgba(255,255,255,1)', 'rgba(255,139,61,0.34)');
    const starMat = new THREE.PointsMaterial({
      size: 1.0,
      map: glowTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const stars = new THREE.Points(starGeom, starMat);
    scene.add(stars);

    // Subtle spatial astrolabe rings beneath the constellation
    const referenceGroup = new THREE.Group();
    referenceGroup.position.y = -11;
    const refRingGeoms: THREE.BufferGeometry[] = [];
    const refRingMats: THREE.Material[] = [];
    [16, 30, 44, 58].forEach((radius, idx) => {
      const rg = new THREE.RingGeometry(radius - 0.08, radius + 0.08, 96);
      rg.rotateX(-Math.PI / 2);
      const rm = new THREE.MeshBasicMaterial({
        color: idx === 2 ? 0xff6a00 : 0x234dcc,
        transparent: true,
        opacity: idx === 2 ? 0.16 : 0.1,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      refRingGeoms.push(rg);
      refRingMats.push(rm);
      referenceGroup.add(new THREE.Mesh(rg, rm));
    });
    scene.add(referenceGroup);

    // Layered topographic mind field — evidence strata inside a quiet wireframe volume.
    const coreGroup = new THREE.Group();
    const strataGeometries: THREE.BufferGeometry[] = [];
    const strataMaterials: THREE.Material[] = [];
    const strataSurfaces: THREE.Object3D[] = [];
    const gradeOrder = ['Q4', 'Q3', 'Q2', 'Q1'] as const;
    const gradeCounts = gradeOrder.map((grade) =>
      dataset.raw.nodes.filter((node) => node.evidence_grade === grade).length
    );
    const totalEvidence = Math.max(1, gradeCounts.reduce((sum, count) => sum + count, 0));
    const gridSegments = lite ? 22 : 34;
    const layerColors = [0xd8d8cf, 0xb8b4a7, 0xc76b55, 0xe45b42, 0x9d3d35];

    for (let layer = 0; layer < 5; layer++) {
      const positions: number[] = [];
      const indices: number[] = [];
      const gradeShare = gradeCounts[layer % 4] / totalEvidence;
      const radiusX = 17.5 + (layer % 2) * 1.6 + gradeShare * 3.5;
      const radiusZ = 15.5 + ((layer + 1) % 3) * 1.1 + gradeShare * 2.5;
      const verticalOffset = 17 - layer * 8.4;

      for (let row = 0; row <= gridSegments; row++) {
        for (let col = 0; col <= gridSegments; col++) {
          const u = col / gridSegments * 2 - 1;
          const v = row / gridSegments * 2 - 1;
          const edgeFade = Math.max(0, 1 - Math.pow(Math.max(Math.abs(u), Math.abs(v)), 5));
          const ridge = Math.sin(u * 8.4 + layer * 0.62) * 1.35
            + Math.cos(v * 7.2 - layer * 0.48) * 1.05
            + Math.sin((u + v) * 10.5 + layer) * 0.7;
          const basin = Math.cos(Math.hypot(u * 1.8, v * 1.65) * 4.2 + layer * 0.5) * 1.25;
          const y = verticalOffset + edgeFade * (ridge + basin) * (0.62 + gradeShare * 0.55);
          positions.push(u * radiusX, y, v * radiusZ);
        }
      }

      for (let row = 0; row < gridSegments; row++) {
        for (let col = 0; col < gridSegments; col++) {
          const a = row * (gridSegments + 1) + col;
          const b = a + gridSegments + 1;
          indices.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      strataGeometries.push(geometry);

      const color = layerColors[layer];
      const surfaceMaterial = new THREE.MeshStandardMaterial({
        color,
        metalness: 0.32,
        roughness: 0.48,
        transparent: true,
        opacity: layer === 0 ? 0.13 : 0.095,
        side: THREE.DoubleSide,
        depthWrite: false,
        emissive: layer >= 2 ? 0x2a0805 : 0x090b0d,
        emissiveIntensity: layer >= 2 ? 0.24 : 0.08,
      });
      strataMaterials.push(surfaceMaterial);
      const surface = new THREE.Mesh(geometry, surfaceMaterial);
      surface.renderOrder = 3 + layer;
      surface.visible = !lite;
      strataSurfaces.push(surface);
      coreGroup.add(surface);

      const wireMaterial = new THREE.MeshBasicMaterial({
        color: layer >= 2 ? 0xff735b : 0xd9ddd4,
        wireframe: true,
        transparent: true,
        opacity: layer >= 2 ? 0.38 : 0.2,
        depthWrite: false,
      });
      strataMaterials.push(wireMaterial);
      const wire = new THREE.Mesh(geometry, wireMaterial);
      wire.renderOrder = 8 + layer;
      coreGroup.add(wire);

      const rimPoints: THREE.Vector3[] = [];
      for (let i = 0; i <= 64; i++) {
        const a = (i / 64) * Math.PI * 2;
        rimPoints.push(new THREE.Vector3(Math.cos(a) * radiusX, verticalOffset, Math.sin(a) * radiusZ));
      }
      const rimGeometry = new THREE.BufferGeometry().setFromPoints(rimPoints);
      strataGeometries.push(rimGeometry);
      const rimMaterial = new THREE.LineBasicMaterial({
        color: layer >= 2 ? 0xff6b50 : 0xb8bdb6,
        transparent: true,
        opacity: layer >= 2 ? 0.55 : 0.25,
      });
      strataMaterials.push(rimMaterial);
      coreGroup.add(new THREE.Line(rimGeometry, rimMaterial));
    }

    // Transparent cubic frame gives the layers a measurable spatial context.
    const volumeGeometry = new THREE.BoxGeometry(50, 64, 46);
    const volumeEdges = new THREE.EdgesGeometry(volumeGeometry);
    const volumeMaterial = new THREE.LineBasicMaterial({
      color: 0x8f9698,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    strataGeometries.push(volumeGeometry, volumeEdges);
    strataMaterials.push(volumeMaterial);
    const volumeFrame = new THREE.LineSegments(volumeEdges, volumeMaterial);
    volumeFrame.position.y = -3;
    coreGroup.add(volumeFrame);

    const baseGrid = new THREE.GridHelper(46, 12, 0x69717a, 0x343a42);
    baseGrid.position.y = -35;
    strataGeometries.push(baseGrid.geometry);
    const gridMaterial = baseGrid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.12;
    strataMaterials.push(gridMaterial);
    coreGroup.add(baseGrid);

    scene.add(coreGroup);

    // Targeting Reticle Ring in 3D space
    const reticleGeom = new THREE.RingGeometry(1.5, 1.72, 48);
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

    const sphereGeom = new THREE.SphereGeometry(1, lite ? 8 : 14, lite ? 6 : 10);
    const sphereMat: THREE.Material = lite
      ? new THREE.MeshLambertMaterial({ color: 0xffffff })
      : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.26, metalness: 0.22 });

    const diamondGeom = new THREE.OctahedronGeometry(1.12, 0);
    const diamondMat: THREE.Material = lite
      ? new THREE.MeshLambertMaterial({ color: 0xffffff })
      : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.22, metalness: 0.48 });

    const ringOrbitGeom = new THREE.TorusGeometry(1.55, 0.055, 8, 36);
    const ringOrbitMat: THREE.Material = lite
      ? new THREE.MeshLambertMaterial({ color: 0x89a8ff })
      : new THREE.MeshStandardMaterial({ color: 0x89a8ff, metalness: 0.85, roughness: 0.24 });

    let sphereMesh: THREE.InstancedMesh | null = null;
    let diamondMesh: THREE.InstancedMesh | null = null;
    let clusterRingMesh: THREE.InstancedMesh | null = null;
    let coreRaysMesh: THREE.LineSegments | null = null;
    let mutedEdgesMesh: THREE.LineSegments | null = null;
    let activeEdgesMesh: THREE.LineSegments | null = null;
    let pulsePoints: THREE.Points | null = null;
    let cachedEdges: CachedEdgeRecord[] = [];
    let disciplineNodesCache: Node3DRecord[] = [];
    let activeCurves: ActiveCurveRecord[] = [];
    let lastActiveSignature = '__dirty__';
    let lastCameraSig = '';
    let clusterDomLabels: Array<{ domain: string; vec: THREE.Vector3; el: HTMLButtonElement }> = [];

    const pulseMat = new THREE.PointsMaterial({
      size: 1.45,
      map: glowTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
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
      if (coreRaysMesh) {
        graphGroup.remove(coreRaysMesh);
        coreRaysMesh.geometry.dispose();
        (coreRaysMesh.material as THREE.Material).dispose();
        coreRaysMesh = null;
      }
      if (mutedEdgesMesh) {
        graphGroup.remove(mutedEdgesMesh);
        mutedEdgesMesh.geometry.dispose();
        (mutedEdgesMesh.material as THREE.Material).dispose();
        mutedEdgesMesh = null;
      }
      disposeActiveEdges();
      cachedEdges = [];
      disciplineNodesCache = [];
      lastActiveSignature = '__dirty__';
    };

    const appendQuadraticArc = (
      positions: number[],
      colors: number[],
      p0: THREE.Vector3,
      p1: THREE.Vector3,
      p2: THREE.Vector3,
      col: THREE.Color,
      segments = 12
    ) => {
      for (let s = 0; s < segments; s++) {
        const t0 = s / segments;
        const t1 = (s + 1) / segments;
        const inv0 = 1 - t0;
        const inv1 = 1 - t1;
        const x0 = inv0 * inv0 * p0.x + 2 * inv0 * t0 * p1.x + t0 * t0 * p2.x;
        const y0 = inv0 * inv0 * p0.y + 2 * inv0 * t0 * p1.y + t0 * t0 * p2.y;
        const z0 = inv0 * inv0 * p0.z + 2 * inv0 * t0 * p1.z + t0 * t0 * p2.z;

        const x1 = inv1 * inv1 * p0.x + 2 * inv1 * t1 * p1.x + t1 * t1 * p2.x;
        const y1 = inv1 * inv1 * p0.y + 2 * inv1 * t1 * p1.y + t1 * t1 * p2.y;
        const z1 = inv1 * inv1 * p0.z + 2 * inv1 * t1 * p1.z + t1 * t1 * p2.z;

        positions.push(x0, y0, z0, x1, y1, z1);
        colors.push(col.r, col.g, col.b, col.r, col.g, col.b);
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
      } = propsRef.current;

      // 1. Spheres & Diamonds InstancedMeshes (built only when data/filters change)
      if (sd.sphereList.length > 0) {
        sphereMesh = new THREE.InstancedMesh(sphereGeom, sphereMat, sd.sphereList.length);
        sphereMesh.layers.enable(1);
        sd.sphereList.forEach((rec, i) => {
          _quat.identity();
          _scaleVec.setScalar(rec.baseScale);
          _mat4.compose(rec.vec, _quat, _scaleVec);
          sphereMesh!.setMatrixAt(i, _mat4);
          sphereMesh!.setColorAt(i, rec.color);
        });
        sphereMesh.instanceMatrix.needsUpdate = true;
        if (sphereMesh.instanceColor) sphereMesh.instanceColor.needsUpdate = true;
        sphereMesh.computeBoundingSphere();
        graphGroup.add(sphereMesh);
      }

      if (sd.diamondList.length > 0) {
        diamondMesh = new THREE.InstancedMesh(diamondGeom, diamondMat, sd.diamondList.length);
        diamondMesh.layers.enable(1);
        sd.diamondList.forEach((rec, i) => {
          _euler.set(0.3, i * 0.4, 0.15);
          _quat.setFromEuler(_euler);
          _scaleVec.setScalar(rec.baseScale);
          _mat4.compose(rec.vec, _quat, _scaleVec);
          diamondMesh!.setMatrixAt(i, _mat4);
          diamondMesh!.setColorAt(i, rec.color);
        });
        diamondMesh.instanceMatrix.needsUpdate = true;
        if (diamondMesh.instanceColor) diamondMesh.instanceColor.needsUpdate = true;
        diamondMesh.computeBoundingSphere();
        graphGroup.add(diamondMesh);
      }

      // 2. Orbital rings around Discipline Hubs
      const disciplineNodes = sd.sphereList.filter((r) => r.pos.node.type === 'Discipline');
      disciplineNodesCache = disciplineNodes;
      if (disciplineNodes.length > 0) {
        clusterRingMesh = new THREE.InstancedMesh(ringOrbitGeom, ringOrbitMat, disciplineNodes.length);
        disciplineNodes.forEach((rec, i) => {
          _euler.set(Math.PI / 2 - 0.35 + (i % 3) * 0.22, i * 0.4, 0.25);
          _quat.setFromEuler(_euler);
          _scaleVec.setScalar(rec.baseScale);
          _mat4.compose(rec.vec, _quat, _scaleVec);
          clusterRingMesh!.setMatrixAt(i, _mat4);
        });
        clusterRingMesh.instanceMatrix.needsUpdate = true;
        clusterRingMesh.computeBoundingSphere();
        graphGroup.add(clusterRingMesh);
      }

      // 3. Ember Radial Fiber-Optic Rays from Core (0,0,0) to each Discipline Hub
      const rayPos: number[] = [];
      const rayCol: number[] = [];
      const origin = new THREE.Vector3(0, 0, 0);

      for (const rec of disciplineNodes) {
        const mid = origin.clone().lerp(rec.vec, 0.5);
        mid.y += 4.8;
        appendQuadraticArc(rayPos, rayCol, origin, mid, rec.vec, _coreAccent, 12);
      }

      if (rayPos.length > 0) {
        const rg = new THREE.BufferGeometry();
        rg.setAttribute('position', new THREE.Float32BufferAttribute(rayPos, 3));
        rg.setAttribute('color', new THREE.Float32BufferAttribute(rayCol, 3));
        coreRaysMesh = new THREE.LineSegments(
          rg,
          new THREE.LineBasicMaterial({
            vertexColors: true,
            transparent: true,
            opacity: 0.42,
          })
        );
        graphGroup.add(coreRaysMesh);
      }

      // 4. Precompute structural/semantic edges once & build ambient muted edge layer
      const nextCached: CachedEdgeRecord[] = [];
      const mutedPos: number[] = [];
      const mutedCol: number[] = [];

      ds.raw.edges.forEach((edge: KnowledgeEdge) => {
        if (edge.source === edge.target) return;
        if (!basisVis[edge.basis]) return;
        if (hideSens && (ds.sensitiveNodeIds.has(edge.source) || ds.sensitiveNodeIds.has(edge.target))) return;
        if (expMode === 'q3') {
          const sN = ds.nodeById.get(edge.source);
          const tN = ds.nodeById.get(edge.target);
          if (sN?.evidence_grade !== 'Q3' && tN?.evidence_grade !== 'Q3') {
            return;
          }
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
              : BASIS_META[edge.basis].color;
        const edgeColor = new THREE.Color(edgeHex);

        const mid = s.vec.clone().lerp(t.vec, 0.5);
        const dist = s.vec.distanceTo(t.vec);
        const isCrossCluster = s.pos.primaryDomain !== t.pos.primaryDomain;
        mid.y += isCrossCluster ? Math.min(13, dist * 0.22) : Math.min(4, dist * 0.14);
        if (isCrossCluster) {
          mid.multiplyScalar(0.86);
        }

        nextCached.push({
          id: edge.id,
          source: edge.source,
          target: edge.target,
          basis: edge.basis,
          p0: s.vec.clone(),
          p1: mid,
          p2: t.vec.clone(),
          srcDom: s.pos.primaryDomain,
          tgtDom: t.pos.primaryDomain,
          color: edgeColor,
        });

        if (edge.basis !== 'structural') {
          appendQuadraticArc(mutedPos, mutedCol, s.vec, mid, t.vec, edgeColor, 8);
        }
      });

      cachedEdges = nextCached;

      if (mutedPos.length > 0) {
        const mg = new THREE.BufferGeometry();
        mg.setAttribute('position', new THREE.Float32BufferAttribute(mutedPos, 3));
        mg.setAttribute('color', new THREE.Float32BufferAttribute(mutedCol, 3));
        mutedEdgesMesh = new THREE.LineSegments(
          mg,
          new THREE.LineBasicMaterial({
            vertexColors: true,
            transparent: true,
            opacity: 0.24,
          })
        );
        graphGroup.add(mutedEdgesMesh);
      }

      // 5. Rebuild projected DOM labels for Discipline clusters once per dataset/filter update
      const labelLayer = labelLayerRef.current;
      if (labelLayer) {
        labelLayer.innerHTML = '';
        clusterDomLabels = [];
        lastCameraSig = '';
        if (!propsRef.current.compactPreview) {
          for (const [domain, cInfo] of sd.clusterPosMap.entries()) {
            if (domain === '(no domain)' && cInfo.anchor.nodeCount === 0) continue;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className =
              'pointer-events-auto absolute left-0 top-0 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border border-white/[0.12] bg-[#0a0b0f]/92 px-2 py-0.5 text-[10px] font-medium tracking-tight text-[#f5f5f3] shadow-lg transition-colors hover:border-[#d4ff3a]/70 hover:text-[#d4ff3a]';
            btn.style.willChange = 'transform';
            btn.innerHTML = `<span class="font-mono text-[9px] mr-1" style="color:${cInfo.anchor.theme.color}">${cInfo.anchor.theme.roman}</span>${cInfo.anchor.theme.shortName}`;
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              const nextDom =
                propsRef.current.focusedDomain === domain ? null : domain;
              propsRef.current.onFocusDomain?.(nextDom);
            });
            labelLayer.appendChild(btn);
            clusterDomLabels.push({
              domain,
              vec: cInfo.vec.clone().add(new THREE.Vector3(0, 2.8, 0)),
              el: btn,
            });
          }
        }
      }
    };

    const updateActiveEdges = (actId: string | null, focDom: string | null, hovBasis: ConnectionBasis | null) => {
      const sig = `${actId ?? ''}|${focDom ?? ''}|${hovBasis ?? ''}`;
      if (sig === lastActiveSignature) return;
      lastActiveSignature = sig;

      disposeActiveEdges();

      const activePos: number[] = [];
      const activeCol: number[] = [];
      const activeCurvesNext: ActiveCurveRecord[] = [];
      const origin = new THREE.Vector3(0, 0, 0);

      for (let i = 0; i < disciplineNodesCache.length; i++) {
        const rec = disciplineNodesCache[i];
        if (!focDom || rec.pos.primaryDomain === focDom) {
          const mid = origin.clone().lerp(rec.vec, 0.5);
          mid.y += 4.8;
          activeCurvesNext.push({
            p0: origin.clone(),
            p1: mid,
            p2: rec.vec.clone(),
            color: focDom ? _highlightColor.clone() : _coreAccent.clone(),
            seed: (rec.instanceIdx * 0.19) % 1,
          });
        }
      }

      if (actId || focDom || hovBasis) {
        for (let i = 0; i < cachedEdges.length; i++) {
          const edge = cachedEdges[i];
          const isNodeTouch = actId !== null && (edge.source === actId || edge.target === actId);
          const isBasisMatch = hovBasis !== null && edge.basis === hovBasis;
          const isDomainMatch =
            focDom !== null &&
            (edge.srcDom === focDom || edge.tgtDom === focDom) &&
            edge.basis !== 'structural';

          if (isNodeTouch || isBasisMatch || isDomainMatch) {
            appendQuadraticArc(activePos, activeCol, edge.p0, edge.p1, edge.p2, edge.color, 12);
            if (activeCurvesNext.length < 72) {
              activeCurvesNext.push({
                p0: edge.p0,
                p1: edge.p1,
                p2: edge.p2,
                color: edge.color,
                seed: (i * 0.137) % 1,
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
            opacity: 0.92,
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
        dataset: ds,
        selectedNodeId: selId,
        hoveredNodeId: hovId,
        focusedDomain: focDom,
        hoveredBasis: hovBasis,
        explorationMode: expMode,
        activeBasisFilter: basisVis,
        hideSensitive: hideSens,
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
          } else if (expMode === 'q3') {
            active =
              active &&
              (rec.pos.node.evidence_grade === 'Q3' ||
                rec.pos.node.evidence_grade === 'Q4' ||
                rec.pos.node.type === 'Discipline');
          }

          const scaleMult =
            isSelected || isHovered
              ? 1.55
              : active
                ? 1.0
                : 0.48;

          if (rec.isDiamond) {
            _euler.set(0.3, i * 0.4, 0.15);
            _quat.setFromEuler(_euler);
          } else {
            _quat.identity();
          }
          _scaleVec.setScalar(rec.baseScale * scaleMult);
          _mat4.compose(rec.vec, _quat, _scaleVec);
          mesh.setMatrixAt(i, _mat4);

          if (isSelected || isHovered) {
            mesh.setColorAt(i, _highlightColor);
          } else if (active) {
            mesh.setColorAt(i, rec.color);
          } else {
            _colorTmp.copy(rec.color).lerp(_dimColor, 0.78);
            mesh.setColorAt(i, _colorTmp);
          }
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      };

      updateList(sphereMesh, sd.sphereList);
      updateList(diamondMesh, sd.diamondList);

      if (mutedEdgesMesh) {
        (mutedEdgesMesh.material as THREE.LineBasicMaterial).opacity = actId
          ? 0.08
          : focDom
            ? 0.14
            : 0.24;
      }
      if (coreRaysMesh) {
        (coreRaysMesh.material as THREE.LineBasicMaterial).opacity = focDom ? 0.34 : 0.42;
      }

      updateActiveEdges(actId, focDom, hovBasis);

      // Update cluster label opacity
      for (const item of clusterDomLabels) {
        const dimmed =
          propsRef.current.focusedDomain !== null &&
          propsRef.current.focusedDomain !== item.domain;
        item.el.style.opacity = dimmed ? '0.28' : '1';
        item.el.style.borderColor =
          propsRef.current.focusedDomain === item.domain
            ? 'rgba(212, 255, 58, 0.65)'
            : 'rgba(255, 255, 255, 0.14)';
      }

      // Position 3D targeting ring on hovered or selected node
      const targetId = hovId ?? selId;
      const targetRec = targetId ? sd.nodeRecords.get(targetId) : undefined;
      if (targetRec) {
        reticleMesh.visible = true;
        reticleMesh.position.copy(targetRec.vec);
        const s = Math.max(1.2, targetRec.baseScale * 1.4);
        reticleMesh.scale.setScalar(s);
      } else {
        reticleMesh.visible = false;
      }
      lastCameraSig = '';
    };

    // Frame pacing & bounded kinetic render scheduler (0% idle GPU when resting)
    let rafId = 0;
    let timerId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let lastTime = performance.now();
    let lastZoomReported = -1;
    let autoRotateUntil = allowIntroSpin ? performance.now() + 3400 : 0;
    let kineticUntil = allowIntroSpin ? performance.now() + 3400 : 0;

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
      const camSig = `${camera.position.x.toFixed(2)},${camera.position.y.toFixed(2)},${camera.position.z.toFixed(2)},${controls.target.x.toFixed(2)},${controls.target.y.toFixed(2)},${controls.target.z.toFixed(2)},${w}x${h},${focusId}`;
      if (camSig === lastCameraSig) return;
      lastCameraSig = camSig;

      for (let i = 0; i < clusterDomLabels.length; i++) {
        const item = clusterDomLabels[i];
        _vec3.copy(item.vec).project(camera);
        if (_vec3.z > 1 || _vec3.z < -1) {
          item.el.style.display = 'none';
          continue;
        }
        const sx = (_vec3.x * 0.5 + 0.5) * w;
        const sy = (-_vec3.y * 0.5 + 0.5) * h;
        if (sx < -80 || sx > w + 80 || sy < -40 || sy > h + 40) {
          item.el.style.display = 'none';
          continue;
        }
        item.el.style.display = 'block';
        item.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
      }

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
    };

    // Adaptive quality: if frames stay slow while animating, drop to the lite tier at runtime.
    let lastFrameAt = 0;
    let perfSamples = 0;
    let perfSlow = 0;
    const goLite = () => {
      if (lite) return;
      lite = true;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSoftwareGl ? 1 : 1.25));
      renderer.setSize(viewW, viewH, false);
      renderer.toneMapping = THREE.NoToneMapping;
      strataSurfaces.forEach((surface) => {
        surface.visible = false;
      });
      rimLight.visible = false;
      coreLight.visible = false;
      scene.environment = null;
      for (const m of [sphereMat, diamondMat, ringOrbitMat] as THREE.MeshStandardMaterial[]) {
        m.metalness = 0.05;
        m.roughness = 0.6;
        m.needsUpdate = true;
      }
      controls.enableDamping = false;
      renderDirty = true;
    };
    const perfGuard = (now: number) => {
      const gap = now - lastFrameAt;
      lastFrameAt = now;
      if (lite || gap <= 0 || gap > 120) {
        perfSamples = 0;
        perfSlow = 0;
        return;
      }
      perfSamples += 1;
      if (gap > 34) perfSlow += 1;
      if (perfSamples >= 40) {
        if (perfSlow >= 18) goLite();
        perfSamples = 0;
        perfSlow = 0;
      }
    };

    const drawFrame = (now: number) => {
      rafId = 0;
      perfGuard(now);
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      if (controls.autoRotate && now > autoRotateUntil) {
        controls.autoRotate = false;
      }

      let keepAnimating = false;
      const st = threeStateRef.current;
      if (st && st.camGoalPos && st.camGoalTarget) {
        if (reducedMotion) {
          camera.position.copy(st.camGoalPos);
          controls.target.copy(st.camGoalTarget);
          st.camGoalPos = null;
          st.camGoalTarget = null;
        } else {
          camera.position.x = THREE.MathUtils.damp(camera.position.x, st.camGoalPos.x, 8, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, st.camGoalPos.y, 8, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, st.camGoalPos.z, 8, dt);
          controls.target.x = THREE.MathUtils.damp(controls.target.x, st.camGoalTarget.x, 8, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, st.camGoalTarget.y, 8, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, st.camGoalTarget.z, 8, dt);

          const posDist = camera.position.distanceTo(st.camGoalPos);
          const tgtDist = controls.target.distanceTo(st.camGoalTarget);
          if (posDist < 0.08 && tgtDist < 0.08) {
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

      const kineticActive = now < kineticUntil && !reducedMotion && !isSoftwareGl && !document.hidden;
      if (kineticActive) {
        const elapsed = now * 0.001;
        if (reticleMesh.visible) {
          reticleMesh.lookAt(camera.position);
          reticleMesh.rotation.z = elapsed * 0.9;
        }
        if (pulsePoints && activeCurves.length > 0) {
          const posAttr = pulsePoints.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          for (let i = 0; i < activeCurves.length; i++) {
            const c = activeCurves[i];
            const t = (elapsed * 0.36 + c.seed) % 1;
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

      // Report zoom percentage smoothly without spamming React state
      const camDist = camera.position.distanceTo(controls.target);
      const pct = Math.round(THREE.MathUtils.clamp((105 / Math.max(14, camDist)) * 100, 35, 320));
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
    };

    // Build initial scene geometry & compile shaders once
    rebuildGraphMeshes();
    updateVisualStates();
    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }
    requestRender();

    // Controls events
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

    // Raycasting for node hover & click selection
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
      if (pointerDownPos) return; // orbiting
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
          threeStateRef.current.camGoalPos = rec.vec.clone().addScaledVector(dir, 16);
          wakeMotion(1400);
        }
      } else if (threeStateRef.current) {
        threeStateRef.current.camGoalTarget = DEFAULT_TARGET.clone();
        threeStateRef.current.camGoalPos = (
          propsRef.current.compactPreview ? COMPACT_CAMERA_POS : DEFAULT_CAMERA_POS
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
    const ro =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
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

      disposeDynamicChildren();
      starGeom.dispose();
      starMat.dispose();
      glowTex.dispose();
      refRingGeoms.forEach((g) => g.dispose());
      refRingMats.forEach((m) => m.dispose());
      strataGeometries.forEach((geometry) => geometry.dispose());
      strataMaterials.forEach((material) => material.dispose());
      reticleGeom.dispose();
      reticleMat.dispose();
      sphereGeom.dispose();
      sphereMat.dispose();
      diamondGeom.dispose();
      diamondMat.dispose();
      ringOrbitGeom.dispose();
      ringOrbitMat.dispose();
      pulseMat.dispose();
      envTarget?.dispose();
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

  // Update active highlights, edge ribbons, and reticle in-place without rebuilding InstancedMeshes
  useEffect(() => {
    const st = threeStateRef.current;
    if (!st) return;
    st.updateVisualStates();
    st.wakeMotion(hoveredNodeId || selectedNodeId || focusedDomain || hoveredBasis ? 1200 : 0);
  }, [selectedNodeId, hoveredNodeId, focusedDomain, hoveredBasis, explorationMode]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#020305] select-none">
      {/* Isolated WebGL mount container */}
      <div ref={mountRef} className="absolute inset-0 h-full w-full will-change-transform" />

      {/* Projected 3D Cluster Anchors & Focus Targeting Reticle */}
      <div
        ref={labelLayerRef}
        className="pointer-events-none absolute inset-0 overflow-hidden z-10 will-change-transform"
      />
      <div
        ref={reticleRef}
        aria-hidden="true"
        style={{ display: 'none', willChange: 'transform' }}
        className="pointer-events-none absolute left-0 top-0 z-10 h-14 w-14 rounded-full border border-[#d4ff3a]/80 shadow-[0_0_24px_rgba(212,255,58,0.28)] will-change-transform"
      >
        <span className="absolute inset-x-1/2 -top-1.5 h-2.5 w-[1px] bg-[#d4ff3a]" />
        <span className="absolute inset-x-1/2 -bottom-1.5 h-2.5 w-[1px] bg-[#d4ff3a]" />
        <span className="absolute inset-y-1/2 -left-1.5 h-[1px] w-2.5 bg-[#d4ff3a]" />
        <span className="absolute inset-y-1/2 -right-1.5 h-[1px] w-2.5 bg-[#d4ff3a]" />
      </div>

      {contextLost && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#030407]/95 p-6 text-center">
          <p className="font-mono text-xs text-[#d4ff3a]">
            Restoring 3D spatial context…
          </p>
        </div>
      )}
    </div>
  );
});
