import { useMemo } from 'react';
import { ArrowUpRight, Check, Compass, Flag, Plus, Sparkles } from 'lucide-react';
import type { AppData, Habit } from '../types';
import { getGoalProgress } from '../utils/intelligence';
import { isHabitScheduledOnDate } from '../utils/habitUtils';
import { useLanguage } from '../context/LanguageContext';
import './pursuit-world.css';

interface PursuitWorldViewProps {
  data: AppData;
  today: string;
  onReview: () => void;
  onAddTask: () => void;
  onOpenGoals: () => void;
  onOpenGoal: (id: string) => void;
  onAddGoal: () => void;
  onToggleHabit: (habit: Habit) => void;
  onOpenMindArchitecture?: () => void;
}

const ROUTE_LAYOUT = [
  { y: 330, endY: 170, bend: -38 },
  { y: 390, endY: 250, bend: 42 },
  { y: 450, endY: 330, bend: -18 },
];

export function PursuitWorldView({
  data, today, onAddTask, onOpenGoals, onOpenGoal, onAddGoal, onToggleHabit, onOpenMindArchitecture,
}: PursuitWorldViewProps) {
  const { l } = useLanguage();
  const activeGoals = useMemo(() => data.goals.filter(goal => goal.status === 'active').sort((a, b) => {
    if (a.targetDate && b.targetDate) return a.targetDate.localeCompare(b.targetDate);
    if (a.targetDate) return -1;
    if (b.targetDate) return 1;
    return a.createdAt.localeCompare(b.createdAt);
  }), [data.goals]);
  const primaryGoal = activeGoals[0] ?? null;
  const progress = primaryGoal ? getGoalProgress(primaryGoal, data.projects, data.tasks) : null;
  const projects = data.projects.filter(p => p.status === 'active' && (!primaryGoal || p.goalId === primaryGoal.id)).slice(0, 3);
  const routes = projects.map((project, index) => {
    const tasks = data.tasks.filter(task => task.projectId === project.id && task.status !== 'skipped');
    const done = tasks.filter(task => task.status === 'done').length;
    const layout = ROUTE_LAYOUT[index];
    return { project, tasks, done, percent: tasks.length ? done / tasks.length : 0, ...layout };
  });
  const nextTask = data.tasks
    .filter(task => task.status === 'todo' && (!primaryGoal || !task.projectId || projects.some(project => project.id === task.projectId)))
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority === 'high' ? -1 : b.priority === 'high' ? 1 : 0;
      if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
      if (a.dueDate) return -1;
      if (b.dueDate) return 1;
      return a.createdAt.localeCompare(b.createdAt);
    })[0] ?? null;
  const scheduledHabits = data.habits.filter(habit => habit.active && isHabitScheduledOnDate(habit, today));
  const completedHabitIds = useMemo(() => new Set(data.habitLogs.filter(log => log.date === today && log.status === 'done').map(log => log.habitId)), [data.habitLogs, today]);
  const doneHabits = scheduledHabits.filter(habit => completedHabitIds.has(habit.id)).length;
  const openTasks = data.tasks.filter(task => task.status === 'todo').length;
  const completedToday = data.tasks.filter(task => task.status === 'done' && task.completedAt?.slice(0, 10) === today).length;
  const dateLabel = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${today}T12:00:00`));

  return (
    <section className="pursuit-world" aria-label={l('Your journey', 'Perjalananmu')}>
      <div className="pw-topline">
        <div className="pw-brandline"><span className="pw-brandmark">i<span>.</span></span><span className="pw-kicker">{l('A PERSONAL SYSTEM FOR DELIBERATE PROGRESS', 'SISTEM PRIBADI UNTUK KEMAJUAN YANG DISENGAJA')}</span></div>
        <div className="pw-top-actions"><span className="pw-date">{dateLabel}</span>{onOpenMindArchitecture && <button className="pw-mind-link" type="button" onClick={onOpenMindArchitecture}>{l('Mind Architecture', 'Arsitektur Pikiran')} <ArrowUpRight size={14} /></button>}</div>
      </div>

      <div className="pw-world">
        <div className="pw-world-copy">
          <span className="pw-overline"><span className="pw-live-dot" /> {l('YOUR DIRECTION', 'ARAH TUJUANMU')}</span>
          {primaryGoal ? <>
            <h1>{primaryGoal.title}<span>.</span></h1>
            <p>{primaryGoal.outcome || l('A direction worth moving toward.', 'Arah yang layak diperjuangkan.')}</p>
            <div className="pw-goal-progress"><div><span>{l('EXECUTION PROGRESS', 'PROGRES EKSEKUSI')}</span><b>{progress?.percent ?? 0}%</b></div><i><span style={{ width: `${progress?.percent ?? 0}%` }} /></i></div>
            <button type="button" className="pw-text-action" onClick={() => onOpenGoal(primaryGoal.id)}>{l('Explore this destination', 'Lihat tujuan ini')} <ArrowUpRight size={15} /></button>
          </> : <>
            <h1>{l('Give your effort a direction', 'Berikan arah pada usahamu')}<span>.</span></h1>
            <p>{l('A meaningful journey begins with a destination worth pursuing.', 'Perjalanan bermakna dimulai dari tujuan yang layak diperjuangkan.')}</p>
            <button type="button" className="pw-text-action" onClick={onAddGoal}>{l('Set your first goal', 'Tetapkan tujuan pertamamu')} <ArrowUpRight size={15} /></button>
          </>}
          <div className="pw-world-note"><Compass size={14}/><span>{l('THE DISTANCE IS BUILT ONE DELIBERATE STEP AT A TIME.', 'JARAK DITEMPUH SATU LANGKAH YANG DISENGAJA.')}</span></div>
        </div>

        <div className="pw-map" aria-label={l('Interactive project routes toward your goal', 'Jalur proyek menuju tujuanmu')}>
          <div className="pw-map-grid" />
          <svg className="pw-terrain" viewBox="0 0 720 520" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id="pw-mountain-back" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#7b8968" stopOpacity=".32"/><stop offset="1" stopColor="#17231a" stopOpacity=".02"/></linearGradient>
              <linearGradient id="pw-mountain-front" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#9b9b68" stopOpacity=".24"/><stop offset="1" stopColor="#090f0b" stopOpacity=".94"/></linearGradient>
            </defs>
            <path d="M0 260 L92 188 150 222 238 130 305 205 390 164 468 225 555 150 635 194 720 132 720 520 0 520Z" fill="url(#pw-mountain-back)"/>
            <path d="M0 325 L105 244 172 274 270 178 337 256 425 208 512 275 604 210 720 258 720 520 0 520Z" fill="url(#pw-mountain-front)"/>
            <path d="M0 326 L105 244 172 274 270 178 337 256 425 208 512 275 604 210 720 258" fill="none" stroke="#c6d1ad" strokeOpacity=".22" strokeWidth="1.4"/>
            <path d="M0 360 Q120 292 225 326 T450 315 T720 300 M0 405 Q130 340 250 370 T500 352 T720 345 M0 450 Q150 390 290 420 T540 405 T720 390" fill="none" stroke="#b7c99c" strokeOpacity=".13" strokeWidth="1"/>
            <path d="M0 475 Q120 425 245 452 T480 438 T720 425" fill="none" stroke="#d4dfb6" strokeOpacity=".1"/>
          </svg>
          <div className="pw-contours pw-contours-one" /><div className="pw-contours pw-contours-two" />
          <div className="pw-origin"><span className="pw-origin-dot" /><span>{l('YOU ARE HERE', 'KAMU DI SINI')}</span></div>
          <svg className="pw-routes" viewBox="0 0 720 520" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id="pw-route-gradient" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#c7f36b" stopOpacity=".12"/><stop offset=".62" stopColor="#c7f36b" stopOpacity=".92"/><stop offset="1" stopColor="#c7f36b" stopOpacity=".3"/></linearGradient>
              <filter id="pw-route-glow"><feGaussianBlur stdDeviation="5" /></filter>
            </defs>
            {routes.map((route, index) => {
              const d = `M 42 ${route.y} C 170 ${route.y + route.bend}, 230 ${route.endY + 75}, 390 ${route.endY + 35} S 570 ${route.endY + 15}, 650 ${route.endY}`;
              const length = 660;
              return <g key={route.project.id}>
                <path d={d} fill="none" stroke="#d7e0d7" strokeOpacity=".12" strokeWidth="2" />
                <path d={d} fill="none" stroke="#c7f36b" strokeOpacity=".16" strokeWidth="9" filter="url(#pw-route-glow)" />
                <path d={d} fill="none" stroke="url(#pw-route-gradient)" strokeWidth="2.2" strokeDasharray={length} strokeDashoffset={length * (1 - route.percent)} className="pw-route-progress" />
                <circle cx="42" cy={route.y} r="4" fill="#c7f36b" opacity=".9" />
                <circle cx="650" cy={route.endY} r="5" fill={index === 0 ? "#c7f36b" : "#87958b"} />
                <circle cx="650" cy={route.endY} r="12" fill="none" stroke="#c7f36b" strokeOpacity=".2" />
              </g>;
            })}
            {!routes.length && <path d="M 42 390 C 210 390 250 280 390 260 S 570 180 650 150" fill="none" stroke="#c7f36b" strokeOpacity=".4" strokeWidth="2" strokeDasharray="5 9" />}
            <path d="M 42 390 C 210 390 250 280 390 260 S 570 180 650 150" fill="none" stroke="#c7f36b" strokeOpacity=".18" strokeWidth="1" strokeDasharray="2 12" className="pw-ambient-route" />
            <path d="M 62 468 C 190 500 280 455 390 470 S 560 490 660 450" fill="none" stroke="#c7f36b" strokeOpacity=".18" strokeWidth="1.5" strokeDasharray="3 8" />
            {scheduledHabits.map((habit, index) => {
              const x = scheduledHabits.length === 1 ? 360 : 70 + index * (580 / (scheduledHabits.length - 1));
              const y = 468 + Math.sin(index * 1.25) * 17;
              const done = completedHabitIds.has(habit.id);
              return <g key={habit.id} className={done ? "pw-stone-done" : "pw-stone-waiting"}>
                <circle cx={x} cy={y} r="9" fill={done ? "#c7f36b" : "#111a13"} stroke={done ? "#c7f36b" : "#788779"} strokeOpacity={done ? 1 : .55} strokeWidth="1.5" />
                {done && <circle cx={x} cy={y} r="16" fill="none" stroke="#c7f36b" strokeOpacity=".35" />}
              </g>;
            })}
            {scheduledHabits.length > 0 && <g className="pw-current-step" transform={`translate(${scheduledHabits.length === 1 ? 360 : 70 + Math.max(0, doneHabits - 1) * (580 / (scheduledHabits.length - 1))} ${468 + Math.sin(Math.max(0, doneHabits - 1) * 1.25) * 17})`}>
              <circle r="18" fill="none" stroke="#c7f36b" strokeOpacity=".65" strokeWidth="1.2" />
              <circle r="4" fill="#c7f36b" />
            </g>}
          </svg>
          <div className="pw-destination"><span className="pw-destination-halo" /><Flag size={15}/><span>{l('DESTINATION', 'TUJUAN')}</span><b>{primaryGoal ? primaryGoal.title : l('Your next chapter', 'Bab berikutnya')}</b></div>
          <div className="pw-route-labels">
            {routes.map((route, index) => <button key={route.project.id} type="button" className="pw-route-label" style={{ top: `${28 + index * 22}%` }} onClick={() => route.project.goalId ? onOpenGoal(route.project.goalId) : onOpenGoals()}>
              <span className="pw-route-index">0{index + 1}</span><span className="pw-route-name">{route.project.title}</span><span className="pw-route-count">{route.done}/{route.tasks.length}</span>
            </button>)}
          </div>
          <div className="pw-map-caption">{l('PROJECTS ARE THE PATHS. COMPLETED WORK LIGHTS THE WAY.', 'PROYEK ADALAH JALURNYA. PEKERJAAN SELESAI MENERANGI ARAH.')}</div>
        </div>

        <div className="pw-world-bottom">
          <div className="pw-next-action"><span className="pw-section-label">{l('YOUR NEXT STEP', 'LANGKAH BERIKUTNYA')}</span><div><span className="pw-next-marker"><ArrowUpRight size={15}/></span><b>{nextTask?.title ?? l('Choose one meaningful action to move forward.', 'Pilih satu tindakan bermakna untuk bergerak maju.')}</b></div></div>
          <div className="pw-world-stats"><span>{String(activeGoals.length).padStart(2, '0')} <small>{l('GOALS', 'TUJUAN')}</small></span><span>{String(data.projects.filter(p => p.status === 'active').length).padStart(2, '0')} <small>{l('PROJECTS', 'PROYEK')}</small></span><span>{String(openTasks).padStart(2, '0')} <small>{l('OPEN TASKS', 'TUGAS TERBUKA')}</small></span></div>
        </div>
      </div>

      <div className="pw-rhythm">
        <div className="pw-rhythm-heading"><div><span className="pw-section-label">{l('THE DAILY RHYTHM', 'RITME HARIAN')}</span><h2>{l('Every habit is a step forward.', 'Setiap kebiasaan adalah satu langkah maju.')}</h2><p>{l('Small repeated actions create the distance between intention and achievement.', 'Tindakan kecil yang diulang menciptakan jarak antara niat dan pencapaian.')}</p></div><div className="pw-rhythm-score"><b>{doneHabits.toString().padStart(2, '0')}<span>/{scheduledHabits.length.toString().padStart(2, '0')}</span></b><small>{l('STEPS TAKEN TODAY', 'LANGKAH HARI INI')}</small></div></div>
        <div className="pw-habit-track" role="group" aria-label={l('Today scheduled habits', 'Kebiasaan terjadwal hari ini')}>
          {scheduledHabits.length ? scheduledHabits.map((habit, index) => {
            const done = completedHabitIds.has(habit.id);
            return <button type="button" key={habit.id} className={`pw-habit-step ${done ? 'is-done' : ''}`} onClick={() => onToggleHabit(habit)} aria-pressed={done} aria-label={`${done ? l('Mark incomplete', 'Batalkan selesai') : l('Complete habit', 'Selesaikan kebiasaan')}: ${habit.name}`}>
              <span className="pw-step-stone"><span className="pw-step-check"><Check size={14}/></span><span className="pw-step-number">{String(index + 1).padStart(2, '0')}</span></span>
              <span className="pw-habit-name">{habit.name}</span><span className="pw-habit-status">{done ? l('COMPLETED', 'SELESAI') : l('NEXT STEP', 'LANGKAH')}</span>
            </button>;
          }) : <div className="pw-habit-empty"><Sparkles size={16}/>{l('No habits scheduled today. Create a rhythm that supports your direction.', 'Tidak ada kebiasaan terjadwal hari ini. Bangun ritme yang mendukung arahmu.')}</div>}
        </div>
        <div className="pw-rhythm-foot"><span>{l('CONSISTENCY IS BUILT, NOT WISHED FOR.', 'KONSISTENSI DIBANGUN, BUKAN SEKADAR DIHARAPKAN.')}</span><button type="button" onClick={onAddTask}>{l('Add an action', 'Tambah tindakan')} <Plus size={14}/></button><span>{completedToday} {l('tasks completed today', 'tugas selesai hari ini')}</span></div>
      </div>
    </section>
  );
}
