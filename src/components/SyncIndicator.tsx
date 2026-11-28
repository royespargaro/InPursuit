import { useLanguage } from '../context/LanguageContext';
import type { SyncErrorKind, SyncStatus } from '../types';

interface SyncIndicatorProps {
  syncStatus: SyncStatus;
  syncErrorKind?: SyncErrorKind;
  lastSyncedAt: string | null;
  pendingSync: boolean;
  pendingChangesCount?: number;
  onRetry: () => void;
  onOpenSettings: () => void;
}

const formatShortTime = (iso: string | null, locale: string) => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
};

export function SyncIndicator({
  syncStatus,
  syncErrorKind = 'none',
  lastSyncedAt,
  pendingSync,
  pendingChangesCount = 0,
  onRetry,
  onOpenSettings,
}: SyncIndicatorProps) {
  const { locale, l } = useLanguage();

  let dotClass = 'status-dot';
  let label = l('Local workspace · saved on device', 'Ruang kerja lokal · tersimpan di perangkat');
  let actionLabel: string | null = null;
  let actionFn: (() => void) | null = null;
  const queued = Math.max(pendingChangesCount, pendingSync ? 1 : 0);

  if (syncStatus === 'hydrating') {
    dotClass = 'status-dot syncing';
    label = l('Connecting to cloud…', 'Menghubungkan ke cloud…');
  } else if (syncStatus === 'syncing') {
    dotClass = 'status-dot syncing';
    label = queued > 1
      ? l(`Syncing ${queued} changes…`, `Menyinkronkan ${queued} perubahan…`)
      : l('Syncing changes…', 'Menyinkronkan perubahan…');
  } else if (syncStatus === 'synced') {
    dotClass = 'status-dot synced';
    const time = formatShortTime(lastSyncedAt, locale);
    label = time ? l(`Synced · ${time}`, `Tersinkron · ${time}`) : l('Synced to cloud', 'Tersinkron ke cloud');
  } else if (syncStatus === 'offline') {
    dotClass = 'status-dot offline';
    label = pendingSync
      ? l(`Offline · ${queued} queued`, `Luring · ${queued} antre`)
      : l('Offline · saved locally', 'Luring · tersimpan lokal');
  } else if (syncStatus === 'error') {
    dotClass = 'status-dot error';
    if (syncErrorKind === 'quota-exceeded') {
      label = queued > 0
        ? l(`Sync paused (quota) · ${queued} local`, `Sinkron jeda (kuota) · ${queued} lokal`)
        : l('Sync paused (quota) · saved locally', 'Sinkron jeda (kuota) · tersimpan lokal');
      actionLabel = l('Retry', 'Coba lagi');
      actionFn = onRetry;
    } else if (syncErrorKind === 'auth-unverified') {
      label = l('Verify email to sync · saved locally', 'Verifikasi email untuk sinkron · tersimpan lokal');
      actionLabel = l('Settings', 'Pengaturan');
      actionFn = onOpenSettings;
    } else if (syncErrorKind === 'auth-expired') {
      label = l('Session expired · sign in again', 'Sesi berakhir · masuk lagi');
      actionLabel = l('Settings', 'Pengaturan');
      actionFn = onOpenSettings;
    } else if (syncErrorKind === 'permission-denied') {
      label = l('Sync rejected · saved locally', 'Sinkron ditolak · tersimpan lokal');
      actionLabel = l('Retry', 'Coba lagi');
      actionFn = onRetry;
    } else {
      label = queued > 0
        ? l(`Sync failed · ${queued} pending`, `Sinkron gagal · ${queued} tertunda`)
        : l('Sync failed · saved locally', 'Sinkron gagal · tersimpan lokal');
      actionLabel = l('Retry', 'Coba lagi');
      actionFn = onRetry;
    }
  } else if (syncStatus === 'conflict') {
    dotClass = 'status-dot error';
    label = l('Sync conflict · action needed', 'Konflik sinkron · perlu tindakan');
    actionLabel = l('Resolve', 'Selesaikan');
    actionFn = onOpenSettings;
  } else if (syncStatus === 'deleting') {
    dotClass = 'status-dot syncing';
    label = l('Deleting account…', 'Menghapus akun…');
  }

  return (
    <div className="local-note" role="status" aria-live="polite">
      <span className={dotClass} aria-hidden="true" />
      <span className="sync-label-text">{label}</span>
      {actionLabel && actionFn && (
        <button type="button" className="sync-retry-btn" onClick={actionFn}>
          {actionLabel}
        </button>
      )}
    </div>
  );
}
