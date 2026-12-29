import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  ExternalLink,
  MapPin,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { cx } from '../../../components/ui';
import { useLanguage } from '../../../context/LanguageContext';
import type { Goal, Habit, Project } from '../../../types';
import {
  CALENDAR_CATEGORY_META,
  EXECUTION_STATUS_META,
  type CalendarCategory,
  type CalendarEvent,
  type ExecutionStatus,
} from '../types';
import { formatDurationLabel, formatTimeShort, parseDateKey } from '../utils/timeUtils';

export interface AnchorRect {
  x: number;
  y: number;
}

function computePopoverStyle(anchor: AnchorRect | null, width = 340, height = 300) {
  if (!anchor || typeof window === 'undefined') {
    return { left: '50%', top: '18%', transform: 'translateX(-50%)' };
  }
  const margin = 14;
  let left = anchor.x + 12;
  if (left + width > window.innerWidth - margin) {
    left = Math.max(margin, anchor.x - width - 12);
  }
  let top = anchor.y - 24;
  if (top + height > window.innerHeight - margin) {
    top = Math.max(margin, window.innerHeight - height - margin);
  }
  if (top < margin) top = margin;
  return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
}

interface QuickCreatePopoverProps {
  anchor: AnchorRect | null;
  startIso: string;
  endIso: string;
  allDay?: boolean;
  locale: string;
  googleConnected: boolean;
  onQuickSave: (draft: {
    title: string;
    category: CalendarCategory;
    startTime: string;
    endTime: string;
    allDay: boolean;
    syncToGoogle: boolean;
  }) => Promise<void>;
  onMoreOptions: (draft: {
    title: string;
    category: CalendarCategory;
    startTime: string;
    endTime: string;
    allDay: boolean;
  }) => void;
  onClose: () => void;
}

const QUICK_CATEGORIES: CalendarCategory[] = [
  'deep_work',
  'meeting',
  'task',
  'habit',
  'review',
  'personal',
  'break',
];

export function QuickCreatePopover({
  anchor,
  startIso,
  endIso,
  allDay = false,
  locale,
  googleConnected,
  onQuickSave,
  onMoreOptions,
  onClose,
}: QuickCreatePopoverProps) {
  const { language, l } = useLanguage();
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<CalendarCategory>('deep_work');
  const [syncToGoogle, setSyncToGoogle] = useState(googleConnected);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const startDate = new Date(startIso);
  const dateLabel = startDate.toLocaleDateString(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const timeLabel = allDay
    ? l('All day', 'Seharian')
    : `${formatTimeShort(startIso, undefined, locale)} – ${formatTimeShort(endIso, undefined, locale)} · ${formatDurationLabel(startIso, endIso)}`;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      inputRef.current?.focus();
      return;
    }
    setSaving(true);
    try {
      await onQuickSave({
        title: trimmed,
        category,
        startTime: startIso,
        endTime: endIso,
        allDay,
        syncToGoogle: syncToGoogle && googleConnected,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="gcal-popover-backdrop" onMouseDown={onClose}>
      <form
        className="gcal-popover"
        style={computePopoverStyle(anchor, 360, 290)}
        role="dialog"
        aria-label={l('Quick add event', 'Tambah acara cepat')}
        onMouseDown={e => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="gcal-popover-head">
          <span className="gcal-popover-kicker">{l('New time block', 'Blok waktu baru')}</span>
          <button type="button" className="gcal-icon-btn" aria-label={l('Close', 'Tutup')} onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <input
          ref={inputRef}
          type="text"
          className="gcal-quick-title"
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder={l('Add title', 'Tambah judul')}
          aria-label={l('Event title', 'Judul acara')}
        />

        <div className="gcal-popover-meta-row">
          <Clock size={14} className="gcal-popover-icon" />
          <div>
            <div className="gcal-popover-main-text">{dateLabel}</div>
            <div className="gcal-popover-sub-text">{timeLabel}</div>
          </div>
        </div>

        <div className="gcal-swatch-picker" role="group" aria-label={l('Category', 'Kategori')}>
          {QUICK_CATEGORIES.map(cat => {
            const meta = CALENDAR_CATEGORY_META[cat];
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                className={cx('gcal-swatch-btn', active && 'is-active')}
                style={{ '--swatch': meta.color } as React.CSSProperties}
                title={language === 'id' ? meta.labelId : meta.labelEn}
                aria-label={language === 'id' ? meta.labelId : meta.labelEn}
                aria-pressed={active}
                onClick={() => setCategory(cat)}
              >
                <span style={{ backgroundColor: meta.color }} />
              </button>
            );
          })}
          <span className="gcal-swatch-current">
            {language === 'id' ? CALENDAR_CATEGORY_META[category].labelId : CALENDAR_CATEGORY_META[category].labelEn}
          </span>
        </div>

        {googleConnected && (
          <label className="gcal-inline-check">
            <input
              type="checkbox"
              checked={syncToGoogle}
              onChange={e => setSyncToGoogle(e.target.checked)}
            />
            <span>{l('Sync to Google Calendar', 'Sinkron ke Google Calendar')}</span>
          </label>
        )}

        <div className="gcal-popover-foot">
          <button
            type="button"
            className="cal-btn"
            onClick={() => onMoreOptions({ title, category, startTime: startIso, endTime: endIso, allDay })}
          >
            {l('More options', 'Opsi lainnya')}
          </button>
          <button type="submit" className="cal-btn is-primary" disabled={saving}>
            {saving ? l('Saving…', 'Menyimpan…') : l('Save', 'Simpan')}
          </button>
        </div>
      </form>
    </div>
  );
}

interface EventDetailPopoverProps {
  event: CalendarEvent;
  anchor: AnchorRect | null;
  goals: Goal[];
  projects: Project[];
  habits: Habit[];
  locale: string;
  hasScheduleConflict: boolean;
  onEdit: (event: CalendarEvent) => void;
  onDelete: (eventId: string, deleteFromGoogle: boolean) => Promise<void>;
  onChangeStatus: (eventId: string, status: ExecutionStatus) => Promise<void>;
  onOpenConflict: (event: CalendarEvent) => void;
  onClose: () => void;
}

export function EventDetailPopover({
  event,
  anchor,
  goals,
  projects,
  habits,
  locale,
  hasScheduleConflict,
  onEdit,
  onDelete,
  onChangeStatus,
  onOpenConflict,
  onClose,
}: EventDetailPopoverProps) {
  const { language, l } = useLanguage();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const accent = event.color || CALENDAR_CATEGORY_META[event.category]?.color || '#d4ff3a';
  const goalTitle = event.linkedGoalId ? goals.find(g => g.id === event.linkedGoalId)?.title : null;
  const projectTitle = event.linkedProjectId ? projects.find(p => p.id === event.linkedProjectId)?.title : null;
  const habitName = event.linkedHabitId ? habits.find(h => h.id === event.linkedHabitId)?.name : null;
  const isGoogle = Boolean(event.googleEventId);
  const hasSyncConflict = event.syncStatus === 'conflict' && Boolean(event.syncConflict);
  const baseId = event.isVirtualInstance && event.recurringEventId ? event.recurringEventId : event.id;

  const dateLine = new Date(event.startTime).toLocaleDateString(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const timeLine = event.allDay
    ? l('All day', 'Seharian')
    : `${formatTimeShort(event.startTime, event.timeZone, locale)} – ${formatTimeShort(event.endTime, event.timeZone, locale)} (${formatDurationLabel(event.startTime, event.endTime)})`;

  const runDelete = async (fromGoogle: boolean) => {
    setBusy(true);
    try {
      await onDelete(baseId, fromGoogle);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="gcal-popover-backdrop" onMouseDown={onClose}>
      <div
        className="gcal-popover"
        style={computePopoverStyle(anchor, 360, 340)}
        role="dialog"
        aria-label={event.title}
        onMouseDown={e => e.stopPropagation()}
      >
        <div className="gcal-popover-toolbar">
          <button
            type="button"
            className="gcal-icon-btn"
            aria-label={l('Edit event', 'Ubah acara')}
            onClick={() => onEdit(event)}
          >
            <Pencil size={15} />
          </button>
          <button
            type="button"
            className="gcal-icon-btn"
            aria-label={l('Delete event', 'Hapus acara')}
            onClick={() => {
              if (isGoogle) setConfirmDelete(true);
              else void runDelete(false);
            }}
          >
            <Trash2 size={15} />
          </button>
          {event.googleHtmlLink && (
            <a
              href={event.googleHtmlLink}
              target="_blank"
              rel="noreferrer"
              className="gcal-icon-btn"
              aria-label={l('Open in Google Calendar', 'Buka di Google Calendar')}
              title={l('Open in Google Calendar', 'Buka di Google Calendar')}
            >
              <ExternalLink size={15} />
            </a>
          )}
          <button type="button" className="gcal-icon-btn" aria-label={l('Close', 'Tutup')} onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="gcal-detail-title-row">
          <span className="gcal-detail-dot" style={{ backgroundColor: accent }} aria-hidden="true" />
          <div>
            <h3 className="gcal-detail-title">{event.title}</h3>
            <div className="gcal-popover-sub-text">
              {dateLine} · {timeLine}
            </div>
          </div>
        </div>

        {(hasSyncConflict || hasScheduleConflict) && (
          <div className={cx('gcal-detail-alert', hasSyncConflict ? 'is-coral' : 'is-amber')}>
            <AlertTriangle size={14} />
            <span>
              {hasSyncConflict
                ? l('Concurrent edit conflict with Google Calendar.', 'Konflik perubahan bersamaan dengan Google Calendar.')
                : l('Overlaps with another scheduled block.', 'Bentrok dengan blok jadwal lain.')}
            </span>
            {hasSyncConflict && (
              <button type="button" className="cal-btn" onClick={() => onOpenConflict(event)}>
                {l('Review', 'Tinjau')}
              </button>
            )}
          </div>
        )}

        {event.location && (
          <div className="gcal-popover-meta-row">
            <MapPin size={14} className="gcal-popover-icon" />
            <span className="gcal-popover-main-text">{event.location}</span>
          </div>
        )}

        {event.description && (
          <p className="gcal-detail-desc">{event.description}</p>
        )}

        <div className="gcal-detail-meta">
          <span>{language === 'id' ? CALENDAR_CATEGORY_META[event.category].labelId : CALENDAR_CATEGORY_META[event.category].labelEn}</span>
          <span>·</span>
          <span>{event.source === 'google' ? 'Google Calendar' : 'InPursuit'}</span>
          {goalTitle && (
            <>
              <span>·</span>
              <span>{goalTitle}</span>
            </>
          )}
          {projectTitle && (
            <>
              <span>·</span>
              <span>{projectTitle}</span>
            </>
          )}
          {habitName && (
            <>
              <span>·</span>
              <span>{habitName}</span>
            </>
          )}
        </div>

        <div className="gcal-status-strip" role="group" aria-label={l('Execution status', 'Status eksekusi')}>
          {(['planned', 'in_progress', 'completed', 'skipped'] as ExecutionStatus[]).map(st => {
            const active = event.executionStatus === st;
            return (
              <button
                key={st}
                type="button"
                className={cx('gcal-status-btn', active && 'is-active')}
                disabled={busy}
                onClick={() => void onChangeStatus(baseId, st)}
              >
                {active && <Check size={12} />}
                <span>{language === 'id' ? EXECUTION_STATUS_META[st].labelId : EXECUTION_STATUS_META[st].labelEn}</span>
              </button>
            );
          })}
        </div>

        {confirmDelete && (
          <div className="cal-confirm-box" role="alert">
            <span>
              {l(
                'This event is linked to Google Calendar. Choose where to remove it:',
                'Acara ini terhubung ke Google Calendar. Pilih tempat menghapus:',
              )}
            </span>
            <div className="cal-setup-actions">
              <button
                type="button"
                className="cal-btn"
                disabled={busy}
                onClick={() => void runDelete(false)}
              >
                {l('InPursuit only', 'Hanya InPursuit')}
              </button>
              <button
                type="button"
                className="cal-btn is-danger"
                disabled={busy}
                onClick={() => void runDelete(true)}
              >
                {l('Delete from Google', 'Hapus dari Google')}
              </button>
              <button type="button" className="cal-btn" onClick={() => setConfirmDelete(false)}>
                {l('Cancel', 'Batal')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface MonthDayPopoverProps {
  dateKey: string;
  anchor: AnchorRect | null;
  events: CalendarEvent[];
  locale: string;
  onSelectEvent: (event: CalendarEvent, anchor: AnchorRect) => void;
  onCreateOnDate: (dateKey: string) => void;
  onClose: () => void;
}

export function MonthDayPopover({
  dateKey,
  anchor,
  events,
  locale,
  onSelectEvent,
  onCreateOnDate,
  onClose,
}: MonthDayPopoverProps) {
  const { l } = useLanguage();
  const d = parseDateKey(dateKey);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="gcal-popover-backdrop" onMouseDown={onClose}>
      <div
        className="gcal-popover gcal-day-overflow-popover"
        style={computePopoverStyle(anchor, 280, 320)}
        role="dialog"
        aria-label={dateKey}
        onMouseDown={e => e.stopPropagation()}
      >
        <div className="gcal-popover-head">
          <div>
            <div className="gcal-popover-kicker">
              {d.toLocaleDateString(locale, { weekday: 'short' })}
            </div>
            <div className="gcal-overflow-num">{d.getDate()}</div>
          </div>
          <button type="button" className="gcal-icon-btn" aria-label={l('Close', 'Tutup')} onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="gcal-overflow-list">
          {events.map(ev => {
            const accent = ev.color || CALENDAR_CATEGORY_META[ev.category]?.color || '#d4ff3a';
            return (
              <button
                key={ev.id}
                type="button"
                className={cx('gcal-month-bar', ev.executionStatus === 'completed' && 'is-completed')}
                style={{ '--ev-accent': accent } as React.CSSProperties}
                onClick={e => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  onSelectEvent(ev, { x: rect.left, y: rect.top });
                }}
              >
                <span className="gcal-month-dot" style={{ backgroundColor: accent }} />
                {!ev.allDay && (
                  <span className="gcal-month-time">
                    {formatTimeShort(ev.startTime, ev.timeZone, locale)}
                  </span>
                )}
                <span className="gcal-month-bar-title">{ev.title}</span>
              </button>
            );
          })}
        </div>

        <div className="gcal-popover-foot">
          <button type="button" className="cal-btn" onClick={() => onCreateOnDate(dateKey)}>
            {l('Add event', 'Tambah acara')}
          </button>
        </div>
      </div>
    </div>
  );
}
