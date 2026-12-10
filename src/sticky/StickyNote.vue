<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick, type StyleValue } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import type { Todo } from '../types';
import { toYYYYMMDD, isTodayTask } from '../utils/date';
import { getPaperTheme, matchPaperTheme, NOTY_PALETTE, type PaperTheme } from '../utils/categoryColor';
import { EVENTS, type ThemeChangedPayload, type TodosChangedPayload } from '../events';
import { useTheme } from '../composables/useTheme';
import {
  dockLayout,
  type DockAnchor,
  type DockRectP,
  type DockState,
  MAX_VISIBLE_TABS,
  OVERFLOW_TAB_H,
  TAB_H,
  TAB_OVERLAP,
} from './geometry';

const { initTheme, applyExternalTheme, primaryColor, themeColors } = useTheme();

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------
const todos = ref<Todo[]>([]);
const now = ref(new Date());
const loading = ref(true);
const sheetVisible = ref(false);

// ---------------------------------------------------------------------------
// Dock state machine + geometry
// ---------------------------------------------------------------------------
const state = ref<DockState>('idle');
const anchor = ref<DockAnchor | null>(null);
const activeId = ref<string | null>(null);
const themePaperColor = computed(() => getPaperTheme(primaryColor.value).id);
const availableNoteColors = computed(() => {
  const supportedColors = new Set(themeColors.map((color) => color.toLowerCase()));
  return NOTY_PALETTE.filter((color) => supportedColors.has(color.chip.toLowerCase()));
});

// Resolve the paper color for a task: an explicit color override wins, otherwise
// every task follows the current app theme color (category never drives the color).
function resolveNoteColorId(t: Todo | null | undefined): string {
  if (!t) return themePaperColor.value;
  if (t.color && matchPaperTheme(t.color)) return t.color;
  return themePaperColor.value;
}

// Editing fields for open/create note
const editTitle = ref('');
const editDescription = ref('');
const editColor = ref(themePaperColor.value);
const editColorTouched = ref(false);
const saveStatusText = ref('已自动保存');

watch(themePaperColor, (color) => {
  if (state.value === 'create' && !editColorTouched.value) editColor.value = color;
});

const titleInputRef = ref<HTMLInputElement | null>(null);
const descTextareaRef = ref<HTMLTextAreaElement | null>(null);

const OPEN_IDLE_MS = 60000;
const SHEET_LEAVE_MS = 180;

let idleTimer: ReturnType<typeof setTimeout> | undefined;
let saveDebounceTimer: ReturnType<typeof setTimeout> | undefined;
let saveStatusResetTimer: ReturnType<typeof setTimeout> | undefined;
let sheetSequence = 0;
let unlistenTodos: (() => void) | undefined;

// Completed tasks disappear from the dock entirely; only unfinished tasks that
// belong to today are shown as tabs.
function isDockVisible(t: Todo): boolean {
  return !t.completed && isTodayTask(t, now.value);
}

const allToday = computed(() => todos.value.filter(isDockVisible));

const rows = computed(() => allToday.value.slice());

const hasOverflow = computed(() => rows.value.length > MAX_VISIBLE_TABS);
const visibleTaskRows = computed(() =>
  rows.value.slice(0, MAX_VISIBLE_TABS - (hasOverflow.value ? 1 : 0))
);
const overflowCount = computed(() => rows.value.length - visibleTaskRows.value.length);
const renderedTabCount = computed(() =>
  visibleTaskRows.value.length + (overflowCount.value > 0 ? 1 : 0)
);
const overflowTargetId = computed(() => rows.value[visibleTaskRows.value.length]?.id);

const activeIndex = computed(() => {
  if (state.value === 'create') return renderedTabCount.value;
  const idx = visibleTaskRows.value.findIndex((t) => t.id === activeId.value);
  return idx >= 0 ? idx : 0;
});

const cardTopPx = computed(() => {
  if (state.value === 'create' && overflowCount.value > 0) {
    return 8
      + (MAX_VISIBLE_TABS - 1) * (TAB_H - TAB_OVERLAP)
      + OVERFLOW_TAB_H
      - TAB_OVERLAP;
  }
  return 8 + activeIndex.value * (TAB_H - TAB_OVERLAP);
});

const active = computed(
  () => rows.value.find((t) => t.id === activeId.value) ?? null
);

const activeColorId = computed(() => resolveNoteColorId(active.value));

const currentTheme = computed<PaperTheme>(() => {
  if (state.value === 'create') {
    return getPaperTheme(editColor.value);
  }
  return getPaperTheme(activeColorId.value);
});

function getRowTheme(t: Todo): PaperTheme {
  return getPaperTheme(resolveNoteColorId(t));
}

function paperStyle(theme: PaperTheme): StyleValue {
  return {
    backgroundColor: theme.bg,
    color: '#1E293B',
    // Buttons inside the paper follow the note's own color, not the app theme.
    '--noty-accent': theme.chip,
  };
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------
async function applyRect(r: DockRectP): Promise<void> {
  try {
    await invoke('apply_dock_geometry', {
      x: r.xP,
      y: r.yP,
      width: r.wP,
      height: r.hP,
    });
  } catch (e) {
    console.error('apply_dock_geometry failed:', e);
  }
}

async function refreshAnchor(): Promise<DockAnchor> {
  try {
    const a = await invoke<DockAnchor>('get_dock_anchor');
    anchor.value = a;
    return a;
  } catch (e) {
    console.error('get_dock_anchor failed:', e);
    if (anchor.value) return anchor.value;
    throw e;
  }
}

async function goState(next: DockState, pickId?: string | null) {
  const prevId = activeId.value;
  if (pickId !== undefined) {
    activeId.value = pickId ?? null;
    if (active.value) {
      editTitle.value = active.value.title || '';
      editDescription.value = active.value.description || '';
      editColor.value = resolveNoteColorId(active.value);
      setStableSaveStatus();
    }
  }

  if (next === 'create') {
    editTitle.value = '';
    editDescription.value = '';
    editColor.value = themePaperColor.value;
    editColorTouched.value = false;
    setStableSaveStatus();
  }

  if (state.value === next && next !== 'open' && prevId === activeId.value) return;
  if (next === 'open' && !active.value) return;

  const prev = state.value;
  const shouldUpdate = prev !== next || (next === 'open' && prevId !== activeId.value);
  if (!shouldUpdate) return;

  const a = anchor.value ?? (await refreshAnchor());
  const rect = dockLayout(a, next, rows.value.length, activeIndex.value);

  state.value = next;
  await applyRect(rect);
}

function transition(next: DockState, pickId?: string | null) {
  void goState(next, pickId);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function openSheet(next: 'open' | 'create', pickId?: string | null) {
  const sequence = ++sheetSequence;
  sheetVisible.value = false;
  await nextTick();
  await goState(next, pickId);

  if (sequence !== sheetSequence) return;
  sheetVisible.value = true;

  if (next === 'create') {
    await nextTick();
    titleInputRef.value?.focus();
  }
}

async function closeSheet() {
  const sequence = ++sheetSequence;
  sheetVisible.value = false;
  await wait(SHEET_LEAVE_MS);

  if (sequence !== sheetSequence) return;
  await goState('idle');
}

// Re-applies the current pose after task data changes so the OS window always
// encloses the rendered tab stack and action capsule.
async function syncCurrentDockGeometry() {
  const a = anchor.value ?? (await refreshAnchor());
  const rect = dockLayout(a, state.value, rows.value.length, activeIndex.value);
  await applyRect(rect);
}

// ---------------------------------------------------------------------------
// Pointer / Idle
// ---------------------------------------------------------------------------
function armCollapse() {
  if (idleTimer) clearTimeout(idleTimer);
  if (state.value === 'create') return;
  // Nothing visible to collapse from idle — the color column is permanent.
  if (state.value === 'idle') return;
  idleTimer = setTimeout(() => {
    if (state.value !== 'idle') void closeSheet();
  }, OPEN_IDLE_MS);
}

function pokeClock() {
  now.value = new Date();
}

function handlePointerEnter() {
  pokeClock();
  // No hover-to-open: the color dock is always present. Just keep an open sheet alive.
  if (state.value !== 'idle') armCollapse();
}

function handlePointerMove() {
  pokeClock();
  if (state.value !== 'idle') armCollapse();
}

function handlePointerLeave() {
  if (state.value !== 'idle') armCollapse();
}

function openTask(t: Todo) {
  if (state.value === 'open' && activeId.value === t.id) {
    void closeSheet();
    return;
  }

  if (state.value === 'open') {
    void goState('open', t.id);
    return;
  }

  void openSheet('open', t.id);
}

// ---------------------------------------------------------------------------
// Note Editing & Auto-Save
// ---------------------------------------------------------------------------
function selectColor(colorId: string) {
  editColor.value = colorId;
  editColorTouched.value = true;
  if (state.value === 'open' && active.value) {
    active.value.color = colorId;
    triggerAutoSave();
  }
}

const SAVED_NOTICE_MS = 2000;

function setStableSaveStatus() {
  if (saveStatusResetTimer) clearTimeout(saveStatusResetTimer);
  saveStatusResetTimer = undefined;
  saveStatusText.value = '已自动保存';
}

function showRecentSaveStatus() {
  if (saveStatusResetTimer) clearTimeout(saveStatusResetTimer);
  saveStatusText.value = '刚刚保存';
  saveStatusResetTimer = setTimeout(() => {
    saveStatusText.value = '已自动保存';
    saveStatusResetTimer = undefined;
  }, SAVED_NOTICE_MS);
}

function triggerAutoSave() {
  if (saveStatusResetTimer) clearTimeout(saveStatusResetTimer);
  saveStatusResetTimer = undefined;
  saveStatusText.value = '保存中…';
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(async () => {
    const note = active.value;
    if (state.value !== 'open' || !note) return;

    note.title = editTitle.value.trim() || '无标题便笺';
    note.description = editDescription.value;
    note.color = editColor.value;
    await saveTodos();
    emit(EVENTS.todosChanged, { source: 'sticky' }).catch(() => {});

    if (state.value === 'open' && active.value?.id === note.id) {
      showRecentSaveStatus();
    }
  }, 350);
}

async function startCreate() {
  if (state.value === 'create') {
    titleInputRef.value?.focus();
    return;
  }

  if (state.value === 'open') {
    await goState('create');
    await nextTick();
    titleInputRef.value?.focus();
    return;
  }

  await openSheet('create');
}

function cancelCreate() {
  void closeSheet();
}

async function saveNewNote() {
  const title = editTitle.value.trim();
  if (!title) return;

  const id = Date.now().toString();
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');

  const newTodo: Todo = {
    id,
    title,
    description: editDescription.value.trim() || undefined,
    color: editColor.value,
    completed: false,
    startTime: d.toISOString(),
    timeText: `${hh}:${min}`,
  };

  todos.value.unshift(newTodo);
  await saveTodos();

  emit(EVENTS.todosChanged, { source: 'sticky' }).catch(() => {});
  activeId.value = id;
  transition('open', id);
}

async function toggleDone(t: Todo, event?: Event) {
  if (event) event.stopPropagation();
  const completed = !t.completed;
  t.completed = completed;
  if (completed) t.completedAt = toYYYYMMDD(new Date());
  else delete t.completedAt;
  await saveTodos();
  loadFromDisk(false).catch(() => {});
  emit(EVENTS.todosChanged, { source: 'sticky' }).catch(() => {});
  armCollapse();
}

async function deleteTask(t: Todo) {
  const sequence = ++sheetSequence;
  sheetVisible.value = false;
  await wait(SHEET_LEAVE_MS);
  if (sequence !== sheetSequence) return;

  todos.value = todos.value.filter((item) => item.id !== t.id);
  await saveTodos();
  emit(EVENTS.todosChanged, { source: 'sticky' }).catch(() => {});
  activeId.value = null;
  await goState('idle');
}

function openInApp(taskId?: string) {
  if (!taskId) return;
  emit(EVENTS.jumpToTask, { taskId }).catch(() => {});
}

function collapseDock() {
  transition('collapsed');
}

function expandDock() {
  transition('idle');
}

function handleGlobalKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (state.value === 'create' || state.value === 'open') {
      void closeSheet();
    }
  }
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------
const saveTodos = async () => {
  try {
    await invoke('save_todos', { data: JSON.stringify(todos.value) });
  } catch (e) {
    console.error('Failed to save todos:', e);
  }
};

const loadFromDisk = async (first = false) => {
  pokeClock();
  let geometryAlreadyUpdated = false;
  try {
    const data: string = await invoke('load_todos');
    const parsed: Todo[] = JSON.parse(data);
    todos.value = parsed;

    const activeStillVisible = parsed.some(
      (t) => t.id === activeId.value && isDockVisible(t),
    );
    if (activeId.value && !activeStillVisible) {
      activeId.value = null;
      if (state.value === 'open') {
        await goState('idle');
        geometryAlreadyUpdated = true;
      }
    }
  } catch (e) {
    console.error('Failed to load todos from disk in sticky:', e);
  } finally {
    if (first) loading.value = false;
    if (!geometryAlreadyUpdated) {
      try {
        await syncCurrentDockGeometry();
      } catch (e) {
        console.error('Failed to sync sticky dock geometry:', e);
      }
    }
  }
};

let unlistenTheme: (() => void) | undefined;
let unlistenCollapse: (() => void) | undefined;

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------
onMounted(async () => {
  await initTheme();
  window.addEventListener('keydown', handleGlobalKeydown);

  await loadFromDisk(true);

  try {
    unlistenTodos = await listen<TodosChangedPayload>(
      EVENTS.todosChanged,
      (ev) => {
        const p = ev?.payload;
        if (!p || p.source === 'sticky') return;
        loadFromDisk(false);
      },
    );
  } catch (e) {
    console.warn('Failed to listen todos-changed:', e);
  }

  try {
    unlistenTheme = await listen<ThemeChangedPayload>(EVENTS.themeChanged, (ev) => {
      if (ev.payload) applyExternalTheme(ev.payload);
    });
  } catch (e) {
    console.warn('Failed to listen theme-changed:', e);
  }

  try {
    unlistenCollapse = await listen(EVENTS.collapseSticky, async () => {
      if (state.value === 'collapsed') return;

      try {
        await goState('collapsed');
      } catch (e) {
        console.error('Failed to reset collapsed sticky state:', e);
      }
    });
  } catch (e) {
    console.warn('Failed to listen collapse-sticky-state:', e);
  }
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleGlobalKeydown);
  if (idleTimer) clearTimeout(idleTimer);
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  if (saveStatusResetTimer) clearTimeout(saveStatusResetTimer);
  if (unlistenTodos) unlistenTodos();
  if (unlistenTheme) unlistenTheme();
  if (unlistenCollapse) unlistenCollapse();
});
</script>

<template>
  <div
    class="dock"
    :class="state"
    @pointerenter="handlePointerEnter"
    @pointermove="handlePointerMove"
    @pointerleave="handlePointerLeave"
  >
    <aside class="dock-col" :class="{ collapsed: state === 'collapsed', compact: state === 'idle' && visibleTaskRows.length === 0, emptyCreate: state === 'create' && visibleTaskRows.length === 0 }">
      <div v-if="state !== 'collapsed'" class="dock-list">
        <button
          v-for="t in visibleTaskRows"
          :key="t.id"
          class="dock-tab"
          :class="{ done: t.completed, active: state === 'open' && activeId === t.id }"
          :style="{ backgroundColor: getRowTheme(t).bg }"
          :title="t.title"
          @click="openTask(t)"
        >
          <span class="dock-tab-title">{{ t.title || '便笺' }}</span>
        </button>

        <button
          v-if="overflowCount > 0"
          type="button"
          class="dock-tab dock-overflow-tab"
          :style="{ backgroundColor: getPaperTheme(themePaperColor).bg }"
          :title="`还有 ${overflowCount} 个便笺`"
          :aria-label="`还有 ${overflowCount} 个便笺，点击在主界面查看`"
          @click="openInApp(overflowTargetId)"
        >
          <span class="dock-overflow-count">+{{ overflowCount }}</span>
        </button>
      </div>

      <div
        class="dock-actions"
        :class="{ collapsed: state === 'collapsed', compact: state === 'idle' && visibleTaskRows.length === 0, emptyCreate: state === 'create' && visibleTaskRows.length === 0 }"
        role="group"
        aria-label="便签操作"
      >
        <button
          v-if="state === 'collapsed'"
          class="dock-expand-btn"
          aria-label="展开便签栏"
          title="展开便签栏"
          @click="expandDock"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 18 9 12 15 6"></polyline>
          </svg>
        </button>

        <template v-else>
          <!-- New-note action -->
          <button
            class="dock-new-btn"
            :class="{ active: state === 'create' }"
            aria-label="新建便笺"
            title="新建便笺"
            @click="startCreate"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
              <line x1="12" y1="5" x2="12" y2="19"></line>
              <line x1="5" y1="12" x2="19" y2="12"></line>
            </svg>
          </button>

          <!-- Collapse action -->
          <button
            class="dock-collapse-btn"
            aria-label="收起便签栏"
            title="收起便签栏 (保留边缘展开条)"
            @click="collapseDock"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6"></polyline>
            </svg>
          </button>
        </template>
      </div>
    </aside>

    <!-- Note paper sheet: smoothly slides out and unfolds to the left of the dock column -->
    <Transition name="noty-fade-slide">
      <section
        v-if="sheetVisible && state === 'open' && active"
        key="open"
        class="noty-sheet open"
        :style="{ '--card-top': `${cardTopPx}px` }"
      >
        <div class="noty-paper-card" :style="paperStyle(currentTheme)">
          <div class="noty-main-area">
            <!-- Content -->
            <div class="noty-content">
              <div class="noty-title-row">
                <input
                  v-model="editTitle"
                  type="text"
                  class="noty-title-input"
                  placeholder="便笺标题..."
                  aria-label="便笺标题"
                  @input="triggerAutoSave"
                />
                <div class="noty-title-meta">
                  <span class="noty-saved-status" aria-live="polite">{{ saveStatusText }}</span>
                  <button class="noty-icon-btn" @click="openInApp(active.id)" title="在应用中打开" aria-label="在应用中打开">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                      <polyline points="15 3 21 3 21 9"></polyline>
                      <line x1="10" y1="14" x2="21" y2="3"></line>
                    </svg>
                  </button>
                </div>
              </div>
              <textarea
                v-model="editDescription"
                class="noty-body-textarea"
                placeholder="在此写下内容，支持多行与便笺便条..."
                aria-label="便笺详情"
                @input="triggerAutoSave"
              ></textarea>
            </div>

            <!-- Bottom toolbar -->
            <div class="noty-bottom-bar">
              <div class="noty-color-chips">
                <button
                  v-for="color in availableNoteColors"
                  :key="color.id"
                  class="color-dot"
                  :class="{ active: activeColorId === color.id }"
                  :style="{ backgroundColor: color.chip }"
                  :title="color.name"
                  @click="selectColor(color.id)"
                >
                  <svg
                    v-if="activeColorId === color.id"
                    width="9" height="9" viewBox="0 0 24 24" fill="none"
                    stroke="#ffffff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"
                  >
                    <polyline points="20 6 9 17 4 12"></polyline>
                  </svg>
                </button>
              </div>

              <div class="noty-action-pills">
                <button class="pill-btn" @click="toggleDone(active)">
                  {{ active.completed ? '取消完成' : '标记完成' }}
                </button>
                <button class="pill-btn pill-delete" @click="deleteTask(active)">
                  删除
                </button>
                <button class="pill-btn" @click="closeSheet">
                  关闭
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section
        v-else-if="sheetVisible && state === 'create'"
        key="create"
        class="noty-sheet create"
        :style="{ '--card-top': `${cardTopPx}px` }"
      >
        <div class="noty-paper-card" :style="paperStyle(currentTheme)">
          <div class="noty-main-area">
            <div class="noty-content">
              <div class="noty-title-row">
                <input
                  ref="titleInputRef"
                  v-model="editTitle"
                  type="text"
                  class="noty-title-input"
                  placeholder="便笺标题..."
                  aria-label="便笺标题"
                  @keyup.enter="descTextareaRef?.focus()"
                />
              </div>
              <textarea
                ref="descTextareaRef"
                v-model="editDescription"
                class="noty-body-textarea"
                placeholder="记录便笺详情..."
                aria-label="便笺详情"
              ></textarea>
            </div>

            <div class="noty-bottom-bar">
              <div class="noty-color-chips">
                <button
                  v-for="color in availableNoteColors"
                  :key="color.id"
                  class="color-dot"
                  :class="{ active: editColor === color.id }"
                  :style="{ backgroundColor: color.chip }"
                  :title="color.name"
                  @click="selectColor(color.id)"
                >
                  <svg
                    v-if="editColor === color.id"
                    width="9" height="9" viewBox="0 0 24 24" fill="none"
                    stroke="#ffffff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"
                  >
                    <polyline points="20 6 9 17 4 12"></polyline>
                  </svg>
                </button>
              </div>

              <div class="noty-action-pills">
                <button class="pill-btn pill-save" :disabled="!editTitle.trim()" @click="saveNewNote">
                  保存便笺
                </button>
                <button class="pill-btn" @click="cancelCreate">
                  取消
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </Transition>
  </div>
</template>
