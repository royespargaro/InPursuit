import { useMemo } from 'react';
import { useLanguage } from '../../../context/LanguageContext';
import { useCalendar } from '../hooks/useCalendar';
import { localDateKeyFallback, shiftDateKeyDays } from '../utils/timeUtilsHelper';
import { GoogleCalendarSetupPanel } from './GoogleCalendarSetupPanel';
import '../calendar.css';

interface GoogleCalendarSettingsProps {
  userId?: string | null;
  userEmail?: string | null;
}

export function GoogleCalendarSettings({ userId, userEmail }: GoogleCalendarSettingsProps) {
  const { l } = useLanguage();
  const today = useMemo(() => localDateKeyFallback(), []);
  const end = useMemo(() => shiftDateKeyDays(today, 30), [today]);
  const calendar = useCalendar(userId ?? null, today, end);
  const { connection } = calendar;

  const toggleCalendar = (calId: string) => {
    const current = connection.selectedCalendarIds;
    const exists = current.includes(calId);
    const next = exists ? current.filter(id => id !== calId) : [...current, calId];
    if (next.length === 0) return;
    void calendar.updatePreferences({ selectedCalendarIds: next });
  };

  return (
    <div className="settings-backup-box" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <GoogleCalendarSetupPanel
        userEmail={userEmail}
        connection={connection}
        eventCount={calendar.events.length}
        connecting={calendar.connecting}
        syncing={calendar.syncing}
        error={calendar.error}
        notice={calendar.notice}
        onConnect={preferServer => void calendar.connectGoogle(preferServer)}
        onSync={() => void calendar.syncNow(false)}
        onDisconnect={() => void calendar.disconnectGoogle()}
        onToggleCalendar={toggleCalendar}
        onChangeDefaultCalendar={calId => void calendar.updatePreferences({ defaultCalendarId: calId })}
      />
      <p className="settings-note" style={{ margin: 0, opacity: 0.78 }}>
        {l(
          'Permissions: read calendar list and manage events only. To use a dedicated "InPursuit" calendar, create it in Google Calendar and select it above.',
          'Izin: baca daftar kalender dan kelola acara saja. Untuk memakai kalender "InPursuit" terpisah, buat di Google Calendar lalu pilih di atas.',
        )}
      </p>
    </div>
  );
}
