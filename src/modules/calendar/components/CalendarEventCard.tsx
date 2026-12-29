import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { cx } from '../../../components/ui';
import {
  CALENDAR_CATEGORY_META,
  type CalendarEvent,
} from '../types';
import { formatDurationLabel, formatTimeShort } from '../utils/timeUtils';
import type { AnchorRect } from './EventPopovers';

interface CalendarEventCardProps {
  event: CalendarEvent;
  goalTitle?: string;
  projectTitle?: string;
  hasScheduleConflict?: boolean;
  locale: string;
  compact?: boolean;
  draggable?: boolean;
  resizable?: boolean;
  onDragStart?: (event: CalendarEvent) => void;
  onResizeStart?: (event: CalendarEvent, e: ReactPointerEvent<HTMLDivElement>) => void;
  onClick: (event: CalendarEvent, anchor?: AnchorRect) => void;
}

export function CalendarEventCard({
  event,
  goalTitle,
  projectTitle,
  hasScheduleConflict = false,
  locale,
  compact = false,
  draggable = false,
  resizable = false,
  onDragStart,
  onResizeStart,
  onClick,
}: CalendarEventCardProps) {
  const accent = event.color || CALENDAR_CATEGORY_META[event.category]?.color || '#d4ff3a';
  const hasSyncConflict = event.syncStatus === 'conflict' && Boolean(event.syncConflict);
  const style = { '--ev-accent': accent } as CSSProperties;
  const linkLabel = projectTitle || goalTitle || '';
  const canDrag = draggable && !event.allDay && !event.isVirtualInstance;
  const canResize = resizable && !event.allDay && !event.isVirtualInstance && Boolean(onResizeStart);

  const timeRange = event.allDay
    ? 'All day'
    : `${formatTimeShort(event.startTime, event.timeZone, locale)}–${formatTimeShort(event.endTime, event.timeZone, locale)}`;

  const statusNote = hasSyncConflict
    ? 'Sync conflict'
    : hasScheduleConflict
      ? 'Overlap'
      : event.executionStatus === 'completed'
        ? 'Done'
        : event.executionStatus === 'in_progress'
          ? 'Active'
          : '';

  const subParts = compact
    ? [statusNote, event.source === 'google' ? 'Google' : ''].filter(Boolean)
    : [timeRange, linkLabel, event.source === 'google' ? 'Google' : '', statusNote].filter(Boolean);

  return (
    <div
      className={cx('gcal-event-shell', canResize && 'is-resizable')}
      style={style}
    >
      <button
        type="button"
        className={cx(
          'cal-event-card gcal-event-card',
          event.executionStatus === 'completed' && 'is-completed',
          hasScheduleConflict && 'is-conflict',
          hasSyncConflict && 'is-sync-conflict',
          compact && 'is-compact',
        )}
        draggable={canDrag}
        onDragStart={e => {
          if (!onDragStart) return;
          e.dataTransfer.setData('text/plain', event.id);
          e.dataTransfer.effectAllowed = 'move';
          onDragStart(event);
        }}
        onClick={e => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          onClick(event, { x: rect.right, y: rect.top });
        }}
        title={`${event.title}${event.allDay ? '' : ` · ${timeRange} (${formatDurationLabel(event.startTime, event.endTime)})`}`}
      >
        <span className="gcal-event-row">
          <span className="cal-event-title">
            {event.title}
          </span>
          {compact && !event.allDay && (
            <span className="gcal-event-inline-time">
              {formatTimeShort(event.startTime, event.timeZone, locale)}
            </span>
          )}
        </span>

        {subParts.length > 0 && (
          <span className="cal-event-meta">
            {subParts.join(' · ')}
          </span>
        )}
      </button>

      {canResize && (
        <div
          className="gcal-resize-handle"
          role="presentation"
          onPointerDown={e => {
            e.stopPropagation();
            e.preventDefault();
            onResizeStart?.(event, e);
          }}
        />
      )}
    </div>
  );
}
