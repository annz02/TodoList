<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { Note } from '../types';
import { getPaperTheme, matchPaperTheme, NOTY_PALETTE, type PaperTheme } from '../utils/categoryColor';
import { useTheme } from '../composables/useTheme';
import NoteCard from './NoteCard.vue';

const props = defineProps<{
  notes: Note[];
  searchQuery?: string;
  highlightNoteId?: string | null;
  createRequested?: boolean;
}>();

const emit = defineEmits<{
  (e: 'save', note: Note): void;
  (e: 'delete', id: string): void;
  (e: 'convert', note: Note): void;
  (e: 'open-todo', todoId: string): void;
  (e: 'create-consumed'): void;
}>();

const { primaryColor, themeColors } = useTheme();

type NoteFilter = 'active' | 'pinned';
const filter = ref<NoteFilter>('active');

const themePaperColor = computed(() => getPaperTheme(primaryColor.value).id);
const availableNoteColors = computed(() => {
  const supported = new Set(themeColors.map((color) => color.toLowerCase()));
  return NOTY_PALETTE.filter((color) => supported.has(color.chip.toLowerCase()));
});

function resolveColorId(note: Note | null | undefined): string {
  if (!note) return themePaperColor.value;
  if (note.color && matchPaperTheme(note.color)) return note.color;
  return themePaperColor.value;
}

const normalizedQuery = computed(() => (props.searchQuery || '').trim().toLowerCase());

const visibleNotes = computed(() => {
  let list = props.notes.slice();

  if (filter.value === 'pinned') {
    list = list.filter((n) => n.pinned);
  }

  if (normalizedQuery.value) {
    const q = normalizedQuery.value;
    list = list.filter(
      (n) => (n.title || '').toLowerCase().includes(q) || (n.content || '').toLowerCase().includes(q)
    );
  }

  return list.sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      (b.updatedAt || '').localeCompare(a.updatedAt || '')
  );
});

const activeCount = computed(() => props.notes.length);
const pinnedCount = computed(() => props.notes.filter((n) => n.pinned).length);

const filters: { id: NoteFilter; label: string; count: () => number }[] = [
  { id: 'active', label: '全部', count: () => activeCount.value },
  { id: 'pinned', label: '置顶', count: () => pinnedCount.value },
];

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------
const editorOpen = ref(false);
const editingId = ref<string | null>(null);
const draftTitle = ref('');
const draftContent = ref('');
const draftColor = ref(themePaperColor.value);
const titleInputRef = ref<HTMLInputElement | null>(null);

function openCreate() {
  editingId.value = null;
  draftTitle.value = '';
  draftContent.value = '';
  draftColor.value = themePaperColor.value;
  editorOpen.value = true;
  void nextTick(() => titleInputRef.value?.focus());
}

function openEdit(note: Note) {
  editingId.value = note.id;
  draftTitle.value = note.title === '无标题便笺' ? '' : note.title;
  draftContent.value = note.content || '';
  draftColor.value = resolveColorId(note);
  editorOpen.value = true;
  void nextTick(() => titleInputRef.value?.focus());
}

function closeEditor() {
  editorOpen.value = false;
  editingId.value = null;
}

function saveDraft() {
  const title = draftTitle.value.trim() || '无标题便笺';
  const nowIso = new Date().toISOString();

  if (editingId.value) {
    const existing = props.notes.find((n) => n.id === editingId.value);
    if (!existing) {
      closeEditor();
      return;
    }
    emit('save', {
      ...existing,
      title,
      content: draftContent.value,
      color: draftColor.value,
      updatedAt: nowIso,
    });
  } else {
    emit('save', {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title,
      content: draftContent.value,
      color: draftColor.value,
      pinned: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }
  closeEditor();
}

const draftTheme = computed<PaperTheme>(() => getPaperTheme(draftColor.value));

function handleKeydown(e: KeyboardEvent) {
  if (editorOpen.value && e.key === 'Escape') {
    e.stopPropagation();
    closeEditor();
  }
}

// ---------------------------------------------------------------------------
// Card actions
// ---------------------------------------------------------------------------
function togglePin(note: Note) {
  emit('save', { ...note, pinned: !note.pinned });
}


function deleteNote(note: Note) {
  emit('delete', note.id);
}

function convert(note: Note) {
  if (note.convertedTodoId) return;
  emit('convert', note);
}

function openTodo(note: Note) {
  if (note.convertedTodoId) emit('open-todo', note.convertedTodoId);
}

// ---------------------------------------------------------------------------
// Signals from the main window
// ---------------------------------------------------------------------------
watch(
  () => props.createRequested,
  (requested) => {
    if (!requested) return;
    void nextTick(() => emit('create-consumed'));
    openCreate();
  },
  { immediate: true }
);

watch(
  () => props.highlightNoteId,
  async (id) => {
    if (!id) return;
    filter.value = 'active';
    await nextTick();
    const el = document.querySelector<HTMLElement>(`[data-note-id="${id}"]`);
    if (el) {
      try {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        el.scrollIntoView();
      }
    }
  },
  { immediate: true }
);
</script>

<template>
  <div class="notes-view" @keydown="handleKeydown">
    <div class="notes-toolbar">
      <div class="notes-filters" role="tablist" aria-label="便笺筛选">
        <button
          v-for="f in filters"
          :key="f.id"
          type="button"
          role="tab"
          class="notes-filter"
          :class="{ active: filter === f.id }"
          :aria-selected="filter === f.id"
          @click="filter = f.id"
        >
          {{ f.label }}
          <span class="filter-count">{{ f.count() }}</span>
        </button>
      </div>
      <span class="notes-hint">便笺只用来记录，不会进入今日待办与日历</span>
    </div>

    <div class="notes-scroll">
      <div class="category-task-grid notes-grid">
        <button
          v-if="!normalizedQuery"
          type="button"
          class="note-new-card"
          @click="openCreate"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <line x1="5" y1="12" x2="19" y2="12"></line>
          </svg>
          <span>新建便笺</span>
        </button>

        <NoteCard
          v-for="note in visibleNotes"
          :key="note.id"
          :note="note"
          :highlighted="note.id === highlightNoteId"
          @edit="openEdit(note)"
          @pin="togglePin(note)"
          @delete="deleteNote(note)"
          @convert="convert(note)"
          @open-todo="openTodo(note)"
        />
      </div>

      <div v-if="visibleNotes.length === 0" class="notes-empty">
        <template v-if="normalizedQuery">没有找到匹配的便笺</template>
        <template v-else-if="filter === 'pinned'">还没有置顶的便笺</template>
        <template v-else>还没有便笺，点上方“新建便笺”随手记一条吧</template>
      </div>
      <div v-else class="no-more">没有更多便笺了</div>
    </div>

    <!-- Editor -->
    <div v-if="editorOpen" class="modal-overlay" @click.self="closeEditor">
      <div class="modal-content note-editor-modal">
        <div class="modal-header">
          <h2>{{ editingId ? '编辑便笺' : '新建便笺' }}</h2>
          <button class="close-btn" type="button" aria-label="关闭" @click="closeEditor">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>

        <div class="note-editor-body" :style="{ '--note-accent': draftTheme.chip, '--note-tint': draftTheme.bg }">
          <input
            ref="titleInputRef"
            v-model="draftTitle"
            class="note-title-input"
            type="text"
            placeholder="便笺标题…"
            aria-label="便笺标题"
            @keydown.enter.prevent="saveDraft"
          />
          <textarea
            v-model="draftContent"
            class="note-content-input"
            placeholder="在这里记录想法、资料或临时信息…"
            aria-label="便笺内容"
          ></textarea>

          <div class="note-editor-footer">
            <div class="note-color-chips">
              <button
                v-for="color in availableNoteColors"
                :key="color.id"
                type="button"
                class="note-color-dot"
                :class="{ active: draftColor === color.id }"
                :style="{ backgroundColor: color.chip }"
                :title="color.name"
                :aria-label="color.name"
                @click="draftColor = color.id"
              >
                <svg v-if="draftColor === color.id" width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12"></polyline>
                </svg>
              </button>
            </div>
            <div class="note-editor-actions">
              <button class="note-cancel-btn" type="button" @click="closeEditor">取消</button>
              <button class="note-save-btn" type="button" @click="saveDraft">保存便笺</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.notes-view {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.notes-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 0.5rem 0.85rem 0;
  flex-wrap: wrap;
}

.notes-filters {
  display: flex;
  align-items: center;
  gap: 6px;
}

.notes-filter {
  appearance: none;
  border: 1px solid var(--border-color);
  background: transparent;
  color: var(--text-secondary);
  border-radius: 999px;
  padding: 5px 12px;
  font-size: 12.5px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: all 0.18s ease;
}

.notes-filter:hover {
  border-color: color-mix(in srgb, var(--primary-color) 55%, var(--border-color));
  color: var(--text-main);
}

.notes-filter.active {
  background: color-mix(in srgb, var(--primary-color) 14%, transparent);
  border-color: color-mix(in srgb, var(--primary-color) 45%, transparent);
  color: var(--primary-color);
  font-weight: 600;
}

.filter-count {
  font-size: 11px;
  opacity: 0.75;
  font-variant-numeric: tabular-nums;
}

.notes-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

/* All cards in a row share the same height (ghost card vs note cards). */
.notes-grid {
  align-items: stretch;
}

.notes-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0.25rem 0.5rem 1.5rem 0;
}

.note-new-card {
  appearance: none;
  border: 1.5px dashed var(--border-color);
  background: transparent;
  border-radius: 14px;
  min-height: 150px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--text-muted);
  cursor: pointer;
  font-size: 13px;
  transition: all 0.2s ease;
}

.note-new-card:hover {
  border-color: var(--primary-color);
  color: var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 5%, transparent);
}

.notes-empty {
  text-align: center;
  color: var(--text-muted);
  font-size: 0.88rem;
  margin-top: 3rem;
}

/* Editor */
.note-editor-modal {
  max-width: 520px;
}

.note-editor-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.note-title-input {
  width: 100%;
  border: 1px solid var(--border-color);
  background: var(--bg-main);
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 1rem;
  font-weight: 600;
  color: var(--text-main);
  outline: none;
  transition: border-color 0.2s;
  box-sizing: border-box;
}

.note-title-input:focus {
  border-color: var(--note-accent);
}

.note-content-input {
  width: 100%;
  min-height: 200px;
  resize: vertical;
  border: 1px solid var(--border-color);
  background:
    linear-gradient(180deg, color-mix(in srgb, var(--note-tint) 16%, transparent), transparent 70%),
    var(--bg-main);
  border-radius: 10px;
  padding: 12px;
  font-size: 0.9rem;
  line-height: 1.7;
  color: var(--text-main);
  font-family: inherit;
  outline: none;
  transition: border-color 0.2s;
  box-sizing: border-box;
}

.note-content-input:focus {
  border-color: var(--note-accent);
}

.note-editor-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.note-color-chips {
  display: flex;
  align-items: center;
  gap: 8px;
}

.note-color-dot {
  appearance: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 2px solid transparent;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: transform 0.15s ease;
}

.note-color-dot:hover {
  transform: scale(1.12);
}

.note-color-dot.active {
  border-color: color-mix(in srgb, var(--text-main) 35%, transparent);
  transform: scale(1.1);
}

.note-editor-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.note-cancel-btn {
  appearance: none;
  border: 1px solid var(--border-color);
  background: transparent;
  color: var(--text-secondary);
  border-radius: 8px;
  padding: 8px 16px;
  font-size: 0.85rem;
  cursor: pointer;
  transition: all 0.18s ease;
}

.note-cancel-btn:hover {
  border-color: color-mix(in srgb, var(--text-muted) 55%, transparent);
  color: var(--text-main);
}

.note-save-btn {
  appearance: none;
  border: none;
  background: var(--primary-color);
  color: #fff;
  border-radius: 8px;
  padding: 8px 18px;
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.18s ease, transform 0.1s ease;
}

.note-save-btn:hover {
  background: var(--primary-hover, var(--primary-color));
}

.note-save-btn:active {
  transform: scale(0.98);
}
</style>