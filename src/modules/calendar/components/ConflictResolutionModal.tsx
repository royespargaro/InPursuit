import { Modal } from '../../../components/ui';
import { useLanguage } from '../../../context/LanguageContext';
import type { CalendarEvent } from '../types';
import { formatTimeShort, toDateKey } from '../utils/timeUtils';

interface ConflictResolutionModalProps {
  event: CalendarEvent;
  onResolve: (eventId: string, resolution: 'keep_local' | 'accept_remote') => Promise<void>;
  onClose: () => void;
}

export function ConflictResolutionModal({
  event,
  onResolve,
  onClose,
}: ConflictResolutionModalProps) {
  const { locale, l } = useLanguage();
  const conflict = event.syncConflict;
  if (!conflict) return null;

  return (
    <Modal
      eyebrow={l('sync conflict', 'konflik sinkronisasi')}
      title={event.title}
      onClose={onClose}
    >
      <p className="settings-note" style={{ marginTop: 0 }}>
        {conflict.reason === 'remote_deleted'
          ? l(
              'This event was deleted in Google Calendar while you had pending edits in InPursuit. Your execution history and links stay preserved if you keep the local version.',
              'Acara ini dihapus di Google Calendar saat ada perubahan lokal di InPursuit. Status eksekusi dan tautan tetap terjaga jika Anda mempertahankan versi lokal.',
            )
          : l(
              'Both InPursuit and Google Calendar modified this event. Choose which schedule version to keep. Your InPursuit execution status and entity links are always preserved.',
              'InPursuit dan Google Calendar sama-sama mengubah acara ini. Pilih versi jadwal yang dipertahankan. Status eksekusi dan tautan InPursuit selalu terjaga.',
            )}
      </p>

      <div className="cal-conflict-compare">
        <div className="cal-conflict-col">
          <h4>{l('InPursuit version', 'Versi InPursuit')}</h4>
          <strong>{event.title}</strong>
          <small>
            {toDateKey(new Date(event.startTime), event.timeZone)} ·{' '}
            {formatTimeShort(event.startTime, event.timeZone, locale)}–{formatTimeShort(event.endTime, event.timeZone, locale)}
          </small>
          {event.location && <small>{event.location}</small>}
          <button
            type="button"
            className="cal-btn is-primary"
            style={{ marginTop: 8 }}
            onClick={() => void onResolve(event.id, 'keep_local').then(onClose)}
          >
            {l('Keep InPursuit version', 'Pertahankan versi InPursuit')}
          </button>
        </div>

        <div className="cal-conflict-col">
          <h4>{l('Google Calendar version', 'Versi Google Calendar')}</h4>
          {conflict.reason === 'remote_deleted' ? (
            <strong>{l('Deleted in Google Calendar', 'Dihapus di Google Calendar')}</strong>
          ) : (
            <>
              <strong>{conflict.remote.title}</strong>
              <small>
                {toDateKey(new Date(conflict.remote.startTime), conflict.remote.timeZone)} ·{' '}
                {formatTimeShort(conflict.remote.startTime, conflict.remote.timeZone, locale)}–{formatTimeShort(conflict.remote.endTime, conflict.remote.timeZone, locale)}
              </small>
              {conflict.remote.location && <small>{conflict.remote.location}</small>}
            </>
          )}
          <button
            type="button"
            className="cal-btn"
            style={{ marginTop: 8 }}
            onClick={() => void onResolve(event.id, 'accept_remote').then(onClose)}
          >
            {conflict.reason === 'remote_deleted'
              ? l('Confirm removal', 'Konfirmasi penghapusan')
              : l('Accept Google version', 'Terima versi Google')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
