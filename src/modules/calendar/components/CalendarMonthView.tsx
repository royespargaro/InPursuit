import type { CSSProperties } from 'react';
import { cx } from '../../../components/ui';
import { CALENDAR_CATEGORY_META, type CalendarEvent } from '../types';
import { eventOverlapsDate, formatTimeShort, getUserTimeZone, parseDateKey } from '../utils/timeUtils';
import type { AnchorRect } from './EventPopovers';

interface CalendarMonthViewProps {
  monthGridKeys: string[];
  activeDateKey: string;
  todayKey: string;
  events: CalendarEvent[];
  conflictingIds: Set<string>;
  locale: string;
  onSelectDay: (dateKey: string) => void;
  onCreateOnDate?: (dateKey: string, anchor?: AnchorRect) => void;
  onSelectEvent: (event: CalendarEvent, anchor?: AnchorRect) => void;
  onOpenDayOverflow?: (dateKey: string, dayEvents: CalendarEvent[], anchor: AnchorRect) => void;
}

const MAX_VISIBLE = 3;

export function CalendarMonthView({
  monthGridKeys,
  activeDateKey,
  todayKey,
  events,
  conflictingIds,
  locale,
  onSelectDay,
  onCreateOnDate,
  onSelectEvent,
  onOpenDayOverflow,
}: CalendarMonthViewProps) {
  const activeMonth = activeDateKey.slice(0, 7);
  const tz = getUserTimeZone();
  const weekdays = monthGridKeys.slice(0, 7).map(k =>
    parseDateKey(k).toLocaleDateString(locale, { weekday: 'short' }),
  );

  return (
    <div className="gcal-grid-surface gcal-month-wrap">
      <div className="cal-month-weekdays">
        {weekdays.map(w => (
          <div key={w}>{w}</div>
        ))}
      </div>

      <div className="cal-month-grid">
        {monthGridKeys.map(dateKey => {
          const dayEvents = events
            .filter(ev => eventOverlapsDate(ev, dateKey, tz))
            .sort((a, b) => {
              if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
              return a.startTime.localeCompare(b.startTime);
            });
          const isOutside = dateKey.slice(0, 7) !== activeMonth;
          const isToday = dateKey === todayKey;
          const dayNum = Number(dateKey.slice(8, 10));
          const displayLabel = dayNum === 1
            ? `${dayNum} ${parseDateKey(dateKey).toLocaleDateString(locale, { month: 'short' })}`
            : String(dayNum);

          return (
            <div
              key={dateKey}
              className={cx('cal-month-cell', isOutside && 'is-outside', isToday && 'is-today')}
              role="button"
              tabIndex={0}
              onClick={e => {
                if (onCreateOnDate) {
                  onCreateOnDate(dateKey, { x: e.clientX, y: e.clientY });
                } else {
                  onSelectDay(dateKey);
                }
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectDay(dateKey);
                }
              }}
            >
              <div className="cal-month-date">
                <button
                  type="button"
                  className={cx('gcal-month-num-btn', isToday && 'is-today')}
                  aria-label={parseDateKey(dateKey).toLocaleDateString(locale, {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                  })}
                  onClick={e => {
                    e.stopPropagation();
                    onSelectDay(dateKey);
                  }}
                >
                  {displayLabel}
                </button>
              </div>

              {dayEvents.slice(0, MAX_VISIBLE).map(ev => {
                const accent = ev.color || CALENDAR_CATEGORY_META[ev.category]?.color || '#d4ff3a';
                const isConflict = conflictingIds.has(ev.id);
                return (
                  <button
                    key={ev.id}
                    type="button"
                    className={cx(
                      'gcal-month-bar',
                      ev.allDay && 'is-allday',
                      ev.executionStatus === 'completed' && 'is-completed',
                      isConflict && 'is-conflict',
                    )}
                    style={{ '--ev-accent': accent } as CSSProperties}
                    onClick={e => {
                      e.stopPropagation();
                      const rect = e.currentTarget.getBoundingClientRect();
                      onSelectEvent(ev, { x: rect.right, y: rect.top });
                    }}
                  >
                    {!ev.allDay && (
                      <span className="gcal-month-dot" style={{ backgroundColor: accent }} aria-hidden="true" />
                    )}
                    {!ev.allDay && (
                      <span className="gcal-month-time">
                        {formatTimeShort(ev.startTime, ev.timeZone, locale)}
                      </span>
                    )}
                    <span className="gcal-month-bar-title">{ev.title}</span>
                  </button>
                );
              })}

              {dayEvents.length > MAX_VISIBLE && (
                <button
                  type="button"
                  className="cal-month-more gcal-month-more-btn"
                  onClick={e => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (onOpenDayOverflow) {
                      onOpenDayOverflow(dateKey, dayEvents, { x: rect.left, y: rect.top });
                    } else {
                      onSelectDay(dateKey);
                    }
                  }}
                >
                  {dayEvents.length - MAX_VISIBLE} more
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
