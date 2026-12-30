import type { Todo } from '../types';

/**
 * Parse date strings safely in local timezone.
 * Standard `new Date("YYYY-MM-DD")` parses as UTC midnight, which shifts a day
 * backward in negative UTC offsets; handle date-only strings as local midnight.
 */
export function parseLocalDate(dateValue?: string | Date): Date | null {
  if (!dateValue) return null;
  if (dateValue instanceof Date) {
    return isNaN(dateValue.getTime()) ? null : dateValue;
  }
  const trimmed = dateValue.trim();
  if (!trimmed) return null;

  const dateOnly = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (dateOnly) {
    const d = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 0, 0, 0, 0);
    return isNaN(d.getTime()) ? null : d;
  }

  const d = new Date(trimmed);
  return isNaN(d.getTime()) ? null : d;
}

export function toYYYYMMDD(dateValue?: string | Date): string {
  const d = parseLocalDate(dateValue);
  if (!d) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function formatLocalTimeHHmm(dateValue: string | Date): string {
  const d = parseLocalDate(dateValue);
  if (!d) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function toLocalDateTimeInput(dateValue?: string | Date): string {
  const d = parseLocalDate(dateValue);
  if (!d) return '';
  return `${toYYYYMMDD(d)}T${formatLocalTimeHHmm(d)}`;
}

export function getCurrentNowISO(now: Date = new Date()): string {
  return `${toYYYYMMDD(now)}T${formatLocalTimeHHmm(now)}`;
}

export function isTodayTask(todo: Todo, now: Date): boolean {
  const todayStr = toYYYYMMDD(now);
  const startDateStr = toYYYYMMDD(todo.startTime);
  const dueDateStr = toYYYYMMDD(todo.dueDate);

  if (startDateStr && dueDateStr && startDateStr <= dueDateStr) {
    if (todayStr >= startDateStr && todayStr <= dueDateStr) {
      return true;
    }
    if (todayStr > dueDateStr) {
      return !todo.completed;
    }
    return false;
  }

  const primaryDateStr = startDateStr || dueDateStr;

  if (primaryDateStr) {
    if (primaryDateStr === todayStr) {
      return true;
    }
    if (primaryDateStr > todayStr) {
      return false;
    }
    if (primaryDateStr < todayStr) {
      return !todo.completed;
    }
  }

  if (todo.completed) {
    const completedDateStr = toYYYYMMDD(todo.completedAt);
    if (completedDateStr) {
      return completedDateStr === todayStr;
    }
  }

  return true;
}

/**
 * Returns the number of full calendar days a pending task is overdue (>= 1),
 * or 0 if completed, undated, or not yet past its due/start date.
 */
export function getOverdueDays(todo: Todo, now: Date = new Date()): number {
  if (todo.completed) return 0;
  const targetStr = toYYYYMMDD(todo.dueDate) || toYYYYMMDD(todo.startTime);
  if (!targetStr) return 0;
  const todayStr = toYYYYMMDD(now);
  if (targetStr >= todayStr) return 0;

  const targetDate = parseLocalDate(targetStr);
  const todayDate = parseLocalDate(todayStr);
  if (!targetDate || !todayDate) return 0;
  const diffMs = todayDate.getTime() - targetDate.getTime();
  return Math.max(1, Math.round(diffMs / (24 * 60 * 60 * 1000)));
}

/** Human friendly timestamp for notes: 今天 14:32 / 昨天 09:10 / 12月3日 14:32 / 2025年12月3日 */
export function formatNoteTimestamp(dateValue?: string | Date, now: Date = new Date()): string {
  const d = parseLocalDate(dateValue);
  if (!d) return '';
  const hhmm = formatLocalTimeHHmm(d);
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  if (sameDay(d, now)) return `今天 ${hhmm}`;

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(d, yesterday)) return `昨天 ${hhmm}`;

  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hhmm}`;
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}
