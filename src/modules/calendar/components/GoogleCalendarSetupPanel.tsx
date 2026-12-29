import { Check, RefreshCw } from 'lucide-react';
import { cx } from '../../../components/ui';
import { useLanguage } from '../../../context/LanguageContext';
import type { CalendarConnectionPublic } from '../types';

interface GoogleCalendarSetupPanelProps {
  userEmail?: string | null;
  connection: CalendarConnectionPublic;
  eventCount: number;
  connecting: boolean;
  syncing: boolean;
  error?: string;
  notice?: string;
  compact?: boolean;
  onConnect: (preferServerOAuth: boolean) => void;
  onSync: () => void;
  onDisconnect?: () => void;
  onToggleCalendar?: (calendarId: string) => void;
  onChangeDefaultCalendar?: (calendarId: string) => void;
}

type StepState = 'done' | 'active' | 'warning' | 'pending';

function stateLabel(state: StepState, l: (en: string, id: string) => string): string {
  switch (state) {
    case 'done':
      return l('Ready', 'Siap');
    case 'active':
      return l('Action needed', 'Perlu tindakan');
    case 'warning':
      return l('Session only', 'Hanya sesi ini');
    case 'pending':
      return l('Waiting', 'Menunggu');
  }
}

export function GoogleCalendarSetupPanel({
  userEmail,
  connection,
  eventCount,
  connecting,
  syncing,
  error,
  notice,
  compact = false,
  onConnect,
  onSync,
  onDisconnect,
  onToggleCalendar,
  onChangeDefaultCalendar,
}: GoogleCalendarSetupPanelProps) {
  const { locale, l } = useLanguage();

  const hasAccount = Boolean(userEmail);
  const isConnected = connection.connected;
  const hasSynced = Boolean(connection.lastSyncedAt);
  const isServerPersistent = isConnected && connection.mode === 'server_oauth';
  const activeError = error || connection.lastError || '';

  const selectedCalendars = connection.calendars.filter(c =>
    connection.selectedCalendarIds.includes(c.id),
  );
  const selectedCalendarSummary = selectedCalendars.length > 0
    ? selectedCalendars.map(c => c.summary).join(', ')
    : connection.defaultCalendarId;

  const step1State: StepState = hasAccount ? 'done' : 'active';
  const step2State: StepState = isConnected
    ? 'done'
    : connection.status === 'revoked' || Boolean(activeError)
      ? 'active'
      : hasAccount
        ? 'active'
        : 'pending';
  const step3State: StepState = isConnected && hasSynced
    ? 'done'
    : isConnected
      ? 'active'
      : 'pending';
  const step4State: StepState = isServerPersistent
    ? 'done'
    : connection.serverConfigured
      ? 'pending'
      : isConnected
        ? 'warning'
        : 'pending';
  const step5State: StepState = activeError
    ? 'active'
    : isConnected && hasSynced
      ? 'done'
      : 'pending';

  const lastSyncFormatted = connection.lastSyncedAt
    ? new Date(connection.lastSyncedAt).toLocaleString(locale, {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : l('Not synced yet', 'Belum disinkronkan');

  return (
    <section
      className={cx('cal-setup-panel', compact && 'is-compact')}
      aria-label={l('Google Calendar setup and connection status', 'Panduan dan status koneksi Google Calendar')}
    >
      <div className="cal-setup-head">
        <div>
          <div className="eyebrow">{l('google calendar integration', 'integrasi google calendar')}</div>
          <h3>
            {isConnected
              ? l('Connected to Google Calendar', 'Terhubung ke Google Calendar')
              : l('Connect your Google Calendar in 5 steps', 'Hubungkan Google Calendar dalam 5 langkah')}
          </h3>
        </div>
        <div className="cal-setup-status-pill" data-state={activeError ? 'error' : isConnected ? 'connected' : 'disconnected'}>
          {activeError
            ? l('Needs attention', 'Perlu perhatian')
            : isConnected
              ? isServerPersistent
                ? l('Persistent sync', 'Sinkron persisten')
                : l('Connected (session)', 'Terhubung (sesi)')
              : l('Not connected', 'Belum terhubung')}
        </div>
      </div>

      <ol className="cal-setup-steps">
        <li className={cx('cal-setup-step', `is-${step1State}`)}>
          <span className="cal-setup-index" aria-hidden="true">
            {step1State === 'done' ? <Check size={12} /> : '1'}
          </span>
          <div className="cal-setup-body">
            <div className="cal-setup-row">
              <strong>{l('Google account detected', 'Akun Google terdeteksi')}</strong>
              <span className="cal-micro-tag">{stateLabel(step1State, l)}</span>
            </div>
            <p>
              {hasAccount
                ? l(
                    `Signed into InPursuit as ${userEmail}. Sign-in confirms your identity only and does not automatically grant calendar access.`,
                    `Masuk ke InPursuit sebagai ${userEmail}. Login hanya memverifikasi identitas dan tidak otomatis memberi izin kalender.`,
                  )
                : l(
                    'Sign in with Google to pair your account, or continue in local mode with manual time blocks.',
                    'Masuk dengan Google untuk menautkan akun, atau lanjutkan dalam mode lokal dengan blok waktu manual.',
                  )}
            </p>
          </div>
        </li>

        <li className={cx('cal-setup-step', `is-${step2State}`)}>
          <span className="cal-setup-index" aria-hidden="true">
            {step2State === 'done' ? <Check size={12} /> : '2'}
          </span>
          <div className="cal-setup-body">
            <div className="cal-setup-row">
              <strong>{l('Calendar authorization', 'Otorisasi kalender')}</strong>
              <span className="cal-micro-tag">{stateLabel(step2State, l)}</span>
            </div>
            <p>
              {isConnected
                ? l(
                    `Authorized read/write event access for ${connection.email ?? userEmail ?? 'your Google account'}.`,
                    `Izin baca/kelola acara aktif untuk ${connection.email ?? userEmail ?? 'akun Google Anda'}.`,
                  )
                : l(
                    'InPursuit needs separate Google Calendar permission to list your calendars and sync events (calendar.events & calendar.calendarlist.readonly).',
                    'InPursuit memerlukan izin Google Calendar terpisah untuk melihat daftar kalender dan menyinkronkan acara.',
                  )}
            </p>
            {!isConnected && (
              <div className="cal-setup-actions">
                <button
                  type="button"
                  className="cal-btn is-primary"
                  disabled={connecting}
                  onClick={() => onConnect(connection.serverConfigured)}
                >
                  {connecting
                    ? l('Authorizing…', 'Mengotorisasi…')
                    : l('Connect Google Calendar', 'Hubungkan Google Calendar')}
                </button>
              </div>
            )}
          </div>
        </li>

        <li className={cx('cal-setup-step', `is-${step3State}`)}>
          <span className="cal-setup-index" aria-hidden="true">
            {step3State === 'done' ? <Check size={12} /> : '3'}
          </span>
          <div className="cal-setup-body">
            <div className="cal-setup-row">
              <strong>{l('Initial synchronization', 'Sinkronisasi awal')}</strong>
              <span className="cal-micro-tag">{stateLabel(step3State, l)}</span>
            </div>
            <p>
              {isConnected
                ? hasSynced
                  ? l(
                      `Pulled from ${selectedCalendarSummary} (${eventCount} event(s) currently loaded for -30 to +90 days).`,
                      `Ditarik dari ${selectedCalendarSummary} (${eventCount} acara aktif untuk rentang -30 s.d. +90 hari).`,
                    )
                  : l(
                      'Select the calendar(s) you want to import and trigger Sync now.',
                      'Pilih kalender yang ingin diimpor lalu tekan Sinkron sekarang.',
                    )
                : l(
                    'As soon as you approve access, InPursuit imports events from your primary calendar automatically.',
                    'Begitu izin disetujui, InPursuit langsung mengimpor acara dari kalender utama Anda.',
                  )}
            </p>
            {isConnected && !compact && connection.calendars.length > 0 && onToggleCalendar && (
              <div className="cal-settings-list">
                {onChangeDefaultCalendar && (
                  <label className="settings-note" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span>{l('Default calendar for new InPursuit blocks', 'Kalender default untuk blok baru InPursuit')}</span>
                    <select
                      className="settings-field-input"
                      value={connection.defaultCalendarId}
                      onChange={e => onChangeDefaultCalendar(e.target.value)}
                    >
                      {connection.calendars.map(cal => (
                        <option key={cal.id} value={cal.id}>
                          {cal.summary}{cal.primary ? ` (${l('Primary', 'Utama')})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {connection.calendars.map(cal => (
                  <label key={cal.id} className="cal-settings-item">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={connection.selectedCalendarIds.includes(cal.id)}
                        onChange={() => onToggleCalendar(cal.id)}
                      />
                      {cal.summary}
                    </span>
                    {cal.primary && <span className="cal-micro-tag is-lime">{l('Primary', 'Utama')}</span>}
                  </label>
                ))}
              </div>
            )}
          </div>
        </li>

        <li className={cx('cal-setup-step', `is-${step4State}`)}>
          <span className="cal-setup-index" aria-hidden="true">
            {step4State === 'done' ? <Check size={12} /> : '4'}
          </span>
          <div className="cal-setup-body">
            <div className="cal-setup-row">
              <strong>{l('Persistent synchronization', 'Sinkronisasi persisten')}</strong>
              <span className={cx('cal-micro-tag', step4State === 'warning' && 'is-amber')}>
                {stateLabel(step4State, l)}
              </span>
            </div>
            <p>
              {isServerPersistent
                ? l(
                    'Server-side background sync is active with encrypted token storage.',
                    'Sinkronisasi latar belakang server aktif dengan penyimpanan token terenkripsi.',
                  )
                : connection.serverConfigured
                  ? l(
                      'Server-side OAuth is ready. Connecting will keep your calendar synced across reloads.',
                      'OAuth server siap. Menghubungkan akan menjaga kalender tetap tersinkron setelah muat ulang.',
                    )
                  : l(
                      'Server OAuth & encryption variables are not configured on this deployment yet, so live sync stays active in this browser session only (reconnect after reloading).',
                      'Variabel OAuth & enkripsi server belum dikonfigurasi pada deployment ini, sehingga sinkronisasi aktif selama sesi browser ini saja (hubungkan ulang setelah muat ulang).',
                    )}
            </p>
          </div>
        </li>

        <li className={cx('cal-setup-step', `is-${step5State}`)}>
          <span className="cal-setup-index" aria-hidden="true">
            {step5State === 'done' ? <Check size={12} /> : '5'}
          </span>
          <div className="cal-setup-body">
            <div className="cal-setup-row">
              <strong>{l('Connection status', 'Status koneksi')}</strong>
              <span className="cal-micro-tag">{stateLabel(step5State, l)}</span>
            </div>
            <div className="cal-status-grid">
              <div>
                <span>{l('Account', 'Akun')}</span>
                <b>{connection.email ?? userEmail ?? '—'}</b>
              </div>
              <div>
                <span>{l('Selected calendar', 'Kalender dipilih')}</span>
                <b>{isConnected ? selectedCalendarSummary : '—'}</b>
              </div>
              <div>
                <span>{l('Last sync', 'Sinkron terakhir')}</span>
                <b>{lastSyncFormatted}</b>
              </div>
              <div>
                <span>{l('Loaded events', 'Acara dimuat')}</span>
                <b>{eventCount}</b>
              </div>
            </div>
          </div>
        </li>
      </ol>

      {activeError && (
        <div className="cal-banner is-error" role="alert">
          <span>{activeError}</span>
        </div>
      )}

      {notice && !activeError && (
        <div className="cal-banner is-notice" role="status">
          <span>{notice}</span>
        </div>
      )}

      {isConnected && (
        <div className="cal-setup-actions">
          <button
            type="button"
            className="cal-btn is-primary"
            disabled={syncing}
            onClick={onSync}
          >
            <RefreshCw size={13} className={syncing ? 'animate-spin' : undefined} />
            {syncing ? l('Syncing…', 'Menyinkronkan…') : l('Sync now', 'Sinkron sekarang')}
          </button>
          <button
            type="button"
            className="cal-btn"
            disabled={connecting}
            onClick={() => onConnect(connection.serverConfigured)}
          >
            {l('Reconnect', 'Hubungkan ulang')}
          </button>
          {onDisconnect && (
            <button type="button" className="cal-btn is-danger" onClick={onDisconnect}>
              {l('Disconnect', 'Putuskan')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
