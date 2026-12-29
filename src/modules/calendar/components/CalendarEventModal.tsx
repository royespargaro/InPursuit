import { useState, type FormEvent } from 'react';
import { ExternalLink } from 'lucide-react';
import { Field, Modal } from '../../../components/ui';
import { useLanguage } from '../../../context/LanguageContext';
import type { Goal, Habit, Project, Task } from '../../../types';
import type { CalendarEventDraft } from '../hooks/useCalendar';
import {
  CALENDAR_CATEGORY_META,
  EXECUTION_STATUS_META,
  type CalendarCategory,
  type CalendarEvent,
  type CalendarListEntry,
  type ExecutionStatus,
  type RecurrenceFrequency,
} from '../types';
import { getUserTimeZone } from '../utils/timeUtils';

interface CalendarEventModalProps {
  event?: CalendarEvent | null;
  initialStartIso?: string;
  initialEndIso?: string;
  initialTitle?: string;
  initialCategory?: CalendarCategory;
  goals: Goal[];
  projects: Project[];
  tasks: Task[];
  habits: Habit[];
  calendars: CalendarListEntry[];
  defaultCalendarId: string;
  googleConnected: boolean;
  onSave: (draft: CalendarEventDraft) => Promise<void>;
  onDelete: (eventId: string, deleteFromGoogle: boolean) => Promise<void>;
  onOpenConflict?: (event: CalendarEvent) => void;
  onClose: () => void;
}

function toLocalInputValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function CalendarEventModal({
  event,
  initialStartIso,
  initialEndIso,
  initialTitle,
  initialCategory,
  goals,
  projects,
  tasks,
  habits,
  calendars,
  defaultCalendarId,
  googleConnected,
  onSave,
  onDelete,
  onOpenConflict,
  onClose,
}: CalendarEventModalProps) {
  const { language, l } = useLanguage();
  const baseStart = event?.startTime ?? initialStartIso ?? new Date().toISOString();
  const baseEnd = event?.endTime ?? initialEndIso ?? new Date(new Date(baseStart).getTime() + 60 * 60_000).toISOString();

  const [title, setTitle] = useState(event?.title ?? initialTitle ?? '');
  const [description, setDescription] = useState(event?.description ?? '');
  const [location, setLocation] = useState(event?.location ?? '');
  const [allDay, setAllDay] = useState(event?.allDay ?? false);
  const [startVal, setStartVal] = useState(event?.allDay ? baseStart.slice(0, 10) : toLocalInputValue(baseStart));
  const [endVal, setEndVal] = useState(event?.allDay ? baseEnd.slice(0, 10) : toLocalInputValue(baseEnd));
  const [category, setCategory] = useState<CalendarCategory>(event?.category ?? initialCategory ?? 'deep_work');
  const [executionStatus, setExecutionStatus] = useState<ExecutionStatus>(event?.executionStatus ?? 'planned');
  const [linkedGoalId, setLinkedGoalId] = useState(event?.linkedGoalId ?? '');
  const [linkedProjectId, setLinkedProjectId] = useState(event?.linkedProjectId ?? '');
  const [linkedTaskId, setLinkedTaskId] = useState(event?.linkedTaskId ?? '');
  const [linkedHabitId, setLinkedHabitId] = useState(event?.linkedHabitId ?? '');
  const [frequency, setFrequency] = useState<RecurrenceFrequency>(event?.recurrence?.frequency ?? 'none');
  const [googleCalendarId, setGoogleCalendarId] = useState(event?.googleCalendarId ?? defaultCalendarId);
  const [syncToGoogle, setSyncToGoogle] = useState(
    Boolean(event?.googleEventId) || (googleConnected && !event),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Explicit confirmation states for modifying or deleting Google Calendar events
  const [pendingGoogleConfirm, setPendingGoogleConfirm] = useState<'save' | 'delete' | null>(null);

  const isExistingGoogle = Boolean(event?.googleEventId);
  const baseEventId = event?.isVirtualInstance && event.recurringEventId ? event.recurringEventId : event?.id;

  const buildDraft = (): CalendarEventDraft | null => {
    const trimmed = title.trim();
    if (!trimmed) {
      setError(l('Please enter an event title.', 'Masukkan judul acara.'));
      return null;
    }
    const startIso = allDay ? `${startVal}T00:00:00.000Z` : new Date(startVal).toISOString();
    const endIso = allDay ? `${endVal || startVal}T00:00:00.000Z` : new Date(endVal).toISOString();
    if (Number.isNaN(new Date(startIso).getTime()) || Number.isNaN(new Date(endIso).getTime())) {
      setError(l('Enter valid start and end times.', 'Masukkan waktu mulai dan selesai yang valid.'));
      return null;
    }
    if (new Date(endIso).getTime() < new Date(startIso).getTime()) {
      setError(l('End time must be after start time.', 'Waktu selesai harus setelah waktu mulai.'));
      return null;
    }
    return {
      id: baseEventId,
      title: trimmed,
      description,
      location,
      startTime: startIso,
      endTime: endIso,
      allDay,
      timeZone: getUserTimeZone(),
      category,
      executionStatus,
      linkedGoalId: linkedGoalId || null,
      linkedProjectId: linkedProjectId || null,
      linkedTaskId: linkedTaskId || null,
      linkedHabitId: linkedHabitId || null,
      googleCalendarId: syncToGoogle ? googleCalendarId : null,
      recurrence: frequency === 'none' ? null : { frequency },
      syncToGoogle: syncToGoogle && googleConnected,
    };
  };

  const commitSave = async () => {
    const draft = buildDraft();
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      await onSave(draft);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : l('Could not save event.', 'Gagal menyimpan acara.'));
    } finally {
      setBusy(false);
      setPendingGoogleConfirm(null);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!buildDraft()) return;
    // Require explicit user confirmation before overwriting/updating an existing Google Calendar event
    if (isExistingGoogle && syncToGoogle && googleConnected && !pendingGoogleConfirm) {
      setPendingGoogleConfirm('save');
      return;
    }
    void commitSave();
  };

  const handleDeleteClick = () => {
    if (!baseEventId) return;
    if (isExistingGoogle && googleConnected) {
      setPendingGoogleConfirm('delete');
      return;
    }
    setBusy(true);
    void onDelete(baseEventId, false).finally(() => {
      setBusy(false);
      onClose();
    });
  };

  const confirmDelete = (alsoDeleteGoogle: boolean) => {
    if (!baseEventId) return;
    setBusy(true);
    void onDelete(baseEventId, alsoDeleteGoogle).finally(() => {
      setBusy(false);
      setPendingGoogleConfirm(null);
      onClose();
    });
  };

  return (
    <Modal
      eyebrow={event ? l('edit schedule block', 'ubah blok jadwal') : l('new time block', 'blok waktu baru')}
      title={event ? event.title : l('Create event or time block', 'Buat acara atau blok waktu')}
      onClose={onClose}
    >
      <form className="cal-form-grid" onSubmit={handleSubmit}>
        {event?.syncStatus === 'conflict' && event.syncConflict && onOpenConflict && (
          <div className="cal-banner is-error cal-form-full">
            <span>{l('This event has a sync conflict with Google Calendar.', 'Acara ini mengalami konflik sinkronisasi dengan Google Calendar.')}</span>
            <button type="button" className="cal-btn" onClick={() => onOpenConflict(event)}>
              {l('Resolve conflict', 'Selesaikan konflik')}
            </button>
          </div>
        )}

        <div className="cal-form-full">
          <Field label={l('Title', 'Judul')}>
            <input
              type="text"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder={l('Deep work: ship milestone', 'Fokus dalam: selesaikan tonggak')}
              maxLength={200}
              required
            />
          </Field>
        </div>

        <Field label={l('Start', 'Mulai')}>
          <input
            type={allDay ? 'date' : 'datetime-local'}
            value={startVal}
            onChange={e => setStartVal(e.target.value)}
            required
          />
        </Field>

        <Field label={l('End', 'Selesai')}>
          <input
            type={allDay ? 'date' : 'datetime-local'}
            value={endVal}
            onChange={e => setEndVal(e.target.value)}
            required
          />
        </Field>

        <Field label={l('Category', 'Kategori')}>
          <select value={category} onChange={e => setCategory(e.target.value as CalendarCategory)}>
            {Object.entries(CALENDAR_CATEGORY_META).map(([key, meta]) => (
              <option key={key} value={key}>
                {language === 'id' ? meta.labelId : meta.labelEn}
              </option>
            ))}
          </select>
        </Field>

        <Field label={l('Execution status', 'Status eksekusi')}>
          <select value={executionStatus} onChange={e => setExecutionStatus(e.target.value as ExecutionStatus)}>
            {Object.entries(EXECUTION_STATUS_META).map(([key, meta]) => (
              <option key={key} value={key}>
                {language === 'id' ? meta.labelId : meta.labelEn}
              </option>
            ))}
          </select>
        </Field>

        <Field label={l('Repeat', 'Pengulangan')}>
          <select value={frequency} onChange={e => setFrequency(e.target.value as RecurrenceFrequency)}>
            <option value="none">{l('Does not repeat', 'Tidak berulang')}</option>
            <option value="daily">{l('Daily', 'Setiap hari')}</option>
            <option value="weekdays">{l('Weekdays (Mon–Fri)', 'Hari kerja (Sen–Jum)')}</option>
            <option value="weekly">{l('Weekly', 'Mingguan')}</option>
          </select>
        </Field>

        <Field label={l('Location', 'Lokasi')}>
          <input
            type="text"
            value={location}
            onChange={e => setLocation(e.target.value)}
            placeholder={l('Optional', 'Opsional')}
          />
        </Field>

        <Field label={l('Linked goal', 'Terkait tujuan')}>
          <select value={linkedGoalId} onChange={e => setLinkedGoalId(e.target.value)}>
            <option value="">{l('None', 'Tidak ada')}</option>
            {goals.map(g => (
              <option key={g.id} value={g.id}>{g.title}</option>
            ))}
          </select>
        </Field>

        <Field label={l('Linked project', 'Terkait proyek')}>
          <select value={linkedProjectId} onChange={e => setLinkedProjectId(e.target.value)}>
            <option value="">{l('None', 'Tidak ada')}</option>
            {projects.map(p => (
              <option key={p.id} value={p.id}>{p.title}</option>
            ))}
          </select>
        </Field>

        <Field label={l('Linked task', 'Terkait tugas')}>
          <select value={linkedTaskId} onChange={e => setLinkedTaskId(e.target.value)}>
            <option value="">{l('None', 'Tidak ada')}</option>
            {tasks.filter(t => t.status === 'todo' || t.id === linkedTaskId).map(t => (
              <option key={t.id} value={t.id}>{t.title}</option>
            ))}
          </select>
        </Field>

        <Field label={l('Linked habit', 'Terkait kebiasaan')}>
          <select value={linkedHabitId} onChange={e => setLinkedHabitId(e.target.value)}>
            <option value="">{l('None', 'Tidak ada')}</option>
            {habits.filter(h => h.active || h.id === linkedHabitId).map(h => (
              <option key={h.id} value={h.id}>{h.name}</option>
            ))}
          </select>
        </Field>

        <div className="cal-form-full">
          <Field label={l('Notes', 'Catatan')}>
            <textarea
              rows={2}
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder={l('Context or definition of done', 'Konteks atau definisi selesai')}
            />
          </Field>
        </div>

        <div className="cal-form-full" style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'center' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: '0.82rem' }}>
            <input
              type="checkbox"
              checked={allDay}
              onChange={e => {
                const nextAllDay = e.target.checked;
                setAllDay(nextAllDay);
                if (nextAllDay) {
                  setStartVal(startVal.slice(0, 10));
                  setEndVal(endVal.slice(0, 10));
                } else {
                  setStartVal(`${startVal.slice(0, 10)}T09:00`);
                  setEndVal(`${endVal.slice(0, 10)}T10:00`);
                }
              }}
            />
            {l('All-day event', 'Acara seharian')}
          </label>

          {googleConnected && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: '0.82rem' }}>
              <input
                type="checkbox"
                checked={syncToGoogle}
                onChange={e => setSyncToGoogle(e.target.checked)}
              />
              {l('Sync with Google Calendar', 'Sinkronkan dengan Google Calendar')}
            </label>
          )}
        </div>

        {googleConnected && syncToGoogle && calendars.length > 0 && (
          <div className="cal-form-full">
            <Field label={l('Destination calendar', 'Kalender tujuan')}>
              <select value={googleCalendarId} onChange={e => setGoogleCalendarId(e.target.value)}>
                {calendars.map(cal => (
                  <option key={cal.id} value={cal.id}>
                    {cal.summary}{cal.primary ? ' (Primary)' : ''}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}

        {pendingGoogleConfirm === 'save' && (
          <div className="cal-confirm-box cal-form-full" role="alert">
            <span>
              {l(
                'Confirm update: saving will overwrite this event inside your connected Google Calendar.',
                'Konfirmasi pembaruan: menyimpan akan menimpa acara ini di Google Calendar Anda.',
              )}
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="cal-btn" onClick={() => setPendingGoogleConfirm(null)}>
                {l('Cancel', 'Batal')}
              </button>
              <button type="button" className="cal-btn is-primary" disabled={busy} onClick={() => void commitSave()}>
                {l('Update Google event', 'Perbarui acara Google')}
              </button>
            </div>
          </div>
        )}

        {pendingGoogleConfirm === 'delete' && (
          <div className="cal-confirm-box cal-form-full" role="alert">
            <span>
              {l(
                'This event is linked to Google Calendar. Choose whether to delete it only in InPursuit or also remove it from Google Calendar.',
                'Acara ini terhubung ke Google Calendar. Pilih hapus hanya di InPursuit atau juga hapus dari Google Calendar.',
              )}
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button type="button" className="cal-btn" onClick={() => setPendingGoogleConfirm(null)}>
                {l('Cancel', 'Batal')}
              </button>
              <button type="button" className="cal-btn" disabled={busy} onClick={() => confirmDelete(false)}>
                {l('Remove locally only', 'Hapus lokal saja')}
              </button>
              <button type="button" className="cal-btn is-danger" disabled={busy} onClick={() => confirmDelete(true)}>
                {l('Delete from Google Calendar', 'Hapus dari Google Calendar')}
              </button>
            </div>
          </div>
        )}

        {error && <p className="settings-error cal-form-full" role="alert">{error}</p>}

        <div className="modal-actions cal-form-full" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {event && (
              <button type="button" className="cal-btn is-danger" disabled={busy} onClick={handleDeleteClick}>
                {l('Delete', 'Hapus')}
              </button>
            )}
            {event?.googleHtmlLink && /^https:\/\//.test(event.googleHtmlLink) && (
              <a
                className="cal-btn"
                href={event.googleHtmlLink}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink size={13} /> Google
              </a>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="cal-btn" onClick={onClose}>{l('Cancel', 'Batal')}</button>
            <button type="submit" className="cal-btn is-primary" disabled={busy}>
              {busy ? l('Saving…', 'Menyimpan…') : l('Save block', 'Simpan blok')}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
