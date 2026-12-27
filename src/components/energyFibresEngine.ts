/**
 * Pure WebGL2 procedural Energy Fibres renderer, using the Sign-In ParticleBrain palette:
 * - Base body gradient: Violet (#8B5CF6) -> Purple (#A855F7)
 * - Side/lower gradient: Pink (#EC4899) -> Fuchsia (#D946EF)
 * - Upper-right core highlight: White (#FFFFFF) -> Cool slate-white (#E2E8F0)
 * - Rim / crown & top-bottom glow: Gold (#F5B800) -> Bright gold (#FFD23F),
 *   aspect-adjusted for Vision (tall = 1) and lighting top/bottom edges on Execution/Mind (tall = 0)
 * - Random accent (~7%): Teal (#14B8A6) -> Bright teal (#2DD4BF)
 * - Light mode: all colors darkened to 45% brightness (col *= 0.45) over warm paper (#F2F0EA).
 *
 * Implements:
 * - Instanced ribbon strands with arc-length integration, travelling wave,
 *   droop, curl, depth-of-field width/alpha scaling, and Gaussian + hot core.
 * - Smooth morphing across 3 formations: Vision (fan + wall), Execution
 *   (node brush / trumpet beam), and Mind (woven hourglass / iris).
 * - Ragged particle wall bead sprites + soft defocused bokeh discs.
 * - Two-level separable 9-tap Gaussian bloom (1/4 & 1/8 res) + filmic curve.
 * - Zero external assets, zero framework coupling, strict GL cleanup.
 */

export type FibreTheme = 'dark' | 'light';
export type FibreExposure = 'standard' | 'soft' | 'vivid';
export type FibreFormation = 'vision' | 'execution' | 'mind';
export type FibreVariant = 'hero' | 'ambient';

export interface EnergyFibresConfig {
  theme: FibreTheme;
  exposure: FibreExposure;
  formation: FibreFormation;
  reducedMotion: boolean;
  variant?: FibreVariant;
  paused?: boolean;
}

export interface EnergyFibresHandle {
  updateConfig: (next: Partial<EnergyFibresConfig>) => void;
  setPointer: (nx: number, ny: number) => void;
  resize: () => void;
  dispose: () => void;
}

interface RenderTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  width: number;
  height: number;
}

const FORMATION_INDEX: Record<FibreFormation, number> = {
  vision: 0,
  execution: 1,
  mind: 2,
};

const EXPOSURE_SCALE: Record<FibreExposure, number> = {
  soft: 0.72,
  standard: 0.96,
  vivid: 1.24,
};

const STRAND_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aQuad;     // x: 0..1 arc param, y: -1..1 ribbon side
layout(location = 1) in vec4 aSeed1;    // x: angle/layer, y: width, z: bright, w: curl
layout(location = 2) in vec4 aSeed2;    // x: length, y: phase, z: speed, w: freq/tint

uniform vec2 uResolution;
uniform float uTime;
uniform float uIntro;
uniform float uPortrait;
uniform vec2 uPointer;
uniform vec3 uWeights; // (vision fan, execution beam, mind hourglass)
uniform float uWidthScale;
uniform float uFocus;
uniform float uDof;
uniform float uDark;

out float vSide;
out float vAlong;
out float vAlpha;
out float vTint;
out float vCoreBoost;
out vec2 vPos;
out float vTall;

const float FOV_HALF_TAN = 0.26794919; // tan(15 deg)
const float CAM_Z = 6.0;
const float PI = 3.14159265;
const float TAU = 6.28318530;

vec2 halfWorld() {
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  float hh = CAM_Z * FOV_HALF_TAN;
  return vec2(hh * aspect, hh);
}

vec3 evalFan(float u) {
  vec2 hw = halfWorld();
  float originX = hw.x * 1.02;
  float originY = mix(hw.y * 0.12, hw.y * -0.28, uPortrait);
  float lengthMax = hw.x * mix(2.15, 2.75, uPortrait) * (0.76 + 0.34 * aSeed2.x);
  float spread = mix(1.92, 1.56, uPortrait);

  // Outer-band density bias with gentle layering
  float raw = aSeed1.x * 2.0 - 1.0;
  float signR = raw < 0.0 ? -1.0 : 1.0;
  float banded = mix(raw, signR * floor(abs(raw) * 6.0 + 0.5) / 6.0, 0.45);
  float targetAngle = PI + banded * spread * 0.44 + uPointer.y * 0.08;

  // Integrate path in 16 arc-length steps
  float sMax = lengthMax * u * uIntro;
  float ds = sMax / 16.0;
  vec2 pos = vec2(originX, originY);
  float s0 = 0.28 + 0.34 * aSeed1.y;
  float waveFreq = 1.6 + aSeed2.w * 2.0;
  float wavePhase = aSeed2.y * TAU;
  float waveSpeed = 0.55 + aSeed2.z * 0.85;
  float waveAmp = 0.08 + 0.13 * aSeed1.z;
  float curl = aSeed1.w * (1.0 - aSeed2.z * 0.45) * 0.32 * (banded);
  float droop = (0.18 + 0.28 * aSeed2.x) * (1.0 - 0.3 * uPortrait);

  for (int i = 0; i < 16; i++) {
    float s = (float(i) + 0.5) * ds;
    float frac = (float(i) + 0.5) / 16.0;
    float bendA = 1.0 - exp(-s / max(s0, 0.08));
    float bendB = 1.0 - exp(-(s * s) / max(s0 * s0, 0.01));
    float bend = mix(bendA, bendB, aSeed1.w * 0.55);
    float theta = mix(PI, targetAngle, bend);

    float waveMask = smoothstep(0.0, 0.35, frac);
    float wave = sin(s * waveFreq + wavePhase - uTime * waveSpeed * 1.35) * waveAmp * waveMask;
    float grav = droop * frac * frac;
    float ang = theta + wave + curl * frac + grav;
    // Mirror flow softly downward without curling backward on right
    ang = clamp(ang, PI - 1.62, PI + 1.62);

    pos += vec2(cos(ang), sin(ang)) * ds;
  }

  // Gentle 3D depth spread responding to pointer yaw
  float az = (aSeed2.y - 0.5) * 1.45;
  float z = sin(az + uPointer.x * 0.35) * (0.45 + 1.65 * u) - (step(0.965, aSeed1.z) * 1.6 * u);
  pos.x += uPointer.x * 0.18 * u;
  return vec3(pos, z);
}

vec3 evalBeam(float u) {
  vec2 hw = halfWorld();
  float anchorX = hw.x * mix(0.66, 0.85, uPortrait);
  float anchorY = mix(0.0, hw.y * 0.18, uPortrait);
  float spanX = hw.x * mix(2.05, 2.55, uPortrait) * uIntro;

  float t = u;
  float x = anchorX - t * spanX;
  float horn = 0.045 + 0.42 * pow(max(t, 0.0), 1.35) * (1.0 - 0.28 * t);
  float az = aSeed1.x * TAU + t * (1.4 + 0.4 * aSeed2.y) + uTime * 0.18 + uPointer.x * 0.4;
  float y = anchorY + sin(az) * horn * hw.y * mix(0.46, 0.36, uPortrait);
  float z = cos(az) * horn * 1.45;

  // Flowing ripple along beam stem
  float wave = sin(t * (3.0 + aSeed2.w * 2.2) - uTime * (1.2 + aSeed2.z * 0.7) + aSeed2.y * TAU);
  y += wave * 0.09 * smoothstep(0.05, 0.4, t);
  y += uPointer.y * 0.14 * (t - 0.5);

  // Subtle counter-clockwise roll
  float roll = -0.14 + 0.05 * sin(uTime * 0.22);
  float cr = cos(roll);
  float sr = sin(roll);
  vec2 rp = vec2(x * cr - y * sr, x * sr + y * cr);
  return vec3(rp, z);
}

vec3 evalHourglass(float u) {
  vec2 hw = halfWorld();
  float s = (u - 0.5) * 2.0 * uIntro; // -1..1 across waist
  // 72 ordered angles so waist reads as a dense woven pinch
  float lane = floor(aSeed1.x * 72.0) / 72.0;
  float a0 = lane * TAU + uTime * 0.12 + uPointer.x * 0.45;
  float twist = 2.35;
  float a1 = a0 + twist;

  float r = hw.y * mix(0.56, 0.42, uPortrait) * (0.88 + 0.22 * aSeed2.x);
  vec3 p0 = vec3(cos(a0) * r, -r * 0.92, sin(a0) * r * 0.72);
  vec3 p1 = vec3(cos(a1) * r,  r * 0.92, sin(a1) * r * 0.72);
  vec3 p = mix(p0, p1, u);

  // Tilt gently toward camera to reveal woven iris waist
  float tilt = 0.24 + uPointer.y * 0.14;
  float ct = cos(tilt);
  float st = sin(tilt);
  p = vec3(p.x, p.y * ct - p.z * st, p.y * st + p.z * ct);
  float spin = -0.28 + sin(uTime * 0.18) * 0.08;
  float cs = cos(spin);
  float ss = sin(spin);
  p = vec3(p.x * cs - p.y * ss, p.x * ss + p.y * cs, p.z);

  // Subtle ambient breath
  p.y += mix(0.0, hw.y * 0.16, uPortrait);
  p.xy += sin(uTime * 0.9 + aSeed2.y * TAU + u * 3.0) * 0.025;
  return p;
}

vec3 evalPoint(float u) {
  float uc = clamp(u, 0.0, 1.0);
  vec3 p = vec3(0.0);
  if (uWeights.x > 0.001) p += evalFan(uc) * uWeights.x;
  if (uWeights.y > 0.001) p += evalBeam(uc) * uWeights.y;
  if (uWeights.z > 0.001) p += evalHourglass(uc) * uWeights.z;
  return p;
}

vec2 projectClip(vec3 p, out float depthW) {
  float zCam = max(CAM_Z - p.z, 0.35);
  depthW = zCam;
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  float sy = 1.0 / FOV_HALF_TAN;
  float sx = sy / aspect;
  return vec2(p.x * sx / zCam, p.y * sy / zCam);
}

void main() {
  float u = aQuad.x;
  float side = aQuad.y;
  float eps = 0.015;

  float depthW = CAM_Z;
  float dPrev = CAM_Z;
  float dNext = CAM_Z;
  vec3 p = evalPoint(u);
  vec3 pPrev = evalPoint(u - eps);
  vec3 pNext = evalPoint(u + eps);

  vec2 c = projectClip(p, depthW);
  vec2 cPrev = projectClip(pPrev, dPrev);
  vec2 cNext = projectClip(pNext, dNext);

  vec2 scr = (c * 0.5 + 0.5) * uResolution;
  vec2 scrPrev = (cPrev * 0.5 + 0.5) * uResolution;
  vec2 scrNext = (cNext * 0.5 + 0.5) * uResolution;
  vec2 tang = scrNext - scrPrev;
  float tLen = length(tang);
  vec2 normalPx = tLen > 0.0001 ? vec2(-tang.y, tang.x) / tLen : vec2(0.0, 1.0);

  // Perspective + depth-of-field ribbon width
  float basePx = uWidthScale * (CAM_Z / depthW) * (0.52 + 0.88 * aSeed1.y);
  float dofPx = abs(depthW - uFocus) * uDof;
  float totalPx = basePx + dofPx;
  float dofAtten = clamp(basePx / max(totalPx, 0.001), 0.16, 1.0);

  vec2 offsetClip = (normalPx * side * totalPx) / max(uResolution, vec2(1.0)) * 2.0;
  gl_Position = vec4(c + offsetClip, 0.0, 1.0);

  // Tip & root fade + ragged particle-wall fade on hero fan (all smoothsteps strictly ascending)
  float edgeFade = smoothstep(0.0, 0.06, u) * (1.0 - smoothstep(0.90, 1.0, u));
  float introEdge = uIntro * 1.15;
  float introFill = 1.0 - smoothstep(introEdge - 0.18, introEdge, aSeed1.z * 0.72);
  float wallX = mix(-0.08, -0.02, uPortrait) + (aSeed2.y - 0.5) * 0.08;
  float wallDim = mix(1.0, mix(0.28, 1.0, smoothstep(wallX - 0.08, wallX + 0.18, c.x)), uWeights.x * smoothstep(0.45, 0.98, uIntro));

  // Hourglass satin sheen near center waist
  float waistGlow = mix(1.0, 1.25 - 0.5 * abs(u - 0.5) * 2.0, uWeights.z);

  vSide = side;
  vAlong = u;
  vTint = aSeed2.w;
  vCoreBoost = mix(0.55, 1.25, aSeed1.z) * waistGlow;
  vAlpha = (0.16 + 0.34 * aSeed1.z) * edgeFade * introFill * dofAtten * wallDim * mix(0.66, 1.0, uDark);
  vPos = c;
  vTall = uWeights.x;
}
`;

// Shared ParticleBrain palette & rim framing (all smoothstep edges strictly ascending)
const PALETTE_GLSL = `
uniform vec3 uBaseA;
uniform vec3 uBaseB;
uniform vec3 uSideA;
uniform vec3 uSideB;
uniform vec3 uHighlightA;
uniform vec3 uHighlightB;
uniform vec3 uGoldA;
uniform vec3 uGoldB;
uniform vec3 uTealA;
uniform vec3 uTealB;
uniform float uDark;

vec3 evalBrainPalette(vec2 pos, float seed, float tall) {
  float s = clamp(seed, 0.0, 1.0);
  // Base body gradient: Violet #8B5CF6 -> Purple #A855F7
  vec3 col = mix(uBaseA, uBaseB, s);
  // Side/lower gradient: Pink #EC4899 -> Fuchsia #D946EF
  col = mix(col, mix(uSideA, uSideB, s), 1.0 - smoothstep(-1.0, -0.35, pos.x + pos.y * 0.4));
  // Upper-right core highlight: White #FFFFFF -> Cool slate-white #E2E8F0
  col = mix(col, mix(uHighlightA, uHighlightB, s), 1.0 - smoothstep(0.2, 0.85, length(pos - vec2(0.35, 0.3)) + s * 0.25));
  // Rim / crown & top-bottom glow: Gold #F5B800 -> Bright gold #FFD23F
  float rim = length(pos / mix(vec2(1.3, 0.85), vec2(0.9, 1.6), tall));
  float gold = max(
    smoothstep(0.72, 0.98, rim + s * 0.12),
    max(smoothstep(0.55, 0.8, pos.y), 1.0 - smoothstep(-0.6, -0.35, pos.y)) * (1.0 - tall)
  );
  col = mix(col, mix(uGoldA, uGoldB, s), gold);
  // Random accent (~7%): Teal #14B8A6 -> Bright teal #2DD4BF
  if (fract(s * 13.0) < 0.07) {
    col = mix(uTealA, uTealB, s);
  }
  // Light mode adjustment: darken to 45% brightness for legibility on #F2F0EA
  col *= mix(1.0, 0.45, 1.0 - uDark);
  return col;
}
`;

const STRAND_FS = `#version 300 es
precision highp float;

in float vSide;
in float vAlong;
in float vTint;
in float vCoreBoost;
in float vAlpha;
in vec2 vPos;
in float vTall;

uniform float uExposure;
${PALETTE_GLSL}
out vec4 fragColor;

void main() {
  float x2 = vSide * vSide;
  float body = exp(-x2 * 2.4);
  float core = exp(-x2 * 14.0);
  float mask = (body * 0.72 + core * 0.85) * vAlpha;
  if (mask < 0.002) discard;

  vec3 col = evalBrainPalette(vPos, vTint, vTall);
  col *= mask * vCoreBoost * uExposure;
  fragColor = vec4(col, mask);
}
`;

const PARTICLE_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec4 aSeed1; // x: strand/slot, y: size, z: bright, w: kind (0 wall, 1 bokeh)
layout(location = 1) in vec4 aSeed2; // x: speed, y: phase, z: depth, w: tint

uniform vec2 uResolution;
uniform float uTime;
uniform float uIntro;
uniform float uPortrait;
uniform vec2 uPointer;
uniform vec3 uWeights;
uniform float uDpr;

out float vAlpha;
out float vTint;
out float vKind;
out vec2 vPos;
out float vTall;

void main() {
  float kind = aSeed1.w;
  vKind = kind;
  vTint = aSeed2.w;
  vTall = uWeights.x;

  if (kind < 0.5) {
    // Ragged particle wall beads near x ~ 0.47 (vision) or center aura (execution/mind)
    float wallBias = uWeights.x;
    float baseX = mix(0.06, -0.06, uPortrait) + (aSeed2.y - 0.5) * 0.14;
    float drift = sin(uTime * (0.45 + aSeed2.x * 0.6) + aSeed2.y * 6.28318) * 0.025;
    float cx = mix(0.08 * sin(aSeed1.x * 6.28318 + uTime * 0.25), baseX + drift, wallBias);
    float cy = (aSeed1.x * 2.0 - 1.0) * mix(0.84, 0.66, uPortrait) + cos(uTime * 0.35 + aSeed2.z * 6.28318) * 0.04;
    cx += uPointer.x * 0.035;
    cy += uPointer.y * 0.025;

    float isLarge = step(0.92, aSeed1.z);
    float sizePx = mix(3.2 + aSeed1.y * aSeed1.y * 9.5, 42.0 + aSeed1.y * 54.0, isLarge) * uDpr * mix(1.0, 0.72, uPortrait);
    float twinkle = 0.62 + 0.38 * sin(uTime * (1.2 + aSeed2.x * 2.1) + aSeed2.y * 12.0);
    float wallReveal = smoothstep(0.5, 1.0, uIntro);

    vPos = vec2(cx, cy);
    gl_Position = vec4(cx, cy, 0.0, 1.0);
    gl_PointSize = clamp(sizePx, 2.0, 110.0 * uDpr);
    vAlpha = mix(0.45 + 0.55 * aSeed1.z, 0.16, isLarge) * twinkle * wallReveal * mix(0.35, 1.0, wallBias);
  } else {
    // Large soft defocused bokeh discs drifting smoothly
    float speed = 0.014 + aSeed2.x * 0.026;
    float x = fract(aSeed1.x - uTime * speed) * 2.3 - 1.15;
    float y = (aSeed2.z * 2.0 - 1.0) * 0.85 + sin(uTime * 0.32 + aSeed2.y * 6.28318) * 0.06;
    x += uPointer.x * 0.04 * (0.4 + aSeed2.z);

    float sizePx = (14.0 + aSeed1.y * aSeed1.y * 126.0) * uDpr * mix(1.0, 0.72, uPortrait);
    float fade = smoothstep(0.35, 0.95, uIntro) * smoothstep(-1.15, -0.75, x) * (1.0 - smoothstep(0.75, 1.15, x));
    vPos = vec2(x, y);
    gl_Position = vec4(x, y, 0.0, 1.0);
    gl_PointSize = clamp(sizePx, 8.0, 150.0 * uDpr);
    vAlpha = (0.08 + 0.16 * aSeed1.z) * fade;
  }
}
`;

const PARTICLE_FS = `#version 300 es
precision highp float;

in float vAlpha;
in float vTint;
in float vKind;
in vec2 vPos;
in float vTall;

uniform float uExposure;
${PALETTE_GLSL}
out vec4 fragColor;

void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;

  float dist = sqrt(max(r2, 0.0));
  float shape = vKind < 0.5
    ? exp(-r2 * 5.2) * 0.82 + (1.0 - smoothstep(0.0, 1.0, dist)) * 0.25
    : (1.0 - smoothstep(0.18, 1.0, dist)) * 0.65;

  vec3 col = evalBrainPalette(vPos, vTint, vTall);
  float a = shape * vAlpha;
  fragColor = vec4(col * a * uExposure, a);
}
`;

const FULLSCREEN_VS = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uStep;
out vec4 fragColor;

void main() {
  // 9-tap separable Gaussian
  vec4 acc = texture(uTex, vUv) * 0.2270270270;
  acc += texture(uTex, vUv + uStep * 1.3846153846) * 0.3162162162;
  acc += texture(uTex, vUv - uStep * 1.3846153846) * 0.3162162162;
  acc += texture(uTex, vUv + uStep * 3.2307692308) * 0.0702702703;
  acc += texture(uTex, vUv - uStep * 3.2307692308) * 0.0702702703;
  fragColor = acc;
}
`;

const COMPOSITE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSharp;
uniform sampler2D uBlurQ;
uniform sampler2D uBlurE;
uniform float uDark;
uniform float uExposure;

out vec4 fragColor;

void main() {
  vec3 c = texture(uSharp, vUv).rgb
         + texture(uBlurQ, vUv).rgb * 0.26
         + texture(uBlurE, vUv).rgb * 0.34;

  // Filmic tone curve: bright overlaps bloom cleanly to warm white without clipping
  vec3 mapped = 1.0 - exp(-max(c, vec3(0.0)) * 0.95 * uExposure);
  float lum = max(mapped.r, max(mapped.g, mapped.b));

  if (uDark > 0.5) {
    // Transparent composite over InPursuit's obsidian atmosphere
    float alpha = clamp(lum * 1.06, 0.0, 1.0);
    fragColor = vec4(mapped, alpha);
  } else {
    // Preserve 45%-darkened ParticleBrain palette over warm paper (#f2f0ea)
    float alpha = clamp(lum * 1.65, 0.0, 0.82);
    vec3 outCol = min(mapped, vec3(alpha));
    fragColor = vec4(outCol, alpha);
  }
}
`;

function hexToLinearRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  // Squared linear conversion per Energy Fibres spec
  return [r * r, g * g, b * b];
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function createRenderTarget(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  useHalfFloat: boolean,
): RenderTarget | null {
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  if (!tex || !fbo) {
    if (tex) gl.deleteTexture(tex);
    if (fbo) gl.deleteFramebuffer(fbo);
    return null;
  }

  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  if (useHalfFloat) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);

  if (!complete) {
    gl.deleteTexture(tex);
    gl.deleteFramebuffer(fbo);
    return null;
  }
  return { fbo, tex, width: w, height: h };
}

function disposeTarget(gl: WebGL2RenderingContext, rt: RenderTarget | null) {
  if (!rt) return;
  gl.deleteFramebuffer(rt.fbo);
  gl.deleteTexture(rt.tex);
}

/**
 * Mounts the WebGL2 Energy Fibres renderer onto the given canvas.
 * Returns null if WebGL2 is unavailable or shader compilation fails.
 */
export function mountEnergyFibres(
  canvas: HTMLCanvasElement,
  initialConfig: EnergyFibresConfig,
  onContextLost?: () => void,
): EnergyFibresHandle | null {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    return null;
  }
  if (!gl) return null;

  const strandProg = linkProgram(gl, STRAND_VS, STRAND_FS);
  const particleProg = linkProgram(gl, PARTICLE_VS, PARTICLE_FS);
  const blurProg = linkProgram(gl, FULLSCREEN_VS, BLUR_FS);
  const compProg = linkProgram(gl, FULLSCREEN_VS, COMPOSITE_FS);

  if (!strandProg || !particleProg || !blurProg || !compProg) {
    if (strandProg) gl.deleteProgram(strandProg);
    if (particleProg) gl.deleteProgram(particleProg);
    if (blurProg) gl.deleteProgram(blurProg);
    if (compProg) gl.deleteProgram(compProg);
    return null;
  }

  const floatExt = gl.getExtension('EXT_color_buffer_float');
  const linearExt = gl.getExtension('OES_texture_float_linear');
  const useHalfFloat = Boolean(floatExt && linearExt);

  const isNarrow = () => window.innerWidth <= 820;
  const isAmbient = initialConfig.variant === 'ambient';
  const strandCount = isAmbient ? (isNarrow() ? 64 : 112) : isNarrow() ? 140 : 250;
  const segCount = isAmbient ? (isNarrow() ? 32 : 42) : isNarrow() ? 44 : 72;
  const particleCount = isAmbient ? (isNarrow() ? 36 : 70) : isNarrow() ? 120 : 230;
  const bokehCount = isAmbient ? (isNarrow() ? 5 : 8) : isNarrow() ? 12 : 22;
  const totalSprites = particleCount + bokehCount;

  // Build instanced strand ribbon geometry
  const rng = createRng(20261220);
  const quadVerts = new Float32Array((segCount + 1) * 2 * 2);
  let qi = 0;
  for (let i = 0; i <= segCount; i++) {
    const u = i / segCount;
    quadVerts[qi++] = u;
    quadVerts[qi++] = -1;
    quadVerts[qi++] = u;
    quadVerts[qi++] = 1;
  }

  const strandSeed1 = new Float32Array(strandCount * 4);
  const strandSeed2 = new Float32Array(strandCount * 4);
  for (let i = 0; i < strandCount; i++) {
    const o = i * 4;
    strandSeed1[o] = (i + rng() * 0.85) / strandCount;
    strandSeed1[o + 1] = rng();
    strandSeed1[o + 2] = rng();
    strandSeed1[o + 3] = rng();

    strandSeed2[o] = rng();
    strandSeed2[o + 1] = rng();
    strandSeed2[o + 2] = rng();
    strandSeed2[o + 3] = rng();
  }

  const strandVao = gl.createVertexArray();
  const quadBuf = gl.createBuffer();
  const s1Buf = gl.createBuffer();
  const s2Buf = gl.createBuffer();
  gl.bindVertexArray(strandVao);

  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  gl.bindBuffer(gl.ARRAY_BUFFER, s1Buf);
  gl.bufferData(gl.ARRAY_BUFFER, strandSeed1, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(1, 1);

  gl.bindBuffer(gl.ARRAY_BUFFER, s2Buf);
  gl.bufferData(gl.ARRAY_BUFFER, strandSeed2, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(2, 1);

  // Build particle wall + bokeh sprite seeds
  const pSeed1 = new Float32Array(totalSprites * 4);
  const pSeed2 = new Float32Array(totalSprites * 4);
  for (let i = 0; i < totalSprites; i++) {
    const o = i * 4;
    pSeed1[o] = rng();
    pSeed1[o + 1] = rng();
    pSeed1[o + 2] = rng();
    pSeed1[o + 3] = i < particleCount ? 0.0 : 1.0;

    pSeed2[o] = rng();
    pSeed2[o + 1] = rng();
    pSeed2[o + 2] = rng();
    pSeed2[o + 3] = rng();
  }

  const particleVao = gl.createVertexArray();
  const p1Buf = gl.createBuffer();
  const p2Buf = gl.createBuffer();
  gl.bindVertexArray(particleVao);

  gl.bindBuffer(gl.ARRAY_BUFFER, p1Buf);
  gl.bufferData(gl.ARRAY_BUFFER, pSeed1, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);

  gl.bindBuffer(gl.ARRAY_BUFFER, p2Buf);
  gl.bufferData(gl.ARRAY_BUFFER, pSeed2, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);

  const emptyVao = gl.createVertexArray();
  gl.bindVertexArray(null);

  const getPaletteUniforms = (prog: WebGLProgram) => ({
    baseA: gl!.getUniformLocation(prog, 'uBaseA'),
    baseB: gl!.getUniformLocation(prog, 'uBaseB'),
    sideA: gl!.getUniformLocation(prog, 'uSideA'),
    sideB: gl!.getUniformLocation(prog, 'uSideB'),
    highlightA: gl!.getUniformLocation(prog, 'uHighlightA'),
    highlightB: gl!.getUniformLocation(prog, 'uHighlightB'),
    goldA: gl!.getUniformLocation(prog, 'uGoldA'),
    goldB: gl!.getUniformLocation(prog, 'uGoldB'),
    tealA: gl!.getUniformLocation(prog, 'uTealA'),
    tealB: gl!.getUniformLocation(prog, 'uTealB'),
  });

  // Uniform lookups
  const uStrand = {
    resolution: gl.getUniformLocation(strandProg, 'uResolution'),
    time: gl.getUniformLocation(strandProg, 'uTime'),
    intro: gl.getUniformLocation(strandProg, 'uIntro'),
    portrait: gl.getUniformLocation(strandProg, 'uPortrait'),
    pointer: gl.getUniformLocation(strandProg, 'uPointer'),
    weights: gl.getUniformLocation(strandProg, 'uWeights'),
    widthScale: gl.getUniformLocation(strandProg, 'uWidthScale'),
    focus: gl.getUniformLocation(strandProg, 'uFocus'),
    dof: gl.getUniformLocation(strandProg, 'uDof'),
    dark: gl.getUniformLocation(strandProg, 'uDark'),
    exposure: gl.getUniformLocation(strandProg, 'uExposure'),
    palette: getPaletteUniforms(strandProg),
  };

  const uParticle = {
    resolution: gl.getUniformLocation(particleProg, 'uResolution'),
    time: gl.getUniformLocation(particleProg, 'uTime'),
    intro: gl.getUniformLocation(particleProg, 'uIntro'),
    portrait: gl.getUniformLocation(particleProg, 'uPortrait'),
    pointer: gl.getUniformLocation(particleProg, 'uPointer'),
    weights: gl.getUniformLocation(particleProg, 'uWeights'),
    dpr: gl.getUniformLocation(particleProg, 'uDpr'),
    dark: gl.getUniformLocation(particleProg, 'uDark'),
    exposure: gl.getUniformLocation(particleProg, 'uExposure'),
    palette: getPaletteUniforms(particleProg),
  };

  const uBlur = {
    tex: gl.getUniformLocation(blurProg, 'uTex'),
    step: gl.getUniformLocation(blurProg, 'uStep'),
  };

  const uComp = {
    sharp: gl.getUniformLocation(compProg, 'uSharp'),
    blurQ: gl.getUniformLocation(compProg, 'uBlurQ'),
    blurE: gl.getUniformLocation(compProg, 'uBlurE'),
    dark: gl.getUniformLocation(compProg, 'uDark'),
    exposure: gl.getUniformLocation(compProg, 'uExposure'),
  };

  // Sign-In ParticleBrain linear-space palette
  const palette = {
    baseA: hexToLinearRgb('#8B5CF6'),
    baseB: hexToLinearRgb('#A855F7'),
    sideA: hexToLinearRgb('#EC4899'),
    sideB: hexToLinearRgb('#D946EF'),
    highlightA: hexToLinearRgb('#FFFFFF'),
    highlightB: hexToLinearRgb('#E2E8F0'),
    goldA: hexToLinearRgb('#F5B800'),
    goldB: hexToLinearRgb('#FFD23F'),
    tealA: hexToLinearRgb('#14B8A6'),
    tealB: hexToLinearRgb('#2DD4BF'),
  };

  const uploadPalette = (locs: ReturnType<typeof getPaletteUniforms>) => {
    gl!.uniform3f(locs.baseA, palette.baseA[0], palette.baseA[1], palette.baseA[2]);
    gl!.uniform3f(locs.baseB, palette.baseB[0], palette.baseB[1], palette.baseB[2]);
    gl!.uniform3f(locs.sideA, palette.sideA[0], palette.sideA[1], palette.sideA[2]);
    gl!.uniform3f(locs.sideB, palette.sideB[0], palette.sideB[1], palette.sideB[2]);
    gl!.uniform3f(locs.highlightA, palette.highlightA[0], palette.highlightA[1], palette.highlightA[2]);
    gl!.uniform3f(locs.highlightB, palette.highlightB[0], palette.highlightB[1], palette.highlightB[2]);
    gl!.uniform3f(locs.goldA, palette.goldA[0], palette.goldA[1], palette.goldA[2]);
    gl!.uniform3f(locs.goldB, palette.goldB[0], palette.goldB[1], palette.goldB[2]);
    gl!.uniform3f(locs.tealA, palette.tealA[0], palette.tealA[1], palette.tealA[2]);
    gl!.uniform3f(locs.tealB, palette.tealB[0], palette.tealB[1], palette.tealB[2]);
  };

  let sharpRt: RenderTarget | null = null;
  let blurQ1: RenderTarget | null = null;
  let blurQ2: RenderTarget | null = null;
  let blurE1: RenderTarget | null = null;
  let blurE2: RenderTarget | null = null;

  let config: EnergyFibresConfig = { ...initialConfig };
  let disposed = false;
  let dpr = 1;
  let width = 1;
  let height = 1;
  let targetPointerX = 0;
  let targetPointerY = 0;
  let pointerX = 0;
  let pointerY = 0;

  const targetWeights: [number, number, number] = [0, 0, 0];
  targetWeights[FORMATION_INDEX[config.formation]] = 1;
  const weights: [number, number, number] = [...targetWeights];
  let exposureVal = EXPOSURE_SCALE[config.exposure];
  let startMs = performance.now();
  let lastMs = startMs;
  let rafId = 0;

  const allocateTargets = () => {
    disposeTarget(gl!, sharpRt);
    disposeTarget(gl!, blurQ1);
    disposeTarget(gl!, blurQ2);
    disposeTarget(gl!, blurE1);
    disposeTarget(gl!, blurE2);

    sharpRt = createRenderTarget(gl!, width, height, useHalfFloat);
    blurQ1 = createRenderTarget(gl!, Math.max(1, width >> 2), Math.max(1, height >> 2), useHalfFloat);
    blurQ2 = createRenderTarget(gl!, Math.max(1, width >> 2), Math.max(1, height >> 2), useHalfFloat);
    blurE1 = createRenderTarget(gl!, Math.max(1, width >> 3), Math.max(1, height >> 3), useHalfFloat);
    blurE2 = createRenderTarget(gl!, Math.max(1, width >> 3), Math.max(1, height >> 3), useHalfFloat);
  };

  const isCoarsePointer = (() => {
    try {
      return window.matchMedia('(pointer: coarse)').matches;
    } catch {
      return false;
    }
  })();
  const isAmbientMobileStatic = isAmbient && (isNarrow() || isCoarsePointer);

  const resize = () => {
    if (disposed || !gl) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(1, rect.width || window.innerWidth);
    const cssH = Math.max(1, rect.height || window.innerHeight);
    const maxDpr = isAmbient ? 1.15 : cssW <= 820 ? 1.15 : 1.5;
    dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const nextW = Math.max(1, Math.round(cssW * dpr));
    const nextH = Math.max(1, Math.round(cssH * dpr));
    if (nextW === width && nextH === height && sharpRt) return;
    width = nextW;
    height = nextH;
    canvas.width = width;
    canvas.height = height;
    allocateTargets();
    if (isAmbientMobileStatic && !config.paused) {
      renderFrame(performance.now());
    }
  };

  const runBlurPass = (src: RenderTarget, dst: RenderTarget, dx: number, dy: number) => {
    gl!.bindFramebuffer(gl!.FRAMEBUFFER, dst.fbo);
    gl!.viewport(0, 0, dst.width, dst.height);
    gl!.useProgram(blurProg);
    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, src.tex);
    gl!.uniform1i(uBlur.tex, 0);
    gl!.uniform2f(uBlur.step, dx / src.width, dy / src.height);
    gl!.bindVertexArray(emptyVao);
    gl!.drawArrays(gl!.TRIANGLES, 0, 3);
  };

  const renderFrame = (now: number) => {
    if (disposed || !gl || !sharpRt || !blurQ1 || !blurQ2 || !blurE1 || !blurE2) return;
    const dt = Math.min(Math.max((now - lastMs) / 1000, 0), 0.08);
    lastMs = now;

    const elapsed = (now - startMs) / 1000;
    const intro = config.reducedMotion
      ? 1.0
      : Math.min(1.0, Math.pow(Math.max(elapsed / 1.75, 0), 0.72));

    // Smooth exponential follow (Lenis-like glide)
    const follow = config.reducedMotion ? 1.0 : 1.0 - Math.exp(-dt / 0.16);
    pointerX += (targetPointerX - pointerX) * follow;
    pointerY += (targetPointerY - pointerY) * follow;

    const formIdx = FORMATION_INDEX[config.formation];
    targetWeights[0] = formIdx === 0 ? 1 : 0;
    targetWeights[1] = formIdx === 1 ? 1 : 0;
    targetWeights[2] = formIdx === 2 ? 1 : 0;

    const morphFollow = config.reducedMotion ? 1.0 : 1.0 - Math.exp(-dt / 0.34);
    let wSum = 0;
    for (let i = 0; i < 3; i++) {
      weights[i] += (targetWeights[i] - weights[i]) * morphFollow;
      wSum += weights[i];
    }
    if (wSum > 0.0001) {
      weights[0] /= wSum;
      weights[1] /= wSum;
      weights[2] /= wSum;
    }

    const expTarget = EXPOSURE_SCALE[config.exposure] * (isAmbient ? 0.62 : 1.0);
    exposureVal += (expTarget - exposureVal) * follow;

    const portrait = width < height ? 1.0 : 0.0;
    const isDark = config.theme === 'dark' ? 1.0 : 0.0;
    const timeSec = config.reducedMotion ? 1.2 : elapsed * (isAmbient ? 0.62 : 1.0);

    // 1. Render sharp additive strands + particle wall + bokeh into sharpRt
    gl.bindFramebuffer(gl.FRAMEBUFFER, sharpRt.fbo);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    gl.useProgram(strandProg);
    gl.uniform2f(uStrand.resolution, width, height);
    gl.uniform1f(uStrand.time, timeSec);
    gl.uniform1f(uStrand.intro, isAmbient ? 1.0 : intro);
    gl.uniform1f(uStrand.portrait, portrait);
    gl.uniform2f(uStrand.pointer, pointerX, pointerY);
    gl.uniform3f(uStrand.weights, weights[0], weights[1], weights[2]);
    gl.uniform1f(uStrand.widthScale, (isAmbient ? 1.75 : portrait > 0.5 ? 2.1 : 2.35) * dpr);
    gl.uniform1f(uStrand.focus, 5.8 + pointerY * 0.4);
    gl.uniform1f(uStrand.dof, (isAmbient ? 1.15 : 1.35) * dpr);
    gl.uniform1f(uStrand.dark, isDark);
    uploadPalette(uStrand.palette);
    gl.uniform1f(uStrand.exposure, exposureVal * 1.1);

    gl.bindVertexArray(strandVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (segCount + 1) * 2, strandCount);

    gl.useProgram(particleProg);
    gl.uniform2f(uParticle.resolution, width, height);
    gl.uniform1f(uParticle.time, timeSec);
    gl.uniform1f(uParticle.intro, intro);
    gl.uniform1f(uParticle.portrait, portrait);
    gl.uniform2f(uParticle.pointer, pointerX, pointerY);
    gl.uniform3f(uParticle.weights, weights[0], weights[1], weights[2]);
    gl.uniform1f(uParticle.dpr, dpr);
    gl.uniform1f(uParticle.dark, isDark);
    uploadPalette(uParticle.palette);
    gl.uniform1f(uParticle.exposure, exposureVal);

    gl.bindVertexArray(particleVao);
    gl.drawArrays(gl.POINTS, 0, totalSprites);

    // 2. Separable 9-tap Gaussian bloom at 1/4 and 1/8 resolution
    gl.disable(gl.BLEND);
    runBlurPass(sharpRt, blurQ1, 1.0, 0.0);
    runBlurPass(blurQ1, blurQ2, 0.0, 1.0);
    runBlurPass(blurQ2, blurE1, 1.0, 0.0);
    runBlurPass(blurE1, blurE2, 0.0, 1.0);

    // 3. Composite to screen with filmic tone curve
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(compProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sharpRt.tex);
    gl.uniform1i(uComp.sharp, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, blurQ2.tex);
    gl.uniform1i(uComp.blurQ, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, blurE2.tex);
    gl.uniform1i(uComp.blurE, 2);
    gl.uniform1f(uComp.dark, isDark);
    gl.uniform1f(uComp.exposure, exposureVal);

    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  };

  let scrollPaused = false;
  let scrollTimer = 0;

  const shouldRunLoop = () =>
    !disposed &&
    !config.reducedMotion &&
    !config.paused &&
    !isAmbientMobileStatic &&
    !scrollPaused &&
    !document.hidden;

  const stopLoop = () => {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const loop = (now: number) => {
    if (!shouldRunLoop()) {
      rafId = 0;
      return;
    }
    renderFrame(now);
    rafId = window.requestAnimationFrame(loop);
  };

  const startLoopIfAllowed = () => {
    if (shouldRunLoop() && !rafId) {
      lastMs = performance.now();
      rafId = window.requestAnimationFrame(loop);
    }
  };

  const handleScroll = () => {
    if (!isAmbient || isAmbientMobileStatic) return;
    scrollPaused = true;
    stopLoop();
    if (scrollTimer) window.clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => {
      scrollPaused = false;
      startLoopIfAllowed();
    }, 140);
  };

  const handleVisibilityChange = () => {
    if (document.hidden) stopLoop();
    else startLoopIfAllowed();
  };

  const handleContextLost = (event: Event) => {
    event.preventDefault();
    stopLoop();
    onContextLost?.();
  };
  canvas.addEventListener('webglcontextlost', handleContextLost, false);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  if (isAmbient && !isAmbientMobileStatic) {
    window.addEventListener('scroll', handleScroll, { passive: true });
  }

  resize();
  startMs = performance.now();
  lastMs = startMs;
  if (config.reducedMotion || isAmbientMobileStatic) {
    if (!config.paused) renderFrame(startMs);
  } else if (!config.paused && !document.hidden) {
    rafId = window.requestAnimationFrame(loop);
  }

  return {
    updateConfig(next) {
      config = { ...config, ...next };
      if (config.paused || document.hidden) {
        stopLoop();
        return;
      }
      if (config.reducedMotion || isAmbientMobileStatic) {
        stopLoop();
        // Snap weights immediately on static mobile ambient updates so formation change is visible
        const fIdx = FORMATION_INDEX[config.formation];
        weights[0] = fIdx === 0 ? 1 : 0;
        weights[1] = fIdx === 1 ? 1 : 0;
        weights[2] = fIdx === 2 ? 1 : 0;
        exposureVal = EXPOSURE_SCALE[config.exposure] * (isAmbient ? 0.62 : 1.0);
        renderFrame(performance.now());
      } else {
        startLoopIfAllowed();
      }
    },
    setPointer(nx, ny) {
      targetPointerX = Math.max(-1, Math.min(1, nx));
      targetPointerY = Math.max(-1, Math.min(1, ny));
    },
    resize,
    dispose() {
      if (disposed) return;
      disposed = true;
      stopLoop();
      if (scrollTimer) window.clearTimeout(scrollTimer);
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('scroll', handleScroll);
      disposeTarget(gl!, sharpRt);
      disposeTarget(gl!, blurQ1);
      disposeTarget(gl!, blurQ2);
      disposeTarget(gl!, blurE1);
      disposeTarget(gl!, blurE2);
      gl!.deleteBuffer(quadBuf);
      gl!.deleteBuffer(s1Buf);
      gl!.deleteBuffer(s2Buf);
      gl!.deleteBuffer(p1Buf);
      gl!.deleteBuffer(p2Buf);
      gl!.deleteVertexArray(strandVao);
      gl!.deleteVertexArray(particleVao);
      gl!.deleteVertexArray(emptyVao);
      gl!.deleteProgram(strandProg);
      gl!.deleteProgram(particleProg);
      gl!.deleteProgram(blurProg);
      gl!.deleteProgram(compProg);
    },
  };
}
