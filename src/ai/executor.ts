import type { Note, Todo } from '../types';
import type { AgentStep, LocalMsg } from '../composables/useConversations';
import type { ChatMessage, ChatToolCall } from '../composables/useChatStream';
import type { SearchOptions, SearchResult } from '../composables/useWebSearch';
import {
  cleanCommitSubject,
  getDateStrOffset,
  getTodayDateStr,
  getYYYYMMDD,
  type GitFetchResult,
  type TodayTaskStats,
} from '../composables/useAIAssistant';
import { getCurrentNowISO } from '../utils/date';
import {
  findMatchingNotes,
  findMatchingTasks,
  formatNoteDetail,
  formatTodoDetail,
  matchesDateRange,
  normalizeAIDateTime,
  normalizeTaskName,
  resolveDateRangeBounds,
  validateTaskTimeRange,
} from './helpers';

export interface ToolExecutorActions {
  createTask: (task: {
    title: string;
    description?: string;
    category?: string;
    dueDate?: string;
    startTime?: string;
    gitUrl?: string;
    noTimeConfirmed?: boolean;
  }) => void;
  batchCreateTasks: (
    tasks: Array<{
      title: string;
      description?: string;
      category?: string;
      dueDate?: string;
      startTime?: string;
      gitUrl?: string;
      noTimeConfirmed?: boolean;
    }>,
  ) => void;
  updateTask: (data: {
    taskTitleOrId: string;
    newTitle?: string;
    newCategory?: string;
    newDueDate?: string;
    newStartTime?: string;
    newDescription?: string;
    newGitUrl?: string;
  }) => void;
  completeTask: (taskTitleOrId: string) => void;
  reopenTask: (taskTitleOrId: string) => void;
  deleteTask: (taskTitleOrId: string) => void;
  clearCompletedTasks: () => void;
  restoreLastDeleted: () => { count: number; titles: string[] };
  createNote: (data: { title: string; content: string; color?: string; pinned?: boolean }) => void;
  updateNote: (data: {
    noteId: string;
    newTitle?: string;
    newContent?: string;
    newColor?: string;
    pinned?: boolean;
  }) => void;
  convertNoteToTodo: (note: Note) => void;
}

export interface ToolExecutorContext {
  getTodos: () => Todo[];
  getNotes: () => Note[];
  getNow: () => Date;
  getTodayStats: () => TodayTaskStats;
  fetchGitCommits: (startDate?: string, endDate?: string) => Promise<Map<string, GitFetchResult>>;
  fetchTaskCommits: (task: Todo, startDate: string, endDate?: string) => Promise<GitFetchResult>;
  webSearch: (query: string, options?: SearchOptions) => Promise<SearchResult[]>;
  fetchWebpage: (url: string) => Promise<string>;
  getSearchOptions: () => SearchOptions;
  actions: ToolExecutorActions;
  tail: LocalMsg;
  conversation: ChatMessage[];
  scrollToBottom: () => Promise<void>;
}

function pushToolResult(
  ctx: ToolExecutorContext,
  call: ChatToolCall,
  payload: unknown,
) {
  ctx.conversation.push({
    role: 'tool',
    tool_call_id: call.id,
    name: call.function.name,
    content: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

function formatGitField(g?: GitFetchResult) {
  if (!g) return undefined;
  return {
    status: g.status,
    commits:
      g.status === 'found' && g.commits
        ? g.commits.split('\n').filter(Boolean).map(cleanCommitSubject)
        : [],
    authorFiltered: g.authorFiltered,
    message: g.msg,
  };
}

export async function executeToolCall(call: ChatToolCall, ctx: ToolExecutorContext): Promise<void> {
  const toolName = call.function.name;
  let args: any = {};
  try {
    args = JSON.parse(call.function.arguments || '{}');
  } catch {
    args = {};
  }

  if (!ctx.tail.steps) ctx.tail.steps = [];
  const todos = ctx.getTodos();
  const notes = ctx.getNotes();
  const now = ctx.getNow();

  if (toolName === 'create_task') {
    const title = (args.title || '').trim();
    const category = (args.category || '工作').trim();
    const description = (args.description || '').trim();
    const rawStartTime = (args.startTime || '').trim();
    const rawDueDate = (args.dueDate || '').trim();
    const gitUrl = (args.gitUrl || '').trim();
    const noTimeConfirmed = Boolean(args.noTimeConfirmed);
    const parsedStartTime = normalizeAIDateTime(rawStartTime, now);
    const parsedDueDate = normalizeAIDateTime(rawDueDate, now);

    const step: AgentStep = {
      name: 'create_task',
      title: `创建待办任务：「${title || '新任务'}」`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    if (!title) {
      step.status = 'error';
      step.title = '创建任务失败：缺少标题';
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, { success: false, error: '缺少任务标题' });
    } else if (!parsedStartTime && !parsedDueDate && !noTimeConfirmed) {
      step.status = 'error';
      step.title = '创建未执行：需要向用户确认起止时间';
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: false,
        needTimeConfirmation: true,
        message: `创建未执行：用户尚未提供任务「${title}」的开始时间或截止时间。请在最终回答中主动询问用户：“请问「${title}」的开始时间和截止时间分别安排在什么时候呢？（例如：今天下午 14:00 至 17:00，或明天截止；如果不需要设置时间也可以直接告诉我）”。`,
      });
    } else {
      const startTime = parsedStartTime || (parsedDueDate ? getCurrentNowISO(now) : undefined);
      const dueDate = parsedDueDate || undefined;
      const timeError = validateTaskTimeRange(startTime, dueDate, now);
      if (timeError) {
        step.status = 'error';
        step.title = `创建任务失败：${timeError}`;
        await ctx.scrollToBottom();
        pushToolResult(ctx, call, {
          success: false,
          error: timeError,
          message: `创建未执行：任务「${title}」的${timeError}。请向用户说明并询问是否改用未来时间，不要自行编造时间。`,
        });
      } else {
        const hasDup = todos.some(
          (t) => !t.completed && normalizeTaskName(t.title) === normalizeTaskName(title),
        );
        const dupWarning = hasDup ? `（提示：列表中已有同名未完成任务「${title}」）` : '';

        ctx.actions.createTask({
          title,
          description,
          category,
          startTime,
          dueDate,
          gitUrl: gitUrl || undefined,
          noTimeConfirmed,
        });
        step.status = 'done';
        step.title = `已创建待办任务：「${title}」${category ? ` · ${category}` : ''}${hasDup ? ' (已有同名)' : ''}`;
        await ctx.scrollToBottom();

        const timeDesc =
          startTime && dueDate
            ? `${startTime} ~ ${dueDate}`
            : startTime
              ? `开始于 ${startTime}`
              : dueDate
                ? `截止于 ${dueDate}`
                : '未指定具体起止时间';
        pushToolResult(ctx, call, {
          success: true,
          hasDuplicate: hasDup,
          message: `待办任务「${title}」已成功创建并保存！分类：${category}，时间：${timeDesc}。${dupWarning}`,
        });
      }
    }
    return;
  }

  if (toolName === 'batch_create_tasks') {
    const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
    const noTimeConfirmed = Boolean(args.noTimeConfirmed);
    const validTasks = rawTasks
      .filter((x: any) => x && typeof x.title === 'string' && x.title.trim())
      .map((x: any) => {
        const sTime = normalizeAIDateTime(x.startTime, now);
        const dDate = normalizeAIDateTime(x.dueDate, now);
        return {
          title: x.title.trim(),
          description: (x.description || '').trim() || undefined,
          category: (x.category || '工作').trim(),
          startTime: sTime || (dDate ? getCurrentNowISO(now) : undefined),
          dueDate: dDate || undefined,
          gitUrl: (x.gitUrl || '').trim() || undefined,
          hasExplicitTime: Boolean(sTime || dDate),
          noTimeConfirmed,
        };
      });

    const step: AgentStep = {
      name: 'batch_create_tasks',
      title: `批量创建 ${validTasks.length} 项待办任务`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    if (validTasks.length === 0) {
      step.status = 'error';
      step.title = '批量创建失败：未提供有效任务列表';
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, { success: false, error: '未提供有效任务列表' });
    } else if (validTasks.every((t: any) => !t.hasExplicitTime) && !noTimeConfirmed) {
      step.status = 'error';
      step.title = '批量创建未执行：需要向用户确认起止时间';
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: false,
        needTimeConfirmation: true,
        message: '批量创建未执行：用户尚未提供这些任务的具体起止时间安排。请在最终回答中向用户询问这些任务的时间规划（或提示若无需设置时间可直接确认）。',
      });
    } else {
      const invalidTask = validTasks
        .map((t: any) => ({ title: t.title, error: validateTaskTimeRange(t.startTime, t.dueDate, now) }))
        .find((x: any) => x.error);
      if (invalidTask) {
        step.status = 'error';
        step.title = `批量创建失败：${invalidTask.error}`;
        await ctx.scrollToBottom();
        pushToolResult(ctx, call, {
          success: false,
          error: invalidTask.error,
          message: `批量创建未执行：任务「${invalidTask.title}」的${invalidTask.error}。请向用户说明并询问是否改用未来时间，不要自行编造时间。`,
        });
      } else {
        ctx.actions.batchCreateTasks(validTasks);
        step.status = 'done';
        step.title = `已批量创建 ${validTasks.length} 项待办任务：${validTasks.map((t: { title: string }) => t.title).join('、')}`;
        await ctx.scrollToBottom();
        pushToolResult(ctx, call, {
          success: true,
          count: validTasks.length,
          message: `成功批量创建 ${validTasks.length} 条待办任务：${validTasks.map((t: { title: string }) => `「${t.title}」`).join('、')}！`,
        });
      }
    }
    return;
  }

  if (toolName === 'update_task') {
    const taskTitleOrId = (args.taskTitleOrId || '').trim();
    const newTitle = (args.newTitle || '').trim();
    const newCategory = (args.newCategory || '').trim();
    const newStartTime = (args.newStartTime || '').trim();
    const newDueDate = (args.newDueDate || '').trim();
    const hasNewDescription = Object.prototype.hasOwnProperty.call(args, 'newDescription');
    const newDescription = hasNewDescription ? String(args.newDescription ?? '').trim() : undefined;
    const hasNewGitUrl =
      Object.prototype.hasOwnProperty.call(args, 'newGitUrl') ||
      Object.prototype.hasOwnProperty.call(args, 'gitUrl');
    const newGitUrl = hasNewGitUrl ? String(args.newGitUrl ?? args.gitUrl ?? '').trim() : undefined;

    const step: AgentStep = {
      name: 'update_task',
      title: `修改待办任务：「${taskTitleOrId}」`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const matchRes = findMatchingTasks(todos, taskTitleOrId);
    if (matchRes.ambiguous && matchRes.candidates) {
      const listDesc = matchRes.candidates
        .map((t) => `「${t.title}」(分类: ${t.category || '默认'}, ${t.completed ? '已完成' : '待办'})`)
        .join('、');
      step.status = 'error';
      step.title = `修改未执行：匹配到 ${matchRes.candidates.length} 个相似任务需确认`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: false,
        ambiguous: true,
        candidates: matchRes.candidates.map(formatTodoDetail),
        message: `未执行修改：检索到多条相似任务（${listDesc}）。请向用户列出这些选项并询问用户具体要修改哪一项。`,
      });
    } else if (matchRes.match) {
      const target = matchRes.match;
      const hasNewStart = Object.prototype.hasOwnProperty.call(args, 'newStartTime');
      const hasNewDue = Object.prototype.hasOwnProperty.call(args, 'newDueDate');
      const parsedNewStart = hasNewStart
        ? newStartTime
          ? normalizeAIDateTime(newStartTime, now)
          : ''
        : undefined;
      const parsedNewDue = hasNewDue
        ? newDueDate
          ? normalizeAIDateTime(newDueDate, now)
          : ''
        : undefined;

      if (hasNewStart && newStartTime && !parsedNewStart) {
        step.status = 'error';
        step.title = '修改失败：开始时间格式无效';
        await ctx.scrollToBottom();
        pushToolResult(ctx, call, { success: false, error: `开始时间格式无效：${newStartTime}` });
      } else if (hasNewDue && newDueDate && !parsedNewDue) {
        step.status = 'error';
        step.title = '修改失败：截止时间格式无效';
        await ctx.scrollToBottom();
        pushToolResult(ctx, call, { success: false, error: `截止时间格式无效：${newDueDate}` });
      } else {
        const effStart = parsedNewStart !== undefined ? parsedNewStart : target.startTime;
        const effDue = parsedNewDue !== undefined ? parsedNewDue : target.dueDate;
        if (effStart && effDue && effDue < effStart) {
          step.status = 'error';
          step.title = '修改失败：结束时间不能早于开始时间';
          await ctx.scrollToBottom();
          pushToolResult(ctx, call, { success: false, error: '结束时间不能早于开始时间' });
        } else {
          ctx.actions.updateTask({
            taskTitleOrId: target.id,
            newTitle: newTitle || undefined,
            newCategory: newCategory || undefined,
            newStartTime: parsedNewStart,
            newDueDate: parsedNewDue,
            newDescription: hasNewDescription ? newDescription : undefined,
            newGitUrl: hasNewGitUrl ? newGitUrl : undefined,
          });
          step.status = 'done';
          step.title = `已修改待办任务：「${newTitle || target.title}」`;
          await ctx.scrollToBottom();
          pushToolResult(ctx, call, {
            success: true,
            message: `待办任务「${target.title}」已成功更新！${newTitle ? `新标题：${newTitle}；` : ''}${hasNewDescription ? `详情：${newDescription || '已清空'}；` : ''}${hasNewGitUrl ? `代码路径：${newGitUrl || '已清除'}；` : ''}${newCategory ? `新分类：${newCategory}；` : ''}${parsedNewStart ? `新开始时间：${parsedNewStart}；` : ''}${parsedNewDue ? `新截止时间：${parsedNewDue}；` : ''}`,
          });
        }
      }
    } else {
      step.status = 'error';
      step.title = `未找到待修改任务：「${taskTitleOrId}」`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: false,
        error: `未在待办列表中找到任务「${taskTitleOrId}」，当前已有任务：${todos.map((t) => t.title).join('、') || '暂无'}`,
      });
    }
    return;
  }

  if (toolName === 'complete_task' || toolName === 'reopen_task' || toolName === 'delete_task') {
    const taskTitleOrId = (args.taskTitleOrId || '').trim();
    const labelMap = {
      complete_task: { verb: '标记完成', done: '已将任务标记为完成', msg: '已成功标记为完成！' },
      reopen_task: { verb: '重新激活', done: '已恢复待办任务', msg: '已重新标记为未完成待办！' },
      delete_task: { verb: '删除', done: '已删除待办任务', msg: '已从 Todolist 中删除！（支持撤销恢复）' },
    }[toolName];

    const step: AgentStep = {
      name: toolName,
      title: `${labelMap.verb}：「${taskTitleOrId}」`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const matchRes = findMatchingTasks(todos, taskTitleOrId);
    if (matchRes.ambiguous && matchRes.candidates) {
      const listDesc = matchRes.candidates
        .map((t) => `「${t.title}」(分类: ${t.category || '默认'}, ${t.completed ? '已完成' : '待办'})`)
        .join('、');
      step.status = 'error';
      step.title = `${labelMap.verb}未执行：匹配到 ${matchRes.candidates.length} 个相似任务需确认`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: false,
        ambiguous: true,
        candidates: matchRes.candidates.map(formatTodoDetail),
        message: `未执行${labelMap.verb}：检索到多条相似任务（${listDesc}）。请向用户列出这些选项并询问用户具体要操作哪一项。`,
      });
    } else if (matchRes.match) {
      const target = matchRes.match;
      if (toolName === 'complete_task') ctx.actions.completeTask(target.id);
      else if (toolName === 'reopen_task') ctx.actions.reopenTask(target.id);
      else ctx.actions.deleteTask(target.id);

      step.status = 'done';
      step.title = `${labelMap.done}：「${target.title}」`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: true,
        message: `待办任务「${target.title}」${labelMap.msg}`,
      });
    } else {
      step.status = 'error';
      step.title = `未找到目标任务：「${taskTitleOrId}」`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: false,
        error: `未在待办列表中找到任务「${taskTitleOrId}」，当前已有任务：${todos.map((t) => t.title).join('、') || '暂无'}`,
      });
    }
    return;
  }

  if (toolName === 'clear_completed_tasks') {
    const step: AgentStep = {
      name: 'clear_completed_tasks',
      title: '清空所有已完成任务',
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const completedCount = todos.filter((t) => t.completed).length;
    ctx.actions.clearCompletedTasks();
    step.status = 'done';
    step.title = `已清空 ${completedCount} 项已完成任务`;
    await ctx.scrollToBottom();
    pushToolResult(ctx, call, {
      success: true,
      clearedCount: completedCount,
      message: `已成功清空所有已完成任务（共 ${completedCount} 项，支持撤销恢复）！`,
    });
    return;
  }

  if (toolName === 'restore_last_deleted') {
    const step: AgentStep = {
      name: 'restore_last_deleted',
      title: '撤销上一次删除操作',
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const restoreRes = ctx.actions.restoreLastDeleted();
    if (restoreRes.count > 0) {
      step.status = 'done';
      step.title = `已恢复 ${restoreRes.count} 项误删任务：${restoreRes.titles.join('、')}`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: true,
        restoredCount: restoreRes.count,
        restoredTitles: restoreRes.titles,
        message: `已成功撤销删除，恢复了 ${restoreRes.count} 条任务：${restoreRes.titles.map((x) => `「${x}」`).join('、')}！`,
      });
    } else {
      step.status = 'error';
      step.title = '最近删除记录为空，未恢复任何任务';
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: false,
        error: '最近删除记录为空，没有找到可撤销或恢复的任务。',
      });
    }
    return;
  }

  if (toolName === 'query_tasks') {
    const dateRange = args.dateRange || 'all';
    const status = (args.status || 'all').toLowerCase();
    const category = (args.category || '').trim();
    const keyword = (args.keyword || '').trim().toLowerCase();
    const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(Math.floor(args.limit), 50) : 30;

    const step: AgentStep = {
      name: 'query_tasks',
      title: `查询任务列表（${dateRange !== 'all' ? dateRange : ''} ${status !== 'all' ? status : ''} ${category ? category : ''}）`.trim(),
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const filtered = todos.filter((t) => {
      if (status === 'pending' && t.completed) return false;
      if (status === 'completed' && !t.completed) return false;
      if (category && (t.category || '').toLowerCase() !== category.toLowerCase()) return false;
      if (keyword && !`${t.title}\n${t.description || ''}`.toLowerCase().includes(keyword)) return false;
      if (!matchesDateRange(t, dateRange, now)) return false;
      return true;
    });

    const totalMatched = filtered.length;
    const paged = filtered.slice(0, limit);
    step.status = 'done';
    step.title = `已检索到 ${totalMatched} 项符合条件的任务${totalMatched > limit ? `（展示前 ${limit} 项）` : ''}`;
    await ctx.scrollToBottom();

    pushToolResult(ctx, call, {
      totalMatched,
      returnedCount: paged.length,
      hasMore: totalMatched > limit,
      tasks: paged.map(formatTodoDetail),
    });
    return;
  }

  if (toolName === 'get_today_tasks') {
    const step: AgentStep = {
      name: 'get_today_tasks',
      title: '查询 Todolist 今日任务详情与代码提交',
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const st = ctx.getTodayStats();
    const gitTaskCount = st.todayTasks.filter((t) => t.gitUrl && t.gitUrl.trim()).length;
    if (gitTaskCount > 0) {
      step.title = `正在读取 ${gitTaskCount} 个任务代码路径的今日提交…`;
      await ctx.scrollToBottom();
    }
    const today = getTodayDateStr(now);
    const commitsMap =
      gitTaskCount > 0 ? await ctx.fetchGitCommits(today, today) : new Map<string, GitFetchResult>();
    const withCommits = (t: Todo) => {
      const detail = formatTodoDetail(t);
      const gitCommits = formatGitField(commitsMap.get(t.id));
      return gitCommits ? { ...detail, gitCommits } : detail;
    };
    const tasksInfo = {
      date: today,
      total: st.todayTasks.length,
      completedCount: st.completedToday.length,
      pendingCount: st.pendingToday.length,
      completionRate: `${st.completionRate}%`,
      pendingTasks: st.pendingToday.map(withCommits),
      completedTasks: st.completedToday.map(withCommits),
    };
    step.status = 'done';
    step.title = `已获取今日待办：共 ${st.todayTasks.length} 项（未完成 ${st.pendingToday.length} 项，完成率 ${st.completionRate}%）${gitTaskCount > 0 ? `，已读取 ${gitTaskCount} 个代码路径的提交` : ''}`;
    await ctx.scrollToBottom();
    pushToolResult(ctx, call, tasksInfo);
    return;
  }

  if (toolName === 'get_period_summary') {
    const rangeKey = String(args.range || 'this_week').trim();
    const bounds =
      resolveDateRangeBounds(rangeKey, now, args.startDate, args.endDate) ??
      resolveDateRangeBounds('this_week', now)!;

    const step: AgentStep = {
      name: 'get_period_summary',
      title: `汇总 ${bounds.start} ~ ${bounds.end} 任务与代码提交`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const periodTasks = todos.filter((t) =>
      matchesDateRange(t, undefined, now, bounds.start, bounds.end),
    );
    const gitTasks = periodTasks.filter((t) => t.gitUrl && t.gitUrl.trim());
    if (gitTasks.length > 0) {
      step.title = `正在汇总 ${bounds.start} ~ ${bounds.end} 期间 ${gitTasks.length} 个代码路径的提交…`;
      await ctx.scrollToBottom();
    }

    const commitsMap =
      gitTasks.length > 0
        ? await ctx.fetchGitCommits(bounds.start, bounds.end)
        : new Map<string, GitFetchResult>();
    const withCommits = (t: Todo) => {
      const detail = formatTodoDetail(t);
      const gitCommits = formatGitField(commitsMap.get(t.id));
      return gitCommits ? { ...detail, gitCommits } : detail;
    };

    const completed = periodTasks.filter((t) => t.completed);
    const pending = periodTasks.filter((t) => !t.completed);
    const rate = periodTasks.length === 0 ? 0 : Math.round((completed.length / periodTasks.length) * 100);

    step.status = 'done';
    step.title = `已汇总 ${bounds.start} ~ ${bounds.end}：共 ${periodTasks.length} 项任务（完成 ${completed.length} 项，${rate}%）${gitTasks.length > 0 ? `，已拉取 ${gitTasks.length} 个仓库提交` : ''}`;
    await ctx.scrollToBottom();

    pushToolResult(ctx, call, {
      startDate: bounds.start,
      endDate: bounds.end,
      total: periodTasks.length,
      completedCount: completed.length,
      pendingCount: pending.length,
      completionRate: `${rate}%`,
      completedTasks: completed.map(withCommits),
      pendingTasks: pending.map(withCommits),
    });
    return;
  }

  if (toolName === 'get_task_commits') {
    const query = String(args.taskTitleOrId || '').trim();
    const explicitPath = String(args.repoPath || '').trim();
    const rawDate = String(args.date || '').trim();

    let startDate: string;
    let endDate: string;
    const explicitBounds = resolveDateRangeBounds(rawDate, now, args.startDate, args.endDate);
    if (explicitBounds) {
      startDate = explicitBounds.start;
      endDate = explicitBounds.end;
    } else if (!rawDate || rawDate === 'today' || rawDate === '今天') {
      startDate = getTodayDateStr(now);
      endDate = startDate;
    } else if (rawDate === 'yesterday' || rawDate === '昨天') {
      startDate = getDateStrOffset(-1, now);
      endDate = startDate;
    } else {
      startDate = getYYYYMMDD(rawDate);
      endDate = startDate;
    }
    const rangeLabel = startDate === endDate ? startDate : `${startDate} ~ ${endDate}`;

    const step: AgentStep = {
      name: 'get_task_commits',
      title: `查询代码提交（${rangeLabel}）`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    let task: Todo | undefined;
    let ambiguous: Todo[] | undefined;
    if (query) {
      const matchRes = findMatchingTasks(todos, query);
      if (matchRes.ambiguous) ambiguous = matchRes.candidates;
      else task = matchRes.match;
    }
    const repoPath = explicitPath || (task?.gitUrl || '').trim();
    step.title = `查询《${task?.title || repoPath || query}》在 ${rangeLabel} 的代码提交`;

    if (!explicitPath && query && ambiguous && ambiguous.length > 0) {
      step.status = 'done';
      step.title = '匹配到多个任务，等待用户确认';
      pushToolResult(ctx, call, {
        success: false,
        ambiguous: true,
        candidates: ambiguous.map(formatTodoDetail),
      });
    } else if (!repoPath) {
      const taskMissing = !!query && !task;
      step.status = 'error';
      step.title = taskMissing ? `未找到任务「${query}」` : '查询失败：未找到可用的代码路径';
      pushToolResult(ctx, call, {
        success: false,
        error: taskMissing
          ? `未找到任务「${query}」，请确认任务标题或在 repoPath 中直接提供代码路径`
          : query
            ? `任务「${task?.title || query}」未配置代码路径，请先在任务中填写 git 地址或本地路径`
            : '请提供任务名称或代码路径',
      });
    } else {
      const probeTask = (task || {
        id: '__adhoc_repo__',
        title: repoPath,
        gitUrl: repoPath,
      }) as unknown as Todo;
      const g = await ctx.fetchTaskCommits(probeTask, startDate, endDate);
      const commits =
        g.status === 'found' && g.commits
          ? g.commits.split('\n').filter(Boolean).map(cleanCommitSubject)
          : [];
      step.status = g.status === 'error' ? 'error' : 'done';
      step.title =
        g.status === 'found'
          ? `《${task?.title || repoPath}》${rangeLabel} 共 ${commits.length} 条提交`
          : g.status === 'empty'
            ? `《${task?.title || repoPath}》${rangeLabel} 无提交记录`
            : `读取失败：${g.msg || '未知错误'}`;
      pushToolResult(ctx, call, {
        success: g.status !== 'error',
        taskTitle: task?.title,
        repoPath,
        startDate,
        endDate,
        status: g.status,
        commits,
        authorFiltered: g.authorFiltered,
        message: g.msg,
      });
    }
    await ctx.scrollToBottom();
    return;
  }

  // ── Note Tools (A2) ─────────────────────────────────────────────────────

  if (toolName === 'query_notes') {
    const keyword = String(args.keyword || '').trim().toLowerCase();
    const pinnedOnly = Boolean(args.pinnedOnly);
    const unconvertedOnly = Boolean(args.unconvertedOnly);
    const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(Math.floor(args.limit), 50) : 20;

    const step: AgentStep = {
      name: 'query_notes',
      title: `查询便笺列表${keyword ? `（${keyword}）` : ''}`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const filtered = notes.filter((n) => {
      if (pinnedOnly && !n.pinned) return false;
      if (unconvertedOnly && n.convertedTodoId) return false;
      if (keyword && !`${n.title || ''}\n${n.content || ''}`.toLowerCase().includes(keyword)) return false;
      return true;
    });

    const paged = filtered.slice(0, limit);
    step.status = 'done';
    step.title = `已检索到 ${filtered.length} 条便笺${filtered.length > limit ? `（展示前 ${limit} 条）` : ''}`;
    await ctx.scrollToBottom();

    pushToolResult(ctx, call, {
      totalMatched: filtered.length,
      returnedCount: paged.length,
      notes: paged.map(formatNoteDetail),
    });
    return;
  }

  if (toolName === 'create_note') {
    const title = String(args.title || '').trim();
    const content = String(args.content ?? '');
    const color = typeof args.color === 'string' && args.color.trim() ? args.color.trim() : undefined;
    const pinned = Boolean(args.pinned);

    const step: AgentStep = {
      name: 'create_note',
      title: `新建便笺：「${title || '无标题便笺'}」`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    if (!title && !content.trim()) {
      step.status = 'error';
      step.title = '新建便笺失败：标题和正文不能同时为空';
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, { success: false, error: '便笺标题和正文不能同时为空' });
    } else {
      const finalTitle = title || '无标题便笺';
      ctx.actions.createNote({ title: finalTitle, content, color, pinned });
      step.status = 'done';
      step.title = `已新建便笺：「${finalTitle}」`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: true,
        message: `便笺「${finalTitle}」已创建并同步至桌面便笺！`,
      });
    }
    return;
  }

  if (toolName === 'update_note') {
    const query = String(args.noteTitleOrId || '').trim();
    const newTitle = typeof args.newTitle === 'string' ? args.newTitle.trim() : undefined;
    const hasNewContent = Object.prototype.hasOwnProperty.call(args, 'newContent');
    const newContent = hasNewContent ? String(args.newContent ?? '') : undefined;
    const newColor = typeof args.newColor === 'string' && args.newColor.trim() ? args.newColor.trim() : undefined;
    const pinned = typeof args.pinned === 'boolean' ? args.pinned : undefined;

    const step: AgentStep = {
      name: 'update_note',
      title: `修改便笺：「${query}」`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const matchRes = findMatchingNotes(notes, query);
    if (matchRes.ambiguous && matchRes.candidates) {
      step.status = 'error';
      step.title = `修改未执行：匹配到 ${matchRes.candidates.length} 条相似便笺`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: false,
        ambiguous: true,
        candidates: matchRes.candidates.map(formatNoteDetail),
        message: '匹配到多条便笺，请向用户确认要修改哪一条。',
      });
    } else if (matchRes.match) {
      const target = matchRes.match;
      ctx.actions.updateNote({
        noteId: target.id,
        newTitle: newTitle || undefined,
        newContent,
        newColor,
        pinned,
      });
      step.status = 'done';
      step.title = `已修改便笺：「${newTitle || target.title}」`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: true,
        message: `便笺「${target.title}」已更新！`,
      });
    } else {
      step.status = 'error';
      step.title = `未找到便笺：「${query}」`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: false,
        error: `未找到便笺「${query}」，当前共有 ${notes.length} 条便笺。`,
      });
    }
    return;
  }

  if (toolName === 'convert_note_to_todo') {
    const query = String(args.noteTitleOrId || '').trim();
    const step: AgentStep = {
      name: 'convert_note_to_todo',
      title: `将便笺转为待办：「${query}」`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const matchRes = findMatchingNotes(notes, query);
    if (matchRes.ambiguous && matchRes.candidates) {
      step.status = 'error';
      step.title = `转换未执行：匹配到 ${matchRes.candidates.length} 条相似便笺`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: false,
        ambiguous: true,
        candidates: matchRes.candidates.map(formatNoteDetail),
        message: '匹配到多条便笺，请向用户确认要转换哪一条。',
      });
    } else if (matchRes.match) {
      const target = matchRes.match;
      if (target.convertedTodoId) {
        step.status = 'done';
        step.title = `便笺「${target.title}」此前已转为待办`;
        await ctx.scrollToBottom();
        pushToolResult(ctx, call, {
          success: true,
          alreadyConverted: true,
          todoId: target.convertedTodoId,
          message: `便笺「${target.title}」此前已转为待办（无需重复创建）。`,
        });
      } else {
        ctx.actions.convertNoteToTodo(target);
        step.status = 'done';
        step.title = `已将便笺「${target.title}」转为待办任务`;
        await ctx.scrollToBottom();
        pushToolResult(ctx, call, {
          success: true,
          message: `便笺「${target.title}」已成功转为待办并建立双向关联！`,
        });
      }
    } else {
      step.status = 'error';
      step.title = `未找到便笺：「${query}」`;
      await ctx.scrollToBottom();
      pushToolResult(ctx, call, {
        success: false,
        error: `未找到便笺「${query}」`,
      });
    }
    return;
  }

  // ── Web Tools ───────────────────────────────────────────────────────────

  if (toolName === 'web_search') {
    const query = (args.query || '').trim();
    const step: AgentStep = {
      name: 'web_search',
      title: `网络检索：${query || '实时信息'}`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const results = await ctx.webSearch(query, ctx.getSearchOptions());
    if (!ctx.tail.sources) ctx.tail.sources = [];
    for (const r of results) {
      if (!ctx.tail.sources.some((x) => x.link === r.link)) {
        ctx.tail.sources.push(r);
      }
    }
    step.status = 'done';
    step.title = `网络检索完成：已获取 ${results.length} 条相关资讯`;
    await ctx.scrollToBottom();

    pushToolResult(
      ctx,
      call,
      results.map((r, i) => ({
        index: i + 1,
        title: r.title,
        link: r.link,
        snippet: r.snippet,
        source: r.source,
      })),
    );
    return;
  }

  if (toolName === 'fetch_webpage') {
    const url = (args.url || '').trim();
    const step: AgentStep = {
      name: 'fetch_webpage',
      title: `深入阅读网页：${url}`,
      status: 'running',
    };
    ctx.tail.steps.push(step);
    await ctx.scrollToBottom();

    const text = await ctx.fetchWebpage(url);
    step.status = 'done';
    step.title = `网页阅读完成 (${text.length} 字)`;
    await ctx.scrollToBottom();
    pushToolResult(ctx, call, text || '（未能获取网页文本内容）');
    return;
  }

  pushToolResult(ctx, call, { error: `未知的工具: ${toolName}` });
}
