import type { Note, Todo } from '../types';
import { getCurrentNowISO, parseLocalDate, toYYYYMMDD } from '../utils/date';
import type { ChatToolCall } from '../composables/useChatStream';

const pad2 = (value: number | string): string => String(value).padStart(2, '0');

/**
 * Normalize model-provided date/time values into the local
 * YYYY-MM-DDTHH:mm format used by the app.
 */
export function normalizeAIDateTime(raw?: string, now: Date = new Date()): string | undefined {
  const value = (raw || '').trim();
  if (!value) return undefined;
  if (/^(现在|当前时刻|此刻|马上|立即|now)$/i.test(value)) {
    return getCurrentNowISO(now);
  }

  const localDate = value.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (localDate) {
    return `${localDate[1]}-${pad2(localDate[2])}-${pad2(localDate[3])}T00:00`;
  }

  const localDateTime = value.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T\s](\d{1,2}):(\d{2})(?::\d{2})?$/,
  );
  if (localDateTime) {
    return `${localDateTime[1]}-${pad2(localDateTime[2])}-${pad2(localDateTime[3])}T${pad2(localDateTime[4])}:${pad2(localDateTime[5])}`;
  }

  const chineseDateTime = value.match(
    /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2})[:：](\d{1,2}))?$/,
  );
  if (chineseDateTime) {
    return `${chineseDateTime[1]}-${pad2(chineseDateTime[2])}-${pad2(chineseDateTime[3])}T${pad2(chineseDateTime[4] || '0')}:${pad2(chineseDateTime[5] || '0')}`;
  }

  const parsed = parseLocalDate(value);
  if (parsed) {
    return `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}T${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}`;
  }
  return undefined;
}

export function validateTaskTimeRange(
  startTime?: string,
  dueDate?: string,
  now: Date = new Date(),
): string | undefined {
  const nowStr = getCurrentNowISO(now);
  if (startTime && startTime < nowStr) return '开始时间不能早于当前时间';
  const effectiveStart = startTime || nowStr;
  if (dueDate && dueDate < effectiveStart) return '结束时间不能早于开始时间';
  return undefined;
}

export function parseDSMLToolCalls(text: string): ChatToolCall[] {
  const calls: ChatToolCall[] = [];
  const invokeRegex = /<[|｜]DSML[|｜]invoke\s+name="([^"]+)">([\s\S]*?)<\/[|｜]DSML[|｜]invoke>/g;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = invokeRegex.exec(text)) !== null) {
    const name = match[1];
    const body = match[2];
    const paramRegex = /<[|｜]DSML[|｜]parameter\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/[|｜]DSML[|｜]parameter>/g;
    const args: Record<string, string> = {};
    let pMatch: RegExpExecArray | null;
    while ((pMatch = paramRegex.exec(body)) !== null) {
      args[pMatch[1]] = pMatch[2].trim();
    }
    calls.push({
      id: `call_dsml_${Date.now()}_${idx++}`,
      type: 'function',
      function: {
        name,
        arguments: JSON.stringify(args),
      },
    });
  }
  return calls;
}

export function normalizeTaskName(s: string): string {
  return s
    .replace(/[「」【】“”"'\s\t`·]/g, '')
    .replace(/(任务|待办|事项|便笺|便签)$/, '')
    .toLowerCase();
}

export interface DateBounds {
  start: string;
  end: string;
}

/**
 * Resolve named periods (`today`, `yesterday`, `tomorrow`, `this_week`, `last_7_days`,
 * `this_month`) or explicit `YYYY-MM-DD` strings into `[start, end]` local date bounds.
 */
export function resolveDateRangeBounds(
  range?: string,
  now: Date = new Date(),
  explicitStart?: string,
  explicitEnd?: string,
): DateBounds | null {
  const sExplicit = (explicitStart || '').trim();
  const eExplicit = (explicitEnd || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(sExplicit) || /^\d{4}-\d{2}-\d{2}$/.test(eExplicit)) {
    const s = /^\d{4}-\d{2}-\d{2}$/.test(sExplicit) ? sExplicit : eExplicit;
    const e = /^\d{4}-\d{2}-\d{2}$/.test(eExplicit) ? eExplicit : sExplicit;
    return s <= e ? { start: s, end: e } : { start: e, end: s };
  }

  const key = (range || '').trim().toLowerCase();
  if (!key || key === 'all') return null;

  const todayStr = toYYYYMMDD(now);

  if (key === 'today' || key === '今天') {
    return { start: todayStr, end: todayStr };
  }
  if (key === 'yesterday' || key === '昨天') {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    const yStr = toYYYYMMDD(d);
    return { start: yStr, end: yStr };
  }
  if (key === 'tomorrow' || key === '明天') {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    const tStr = toYYYYMMDD(d);
    return { start: tStr, end: tStr };
  }
  if (key === 'this_week' || key === '本周') {
    const dayOfWeek = now.getDay() || 7; // 1 (Mon) to 7 (Sun)
    const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (dayOfWeek - 1));
    const sun = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (7 - dayOfWeek));
    return { start: toYYYYMMDD(mon), end: toYYYYMMDD(sun) };
  }
  if (key === 'last_7_days' || key === '近7天' || key === '最近7天') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
    return { start: toYYYYMMDD(start), end: todayStr };
  }
  if (key === 'this_month' || key === '本月') {
    const yyyy = now.getFullYear();
    const mm = pad2(now.getMonth() + 1);
    const lastDay = new Date(yyyy, now.getMonth() + 1, 0).getDate();
    return { start: `${yyyy}-${mm}-01`, end: `${yyyy}-${mm}-${pad2(lastDay)}` };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
    return { start: key, end: key };
  }
  return null;
}

export function matchesDateRange(
  t: Todo,
  dateRange?: string,
  now: Date = new Date(),
  explicitStart?: string,
  explicitEnd?: string,
): boolean {
  const bounds = resolveDateRangeBounds(dateRange, now, explicitStart, explicitEnd);
  if (!bounds) return true;

  const { start: rangeStart, end: rangeEnd } = bounds;
  const taskStart = toYYYYMMDD(t.startTime);
  const taskDue = toYYYYMMDD(t.dueDate);
  const taskCompleted = toYYYYMMDD(t.completedAt);

  if (t.completed && taskCompleted) {
    if (taskCompleted >= rangeStart && taskCompleted <= rangeEnd) return true;
  }

  if (taskStart && taskDue) {
    return taskStart <= rangeEnd && taskDue >= rangeStart;
  }
  if (taskStart && !taskDue) {
    return taskStart <= rangeEnd;
  }
  if (!taskStart && taskDue) {
    return taskDue >= rangeStart;
  }
  return true;
}

export function formatTodoDetail(t: Todo) {
  return {
    id: t.id,
    title: t.title,
    description: t.description || undefined,
    category: t.category || '默认',
    completed: t.completed,
    status: t.completed ? '已完成' : '待办进行中',
    startTime: t.startTime || undefined,
    dueDate: t.dueDate || undefined,
    timeText: t.timeText || undefined,
    completedAt: t.completedAt || undefined,
    gitUrl: t.gitUrl || undefined,
  };
}

export function formatNoteDetail(n: Note) {
  return {
    id: n.id,
    title: n.title || '无标题便笺',
    content: n.content || '',
    color: n.color || undefined,
    pinned: n.pinned,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    convertedTodoId: n.convertedTodoId || undefined,
  };
}

export interface MatchResult<T> {
  match?: T;
  ambiguous?: boolean;
  candidates?: T[];
}

export function findMatchingTasks(tasks: Todo[], query: string): MatchResult<Todo> {
  if (!query) return {};
  const raw = query.trim();
  const byId = tasks.find((x) => x.id === raw);
  if (byId) return { match: byId };

  const cleanQ = normalizeTaskName(raw);
  if (!cleanQ) return {};

  const exactMatches = tasks.filter((x) => normalizeTaskName(x.title) === cleanQ);
  if (exactMatches.length === 1) return { match: exactMatches[0] };
  if (exactMatches.length > 1) return { ambiguous: true, candidates: exactMatches };

  const partialMatches = tasks.filter((x) => {
    const cleanT = normalizeTaskName(x.title);
    if (!cleanT) return false;
    return cleanT.includes(cleanQ) || cleanQ.includes(cleanT);
  });
  if (partialMatches.length === 1) return { match: partialMatches[0] };
  if (partialMatches.length > 1) return { ambiguous: true, candidates: partialMatches };

  return {};
}

export function findMatchingNotes(notes: Note[], query: string): MatchResult<Note> {
  if (!query) return {};
  const raw = query.trim();
  const byId = notes.find((x) => x.id === raw);
  if (byId) return { match: byId };

  const cleanQ = normalizeTaskName(raw);
  if (!cleanQ) return {};

  const exactMatches = notes.filter((x) => normalizeTaskName(x.title) === cleanQ);
  if (exactMatches.length === 1) return { match: exactMatches[0] };
  if (exactMatches.length > 1) return { ambiguous: true, candidates: exactMatches };

  const partialMatches = notes.filter((x) => {
    const cleanT = normalizeTaskName(x.title);
    const body = (x.content || '').toLowerCase();
    return (cleanT && (cleanT.includes(cleanQ) || cleanQ.includes(cleanT))) || body.includes(cleanQ);
  });
  if (partialMatches.length === 1) return { match: partialMatches[0] };
  if (partialMatches.length > 1) return { ambiguous: true, candidates: partialMatches };

  return {};
}
