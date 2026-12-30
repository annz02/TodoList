<script setup lang="ts">
import { computed } from 'vue';
import type { Note } from '../types';
import { getPaperTheme, matchPaperTheme } from '../utils/categoryColor';
import { formatNoteTimestamp } from '../utils/date';
import { useTheme } from '../composables/useTheme';

const props = defineProps<{
  note: Note;
  now?: Date;
  highlighted?: boolean;
}>();

const emit = defineEmits<{
  (e: 'edit'): void;
  (e: 'pin'): void;
  (e: 'delete'): void;
  (e: 'convert'): void;
  (e: 'open-todo'): void;
}>();

const { primaryColor } = useTheme();

const theme = computed(() => {
  if (props.note.color && matchPaperTheme(props.note.color)) {
    return getPaperTheme(props.note.color);
  }
  return getPaperTheme(primaryColor.value);
});

const updatedText = computed(() =>
  formatNoteTimestamp(props.note.updatedAt || props.note.createdAt, props.now ?? new Date())
);

const preview = computed(() => (props.note.content || '').trim());
</script>

<template>
  <article
    class="note-card"
    :class="{ highlighted }"
    :style="{ '--note-accent': theme.chip, '--note-tint': theme.bg }"
    :data-note-id="note.id"
    @click="emit('edit')"
  >
    <header class="note-card-header">
      <button
        class="icon-btn pin-btn"
        :class="{ on: note.pinned }"
        type="button"
        :title="note.pinned ? '取消置顶' : '置顶'"
        :aria-label="note.pinned ? '取消置顶' : '置顶'"
        @click.stop="emit('pin')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" :fill="note.pinned ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="m12 3 2.6 5.6 6.1.8-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6L3.3 9.4l6.1-.8L12 3Z"></path>
        </svg>
      </button>

      <h3 class="note-card-title" :title="note.title">{{ note.title || '无标题便笺' }}</h3>

      <div class="note-card-actions" @click.stop>
        <button
          v-if="note.convertedTodoId"
          class="icon-btn open-todo-btn"
          type="button"
          title="打开关联待办"
          aria-label="打开关联待办"
          @click="emit('open-todo')"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
            <polyline points="15 3 21 3 21 9"></polyline>
            <line x1="10" y1="14" x2="21" y2="3"></line>
          </svg>
        </button>
        <button
          v-else
          class="icon-btn"
          type="button"
          title="转为待办"
          aria-label="转为待办"
          @click="emit('convert')"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 11l3 3 8-8"></path>
            <path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"></path>
          </svg>
        </button>
        <button
          class="icon-btn delete-btn"
          type="button"
          title="删除便笺"
          aria-label="删除便笺"
          @click="emit('delete')"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 6h18"></path>
            <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"></path>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
          </svg>
        </button>
      </div>
    </header>

    <p class="note-card-body" :class="{ empty: !preview }">
      {{ preview || '空白便笺，点击开始记录…' }}
    </p>

    <footer class="note-card-footer">
      <span class="note-time">更新于 {{ updatedText }}</span>
      <span v-if="note.convertedTodoId" class="converted-badge">已转为待办</span>
    </footer>
  </article>
</template>

<style scoped>
.note-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 14px 12px 18px;
  border-radius: 14px;
  border: 1px solid var(--border-color);
  background:
    linear-gradient(180deg, color-mix(in srgb, var(--note-tint) 18%, transparent), transparent 58%),
    var(--bg-main);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.03);
  cursor: pointer;
  transition: transform 0.2s cubic-bezier(0.4, 0, 0.2, 1), border-color 0.2s, box-shadow 0.2s;
  overflow: hidden;
}

.note-card::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 4px;
  background: var(--note-accent);
  opacity: 0.8;
}

.note-card:hover {
  transform: translateY(-2px);
  border-color: color-mix(in srgb, var(--note-accent) 55%, var(--border-color));
  box-shadow: 0 10px 22px -6px rgba(0, 0, 0, 0.08);
}

.note-card.highlighted {
  border-color: var(--primary-color);
  box-shadow: 0 0 0 2px var(--primary-light, color-mix(in srgb, var(--primary-color) 22%, transparent));
}


.note-card-header {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
}

.note-card-title {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-main);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.icon-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--text-muted);
  width: 24px;
  height: 24px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s, color 0.15s;
  padding: 0;
}

.icon-btn:hover {
  background: color-mix(in srgb, var(--note-accent) 14%, transparent);
  color: var(--note-accent);
}

.pin-btn.on {
  color: var(--note-accent);
}

.note-card-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.15s;
}

.note-card:hover .note-card-actions,
.note-card:focus-within .note-card-actions {
  opacity: 1;
}

.delete-btn:hover {
  color: #ef4444;
  background: rgba(239, 68, 68, 0.1);
}

.note-card-body {
  margin: 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-secondary);
  white-space: pre-wrap;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 5;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 42px;
}

.note-card-body.empty {
  color: var(--text-muted);
  font-style: italic;
}

.note-card-footer {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px dashed color-mix(in srgb, var(--border-color) 80%, transparent);
  font-size: 11.5px;
  color: var(--text-muted);
}

.converted-badge {
  color: var(--note-accent);
  background: color-mix(in srgb, var(--note-accent) 12%, transparent);
  border-radius: 999px;
  padding: 1px 8px;
  font-weight: 500;
  white-space: nowrap;
}
</style>