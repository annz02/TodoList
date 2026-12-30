<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick, type StyleValue } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import type { Note, Todo } from '../types';
import { formatLocalTimeHHmm } from '../utils/date';
import { getPaperTheme, matchPaperTheme, NOTY_PALETTE, type PaperTheme } from '../utils/categoryColor';
import { EVENTS, type ThemeChangedPayload, type NotesChangedPayload, type TodosChangedPayload } from '../events';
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
const notes = ref<Note[]>([]);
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

// An explicit note color wins; otherwise the note follows the app theme color.
function resolveNoteColorId(n: Note | null | undefined): string {
  if (!n) return themePaperColor.value;
  if (n.color && matchPaperTheme(n.color)) return n.color;
  return themePaperColor.value;
}

// Editing fields for open/create note
const editTitle = ref('');
const editContent = ref('');
const editColor = ref(themePaperColor.value);
const editColorTouched = ref(false);
const saveStatusText = ref('已自动保存');

watch(themePaperColor, (color) => {
  if (state.value === 'create' && !editColorTouched.value) editColor.value = color;
});

const titleInputRef = ref<HTMLInputElement | null>(null);
const contentTextareaRef = ref<HTMLTextAreaElement | null>(null);

const OPEN_IDLE_MS = 60000;
const SHEET_LEAVE_MS = 180;

let idleTimer: ReturnType<typeof setTimeout> | undefined;
let saveDebounceTimer: ReturnType<typeof setTimeout> | undefined;
let saveStatusResetTimer: ReturnType<typeof setTimeout> | undefined;
let sheetSequence = 0;
let unlistenNotes: (() => void) | undefined;

// Stable order: pinned first, then newest created. Editing a note must not make
// its bookmark jump around while the user is typing.
const allNotes = computed(() =>
  notes.value
    .slice()
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        (b.createdAt || '').localeCompare(a.createdAt || '')
    )
);

const rows = computed(() => allNotes.value.slice());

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
  const idx = visibleTaskRows.value.findIndex((n) => n.id === activeId.value);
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
  () => rows.value.find((n) => n.id === activeId.value) ?? null
);

const activeColorId = computed(() => resolveNoteColorId(active.value));

const currentTheme = computed<PaperTheme>(() => {
  if (state.value === 'create') {
    return getPaperTheme(editColor.value);
  }
  return getPaperTheme(activeColorId.value);
});

function getRowTheme(n: Note): PaperTheme {
  return getPaperTheme(resolveNoteColorId(n));
}

function paperStyle(theme: PaperTheme): StyleValue {
  return {
    backgroundColor: theme.bg,
    color: '#1E293B',
    // Buttons inside the paper follow the note's own color, not the app theme.
    '--noty-accent': theme.chip,
  };
}

function formatUpdated(n: Note): string {
  const raw = n.updatedAt || n.createdAt;
  return raw ? formatLocalTimeHHmm(raw) : '';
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
      editContent.value = active.value.content || '';
      editColor.value = resolveNoteColorId(active.value);
      setStableSaveStatus();
    }
  }

  if (next === 'create') {
    editTitle.value = '';
    editContent.value = '';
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
  await flushPendingSave();
  const sequence = ++sheetSequence;
  sheetVisible.value = false;
  await wait(SHEET_LEAVE_MS);

  if (sequence !== sheetSequence) return;
  await goState('idle');
}

// Re-applies the current pose after note data changes so the OS window always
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

function handlePointerEnter() {
  // No hover-to-open: the color dock is always present. Just keep an open sheet alive.
  if (state.value !== 'idle') armCollapse();
}

function handlePointerMove() {
  if (state.value !== 'idle') armCollapse();
}

function handlePointerLeave() {
  if (state.value !== 'idle') armCollapse();
}

function openNote(n: Note) {
  if (state.value === 'open' && activeId.value === n.id) {
    void closeSheet();
    return;
  }

  if (state.value === 'open') {
    void (async () => {
      await flushPendingSave();
      await goState('open', n.id);
    })();
    return;
  }

  void openSheet('open', n.id);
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

// Write the current draft into the note object and persist. Kept in one place so
// closing/switching can flush a pending debounce without losing edits.
async function commitDraft(note: Note) {
  note.title = editTitle.value.trim() || '无标题便笺';
  note.content = editContent.value;
  note.color = editColor.value;
  note.updatedAt = new Date().toISOString();
  await saveNotes();
  emit(EVENTS.notesChanged, { source: 'sticky' }).catch(() => {});
}

async function flushPendingSave() {
  if (!saveDebounceTimer) return;
  clearTimeout(saveDebounceTimer);
  saveDebounceTimer = undefined;
  const note = active.value;
  if (state.value !== 'open' || !note) return;
  await commitDraft(note);
}

function triggerAutoSave() {
  if (saveStatusResetTimer) clearTimeout(saveStatusResetTimer);
  saveStatusResetTimer = undefined;
  saveStatusText.value = '保存中…';
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(async () => {
    saveDebounceTimer = undefined;
    const note = active.value;
    if (state.value !== 'open' || !note) return;

    await commitDraft(note);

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
    await flushPendingSave();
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
  const rawTitle = editTitle.value.trim();
  const rawContent = editContent.value.trim();
  if (!rawTitle && !rawContent) return;
  const title = rawTitle || '无标题便笺';

  const nowIso = new Date().toISOString();
  const newNote: Note = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title,
    content: editContent.value,
    color: editColor.value,
    pinned: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  notes.value.unshift(newNote);
  await saveNotes();

  emit(EVENTS.notesChanged, { source: 'sticky' }).catch(() => {});
  activeId.value = newNote.id;
  transition('open', newNote.id);
}

async function togglePin(n: Note) {
  await flushPendingSave();
  n.pinned = !n.pinned;
  await saveNotes();
  emit(EVENTS.notesChanged, { source: 'sticky' }).catch(() => {});
  await loadFromDisk(false);
  armCollapse();
}


async function deleteNote(n: Note) {
  // Cancel any pending debounced autosave so it cannot fire during the leave animation.
  if (saveDebounceTimer) {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = undefined;
  }
  const sequence = ++sheetSequence;
  sheetVisible.value = false;
  await wait(SHEET_LEAVE_MS);
  if (sequence !== sheetSequence) return;

  notes.value = notes.value.filter((item) => item.id !== n.id);
  await saveNotes();
  emit(EVENTS.notesChanged, { source: 'sticky' }).catch(() => {});
  activeId.value = null;
  await goState('idle');
  await loadFromDisk(false);
}

// Turn the note into a real todo atomically via Rust `append_todo` so concurrent
// writes from the main window are never overwritten.
async function convertToTodo(n: Note) {
  if (n.convertedTodoId) return;
  await flushPendingSave();

  const now = new Date();
  const newTodo: Todo = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: n.title || '无标题便笺',
    description: (n.content || '').trim() || undefined,
    completed: false,
    startTime: now.toISOString(),
    timeText: formatLocalTimeHHmm(now),
  };

  try {
    await invoke('append_todo', { todoJson: JSON.stringify(newTodo) });
    emit(EVENTS.todosChanged, { source: 'sticky' } as TodosChangedPayload).catch(() => {});
  } catch (e) {
    console.error('Failed to save converted todo:', e);
    return;
  }

  n.convertedTodoId = newTodo.id;
  n.convertedAt = now.toISOString();
  n.updatedAt = now.toISOString();
  await saveNotes();
  emit(EVENTS.notesChanged, { source: 'sticky' }).catch(() => {});
  showRecentSaveStatus();
}

function openNoteInApp(noteId?: string) {
  if (!noteId) return;
  emit(EVENTS.jumpToNote, { noteId }).catch(() => {});
}

function openTodoInApp(todoId?: string) {
  if (!todoId) return;
  emit(EVENTS.jumpToTask, { taskId: todoId }).catch(() => {});
}

function collapseDock() {
  void (async () => {
    await flushPendingSave();
    await goState('collapsed');
  })();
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
const saveNotes = async () => {
  try {
    await invoke('save_notes', { data: JSON.stringify(notes.value) });
  } catch (e) {
    console.error('Failed to save notes:', e);
  }
};

const loadFromDisk = async (first = false) => {
  let geometryAlreadyUpdated = false;
  try {
    const data: string = await invoke('load_notes');
    const parsed: Note[] = JSON.parse(data);
    notes.value = parsed;

    const activeStillVisible = parsed.some((n) => n.id === activeId.value);
    if (activeId.value && !activeStillVisible) {
      activeId.value = null;
      if (state.value === 'open') {
        await goState('idle');
        geometryAlreadyUpdated = true;
      }
    }
  } catch (e) {
    console.error('Failed to load notes from disk in sticky:', e);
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
    unlistenNotes = await listen<NotesChangedPayload>(
      EVENTS.notesChanged,
      (ev) => {
        const p = ev?.payload;
        if (!p || p.source === 'sticky') return;
        loadFromDisk(false);
      },
    );
  } catch (e) {
    console.warn('Failed to listen notes-changed:', e);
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
      await flushPendingSave();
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
  if (unlistenNotes) unlistenNotes();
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
          v-for="n in visibleTaskRows"
          :key="n.id"
          class="dock-tab"
          :class="{ active: state === 'open' && activeId === n.id, pinned: n.pinned }"
          :style="{ backgroundColor: getRowTheme(n).bg }"
          :title="n.pinned ? `${n.title}（置顶）` : n.title"
          @click="openNote(n)"
        >
          <span v-if="n.pinned" class="dock-tab-pin" aria-hidden="true"></span>
          <span class="dock-tab-title">{{ n.title || '便笺' }}</span>
        </button>

        <button
          v-if="overflowCount > 0"
          type="button"
          class="dock-tab dock-overflow-tab"
          :style="{ backgroundColor: getPaperTheme(themePaperColor).bg }"
          :title="`还有 ${overflowCount} 个便笺`"
          :aria-label="`还有 ${overflowCount} 个便笺，点击在主界面查看`"
          @click="openNoteInApp(overflowTargetId)"
        >
          <span class="dock-overflow-count">+{{ overflowCount }}</span>
        </button>
      </div>

      <div
        class="dock-actions"
        :class="{ collapsed: state === 'collapsed', compact: state === 'idle' && visibleTaskRows.length === 0, emptyCreate: state === 'create' && visibleTaskRows.length === 0 }"
        role="group"
        aria-label="便笺操作"
      >
        <button
          v-if="state === 'collapsed'"
          class="dock-expand-btn"
          aria-label="展开便笺栏"
          title="展开便笺栏"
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
            aria-label="收起便笺栏"
            title="收起便笺栏 (保留边缘展开条)"
            @click="collapseDock"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6"></polyline>
            </svg>
          </button>
        </template>
      </div>
    </aside>

    <!-- Note paper sheet -->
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
                  <span class="noty-note-time" v-if="formatUpdated(active)">{{ formatUpdated(active) }}</span>
                  <span class="noty-saved-status" aria-live="polite">{{ saveStatusText }}</span>
                  <button class="noty-icon-btn" @click="openNoteInApp(active.id)" title="在主界面打开" aria-label="在主界面打开">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                      <polyline points="15 3 21 3 21 9"></polyline>
                      <line x1="10" y1="14" x2="21" y2="3"></line>
                    </svg>
                  </button>
                </div>
              </div>
              <textarea
                v-model="editContent"
                class="noty-body-textarea"
                placeholder="在此写下内容，支持多行..."
                aria-label="便笺内容"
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
                <button class="pill-btn" @click="togglePin(active)">
                  {{ active.pinned ? '取消置顶' : '置顶' }}
                </button>
                <button
                  v-if="!active.convertedTodoId"
                  class="pill-btn"
                  @click="convertToTodo(active)"
                >
                  转为待办
                </button>
                <button
                  v-else
                  class="pill-btn"
                  @click="openTodoInApp(active.convertedTodoId)"
                >
                  打开待办
                </button>

                <button class="pill-btn pill-delete" @click="deleteNote(active)">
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
                  @keyup.enter="contentTextareaRef?.focus()"
                />
              </div>
              <textarea
                ref="contentTextareaRef"
                v-model="editContent"
                class="noty-body-textarea"
                placeholder="记录想法、资料或临时信息..."
                aria-label="便笺内容"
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
                <button class="pill-btn pill-save" :disabled="!editTitle.trim() && !editContent.trim()" @click="saveNewNote">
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