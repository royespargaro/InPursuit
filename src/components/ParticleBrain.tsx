import { useEffect, useRef } from 'react';

const VS = `attribute vec4 p;uniform float t,a,asp,px;uniform vec2 m;varying float s,d;
void main(){vec3 v=p.xyz;s=p.w;v*=1.+.025*sin(t*2.-v.x*4.+v.y*2.);
float c=cos(a),n=sin(a);v.xz=mat2(c,n,-n,c)*v.xz;d=v.z;float f=3.5/(3.5-v.z);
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

export function ParticleBrain({ theme }: { theme: 'light' | 'dark' }) {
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
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, theme === 'light' ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);

    const u = (name: string) => gl.getUniformLocation(program, name);
    const uT = u('t'), uA = u('a'), uAsp = u('asp'), uPx = u('px'), uM = u('m');
    gl.uniform1f(u('light'), theme === 'light' ? 1 : 0);

    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let mx = 9, my = 9, frame = 0;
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
    const events = [['pointerdown', down], ['pointermove', drag],
      ['pointerup', up], ['pointercancel', up], ['wheel', wheel]] as const;
    events.forEach(([n, f]) => window.addEventListener(n, f as EventListener));
    const move = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      mx = ((e.clientX - r.left) / r.width) * 2 - 1;
      my = 1 - ((e.clientY - r.top) / r.height) * 2;
    };
    window.addEventListener('pointermove', move);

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
      gl.uniform1f(uA, 0.35 + t * 0.18 + spin);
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
      gl.deleteProgram(program);
    };
  }, [theme]);

  return <canvas ref={ref} style={{ width: '100%', height: '100%', display: 'block' }} />;
}
