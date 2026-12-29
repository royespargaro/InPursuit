// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../context/LanguageContext';
import { CalendarDayView } from '../modules/calendar/components/CalendarDayView';
import { CalendarEventModal } from '../modules/calendar/components/CalendarEventModal';
import { ConflictResolutionModal } from '../modules/calendar/components/ConflictResolutionModal';
import { GoogleCalendarSetupPanel } from '../modules/calendar/components/GoogleCalendarSetupPanel';
import { CalendarScheduleView } from '../modules/calendar/components/CalendarScheduleView';
import { EventDetailPopover, QuickCreatePopover } from '../modules/calendar/components/EventPopovers';
import { MiniCalendarSidebar } from '../modules/calendar/components/MiniCalendarSidebar';
import { resetSharedCalendarStoresForTest, useCalendar } from '../modules/calendar/hooks/useCalendar';
import { getReadableCalendarAuthError } from '../modules/calendar/services/calendarClient';
import { DEFAULT_CALENDAR_FILTERS, type CalendarEvent } from '../modules/calendar/types';

function makeGoogleEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'gcal-1',
    source: 'google',
    googleEventId: 'google-evt-1',
    googleCalendarId: 'primary',
    title: 'Team Sync',
    startTime: '2026-06-10T10:00:00.000Z',
    endTime: '2026-06-10T11:00:00.000Z',
    allDay: false,
    timeZone: 'UTC',
    category: 'meeting',
    executionStatus: 'planned',
    syncStatus: 'synced',
    createdAt: '2026-06-09T00:00:00.000Z',
    updatedAt: '2026-06-09T00:00:00.000Z',
    ...overrides,
  };
}

describe('Calendar UI components', () => {
  it('renders CalendarDayView events and allows clicking to edit', () => {
    const onSelectEvent = vi.fn();
    const ev = makeGoogleEvent();

    render(
      <LanguageProvider>
        <CalendarDayView
          activeDateKey="2026-06-10"
          todayKey="2026-06-10"
          events={[ev]}
          conflictingIds={new Set([ev.id])}
          goals={[]}
          projects={[]}
          locale="en-GB"
          onSelectEvent={onSelectEvent}
          onCreateAt={vi.fn()}
        />
      </LanguageProvider>,
    );

    const card = screen.getByText('Team Sync');
    expect(card).toBeTruthy();
    expect(screen.getByText(/Overlap/)).toBeTruthy();
    fireEvent.click(card);
    expect(onSelectEvent.mock.calls[0]?.[0]).toEqual(ev);
  });

  it('requires explicit confirmation before overwriting or deleting a Google Calendar event', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const ev = makeGoogleEvent();

    render(
      <LanguageProvider>
        <CalendarEventModal
          event={ev}
          goals={[]}
          projects={[]}
          tasks={[]}
          habits={[]}
          calendars={[{ id: 'primary', summary: 'Primary', primary: true }]}
          defaultCalendarId="primary"
          googleConnected
          onSave={onSave}
          onDelete={onDelete}
          onClose={vi.fn()}
        />
      </LanguageProvider>,
    );

    // Clicking Save must prompt for explicit confirmation first
    fireEvent.click(screen.getByRole('button', { name: /save block/i }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeTruthy();

    // Confirming overwrite calls onSave
    fireEvent.click(screen.getByRole('button', { name: /update google event/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    // Clicking Delete must also ask whether to remove locally or from Google
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /delete from google calendar/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /delete from google calendar/i }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('gcal-1', true));
  });

  it('renders side-by-side ConflictResolutionModal choices', async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    const conflicted = makeGoogleEvent({
      title: 'Local Block',
      syncStatus: 'conflict',
      syncConflict: {
        detectedAt: '2026-06-10T09:00:00.000Z',
        reason: 'concurrent_edit',
        remote: {
          title: 'Google Block',
          startTime: '2026-06-10T12:00:00.000Z',
          endTime: '2026-06-10T13:00:00.000Z',
          allDay: false,
          timeZone: 'UTC',
          updatedAt: '2026-06-10T09:00:00.000Z',
        },
      },
    });

    render(
      <LanguageProvider>
        <ConflictResolutionModal
          event={conflicted}
          onResolve={onResolve}
          onClose={vi.fn()}
        />
      </LanguageProvider>,
    );

    expect(screen.getByText('Google Block')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /keep inpursuit version/i }));
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith('gcal-1', 'keep_local'));
  });

  it('renders all 5 guided Google Calendar steps with honest status when disconnected and connected', () => {
    const onConnect = vi.fn();
    const { rerender } = render(
      <LanguageProvider>
        <GoogleCalendarSetupPanel
          userEmail="alex@example.com"
          connection={{
            connected: false,
            mode: 'disconnected',
            status: 'unconfigured',
            email: null,
            defaultCalendarId: 'primary',
            selectedCalendarIds: ['primary'],
            calendars: [],
            syncEnabled: false,
            serverConfigured: false,
            canCreateSecondaryCalendar: false,
            lastSyncedAt: null,
            lastError: null,
            scopes: [],
          }}
          eventCount={0}
          connecting={false}
          syncing={false}
          onConnect={onConnect}
          onSync={vi.fn()}
        />
      </LanguageProvider>,
    );

    expect(screen.getByText('Google account detected')).toBeTruthy();
    expect(screen.getByText('Calendar authorization')).toBeTruthy();
    expect(screen.getByText('Initial synchronization')).toBeTruthy();
    expect(screen.getByText('Persistent synchronization')).toBeTruthy();
    expect(screen.getByText('Connection status')).toBeTruthy();
    expect(screen.getByText(/does not automatically grant calendar access/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /connect google calendar/i }));
    expect(onConnect).toHaveBeenCalledTimes(1);

    rerender(
      <LanguageProvider>
        <GoogleCalendarSetupPanel
          userEmail="alex@example.com"
          connection={{
            connected: true,
            mode: 'client_oauth',
            status: 'connected',
            email: 'alex@example.com',
            defaultCalendarId: 'primary',
            selectedCalendarIds: ['primary'],
            calendars: [{ id: 'primary', summary: 'Personal Primary', primary: true }],
            syncEnabled: true,
            serverConfigured: false,
            canCreateSecondaryCalendar: false,
            lastSyncedAt: '2026-06-10T08:00:00.000Z',
            lastError: null,
            scopes: ['https://www.googleapis.com/auth/calendar.events'],
          }}
          eventCount={12}
          connecting={false}
          syncing={false}
          onConnect={onConnect}
          onSync={vi.fn()}
          onDisconnect={vi.fn()}
        />
      </LanguageProvider>,
    );

    expect(screen.getByText('Connected (session)')).toBeTruthy();
    expect(screen.getByText('Personal Primary')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    expect(screen.getByText(/this browser session only/i)).toBeTruthy();
  });

  it('propagates events live across two mounted useCalendar consumers', async () => {
    resetSharedCalendarStoresForTest();
    function ConsumerA() {
      const cal = useCalendar(null, '2026-06-01', '2026-06-30');
      return (
        <button
          type="button"
          onClick={() =>
            void cal.saveEvent({
              title: 'Cross-view block',
              startTime: '2026-06-10T09:00:00.000Z',
              endTime: '2026-06-10T10:00:00.000Z',
              allDay: false,
              category: 'deep_work',
            })
          }
        >
          Add in A
        </button>
      );
    }
    function ConsumerB() {
      const cal = useCalendar(null, '2026-06-01', '2026-06-30');
      return <div data-testid="consumer-b-count">{cal.events.length}</div>;
    }

    render(
      <>
        <ConsumerA />
        <ConsumerB />
      </>,
    );
    expect(screen.getByTestId('consumer-b-count').textContent).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: 'Add in A' }));
    await waitFor(() => expect(screen.getByTestId('consumer-b-count').textContent).toBe('1'));
  });

  it('maps Google Calendar popup errors to actionable messages', () => {
    expect(getReadableCalendarAuthError({ code: 'auth/popup-blocked' })).toMatch(/allow popups/i);
    expect(getReadableCalendarAuthError({ code: 'auth/popup-closed-by-user' })).toMatch(/closed before granting/i);
  });

  it('supports QuickCreatePopover save and expanding to More options', async () => {
    const onQuickSave = vi.fn().mockResolvedValue(undefined);
    const onMoreOptions = vi.fn();
    render(
      <LanguageProvider>
        <QuickCreatePopover
          anchor={null}
          startIso="2026-06-10T09:00:00.000Z"
          endIso="2026-06-10T10:30:00.000Z"
          locale="en-GB"
          googleConnected
          onQuickSave={onQuickSave}
          onMoreOptions={onMoreOptions}
          onClose={vi.fn()}
        />
      </LanguageProvider>,
    );

    const input = screen.getByPlaceholderText('Add title');
    fireEvent.change(input, { target: { value: 'Deep Writing Block' } });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    expect(onMoreOptions).toHaveBeenCalledWith(expect.objectContaining({ title: 'Deep Writing Block' }));

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(onQuickSave).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Deep Writing Block', syncToGoogle: true }),
      ),
    );
  });

  it('prompts inline confirmation in EventDetailPopover before deleting a Google event', async () => {
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const onChangeStatus = vi.fn().mockResolvedValue(undefined);
    const ev = makeGoogleEvent();

    render(
      <LanguageProvider>
        <EventDetailPopover
          event={ev}
          anchor={null}
          goals={[]}
          projects={[]}
          habits={[]}
          locale="en-GB"
          hasScheduleConflict={false}
          onEdit={vi.fn()}
          onDelete={onDelete}
          onChangeStatus={onChangeStatus}
          onOpenConflict={vi.fn()}
          onClose={vi.fn()}
        />
      </LanguageProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Completed' }));
    await waitFor(() => expect(onChangeStatus).toHaveBeenCalledWith('gcal-1', 'completed'));

    fireEvent.click(screen.getByRole('button', { name: 'Delete event' }));
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete from Google' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('gcal-1', true));
  });

  it('renders Schedule view and MiniCalendarSidebar interactions', () => {
    const onToggleComplete = vi.fn();
    const onCreateNew = vi.fn();
    const ev = makeGoogleEvent({ title: 'Morning Standup' });

    render(
      <LanguageProvider>
        <MiniCalendarSidebar
          activeDateKey="2026-06-10"
          todayKey="2026-06-10"
          events={[ev]}
          connection={{
            connected: true,
            mode: 'client_oauth',
            status: 'connected',
            email: 'alex@example.com',
            defaultCalendarId: 'primary',
            selectedCalendarIds: ['primary'],
            calendars: [{ id: 'primary', summary: 'Primary', primary: true }],
            syncEnabled: true,
            serverConfigured: false,
            canCreateSecondaryCalendar: false,
            lastSyncedAt: null,
            lastError: null,
            scopes: [],
          }}
          filters={DEFAULT_CALENDAR_FILTERS}
          goals={[]}
          hiddenCalendarIds={new Set()}
          plannedHours="1.0"
          executedHours="0.0"
          executionRatePct={0}
          conflictCount={0}
          onSelectDate={vi.fn()}
          onCreateNew={onCreateNew}
          onToggleGoogleCalendar={vi.fn()}
          onToggleSource={vi.fn()}
          onToggleCategory={vi.fn()}
          onSetGoalFilter={vi.fn()}
          onToggleConflictsOnly={vi.fn()}
          onToggleShowCompleted={vi.fn()}
          onResetFilters={vi.fn()}
        />
        <CalendarScheduleView
          activeDateKey="2026-06-10"
          todayKey="2026-06-10"
          events={[ev]}
          conflictingIds={new Set()}
          goals={[]}
          projects={[]}
          locale="en-GB"
          onSelectEvent={vi.fn()}
          onToggleComplete={onToggleComplete}
          onCreateOnDate={vi.fn()}
        />
      </LanguageProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(onCreateNew).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Morning Standup')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }));
    expect(onToggleComplete).toHaveBeenCalledWith(ev, 'completed');
  });
});
