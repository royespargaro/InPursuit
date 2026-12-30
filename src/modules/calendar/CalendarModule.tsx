import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  Menu,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { cx } from '../../components/ui';
import { useHabits } from '../../context/HabitContext';
import { useLanguage } from '../../context/LanguageContext';
import { CalendarDayView } from './components/CalendarDayView';
import { CalendarEventModal } from './components/CalendarEventModal';
import { CalendarMonthView } from './components/CalendarMonthView';
import { CalendarScheduleView } from './components/CalendarScheduleView';
import { CalendarWeekView } from './components/CalendarWeekView';
import { ConflictResolutionModal } from './components/ConflictResolutionModal';
import {
  EventDetailPopover,
  MonthDayPopover,
  QuickCreatePopover,
  type AnchorRect,
} from './components/EventPopovers';
import { GoogleCalendarSetupPanel } from './components/GoogleCalendarSetupPanel';
import { MiniCalendarSidebar } from './components/MiniCalendarSidebar';
import { TimeBlockEditor } from './components/TimeBlockEditor';
import { useCalendar } from './hooks/useCalendar';
import {
  DEFAULT_CALENDAR_FILTERS,
  type CalendarCategory,
  type CalendarEvent,
  type CalendarSource,
  type CalendarWorkspaceView,
  type ExecutionStatus,
  type RecurringRoutineTemplate,
  type TimeBlockSuggestion,
} from './types';
import { computeTimeAllocationSummary, suggestTimeBlocksForDay } from './utils/timeBlockEngine';
import {
  buildLocalDateTimeIso,
  getMonthGridDateKeys,
  getWeekDateKeys,
  localDateKeyFallback,
  parseDateKey,
  shiftDateKeyDays,
  shiftDateKeyMonths,
} from './utils/timeUtilsHelper';
import './calendar.css';

interface CalendarModuleProps {
  today: string;
}

const VIEW_OPTIONS: Array<{ id: CalendarWorkspaceView; labelEn: string; labelId: string; shortcut: string }> = [
  { id: 'day', labelEn: 'Day', labelId: 'Hari', shortcut: 'D' },
  { id: 'week', labelEn: 'Week', labelId: 'Minggu', shortcut: 'W' },
  { id: 'month', labelEn: 'Month', labelId: 'Bulan', shortcut: 'M' },
  { id: 'schedule', labelEn: 'Schedule', labelId: 'Jadwal', shortcut: 'A' },
];

export function CalendarModule({ today }: CalendarModuleProps) {
  const { data, user } = useHabits();
  const { locale, l } = useLanguage();

  const [calView, setCalView] = useState<CalendarWorkspaceView>('week');
  const [activeDateKey, setActiveDateKey] = useState<string>(today || localDateKeyFallback());
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth > 960 : true,
  );
  const [railOpen, setRailOpen] = useState<boolean>(false);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [hiddenCalendarIds, setHiddenCalendarIds] = useState<Set<string>>(() => new Set());
  const [showSetupDetails, setShowSetupDetails] = useState(false);

  const [quickCreate, setQuickCreate] = useState<{
    startIso: string;
    endIso: string;
    allDay?: boolean;
    anchor: AnchorRect | null;
  } | null>(null);

  const [detailPopover, setDetailPopover] = useState<{
    event: CalendarEvent;
    anchor: AnchorRect | null;
  } | null>(null);

  const [overflowDay, setOverflowDay] = useState<{
    dateKey: string;
    events: CalendarEvent[];
    anchor: AnchorRect | null;
  } | null>(null);

  const [modalState, setModalState] = useState<{
    open: boolean;
    event?: CalendarEvent | null;
    startIso?: string;
    endIso?: string;
    initialTitle?: string;
    initialCategory?: CalendarCategory;
  }>({ open: false });

  const [conflictEvent, setConflictEvent] = useState<CalendarEvent | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const weekDateKeys = useMemo(() => getWeekDateKeys(activeDateKey, 1), [activeDateKey]);
  const monthGridKeys = useMemo(() => getMonthGridDateKeys(activeDateKey, 1), [activeDateKey]);

  const rangeStartKey = calView === 'day'
    ? activeDateKey
    : calView === 'week'
      ? weekDateKeys[0]
      : calView === 'month'
        ? monthGridKeys[0]
        : activeDateKey;

  const rangeEndKey = calView === 'day'
    ? activeDateKey
    : calView === 'week'
      ? weekDateKeys[6]
      : calView === 'month'
        ? monthGridKeys[monthGridKeys.length - 1]
        : shiftDateKeyDays(activeDateKey, 30);

  const calendar = useCalendar(user?.uid ?? null, rangeStartKey, rangeEndKey);

  // Also apply client-side visibility toggles for Google calendars in "My calendars"
  const visibleEvents = useMemo(() => {
    if (hiddenCalendarIds.size === 0) return calendar.filteredEvents;
    return calendar.filteredEvents.filter(ev => {
      if (ev.googleCalendarId && hiddenCalendarIds.has(ev.googleCalendarId)) return false;
      return true;
    });
  }, [calendar.filteredEvents, hiddenCalendarIds]);

  const allocation = useMemo(
    () => computeTimeAllocationSummary(visibleEvents, rangeStartKey, rangeEndKey),
    [rangeEndKey, rangeStartKey, visibleEvents],
  );

  const suggestions = useMemo(
    () => suggestTimeBlocksForDay({
      dateKey: activeDateKey,
      events: calendar.expandedEvents,
      tasks: data.tasks,
      projects: data.projects,
      goals: data.goals,
      habits: data.habits,
    }),
    [activeDateKey, calendar.expandedEvents, data.goals, data.habits, data.projects, data.tasks],
  );

  const navigate = (dir: -1 | 1) => {
    if (calView === 'day') setActiveDateKey(k => shiftDateKeyDays(k, dir));
    else if (calView === 'week') setActiveDateKey(k => shiftDateKeyDays(k, dir * 7));
    else if (calView === 'schedule') setActiveDateKey(k => shiftDateKeyDays(k, dir * 7));
    else setActiveDateKey(k => shiftDateKeyMonths(k, dir));
  };

  // Google Calendar keyboard shortcuts: T, D, W, M, A, C, J/K/ArrowLeft/ArrowRight
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (modalState.open || conflictEvent || quickCreate || detailPopover || overflowDay) return;

      const key = e.key.toLowerCase();
      if (key === 't') {
        e.preventDefault();
        setActiveDateKey(today || localDateKeyFallback());
      } else if (key === 'd') {
        e.preventDefault();
        setCalView('day');
      } else if (key === 'w') {
        e.preventDefault();
        setCalView('week');
      } else if (key === 'm') {
        e.preventDefault();
        setCalView('month');
      } else if (key === 'a' || key === 's') {
        e.preventDefault();
        setCalView('schedule');
      } else if (key === 'c') {
        e.preventDefault();
        setQuickCreate({
          startIso: buildLocalDateTimeIso(activeDateKey, 9, 0),
          endIso: buildLocalDateTimeIso(activeDateKey, 10, 0),
          anchor: null,
        });
      } else if (key === 'j' || e.key === 'ArrowRight') {
        e.preventDefault();
        navigate(1);
      } else if (key === 'k' || e.key === 'ArrowLeft') {
        e.preventDefault();
        navigate(-1);
      } else if (key === '/') {
        e.preventDefault();
        setSearchOpen(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDateKey, calView, conflictEvent, detailPopover, modalState.open, overflowDay, quickCreate, today]);

  // Keep detail popover in sync when event status updates live
  useEffect(() => {
    if (!detailPopover) return;
    const fresh = calendar.expandedEvents.find(ev => ev.id === detailPopover.event.id);
    if (fresh && fresh !== detailPopover.event) {
      setDetailPopover(prev => (prev ? { ...prev, event: fresh } : null));
    }
  }, [calendar.expandedEvents, detailPopover]);

  const rangeTitle = useMemo(() => {
    if (calView === 'day') {
      return parseDateKey(activeDateKey).toLocaleDateString(locale, {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
    }
    if (calView === 'week') {
      const start = parseDateKey(weekDateKeys[0]);
      const end = parseDateKey(weekDateKeys[6]);
      if (start.getMonth() === end.getMonth()) {
        return start.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
      }
      return `${start.toLocaleDateString(locale, { month: 'short' })} – ${end.toLocaleDateString(locale, { month: 'short', year: 'numeric' })}`;
    }
    if (calView === 'schedule') {
      return `${parseDateKey(activeDateKey).toLocaleDateString(locale, { month: 'long', year: 'numeric' })}`;
    }
    return parseDateKey(activeDateKey).toLocaleDateString(locale, {
      month: 'long',
      year: 'numeric',
    });
  }, [activeDateKey, calView, locale, weekDateKeys]);

  const openQuickCreate = (startIso?: string, endIso?: string, anchor?: AnchorRect | null, allDay = false) => {
    const start = startIso ?? buildLocalDateTimeIso(activeDateKey, 9, 0);
    const end = endIso ?? buildLocalDateTimeIso(activeDateKey, 10, 0);
    setDetailPopover(null);
    setOverflowDay(null);
    setQuickCreate({ startIso: start, endIso: end, anchor: anchor ?? null, allDay });
  };

  const openQuickCreateForDate = (dateKey: string, anchor?: AnchorRect | null) => {
    openQuickCreate(
      buildLocalDateTimeIso(dateKey, 9, 0),
      buildLocalDateTimeIso(dateKey, 10, 0),
      anchor ?? null,
    );
  };

  const openEventPopover = (event: CalendarEvent, anchor?: AnchorRect) => {
    setQuickCreate(null);
    setOverflowDay(null);
    setDetailPopover({ event, anchor: anchor ?? null });
  };

  const handleToggleSource = (source: CalendarSource) => {
    calendar.setFilters(prev => {
      const all: CalendarSource[] = ['inpursuit', 'local', 'google'];
      const current = prev.sources.length === 0 ? all : prev.sources;
      const next = current.includes(source)
        ? current.filter(s => s !== source)
        : [...current, source];
      // Prevent deselecting all sources
      if (next.length === 0) return prev;
      return { ...prev, sources: next.length === all.length ? [] : next };
    });
  };

  const handleToggleCategory = (category: CalendarCategory) => {
    calendar.setFilters(prev => {
      const next = prev.categories.includes(category)
        ? prev.categories.filter(c => c !== category)
        : [...prev.categories, category];
      return { ...prev, categories: next };
    });
  };

  const handleToggleGoogleCalendar = (calendarId: string) => {
    setHiddenCalendarIds(prev => {
      const next = new Set(prev);
      if (next.has(calendarId)) next.delete(calendarId);
      else next.add(calendarId);
      return next;
    });
  };

  const handleAcceptSuggestion = (sug: TimeBlockSuggestion) => {
    void calendar.saveEvent({
      title: sug.title,
      startTime: sug.startTime,
      endTime: sug.endTime,
      allDay: false,
      category: sug.category,
      linkedGoalId: sug.linkedGoalId,
      linkedProjectId: sug.linkedProjectId,
      linkedTaskId: sug.linkedTaskId,
      linkedHabitId: sug.linkedHabitId,
      syncToGoogle: calendar.connection.connected,
    });
  };

  const handleCreateRoutine = (template: RecurringRoutineTemplate) => {
    const startTime = buildLocalDateTimeIso(activeDateKey, template.startHour, template.startMinute);
    const endTime = new Date(new Date(startTime).getTime() + template.durationMinutes * 60_000).toISOString();
    void calendar.saveEvent({
      title: template.title,
      startTime,
      endTime,
      allDay: false,
      category: template.category,
      linkedGoalId: template.linkedGoalId,
      linkedProjectId: template.linkedProjectId,
      linkedHabitId: template.linkedHabitId,
      recurrence: { frequency: template.frequency },
      syncToGoogle: calendar.connection.connected,
    });
  };

  const showSetupPanel = showSetupDetails || Boolean(calendar.error);

  return (
    <div className="gcal-shell" data-tour="calendar-view">
      {/* Google Calendar-style Top Chrome */}
      <header className="gcal-topbar">
        <div className="gcal-topbar-left">
          <button
            type="button"
            className="gcal-icon-btn gcal-menu-btn"
            aria-label={sidebarOpen ? l('Hide sidebar', 'Tutup panel samping') : l('Show sidebar', 'Tampilkan panel samping')}
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen(v => !v)}
          >
            <Menu size={18} />
          </button>

          <button
            type="button"
            className="cal-btn gcal-today-btn"
            onClick={() => setActiveDateKey(today || localDateKeyFallback())}
            title={l('Jump to today (T)', 'Lompat ke hari ini (T)')}
          >
            {l('Today', 'Hari Ini')}
          </button>

          <div className="gcal-nav-arrows">
            <button
              type="button"
              className="gcal-icon-btn"
              aria-label={l('Previous period', 'Periode sebelumnya')}
              title={l('Previous (K)', 'Sebelumnya (K)')}
              onClick={() => navigate(-1)}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              className="gcal-icon-btn"
              aria-label={l('Next period', 'Periode berikutnya')}
              title={l('Next (J)', 'Berikutnya (J)')}
              onClick={() => navigate(1)}
            >
              <ChevronRight size={18} />
            </button>
          </div>

          <h1 className="gcal-range-title">{rangeTitle}</h1>
        </div>

        <div className="gcal-topbar-right">
          {searchOpen ? (
            <div className="gcal-search-bar">
              <Search size={14} className="gcal-search-icon" />
              <input
                ref={searchInputRef}
                type="search"
                className="gcal-search-input"
                value={calendar.filters.search}
                onChange={e => calendar.setFilters(prev => ({ ...prev, search: e.target.value }))}
                placeholder={l('Search events…', 'Cari acara…')}
                aria-label={l('Search calendar events', 'Cari acara kalender')}
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    setSearchOpen(false);
                    calendar.setFilters(prev => ({ ...prev, search: '' }));
                  }
                }}
              />
              <button
                type="button"
                className="gcal-icon-btn"
                aria-label={l('Close search', 'Tutup pencarian')}
                onClick={() => {
                  setSearchOpen(false);
                  calendar.setFilters(prev => ({ ...prev, search: '' }));
                }}
              >
                <X size={14} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="gcal-icon-btn"
              aria-label={l('Search events', 'Cari acara')}
              title={l('Search (/)', 'Cari (/)')}
              onClick={() => {
                setSearchOpen(true);
                window.setTimeout(() => searchInputRef.current?.focus(), 0);
              }}
            >
              <Search size={17} />
            </button>
          )}

          {calendar.connection.connected ? (
            <>
              <button
                type="button"
                className="gcal-icon-btn"
                disabled={calendar.syncing}
                aria-label={l('Sync Google Calendar', 'Sinkron Google Calendar')}
                title={l('Sync now', 'Sinkron sekarang')}
                onClick={() => void calendar.syncNow(false)}
              >
                <RefreshCw size={16} className={calendar.syncing ? 'animate-spin' : undefined} />
              </button>
              <button
                type="button"
                className={cx('cal-btn gcal-sync-status-btn is-connected', showSetupDetails && 'is-active')}
                onClick={() => setShowSetupDetails(v => !v)}
              >
                <CalendarCheck size={14} />
                <span>{showSetupDetails ? l('Hide status', 'Tutup') : l('Connected', 'Terhubung')}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className={cx('cal-btn gcal-sync-status-btn', showSetupDetails && 'is-active')}
              onClick={() => setShowSetupDetails(v => !v)}
            >
              <span>{showSetupDetails ? l('Hide setup', 'Tutup') : l('Connect Google', 'Hubungkan Google')}</span>
            </button>
          )}

          <div className="gcal-view-switch" role="tablist" aria-label={l('Calendar view', 'Tampilan kalender')}>
            {VIEW_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={calView === opt.id}
                className={cx(calView === opt.id && 'is-active')}
                title={`${opt.labelEn} (${opt.shortcut})`}
                onClick={() => setCalView(opt.id)}
              >
                {l(opt.labelEn, opt.labelId)}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={cx('gcal-icon-btn gcal-rail-toggle', railOpen && 'is-active')}
            aria-label={l('Toggle smart slots and routines', 'Tampilkan slot cerdas dan rutinitas')}
            title={l('Smart slots & routines', 'Slot cerdas & rutinitas')}
            onClick={() => setRailOpen(v => !v)}
          >
            <Sparkles size={16} />
            {suggestions.length > 0 && <span className="gcal-rail-count">{suggestions.length}</span>}
          </button>
        </div>
      </header>

      {/* Optional compact notice when disconnected (never pushes grid far down) */}
      {!calendar.connection.connected && !showSetupPanel && (
        <div className="gcal-connect-strip">
          <span>
            {l(
              'Sign-in confirms your identity only. Connect Google Calendar separately to import and sync your events.',
              'Masuk hanya memverifikasi identitas. Hubungkan Google Calendar secara terpisah untuk menyinkronkan acara.',
            )}
          </span>
          <div className="gcal-connect-strip-actions">
            <button
              type="button"
              className="cal-btn"
              onClick={() => setShowSetupDetails(true)}
            >
              {l('Setup guide', 'Panduan')}
            </button>
            <button
              type="button"
              className="cal-btn is-primary"
              disabled={calendar.connecting}
              onClick={() => void calendar.connectGoogle(calendar.connection.serverConfigured)}
            >
              {calendar.connecting ? l('Connecting…', 'Menghubungkan…') : l('Connect Google Calendar', 'Hubungkan Google Calendar')}
            </button>
          </div>
        </div>
      )}

      {showSetupPanel && (
        <GoogleCalendarSetupPanel
          userEmail={user?.email ?? null}
          connection={calendar.connection}
          eventCount={calendar.events.length}
          connecting={calendar.connecting}
          syncing={calendar.syncing}
          error={calendar.error}
          notice={calendar.notice}
          compact={!showSetupDetails}
          onConnect={preferServer => void calendar.connectGoogle(preferServer)}
          onSync={() => void calendar.syncNow(false)}
          onDisconnect={() => void calendar.disconnectGoogle()}
          onToggleCalendar={calId => {
            const cur = calendar.connection.selectedCalendarIds;
            const next = cur.includes(calId) ? cur.filter(id => id !== calId) : [...cur, calId];
            if (next.length === 0) return;
            void calendar.updatePreferences({ selectedCalendarIds: next });
          }}
          onChangeDefaultCalendar={calId => void calendar.updatePreferences({ defaultCalendarId: calId })}
        />
      )}

      {calendar.notice && !calendar.error && !showSetupPanel && (
        <div className="cal-banner is-notice" role="status">
          <span>{calendar.notice}</span>
          <button type="button" className="cal-btn" onClick={calendar.clearBanner}>{l('Dismiss', 'Tutup')}</button>
        </div>
      )}

      {calendar.syncConflictEvents.length > 0 && (
        <div className="cal-banner is-warning" role="alert">
          <span>
            {l(
              `${calendar.syncConflictEvents.length} sync conflict(s) require your choice before overwriting changes.`,
              `${calendar.syncConflictEvents.length} konflik sinkronisasi memerlukan pilihan Anda sebelum menimpa perubahan.`,
            )}
          </span>
          <button
            type="button"
            className="cal-btn"
            onClick={() => setConflictEvent(calendar.syncConflictEvents[0])}
          >
            {l('Review conflict', 'Tinjau konflik')}
          </button>
        </div>
      )}

      {/* Main 3-Zone Google Calendar Workspace */}
      <div className={cx('gcal-workspace', sidebarOpen && 'has-sidebar', railOpen && 'has-rail')}>
        {sidebarOpen && (
          <div className="gcal-sidebar-layer">
            <div
              className="gcal-drawer-backdrop"
              aria-hidden="true"
              onClick={() => setSidebarOpen(false)}
            />
            <div className="gcal-sidebar-drawer">
              <div className="gcal-mobile-drawer-head">
                <span>{l('Calendar', 'Kalender')}</span>
                <button
                  type="button"
                  className="gcal-icon-btn"
                  aria-label={l('Close sidebar', 'Tutup panel samping')}
                  onClick={() => setSidebarOpen(false)}
                >
                  <X size={18} />
                </button>
              </div>
              <MiniCalendarSidebar
                activeDateKey={activeDateKey}
                todayKey={today}
                events={calendar.expandedEvents}
                connection={calendar.connection}
                filters={calendar.filters}
                goals={data.goals}
                hiddenCalendarIds={hiddenCalendarIds}
                plannedHours={(allocation.totalPlannedMinutes / 60).toFixed(1)}
                executedHours={(allocation.totalCompletedMinutes / 60).toFixed(1)}
                executionRatePct={allocation.executionRatePct}
                conflictCount={calendar.scheduleConflicts.length}
                onSelectDate={dateKey => {
                  setActiveDateKey(dateKey);
                  if (typeof window !== 'undefined' && window.innerWidth <= 960) {
                    setSidebarOpen(false);
                  }
                }}
                onCreateNew={() => {
                  if (typeof window !== 'undefined' && window.innerWidth <= 960) {
                    setSidebarOpen(false);
                  }
                  openQuickCreate();
                }}
                onToggleGoogleCalendar={handleToggleGoogleCalendar}
                onToggleSource={handleToggleSource}
                onToggleCategory={handleToggleCategory}
                onSetGoalFilter={goalId => calendar.setFilters(prev => ({ ...prev, goalId }))}
                onToggleConflictsOnly={() =>
                  calendar.setFilters(prev => ({ ...prev, showConflictsOnly: !prev.showConflictsOnly }))
                }
                onToggleShowCompleted={() =>
                  calendar.setFilters(prev => ({ ...prev, showCompleted: !prev.showCompleted }))
                }
                onResetFilters={() => {
                  calendar.setFilters(DEFAULT_CALENDAR_FILTERS);
                  setHiddenCalendarIds(new Set());
                }}
              />
            </div>
          </div>
        )}

        <main className="gcal-main">
          {calView === 'day' && (
            <CalendarDayView
              activeDateKey={activeDateKey}
              todayKey={today}
              events={visibleEvents}
              conflictingIds={calendar.conflictingIds}
              goals={data.goals}
              projects={data.projects}
              locale={locale}
              onSelectEvent={openEventPopover}
              onCreateAt={(s, e, anchor) => openQuickCreate(s, e, anchor)}
              onRescheduleEvent={(ev, newStart, newEnd) => {
                void calendar.rescheduleEvent(ev.id, newStart, newEnd, Boolean(ev.googleEventId));
              }}
            />
          )}

          {calView === 'week' && (
            <CalendarWeekView
              weekDateKeys={weekDateKeys}
              todayKey={today}
              events={visibleEvents}
              conflictingIds={calendar.conflictingIds}
              goals={data.goals}
              projects={data.projects}
              locale={locale}
              onSelectDay={dayKey => {
                setActiveDateKey(dayKey);
                setCalView('day');
              }}
              onSelectEvent={openEventPopover}
              onCreateAt={(s, e, anchor) => openQuickCreate(s, e, anchor)}
              onRescheduleEvent={(ev, newStart, newEnd) => {
                void calendar.rescheduleEvent(ev.id, newStart, newEnd, Boolean(ev.googleEventId));
              }}
            />
          )}

          {calView === 'month' && (
            <CalendarMonthView
              monthGridKeys={monthGridKeys}
              activeDateKey={activeDateKey}
              todayKey={today}
              events={visibleEvents}
              conflictingIds={calendar.conflictingIds}
              locale={locale}
              onSelectDay={dayKey => {
                setActiveDateKey(dayKey);
                setCalView('day');
              }}
              onCreateOnDate={(dayKey, anchor) => openQuickCreateForDate(dayKey, anchor)}
              onSelectEvent={openEventPopover}
              onOpenDayOverflow={(dateKey, dayEvents, anchor) =>
                setOverflowDay({ dateKey, events: dayEvents, anchor })
              }
            />
          )}

          {calView === 'schedule' && (
            <CalendarScheduleView
              activeDateKey={activeDateKey}
              todayKey={today}
              events={visibleEvents}
              conflictingIds={calendar.conflictingIds}
              goals={data.goals}
              projects={data.projects}
              locale={locale}
              onSelectEvent={ev => openEventPopover(ev)}
              onToggleComplete={(ev, status) => {
                const baseId = ev.isVirtualInstance && ev.recurringEventId ? ev.recurringEventId : ev.id;
                void calendar.setExecutionStatus(baseId, status);
              }}
              onCreateOnDate={dayKey => openQuickCreateForDate(dayKey)}
            />
          )}
        </main>

        {railOpen && (
          <div className="gcal-rail-layer">
            <div
              className="gcal-drawer-backdrop"
              aria-hidden="true"
              onClick={() => setRailOpen(false)}
            />
            <div className="gcal-companion-rail">
              <div className="gcal-companion-head">
                <span>{l('Time intelligence', 'Intelijen waktu')}</span>
                <button
                  type="button"
                  className="gcal-icon-btn"
                  aria-label={l('Close panel', 'Tutup panel')}
                  onClick={() => setRailOpen(false)}
                >
                  <X size={16} />
                </button>
              </div>
              <TimeBlockEditor
                suggestions={suggestions}
                goals={data.goals}
                projects={data.projects}
                habits={data.habits}
                locale={locale}
                onAcceptSuggestion={handleAcceptSuggestion}
                onCreateRoutine={handleCreateRoutine}
              />
            </div>
          </div>
        )}
      </div>

      {/* Mobile Floating Action Button (hidden on desktop) */}
      <button
        type="button"
        className="gcal-fab"
        aria-label={l('Create time block', 'Buat blok waktu')}
        onClick={() => openQuickCreate()}
      >
        <Plus size={22} strokeWidth={2.4} />
      </button>

      {/* Floating Popovers */}
      {quickCreate && (
        <QuickCreatePopover
          anchor={quickCreate.anchor}
          startIso={quickCreate.startIso}
          endIso={quickCreate.endIso}
          allDay={quickCreate.allDay}
          locale={locale}
          googleConnected={calendar.connection.connected}
          onQuickSave={async draft => {
            await calendar.saveEvent(draft);
          }}
          onMoreOptions={draft => {
            setQuickCreate(null);
            setModalState({
              open: true,
              event: null,
              startIso: draft.startTime,
              endIso: draft.endTime,
              initialTitle: draft.title,
              initialCategory: draft.category,
            });
          }}
          onClose={() => setQuickCreate(null)}
        />
      )}

      {detailPopover && (
        <EventDetailPopover
          event={detailPopover.event}
          anchor={detailPopover.anchor}
          goals={data.goals}
          projects={data.projects}
          habits={data.habits}
          locale={locale}
          hasScheduleConflict={calendar.conflictingIds.has(detailPopover.event.id)}
          onEdit={ev => {
            setDetailPopover(null);
            setModalState({ open: true, event: ev });
          }}
          onDelete={async (eventId, fromGoogle) => {
            await calendar.deleteEvent(eventId, fromGoogle);
          }}
          onChangeStatus={async (eventId, status) => {
            await calendar.setExecutionStatus(eventId, status);
          }}
          onOpenConflict={ev => {
            setDetailPopover(null);
            setConflictEvent(ev);
          }}
          onClose={() => setDetailPopover(null)}
        />
      )}

      {overflowDay && (
        <MonthDayPopover
          dateKey={overflowDay.dateKey}
          anchor={overflowDay.anchor}
          events={overflowDay.events}
          locale={locale}
          onSelectEvent={(ev, anchor) => openEventPopover(ev, anchor)}
          onCreateOnDate={dayKey => openQuickCreateForDate(dayKey)}
          onClose={() => setOverflowDay(null)}
        />
      )}

      {modalState.open && (
        <CalendarEventModal
          event={modalState.event}
          initialStartIso={modalState.startIso}
          initialEndIso={modalState.endIso}
          initialTitle={modalState.initialTitle}
          initialCategory={modalState.initialCategory}
          goals={data.goals}
          projects={data.projects}
          tasks={data.tasks}
          habits={data.habits}
          calendars={calendar.connection.calendars}
          defaultCalendarId={calendar.connection.defaultCalendarId}
          googleConnected={calendar.connection.connected}
          onSave={async draft => {
            await calendar.saveEvent(draft);
          }}
          onDelete={async (eventId, deleteFromGoogle) => {
            await calendar.deleteEvent(eventId, deleteFromGoogle);
          }}
          onOpenConflict={ev => {
            setModalState({ open: false });
            setConflictEvent(ev);
          }}
          onClose={() => setModalState({ open: false })}
        />
      )}

      {conflictEvent && (
        <ConflictResolutionModal
          event={conflictEvent}
          onResolve={calendar.resolveConflict}
          onClose={() => setConflictEvent(null)}
        />
      )}
    </div>
  );
}

export default CalendarModule;
export type { ExecutionStatus };
