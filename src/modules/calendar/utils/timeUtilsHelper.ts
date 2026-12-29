export {
  buildLocalDateTimeIso,
  getMonthGridDateKeys,
  getWeekDateKeys,
  parseDateKey,
  shiftDateKeyDays,
  shiftDateKeyMonths,
  toDateKey,
} from './timeUtils';

export function localDateKeyFallback(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
