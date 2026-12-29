import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { cx } from '../../../components/ui';
import { useLanguage } from '../../../context/LanguageContext';
import type { Goal } from '../../../types';
import {
  CALENDAR_CATEGORY_META,
  type CalendarCategory,
  type CalendarConnectionPublic,
  type CalendarEvent,
  type CalendarFilterState,
  type CalendarSource,
} from '../types';
import {
  eventOverlapsDate,
  getMonthGridDateKeys,
  getUserTimeZone,
  parseDateKey,
  shiftDateKeyMonths,
} from '../utils/timeUtils';

interface MiniCalendarSidebarProps {
  activeDateKey: string;
  todayKey: string;
  events: CalendarEvent[];
  connection: CalendarConnectionPublic;
  filters: CalendarFilterState;
  goals: Goal[];
  hiddenCalendarIds: Set<string>;
  plannedHours: string;
  executedHours: string;
  executionRatePct: number;
  conflictCount: number;
  onSelectDate: (dateKey: string) => void;
  onCreateNew: () => void;
  onToggleGoogleCalendar: (calendarId: string) => void;
  onToggleSource: (source: CalendarSource) => void;
  onToggleCategory: (category: CalendarCategory) => void;
  onSetGoalFilter: (goalId: string) => void;
  onToggleConflictsOnly: () => void;
  onToggleShowCompleted: () => void;
  onResetFilters: () => void;
}

const SOURCE_OPTIONS: Array<{ id: CalendarSource; labelEn: string; labelId: string; color: string }> = [
  { id: 'inpursuit', labelEn: 'InPursuit Blocks', labelId: 'Blok InPursuit', color: '#d4ff3a' },
  { id: 'local', labelEn: 'Local Schedule', labelId: 'Jadwal Lokal', color: '#8ab4a0' },
  { id: 'google', labelEn: 'Google Events', labelId: 'Acara Google', color: '#5c8cff' },
];

export function MiniCalendarSidebar({
  activeDateKey,
  todayKey,
  events,
  connection,
  filters,
  goals,
  hiddenCalendarIds,
  plannedHours,
  executedHours,
  executionRatePct,
  conflictCount,
  onSelectDate,
  onCreateNew,
  onToggleGoogleCalendar,
  onToggleSource,
  onToggleCategory,
  onSetGoalFilter,
  onToggleConflictsOnly,
  onToggleShowCompleted,
  onResetFilters,
}: MiniCalendarSidebarProps) {
  const { language, locale, l } = useLanguage();
  const [miniMonthKey, setMiniMonthKey] = useState(activeDateKey);
  const [myCalsOpen, setMyCalsOpen] = useState(true);
  const [catsOpen, setCatsOpen] = useState(false);

  // Keep mini-calendar synced when user navigates months in main view
  useEffect(() => {
    if (activeDateKey.slice(0, 7) !== miniMonthKey.slice(0, 7)) {
      setMiniMonthKey(activeDateKey);
    }
  }, [activeDateKey]);

  const tz = getUserTimeZone();
  const miniGridKeys = useMemo(() => getMonthGridDateKeys(miniMonthKey, 1), [miniMonthKey]);
  const miniMonth = miniMonthKey.slice(0, 7);

  const monthHeading = useMemo(
    () =>
      parseDateKey(miniMonthKey).toLocaleDateString(locale, {
        month: 'long',
        year: 'numeric',
      }),
    [locale, miniMonthKey],
  );

  const weekdayLetters = useMemo(
    () =>
      miniGridKeys.slice(0, 7).map(k => ({
        key: k,
        label: parseDateKey(k).toLocaleDateString(locale, { weekday: 'narrow' }),
      })),
    [locale, miniGridKeys],
  );

  const eventDates = useMemo(() => {
    const map = new Set<string>();
    for (const dateKey of miniGridKeys) {
      if (events.some(ev => !ev.deleted && eventOverlapsDate(ev, dateKey, tz))) {
        map.add(dateKey);
      }
    }
    return map;
  }, [events, miniGridKeys, tz]);

  const hasFilters = Boolean(
    filters.categories.length ||
      filters.sources.length ||
      filters.goalId ||
      filters.showConflictsOnly ||
      !filters.showCompleted ||
      hiddenCalendarIds.size > 0,
  );

  return (
    <aside className="gcal-sidebar" aria-label={l('Calendar navigation', 'Navigasi kalender')}>
      <button type="button" className="gcal-create-btn" onClick={onCreateNew}>
        <Plus size={16} strokeWidth={2.2} />
        <span>{l('Create', 'Buat')}</span>
      </button>

      {/* Interactive Mini-Calendar */}
      <div className="gcal-mini" role="group" aria-label={monthHeading}>
        <div className="gcal-mini-head">
          <span className="gcal-mini-title">{monthHeading}</span>
          <div className="gcal-mini-nav">
            <button
              type="button"
              className="gcal-icon-btn"
              aria-label={l('Previous month', 'Bulan sebelumnya')}
              onClick={() => setMiniMonthKey(k => shiftDateKeyMonths(k, -1))}
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              className="gcal-icon-btn"
              aria-label={l('Next month', 'Bulan berikutnya')}
              onClick={() => setMiniMonthKey(k => shiftDateKeyMonths(k, 1))}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>

        <div className="gcal-mini-weekdays">
          {weekdayLetters.map(w => (
            <span key={w.key}>{w.label}</span>
          ))}
        </div>

        <div className="gcal-mini-grid">
          {miniGridKeys.map(dateKey => {
            const isOutside = dateKey.slice(0, 7) !== miniMonth;
            const isToday = dateKey === todayKey;
            const isSelected = dateKey === activeDateKey;
            const hasEvents = eventDates.has(dateKey);
            const dayNum = Number(dateKey.slice(8, 10));
            return (
              <button
                key={dateKey}
                type="button"
                className={cx(
                  'gcal-mini-day',
                  isOutside && 'is-outside',
                  isToday && 'is-today',
                  isSelected && !isToday && 'is-selected',
                )}
                aria-label={parseDateKey(dateKey).toLocaleDateString(locale, {
                  weekday: 'long',
                  day: 'numeric',
                  month: 'long',
                })}
                aria-pressed={isSelected}
                onClick={() => onSelectDate(dateKey)}
              >
                <span>{dayNum}</span>
                {hasEvents && <i className="gcal-mini-dot" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </div>

      {/* My Calendars checklist */}
      <div className="gcal-side-section">
        <button
          type="button"
          className="gcal-side-toggle"
          aria-expanded={myCalsOpen}
          onClick={() => setMyCalsOpen(v => !v)}
        >
          <span>{l('My calendars', 'Kalender saya')}</span>
          <ChevronDown size={14} className={cx('gcal-chevron', !myCalsOpen && 'is-closed')} />
        </button>

        {myCalsOpen && (
          <div className="gcal-check-list">
            {SOURCE_OPTIONS.map(src => {
              const checked = filters.sources.length === 0 || filters.sources.includes(src.id);
              return (
                <label key={src.id} className="gcal-check-row">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggleSource(src.id)}
                  />
                  <span
                    className="gcal-swatch"
                    style={{
                      backgroundColor: checked ? src.color : 'transparent',
                      borderColor: src.color,
                    }}
                    aria-hidden="true"
                  />
                  <span className="gcal-check-label">
                    {language === 'id' ? src.labelId : src.labelEn}
                  </span>
                </label>
              );
            })}

            {connection.calendars.length > 0 && (
              <>
                <div className="gcal-side-subhead">{l('Google calendars', 'Kalender Google')}</div>
                {connection.calendars.map(cal => {
                  const isVisible = !hiddenCalendarIds.has(cal.id);
                  const swatch = cal.backgroundColor || '#5c8cff';
                  return (
                    <label key={cal.id} className="gcal-check-row">
                      <input
                        type="checkbox"
                        checked={isVisible}
                        onChange={() => onToggleGoogleCalendar(cal.id)}
                      />
                      <span
                        className="gcal-swatch"
                        style={{
                          backgroundColor: isVisible ? swatch : 'transparent',
                          borderColor: swatch,
                        }}
                        aria-hidden="true"
                      />
                      <span className="gcal-check-label" title={cal.summary}>
                        {cal.summary}
                        {cal.primary ? ' · Primary' : ''}
                      </span>
                    </label>
                  );
                })}
              </>
            )}

            <label className="gcal-check-row">
              <input
                type="checkbox"
                checked={filters.showCompleted}
                onChange={onToggleShowCompleted}
              />
              <span
                className="gcal-swatch"
                style={{
                  backgroundColor: filters.showCompleted ? '#9ba3b0' : 'transparent',
                  borderColor: '#9ba3b0',
                }}
                aria-hidden="true"
              />
              <span className="gcal-check-label">{l('Completed blocks', 'Blok selesai')}</span>
            </label>
          </div>
        )}
      </div>

      {/* Category / Focus Filters */}
      <div className="gcal-side-section">
        <button
          type="button"
          className="gcal-side-toggle"
          aria-expanded={catsOpen}
          onClick={() => setCatsOpen(v => !v)}
        >
          <span>{l('Categories & goals', 'Kategori & tujuan')}</span>
          <ChevronDown size={14} className={cx('gcal-chevron', !catsOpen && 'is-closed')} />
        </button>

        {catsOpen && (
          <div className="gcal-check-list">
            {(Object.entries(CALENDAR_CATEGORY_META) as Array<[CalendarCategory, { labelEn: string; labelId: string; color: string }]>).map(
              ([cat, meta]) => {
                const active = filters.categories.includes(cat);
                return (
                  <label key={cat} className="gcal-check-row">
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => onToggleCategory(cat)}
                    />
                    <span
                      className="gcal-swatch"
                      style={{
                        backgroundColor: active ? meta.color : 'transparent',
                        borderColor: meta.color,
                      }}
                      aria-hidden="true"
                    />
                    <span className="gcal-check-label">
                      {language === 'id' ? meta.labelId : meta.labelEn}
                    </span>
                  </label>
                );
              },
            )}

            {goals.length > 0 && (
              <select
                className="gcal-side-select"
                value={filters.goalId}
                onChange={e => onSetGoalFilter(e.target.value)}
                aria-label={l('Filter by goal', 'Filter tujuan')}
              >
                <option value="">{l('All goals', 'Semua tujuan')}</option>
                {goals.map(g => (
                  <option key={g.id} value={g.id}>{g.title}</option>
                ))}
              </select>
            )}

            <button
              type="button"
              className={cx('gcal-side-action', filters.showConflictsOnly && 'is-active')}
              onClick={onToggleConflictsOnly}
            >
              {l('Only overlaps', 'Hanya bentrok')} ({conflictCount})
            </button>
          </div>
        )}
      </div>

      {hasFilters && (
        <button type="button" className="gcal-side-reset" onClick={onResetFilters}>
          {l('Clear filters', 'Hapus filter')}
        </button>
      )}

      {/* Subtle execution pulse matching InPursuit */}
      <div className="gcal-side-summary" aria-label={l('Time allocation summary', 'Ringkasan alokasi waktu')}>
        <div className="gcal-side-summary-row">
          <span>{l('Planned', 'Rencana')}</span>
          <b>{plannedHours}h</b>
        </div>
        <div className="gcal-side-summary-row">
          <span>{l('Executed', 'Selesai')}</span>
          <b className="is-lime">{executedHours}h · {executionRatePct}%</b>
        </div>
        {conflictCount > 0 && (
          <div className="gcal-side-summary-row">
            <span>{l('Overlaps', 'Bentrok')}</span>
            <b className="is-amber">{conflictCount}</b>
          </div>
        )}
      </div>
    </aside>
  );
}
