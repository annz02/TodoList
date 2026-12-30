import { computed, ref } from 'vue';
import type { Ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import type { Todo } from '../types';
import { isTodayTask, parseLocalDate, toYYYYMMDD } from '../utils/date';

// ---------------------------------------------------------------------------
// Time / date helpers
// ---------------------------------------------------------------------------

export const getTodayDateStr = (now: Date = new Date()): string => toYYYYMMDD(now);

/** Returns the YYYY-MM-DD string for today + days (negative for past days). */
export const getDateStrOffset = (days: number, now: Date = new Date()): string => {
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  return toYYYYMMDD(d);
};

/** Robust date-string-to-YYYYMMDD converter (handles 今天/明天/M月D日/ISO/...). */
export function getYYYYMMDD(dateStr?: string): string {
  if (!dateStr) return '';
  const today = new Date();
  if (dateStr.includes('今天')) {
    return getTodayDateStr(today);
  }
  if (dateStr.includes('昨天')) {
    return getDateStrOffset(-1, today);
  }
  if (dateStr.includes('明天')) {
    return getDateStrOffset(1, today);
  }
  const ymd = dateStr.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }
  const md = dateStr.match(/(\d{1,2})[月/-](\d{1,2})/);
  if (md) {
    return `${today.getFullYear()}-${md[1].padStart(2, '0')}-${md[2].padStart(2, '0')}`;
  }
  const parsed = parseLocalDate(dateStr);
  if (parsed) {
    return toYYYYMMDD(parsed);
  }
  return dateStr;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface GitFetchResult {
  status: 'found' | 'empty' | 'error';
  commits?: string;
  /** True when commits were filtered to the current git author; false means the fallback listed everyone. */
  authorFiltered?: boolean;
  msg?: string;
}

interface GenericGitUrlInfo {
  baseUrl: string;
  hostname: string;
  owner: string;
  repo: string;
}

export interface TodayTaskStats {
  todayTasks: Todo[];
  completedToday: Todo[];
  pendingToday: Todo[];
  completionRate: number;
}

// ---------------------------------------------------------------------------
// Git helpers
// ---------------------------------------------------------------------------

function parseWebGitUrl(url: string): GenericGitUrlInfo | null {
  const trimmed = url.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) return null;
  try {
    const u = new URL(trimmed);
    const pathname = u.pathname.replace(/\.git$/i, '').replace(/\/+$/, '');
    const segments = pathname.split('/').filter(Boolean);
    let clean = [...segments];
    const keyIdx = clean.findIndex((s) => ['commits', 'src', 'branches', 'tree', 'blob'].includes(s.toLowerCase()));
    if (keyIdx !== -1) clean = clean.slice(0, keyIdx);
    if (clean.length >= 2) {
      let owner = clean[clean.length - 2];
      if (owner === 'repos' && clean.length >= 3) owner = clean[clean.length - 3];
      return {
        baseUrl: u.origin,
        hostname: u.hostname.toLowerCase(),
        owner,
        repo: clean[clean.length - 1],
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

function getLocalRangeBoundsISO(startDateStr: string, endDateStr: string): { since: string; until: string } {
  const ms = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDateStr);
  const me = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endDateStr);
  if (!ms || !me) {
    return { since: `${startDateStr}T00:00:00Z`, until: `${endDateStr}T23:59:59Z` };
  }
  const start = new Date(Number(ms[1]), Number(ms[2]) - 1, Number(ms[3]), 0, 0, 0, 0);
  const end = new Date(Number(me[1]), Number(me[2]) - 1, Number(me[3]), 23, 59, 59, 999);
  return { since: start.toISOString(), until: end.toISOString() };
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 8000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWebGitCommits(
  webInfo: GenericGitUrlInfo,
  startDateStr: string,
  endDateStr: string,
): Promise<GitFetchResult> {
  const { since: sinceISO, until: untilISO } = getLocalRangeBoundsISO(startDateStr, endDateStr);
  const isRange = startDateStr !== endDateStr;
  const periodWord = isRange ? '该时间段' : '该日';

  // 1. GitHub public API
  if (webInfo.hostname === 'github.com' || webInfo.hostname.endsWith('.github.com')) {
    try {
      const apiUrl = `https://api.github.com/repos/${webInfo.owner}/${webInfo.repo}/commits?since=${sinceISO}&until=${untilISO}&per_page=100`;
      const res = await fetchWithTimeout(apiUrl, { headers: { Accept: 'application/vnd.github.v3+json' } });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          const lines = data
            .map((item: any) => {
              const msg = item.commit?.message?.split('\n')[0] || '';
              const sha = item.sha?.substring(0, 7) || '';
              const author = item.commit?.author?.name || '';
              const dateTag = isRange && item.commit?.author?.date ? `[${toYYYYMMDD(item.commit.author.date)}] ` : '';
              return `- ${dateTag}${msg} (${sha})${author ? ` [${author}]` : ''}`;
            })
            .join('\n');
          return { status: 'found', commits: lines };
        }
        return { status: 'empty', msg: `已成功连接 GitHub 仓库，但${periodWord}无 Commit 代码提交` };
      }
      return {
        status: 'error',
        msg:
          res.status === 403
            ? 'GitHub API 触发访问频率限制或仓库需要鉴权，建议改填本地仓库路径'
            : `GitHub API 返回 HTTP ${res.status}（私有仓库请改填本地路径）`,
      };
    } catch {
      return { status: 'error', msg: '连接 GitHub 仓库超时或网络不可用，建议改填本地路径' };
    }
  }

  // 2. Gitea / Gogs REST API
  try {
    const giteaUrl = `${webInfo.baseUrl}/api/v1/repos/${webInfo.owner}/${webInfo.repo}/commits?since=${sinceISO}&until=${untilISO}`;
    const res = await fetchWithTimeout(giteaUrl, { headers: { Accept: 'application/json' } });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const lines = data
          .map((item: any) => {
            const msg = item.commit?.message?.split('\n')[0] || item.title || '';
            const sha = item.sha?.substring(0, 7) || item.id?.substring(0, 7) || '';
            const author = item.commit?.author?.name || item.author?.username || '';
            return `- ${msg} (${sha})${author ? ` [${author}]` : ''}`;
          })
          .join('\n');
        return { status: 'found', commits: lines };
      }
      return { status: 'empty', msg: `已成功连接私有 Gitea/Gogs 仓库，但${periodWord}无 Commit 提交` };
    }
  } catch {
    /* ignore */
  }

  // 3. GitLab REST API
  try {
    const projectPath = encodeURIComponent(`${webInfo.owner}/${webInfo.repo}`);
    const glUrl = `${webInfo.baseUrl}/api/v4/projects/${projectPath}/repository/commits?since=${sinceISO}&until=${untilISO}`;
    const res = await fetchWithTimeout(glUrl, { headers: { Accept: 'application/json' } });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const lines = data
          .map((item: any) => {
            const msg = item.title || item.message?.split('\n')[0] || '';
            const sha = item.id?.substring(0, 7) || '';
            const author = item.author_name || '';
            return `- ${msg} (${sha})${author ? ` [${author}]` : ''}`;
          })
          .join('\n');
        return { status: 'found', commits: lines };
      }
      return { status: 'empty', msg: `已成功连接私有 GitLab 仓库，但${periodWord}无 Commit 提交` };
    }
  } catch {
    /* ignore */
  }

  return {
    status: 'error',
    msg: `识别到私有网页链接。因内网 Git 网页需要登录鉴权，建议填入该项目在电脑上的本地文件夹路径（如 C:\\Users\\...\\${webInfo.repo}）即可免登录自动读取提交日志`,
  };
}

export function cleanCommitSubject(commitLine: string): string {
  if (!commitLine) return '';
  let text = commitLine.replace(/^[-*\d.\s]+/, '').trim();
  // Preserve leading [YYYY-MM-DD] date tag for multi-day reports
  const datePrefixMatch = /^(\[\d{4}-\d{2}-\d{2}\])\s*/.exec(text);
  const datePrefix = datePrefixMatch ? `${datePrefixMatch[1]} ` : '';
  if (datePrefixMatch) {
    text = text.slice(datePrefixMatch[0].length);
  }
  text = text.replace(/\s*[\(\[][a-f0-9]{7,40}[\)\]]\s*$/i, '').trim();
  text = text.replace(/^\[[^\]]+\]\s*/, '').replace(/^\([^)]+\)\s*/, '');
  if (text.includes(':') || text.includes('：')) {
    text = text.replace(/^[^:：]+[:：]\s*/, '');
  }
  text = text.replace(/^\[[^\]]+\]\s*/, '').replace(/^\([^)]+\)\s*/, '').trim();
  return `${datePrefix}${text}`;
}

// ---------------------------------------------------------------------------
// Main composable factory
// ---------------------------------------------------------------------------

/**
 * Provides today's task stats and single-day / date-range Git commit gathering.
 */
export function useAIAssistant(todos: Ref<Todo[]>, nowRef?: Ref<Date>) {
  const gitCommitsMap = ref<Map<string, GitFetchResult>>(new Map());
  const currentNow = () => nowRef?.value ?? new Date();
  const todayStr = computed(() => getTodayDateStr(currentNow()));

  const todayComputed = computed(() => {
    const now = currentNow();
    return todos.value.filter((t) => isTodayTask(t, now) || gitCommitsMap.value.has(t.id));
  });

  const stats = computed<TodayTaskStats>(() => {
    const todayTasks = todayComputed.value;
    const completedToday = todayTasks.filter((t) => t.completed);
    const pendingToday = todayTasks.filter((t) => !t.completed);
    const completionRate = todayTasks.length === 0 ? 0 : Math.round((completedToday.length / todayTasks.length) * 100);
    return { todayTasks, completedToday, pendingToday, completionRate };
  });

  async function fetchTaskCommits(
    task: Todo,
    startDate: string,
    endDate: string = startDate,
  ): Promise<GitFetchResult> {
    const target = (task.gitUrl || '').trim();
    if (!target) {
      return { status: 'empty', msg: '该任务未配置代码路径' };
    }
    const webInfo = parseWebGitUrl(target);
    if (webInfo) {
      return fetchWebGitCommits(webInfo, startDate, endDate);
    }
    const isRange = startDate !== endDate;
    try {
      const res: any = await invoke('get_git_commits', {
        repoPath: target,
        dateStr: isRange ? null : startDate,
        startDate,
        endDate,
      });
      const commits: string = typeof res === 'string' ? res : res?.commits || '';
      const authorFiltered: boolean | undefined =
        typeof res === 'string' ? undefined : Boolean(res?.authorFiltered);
      if (commits && commits.trim()) {
        return { status: 'found', commits: commits.trim(), authorFiltered };
      }
      return {
        status: 'empty',
        msg: `已成功连接本地代码路径，但${isRange ? '该时间段' : '该日'}无 Commit 代码提交`,
        authorFiltered,
      };
    } catch (err: any) {
      return {
        status: 'error',
        msg: err?.message || String(err) || '路径不存在或不是本地有效的 Git 目录',
      };
    }
  }

  async function fetchGitCommits(
    startDate: string = getTodayDateStr(currentNow()),
    endDate: string = startDate,
  ): Promise<Map<string, GitFetchResult>> {
    const map = new Map<string, GitFetchResult>();
    const today = getTodayDateStr(currentNow());
    const isTodayOnly = startDate === today && endDate === today;
    const tasks = isTodayOnly ? todayComputed.value : todos.value;
    await Promise.all(
      tasks.map(async (task) => {
        if (!task.gitUrl || !task.gitUrl.trim()) return;
        map.set(task.id, await fetchTaskCommits(task, startDate, endDate));
      }),
    );
    if (isTodayOnly) gitCommitsMap.value = map;
    return map;
  }

  return {
    todayStr,
    gitCommitsMap,
    stats,
    fetchGitCommits,
    fetchTaskCommits,
  };
}
