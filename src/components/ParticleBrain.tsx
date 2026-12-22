import { useEffect, useRef } from 'react';
import { SCRUB_FIGURE_VIDEO_URL } from './ScrubFigure';

const VS = `attribute vec4 p;uniform float t,a,asp,px,k,h,spin;attribute vec4 q;attribute vec3 b;uniform vec2 m;varying float s,d;varying vec3 w;varying float tall;
vec2 rot(vec2 v,float a){return mat2(cos(a),sin(a),-sin(a),cos(a))*v;}
void main(){vec3 v=p.xyz;s=p.w;v*=1.+.025*sin(t*2.-v.x*4.+v.y*2.);
vec3 g3=q.xyz;
if(q.w<2.5){g3.yz=rot(g3.yz,1.+q.w*1.05+t*(.25+q.w*.14));g3.xy=rot(g3.xy,q.w*1.05);}
v.xz=rot(v.xz,a);g3.xz=rot(g3.xz,a);
vec3 man=b;
float base=1.-k-h;
v=v*base+g3*k+man*h+(1.-max(base,max(k,h)))*.7*sin(vec3(s*40.,s*71.,s*97.));
v.xz=rot(v.xz,spin);w=v;tall=h;d=v.z;float f=3.5/(3.5-v.z);
vec2 o=v.xy*f*min(.55,asp*.55)*vec2(1./asp,1.);vec2 g=(o-m)*vec2(asp,1.);
o+=normalize(g+.0001)*smoothstep(.3,0.,length(g))*.1*(.4+s)*vec2(1./asp,1.);
gl_Position=vec4(o,0,1);gl_PointSize=px*f*(.6+s*.8);}`;

const FS = `precision mediump float;uniform float light;varying float s,d;varying vec3 w;varying float tall;
void main(){vec2 u=gl_PointCoord*2.-1.;float e=max(abs(u.x)*.866+u.y*.5,-u.y);
float al=smoothstep(.55,.45,e)*smoothstep(.2,.32,e);
vec3 col=mix(vec3(.545,.361,.965),vec3(.659,.333,.969),s);
col=mix(col,mix(vec3(.925,.282,.6),vec3(.851,.275,.937),s),smoothstep(-.35,-1.,w.x+w.y*.4));
col=mix(col,mix(vec3(1.),vec3(.886,.91,.941),s),smoothstep(.85,.2,length(w.xy-vec2(.35,.3))+s*.25));
float rim=length(w.xy/mix(vec2(1.3,.85),vec2(.9,1.6),tall));
float gold=max(smoothstep(.72,.98,rim+s*.12),max(smoothstep(.55,.8,w.y),smoothstep(-.35,-.6,w.y))*(1.-tall));
col=mix(col,mix(vec3(.961,.722,0.),vec3(1.,.824,.247),s),gold);
if(fract(s*13.)<.07)col=mix(vec3(.078,.722,.651),vec3(.176,.831,.749),s);col*=mix(1.,.45,light);
al*=clamp(.55+d*.4,.15,1.)*.6;gl_FragColor=vec4(col*al,al);}`;

function buildBrain(count: number) {
  const P: number[] = [];
  const R = Math.random;
  const dir = () => {
    const z = R() * 2 - 1, a = R() * 6.2832, r = Math.sqrt(1 - z * z);
    return [r * Math.cos(a), z, r * Math.sin(a)];
  };
  for (let i = 0; i < count; i++) {
    const [x, y, z] = dir();
    const w = Math.sin(7 * x + 3 * Math.sin(5 * y)) + Math.sin(7 * y + 3 * Math.sin(5 * z)) + Math.sin(7 * z + 3 * Math.sin(5 * x));
    const k = 1.035 - 0.085 * Math.abs(w);
    let py = y * 0.74 * k;
    if (py < -0.38) py = -0.38 + (py + 0.38) * 0.3;
    P.push(x * 1.25 * k, py + 0.15, z * 0.5 * k + (i % 2 ? 0.43 : -0.43), R());
  }
  for (let i = 0; i < count * 0.16; i++) {
    const [x, y, z] = dir(), k = 1 + 0.06 * Math.sin(y * 26);
    P.push(-0.72 + x * 0.45 * k, -0.43 + y * 0.27 * k, z * 0.6 * k, R());
  }
  for (let i = 0; i < count * 0.07; i++) {
    const t = R(), a = R() * 6.2832, r = 0.19 - 0.08 * t;
    P.push(-0.3 + 0.17 * t + r * Math.cos(a), -0.3 - 0.85 * t, r * Math.sin(a), R());
  }
  return new Float32Array(P);
}

// One ring position per brain point: three priority rings and a small core.
function buildRings(count: number) {
  const P = new Float32Array(count * 4);
  const j = () => (Math.random() - 0.5) * 0.07;
  for (let i = 0; i < count; i++) {
    const a = Math.random() * 6.2832;
    if (i % 12 === 0) {
      const z = Math.random() * 2 - 1, h = Math.sqrt(1 - z * z) * 0.2;
      P.set([h * Math.cos(a), h * Math.sin(a), z * 0.2, 3], i * 4);
    } else {
      const ring = i % 3, rad = 1.3 - ring * 0.3;
      P.set([rad * Math.cos(a) + j(), rad * Math.sin(a) + j(), j(), ring], i * 4);
    }
  }
  return P;
}

type Props = { theme: 'light' | 'dark'; mode: 'vision' | 'execution' | 'mind'; onFigureError: () => void; onModeChange: (mode: 'vision' | 'execution' | 'mind') => void };

const MODES = ['vision', 'execution', 'mind'] as const;

export function ParticleBrain({ theme, mode, onFigureError, onModeChange }: Props) {
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    const gl = cv?.getContext('webgl');
    if (!cv || !gl) return;
    const program = gl.createProgram()!;
    ([[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]] as const).forEach(([kind, src]) => {
      const shader = gl.createShader(kind)!;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    });
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('ParticleBrain:', gl.getProgramInfoLog(program));
      return;
    }
    gl.useProgram(program);

    const small = window.innerWidth < 700;
    const points = buildBrain(small ? 4500 : 10000);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0);
    const ringBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, ringBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, buildRings(points.length / 4), gl.STATIC_DRAW);
    const qLoc = gl.getAttribLocation(program, 'q');
    gl.enableVertexAttribArray(qLoc);
    gl.vertexAttribPointer(qLoc, 4, gl.FLOAT, false, 0, 0);
    const figureBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, figureBuffer);
    const count = points.length / 4;
    // Until the video loads, the figure is a loose cloud.
    const figure = new Float32Array(count * 3).map(() => (Math.random() - 0.5) * 2.5);
    gl.bufferData(gl.ARRAY_BUFFER, figure, gl.DYNAMIC_DRAW);
    const bLoc = gl.getAttribLocation(program, 'b');
    gl.enableVertexAttribArray(bLoc);
    gl.vertexAttribPointer(bLoc, 3, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, theme === 'light' ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);

    const u = (name: string) => gl.getUniformLocation(program, name);
    const uT = u('t'), uA = u('a'), uAsp = u('asp'), uPx = u('px'), uM = u('m'), uK = u('k'), uH = u('h'), uSpin = u('spin');
    // Scroll position on a 0-2 timeline: person, rings, brain.
    let goal: number = MODES.indexOf(modeRef.current), pos = goal, last = 0;
    const scrollBy = (amount: number) => {
      goal = Math.max(0, Math.min(2, goal + amount));
      const next = MODES[Math.round(goal)];
      if (next !== modeRef.current) {
        modeRef.current = next;
        onModeChange(next);
      }
    };
    let touchY: number | null = null;
    const touchStart = (e: TouchEvent) => { touchY = e.touches[0].clientY; };
    const touchMove = (e: TouchEvent) => {
      if (touchY !== null) scrollBy((touchY - e.touches[0].clientY) / 320);
      touchY = e.touches[0].clientY;
    };
    window.addEventListener('touchstart', touchStart, { passive: true });
    window.addEventListener('touchmove', touchMove, { passive: true });
    gl.uniform1f(u('light'), theme === 'light' ? 1 : 0);

    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let mx = 9, my = 9, frame = 0;
    const move = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      mx = ((e.clientX - r.left) / r.width) * 2 - 1;
      my = 1 - ((e.clientY - r.top) / r.height) * 2;
    };
    window.addEventListener('pointermove', move);

    let spin = 0;
    let lastX: number | null = null;
    const down = (e: PointerEvent) => {
      if (!(e.target as Element).closest('button,a')) lastX = e.clientX;
    };
    const drag = (e: PointerEvent) => {
      if (lastX === null) return;
      spin -= (e.clientX - lastX) * 0.008;
      lastX = e.clientX;
    };
    const up = () => { lastX = null; };
    const wheel = (e: WheelEvent) => { scrollBy((e.deltaY * (e.deltaMode === 1 ? 33 : 1)) / 700); };
    const events = [['pointerdown', down], ['pointermove', drag], ['pointerup', up], ['pointercancel', up], ['wheel', wheel]] as const;
    events.forEach(([n, f]) => window.addEventListener(n, f as EventListener));

    // The original figure video, rebuilt as triangles on every new frame.
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = video.loop = video.playsInline = true;
    video.preload = 'auto';
    video.onerror = onFigureError;
    video.src = SCRUB_FIGURE_VIDEO_URL;
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    if (!fine && !still) void video.play().catch(() => undefined);
    let prevX: number | null = null;
    const scrub = (e: MouseEvent) => {
      if (!fine || still || !video.duration) return;
      if (prevX !== null && !video.seeking) {
        const next = video.currentTime + ((prevX - e.clientX) / window.innerWidth) * 0.8 * video.duration;
        video.currentTime = Math.max(0.001, Math.min(video.duration, next));
      }
      if (!video.seeking) prevX = e.clientX;
    };
    window.addEventListener('mousemove', scrub);

    const sample = document.createElement('canvas');
    const ctx = sample.getContext('2d', { willReadFrequently: true })!;
    let seen = -1;
    const readFrame = () => {
      if (video.readyState < 2 || video.currentTime === seen) return;
      seen = video.currentTime;
      const W = 180, H = Math.round((W * video.videoHeight) / video.videoWidth);
      sample.width = W;
      sample.height = H;
      ctx.drawImage(video, 0, 0, W, H);
      const px = ctx.getImageData(0, 0, W, H).data;
      const lum = (i: number) => (px[i] + px[i + 1] + px[i + 2]) / 765;
      const back = lum(0);
      const found: number[] = [];
      for (let i = 0; i < W * H; i++) if (Math.abs(lum(i * 4) - back) > 0.09) found.push(i);
      if (!found.length) return;
      const scale = 3.2 / H;
      const top = Math.floor(found[0] / W);
      const head = found.filter(i => i < (top + H * 0.08) * W);
      const headX = head.reduce((sum, i) => sum + (i % W), 0) / head.length;
      const crownX = (headX - W / 2) * scale, crownY = (H / 2 - top - H * 0.04) * scale - 0.1;
      for (let n = 0; n < count; n++) {
        if (n % 16 === 0) {
          // Orbital crown: two tilted rings around the head
          const a = n * 0.618, outer = n % 32 === 0, tilt = outer ? 0.19 : -0.16;
          const x = Math.cos(a) * (outer ? 0.75 : 0.59), y = Math.sin(a) * (outer ? 0.21 : 0.3);
          figure.set([crownX + x * Math.cos(tilt) - y * Math.sin(tilt), crownY + x * Math.sin(tilt) + y * Math.cos(tilt), Math.sin(a) * 0.3], n * 3);
        } else {
          const i = found[Math.floor((n / count) * found.length)];
          figure.set([((i % W) - W / 2) * scale, (H / 2 - Math.floor(i / W)) * scale - 0.1, (lum(i * 4) - 0.5) * 0.35], n * 3);
        }
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, figureBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, figure);
    };

    const draw = (ms: number) => {
      readFrame();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
        gl.viewport(0, 0, w, h);
      }
      const t = still ? 0 : ms * 0.001;
      gl.uniform1f(uT, t);
      // A tab click moves the timeline; scrolling already keeps the two in step.
      const tab = MODES.indexOf(modeRef.current);
      if (Math.round(goal) !== tab) goal = tab;
      pos = still ? goal : goal + (pos - goal) * Math.exp(-Math.min(64, ms - last) / 150);
      last = ms;
      gl.uniform1f(uK, Math.max(0, 1 - Math.abs(pos - 1)));
      gl.uniform1f(uH, Math.max(0, 1 - pos));
      gl.uniform1f(uSpin, spin);
      gl.uniform1f(uA, 0.35 + t * 0.18);
      gl.uniform1f(uAsp, w / h || 1);
      gl.uniform1f(uPx, (small ? 4 : 5) * dpr);
      gl.uniform2f(uM, mx, my);
      gl.drawArrays(gl.POINTS, 0, points.length / 4);
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('mousemove', scrub);
      window.removeEventListener('touchstart', touchStart);
      window.removeEventListener('touchmove', touchMove);
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      window.removeEventListener('pointermove', move);
      events.forEach(([n, f]) => window.removeEventListener(n, f as EventListener));
      gl.deleteBuffer(buffer);
      gl.deleteBuffer(ringBuffer);
      gl.deleteBuffer(figureBuffer);
      gl.deleteProgram(program);
    };
  }, [theme, onFigureError, onModeChange]);

  return <canvas ref={ref} style={{ width: '100%', height: '100%', display: 'block' }} />;
}
