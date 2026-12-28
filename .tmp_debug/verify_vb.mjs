import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const CHROME = '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';
const PORT = 9334;
const OUT = '/app/applet/.tmp_debug';

const proc = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`,
  '--headless=new',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--use-gl=angle',
  '--use-angle=swiftshader-webgl',
  '--enable-webgl',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--window-size=1440,900',
  'about:blank',
], { stdio: 'ignore' });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function getTargets() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {}
    await wait(250);
  }
  throw new Error('Could not connect to Chrome CDP');
}

// Tiny SVG data URI images so tiles render lush crisp editorial colors without network dependency
const makeSvg = (bg1, bg2, accent) =>
  'data:image/svg+xml;utf8,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${bg1}"/>
          <stop offset="100%" stop-color="${bg2}"/>
        </linearGradient>
        <radialGradient id="r" cx="65%" cy="35%" r="55%">
          <stop offset="0%" stop-color="${accent}" stop-opacity="0.65"/>
          <stop offset="100%" stop-color="${bg2}" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="800" height="500" fill="url(#g)"/>
      <rect width="800" height="500" fill="url(#r)"/>
      <path d="M0 390 Q240 270 460 350 T800 290 L800 500 L0 500 Z" fill="#090b10" opacity="0.5"/>
    </svg>`
  );

try {
  const wsUrl = await getTargets();
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(JSON.stringify(msg.error)));
      else res(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const cid = ++id;
    pending.set(cid, { res, rej });
    ws.send(JSON.stringify({ id: cid, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${OUT}/${name}`, Buffer.from(r.data, 'base64'));
  };

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://localhost:3000' });
  await wait(1200);

  const seedPayload = {
    appData: {
      schemaVersion: 3,
      lifeAreas: [
        { id: 'area_1', name: 'Health', description: '', createdAt: '2026-12-01T00:00:00.000Z' },
        { id: 'area_2', name: 'Wealth', description: '', createdAt: '2026-12-01T00:00:00.000Z' },
      ],
      goals: [
        {
          id: 'goal_1',
          lifeAreaId: 'area_1',
          title: 'Run Marathon Under 4 Hours',
          outcome: 'Complete 42.2 km strong',
          targetDate: '2027-06-01',
          status: 'active',
          isMainSummit: true,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'goal_2',
          lifeAreaId: 'area_2',
          title: 'Build Profitable Product Studio',
          outcome: 'Reach sustainable recurring revenue',
          targetDate: '2027-12-01',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      projects: [
        { id: 'proj_1', goalId: 'goal_1', title: 'Base Training Block', description: '', dueDate: '2027-03-01', status: 'active', createdAt: '2026-12-01T00:00:00.000Z' },
      ],
      tasks: [
        { id: 't1', projectId: 'proj_1', title: 'Log 10K threshold run', dueDate: '2026-12-27', priority: 'high', status: 'done', createdAt: '2026-12-01T00:00:00.000Z', completedAt: '2026-12-27T07:00:00.000Z' },
        { id: 't2', projectId: 'proj_1', title: 'Book gait assessment session', dueDate: '2026-12-27', priority: 'medium', status: 'todo', createdAt: '2026-12-01T00:00:00.000Z', completedAt: null },
      ],
      habits: [],
      habitLogs: [],
      dailyPlans: [],
      dailyReviews: [],
      onboarding: { status: 'completed', currentStage: 6, completedStages: [1, 2, 3, 4, 5, 6], skippedStages: [] },
      ultimateGoal: {
        statement: 'Build a life of deep creative freedom, lasting financial independence, and calm daily presence with the people I love.',
        pillars: [
          'Financial Freedom & Investing',
          'Higher Education & Learning',
          'Entrepreneurial Ventures & Startups',
          'Physical Health & Endurance',
          'Family Legacy & Home',
        ],
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    },
    visionItems: [
      {
        id: 'vb_1',
        imageUrl: makeSvg('#1b2a4a', '#0c1018', '#5b8def'),
        sourceType: 'upload',
        caption: 'Alpine summit at dawn',
        goalId: 'goal_1',
        pillar: 'Physical Health & Endurance',
        order: 0,
        createdAt: '2026-12-27T00:00:00.000Z',
      },
      {
        id: 'vb_2',
        imageUrl: makeSvg('#2c1e38', '#0d0914', '#c084fc'),
        sourceType: 'upload',
        goalId: null,
        pillar: 'Higher Education & Learning',
        order: 1,
        createdAt: '2026-12-27T00:00:01.000Z',
      },
      {
        id: 'vb_3',
        imageUrl: makeSvg('#12302d', '#071211', '#2dd4bf'),
        sourceType: 'upload',
        goalId: null,
        pillar: 'Financial Freedom & Investing',
        order: 2,
        createdAt: '2026-12-27T00:00:02.000Z',
      },
      {
        id: 'vb_4',
        imageUrl: makeSvg('#3b2814', '#120d08', '#f59e0b'),
        sourceType: 'upload',
        caption: 'Ship v2 studio',
        goalId: 'goal_2',
        pillar: 'Entrepreneurial Ventures & Startups',
        order: 3,
        createdAt: '2026-12-27T00:00:03.000Z',
      },
      {
        id: 'vb_5',
        imageUrl: makeSvg('#381d2a', '#11090d', '#f472b6'),
        sourceType: 'upload',
        goalId: null,
        pillar: 'Family Legacy & Home',
        order: 4,
        createdAt: '2026-12-27T00:00:04.000Z',
      },
    ],
  };

  await evalJs(`(() => {
    const p = ${JSON.stringify(seedPayload)};
    const mk = (c1, c2, ac) => {
      const cv = document.createElement('canvas');
      cv.width = 640; cv.height = 400;
      const ctx = cv.getContext('2d');
      const g = ctx.createLinearGradient(0, 0, 640, 400);
      g.addColorStop(0, c1); g.addColorStop(1, c2);
      ctx.fillStyle = g; ctx.fillRect(0, 0, 640, 400);
      const r = ctx.createRadialGradient(420, 140, 10, 420, 140, 260);
      r.addColorStop(0, ac); r.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = r; ctx.fillRect(0, 0, 640, 400);
      ctx.fillStyle = 'rgba(9,11,16,0.5)';
      ctx.beginPath(); ctx.moveTo(0, 310); ctx.quadraticCurveTo(180, 210, 380, 290); ctx.quadraticCurveTo(520, 340, 640, 230); ctx.lineTo(640, 400); ctx.lineTo(0, 400); ctx.closePath(); ctx.fill();
      return cv.toDataURL('image/jpeg', 0.85);
    };
    p.visionItems[0].imageUrl = mk('#1b2a4a', '#0c1018', 'rgba(91,141,239,0.65)');
    p.visionItems[1].imageUrl = mk('#2c1e38', '#0d0914', 'rgba(192,132,252,0.65)');
    p.visionItems[2].imageUrl = mk('#12302d', '#071211', 'rgba(45,212,191,0.6)');
    p.visionItems[3].imageUrl = mk('#3b2814', '#120d08', 'rgba(245,158,11,0.62)');
    p.visionItems[4].imageUrl = mk('#381d2a', '#11090d', 'rgba(244,114,182,0.6)');
    localStorage.setItem('inpursuit.local_mode', '1');
    localStorage.setItem('habitloop.execution.v2', JSON.stringify(p.appData));
    localStorage.setItem('inpursuit_vision_board_v1:guest', JSON.stringify(p.visionItems));
  })()`);

  await send('Page.navigate', { url: 'http://localhost:3000' });

  for (let i = 0; i < 40; i++) {
    const hasVb = await evalJs(`Boolean(document.querySelector('.vb-section'))`);
    if (hasVb) break;
    await wait(300);
  }
  await wait(800);

  // Close wizard if auto-opened
  await evalJs(`(() => {
    const exit = document.querySelector('.ob-exit-btn');
    if (exit) exit.click();
  })()`);
  await wait(400);

  // Scroll Vision Board into center view along with top of Today's focus queue
  const rect = await evalJs(`(() => {
    const el = document.querySelector('.vb-section');
    if (!el) return null;
    el.scrollIntoView({ behavior: 'instant', block: 'start' });
    window.scrollBy(0, -24);
    const addBtn = document.querySelector('.vb-add-btn');
    const filterBtn = document.querySelector('.vb-filter-btn');
    const track = document.querySelector('.vb-tile-track');
    return {
      tileCount: document.querySelectorAll('.vb-tile').length,
      filterTexts: [...document.querySelectorAll('.vb-filter-btn')].map(b => b.textContent?.trim()),
      tileLabels: [...document.querySelectorAll('.vb-caption-micro, .vb-goal-row')].map(n => n.textContent?.trim()),
      addRadius: addBtn ? getComputedStyle(addBtn).borderRadius : null,
      filterRadius: filterBtn ? getComputedStyle(filterBtn).borderRadius : null,
      trackHeight: track ? getComputedStyle(track).height : null,
      anchorText: document.querySelector('.vb-anchor-btn span')?.textContent?.trim(),
      anchorLines: document.querySelector('.vb-anchor-btn span')?.getClientRects().length,
      vbKeys: Object.keys(localStorage).filter(k => /vision/i.test(k)),
    };
  })()`);
  console.log(JSON.stringify(rect, null, 2));
  await wait(300);
  await shot('vb_refined_desktop.png');

  ws.close();
} finally {
  proc.kill('SIGTERM');
}
