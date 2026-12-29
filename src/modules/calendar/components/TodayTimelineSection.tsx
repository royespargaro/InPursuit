import { useMemo, useState, type CSSProperties } from 'react';
import { ArrowUpRight, Check, Plus } from '../../../components/Icon';
import { cx } from '../../../components/ui';
import { useLanguage } from '../../../context/LanguageContext';
import type { Goal, Habit, Project, Task } from '../../../types';
import { useCalendar } from '../hooks/useCalendar';
import { CALENDAR_CATEGORY_META, type CalendarEvent } from '../types';
import { computeTimeAllocationSummary } from '../utils/timeBlockEngine';
import {
  buildLocalDateTimeIso,
  eventOverlapsDate,
  formatDurationLabel,
  formatTimeShort,
  getUserTimeZone,
} from '../utils/timeUtils';
import { CalendarEventModal } from './CalendarEventModal';
import '../calendar.css';

interface TodayTimelineSectionProps {
  userId?: string | null;
  today: string;
  goals: Goal[];
  projects: Project[];
  tasks: Task[];
  habits: Habit[];
  onOpenCalendar?: () => void;
}

export function TodayTimelineSection({
  userId,
  today,
  goals,
  projects,
  tasks,
  habits,
  onOpenCalendar,
}: TodayTimelineSectionProps) {
  const { locale, l } = useLanguage();
  const calendar = useCalendar(userId ?? null, today, today);
  const [modalEvent, setModalEvent] = useState<{ open: boolean; event?: CalendarEvent | null }>({ open: false });
  const tz = getUserTimeZone();
  const nowMs = Date.now();

  const todayEvents = useMemo(
    () => calendar.expandedEvents
      .filter(ev => eventOverlapsDate(ev, today, tz))
      .sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [calendar.expandedEvents, today, tz],
  );

  const allocation = useMemo(
    () => computeTimeAllocationSummary(todayEvents, today, today),
    [today, todayEvents],
  );

  const currentOrNext = useMemo(() => {
    return todayEvents.find(ev => !ev.allDay && new Date(ev.endTime).getTime() >= nowMs) ?? null;
  }, [nowMs, todayEvents]);

  const goalMap = useMemo(() => new Map(goals.map(g => [g.id, g.title])), [goals]);
  const projectMap = useMemo(() => new Map(projects.map(p => [p.id, p.title])), [projects]);

  return (
    <section className="panel today-timeline-panel" aria-label={l("Today's schedule timeline", 'Linimasa jadwal hari ini')}>
      <div className="panel-head">
        <div>
          <div className="eyebrow">
            {calendar.connection.connected
              ? l('google calendar · synced schedule', 'google calendar · jadwal tersinkron')
              : l('time blocks · execution timeline', 'blok waktu · linimasa eksekusi')}
          </div>
          <h2>{l("Today's timeline", 'Linimasa hari ini')}</h2>
        </div>
        <div className="project-title-actions">
          <button type="button" className="cal-btn" onClick={() => setModalEvent({ open: true, event: null })}>
            <Plus size={13} /> {l('Add block', 'Tambah blok')}
          </button>
          {onOpenCalendar && (
            <button type="button" className="cal-btn" onClick={onOpenCalendar}>
              {l('Open calendar', 'Buka kalender')} <ArrowUpRight size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="today-timeline-summary">
        <div className="today-timeline-stat">
          <span>{l('Scheduled', 'Dijadwalkan')}</span>
          <b>{(allocation.totalPlannedMinutes / 60).toFixed(1)}h</b>
        </div>
        <div className="today-timeline-stat">
          <span>{l('Executed', 'Selesai')}</span>
          <b style={{ color: 'var(--lime)' }}>{(allocation.totalCompletedMinutes / 60).toFixed(1)}h</b>
        </div>
        <div className="today-timeline-stat">
          <span>{l('Conflicts', 'Konflik')}</span>
          <b style={{ color: calendar.scheduleConflicts.length > 0 ? 'var(--amber)' : '#f5f5f3' }}>
            {calendar.scheduleConflicts.length}
          </b>
        </div>
        <div className="today-timeline-stat">
          <span>{l('Next block', 'Blok berikutnya')}</span>
          <b>
            {currentOrNext && !currentOrNext.allDay
              ? formatTimeShort(currentOrNext.startTime, currentOrNext.timeZone, locale)
              : '—'}
          </b>
        </div>
      </div>

      {todayEvents.length === 0 ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '12px 0' }}>
          <p className="settings-note" style={{ margin: 0 }}>
            {l(
              'No time blocks scheduled for today yet. Add a focused block or connect Google Calendar.',
              'Belum ada blok waktu untuk hari ini. Tambahkan blok fokus atau hubungkan Google Calendar.',
            )}
          </p>
          {onOpenCalendar && (
            <button type="button" className="cal-btn is-primary" onClick={onOpenCalendar}>
              {l('Plan schedule', 'Rencanakan jadwal')}
            </button>
          )}
        </div>
      ) : (
        <div className="today-timeline-list">
          {todayEvents.slice(0, 8).map(ev => {
            const accent = ev.color || CALENDAR_CATEGORY_META[ev.category]?.color || '#d4ff3a';
            const isNow = !ev.allDay && new Date(ev.startTime).getTime() <= nowMs && new Date(ev.endTime).getTime() >= nowMs;
            const linkLabel = ev.linkedProjectId
              ? projectMap.get(ev.linkedProjectId)
              : ev.linkedGoalId
                ? goalMap.get(ev.linkedGoalId)
                : '';

            return (
              <div
                key={ev.id}
                className={cx('today-tl-row', isNow && 'is-now', ev.executionStatus === 'completed' && 'is-completed')}
                style={{ '--ev-accent': accent } as CSSProperties}
              >
                <div className="today-tl-time">
                  {ev.allDay
                    ? l('All day', 'Seharian')
                    : `${formatTimeShort(ev.startTime, ev.timeZone, locale)}–${formatTimeShort(ev.endTime, ev.timeZone, locale)}`}
                </div>
                <button
                  type="button"
                  className="today-tl-body"
                  onClick={() => setModalEvent({ open: true, event: ev })}
                >
                  <strong>{ev.title}</strong>
                  <small>
                    {ev.allDay ? l('All day', 'Seharian') : formatDurationLabel(ev.startTime, ev.endTime)}
                    {linkLabel ? ` · ${linkLabel}` : ''}
                    {ev.source === 'google' ? ' · Google Calendar' : ''}
                    {calendar.conflictingIds.has(ev.id) ? ` · ${l('Overlap', 'Bentrok')}` : ''}
                  </small>
                </button>
                <div className="today-tl-actions">
                  <button
                    type="button"
                    className={cx('check-control', ev.executionStatus === 'completed' && 'checked')}
                    aria-label={ev.executionStatus === 'completed' ? l(`Mark ${ev.title} planned`, `Tandai ${ev.title} direncanakan`) : l(`Mark ${ev.title} executed`, `Tandai ${ev.title} selesai`)}
                    onClick={() => void calendar.setExecutionStatus(ev.id, ev.executionStatus === 'completed' ? 'planned' : 'completed')}
                  >
                    {ev.executionStatus === 'completed' && <Check size={13} />}
                  </button>
                </div>
              </div>
            );
          })}
          {todayEvents.length > 8 && onOpenCalendar && (
            <button type="button" className="clear-priorities" onClick={onOpenCalendar}>
              {l(`View all ${todayEvents.length} blocks in Calendar`, `Lihat semua ${todayEvents.length} blok di Kalender`)}
            </button>
          )}
        </div>
      )}

      {modalEvent.open && (
        <CalendarEventModal
          event={modalEvent.event}
          initialStartIso={buildLocalDateTimeIso(today, 9, 0)}
          initialEndIso={buildLocalDateTimeIso(today, 10, 0)}
          goals={goals}
          projects={projects}
          tasks={tasks}
          habits={habits}
          calendars={calendar.connection.calendars}
          defaultCalendarId={calendar.connection.defaultCalendarId}
          googleConnected={calendar.connection.connected}
          onSave={async draft => {
            await calendar.saveEvent(draft);
          }}
          onDelete={async (eventId, deleteFromGoogle) => {
            await calendar.deleteEvent(eventId, deleteFromGoogle);
          }}
          onClose={() => setModalEvent({ open: false })}
        />
      )}
    </section>
  );
}
