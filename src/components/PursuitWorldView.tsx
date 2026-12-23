import { useMemo } from 'react';
import { ArrowDownRight, ArrowUpRight, Compass, Flag, Mountain, Plus, Sparkles } from 'lucide-react';
import type { AppData } from '../types';
import { getGoalProgress, getHabitConsistency } from '../utils/intelligence';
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
  onOpenMindArchitecture?: () => void;
}

export function PursuitWorldView({ data, today, onReview, onAddTask, onOpenGoals, onOpenGoal, onAddGoal, onOpenMindArchitecture }: PursuitWorldViewProps) {
  const { l } = useLanguage();
  const activeGoals = useMemo(() => data.goals.filter(goal => goal.status === 'active').sort((a, b) => {
    if (a.targetDate && b.targetDate) return a.targetDate.localeCompare(b.targetDate);
    if (a.targetDate) return -1;
    if (b.targetDate) return 1;
    return a.createdAt.localeCompare(b.createdAt);
  }), [data.goals]);
  const primaryGoal = activeGoals[0] ?? null;
  const progress = primaryGoal ? getGoalProgress(primaryGoal, data.projects, data.tasks) : null;
  const linkedProjects = primaryGoal ? data.projects.filter(p => p.goalId === primaryGoal.id && p.status !== 'archived') : [];
  const currentProject = linkedProjects.find(p => p.status === 'active') ?? linkedProjects.find(p => p.status === 'planned') ?? null;
  const projectTasks = currentProject ? data.tasks.filter(t => t.projectId === currentProject.id && t.status !== 'skipped') : [];
  const projectDone = projectTasks.filter(t => t.status === 'done').length;
  const openTasks = data.tasks.filter(t => t.status === 'todo');
  const activeHabits = data.habits.filter(h => h.active);
  const habitRate = activeHabits.length ? Math.round(activeHabits.reduce((sum, habit) => sum + getHabitConsistency(habit, data.habitLogs, 30).rate, 0) / activeHabits.length) : 0;
  const completedToday = data.tasks.filter(t => t.status === 'done' && t.completedAt?.slice(0, 10) === today).length;
  const dateLabel = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${today}T12:00:00`));

  return (
    <section className="pursuit-world" aria-label={l('The Pursuit world', 'Dunia The Pursuit')}>
      <div className="pw-topline">
        <div><span className="pw-kicker"><span className="pw-live-dot" /> {l('YOUR WORLD · YOUR DIRECTION', 'DUNIAMU · ARAHMU')}</span><span className="pw-date">{dateLabel}</span></div>
        {onOpenMindArchitecture && <button className="pw-mind-link" type="button" onClick={onOpenMindArchitecture}>{l('Mind Architecture', 'Arsitektur Pikiran')} <ArrowUpRight size={14} /></button>}
      </div>

      <div className="pw-scene">
        <div className="pw-scene-grain" />
        <div className="pw-sky-orbit" aria-hidden="true"><i /><i /><i /></div>
        <svg className="pw-landscape" viewBox="0 0 1440 620" preserveAspectRatio="xMidYMid slice" role="img" aria-label={l('A winding trail climbing toward a mountain summit at dawn', 'Jalur berliku menuju puncak gunung saat fajar')}>
          <defs>
            <linearGradient id="pw-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#101b2b"/><stop offset=".5" stopColor="#6d625d"/><stop offset="1" stopColor="#d69a65"/></linearGradient>
            <radialGradient id="pw-sun"><stop offset="0" stopColor="#ffe2b0" stopOpacity=".95"/><stop offset=".3" stopColor="#ffc17c" stopOpacity=".35"/><stop offset="1" stopColor="#ffc17c" stopOpacity="0"/></radialGradient>
            <linearGradient id="pw-back" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#526071"/><stop offset="1" stopColor="#202b38"/></linearGradient>
            <linearGradient id="pw-mid" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#354354"/><stop offset="1" stopColor="#151d29"/></linearGradient>
            <linearGradient id="pw-front" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#26313a"/><stop offset="1" stopColor="#080d12"/></linearGradient>
            <linearGradient id="pw-path" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#d9ad7e"/><stop offset="1" stopColor="#6c5141"/></linearGradient>
            <filter id="pw-blur"><feGaussianBlur stdDeviation="28"/></filter>
          </defs>
          <rect width="1440" height="620" fill="url(#pw-sky)"/>
          <circle cx="1050" cy="185" r="190" fill="url(#pw-sun)"/>
          <circle cx="1050" cy="185" r="43" fill="#f5c38e" opacity=".72"/>
          <path d="M0 335 L165 242 260 285 420 128 545 245 690 105 855 264 1010 147 1175 280 1320 204 1440 295 V620 H0Z" fill="url(#pw-back)" opacity=".78"/>
          <path d="M0 372 L175 294 290 344 480 190 605 300 770 156 915 300 1090 205 1260 325 1395 255 1440 280 V620 H0Z" fill="#87909a" opacity=".18"/>
          <path d="M0 418 L180 320 320 390 515 236 650 370 815 215 980 385 1135 270 1290 385 1440 310 V620 H0Z" fill="url(#pw-mid)"/>
          <path d="M0 450 Q170 350 310 430 T610 410 Q780 330 940 420 T1240 410 L1440 360 V620 H0Z" fill="#303b43"/>
          <path d="M0 500 Q190 390 370 490 Q530 560 700 435 Q890 310 1035 420 Q1190 520 1440 400 V620 H0Z" fill="url(#pw-front)"/>
          <path d="M620 620 C690 540 770 520 810 465 C840 424 805 408 840 378 C865 355 925 356 952 325" fill="none" stroke="#e0b58b" strokeOpacity=".22" strokeWidth="38"/>
          <path d="M620 620 C690 540 770 520 810 465 C840 424 805 408 840 378 C865 355 925 356 952 325" fill="none" stroke="url(#pw-path)" strokeWidth="2.5" strokeDasharray="5 10" opacity=".92"/>
          <path d="M0 545 Q210 500 370 560 T720 540 Q960 490 1120 555 T1440 520 V620 H0Z" fill="#080d11" opacity=".75"/>
          <g fill="#0b1117" opacity=".85"><path d="M140 510 l28 -90 28 90z M170 530 l35 -120 35 120z M1190 475 l30 -105 30 105z M1230 500 l40 -130 40 130z M1320 475 l25 -88 25 88z"/></g>
          <g fill="#e5c39f" opacity=".7"><circle cx="950" cy="326" r="3"/><circle cx="840" cy="378" r="2"/><circle cx="810" cy="465" r="2"/></g>
        </svg>
        <div className="pw-scene-vignette" />
        <div className="pw-scene-copy">
          <span className="pw-overline">{l('THE PURSUIT', 'PERJALANAN')}</span>
          {primaryGoal ? <>
            <h1>{primaryGoal.title}<span>.</span></h1>
            <p>{primaryGoal.outcome || l('A direction worth moving toward.', 'Arah yang layak diperjuangkan.')}</p>
            <div className="pw-progress-row"><div className="pw-progress-track"><i style={{ width: `${progress?.percent ?? 0}%` }} /></div><strong>{progress?.percent ?? 0}%</strong><small>{l('execution', 'eksekusi')}</small></div>
            <div className="pw-scene-actions">
              <button type="button" className="pw-primary-action" onClick={() => onOpenGoal(primaryGoal.id)}>{l('Continue the journey', 'Lanjutkan perjalanan')} <ArrowUpRight size={15} /></button>
              <button type="button" className="pw-secondary-action" onClick={onOpenGoals}>{l('All destinations', 'Semua tujuan')}</button>
            </div>
          </> : <>
            <h1>{l('Every journey begins.', 'Setiap perjalanan dimulai.')}</h1>
            <p>{l('Give your effort a direction. Choose a destination worth moving toward.', 'Berikan arah pada usahamu. Tentukan tujuan yang layak diperjuangkan.')}</p>
            <div className="pw-scene-actions"><button type="button" className="pw-primary-action" onClick={onAddGoal}>{l('Set your first destination', 'Tetapkan tujuan pertama')} <ArrowUpRight size={15} /></button></div>
          </>}
        </div>
        <div className="pw-summit-marker"><span /><b>{l('THE SUMMIT', 'PUNCAK')}</b></div>
        <div className="pw-scene-index">01 <span>/</span> 04</div>
      </div>

      <div className="pw-world-footer">
        <div className="pw-world-caption"><Compass size={14}/><span>{currentProject ? l('CURRENT EXPEDITION', 'EKSPEDISI SAAT INI') : l('YOUR EXPEDITION', 'EKSPEDISIMU')}</span><b>{currentProject?.title ?? l('Choose a project to shape the route', 'Pilih proyek untuk membentuk jalur')}</b></div>
        <div className="pw-stage-progress"><span>{l('STAGE', 'TAHAP')}</span><b>{currentProject ? `${projectDone} / ${projectTasks.length}` : '—'}</b><div><i style={{ width: `${projectTasks.length ? (projectDone / projectTasks.length) * 100 : 0}%` }} /></div></div>
      </div>

      <div className="pw-metrics">
        <button type="button" onClick={onOpenGoals} className="pw-metric"><span><Flag size={14}/>{l('DESTINATIONS', 'TUJUAN')}</span><strong>{String(activeGoals.length).padStart(2, '0')}</strong><small>{l('active goals', 'tujuan aktif')}</small></button>
        <button type="button" onClick={onOpenGoals} className="pw-metric"><span><Mountain size={14}/>{l('EXPEDITIONS', 'EKSPEDISI')}</span><strong>{String(data.projects.filter(p => p.status === 'active').length).padStart(2, '0')}</strong><small>{l('active projects', 'proyek aktif')}</small></button>
        <div className="pw-metric"><span><Sparkles size={14}/>{l('MOMENTUM', 'MOMENTUM')}</span><strong>{habitRate}<small>%</small></strong><small>{l('30-day habit consistency', 'konsistensi kebiasaan 30 hari')}</small></div>
        <div className="pw-metric"><span>{l('OPEN ACTIONS', 'AKSI TERBUKA')}</span><strong>{String(openTasks.length).padStart(2, '0')}</strong><small>{l('across your workspace', 'di seluruh ruang kerja')}</small></div>
      </div>

      <div className="pw-bottom-line"><span>{l('A good day is built one deliberate action at a time.', 'Hari yang baik dibangun dari satu tindakan yang disengaja.')}</span><button type="button" onClick={onAddTask}>{l('Add an action', 'Tambah tindakan')} <Plus size={14}/></button><span className="pw-today-wins">{completedToday} {l('completed today', 'selesai hari ini')}</span></div>
    </section>
  );
}
