import { Check } from 'lucide-react';
import { cx } from '../../../components/ui';
import { useLanguage } from '../../../context/LanguageContext';
import type { Goal, Project } from '../../../types';
import { CALENDAR_CATEGORY_META, type CalendarEvent, type ExecutionStatus } from '../types';
import {
  eventOverlapsDate,
  formatTimeShort,
  getUserTimeZone,
  parseDateKey,
  shiftDateKeyDays,
} from '../utils/timeUtils';

interface CalendarScheduleViewProps {
  activeDateKey: string;
  todayKey: string;
  events: CalendarEvent[];
  conflictingIds: Set<string>;
  goals: Goal[];
  projects: Project[];
  locale: string;
  onSelectEvent: (event: CalendarEvent) => void;
  onToggleComplete: (event: CalendarEvent, status: ExecutionStatus) => void;
  onCreateOnDate: (dateKey: string) => void;
}

export function CalendarScheduleView({
  activeDateKey,
  todayKey,
  events,
  conflictingIds,
  goals,
  projects,
  locale,
  onSelectEvent,
  onToggleComplete,
  onCreateOnDate,
}: CalendarScheduleViewProps) {
  const { l } = useLanguage();
  const tz = getUserTimeZone();
  const goalMap = new Map(goals.map(g => [g.id, g.title]));
  const projectMap = new Map(projects.map(p => [p.id, p.title]));

  // Display a 30-day rolling agenda from activeDateKey
  const days = Array.from({ length: 30 }, (_, i) => shiftDateKeyDays(activeDateKey, i))
    .map(dateKey => ({
      dateKey,
      items: events
        .filter(ev => !ev.deleted && eventOverlapsDate(ev, dateKey, tz))
        .sort((a, b) => {
          if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
          return a.startTime.localeCompare(b.startTime);
        }),
    }))
    .filter(d => d.items.length > 0);

  if (days.length === 0) {
    return (
      <div className="gcal-schedule-empty">
        <p>{l('No events scheduled in the next 30 days.', 'Tidak ada acara terjadwal dalam 30 hari ke depan.')}</p>
        <button type="button" className="cal-btn is-primary" onClick={() => onCreateOnDate(activeDateKey)}>
          {l('Create first event', 'Buat acara pertama')}
        </button>
      </div>
    );
  }

  return (
    <div className="gcal-schedule" role="list" aria-label={l('Schedule view', 'Tampilan jadwal')}>
      {days.map(({ dateKey, items }) => {
        const d = parseDateKey(dateKey);
        const isToday = dateKey === todayKey;
        const monthShort = d.toLocaleDateString(locale, { month: 'short' });
        const weekdayShort = d.toLocaleDateString(locale, { weekday: 'short' });

        return (
          <section key={dateKey} className={cx('gcal-schedule-day', isToday && 'is-today')} role="listitem">
            <div className="gcal-schedule-date">
              <span className={cx('gcal-day-num', isToday && 'is-today')}>{d.getDate()}</span>
              <span className="gcal-schedule-meta">
                {monthShort}, {weekdayShort}
              </span>
            </div>

            <div className="gcal-schedule-events">
              {items.map(ev => {
                const accent = ev.color || CALENDAR_CATEGORY_META[ev.category]?.color || '#d4ff3a';
                const done = ev.executionStatus === 'completed';
                const isConflict = conflictingIds.has(ev.id);
                const isSyncConflict = ev.syncStatus === 'conflict' && Boolean(ev.syncConflict);
                const linkedLabel = (ev.linkedProjectId && projectMap.get(ev.linkedProjectId))
                  || (ev.linkedGoalId && goalMap.get(ev.linkedGoalId))
                  || '';

                return (
                  <div
                    key={`${dateKey}-${ev.id}`}
                    className={cx(
                      'gcal-schedule-row',
                      done && 'is-completed',
                      isConflict && 'is-conflict',
                      isSyncConflict && 'is-sync-conflict',
                    )}
                  >
                    <button
                      type="button"
                      className={cx('gcal-schedule-check', done && 'is-done')}
                      aria-label={done ? l('Mark as planned', 'Tandai direncanakan') : l('Mark completed', 'Tandai selesai')}
                      onClick={() => onToggleComplete(ev, done ? 'planned' : 'completed')}
                    >
                      {done && <Check size={11} strokeWidth={2.6} />}
                    </button>

                    <span className="gcal-schedule-time">
                      {ev.allDay
                        ? l('All day', 'Seharian')
                        : `${formatTimeShort(ev.startTime, ev.timeZone, locale)} – ${formatTimeShort(ev.endTime, ev.timeZone, locale)}`}
                    </span>

                    <span
                      className="gcal-schedule-dot"
                      style={{ backgroundColor: accent }}
                      aria-hidden="true"
                    />

                    <button
                      type="button"
                      className="gcal-schedule-title-btn"
                      onClick={() => onSelectEvent(ev)}
                    >
                      <span className="gcal-schedule-title">{ev.title}</span>
                      {(linkedLabel || ev.source === 'google' || isSyncConflict || isConflict) && (
                        <span className="gcal-schedule-sub">
                          {[
                            linkedLabel,
                            ev.source === 'google' ? 'Google' : '',
                            isSyncConflict ? l('Sync conflict', 'Konflik sinkron') : isConflict ? l('Overlap', 'Bentrok') : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
