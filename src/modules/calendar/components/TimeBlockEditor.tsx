import { useState, type FormEvent } from 'react';
import { Field } from '../../../components/ui';
import { useLanguage } from '../../../context/LanguageContext';
import type { Goal, Habit, Project } from '../../../types';
import {
  CALENDAR_CATEGORY_META,
  type CalendarCategory,
  type RecurringRoutineTemplate,
  type TimeBlockSuggestion,
} from '../types';
import { formatTimeShort } from '../utils/timeUtils';

interface TimeBlockEditorProps {
  suggestions: TimeBlockSuggestion[];
  goals: Goal[];
  projects: Project[];
  habits: Habit[];
  locale: string;
  onAcceptSuggestion: (suggestion: TimeBlockSuggestion) => void;
  onCreateRoutine: (template: RecurringRoutineTemplate) => void;
}

export function TimeBlockEditor({
  suggestions,
  goals,
  projects,
  habits,
  locale,
  onAcceptSuggestion,
  onCreateRoutine,
}: TimeBlockEditorProps) {
  const { language, l } = useLanguage();
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<CalendarCategory>('deep_work');
  const [time, setTime] = useState('09:00');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [frequency, setFrequency] = useState<'daily' | 'weekdays' | 'weekly'>('weekdays');
  const [linkedGoalId, setLinkedGoalId] = useState('');
  const [linkedHabitId, setLinkedHabitId] = useState('');

  const handleAddRoutine = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    const [h, m] = time.split(':').map(Number);
    onCreateRoutine({
      id: `routine-${Date.now()}`,
      title: trimmed,
      category,
      startHour: Number.isFinite(h) ? h : 9,
      startMinute: Number.isFinite(m) ? m : 0,
      durationMinutes: Math.max(15, Math.min(240, durationMinutes)),
      frequency,
      linkedGoalId: linkedGoalId || null,
      linkedHabitId: linkedHabitId || null,
    });
    setTitle('');
  };

  return (
    <aside className="cal-rail">
      <section className="cal-rail-panel" aria-label={l('Open slot suggestions', 'Saran slot kosong')}>
        <div className="cal-rail-head">
          <h3>{l('Smart slots', 'Slot cerdas')}</h3>
          <span className="cal-micro-tag">{suggestions.length}</span>
        </div>
        {suggestions.length === 0 ? (
          <p className="settings-note" style={{ margin: 0 }}>
            {l(
              'No unscheduled tasks or habits fit open slots today.',
              'Tidak ada tugas atau kebiasaan belum terjadwal untuk slot kosong hari ini.',
            )}
          </p>
        ) : (
          suggestions.map(sug => (
            <div className="cal-sug-row" key={sug.id}>
              <strong>{sug.title}</strong>
              <small>
                {formatTimeShort(sug.startTime, undefined, locale)}–{formatTimeShort(sug.endTime, undefined, locale)} · {sug.durationMinutes}m · {sug.reason}
              </small>
              <button
                type="button"
                className="cal-btn"
                style={{ alignSelf: 'flex-start', marginTop: 4 }}
                onClick={() => onAcceptSuggestion(sug)}
              >
                {l('Schedule block', 'Jadwalkan blok')}
              </button>
            </div>
          ))
        )}
      </section>

      <section className="cal-rail-panel" aria-label={l('Add recurring routine', 'Tambah rutinitas berulang')}>
        <div className="cal-rail-head">
          <h3>{l('Routine block', 'Blok rutinitas')}</h3>
        </div>
        <form onSubmit={handleAddRoutine} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Field label={l('Title', 'Judul')}>
            <input
              type="text"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder={l('Morning planning', 'Perencanaan pagi')}
              required
            />
          </Field>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <Field label={l('Start', 'Mulai')}>
              <input type="time" value={time} onChange={e => setTime(e.target.value)} />
            </Field>
            <Field label={l('Minutes', 'Menit')}>
              <input
                type="number"
                min={15}
                max={240}
                step={15}
                value={durationMinutes}
                onChange={e => setDurationMinutes(Number(e.target.value) || 60)}
              />
            </Field>
          </div>
          <Field label={l('Cadence', 'Frekuensi')}>
            <select value={frequency} onChange={e => setFrequency(e.target.value as 'daily' | 'weekdays' | 'weekly')}>
              <option value="daily">{l('Every day', 'Setiap hari')}</option>
              <option value="weekdays">{l('Weekdays', 'Hari kerja')}</option>
              <option value="weekly">{l('Weekly', 'Mingguan')}</option>
            </select>
          </Field>
          <Field label={l('Category', 'Kategori')}>
            <select value={category} onChange={e => setCategory(e.target.value as CalendarCategory)}>
              {Object.entries(CALENDAR_CATEGORY_META).map(([key, meta]) => (
                <option key={key} value={key}>{language === 'id' ? meta.labelId : meta.labelEn}</option>
              ))}
            </select>
          </Field>
          {goals.length > 0 && (
            <Field label={l('Goal (optional)', 'Tujuan (opsional)')}>
              <select value={linkedGoalId} onChange={e => setLinkedGoalId(e.target.value)}>
                <option value="">{l('None', 'Tidak ada')}</option>
                {goals.map(g => <option key={g.id} value={g.id}>{g.title}</option>)}
              </select>
            </Field>
          )}
          {habits.length > 0 && (
            <Field label={l('Habit (optional)', 'Kebiasaan (opsional)')}>
              <select value={linkedHabitId} onChange={e => setLinkedHabitId(e.target.value)}>
                <option value="">{l('None', 'Tidak ada')}</option>
                {habits.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
              </select>
            </Field>
          )}
          {projects.length > 0 && null}
          <button type="submit" className="cal-btn is-primary" style={{ justifyContent: 'center' }}>
            {l('Add recurring block', 'Tambah blok berulang')}
          </button>
        </form>
      </section>
    </aside>
  );
}
