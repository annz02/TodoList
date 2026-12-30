<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import DateTimePicker from './DateTimePicker.vue';
import { selectFolder } from '../utils/filePicker';

const props = defineProps<{
  initialStartTime?: string;
  existingCategories?: string[];
}>();

const categorySuggestions = computed(() =>
  props.existingCategories && props.existingCategories.length > 0
    ? props.existingCategories
    : ['工作', '开发', '学习', '生活'],
);

const emit = defineEmits<{
  (e: 'save', data: { title: string; description?: string; category?: string; startTime: string; dueDate: string; gitUrl?: string }): void;
  (e: 'cancel'): void;
}>();

const getCurrentNowISO = () => {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
};

const resolveInitialStart = (value?: string) => {
  const now = getCurrentNowISO();
  return value && value >= now ? value : now;
};

const title = ref('');
const description = ref('');
const category = ref('');
const gitUrl = ref('');
const startTouched = ref(!!props.initialStartTime && resolveInitialStart(props.initialStartTime) === props.initialStartTime);
const startTime = ref(resolveInitialStart(props.initialStartTime));
const dueDate = ref('');
const timeError = ref('');

watch(() => props.initialStartTime, (newVal) => {
  const next = resolveInitialStart(newVal);
  startTime.value = next;
  startTouched.value = !!newVal && next === newVal;
});

watch([startTime, dueDate], () => {
  timeError.value = '';
});

const handleSelectFolder = async () => {
  const folder = await selectFolder();
  if (folder) {
    gitUrl.value = folder;
  }
};

const handleSave = () => {
  if (!title.value.trim()) return;
  const now = getCurrentNowISO();
  const finalStartTime = startTouched.value ? startTime.value || now : now;
  if (finalStartTime < now) {
    timeError.value = '开始时间不能早于当前时间';
    return;
  }
  if (dueDate.value && dueDate.value < finalStartTime) {
    timeError.value = '结束时间不能早于开始时间';
    return;
  }
  emit('save', {
    title: title.value.trim(),
    description: description.value.trim() || undefined,
    category: category.value.trim() || undefined,
    gitUrl: gitUrl.value.trim() || undefined,
    startTime: finalStartTime,
    dueDate: dueDate.value
  });
  title.value = '';
  description.value = '';
  category.value = '';
  gitUrl.value = '';
  startTime.value = getCurrentNowISO();
  dueDate.value = '';
  startTouched.value = false;
  timeError.value = '';
};

const handleSaveShortcut = () => {
  if (title.value.trim()) {
    handleSave();
  }
};

const handleCancelShortcut = () => {
  emit('cancel');
};

onMounted(() => {
  window.addEventListener('app-save-shortcut', handleSaveShortcut);
  window.addEventListener('app-cancel-shortcut', handleCancelShortcut);
});

onUnmounted(() => {
  window.removeEventListener('app-save-shortcut', handleSaveShortcut);
  window.removeEventListener('app-cancel-shortcut', handleCancelShortcut);
});
</script>

<template>
  <div class="task-card create-card">
    <!-- Header: Same structure -->
    <div class="card-header">
      <div class="header-left">
        <div class="circle-checkbox" title="添加任务"></div>
        <input 
          type="text" 
          v-model="title" 
          placeholder="输入任务标题..." 
          class="card-title-input" 
          autofocus
          @keyup.enter="handleSave"
          @keyup.esc="emit('cancel')"
        />
      </div>

      <div class="header-actions">
        <button class="action-btn cancel-btn" @click="emit('cancel')" title="取消创建">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
        <button class="action-btn save-btn" :disabled="!title.trim()" @click="handleSave" title="完成创建">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
        </button>
      </div>
    </div>

    <!-- Divider: Same structure -->
    <div class="card-divider"></div>

    <!-- Details: Same structure -->
    <div class="card-details">
      <div class="description-create-row">
        <div class="description-label">
          <svg class="calendar-icon description-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
            <line x1="8" y1="13" x2="16" y2="13"></line>
            <line x1="8" y1="17" x2="14" y2="17"></line>
          </svg>
          <span>详情</span>
        </div>
        <textarea
          v-model="description"
          class="description-textarea"
          rows="3"
          placeholder="补充背景、步骤或备注（可选）"
          aria-label="任务详情"
          @keyup.esc="emit('cancel')"
        ></textarea>
      </div>

      <div class="time-row">
        <svg class="calendar-icon purple" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>
          <line x1="7" y1="7" x2="7.01" y2="7"></line>
        </svg>
        <span class="time-label">分类</span>
        <input 
          type="text" 
          v-model="category" 
          placeholder="输入分类..." 
          class="category-input"
          @keyup.enter="handleSave"
        />
      </div>

      <div v-if="categorySuggestions.length > 0" class="category-chips-row">
        <button
          v-for="cat in categorySuggestions"
          :key="cat"
          type="button"
          class="category-suggest-chip"
          :class="{ active: category.trim() === cat }"
          @click.stop="category = category.trim() === cat ? '' : cat"
        >
          {{ cat }}
        </button>
      </div>

      <div class="time-row">
        <svg class="calendar-icon git-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="6" y1="3" x2="6" y2="15"></line>
          <circle cx="18" cy="6" r="3"></circle>
          <circle cx="6" cy="18" r="3"></circle>
          <path d="M18 9a9 9 0 0 1-9 9"></path>
        </svg>
        <span class="time-label">代码路径</span>
        <div class="git-combo-box">
          <input
            type="text"
            v-model="gitUrl"
            placeholder="粘贴 Git 链接或选择本地目录..."
            class="git-url-input"
            :title="gitUrl || '支持粘贴 GitHub/GitLab/Gitea 链接或选择本地目录'"
            @keyup.enter="handleSave"
          />
          <button
            v-if="gitUrl"
            type="button"
            class="git-combo-btn clear"
            title="清除路径"
            @click.stop="gitUrl = ''"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
          <button
            type="button"
            class="git-combo-btn"
            title="选择本地目录"
            @click.stop="handleSelectFolder"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
            </svg>
          </button>
        </div>
      </div>

      <div class="time-row">
        <svg class="calendar-icon blue" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <polyline points="12 6 12 12 16 14"></polyline>
        </svg>
        <span class="time-label">开始时间</span>
        <DateTimePicker 
          v-model="startTime" 
          placeholder="选择开始时间" 
          iconType="start" 
          disable-past
          @update:model-value="startTouched = true"
        />
      </div>

      <div class="time-row">
        <svg class="calendar-icon green" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path>
          <line x1="4" y1="22" x2="4" y2="15"></line>
        </svg>
        <span class="time-label">结束时间</span>
        <DateTimePicker 
          v-model="dueDate" 
          placeholder="选择结束时间" 
          iconType="end" 
          disable-past
          :min-value="startTime"
        />
      </div>

      <div v-if="timeError" class="time-error">{{ timeError }}</div>
    </div>
  </div>
</template>

<style scoped>
.task-card.create-card {
  position: relative;
  background: var(--bg-main);
  border: 1.5px dashed var(--primary-color);
  border-radius: 14px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: 12px;
  min-height: auto;
  height: auto;
  flex-shrink: 0;
  width: 100%;
  box-shadow: 0 8px 20px -4px rgba(59, 130, 246, 0.15);
  box-sizing: border-box;
  animation: cardPop 0.22s cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes cardPop {
  from { opacity: 0; transform: scale(0.97) translateY(4px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}

.card-header {
  display: flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  height: 30px;
}

.header-left {
  display: flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 0;
}

.circle-checkbox {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 2px solid var(--primary-color);
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.card-title-input {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-main);
  box-sizing: border-box;
}

.card-title-input::placeholder {
  color: var(--text-muted);
  font-weight: 400;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.action-btn {
  background: transparent;
  border: none;
  width: 30px;
  height: 30px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  cursor: pointer;
  transition: all 0.2s ease;
}

.action-btn:hover {
  background-color: var(--bg-sidebar);
  color: var(--text-main);
}

.save-btn:hover:not(:disabled) {
  color: var(--primary-color);
  background-color: var(--primary-light);
}

.save-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.cancel-btn:hover {
  color: var(--danger-color);
}

.card-divider {
  border-top: 1px dashed var(--border-color);
  margin: 0;
  width: 100%;
}

.card-details {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.description-create-row {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.description-label {
  display: flex;
  align-items: center;
  color: var(--text-secondary);
  font-size: 14.5px;
  font-weight: 500;
}

.description-icon {
  color: #0ea5e9;
}

.description-textarea {
  width: 100%;
  min-height: 68px;
  box-sizing: border-box;
  resize: vertical;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 9px 10px;
  background: var(--bg-sidebar);
  color: var(--text-main);
  font: inherit;
  font-size: 13.5px;
  line-height: 1.55;
  outline: none;
  transition: border-color 0.2s, box-shadow 0.2s;
}

.description-textarea:focus {
  border-color: var(--primary-color);
  box-shadow: 0 0 0 2px var(--primary-light);
}

.description-textarea::placeholder {
  color: var(--text-muted);
}

.time-error {
  color: var(--danger-color);
  font-size: 12.5px;
  line-height: 1.4;
}

.time-row {
  display: flex;
  align-items: center;
  font-size: 14.5px;
  line-height: 1.5;
  height: 26px;
  width: 100%;
  min-width: 0;
}

.calendar-icon {
  margin-right: 8px;
  flex-shrink: 0;
}

.calendar-icon.purple {
  color: #8b5cf6;
}

.calendar-icon.blue {
  color: #06b6d4; /* 沉静青蓝 Cyan，代表起始与进行中 */
}

.calendar-icon.green {
  color: #e11d48; /* 醒目红标 Rose/Crimson，代表截止时间与冲刺终点 */
}

.calendar-icon.git-icon {
  color: #f97316;
}

.time-label {
  color: var(--text-secondary);
  margin-right: 12px;
  font-size: 14.5px;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
}

.category-input, .git-input {
  border: none;
  outline: none;
  background: transparent;
  font-size: 14px;
  font-weight: 500;
  color: var(--text-main);
  padding: 0;
  height: 26px;
  box-sizing: border-box;
  flex: 1;
  min-width: 0;
  max-width: 220px;
}

.category-input::placeholder, .git-input::placeholder {
  color: var(--text-muted);
  font-weight: 400;
  font-size: 13.5px;
}

.category-chips-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding-left: 26px;
  margin-top: -2px;
}

.category-suggest-chip {
  appearance: none;
  border: 1px solid var(--border-color);
  background: var(--bg-sidebar);
  color: var(--text-secondary);
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11.5px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.category-suggest-chip:hover {
  border-color: var(--primary-color);
  color: var(--primary-color);
}

.category-suggest-chip.active {
  background: var(--primary-light);
  border-color: var(--primary-color);
  color: var(--primary-color);
  font-weight: 600;
}

.git-combo-box {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 26px;
  flex: 1;
  min-width: 0;
  max-width: 240px;
  padding: 0 4px 0 8px;
  border-radius: 6px;
  background-color: var(--bg-sidebar);
  border: 1px solid var(--border-color);
  box-sizing: border-box;
  transition: border-color 0.2s, box-shadow 0.2s;
}

.git-combo-box:focus-within,
.git-combo-box:hover {
  border-color: var(--primary-color);
}

.git-url-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-main);
  font-size: 12.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.git-url-input::placeholder {
  color: var(--text-muted);
  font-family: inherit;
}

.git-combo-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--text-muted);
  width: 20px;
  height: 20px;
  padding: 0;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: color 0.15s, background-color 0.15s;
}

.git-combo-btn:hover {
  color: var(--primary-color);
  background: var(--primary-light);
}

.git-combo-btn.clear:hover {
  color: var(--danger-color);
  background: rgba(239, 68, 68, 0.12);
}

.folder-select-trigger,
:deep(.picker-trigger) {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  cursor: pointer;
  padding: 2px 8px;
  border-radius: 6px;
  height: 26px;
  box-sizing: border-box;
  width: 140px;
  background-color: var(--bg-sidebar);
  border: 1px solid var(--border-color);
  transition: all 0.2s;
  user-select: none;
}

.folder-select-trigger:hover,
:deep(.picker-trigger:hover) {
  border-color: var(--primary-color);
  background-color: color-mix(in srgb, var(--primary-color) 6%, var(--bg-sidebar));
}

.folder-path {
  font-size: 13px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}

.folder-select-trigger.has-value .folder-path {
  color: var(--text-main);
  font-weight: 500;
}

.arrow-icon, .clear-icon {
  width: 14px;
  height: 14px;
  color: var(--text-muted);
  transition: transform 0.2s, color 0.2s;
  margin-left: 2px;
  flex-shrink: 0;
}

.clear-icon:hover {
  color: var(--danger-color);
}

/* Dark mode overrides */
:global(.dark) .task-card.create-card {
  background-color: var(--bg-sidebar);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
}
</style>
