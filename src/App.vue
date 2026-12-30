<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch, nextTick, defineAsyncComponent } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { listen, emit } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { Todo, Note } from './types';
import { useTheme } from './composables/useTheme';
import { getCurrentNowISO, getOverdueDays, isTodayTask, parseLocalDate } from './utils/date';
import { EVENTS, type JumpToTaskPayload, type JumpToNotePayload, type TodosChangedPayload, type NotesChangedPayload } from './events';
import TitleBar from './components/TitleBar.vue';
import Sidebar from './components/Sidebar.vue';
import TaskItem from './components/TaskItem.vue';
import InlineTaskCard from './components/InlineTaskCard.vue';
import { useUpdate } from './composables/useUpdate';

// Lazy-load non-initial views and modals to shrink the startup JS bundle
const CalendarView = defineAsyncComponent(() => import('./components/CalendarView.vue'));
const AIChatView = defineAsyncComponent(() => import('./components/AIChatView.vue'));
const NotesView = defineAsyncComponent(() => import('./components/NotesView.vue'));
const SettingsModal = defineAsyncComponent(() => import('./components/SettingsModal.vue'));
const UpdateModal = defineAsyncComponent(() => import('./components/UpdateModal.vue'));
const ChangelogModal = defineAsyncComponent(() => import('./components/ChangelogModal.vue'));

const { initTheme } = useTheme();
const { currentVersion, autoCheckUpdate, pendingUpdate, updateError, installUpdate, applyUpdateState, refreshUpdateState, updateBusy, progressPercent } = useUpdate();

const showStartupUpdateModal = ref(false);
const hasPromptedStartupUpdate = ref(false);
const showChangelogModal = ref(false);
const storageError = ref<string | null>(null);
const todosLoadBlocked = ref(false);
const undoToast = ref<{ message: string; visible: boolean; kind: 'task' | 'note' }>({
  message: '',
  visible: false,
  kind: 'task',
});
const recentlyDeletedNotesStack = ref<Note[]>([]);
let undoToastTimer: ReturnType<typeof setTimeout> | null = null;

const isTauriRuntime = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const showUndoToast = (message: string, kind: 'task' | 'note' = 'task') => {
  undoToast.value = { message, visible: true, kind };
  if (undoToastTimer) clearTimeout(undoToastTimer);
  undoToastTimer = setTimeout(() => {
    undoToast.value.visible = false;
    undoToastTimer = null;
  }, 5000);
};

const handleUndoDeleteToast = () => {
  if (undoToastTimer) {
    clearTimeout(undoToastTimer);
    undoToastTimer = null;
  }
  const kind = undoToast.value.kind;
  undoToast.value.visible = false;
  if (kind === 'note') {
    const lastNote = recentlyDeletedNotesStack.value.pop();
    if (lastNote && !notes.value.some((n) => n.id === lastNote.id)) {
      notes.value.unshift(lastNote);
      saveNotes();
    }
  } else {
    handleRestoreLastDeletedFromAI();
  }
};
let unlistenUpdate: (() => void) | null = null;
let unlistenTodos: (() => void) | null = null;
let unlistenJump: (() => void) | null = null;
let unlistenNotes: (() => void) | null = null;
let unlistenJumpNote: (() => void) | null = null;

const todos = ref<Todo[]>([]);
const notes = ref<Note[]>([]);
const nowRef = ref(new Date());
const showInlineCreate = ref(false);
const searchQuery = ref('');
const activeCategory = ref('today');
const showSettingsModal = ref(false);
const settingsModalTab = ref<'general' | 'ai' | 'shortcuts'>('general');

const handleOpenSettings = (tab: 'general' | 'ai' | 'shortcuts' = 'general') => {
  settingsModalTab.value = tab;
  showSettingsModal.value = true;
};
let checkInterval: number;
let lastMinuteKey = getCurrentNowISO(nowRef.value);

// Only trigger reactive clock updates when the local minute/day actually changes
// (or when explicitly forced on focus/visibilitychange) to reduce idle tray wakeups.
const syncCurrentTime = (force = false) => {
  const now = new Date();
  const minuteKey = getCurrentNowISO(now);
  if (!force && minuteKey === lastMinuteKey) return;
  lastMinuteKey = minuteKey;
  nowRef.value = now;
  updateTimeTexts();
};

// Load from Rust backend
const loadTodos = async (): Promise<boolean> => {
  let loaded = false;
  try {
    const data: string = await invoke('load_todos');
    const parsed = JSON.parse(data);
    if (!Array.isArray(parsed)) {
      throw new Error('todos.json 内容不是有效数组');
    }
    todos.value = parsed;
    storageError.value = null;
    todosLoadBlocked.value = false;
    loaded = true;
  } catch (e: any) {
    console.error('Failed to load todos:', e);
    if (isTauriRuntime()) {
      // Never overwrite real user data with dummy tasks when load fails
      todosLoadBlocked.value = true;
      storageError.value = `加载任务数据失败（已暂停自动保存以保护原文件）：${e?.message || String(e)}`;
    } else {
      // Pure browser preview mode (no Tauri backend)
      todos.value = [
        { id: '1', title: '完成项目需求文档', category: '工作', completed: false, startTime: '2026-12-30T09:00', dueDate: '2026-12-30T18:00', timeText: '' },
        { id: '2', title: 'Vue组件开发', category: '开发', completed: true, startTime: '2026-12-30T14:00', dueDate: '2026-12-30T17:00', timeText: '' },
      ];
    }
  }
  updateTimeTexts(loaded);
  return loaded;
};

// Save to Rust backend
const saveTodos = async () => {
  if (todosLoadBlocked.value) {
    console.warn('Skipped saveTodos because initial load failed.');
    return;
  }
  try {
    await invoke('save_todos', { data: JSON.stringify(todos.value) });
    // Notify other windows so they re-read the shared file.
    const payload: TodosChangedPayload = { source: 'main' };
    emit(EVENTS.todosChanged, payload).catch(() => {});
  } catch (e) {
    console.error('Failed to save todos:', e);
  }
};

// Reload from the shared todos.json when ANOTHER window changed it (or when we
// are (re)shown so stale copies are picked up). Avoid self-triggered reloads.
const handleTodosChanged = (payload: TodosChangedPayload | null) => {
  if (payload && payload.source === 'main') return;
  void loadTodos().then((ok) => {
    if (ok) reconcileNoteLinksWithTodos();
  });
};

// ---------------------------------------------------------------------------
// Notes: independent store (notes.json), never mixed into todos/calendar.
// ---------------------------------------------------------------------------
const loadNotes = async () => {
  try {
    const data: string = await invoke('load_notes');
    notes.value = JSON.parse(data);
  } catch (e) {
    console.error('Failed to load notes:', e);
    notes.value = [];
  }
};

const saveNotes = async () => {
  try {
    await invoke('save_notes', { data: JSON.stringify(notes.value) });
    const payload: NotesChangedPayload = { source: 'main' };
    emit(EVENTS.notesChanged, payload).catch(() => {});
  } catch (e) {
    console.error('Failed to save notes:', e);
  }
};

const handleNotesChanged = (payload: NotesChangedPayload | null) => {
  if (payload && payload.source === 'main') return;
  loadNotes();
};

const notesCount = computed(() => notes.value.length);
const noteCreateRequested = ref(false);
const highlightNoteId = ref<string | null>(null);

const handleAddNoteClick = () => {
  if (activeCategory.value !== 'notes') activeCategory.value = 'notes';
  noteCreateRequested.value = true;
};

const handleSaveNote = (note: Note) => {
  const index = notes.value.findIndex((n) => n.id === note.id);
  if (index !== -1) {
    notes.value[index] = note;
  } else {
    notes.value.unshift(note);
  }
  saveNotes();
};

const handleDeleteNote = (id: string) => {
  const target = notes.value.find((n) => n.id === id);
  if (!target) return;
  recentlyDeletedNotesStack.value.push({ ...target });
  if (recentlyDeletedNotesStack.value.length > 20) {
    recentlyDeletedNotesStack.value.shift();
  }
  notes.value = notes.value.filter((n) => n.id !== id);
  if (highlightNoteId.value === id) highlightNoteId.value = null;
  saveNotes();
  showUndoToast(`已删除便笺「${target.title || '无标题便笺'}」`, 'note');
};

const handleCreateNoteFromAI = (data: {
  title: string;
  content: string;
  color?: string;
  pinned?: boolean;
}) => {
  const nowIso = new Date().toISOString();
  const newNote: Note = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: data.title || '无标题便笺',
    content: data.content || '',
    color: data.color || undefined,
    pinned: Boolean(data.pinned),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  notes.value.unshift(newNote);
  saveNotes();
  return newNote;
};

const handleUpdateNoteFromAI = (data: {
  noteId: string;
  newTitle?: string;
  newContent?: string;
  newColor?: string;
  pinned?: boolean;
}) => {
  const idx = notes.value.findIndex((n) => n.id === data.noteId);
  if (idx === -1) return null;
  const target = notes.value[idx];
  const updated: Note = {
    ...target,
    title: data.newTitle !== undefined ? data.newTitle : target.title,
    content: data.newContent !== undefined ? data.newContent : target.content,
    color: data.newColor !== undefined ? data.newColor : target.color,
    pinned: data.pinned !== undefined ? data.pinned : target.pinned,
    updatedAt: new Date().toISOString(),
  };
  notes.value[idx] = updated;
  saveNotes();
  return updated;
};

// A note converted into a todo keeps its own record; `convertedTodoId` links them.
const handleConvertNoteToTodo = (note: Note) => {
  if (note.convertedTodoId) return;
  const now = new Date();
  const newTask: Todo = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: note.title || '无标题便笺',
    description: note.content?.trim() || undefined,
    completed: false,
    startTime: now.toISOString(),
    timeText: formatTimeText(undefined, now.toISOString()),
  };
  todos.value.push(newTask);
  saveTodos();

  const index = notes.value.findIndex((n) => n.id === note.id);
  if (index !== -1) {
    notes.value[index] = {
      ...notes.value[index],
      convertedTodoId: newTask.id,
      convertedAt: now.toISOString(),
    };
    saveNotes();
  }
  selectedTaskId.value = newTask.id;
};

type NoteConversionLink = { noteId: string; todoId: string; convertedAt?: string };

const collectNoteLinksForTodos = (todoIds: Set<string>): NoteConversionLink[] => {
  const links: NoteConversionLink[] = [];
  notes.value.forEach((n) => {
    if (n.convertedTodoId && todoIds.has(n.convertedTodoId)) {
      links.push({ noteId: n.id, todoId: n.convertedTodoId, convertedAt: n.convertedAt });
    }
  });
  return links;
};

const unlinkNotesForTodos = (todoIds: Set<string>): boolean => {
  let changed = false;
  notes.value.forEach((n) => {
    if (n.convertedTodoId && todoIds.has(n.convertedTodoId)) {
      n.convertedTodoId = undefined;
      n.convertedAt = undefined;
      changed = true;
    }
  });
  return changed;
};

const restoreNoteLinks = (links?: NoteConversionLink[]): boolean => {
  if (!links || links.length === 0) return false;
  let changed = false;
  links.forEach((link) => {
    if (!todos.value.some((t) => t.id === link.todoId)) return;
    const note = notes.value.find((n) => n.id === link.noteId);
    if (!note || note.convertedTodoId) return;
    note.convertedTodoId = link.todoId;
    if (link.convertedAt) note.convertedAt = link.convertedAt;
    changed = true;
  });
  return changed;
};

// Self-heal links that point at tasks which no longer exist.
const reconcileNoteLinksWithTodos = async (): Promise<boolean> => {
  const todoIds = new Set(todos.value.map((t) => t.id));
  const danglingTodoIds = new Set(
    notes.value
      .filter((n) => n.convertedTodoId && !todoIds.has(n.convertedTodoId))
      .map((n) => n.convertedTodoId as string),
  );
  if (!unlinkNotesForTodos(danglingTodoIds)) return false;
  await saveNotes();
  return true;
};

// Bring this window to the front (it may be minimized / behind other apps).
const bringToFront = async () => {
  try {
    const win = getCurrentWindow();
    await win.show();
    await win.unminimize();
    await win.setFocus();
  } catch (e) {
    console.warn('Failed to bring window to front:', e);
  }
};

const handleJumpToTask = async (payload: JumpToTaskPayload) => {
  const taskId = payload?.taskId;
  if (!taskId) return;
  const task = todos.value.find(t => t.id === taskId);
  if (!task) return;

  // Pick the view that actually contains this task so jump never lands on an empty list.
  if (isTodayTask(task, nowRef.value)) {
    activeCategory.value = 'today';
  } else if (task.completed) {
    activeCategory.value = 'completed';
  } else {
    activeCategory.value = 'all';
  }
  searchQuery.value = '';
  selectedTaskId.value = taskId;

  await nextTick();
  const el = document.querySelector<HTMLElement>(`[data-task-id="${taskId}"]`);
  if (el) {
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) {
      el.scrollIntoView();
    }
  }
  await bringToFront();
};

const handleJumpToNote = async (payload: JumpToNotePayload) => {
  const noteId = payload?.noteId;
  if (!noteId) return;

  activeCategory.value = 'notes';
  searchQuery.value = '';
  highlightNoteId.value = null;
  await nextTick();
  highlightNoteId.value = noteId;
  await bringToFront();
};


onMounted(async () => {
  const [todosLoaded] = await Promise.all([loadTodos(), loadNotes()]);
  if (todosLoaded) await reconcileNoteLinksWithTodos();
  initTheme();

  // Register update-status event listener for real-time progress and startup notification.
  // Backend setup() already runs the startup check when autoCheckUpdate is enabled in settings.json,
  // avoiding duplicate network checks.
  const maybePromptStartupUpdate = (status?: string) => {
    if (
      status === 'available' &&
      autoCheckUpdate.value &&
      !hasPromptedStartupUpdate.value &&
      !showSettingsModal.value
    ) {
      hasPromptedStartupUpdate.value = true;
      showStartupUpdateModal.value = true;
    }
  };

  try {
    const initialUpdate = await refreshUpdateState();
    maybePromptStartupUpdate(initialUpdate?.status);
    unlistenUpdate = await listen('update-status', (event: any) => {
      if (event?.payload) {
        applyUpdateState(event.payload);
        maybePromptStartupUpdate(event.payload.status);
      }
    });
  } catch (e) {
    console.warn('Failed to setup update listener:', e);
  }

  // Listen for data / jump requests coming from the desktop sticky-note window.
  try {
    unlistenTodos = await listen<TodosChangedPayload>(
      EVENTS.todosChanged,
      ev => handleTodosChanged(ev?.payload ?? null)
    );
  } catch (e) {
    console.warn('Failed to listen todos-changed:', e);
  }
  try {
    unlistenJump = await listen<JumpToTaskPayload>(
      EVENTS.jumpToTask,
      ev => handleJumpToTask(ev?.payload as JumpToTaskPayload)
    );
  } catch (e) {
    console.warn('Failed to listen jump-to-task:', e);
  }

  try {
    unlistenNotes = await listen<NotesChangedPayload>(
      EVENTS.notesChanged,
      ev => handleNotesChanged(ev?.payload ?? null)
    );
  } catch (e) {
    console.warn('Failed to listen notes-changed:', e);
  }
  try {
    unlistenJumpNote = await listen<JumpToNotePayload>(
      EVENTS.jumpToNote,
      ev => handleJumpToNote(ev?.payload as JumpToNotePayload)
    );
  } catch (e) {
    console.warn('Failed to listen jump-to-note:', e);
  }

  const onFocusOrVisible = () => syncCurrentTime(true);
  window.addEventListener('focus', onFocusOrVisible);
  document.addEventListener('visibilitychange', onFocusOrVisible);
  cleanupFocusSync = () => {
    window.removeEventListener('focus', onFocusOrVisible);
    document.removeEventListener('visibilitychange', onFocusOrVisible);
  };

  // Minute-aware clock syncer
  checkInterval = window.setInterval(() => {
    syncCurrentTime(false);
  }, 15000);
});

let cleanupFocusSync: (() => void) | null = null;
const selectedTaskId = ref<string | null>(null);

const handleGlobalKeydown = (e: KeyboardEvent) => {
  const isCtrlOrCmd = e.ctrlKey || e.metaKey;
  if (!isCtrlOrCmd) return;

  // Never hijack shortcuts while a modal dialog is open
  if (showSettingsModal.value || showStartupUpdateModal.value || showChangelogModal.value) {
    return;
  }

  const target = e.target as HTMLElement | null;
  const isEditable =
    !!target &&
    (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

  const inTaskView = ['today', 'all', 'completed', 'calendar'].includes(activeCategory.value);
  const key = e.key.toLowerCase();

  if (key === 'n') {
    if (isEditable || activeCategory.value === 'ai-chat') return;
    e.preventDefault();
    if (activeCategory.value === 'notes') handleAddNoteClick();
    else handleAddTaskClick();
  } else if (key === 's') {
    if (!inTaskView) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('app-save-shortcut'));
  } else if (key === 'e') {
    if (isEditable || !inTaskView || !selectedTaskId.value) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent('app-edit-shortcut'));
  } else if (key === 'd') {
    if (isEditable || !inTaskView || !selectedTaskId.value) return;
    e.preventDefault();
    deleteTask(selectedTaskId.value);
  } else if (key === 'w') {
    if (!inTaskView) return;
    e.preventDefault();
    if (showInlineCreate.value) {
      showInlineCreate.value = false;
    }
    window.dispatchEvent(new CustomEvent('app-cancel-shortcut'));
  }
};

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeydown);
});

onUnmounted(() => {
  if (checkInterval) clearInterval(checkInterval);
  if (undoToastTimer) clearTimeout(undoToastTimer);
  if (unlistenUpdate) unlistenUpdate();
  if (unlistenTodos) unlistenTodos();
  if (unlistenJump) unlistenJump();
  if (unlistenNotes) unlistenNotes();
  if (unlistenJumpNote) unlistenJumpNote();
  if (cleanupFocusSync) cleanupFocusSync();
  window.removeEventListener('keydown', handleGlobalKeydown);
});

const formatSingleTime = (dateStr?: string) => {
  if (!dateStr) return '';
  const d = parseLocalDate(dateStr);
  if (!d) return dateStr;
  const now = nowRef.value;
  
  const isToday = d.getDate() === now.getDate() && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow = d.getDate() === tomorrow.getDate() && d.getMonth() === tomorrow.getMonth() && d.getFullYear() === tomorrow.getFullYear();
  
  const timePart = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  
  if (isToday) return `今天 ${timePart}`;
  if (isTomorrow) return `明天 ${timePart}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${timePart}`;
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${timePart}`;
};

const formatTimeText = (dateStr?: string, startDateStr?: string) => {
  if (!dateStr && !startDateStr) return '';
  if (startDateStr && dateStr) {
    const s = formatSingleTime(startDateStr);
    const e = formatSingleTime(dateStr);
    return `${s} - ${e}`;
  }
  return formatSingleTime(dateStr || startDateStr);
};

const updateTimeTexts = (persistIfChanged = true) => {
  let changed = false;
  todos.value.forEach(task => {
    if (task.dueDate || task.startTime) {
      const newText = formatTimeText(task.dueDate, task.startTime);
      if (task.timeText !== newText) {
        task.timeText = newText;
        changed = true;
      }
    }
  });
  if (changed && persistIfChanged && !todosLoadBlocked.value) {
    saveTodos();
  }
};

const toggleComplete = (task: Todo) => {
  task.completed = !task.completed;
  if (task.completed) {
    task.completedAt = new Date().toISOString();
  } else {
    delete task.completedAt;
  }
  saveTodos();
};

const deleteTask = (id: string) => {
  const index = filteredTodos.value.findIndex(t => t.id === id);
  const target = todos.value.find(t => t.id === id);
  if (!target) return;

  const noteLinks = collectNoteLinksForTodos(new Set([id]));
  recentlyDeletedStack.value.push({
    tasks: [{ ...target }],
    timestamp: Date.now(),
    desc: `删除任务「${target.title}」`,
    noteLinks,
  });
  if (recentlyDeletedStack.value.length > 20) {
    recentlyDeletedStack.value.shift();
  }

  todos.value = todos.value.filter(t => t.id !== id);
  saveTodos();
  if (unlinkNotesForTodos(new Set([id]))) saveNotes();
  showUndoToast(`已删除「${target.title}」`);

  if (selectedTaskId.value === id) {
    const remaining = filteredTodos.value;
    if (remaining.length > 0) {
      const nextIndex = Math.min(index, remaining.length - 1);
      selectedTaskId.value = remaining[nextIndex].id;
    } else {
      selectedTaskId.value = null;
    }
  }
};

const handleUpdateTask = (updatedTask: Todo) => {
  const index = todos.value.findIndex(t => t.id === updatedTask.id);
  if (index !== -1) {
    todos.value[index] = {
      ...updatedTask,
      timeText: formatTimeText(updatedTask.dueDate, updatedTask.startTime)
    };
    saveTodos();
  }
};

const filteredTodos = computed(() => {
  let result = todos.value;
  if (searchQuery.value) {
    const query = searchQuery.value.toLowerCase();
    result = result.filter(t =>
      t.title.toLowerCase().includes(query) ||
      (t.description || '').toLowerCase().includes(query)
    );
  }
  
  if (activeCategory.value === 'today') {
    result = result.filter(t => isTodayTask(t, nowRef.value));
  } else if (activeCategory.value === 'completed') {
    result = result.filter(t => t.completed);
  }
  
  return result;
});

const groupedTodos = computed(() => {
  const list = filteredTodos.value;
  if (list.length === 0) return [];

  const groupsMap = new Map<string, Todo[]>();
  
  list.forEach(task => {
    const cat = task.category?.trim() || '未分类';
    if (!groupsMap.has(cat)) {
      groupsMap.set(cat, []);
    }
    groupsMap.get(cat)!.push(task);
  });

  const result: { name: string; tasks: Todo[] }[] = [];
  const unclassifiedTasks = groupsMap.get('未分类');
  
  groupsMap.forEach((tasks, name) => {
    if (name !== '未分类') {
      result.push({ name, tasks });
    }
  });

  if (unclassifiedTasks && unclassifiedTasks.length > 0) {
    result.push({ name: '未分类', tasks: unclassifiedTasks });
  }

  return result;
});

const existingCategories = computed(() => {
  const set = new Set<string>(['工作', '开发', '学习', '生活']);
  todos.value.forEach((t) => {
    const cat = (t.category || '').trim();
    if (cat) set.add(cat);
  });
  return Array.from(set);
});

const todayCount = computed(() => todos.value.filter(t => isTodayTask(t, nowRef.value)).length);
const todayPendingCount = computed(
  () => todos.value.filter((t) => isTodayTask(t, nowRef.value) && !t.completed).length,
);
const overdueCount = computed(
  () => todos.value.filter((t) => getOverdueDays(t, nowRef.value) > 0).length,
);
const completedCount = computed(() => todos.value.filter(t => t.completed).length);
const allCount = computed(() => todos.value.length);

// Dynamic system tray tooltip summary (B3)
let lastTrayTooltip = '';
const syncTrayTooltip = () => {
  if (!isTauriRuntime()) return;
  const pending = todayPendingCount.value;
  const overdue = overdueCount.value;
  const tooltip =
    pending === 0
      ? 'Todolist · 今日待办已全部完成'
      : overdue > 0
        ? `Todolist · 今日待办 ${pending} 项（含 ${overdue} 项逾期）`
        : `Todolist · 今日待办 ${pending} 项`;
  if (tooltip === lastTrayTooltip) return;
  lastTrayTooltip = tooltip;
  invoke('update_tray_tooltip', { tooltip }).catch(() => {});
};

watch([todayPendingCount, overdueCount], syncTrayTooltip, { immediate: true });

const handleClearCompletedClick = () => {
  const cleared = handleClearCompletedTasksFromAI();
  if (cleared > 0) {
    showUndoToast(`已清空 ${cleared} 项已完成任务`);
  }
};

const currentDate = computed(() => nowRef.value.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }));

const headerSubTitle = computed(() => {
  if (activeCategory.value === 'all') {
    return '记录每一件事，轻松掌控工作与生活';
  }
  if (activeCategory.value === 'completed') {
    return '回顾成就，保持高效';
  }
  if (activeCategory.value === 'calendar') {
    return '点击日期查看当天任务，合理规划每一天';
  }
  if (activeCategory.value === 'ai-chat') {
    return '';
  }
  if (activeCategory.value === 'notes') {
    return '随手记下想法与资料，需要动手时再转为待办';
  }
  return currentDate.value;
});

const initialStartTime = ref<string | undefined>(undefined);

const handleAddTaskClick = (startTime?: string) => {
  if (activeCategory.value === 'completed') {
    activeCategory.value = 'all';
  }
  initialStartTime.value = typeof startTime === 'string' ? startTime : undefined;
  showInlineCreate.value = true;
};

watch(activeCategory, (next, prev) => {
  showInlineCreate.value = false;
  // Clear search text when switching between tasks/calendar and notes/ai-chat
  const wasNotes = prev === 'notes';
  const isNotes = next === 'notes';
  if (wasNotes !== isNotes || next === 'ai-chat') {
    searchQuery.value = '';
  }
});


const handleInlineSave = (data: { title: string; description?: string; category?: string; startTime: string; dueDate: string; gitUrl?: string }) => {
  const newTask: Todo = {
    id: Date.now().toString(),
    title: data.title,
    description: data.description || undefined,
    category: data.category || undefined,
    gitUrl: data.gitUrl || undefined,
    completed: false,
    startTime: data.startTime || undefined,
    dueDate: data.dueDate || undefined,
    timeText: formatTimeText(data.dueDate, data.startTime),
  };
  todos.value.push(newTask);
  saveTodos();
  selectedTaskId.value = newTask.id;
  showInlineCreate.value = false;
};

// 最近删除任务暂存区（用于安全撤销与恢复）
const recentlyDeletedStack = ref<
  Array<{ tasks: Todo[]; timestamp: number; desc: string; noteLinks?: NoteConversionLink[] }>
>([]);

const handleCreateTaskFromAI = (data: {
  title: string;
  description?: string;
  category?: string;
  dueDate?: string;
  startTime?: string;
  gitUrl?: string;
  noTimeConfirmed?: boolean;
}) => {
  const providedStartTime = (data.startTime || '').trim();
  const finalStartTime = providedStartTime || (data.noTimeConfirmed ? undefined : getCurrentNowISO());
  const newTask: Todo = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: data.title,
    description: data.description?.trim() || undefined,
    category: data.category || '工作',
    completed: false,
    startTime: finalStartTime,
    dueDate: data.dueDate || undefined,
    timeText: formatTimeText(data.dueDate, finalStartTime),
    gitUrl: data.gitUrl?.trim() || undefined,
  };
  todos.value.push(newTask);
  saveTodos();
  return newTask;
};

const handleBatchCreateTasksFromAI = (
  tasks: Array<{
    title: string;
    description?: string;
    category?: string;
    dueDate?: string;
    startTime?: string;
    gitUrl?: string;
    noTimeConfirmed?: boolean;
  }>
) => {
  const createdList: Todo[] = [];
  tasks.forEach((data, index) => {
    const providedStartTime = (data.startTime || '').trim();
    const finalStartTime = providedStartTime || (data.noTimeConfirmed ? undefined : getCurrentNowISO());
    const newTask: Todo = {
      id: `${Date.now()}_${index}_${Math.random().toString(36).slice(2, 6)}`,
      title: data.title,
      description: data.description?.trim() || undefined,
      category: data.category || '工作',
      completed: false,
      startTime: finalStartTime,
      dueDate: data.dueDate || undefined,
      timeText: formatTimeText(data.dueDate, finalStartTime),
      gitUrl: data.gitUrl?.trim() || undefined,
    };
    todos.value.push(newTask);
    createdList.push(newTask);
  });
  saveTodos();
  return createdList;
};

const normalizeTaskName = (s: string) => {
  return s
    .replace(/[「」【】“”"'\s\t`·]/g, '')
    .replace(/(任务|待办|事项)$/, '')
    .toLowerCase();
};

const findTaskIndexByAI = (query: string): number => {
  if (!query) return -1;
  const raw = query.trim();
  // 1. Direct ID match
  let idx = todos.value.findIndex((t) => t.id === raw);
  if (idx !== -1) return idx;

  const cleanQ = normalizeTaskName(raw);
  if (!cleanQ) return -1;

  // 2. Exact clean title match
  idx = todos.value.findIndex((t) => normalizeTaskName(t.title) === cleanQ);
  if (idx !== -1) return idx;

  // 3. Bidirectional inclusion match
  idx = todos.value.findIndex((t) => {
    const cleanT = normalizeTaskName(t.title);
    if (!cleanT) return false;
    return cleanT.includes(cleanQ) || cleanQ.includes(cleanT);
  });
  return idx;
};

const handleCompleteTaskFromAI = (titleOrId: string) => {
  const index = findTaskIndexByAI(titleOrId);
  if (index !== -1) {
    const t = todos.value[index];
    t.completed = true;
    t.completedAt = new Date().toISOString();
    saveTodos();
    return t;
  }
  return null;
};

const handleReopenTaskFromAI = (titleOrId: string) => {
  const index = findTaskIndexByAI(titleOrId);
  if (index !== -1) {
    const t = todos.value[index];
    t.completed = false;
    t.completedAt = undefined;
    saveTodos();
    return t;
  }
  return null;
};

const handleDeleteTaskFromAI = (titleOrId: string): Todo | null => {
  const index = findTaskIndexByAI(titleOrId);
  if (index !== -1) {
    const deleted = todos.value.splice(index, 1)[0];
    const noteLinks = collectNoteLinksForTodos(new Set([deleted.id]));
    recentlyDeletedStack.value.push({
      tasks: [deleted],
      timestamp: Date.now(),
      desc: `删除任务「${deleted.title}」`,
      noteLinks,
    });
    if (recentlyDeletedStack.value.length > 20) {
      recentlyDeletedStack.value.shift();
    }
    saveTodos();
    if (unlinkNotesForTodos(new Set([deleted.id]))) saveNotes();
    return deleted;
  }
  return null;
};

const handleClearCompletedTasksFromAI = () => {
  const completedList = todos.value.filter((t) => t.completed);
  if (completedList.length > 0) {
    const todoIds = new Set(completedList.map((t) => t.id));
    const noteLinks = collectNoteLinksForTodos(todoIds);
    recentlyDeletedStack.value.push({
      tasks: [...completedList],
      timestamp: Date.now(),
      desc: `清空 ${completedList.length} 项已完成任务`,
      noteLinks,
    });
    if (recentlyDeletedStack.value.length > 20) {
      recentlyDeletedStack.value.shift();
    }
    todos.value = todos.value.filter((t) => !t.completed);
    saveTodos();
    if (unlinkNotesForTodos(todoIds)) saveNotes();
  }
  return completedList.length;
};

const handleRestoreLastDeletedFromAI = (): { count: number; titles: string[] } => {
  const last = recentlyDeletedStack.value.pop();
  if (!last || last.tasks.length === 0) {
    return { count: 0, titles: [] };
  }
  const restoredTitles: string[] = [];
  last.tasks.forEach((t) => {
    if (!todos.value.some((x) => x.id === t.id)) {
      todos.value.push(t);
      restoredTitles.push(t.title);
    }
  });
  saveTodos();
  if (restoreNoteLinks(last.noteLinks)) saveNotes();
  return { count: restoredTitles.length, titles: restoredTitles };
};

const handleUpdateTaskFromAI = (data: {
  taskTitleOrId: string;
  newTitle?: string;
  newCategory?: string;
  newDueDate?: string;
  newStartTime?: string;
  newDescription?: string;
  newGitUrl?: string;
}): Todo | null => {
  const index = findTaskIndexByAI(data.taskTitleOrId);
  if (index !== -1) {
    const task = todos.value[index];
    if (data.newTitle) task.title = data.newTitle;
    if (data.newCategory) task.category = data.newCategory;
    if (data.newStartTime !== undefined) {
      task.startTime = data.newStartTime || undefined;
    }
    if (data.newDueDate !== undefined) {
      task.dueDate = data.newDueDate || undefined;
    }
    if (data.newStartTime !== undefined || data.newDueDate !== undefined) {
      task.timeText = formatTimeText(task.dueDate, task.startTime);
    }
    if (data.newDescription !== undefined) {
      task.description = data.newDescription.trim() || undefined;
    }
    if (data.newGitUrl !== undefined) {
      task.gitUrl = data.newGitUrl.trim() || undefined;
    }
    saveTodos();
    return task;
  }
  return null;
};

</script>

<template>
  <div class="app-layout">
    <TitleBar title="Todolist" />
    <div class="app-body">
      <Sidebar 
        v-model:activeCategory="activeCategory"
        :todayCount="todayCount"
        :completedCount="completedCount"
        :allCount="allCount"
        :notesCount="notesCount"
        @open-settings="handleOpenSettings('general')"
      />

      <!-- Main Content -->
      <main class="main-content">
        <header class="header" :class="{ 'ai-chat-mode': activeCategory === 'ai-chat' }">
          <div class="header-left">
            <div>
              <h1>
                {{ activeCategory === 'today' ? '今天' : activeCategory === 'completed' ? '已完成' : activeCategory === 'calendar' ? '日历视图' : activeCategory === 'ai-chat' ? 'AI 助手' : activeCategory === 'notes' ? '便笺' : '全部任务' }}
              </h1>
              <div class="date" v-if="headerSubTitle">{{ headerSubTitle }}</div>
            </div>
          </div>
          <div class="header-right" v-if="activeCategory !== 'ai-chat'">
            <button
              v-if="activeCategory === 'completed' && completedCount > 0"
              type="button"
              class="clear-completed-btn"
              title="清空所有已完成任务（可撤销）"
              @click="handleClearCompletedClick"
            >
              清空已完成
            </button>
            <div class="search-box">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
              <input type="text" :placeholder="activeCategory === 'notes' ? '搜索便笺...' : '搜索任务...'" v-model="searchQuery">
            </div>
            <button class="new-task-btn" @click="activeCategory === 'notes' ? handleAddNoteClick() : handleAddTaskClick()">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
              {{ activeCategory === 'notes' ? '新建便笺' : '添加任务' }}
            </button>
          </div>
        </header>

    <div v-if="storageError" class="storage-error-banner" role="alert">
      <span>{{ storageError }}</span>
      <button type="button" class="storage-retry-btn" @click="loadTodos">重试加载</button>
    </div>

    <CalendarView 
      v-if="activeCategory === 'calendar'"
      :todos="todos"
      :now="nowRef"
      :searchQuery="searchQuery"
      :existingCategories="existingCategories"
      :selectedTaskId="selectedTaskId"
      :showInlineCreate="showInlineCreate"
      :initialStartTime="initialStartTime"
      @select="selectedTaskId = $event"
      @toggle="toggleComplete"
      @delete="deleteTask"
      @update-task="handleUpdateTask"
      @save-inline="handleInlineSave"
      @cancel-inline="showInlineCreate = false"
      @open-create="handleAddTaskClick"
    />

    <div v-else-if="activeCategory === 'ai-chat'" class="ai-chat-page">
      <AIChatView
        :todos="todos"
        :notes="notes"
        :now="nowRef"
        @create-task="handleCreateTaskFromAI"
        @batch-create-tasks="handleBatchCreateTasksFromAI"
        @complete-task="handleCompleteTaskFromAI"
        @reopen-task="handleReopenTaskFromAI"
        @delete-task="handleDeleteTaskFromAI"
        @clear-completed-tasks="handleClearCompletedTasksFromAI"
        @update-task="handleUpdateTaskFromAI"
        @restore-last-deleted="(cb) => { const res = handleRestoreLastDeletedFromAI(); if (cb) cb(res); }"
        @create-note="handleCreateNoteFromAI"
        @update-note="handleUpdateNoteFromAI"
        @convert-note-to-todo="handleConvertNoteToTodo"
        @open-settings="(tab) => handleOpenSettings(tab || 'ai')"
      />
    </div>

    <NotesView
      v-else-if="activeCategory === 'notes'"
      :notes="notes"
      :now="nowRef"
      :searchQuery="searchQuery"
      :highlightNoteId="highlightNoteId"
      :createRequested="noteCreateRequested"
      @save="handleSaveNote"
      @delete="handleDeleteNote"
      @convert="handleConvertNoteToTodo"
      @open-todo="(id) => handleJumpToTask({ taskId: id })"
      @create-consumed="noteCreateRequested = false"
    />
    <div v-else class="task-list">
      <!-- Create Card Section when active -->
      <div v-if="showInlineCreate && activeCategory !== 'completed'" class="category-group-section create-section">
        <div class="category-group-header">
          <div class="header-tag">
            <svg class="header-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="12" y1="5" x2="12" y2="19"></line>
              <line x1="5" y1="12" x2="19" y2="12"></line>
            </svg>
            <span class="group-title">添加任务</span>
          </div>
          <div class="group-divider"></div>
        </div>
        <div class="category-task-grid">
          <InlineTaskCard 
            :initialStartTime="initialStartTime"
            :existingCategories="existingCategories"
            @save="handleInlineSave" 
            @cancel="showInlineCreate = false" 
          />
        </div>
      </div>

      <!-- Grouped Category Sections -->
      <div 
        v-for="group in groupedTodos" 
        :key="group.name" 
        class="category-group-section"
      >
        <div class="category-group-header">
          <div class="header-tag">
            <svg class="header-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>
              <line x1="7" y1="7" x2="7.01" y2="7"></line>
            </svg>
            <span class="group-title">{{ group.name }}</span>
            <span class="group-count">{{ group.tasks.length }}</span>
          </div>
          <div class="group-divider"></div>
        </div>

        <div class="category-task-grid">
          <TransitionGroup name="list">
            <TaskItem 
              v-for="task in group.tasks" 
              :key="task.id" 
              :data-task-id="task.id"
              :task="task" 
              :now="nowRef"
              :existingCategories="existingCategories"
              :isSelected="task.id === selectedTaskId"
              @select="selectedTaskId = $event"
              @toggle="toggleComplete" 
              @delete="deleteTask" 
              @update-task="handleUpdateTask"
            />
          </TransitionGroup>
        </div>
      </div>

      <div v-if="filteredTodos.length === 0 && !showInlineCreate" class="no-more">
        {{ searchQuery.trim() ? '没有找到匹配的任务' : '没有更多任务了' }}
      </div>
    </div>
  </main>
</div>
</div>

  <SettingsModal
    :show="showSettingsModal"
    :initial-tab="settingsModalTab"
    @close="showSettingsModal = false"
  />

  <!-- 启动自动检查更新弹窗 -->
  <UpdateModal
    :show="showStartupUpdateModal"
    :current-version="currentVersion"
    :update-info="pendingUpdate"
    :update-busy="updateBusy"
    :progress-percent="progressPercent"
    :error-msg="updateError"
    @close="showStartupUpdateModal = false"
    @view-changelog="showStartupUpdateModal = false; showChangelogModal = true"
    @install="installUpdate"
  />

  <ChangelogModal
    :show="showChangelogModal"
    @close="showChangelogModal = false"
  />

  <!-- 手动删除任务撤销提示 -->
  <Transition name="fade">
    <div v-if="undoToast.visible" class="undo-toast" role="status">
      <span class="undo-toast-text">{{ undoToast.message }}</span>
      <button type="button" class="undo-toast-btn" @click="handleUndoDeleteToast">撤销</button>
    </div>
  </Transition>
</template>

<style scoped>
.storage-error-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  margin-bottom: 12px;
  border-radius: 10px;
  background: rgba(239, 68, 68, 0.12);
  border: 1px solid rgba(239, 68, 68, 0.35);
  color: var(--danger-color, #ef4444);
  font-size: 13px;
}

.storage-retry-btn {
  flex-shrink: 0;
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  cursor: pointer;
}

.undo-toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 9500;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--bg-sidebar);
  border: 1px solid var(--border-color);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.2);
  color: var(--text-main);
  font-size: 13px;
}

.undo-toast-btn {
  border: none;
  background: var(--primary-color);
  color: #fff;
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.clear-completed-btn {
  height: 32px;
  padding: 0 10px;
  border: 1px solid rgba(239, 68, 68, 0.35);
  border-radius: 6px;
  background: rgba(239, 68, 68, 0.08);
  color: var(--danger-color, #ef4444);
  font-size: 0.82rem;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.18s ease;
}

.clear-completed-btn:hover {
  background: rgba(239, 68, 68, 0.16);
  border-color: var(--danger-color, #ef4444);
}

/* AI 助手页顶栏紧凑排版，带有与输入框顶部一致的精致分割横线 */
.header.ai-chat-mode {
  margin-bottom: 0.75rem;
  padding-bottom: 0.75rem;
  border-bottom: 1px solid var(--border-color);
  align-items: center;
}

.header.ai-chat-mode .header-left h1 {
  margin-bottom: 0;
}

/* AI 助手页包装容器：紧凑承接标题，占据剩余全部视口高度 */
.ai-chat-page {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  margin-top: 0;
}
</style>
