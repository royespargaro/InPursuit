export type CalendarWorkspaceView = 'day' | 'week' | 'month' | 'schedule';

export type CalendarSource = 'inpursuit' | 'google' | 'local';

export type ExecutionStatus = 'planned' | 'in_progress' | 'completed' | 'skipped' | 'missed';

export type CalendarCategory =
  | 'deep_work'
  | 'meeting'
  | 'habit'
  | 'task'
  | 'review'
  | 'personal'
  | 'break'
  | 'external';

export type RecurrenceFrequency = 'none' | 'daily' | 'weekdays' | 'weekly';

export interface CalendarRecurrence {
  frequency: RecurrenceFrequency;
  interval?: number;
  byWeekdays?: number[]; // 0 = Sun .. 6 = Sat
  until?: string; // YYYY-MM-DD
  rrule?: string;
}

export type CalendarSyncStatus = 'local_only' | 'synced' | 'pending_push' | 'conflict' | 'error';

export type CalendarAuthMode = 'disconnected' | 'client_oauth' | 'server_oauth';

export interface CalendarConflictSnapshot {
  title: string;
  description?: string;
  location?: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  timeZone: string;
  updatedAt: string;
  etag?: string;
}

export interface CalendarEvent {
  id: string;
  userId?: string | null;
  source: CalendarSource;
  googleEventId?: string | null;
  googleCalendarId?: string | null;
  googleHtmlLink?: string | null;
  etag?: string | null;

  title: string;
  description?: string;
  location?: string;

  startTime: string; // ISO 8601 timestamp
  endTime: string; // ISO 8601 timestamp
  allDay: boolean;
  timeZone: string;

  category: CalendarCategory;
  executionStatus: ExecutionStatus;
  completedAt?: string | null;

  linkedGoalId?: string | null;
  linkedProjectId?: string | null;
  linkedTaskId?: string | null;
  linkedHabitId?: string | null;

  recurrence?: CalendarRecurrence | null;
  recurringEventId?: string | null;
  isVirtualInstance?: boolean;
  instanceDateKey?: string;

  color?: string | null;
  remindersMinutes?: number[];

  syncStatus: CalendarSyncStatus;
  syncConflict?: {
    remote: CalendarConflictSnapshot;
    detectedAt: string;
    reason: 'concurrent_edit' | 'remote_deleted';
  } | null;
  deleted?: boolean;
  lastSyncedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CalendarListEntry {
  id: string;
  summary: string;
  description?: string;
  primary?: boolean;
  backgroundColor?: string;
  timeZone?: string;
  accessRole?: 'owner' | 'writer' | 'reader' | 'freeBusyReader';
  selected?: boolean;
}

export interface CalendarConnectionPublic {
  connected: boolean;
  mode: CalendarAuthMode;
  status: 'connected' | 'disconnected' | 'revoked' | 'error' | 'unconfigured';
  email?: string | null;
  defaultCalendarId: string;
  selectedCalendarIds: string[];
  calendars: CalendarListEntry[];
  syncEnabled: boolean;
  serverConfigured: boolean;
  canCreateSecondaryCalendar: boolean;
  lastSyncedAt?: string | null;
  lastSyncStats?: {
    pulled: number;
    pushed: number;
    conflicts: number;
    eventCount: number;
  } | null;
  lastError?: string | null;
  scopes: string[];
}

export interface ScheduleConflict {
  id: string;
  eventAId: string;
  eventBId: string;
  eventATitle: string;
  eventBTitle: string;
  overlapStart: string;
  overlapEnd: string;
  overlapMinutes: number;
}

export interface CalendarSyncResult {
  pulled: number;
  pushed: number;
  deleted: number;
  conflicts: number;
  fullSyncReset: boolean;
  syncedAt: string;
  events: CalendarEvent[];
  errors: string[];
}

export interface CalendarFilterState {
  search: string;
  calendarIds: string[];
  categories: CalendarCategory[];
  sources: CalendarSource[];
  executionStatuses: ExecutionStatus[];
  goalId: string;
  projectId: string;
  showCompleted: boolean;
  showConflictsOnly: boolean;
}

export interface RecurringRoutineTemplate {
  id: string;
  title: string;
  category: CalendarCategory;
  startHour: number;
  startMinute: number;
  durationMinutes: number;
  frequency: Exclude<RecurrenceFrequency, 'none'>;
  byWeekdays?: number[];
  linkedGoalId?: string | null;
  linkedProjectId?: string | null;
  linkedHabitId?: string | null;
  description?: string;
}

export interface TimeBlockSuggestion {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  category: CalendarCategory;
  reason: string;
  linkedGoalId?: string | null;
  linkedProjectId?: string | null;
  linkedTaskId?: string | null;
  linkedHabitId?: string | null;
}

export const CALENDAR_CATEGORY_META: Record<
  CalendarCategory,
  { labelEn: string; labelId: string; color: string }
> = {
  deep_work: { labelEn: 'Deep work', labelId: 'Fokus dalam', color: '#d4ff3a' },
  meeting: { labelEn: 'Meeting', labelId: 'Rapat', color: '#5c8cff' },
  habit: { labelEn: 'Habit', labelId: 'Kebiasaan', color: '#8ab4a0' },
  task: { labelEn: 'Task', labelId: 'Tugas', color: '#f59e0b' },
  review: { labelEn: 'Review', labelId: 'Evaluasi', color: '#e6ff74' },
  personal: { labelEn: 'Personal', labelId: 'Pribadi', color: '#c4b5fd' },
  break: { labelEn: 'Break', labelId: 'Istirahat', color: '#9ba3b0' },
  external: { labelEn: 'Google event', labelId: 'Acara Google', color: '#6b93ff' },
};

export const EXECUTION_STATUS_META: Record<
  ExecutionStatus,
  { labelEn: string; labelId: string }
> = {
  planned: { labelEn: 'Planned', labelId: 'Direncanakan' },
  in_progress: { labelEn: 'In progress', labelId: 'Berjalan' },
  completed: { labelEn: 'Completed', labelId: 'Selesai' },
  skipped: { labelEn: 'Skipped', labelId: 'Dilewati' },
  missed: { labelEn: 'Missed', labelId: 'Terlewat' },
};

export const DEFAULT_CALENDAR_FILTERS: CalendarFilterState = {
  search: '',
  calendarIds: [],
  categories: [],
  sources: [],
  executionStatuses: [],
  goalId: '',
  projectId: '',
  showCompleted: true,
  showConflictsOnly: false,
};

export const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
] as const;
