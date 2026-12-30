import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { cx } from '../../../components/ui';
import type { Goal, Project } from '../../../types';
import { CALENDAR_CATEGORY_META, type CalendarEvent } from '../types';
import {
  buildLocalDateTimeIso,
  eventOverlapsDate,
  getMinutesSinceMidnight,
  getUserTimeZone,
  layoutDayEvents,
  pad2,
  parseDateKey,
} from '../utils/timeUtils';
import { CalendarEventCard } from './CalendarEventCard';
import type { AnchorRect } from './EventPopovers';

const START_HOUR = 0;
const END_HOUR = 24;
const HOURS = Array.from({ length: END_HOUR - START_HOUR }, (_, i) => START_HOUR + i);
const HOUR_HEIGHT_PX = 48;
const SNAP_MINUTES = 15;

function getGmtOffsetLabel(): string {
  try {
    const offsetMin = -new Date().getTimezoneOffset();
    const sign = offsetMin >= 0 ? '+' : '-';
    const abs = Math.abs(offsetMin);
    const h = Math.floor(abs / 60);
    const m = abs % 60;
    return m ? `GMT${sign}${h}:${pad2(m)}` : `GMT${sign}${h}`;
  } catch {
    return 'UTC';
  }
}

function snapMinutes(raw: number): number {
  return Math.max(0, Math.min(24 * 60 - SNAP_MINUTES, Math.round(raw / SNAP_MINUTES) * SNAP_MINUTES));
}

function formatMinutes(total: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, total));
  const h = Math.floor(clamped / 60) % 24;
  const m = clamped % 60;
  return `${pad2(h)}:${pad2(m)}`;
}

interface DragCreateState {
  startMin: number;
  endMin: number;
  pointerX: number;
  pointerY: number;
}

interface ResizeState {
  event: CalendarEvent;
  origStartMin: number;
  currentEndMin: number;
  colTop: number;
}

interface CalendarDayViewProps {
  activeDateKey: string;
  todayKey: string;
  events: CalendarEvent[];
  conflictingIds: Set<string>;
  goals: Goal[];
  projects: Project[];
  locale: string;
  onSelectEvent: (event: CalendarEvent, anchor?: AnchorRect) => void;
  onCreateAt: (startIso: string, endIso: string, anchor?: AnchorRect) => void;
  onRescheduleEvent?: (event: CalendarEvent, newStartIso: string, newEndIso: string) => void;
}

export function CalendarDayView({
  activeDateKey,
  todayKey,
  events,
  conflictingIds,
  goals,
  projects,
  locale,
  onSelectEvent,
  onCreateAt,
  onRescheduleEvent,
}: CalendarDayViewProps) {
  const [nowMinutes, setNowMinutes] = useState(() => getMinutesSinceMidnight(new Date().toISOString()));
  const [dragCreate, setDragCreate] = useState<DragCreateState | null>(null);
  const [resizing, setResizing] = useState<ResizeState | null>(null);
  const [draggingEvent, setDraggingEvent] = useState<CalendarEvent | null>(null);
  const [dropPreviewMin, setDropPreviewMin] = useState<number | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const colRef = useRef<HTMLDivElement>(null);
  const skipClickRef = useRef(false);
  const tz = getUserTimeZone();
  const gmtLabel = getGmtOffsetLabel();
  const goalMap = new Map(goals.map(g => [g.id, g.title]));
  const projectMap = new Map(projects.map(p => [p.id, p.title]));

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMinutes(getMinutesSinceMidnight(new Date().toISOString()));
    }, 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Auto-scroll to ~07:00 or 2h before current time on mount
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const focusHour = activeDateKey === todayKey
      ? Math.max(0, Math.floor(nowMinutes / 60) - 2)
      : 7;
    el.scrollTop = focusHour * HOUR_HEIGHT_PX;
  }, [activeDateKey]);

  // Global pointer handlers for drag-to-resize
  useEffect(() => {
    if (!resizing) return;
    const onMove = (e: PointerEvent) => {
      const relY = e.clientY - resizing.colTop;
      const rawMin = (relY / HOUR_HEIGHT_PX) * 60;
      const snapped = Math.min(24 * 60, Math.max(resizing.origStartMin + 15, Math.round(rawMin / SNAP_MINUTES) * SNAP_MINUTES));
      setResizing(prev => (prev ? { ...prev, currentEndMin: snapped } : null));
    };
    const onUp = () => {
      const newEndMin = resizing.currentEndMin;
      const h = newEndMin >= 24 * 60 ? 23 : Math.floor(newEndMin / 60);
      const m = newEndMin >= 24 * 60 ? 59 : newEndMin % 60;
      const newEndIso = buildLocalDateTimeIso(activeDateKey, h, m);
      onRescheduleEvent?.(resizing.event, resizing.event.startTime, newEndIso);
      setResizing(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [activeDateKey, onRescheduleEvent, resizing]);

  const allDayEvents = events.filter(e => e.allDay && eventOverlapsDate(e, activeDateKey, tz));
  const positioned = layoutDayEvents(events, activeDateKey, tz, START_HOUR, END_HOUR);
  const showNowLine = activeDateKey === todayKey;
  const nowTopPx = (nowMinutes / 60) * HOUR_HEIGHT_PX;

  const d = parseDateKey(activeDateKey);
  const weekdayLabel = d.toLocaleDateString(locale, { weekday: 'short' });
  const dayNum = d.getDate();
  const isToday = activeDateKey === todayKey;

  const handleColPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') {
      skipClickRef.current = false;
      return;
    }
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('.gcal-event-shell')) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relY = Math.max(0, Math.min(rect.height - 15, e.clientY - rect.top));
    const startMin = snapMinutes((relY / HOUR_HEIGHT_PX) * 60);
    let currentEndMin = startMin + 60;
    setDragCreate({ startMin, endMin: currentEndMin, pointerX: e.clientX, pointerY: e.clientY });

    const onMove = (ev: PointerEvent) => {
      const y = Math.max(0, Math.min(rect.height, ev.clientY - rect.top));
      const curMin = Math.min(24 * 60, Math.round(((y / HOUR_HEIGHT_PX) * 60) / SNAP_MINUTES) * SNAP_MINUTES);
      currentEndMin = curMin;
      setDragCreate(prev => (prev ? { ...prev, endMin: curMin, pointerX: ev.clientX, pointerY: ev.clientY } : null));
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      skipClickRef.current = true;
      window.setTimeout(() => { skipClickRef.current = false; }, 0);
      setDragCreate(null);
      const lo = Math.min(startMin, currentEndMin);
      const hi = Math.max(startMin, currentEndMin);
      const finalEnd = hi - lo >= 15 ? hi : Math.min(24 * 60, lo + 60);
      const startIso = buildLocalDateTimeIso(activeDateKey, Math.floor(lo / 60), lo % 60);
      const endIso = finalEnd >= 24 * 60
        ? buildLocalDateTimeIso(activeDateKey, 23, 59)
        : buildLocalDateTimeIso(activeDateKey, Math.floor(finalEnd / 60), finalEnd % 60);
      onCreateAt(startIso, endIso, { x: ev.clientX, y: ev.clientY });
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div className="gcal-grid-surface">
      {/* Sticky Day Header + All-Day Row */}
      <div className="gcal-day-header-wrap">
        <div className="gcal-tz-corner">{gmtLabel}</div>
        <div className="gcal-day-head-cell">
          <span className={cx('gcal-head-weekday', isToday && 'is-today')}>{weekdayLabel}</span>
          <span className={cx('gcal-day-num is-lg', isToday && 'is-today')}>{dayNum}</span>
        </div>
      </div>

      {allDayEvents.length > 0 && (
        <div className="gcal-allday-grid is-day">
          <div className="gcal-allday-label">All day</div>
          <div className="gcal-allday-lane">
            {allDayEvents.map(ev => {
              const accent = ev.color || CALENDAR_CATEGORY_META[ev.category]?.color || '#5c8cff';
              return (
                <button
                  key={ev.id}
                  type="button"
                  className="gcal-allday-bar"
                  style={{ '--ev-accent': accent } as CSSProperties}
                  onClick={e => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    onSelectEvent(ev, { x: rect.right, y: rect.top });
                  }}
                >
                  {ev.title}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="cal-timegrid-scroll" ref={scrollRef}>
        <div className="cal-daygrid" style={{ height: HOURS.length * HOUR_HEIGHT_PX }}>
          <div className="cal-hour-gutter">
            {HOURS.map((hour, idx) => (
              <span
                key={hour}
                className="cal-hour-label"
                style={{ top: idx === 0 ? 10 : idx * HOUR_HEIGHT_PX }}
              >
                {idx === 0 ? '' : `${pad2(hour)}:00`}
              </span>
            ))}
          </div>

          <div
            ref={colRef}
            className={cx('cal-day-column', dropPreviewMin !== null && 'is-drop-target')}
            style={{ height: HOURS.length * HOUR_HEIGHT_PX }}
            onPointerDown={handleColPointerDown}
            onDragOver={e => {
              if (!draggingEvent || !onRescheduleEvent) return;
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              const relY = Math.max(0, Math.min(rect.height - 15, e.clientY - rect.top));
              setDropPreviewMin(snapMinutes((relY / HOUR_HEIGHT_PX) * 60));
            }}
            onDragLeave={() => setDropPreviewMin(null)}
            onDrop={e => {
              e.preventDefault();
              const evId = e.dataTransfer.getData('text/plain');
              const targetEv = draggingEvent ?? events.find(ev => ev.id === evId);
              setDraggingEvent(null);
              setDropPreviewMin(null);
              if (!targetEv || targetEv.allDay || !onRescheduleEvent) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const relY = Math.max(0, Math.min(rect.height - 15, e.clientY - rect.top));
              const startMin = snapMinutes((relY / HOUR_HEIGHT_PX) * 60);
              const durationMs = Math.max(15 * 60_000, new Date(targetEv.endTime).getTime() - new Date(targetEv.startTime).getTime());
              const newStart = buildLocalDateTimeIso(activeDateKey, Math.floor(startMin / 60), startMin % 60);
              const newEnd = new Date(new Date(newStart).getTime() + durationMs).toISOString();
              onRescheduleEvent(targetEv, newStart, newEnd);
            }}
          >
            {HOURS.map(hour => (
              <div
                key={hour}
                className="cal-hour-slot"
                role="button"
                tabIndex={0}
                aria-label={`Add block at ${pad2(hour)}:00`}
                onClick={e => {
                  if (skipClickRef.current) return;
                  const start = buildLocalDateTimeIso(activeDateKey, hour, 0);
                  const end = buildLocalDateTimeIso(activeDateKey, Math.min(23, hour + 1), hour === 23 ? 59 : 0);
                  onCreateAt(start, end, { x: e.clientX, y: e.clientY });
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    const start = buildLocalDateTimeIso(activeDateKey, hour, 0);
                    const end = buildLocalDateTimeIso(activeDateKey, Math.min(23, hour + 1), hour === 23 ? 59 : 0);
                    onCreateAt(start, end);
                  }
                }}
              />
            ))}

            {dropPreviewMin !== null && (
              <div
                className="gcal-drop-indicator"
                style={{ top: (dropPreviewMin / 60) * HOUR_HEIGHT_PX }}
              >
                <span>{formatMinutes(dropPreviewMin)}</span>
              </div>
            )}

            {dragCreate && (() => {
              const lo = Math.min(dragCreate.startMin, dragCreate.endMin);
              const hi = Math.max(dragCreate.startMin, dragCreate.endMin);
              const displayHi = hi - lo >= 15 ? hi : Math.min(24 * 60, lo + 60);
              return (
                <div
                  className="gcal-drag-preview"
                  style={{
                    top: (lo / 60) * HOUR_HEIGHT_PX,
                    height: Math.max(20, ((displayHi - lo) / 60) * HOUR_HEIGHT_PX),
                  }}
                >
                  <strong>(No title)</strong>
                  <span>{formatMinutes(lo)} – {formatMinutes(displayHi)}</span>
                </div>
              );
            })()}

            {showNowLine && (
              <div className="cal-now-line" style={{ top: nowTopPx }} aria-hidden="true" />
            )}

            {positioned.map(pos => {
              const widthPct = 100 / pos.totalColumns;
              const leftPct = pos.column * widthPct;
              const isBeingResized = resizing?.event.id === pos.event.id;
              const heightPct = isBeingResized
                ? Math.max(1.2, ((resizing.currentEndMin - pos.startMinutes) / (24 * 60)) * 100)
                : pos.heightPct;
              return (
                <div
                  key={pos.event.id}
                  className="cal-event-pos"
                  style={{
                    top: `${pos.topPct}%`,
                    height: `${heightPct}%`,
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                  }}
                >
                  <CalendarEventCard
                    event={pos.event}
                    goalTitle={pos.event.linkedGoalId ? goalMap.get(pos.event.linkedGoalId) : undefined}
                    projectTitle={pos.event.linkedProjectId ? projectMap.get(pos.event.linkedProjectId) : undefined}
                    hasScheduleConflict={conflictingIds.has(pos.event.id)}
                    locale={locale}
                    compact={pos.endMinutes - pos.startMinutes <= 35}
                    draggable={Boolean(onRescheduleEvent)}
                    resizable={Boolean(onRescheduleEvent)}
                    onDragStart={setDraggingEvent}
                    onResizeStart={(ev) => {
                      const colTop = colRef.current?.getBoundingClientRect().top ?? 0;
                      setResizing({
                        event: ev,
                        origStartMin: pos.startMinutes,
                        currentEndMin: pos.endMinutes,
                        colTop,
                      });
                    }}
                    onClick={onSelectEvent}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
