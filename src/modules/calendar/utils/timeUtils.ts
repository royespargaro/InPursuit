import type { CalendarEvent, CalendarRecurrence } from '../types';

export function getUserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function pad2(n: number): string {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

export function toDateKey(date: Date, timeZone?: string): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || getUserTimeZone(),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = formatter.formatToParts(date);
    const y = parts.find(p => p.type === 'year')?.value ?? String(date.getFullYear());
    const m = parts.find(p => p.type === 'month')?.value ?? pad2(date.getMonth() + 1);
    const d = parts.find(p => p.type === 'day')?.value ?? pad2(date.getDate());
    return `${y}-${m}-${d}`;
  } catch {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }
}

export function parseDateKey(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

export function shiftDateKeyDays(dateKey: string, deltaDays: number): string {
  const d = parseDateKey(dateKey);
  d.setDate(d.getDate() + deltaDays);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function shiftDateKeyMonths(dateKey: string, deltaMonths: number): string {
  const d = parseDateKey(dateKey);
  const originalDay = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + deltaMonths);
  const maxDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(originalDay, maxDay));
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Returns ISO Monday-start week date keys (7 days) containing dateKey.
 */
export function getWeekDateKeys(dateKey: string, weekStartsOn: 0 | 1 = 1): string[] {
  const d = parseDateKey(dateKey);
  const dow = d.getDay();
  const offset = (dow - weekStartsOn + 7) % 7;
  const start = shiftDateKeyDays(dateKey, -offset);
  return Array.from({ length: 7 }, (_, i) => shiftDateKeyDays(start, i));
}

/**
 * Returns 42 (6x7) date keys covering the full month grid containing dateKey.
 */
export function getMonthGridDateKeys(dateKey: string, weekStartsOn: 0 | 1 = 1): string[] {
  const d = parseDateKey(dateKey);
  const firstOfMonth = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-01`;
  const firstDate = parseDateKey(firstOfMonth);
  const offset = (firstDate.getDay() - weekStartsOn + 7) % 7;
  const start = shiftDateKeyDays(firstOfMonth, -offset);
  return Array.from({ length: 42 }, (_, i) => shiftDateKeyDays(start, i));
}

export function startOfDayIso(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 0, 0, 0, 0).toISOString();
}

export function endOfDayIso(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 23, 59, 59, 999).toISOString();
}

export function buildLocalDateTimeIso(dateKey: string, hour: number, minute: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, hour, minute, 0, 0).toISOString();
}

export function getMinutesSinceMidnight(iso: string, timeZone?: string): number {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 0;
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone || getUserTimeZone(),
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(date);
    const h = Number(parts.find(p => p.type === 'hour')?.value ?? '0') % 24;
    const m = Number(parts.find(p => p.type === 'minute')?.value ?? '0');
    return h * 60 + m;
  } catch {
    return date.getHours() * 60 + date.getMinutes();
  }
}

export function formatTimeShort(iso: string, timeZone?: string, locale = 'en-GB'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--';
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone: timeZone || getUserTimeZone(),
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
}

export function formatDurationLabel(startIso: string, endIso: string): string {
  const ms = Math.max(0, new Date(endIso).getTime() - new Date(startIso).getTime());
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem === 0 ? `${h}h` : `${h}h ${rem}m`;
}

export function eventDurationMinutes(event: Pick<CalendarEvent, 'startTime' | 'endTime' | 'allDay'>): number {
  if (event.allDay) return 0;
  const ms = new Date(event.endTime).getTime() - new Date(event.startTime).getTime();
  return Math.max(0, Math.round(ms / 60000));
}

export function eventOverlapsDate(event: CalendarEvent, dateKey: string, timeZone?: string): boolean {
  const tz = timeZone || event.timeZone || getUserTimeZone();
  if (event.allDay) {
    const startKey = event.startTime.slice(0, 10);
    const rawEndKey = event.endTime.slice(0, 10);
    const endKey = rawEndKey > startKey ? shiftDateKeyDays(rawEndKey, -1) : startKey;
    return dateKey >= startKey && dateKey <= endKey;
  }
  const eventStartKey = toDateKey(new Date(event.startTime), tz);
  const eventEndDate = new Date(event.endTime);
  const eventEndAdjusted = new Date(eventEndDate.getTime() - 1);
  const eventEndKey = toDateKey(eventEndAdjusted.getTime() >= new Date(event.startTime).getTime() ? eventEndAdjusted : eventEndDate, tz);
  return dateKey >= eventStartKey && dateKey <= eventEndKey;
}

export function toGoogleRRule(recurrence?: CalendarRecurrence | null): string[] | undefined {
  if (!recurrence || recurrence.frequency === 'none') return undefined;
  if (recurrence.rrule) {
    return [recurrence.rrule.startsWith('RRULE:') ? recurrence.rrule : `RRULE:${recurrence.rrule}`];
  }
  const parts: string[] = [];
  if (recurrence.frequency === 'daily') {
    parts.push('FREQ=DAILY');
  } else if (recurrence.frequency === 'weekdays') {
    parts.push('FREQ=WEEKLY', 'BYDAY=MO,TU,WE,TH,FR');
  } else if (recurrence.frequency === 'weekly') {
    parts.push('FREQ=WEEKLY');
    if (recurrence.byWeekdays?.length) {
      const codes = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
      parts.push(`BYDAY=${recurrence.byWeekdays.map(d => codes[((d % 7) + 7) % 7]).join(',')}`);
    }
  }
  if (recurrence.interval && recurrence.interval > 1) {
    parts.push(`INTERVAL=${Math.round(recurrence.interval)}`);
  }
  if (recurrence.until && /^\d{4}-\d{2}-\d{2}$/.test(recurrence.until)) {
    parts.push(`UNTIL=${recurrence.until.replace(/-/g, '')}T235959Z`);
  }
  return parts.length ? [`RRULE:${parts.join(';')}`] : undefined;
}

export function parseGoogleRRule(recurrenceLines?: string[] | null): CalendarRecurrence | null {
  if (!recurrenceLines?.length) return null;
  const line = recurrenceLines.find(item => item.toUpperCase().startsWith('RRULE:'));
  if (!line) return null;
  const raw = line.slice(6).toUpperCase();
  const map = new Map<string, string>();
  for (const part of raw.split(';')) {
    const [k, v] = part.split('=');
    if (k && v) map.set(k.trim(), v.trim());
  }
  const freq = map.get('FREQ');
  const byDay = map.get('BYDAY');
  const dayCodeMap: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  const byWeekdays = byDay
    ? byDay.split(',').map(code => dayCodeMap[code.slice(-2)]).filter(n => n !== undefined)
    : undefined;
  const untilRaw = map.get('UNTIL');
  const until = untilRaw && /^\d{8}/.test(untilRaw)
    ? `${untilRaw.slice(0, 4)}-${untilRaw.slice(4, 6)}-${untilRaw.slice(6, 8)}`
    : undefined;
  const intervalRaw = Number(map.get('INTERVAL'));
  const interval = Number.isInteger(intervalRaw) && intervalRaw > 1 ? intervalRaw : undefined;

  if (freq === 'DAILY') {
    return { frequency: 'daily', interval, until, rrule: raw };
  }
  if (freq === 'WEEKLY') {
    const isWeekdays =
      byWeekdays?.length === 5 && [1, 2, 3, 4, 5].every(d => byWeekdays.includes(d));
    return {
      frequency: isWeekdays ? 'weekdays' : 'weekly',
      interval,
      byWeekdays,
      until,
      rrule: raw,
    };
  }
  return { frequency: 'none', rrule: raw };
}

/**
 * Expands locally recurring InPursuit events into virtual instances inside [rangeStartKey, rangeEndKey].
 * External Google recurring events already come expanded via singleEvents=true.
 */
export function expandRecurringEvents(
  events: CalendarEvent[],
  rangeStartKey: string,
  rangeEndKey: string,
  maxInstancesPerEvent = 120,
): CalendarEvent[] {
  const expanded: CalendarEvent[] = [];

  for (const event of events) {
    if (event.deleted) continue;
    const rec = event.recurrence;
    if (!rec || rec.frequency === 'none' || event.source === 'google') {
      expanded.push(event);
      continue;
    }

    const baseDateKey = event.allDay
      ? event.startTime.slice(0, 10)
      : toDateKey(new Date(event.startTime), event.timeZone);
    const startMs = new Date(event.startTime).getTime();
    const durationMs = Math.max(60_000, new Date(event.endTime).getTime() - startMs);
    const interval = Math.max(1, rec.interval ?? 1);
    const effectiveEnd = rec.until && rec.until < rangeEndKey ? rec.until : rangeEndKey;
    const startDay = baseDateKey > rangeStartKey ? baseDateKey : rangeStartKey;

    if (effectiveEnd < startDay) continue;

    let count = 0;
    let cursor = startDay;
    const baseDate = parseDateKey(baseDateKey);
    const baseDow = baseDate.getDay();

    while (cursor <= effectiveEnd && count < maxInstancesPerEvent) {
      const curDate = parseDateKey(cursor);
      const diffDays = Math.round((curDate.getTime() - baseDate.getTime()) / 86_400_000);
      const dow = curDate.getDay();
      let matches = false;

      if (diffDays >= 0) {
        if (rec.frequency === 'daily') {
          matches = diffDays % interval === 0;
        } else if (rec.frequency === 'weekdays') {
          matches = dow >= 1 && dow <= 5;
        } else if (rec.frequency === 'weekly') {
          const allowed = rec.byWeekdays?.length ? rec.byWeekdays : [baseDow];
          const weeksDiff = Math.floor(diffDays / 7);
          matches = allowed.includes(dow) && weeksDiff % interval === 0;
        }
      }

      if (matches) {
        if (cursor === baseDateKey) {
          expanded.push(event);
        } else {
          const instanceStart = event.allDay
            ? `${cursor}T00:00:00.000Z`
            : (() => {
                const orig = new Date(event.startTime);
                const target = new Date(
                  curDate.getFullYear(),
                  curDate.getMonth(),
                  curDate.getDate(),
                  orig.getHours(),
                  orig.getMinutes(),
                  0,
                  0,
                );
                return target.toISOString();
              })();
          const instanceEnd = event.allDay
            ? `${shiftDateKeyDays(cursor, 1)}T00:00:00.000Z`
            : new Date(new Date(instanceStart).getTime() + durationMs).toISOString();
          expanded.push({
            ...event,
            id: `${event.id}::${cursor}`,
            recurringEventId: event.id,
            isVirtualInstance: true,
            instanceDateKey: cursor,
            startTime: instanceStart,
            endTime: instanceEnd,
          });
        }
        count += 1;
      }

      cursor = shiftDateKeyDays(cursor, 1);
    }
  }

  return expanded.sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export interface PositionedEvent {
  event: CalendarEvent;
  topPct: number;
  heightPct: number;
  column: number;
  totalColumns: number;
  startMinutes: number;
  endMinutes: number;
}

/**
 * Computes side-by-side column positions for overlapping timed events on a single day.
 */
export function layoutDayEvents(
  events: CalendarEvent[],
  dateKey: string,
  timeZone?: string,
  dayStartHour = 0,
  dayEndHour = 24,
): PositionedEvent[] {
  const timed = events
    .filter(e => !e.allDay && !e.deleted && eventOverlapsDate(e, dateKey, timeZone))
    .map(event => {
      const tz = timeZone || event.timeZone || getUserTimeZone();
      const eventStartKey = toDateKey(new Date(event.startTime), tz);
      const startMinutes = eventStartKey < dateKey ? 0 : getMinutesSinceMidnight(event.startTime, tz);
      const endDate = new Date(event.endTime);
      const endKey = toDateKey(new Date(Math.max(new Date(event.startTime).getTime(), endDate.getTime() - 1)), tz);
      const rawEnd = endKey > dateKey ? 1440 : getMinutesSinceMidnight(event.endTime, tz);
      const endMinutes = Math.max(startMinutes + 15, rawEnd === 0 && endKey === dateKey ? 1440 : rawEnd);
      return { event, startMinutes, endMinutes };
    })
    .sort((a, b) => a.startMinutes - b.startMinutes || b.endMinutes - a.endMinutes);

  const windowStart = dayStartHour * 60;
  const windowSpan = Math.max(60, (dayEndHour - dayStartHour) * 60);

  // Cluster overlapping events
  const clusters: Array<typeof timed> = [];
  let currentCluster: typeof timed = [];
  let clusterEnd = -1;

  for (const item of timed) {
    if (currentCluster.length === 0 || item.startMinutes < clusterEnd) {
      currentCluster.push(item);
      clusterEnd = Math.max(clusterEnd, item.endMinutes);
    } else {
      clusters.push(currentCluster);
      currentCluster = [item];
      clusterEnd = item.endMinutes;
    }
  }
  if (currentCluster.length > 0) clusters.push(currentCluster);

  const result: PositionedEvent[] = [];

  for (const cluster of clusters) {
    const columnEnds: number[] = [];
    const assigned = cluster.map(item => {
      let col = columnEnds.findIndex(end => end <= item.startMinutes);
      if (col === -1) {
        col = columnEnds.length;
        columnEnds.push(item.endMinutes);
      } else {
        columnEnds[col] = item.endMinutes;
      }
      return { ...item, column: col };
    });
    const totalColumns = Math.max(1, columnEnds.length);

    for (const item of assigned) {
      const clampedStart = Math.max(windowStart, item.startMinutes);
      const clampedEnd = Math.min(windowStart + windowSpan, Math.max(clampedStart + 15, item.endMinutes));
      const topPct = ((clampedStart - windowStart) / windowSpan) * 100;
      const heightPct = Math.max(2.2, ((clampedEnd - clampedStart) / windowSpan) * 100);
      result.push({
        event: item.event,
        topPct,
        heightPct,
        column: item.column,
        totalColumns,
        startMinutes: item.startMinutes,
        endMinutes: item.endMinutes,
      });
    }
  }

  return result;
}
