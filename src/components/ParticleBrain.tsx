import { useEffect, useRef } from 'react';

const VS = `attribute vec4 p;uniform float t,a,asp,px,k,h,spin;attribute vec4 q;attribute vec3 b;uniform vec2 m;varying float s,d;
vec2 rot(vec2 v,float a){return mat2(cos(a),sin(a),-sin(a),cos(a))*v;}
void main(){vec3 v=p.xyz;s=p.w;v*=1.+.025*sin(t*2.-v.x*4.+v.y*2.);
vec3 g3=q.xyz;
if(q.w<2.5){g3.yz=rot(g3.yz,1.+q.w*1.05+t*(.25+q.w*.14));g3.xy=rot(g3.xy,q.w*1.05);}
v.xz=rot(v.xz,a);g3.xz=rot(g3.xz,a);
vec3 man=b;man.xz=rot(man.xz,sin(t*.4)*.35);
float base=1.-k-h;
v=v*base+g3*k+man*h+(1.-max(base,max(k,h)))*.7*sin(vec3(s*40.,s*71.,s*97.));
v.xz=rot(v.xz,spin);d=v.z;float f=3.5/(3.5-v.z);
vec2 o=v.xy*f*min(.55,asp*.55)*vec2(1./asp,1.);vec2 g=(o-m)*vec2(asp,1.);
o+=normalize(g+.0001)*smoothstep(.3,0.,length(g))*.1*(.4+s)*vec2(1./asp,1.);
gl_Position=vec4(o,0,1);gl_PointSize=px*f*(.6+s*.8);}`;

const FS = `precision mediump float;uniform float light;varying float s,d;
void main(){vec2 u=gl_PointCoord*2.-1.;float e=max(abs(u.x)*.866+u.y*.5,-u.y);
float al=smoothstep(.55,.45,e)*smoothstep(.2,.32,e);
vec3 col=mix(vec3(.84,1.,.26),vec3(.95,1.,.82),s*s);col*=mix(1.,.45,light);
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

// A standing figure with a small crown, built from tapered tubes.
function buildFigure(count: number) {
  // start x, start y, end x, end y, start radius, end radius
  const parts = [[0, 0.83, 0, 0.66, 0.09, 0.1], [0, 0.6, 0, -0.15, 0.36, 0.23], [0, -0.15, 0, -0.38, 0.23, 0.25]];
  for (const x of [-1, 1]) {
    parts.push(
      [x * 0.4, 0.54, x * 0.56, -0.02, 0.12, 0.085], [x * 0.56, -0.02, x * 0.62, -0.55, 0.085, 0.055],
      [x * 0.14, -0.42, x * 0.19, -1.05, 0.155, 0.105], [x * 0.19, -1.05, x * 0.22, -1.68, 0.105, 0.065],
    );
  }
  const weights = parts.map(([ax, ay, bx, by, r1, r2]) => Math.hypot(bx - ax, by - ay) * (r1 + r2));
  const total = weights.reduce((x, y) => x + y, 0);
  const P = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const a = Math.random() * 6.2832, pick = Math.random();
    if (pick < 0.13) {
      const z = Math.random() * 2 - 1, c = Math.sqrt(1 - z * z);
      P.set([0.21 * c * Math.cos(a), 1.08 + 0.26 * z, 0.21 * c * Math.sin(a)], i * 3);
    } else if (pick < 0.19) {
      const spike = 1 - Math.abs(((a * 5) / 6.2832) % 1 * 2 - 1);
      P.set([0.2 * Math.cos(a), 1.4 + Math.random() * (0.04 + 0.16 * spike), 0.2 * Math.sin(a)], i * 3);
    } else {
      let u = Math.random() * total, n = 0;
      while (u > weights[n] && n < parts.length - 1) u -= weights[n++];
      const [ax, ay, bx, by, r1, r2] = parts[n];
      const m = Math.random(), rad = r1 + (r2 - r1) * m;
      P.set([ax + (bx - ax) * m + rad * Math.cos(a), ay + (by - ay) * m, rad * 0.65 * Math.sin(a)], i * 3);
    }
  }
  return P;
}

export function ParticleBrain({ theme, mode }: { theme: 'light' | 'dark'; mode: 'vision' | 'execution' | 'mind' }) {
  const target = useRef(0);
  target.current = mode === 'execution' ? 1 : 0;
  const person = useRef(0);
  person.current = mode === 'vision' ? 1 : 0;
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
    gl.bufferData(gl.ARRAY_BUFFER, buildFigure(points.length / 4), gl.STATIC_DRAW);
    const bLoc = gl.getAttribLocation(program, 'b');
    gl.enableVertexAttribArray(bLoc);
    gl.vertexAttribPointer(bLoc, 3, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, theme === 'light' ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);

    const u = (name: string) => gl.getUniformLocation(program, name);
    const uT = u('t'), uA = u('a'), uAsp = u('asp'), uPx = u('px'), uM = u('m'), uK = u('k'), uH = u('h'), uSpin = u('spin');
    let hh = person.current;
    let k = target.current;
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
    const wheel = (e: WheelEvent) => { spin += e.deltaY * 0.002; };
    const events = [['pointerdown', down], ['pointermove', drag], ['pointerup', up], ['pointercancel', up], ['wheel', wheel]] as const;
    events.forEach(([n, f]) => window.addEventListener(n, f as EventListener));

    const draw = (ms: number) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
      if (cv.width !== w || cv.height !== h) {
        cv.width = w;
        cv.height = h;
        gl.viewport(0, 0, w, h);
      }
      const t = still ? 0 : ms * 0.001;
      gl.uniform1f(uT, t);
      k = still ? target.current : k + (target.current - k) * 0.05;
      gl.uniform1f(uK, k);
      hh = still ? person.current : hh + (person.current - hh) * 0.05;
      gl.uniform1f(uH, hh);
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
      window.removeEventListener('pointermove', move);
      events.forEach(([n, f]) => window.removeEventListener(n, f as EventListener));
      gl.deleteBuffer(buffer);
      gl.deleteBuffer(ringBuffer);
      gl.deleteBuffer(figureBuffer);
      gl.deleteProgram(program);
    };
  }, [theme]);

  return <canvas ref={ref} style={{ width: '100%', height: '100%', display: 'block' }} />;
}
