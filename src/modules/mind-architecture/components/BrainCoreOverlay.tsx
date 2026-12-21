import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import type { ConstellationLens } from './SpatialConstellation3D';
import type { ConnectionBasis, KnowledgeNode } from '../types/knowledge';
import { getDomainTheme } from '../utils/dataset';

export interface ProjectedAnchor {
  id: string;
  label: string;
  domain: string;
  color: string;
  x: number;
  y: number;
  isDiamond?: boolean;
  isActive?: boolean;
}

export interface BrainProjectionSnapshot {
  width: number;
  height: number;
  /** Screen position of the central gravity Core */
  coreX: number;
  coreY: number;
  /** Screen position of the hovering Brain centerpiece */
  brainX: number;
  brainY: number;
  /** Effective scale multiplier driven by camera zoom (clamped for clarity) */
  scale: number;
  /** Subtle horizontal parallax tilt from camera yaw (-1..1) */
  yaw: number;
  /** Vertical pitch tilt cue from camera pitch (-1..1) */
  pitch: number;
  /** Projected active domain hubs & key diamond goal/hypothesis anchors */
  hubs: ProjectedAnchor[];
  /** Optional focused node screen coordinates for a direct luminous tether */
  focusNode?: { x: number; y: number; color: string; domain: string } | null;
}

export interface BrainCoreOverlayHandle {
  updateProjection: (snapshot: BrainProjectionSnapshot) => void;
}

export interface BrainCoreOverlayProps {
  lens: ConstellationLens;
  focusedDomain: string | null;
  activeNode?: KnowledgeNode | null;
  explodedLayers?: boolean;
  activeBasisFilter?: Record<ConnectionBasis, boolean>;
  hoveredBasis?: ConnectionBasis | null;
  compact?: boolean;
  /** Optional fallback anchor when no live projection frame has arrived yet */
  fallbackCount?: number;
  /** Optional real domain evidence/recency intensities (0..1) for Intellectual Weather mode */
  domainWeather?: Record<string, number> | null;
  /** Enables subtle luminance modulation based strictly on real domainWeather data */
  showWeather?: boolean;
}

type LobeId = 'frontal' | 'parietal' | 'temporal' | 'systems';

interface LobeDef {
  id: LobeId;
  color: string;
  label: string;
  anchor: { x: number; y: number }; // inside 320x200 architectural brain viewBox
  nodes: Array<{ x: number; y: number; r: number }>;
  paths: string[];
  contour: string;
  innerRib: string;
}

// Neural Cathedral — sculpted bilateral architectural wireframe inside a 320×200 coordinate space.
// Restrained muted violet, emerald, rose-silver, and icy cyan accents matched to domain taxonomy.
// Zero SVG filter blurs so mobile Safari compositing stays fluid and battery-friendly.
const BRAIN_LOBES: readonly LobeDef[] = [
  {
    id: 'frontal',
    color: '#A99CE2', // Restrained violet — Philosophy, Cognition, Life Architecture
    label: 'Thought & Synthesis',
    anchor: { x: 102, y: 78 },
    contour:
      'M 157 28 C 124 26, 88 38, 69 62 C 51 85, 50 112, 68 130 C 85 145, 114 140, 136 123 C 151 110, 157 84, 157 28 Z',
    innerRib:
      'M 152 38 C 125 36, 98 47, 81 69 C 68 86, 68 108, 82 121',
    nodes: [
      { x: 106, y: 48, r: 2.0 },
      { x: 80, y: 72, r: 1.8 },
      { x: 118, y: 69, r: 2.4 },
      { x: 92, y: 102, r: 2.0 },
      { x: 130, y: 97, r: 1.8 },
      { x: 138, y: 56, r: 1.5 },
    ],
    paths: [
      'M 154 39 C 128 36, 102 48, 82 72',
      'M 64 89 C 85 81, 107 84, 132 97',
      'M 73 114 C 96 109, 120 105, 143 112',
      'M 118 69 C 126 57, 134 54, 144 60',
      'M 92 102 C 98 86, 108 75, 118 69',
    ],
  },
  {
    id: 'parietal',
    color: '#72e3a8', // Muted emerald — Business, Economics, Politics, Strategy
    label: 'Strategy & Systems',
    anchor: { x: 218, y: 78 },
    contour:
      'M 163 28 C 196 26, 232 38, 251 62 C 269 85, 270 112, 252 130 C 235 145, 206 140, 184 123 C 169 110, 163 84, 163 28 Z',
    innerRib:
      'M 168 38 C 195 36, 222 47, 239 69 C 252 86, 252 108, 238 121',
    nodes: [
      { x: 214, y: 48, r: 2.0 },
      { x: 240, y: 72, r: 1.8 },
      { x: 202, y: 69, r: 2.4 },
      { x: 228, y: 102, r: 2.0 },
      { x: 190, y: 97, r: 1.8 },
      { x: 182, y: 56, r: 1.5 },
    ],
    paths: [
      'M 166 39 C 192 36, 218 48, 238 72',
      'M 256 89 C 235 81, 213 84, 188 97',
      'M 247 114 C 224 109, 200 105, 177 112',
      'M 202 69 C 194 57, 186 54, 176 60',
      'M 228 102 C 222 86, 212 75, 202 69',
    ],
  },
  {
    id: 'temporal',
    color: '#D48A9E', // Soft rose-silver — Psychology, Values, Aesthetics
    label: 'Behavior & Values',
    anchor: { x: 118, y: 136 },
    contour:
      'M 80 128 C 91 151, 120 164, 155 162 L 155 127 C 138 124, 108 133, 80 128 Z',
    innerRib: 'M 94 137 C 114 146, 134 149, 153 144',
    nodes: [
      { x: 107, y: 143, r: 1.8 },
      { x: 136, y: 149, r: 2.0 },
    ],
    paths: [
      'M 92 136 C 112 145, 133 149, 152 142',
      'M 107 143 L 136 149',
    ],
  },
  {
    id: 'systems',
    color: '#6CA8DC', // Icy cyan — Technology & AI, Education, Health
    label: 'Craft & Knowledge',
    anchor: { x: 202, y: 136 },
    contour:
      'M 240 128 C 229 151, 200 164, 165 162 L 165 127 C 182 124, 212 133, 240 128 Z',
    innerRib: 'M 226 137 C 206 146, 186 149, 167 144',
    nodes: [
      { x: 213, y: 143, r: 1.8 },
      { x: 184, y: 149, r: 2.0 },
    ],
    paths: [
      'M 228 136 C 208 145, 187 149, 168 142',
      'M 213 143 L 184 149',
    ],
  },
];

// Cross-hemisphere corpus callosum lattice & thalamic relay bridges
const CALLOSUM_LINKS: ReadonlyArray<{
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  lobes: [LobeId, LobeId];
}> = [
  { x1: 118, y1: 69, x2: 202, y2: 69, lobes: ['frontal', 'parietal'] },
  { x1: 138, y1: 56, x2: 182, y2: 56, lobes: ['frontal', 'parietal'] },
  { x1: 130, y1: 97, x2: 190, y2: 97, lobes: ['frontal', 'parietal'] },
  { x1: 106, y1: 48, x2: 160, y2: 96, lobes: ['frontal', 'temporal'] },
  { x1: 214, y1: 48, x2: 160, y2: 96, lobes: ['parietal', 'systems'] },
  { x1: 136, y1: 149, x2: 184, y2: 149, lobes: ['temporal', 'systems'] },
  { x1: 92, y1: 102, x2: 107, y2: 143, lobes: ['frontal', 'temporal'] },
  { x1: 228, y1: 102, x2: 213, y2: 143, lobes: ['parietal', 'systems'] },
  { x1: 80, y1: 72, x2: 118, y2: 69, lobes: ['frontal', 'frontal'] },
  { x1: 240, y1: 72, x2: 202, y2: 69, lobes: ['parietal', 'parietal'] },
];

// Subtle outer cranial calibration ticks for scientific observatory feel
const CRANIAL_TICKS = Array.from({ length: 16 }).map((_, idx) => {
  const angle = (idx / 16) * Math.PI * 2;
  const rx = 122;
  const ry = 76;
  const innerScale = idx % 4 === 0 ? 0.91 : 0.95;
  return {
    x1: 160 + Math.cos(angle) * rx * innerScale,
    y1: 96 + Math.sin(angle) * ry * innerScale,
    x2: 160 + Math.cos(angle) * rx,
    y2: 96 + Math.sin(angle) * ry,
    major: idx % 4 === 0,
  };
});

const DEFAULT_LOBE_ANCHOR: Record<LobeId, { dx: number; dy: number }> = {
  frontal: { dx: -58, dy: -22 },
  parietal: { dx: 58, dy: -22 },
  temporal: { dx: -40, dy: 34 },
  systems: { dx: 40, dy: 34 },
};

function mapDomainToLobe(domain: string | undefined): LobeId {
  if (!domain) return 'frontal';
  const d = domain.toLowerCase();
  if (d.includes('philosophy') || d.includes('cognition') || d.includes('life') || d.includes('learning')) {
    return 'frontal';
  }
  if (d.includes('business') || d.includes('economics') || d.includes('finance') || d.includes('politics')) {
    return 'parietal';
  }
  if (d.includes('psychology') || d.includes('religion') || d.includes('spirit') || d.includes('aesthetic') || d.includes('design')) {
    return 'temporal';
  }
  return 'systems';
}

const MAX_TETHERS = 16;

export const BrainCoreOverlay = forwardRef<BrainCoreOverlayHandle, BrainCoreOverlayProps>(
  function BrainCoreOverlay(
    {
      lens,
      focusedDomain,
      activeNode = null,
      explodedLayers = false,
      activeBasisFilter,
      hoveredBasis = null,
      compact = false,
      domainWeather = null,
      showWeather = false,
    },
    ref
  ) {
    const svgRef = useRef<SVGSVGElement | null>(null);
    const brainGroupRef = useRef<SVGGElement | null>(null);
    const coreGroupRef = useRef<SVGGElement | null>(null);
    const axisLineRef = useRef<SVGLineElement | null>(null);
    const tetherPathsRef = useRef<Array<SVGPathElement | null>>([]);
    const tetherDotsRef = useRef<Array<SVGCircleElement | null>>([]);
    const focusTetherRef = useRef<SVGPathElement | null>(null);
    const focusDotRef = useRef<SVGCircleElement | null>(null);
    const lastSnapshotRef = useRef<BrainProjectionSnapshot | null>(null);

    const activeDomainName = focusedDomain ?? activeNode?.domains[0] ?? null;
    const activeLobe = useMemo<LobeId | null>(
      () => (activeDomainName ? mapDomainToLobe(activeDomainName) : null),
      [activeDomainName]
    );
    const activeColor = useMemo(
      () => (activeDomainName ? getDomainTheme(activeDomainName).color : '#d4ff3a'),
      [activeDomainName]
    );

    const activeLayerCount = useMemo(() => {
      if (!activeBasisFilter) return 5;
      return Object.entries(activeBasisFilter).filter(
        ([k, v]) => v && k !== 'established_academic'
      ).length;
    }, [activeBasisFilter]);

    // Aggregate real domain evidence intensity per lobe (used strictly when showWeather is active)
    const lobeWeather = useMemo<Record<LobeId, number>>(() => {
      const base: Record<LobeId, number> = {
        frontal: 0,
        parietal: 0,
        temporal: 0,
        systems: 0,
      };
      if (!showWeather || !domainWeather) return base;
      for (const [dom, intensity] of Object.entries(domainWeather)) {
        const lobe = mapDomainToLobe(dom);
        if (intensity > base[lobe]) base[lobe] = intensity;
      }
      return base;
    }, [showWeather, domainWeather]);

    const applySnapshot = (snap: BrainProjectionSnapshot) => {
      lastSnapshotRef.current = snap;
      const svg = svgRef.current;
      const brainG = brainGroupRef.current;
      const coreG = coreGroupRef.current;
      const axis = axisLineRef.current;
      if (!svg || !brainG || !coreG || !axis) return;

      const w = Math.max(1, snap.width);
      const h = Math.max(1, snap.height);
      const isNarrow = w < 640;

      // Sync SVG viewport cleanly without React state churn and reveal once positioned
      svg.setAttribute('viewBox', `0 0 ${w.toFixed(0)} ${h.toFixed(0)}`);
      svg.style.opacity = '1';

      // Suspend the Neural Cathedral cleanly above the Core
      const baseScale = compact
        ? isNarrow
          ? 0.56
          : 0.74
        : isNarrow
          ? 0.64
          : 0.96;
      const scale = Math.max(0.42, Math.min(1.26, baseScale * snap.scale));
      const verticalSpread = explodedLayers ? 20 : lens === 'evidence' ? 14 : lens === 'execution' ? 16 : 0;
      const brainLift = (compact ? (isNarrow ? 64 : 90) : isNarrow ? 76 : 118) + verticalSpread;

      const clampedBrainX = Math.max(70, Math.min(w - 70, snap.brainX));
      const clampedBrainY = Math.max(48, Math.min(h - 96, snap.brainY - brainLift * 0.42));
      const skewX = Math.max(-7.5, Math.min(7.5, snap.yaw * 7.5));
      const scaleY = Math.max(0.84, Math.min(1.06, 1 - Math.abs(snap.pitch) * 0.12));

      brainG.setAttribute(
        'transform',
        `translate(${clampedBrainX.toFixed(1)}, ${clampedBrainY.toFixed(1)}) scale(${scale.toFixed(3)}, ${(scale * scaleY).toFixed(3)}) skewX(${skewX.toFixed(2)}) translate(-160, -96)`
      );

      // Luminous Cognitive Core anchor centered beneath the suspended brain
      coreG.setAttribute(
        'transform',
        `translate(${snap.coreX.toFixed(1)}, ${snap.coreY.toFixed(1)})`
      );

      // Vertical meridian spine linking Brain thalamus down through the Core
      axis.setAttribute('x1', clampedBrainX.toFixed(1));
      axis.setAttribute('y1', (clampedBrainY + 46 * scale).toFixed(1));
      axis.setAttribute('x2', snap.coreX.toFixed(1));
      axis.setAttribute('y2', snap.coreY.toFixed(1));

      // Sync delicate neural filaments from cortical lobes / Core down to projected hubs & diamond goals
      const hubs = snap.hubs.slice(0, MAX_TETHERS);
      for (let i = 0; i < MAX_TETHERS; i++) {
        const pathEl = tetherPathsRef.current[i];
        const dotEl = tetherDotsRef.current[i];
        if (!pathEl || !dotEl) continue;

        const hub = hubs[i];
        if (!hub) {
          pathEl.style.opacity = '0';
          dotEl.style.opacity = '0';
          continue;
        }

        const lobeId = mapDomainToLobe(hub.domain);
        const offset = DEFAULT_LOBE_ANCHOR[lobeId];
        const startX = hub.isDiamond ? snap.coreX : clampedBrainX + offset.dx * scale;
        const startY = hub.isDiamond ? snap.coreY : clampedBrainY + offset.dy * scale;
        const ctrlX = (startX + hub.x) * 0.5 + (snap.coreX - hub.x) * 0.08;
        const ctrlY = Math.min(startY, hub.y) + Math.abs(hub.y - startY) * (explodedLayers ? 0.2 : 0.34);

        pathEl.setAttribute(
          'd',
          `M ${startX.toFixed(1)} ${startY.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${hub.x.toFixed(1)} ${hub.y.toFixed(1)}`
        );
        pathEl.setAttribute('stroke', hub.color);

        const isHighlighted =
          Boolean(hub.isActive) ||
          (activeDomainName !== null && hub.domain === activeDomainName) ||
          hoveredBasis !== null;
        const isMuted = activeDomainName !== null && !isHighlighted;
        const weatherBoost =
          showWeather && domainWeather ? (domainWeather[hub.domain] ?? 0) * 0.28 : 0;

        const baseResting = hub.isDiamond ? 0.42 : lens === 'evidence' ? 0.16 : 0.25;
        const targetOpacity = isHighlighted
          ? hub.isDiamond
            ? 0.88
            : 0.76
          : isMuted
            ? 0.16
            : Math.min(0.72, baseResting + weatherBoost);

        pathEl.style.opacity = targetOpacity.toFixed(2);
        pathEl.setAttribute(
          'stroke-width',
          isHighlighted ? '1.3' : weatherBoost > 0.14 ? '1.0' : '0.75'
        );

        dotEl.setAttribute('cx', hub.x.toFixed(1));
        dotEl.setAttribute('cy', hub.y.toFixed(1));
        dotEl.setAttribute('fill', hub.color);
        dotEl.style.opacity = isHighlighted ? '0.96' : isMuted ? '0.16' : (0.36 + weatherBoost * 0.6).toFixed(2);
      }

      // Direct luminous tether to the currently hovered or selected node
      const fPath = focusTetherRef.current;
      const fDot = focusDotRef.current;
      if (fPath && fDot) {
        if (snap.focusNode) {
          const fn = snap.focusNode;
          const lobeId = mapDomainToLobe(fn.domain);
          const off = DEFAULT_LOBE_ANCHOR[lobeId];
          const sx = clampedBrainX + off.dx * scale;
          const sy = clampedBrainY + off.dy * scale;
          const cx = (sx + fn.x) * 0.5;
          const cy = Math.min(sy, fn.y) - 20;
          fPath.setAttribute(
            'd',
            `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${fn.x.toFixed(1)} ${fn.y.toFixed(1)}`
          );
          fPath.setAttribute('stroke', fn.color);
          fPath.style.opacity = '0.95';
          fDot.setAttribute('cx', fn.x.toFixed(1));
          fDot.setAttribute('cy', fn.y.toFixed(1));
          fDot.setAttribute('fill', fn.color);
          fDot.style.opacity = '1';
        } else {
          fPath.style.opacity = '0';
          fDot.style.opacity = '0';
        }
      }
    };

    useImperativeHandle(
      ref,
      () => ({
        updateProjection: applySnapshot,
      }),
      // Re-bind closure cleanly when active filter/lens/weather changes
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [activeDomainName, explodedLayers, lens, hoveredBasis, compact, showWeather, domainWeather]
    );

    // Re-apply latest snapshot when visual focus, exploded state, or weather changes without moving camera
    useEffect(() => {
      if (lastSnapshotRef.current) {
        applySnapshot(lastSnapshotRef.current);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeDomainName, explodedLayers, lens, hoveredBasis, compact, showWeather, domainWeather]);

    const restingOpacity = activeLobe ? 0.28 : 0.78;
    const isExploded = explodedLayers || lens === 'evidence' || lens === 'execution';

    return (
      <div
        aria-hidden="true"
        className={`mind-brain-overlay pointer-events-none absolute inset-0 z-[6] overflow-hidden ${
          isExploded ? 'is-exploded' : ''
        }`}
        data-lens={lens}
        data-active-layers={activeLayerCount}
        data-weather={showWeather ? 'on' : 'off'}
      >
        <svg
          ref={svgRef}
          className="block h-full w-full"
          style={{ opacity: 0, transition: 'opacity 320ms ease' }}
          preserveAspectRatio="none"
          role="presentation"
        >
          <defs>
            <radialGradient id="mind-core-glow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#f5f5f3" stopOpacity="0.92" />
              <stop offset="22%" stopColor={activeColor} stopOpacity="0.46" />
              <stop offset="62%" stopColor="#6CA8DC" stopOpacity="0.11" />
              <stop offset="100%" stopColor="#07080c" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="mind-brain-aura" cx="50%" cy="48%" r="52%">
              <stop offset="0%" stopColor={activeLobe ? activeColor : '#72e3a8'} stopOpacity="0.12" />
              <stop offset="46%" stopColor="#6CA8DC" stopOpacity="0.07" />
              <stop offset="76%" stopColor="#A99CE2" stopOpacity="0.035" />
              <stop offset="100%" stopColor="#07080c" stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* Living neural filaments connecting Brain & Core down to orbiting domain hubs & diamond goals */}
          <g className="mind-brain-tethers">
            {Array.from({ length: MAX_TETHERS }).map((_, idx) => (
              <g key={`tether-${idx}`}>
                <path
                  ref={(el) => {
                    tetherPathsRef.current[idx] = el;
                  }}
                  fill="none"
                  stroke="#a5b4cf"
                  strokeWidth="0.8"
                  strokeLinecap="round"
                  strokeDasharray={explodedLayers ? '3 4' : undefined}
                  style={{ opacity: 0, transition: 'opacity 260ms ease' }}
                />
                <circle
                  ref={(el) => {
                    tetherDotsRef.current[idx] = el;
                  }}
                  r="1.9"
                  fill="#f5f5f3"
                  style={{ opacity: 0, transition: 'opacity 260ms ease' }}
                />
              </g>
            ))}

            {/* Direct illuminated pathway to selected or hovered node */}
            <path
              ref={focusTetherRef}
              fill="none"
              stroke={activeColor}
              strokeWidth="1.45"
              strokeLinecap="round"
              style={{ opacity: 0, transition: 'opacity 200ms ease' }}
            />
            <circle
              ref={focusDotRef}
              r="3.2"
              fill={activeColor}
              style={{ opacity: 0, transition: 'opacity 200ms ease' }}
            />
          </g>

          {/* Meridian spine linking Brain thalamus → Cognitive Core */}
          <line
            ref={axisLineRef}
            stroke={activeLobe ? activeColor : '#cfd6e3'}
            strokeWidth="0.85"
            strokeDasharray="2 5"
            strokeOpacity={activeLobe ? 0.58 : 0.24}
            style={{ transition: 'stroke-opacity 260ms ease, stroke 260ms ease' }}
          />

          {/* Cognitive Core — gravity & focus instrument anchor */}
          <g ref={coreGroupRef} className="mind-core-anchor">
            <circle
              r={compact ? 20 : 28}
              fill="url(#mind-core-glow)"
              className="mind-core-breath"
            />
            <ellipse
              rx={compact ? 14 : 20}
              ry={compact ? 5.6 : 7.6}
              fill="none"
              stroke="#a5b4cf"
              strokeWidth="0.65"
              strokeOpacity="0.28"
              strokeDasharray="2 4"
            />
            <ellipse
              rx={compact ? 10.5 : 14.5}
              ry={compact ? 4.2 : 5.6}
              fill="none"
              stroke={activeColor}
              strokeWidth="0.95"
              strokeOpacity="0.58"
            />
            <line
              x1={compact ? -18 : -24}
              y1="0"
              x2={compact ? 18 : 24}
              y2="0"
              stroke="#f5f5f3"
              strokeWidth="0.55"
              strokeOpacity="0.18"
            />
            <circle
              r={compact ? 2.6 : 3.4}
              fill="#f5f5f3"
              fillOpacity="0.94"
            />
          </g>

          {/* The Neural Cathedral — sculpted translucent architectural brain wireframe */}
          <g ref={brainGroupRef} className="mind-brain-mesh">
            <g className="mind-brain-breath">
              {/* Quiet atmospheric halo (radial gradient only, zero blur cost) */}
              <ellipse cx="160" cy="96" rx="128" ry="82" fill="url(#mind-brain-aura)" />

              {/* Outer scientific meridian ring + calibration ticks */}
              <ellipse
                cx="160"
                cy="96"
                rx="122"
                ry="76"
                fill="none"
                stroke="#b8c3d6"
                strokeWidth="0.65"
                strokeOpacity="0.16"
                strokeDasharray="3 6"
              />
              {CRANIAL_TICKS.map((t, idx) => (
                <line
                  key={`tick-${idx}`}
                  x1={t.x1.toFixed(1)}
                  y1={t.y1.toFixed(1)}
                  x2={t.x2.toFixed(1)}
                  y2={t.y2.toFixed(1)}
                  stroke={t.major ? '#f5f5f3' : '#9ba8be'}
                  strokeWidth={t.major ? '0.8' : '0.55'}
                  strokeOpacity={t.major ? 0.28 : 0.14}
                />
              ))}

              {/* Longitudinal midline fissure */}
              <line
                x1="160"
                y1="24"
                x2="160"
                y2="166"
                stroke="#f5f5f3"
                strokeWidth="0.7"
                strokeOpacity={activeLobe ? 0.36 : 0.2}
              />

              {/* Subtle architectural cerebellum arcs */}
              <path
                d="M 122 158 C 138 172, 182 172, 198 158"
                fill="none"
                stroke="#8ea0bd"
                strokeWidth="0.7"
                strokeOpacity="0.22"
              />

              {/* Sculpted brainstem conduit descending toward Core */}
              <path
                d="M 152 158 C 152 171, 155 182, 160 188 C 165 182, 168 171, 168 158"
                fill="none"
                stroke="#a5b4cf"
                strokeWidth="0.85"
                strokeOpacity="0.28"
              />

              {/* Corpus callosum cross-hemisphere bridges */}
              {CALLOSUM_LINKS.map((link, idx) => {
                const connectedToActive =
                  activeLobe !== null &&
                  (link.lobes[0] === activeLobe || link.lobes[1] === activeLobe);
                const strokeOpacity = activeLobe
                  ? connectedToActive
                    ? 0.74
                    : 0.14
                  : 0.26;
                return (
                  <line
                    key={`cc-${idx}`}
                    x1={link.x1}
                    y1={link.y1}
                    x2={link.x2}
                    y2={link.y2}
                    stroke={connectedToActive ? activeColor : '#b4bfd2'}
                    strokeWidth={connectedToActive ? 1.15 : 0.65}
                    strokeOpacity={strokeOpacity}
                    style={{ transition: 'stroke-opacity 260ms ease, stroke 260ms ease' }}
                  />
                );
              })}

              {/* Bilateral cortical lobes with graceful fades */}
              {BRAIN_LOBES.map((lobe) => {
                const isActive = activeLobe === lobe.id;
                const weatherLift = showWeather ? lobeWeather[lobe.id] * 0.26 : 0;
                const strokeCol = isActive ? activeColor : lobe.color;
                const contourOpacity = isActive ? 0.94 : Math.min(0.88, restingOpacity * 0.7 + weatherLift);
                const fillOpacity = isActive ? 0.14 : Math.min(0.11, restingOpacity * 0.045 + weatherLift * 0.16);
                const pathOpacity = isActive ? 0.8 : Math.min(0.76, restingOpacity * 0.44 + weatherLift);
                const dotOpacity = isActive ? 0.98 : Math.min(0.92, restingOpacity * 0.66 + weatherLift);

                return (
                  <g
                    key={lobe.id}
                    className="mind-brain-lobe"
                    style={{ transition: 'opacity 260ms ease' }}
                  >
                    <path
                      d={lobe.contour}
                      fill={strokeCol}
                      fillOpacity={fillOpacity}
                      stroke={strokeCol}
                      strokeWidth={isActive ? 1.35 : 0.9}
                      strokeOpacity={contourOpacity}
                    />
                    <path
                      d={lobe.innerRib}
                      fill="none"
                      stroke="#f5f5f3"
                      strokeWidth="0.55"
                      strokeOpacity={isActive ? 0.34 : 0.12}
                      strokeDasharray="2 3"
                    />
                    {lobe.paths.map((d, pIdx) => (
                      <path
                        key={pIdx}
                        d={d}
                        fill="none"
                        stroke={strokeCol}
                        strokeWidth={isActive ? 0.95 : 0.65}
                        strokeOpacity={pathOpacity}
                        strokeLinecap="round"
                      />
                    ))}
                    {lobe.nodes.map((pt, nIdx) => (
                      <circle
                        key={nIdx}
                        cx={pt.x}
                        cy={pt.y}
                        r={isActive ? pt.r * 1.28 : pt.r}
                        fill={isActive ? '#f5f5f3' : strokeCol}
                        fillOpacity={dotOpacity}
                      />
                    ))}
                  </g>
                );
              })}

              {/* Central thalamic relay & orbital aperture */}
              <circle
                cx="160"
                cy="96"
                r={activeLobe ? 4.4 : 3.2}
                fill={activeLobe ? activeColor : '#f5f5f3'}
                fillOpacity={activeLobe ? 0.95 : 0.68}
              />
              <circle
                cx="160"
                cy="96"
                r={activeLobe ? 9.5 : 7.5}
                fill="none"
                stroke={activeColor}
                strokeWidth="0.75"
                strokeOpacity={activeLobe ? 0.56 : 0.28}
              />
              <circle
                cx="160"
                cy="96"
                r="14"
                fill="none"
                stroke="#b8c3d6"
                strokeWidth="0.5"
                strokeOpacity="0.16"
                strokeDasharray="1.5 3.5"
              />
            </g>
          </g>
        </svg>
      </div>
    );
  }
);
