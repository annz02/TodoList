<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue';
import type { Todo } from '../types';
import DateTimePicker from './DateTimePicker.vue';
import { selectFolder } from '../utils/filePicker';
import { parsePathDisplay, openInEditor, openRemoteLink, copyToClipboard } from '../utils/pathUtils';
import { formatLocalTimeHHmm, getOverdueDays, parseLocalDate, toLocalDateTimeInput } from '../utils/date';
import { getCategoryTheme } from '../utils/categoryColor';

const props = defineProps<{
  task: Todo;
  isSelected?: boolean;
  now?: Date;
  existingCategories?: string[];
}>();
const emit = defineEmits<{
  (e: 'toggle', task: Todo): void;
  (e: 'delete', id: string): void;
  (e: 'update-task', updated: Todo): void;
  (e: 'select', id: string): void;
}>();

const isEditing = ref(false);
const editTitle = ref('');
const editCategory = ref('');
const editGitUrl = ref('');
const editStartTime = ref('');
const editDueDate = ref('');
const editDescription = ref('');
const editTimeError = ref('');
const descriptionPreviewRef = ref<HTMLElement | null>(null);
const descriptionOverflows = ref(false);
const isDescriptionExpanded = ref(false);

const isPathCopied = ref(false);
let copyTimer: any = null;

const categoryTagStyle = computed(() => {
  const theme = getCategoryTheme(props.task.category);
  if (!theme) return {};
  return {
    backgroundColor: `color-mix(in srgb, ${theme.chip} 15%, transparent)`,
    color: theme.chip,
  };
});

const parsedGitInfo = computed(() => {
  return parsePathDisplay(props.task.gitUrl);
});

const overdueDays = computed(() => getOverdueDays(props.task, props.now ?? new Date()));

const categorySuggestions = computed(() => {
  const list = props.existingCategories && props.existingCategories.length > 0
    ? props.existingCategories
    : ['工作', '开发', '学习', '生活'];
  return list;
});

const handleCopyPath = async (pathStr?: string) => {
  if (!pathStr) return;
  const ok = await copyToClipboard(pathStr);
  if (ok) {
    isPathCopied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      isPathCopied.value = false;
    }, 1500);
  }
};

const handleOpenRemote = (pathStr?: string) => {
  if (pathStr) openRemoteLink(pathStr);
};

const handleOpenEditor = (pathStr?: string) => {
  if (pathStr) openInEditor(pathStr);
};

const handleSelectFolder = async () => {
  const folder = await selectFolder();
  if (folder) {
    editGitUrl.value = folder;
  }
};

const updateDescriptionOverflow = async () => {
  await nextTick();
  const el = descriptionPreviewRef.value;
  if (!el) return;
  descriptionOverflows.value = el.scrollHeight > el.clientHeight + 1;
};

const toggleDescription = () => {
  isDescriptionExpanded.value = !isDescriptionExpanded.value;
};

watch(
  () => [props.task.id, props.task.description, isEditing.value] as const,
  () => {
    isDescriptionExpanded.value = false;
    if (!isEditing.value) void updateDescriptionOverflow();
  },
  { immediate: true, flush: 'post' }
);

const startEditing = () => {
  editTitle.value = props.task.title;
  editCategory.value = props.task.category || '';
  editGitUrl.value = props.task.gitUrl || '';
  editStartTime.value = props.task.startTime || '';
  editDueDate.value = props.task.dueDate || '';
  editDescription.value = props.task.description || '';
  editTimeError.value = '';
  isEditing.value = true;
};

watch([editStartTime, editDueDate], () => {
  editTimeError.value = '';
});

const cancelEditing = () => {
  editTimeError.value = '';
  isEditing.value = false;
};

const handleSaveEdit = () => {
  if (!editTitle.value.trim()) return;
  const normStart = editStartTime.value ? toLocalDateTimeInput(editStartTime.value) : '';
  const normDue = editDueDate.value ? toLocalDateTimeInput(editDueDate.value) : '';
  if (normStart && normDue && normDue < normStart) {
    editTimeError.value = '结束时间不能早于开始时间';
    return;
  }
  emit('update-task', {
    ...props.task,
    title: editTitle.value.trim(),
    description: editDescription.value.trim() || undefined,
    category: editCategory.value.trim() || undefined,
    gitUrl: editGitUrl.value.trim() || undefined,
    startTime: editStartTime.value || undefined,
    dueDate: editDueDate.value || undefined
  });
  editTimeError.value = '';
  isEditing.value = false;
};

const handleSaveShortcut = () => {
  if (isEditing.value && editTitle.value.trim()) {
    handleSaveEdit();
  }
};

const handleEditShortcut = () => {
  if (props.isSelected && !isEditing.value) {
    startEditing();
  }
};

const handleCancelShortcut = () => {
  if (isEditing.value) {
    cancelEditing();
  }
};

onMounted(() => {
  window.addEventListener('app-save-shortcut', handleSaveShortcut);
  window.addEventListener('app-edit-shortcut', handleEditShortcut);
  window.addEventListener('app-cancel-shortcut', handleCancelShortcut);
});

onUnmounted(() => {
  window.removeEventListener('app-save-shortcut', handleSaveShortcut);
  window.removeEventListener('app-edit-shortcut', handleEditShortcut);
  window.removeEventListener('app-cancel-shortcut', handleCancelShortcut);
});

const formatDateTime = (dateStr?: string) => {
  if (!dateStr) return '';
  const d = parseLocalDate(dateStr);
  if (!d) return dateStr;

  const timeStr = formatLocalTimeHHmm(d);
  const now = props.now ?? new Date();
  const isToday = d.getDate() === now.getDate() && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow = d.getDate() === tomorrow.getDate() && d.getMonth() === tomorrow.getMonth() && d.getFullYear() === tomorrow.getFullYear();

  if (isToday) return `今天 ${timeStr}`.trim();
  if (isTomorrow) return `明天 ${timeStr}`.trim();
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${timeStr}`.trim();
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${timeStr}`.trim();
};

const displayStartTime = computed(() => {
  if (props.task.startTime) {
    return formatDateTime(props.task.startTime);
  }
  if (props.task.timeText) {
    if (props.task.timeText.includes(' - ')) {
      return props.task.timeText.split(' - ')[0];
    }
    return props.task.timeText;
  }
  return '';
});

const displayDueDate = computed(() => {
  if (props.task.dueDate) {
    return formatDateTime(props.task.dueDate);
  }
  if (props.task.timeText && props.task.timeText.includes(' - ')) {
    return props.task.timeText.split(' - ')[1];
  }
  return '';
});
</script>

<template>
  <div 
    class="task-card" 
    :class="{ selected: isSelected, completed: task.completed, 'is-editing': isEditing }"
    @click="emit('select', task.id)"
  >
    <!-- Header: Same structure for View & Edit modes -->
    <div class="card-header">
      <div class="header-left" @click="!isEditing && emit('toggle', task)">
        <div class="circle-checkbox" :class="{ checked: task.completed }" title="切换完成状态">
          <svg v-if="task.completed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
        </div>

        <input 
          v-if="isEditing"
          type="text" 
          v-model="editTitle" 
          placeholder="输入任务标题..." 
          class="card-title-input" 
          autofocus
          @keyup.enter="handleSaveEdit"
          @keyup.esc="cancelEditing"
        />
        <h3 v-else class="card-title" :class="{ completed: task.completed }" :title="task.title">{{ task.title }}</h3>
        <span v-if="!isEditing && overdueDays > 0" class="overdue-badge" :title="`已逾期 ${overdueDays} 天`">
          逾期 {{ overdueDays }} 天
        </span>
      </div>

      <div class="header-actions">
        <template v-if="!isEditing">
          <button class="action-btn edit-btn" @click.stop="startEditing" title="编辑任务">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
            </svg>
          </button>
          <button class="action-btn delete-btn" @click.stop="emit('delete', task.id)" title="删除任务">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
        </template>
        <template v-else>
          <button class="action-btn cancel-btn" @click="cancelEditing" title="取消编辑">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
          <button class="action-btn save-btn" :disabled="!editTitle.trim()" @click="handleSaveEdit" title="保存修改">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
          </button>
        </template>
      </div>
    </div>

    <!-- Divider: Same structure -->
    <div class="card-divider"></div>

    <!-- Details: Same structure -->
    <div class="card-details">
      <template v-if="!isEditing">
        <div v-if="task.description" class="task-description">
          <div class="task-description-header">
            <svg class="calendar-icon description-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
              <polyline points="14 2 14 8 20 8"></polyline>
              <line x1="8" y1="13" x2="16" y2="13"></line>
              <line x1="8" y1="17" x2="14" y2="17"></line>
            </svg>
            <span>详情</span>
            <button
              v-if="descriptionOverflows || isDescriptionExpanded"
              class="description-toggle"
              type="button"
              :aria-expanded="isDescriptionExpanded"
              @click.stop="toggleDescription"
            >
              {{ isDescriptionExpanded ? '收起' : '展开' }}
            </button>
          </div>
          <p
            ref="descriptionPreviewRef"
            class="task-description-text"
            :class="{ expanded: isDescriptionExpanded }"
          >{{ task.description }}</p>
        </div>

        <div class="time-row">
          <svg class="calendar-icon purple" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>
            <line x1="7" y1="7" x2="7.01" y2="7"></line>
          </svg>
          <span class="time-label">分类</span>
          <span v-if="task.category" class="category-tag" :style="categoryTagStyle" :title="task.category">{{ task.category }}</span>
          <span v-else class="time-value muted">未设分类</span>
        </div>

        <div v-if="task.gitUrl" class="time-row git-row">
          <svg class="calendar-icon git-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="6" y1="3" x2="6" y2="15"></line>
            <circle cx="18" cy="6" r="3"></circle>
            <circle cx="6" cy="18" r="3"></circle>
            <path d="M18 9a9 9 0 0 1-9 9"></path>
          </svg>
          <span class="time-label">代码路径</span>
          <div 
            class="git-path-badge" 
            :title="isPathCopied ? '已复制完整路径！' : `点击复制路径: ${task.gitUrl}`"
          >
            <div class="git-path-content" @click.stop="handleCopyPath(task.gitUrl)">
              <span class="path-project-name">{{ parsedGitInfo.projectName }}</span>
              <span v-if="isPathCopied" class="copied-hint">已复制</span>
            </div>
            <div class="git-action-group">
              <!-- If remote Git link: open in browser -->
              <button 
                v-if="parsedGitInfo.isRemote" 
                class="git-action-btn" 
                @click.stop="handleOpenRemote(task.gitUrl)" 
                title="在浏览器中打开链接"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                  <polyline points="15 3 21 3 21 9"></polyline>
                  <line x1="10" y1="14" x2="21" y2="3"></line>
                </svg>
              </button>

              <!-- If local directory: open in VS Code -->
              <button 
                v-else
                class="git-action-btn code-editor-btn" 
                @click.stop="handleOpenEditor(task.gitUrl)" 
                title="在 VS Code 中打开"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="16 18 22 12 16 6"></polyline>
                  <polyline points="8 6 2 12 8 18"></polyline>
                </svg>
              </button>
            </div>
          </div>
        </div>

        <div class="time-row">
          <svg class="calendar-icon blue" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"></circle>
            <polyline points="12 6 12 12 16 14"></polyline>
          </svg>
          <span class="time-label">开始时间</span>
          <span class="time-value" :title="displayStartTime || '未设时间'">{{ displayStartTime || '未设时间' }}</span>
        </div>

        <div class="time-row">
          <svg class="calendar-icon green" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path>
            <line x1="4" y1="22" x2="4" y2="15"></line>
          </svg>
          <span class="time-label">结束时间</span>
          <span class="time-value" :title="displayDueDate || '未设时间'">{{ displayDueDate || '未设时间' }}</span>
        </div>
      </template>

      <template v-else>
        <div class="description-edit-block">
          <div class="task-description-header">
            <svg class="calendar-icon description-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
              <polyline points="14 2 14 8 20 8"></polyline>
              <line x1="8" y1="13" x2="16" y2="13"></line>
              <line x1="8" y1="17" x2="14" y2="17"></line>
            </svg>
            <span>详情</span>
          </div>
          <textarea
            v-model="editDescription"
            class="task-description-textarea"
            rows="3"
            placeholder="补充背景、步骤或备注（可选）"
            aria-label="任务详情"
            @keyup.esc="cancelEditing"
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
            v-model="editCategory" 
            placeholder="输入分类..." 
            class="category-input"
            @keyup.enter="handleSaveEdit"
          />
        </div>

        <div v-if="categorySuggestions.length > 0" class="category-chips-row">
          <button
            v-for="cat in categorySuggestions"
            :key="cat"
            type="button"
            class="category-suggest-chip"
            :class="{ active: editCategory.trim() === cat }"
            @click.stop="editCategory = editCategory.trim() === cat ? '' : cat"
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
              v-model="editGitUrl"
              placeholder="粘贴 Git 链接或选择本地目录..."
              class="git-url-input"
              :title="editGitUrl || '支持粘贴 GitHub/GitLab/Gitea 链接或选择本地目录'"
              @keyup.enter="handleSaveEdit"
            />
            <button
              v-if="editGitUrl"
              type="button"
              class="git-combo-btn clear"
              title="清除路径"
              @click.stop="editGitUrl = ''"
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
            v-model="editStartTime" 
            placeholder="选择开始时间" 
            iconType="start" 
          />
        </div>

        <div class="time-row">
          <svg class="calendar-icon green" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path>
            <line x1="4" y1="22" x2="4" y2="15"></line>
          </svg>
          <span class="time-label">结束时间</span>
          <DateTimePicker 
            v-model="editDueDate" 
            placeholder="选择结束时间" 
            iconType="end" 
            :min-value="editStartTime"
          />
        </div>

        <div v-if="editTimeError" class="edit-time-error">{{ editTimeError }}</div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.task-card {
  position: relative;
  background: var(--bg-main);
  border: 1px solid var(--border-color);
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
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.03);
  transition: all 0.25s cubic-bezier(0.4, 0, 0.2, 1);
  box-sizing: border-box;
}

.task-card:hover:not(.is-editing) {
  transform: translateY(-2px);
  border-color: var(--primary-color);
  box-shadow: 0 8px 20px -4px rgba(0, 0, 0, 0.06);
}

.task-card.selected:not(.is-editing) {
  border-color: var(--primary-color);
  box-shadow: 0 0 0 2px var(--primary-light), 0 8px 20px -4px rgba(0, 0, 0, 0.08);
}

.task-card.completed {
  opacity: 0.75;
  background-color: var(--bg-sidebar);
}

/* Header bar */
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
  cursor: pointer;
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
  transition: all 0.2s ease;
  flex-shrink: 0;
}

.header-left:hover .circle-checkbox {
  transform: scale(1.08);
}

.circle-checkbox.checked {
  background-color: var(--primary-color);
  border-color: var(--primary-color);
}

.circle-checkbox svg {
  color: white;
  width: 12px;
  height: 12px;
}

.card-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-main);
  margin: 0;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 0.2s;
}

.card-title.completed {
  text-decoration: line-through;
  color: var(--text-muted);
}

.overdue-badge {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.2;
  padding: 2px 6px;
  border-radius: 999px;
  color: #ef4444;
  background: rgba(239, 68, 68, 0.12);
  border: 1px solid rgba(239, 68, 68, 0.25);
  white-space: nowrap;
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

/* Header Action Buttons */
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

.edit-btn:hover {
  color: var(--primary-color);
}

.delete-btn:hover {
  color: var(--danger-color);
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

/* Dashed Divider */
.card-divider {
  border-top: 1px dashed var(--border-color);
  margin: 0;
  width: 100%;
}

/* Bottom Details */
.card-details {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.task-description,
.description-edit-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.task-description {
  padding: 9px 10px;
  border: 1px solid color-mix(in srgb, var(--primary-color) 14%, var(--border-color));
  border-radius: 8px;
  background: color-mix(in srgb, var(--primary-color) 5%, var(--bg-sidebar));
}

.task-description-header {
  display: flex;
  align-items: center;
  gap: 2px;
  color: var(--text-secondary);
  font-size: 13.5px;
  font-weight: 600;
}

.description-icon {
  color: #0ea5e9;
}

.description-toggle {
  margin-left: auto;
  padding: 2px 5px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--primary-color);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}

.description-toggle:hover {
  background: var(--primary-light);
}

.task-description-text {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}

.task-description-text.expanded {
  display: block;
  max-height: 120px;
  padding-right: 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--text-secondary) 34%, transparent) transparent;
}

.task-description-text::-webkit-scrollbar {
  width: 6px;
}

.task-description-text::-webkit-scrollbar-track {
  background: transparent;
}

.task-description-text::-webkit-scrollbar-thumb {
  background-color: color-mix(in srgb, var(--text-secondary) 34%, transparent);
  border-radius: 9999px;
  border: 1.5px solid transparent;
  background-clip: padding-box;
}

.task-description-text::-webkit-scrollbar-thumb:hover {
  background-color: color-mix(in srgb, var(--primary-color) 70%, var(--text-secondary));
}

.task-card.completed .task-description-text {
  color: var(--text-muted);
}

.task-description-textarea {
  width: 100%;
  min-height: 68px;
  max-height: 300px;
  box-sizing: border-box;
  resize: vertical;
  overflow-y: auto;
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

.task-description-textarea:focus {
  border-color: var(--primary-color);
  box-shadow: 0 0 0 2px var(--primary-light);
}

.task-description-textarea::placeholder {
  color: var(--text-muted);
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

.edit-time-error {
  color: var(--danger-color, #ef4444);
  font-size: 12.5px;
  line-height: 1.4;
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

.calendar-icon {
  margin-right: 8px;
  flex-shrink: 0;
}

.calendar-icon.purple {
  color: #8b5cf6;
}

.calendar-icon.blue {
  color: #06b6d4; /* 沉静青蓝 Cyan，代表起始与进行中，不与主题蓝(#3b82f6)或翠绿(#10b981)冲突 */
}

.calendar-icon.green {
  color: #e11d48; /* 醒目红标 Rose/Crimson，代表截止时间与冲刺终点，不与粉红(#ec4899)或橙黄冲突 */
}

.calendar-icon.gray {
  color: var(--text-muted);
}

.calendar-icon.git-icon {
  color: #f97316;
}

.git-path-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background-color: var(--bg-sidebar);
  border: 1px solid var(--border-color);
  padding: 1px 6px 1px 8px;
  border-radius: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
  font-size: 12px;
  color: var(--text-main);
  max-width: calc(100% - 85px);
  min-width: 0;
  box-sizing: border-box;
  transition: all 0.2s ease;
}

.git-path-badge:hover {
  border-color: var(--primary-color);
  background-color: color-mix(in srgb, var(--primary-color) 6%, var(--bg-sidebar));
}

.git-path-content {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  min-width: 0;
  flex: 1;
}

.path-project-name {
  font-weight: 600;
  color: var(--text-main);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.copied-hint {
  font-size: 11px;
  color: #10b981;
  font-weight: 600;
  margin-left: 4px;
  animation: badgeFadeIn 0.15s ease;
}

@keyframes badgeFadeIn {
  from { opacity: 0; transform: scale(0.9); }
  to { opacity: 1; transform: scale(1); }
}

.git-action-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  opacity: 0.85;
  transition: opacity 0.2s;
}

.git-path-badge:hover .git-action-group {
  opacity: 1;
}

.git-action-btn {
  background: transparent;
  border: none;
  padding: 2px;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  cursor: pointer;
  transition: all 0.15s ease;
}

.git-action-btn:hover {
  color: var(--text-main);
  background-color: rgba(0, 0, 0, 0.08);
}

:global(.dark) .git-action-btn:hover {
  background-color: rgba(255, 255, 255, 0.12);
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

.time-label {
  color: var(--text-secondary);
  margin-right: 12px;
  font-size: 14.5px;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
}

.time-value {
  color: var(--text-main);
  font-size: 14.5px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}

.time-value.muted {
  color: var(--text-muted);
}

.category-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  background-color: color-mix(in srgb, var(--primary-color) 15%, transparent);
  color: var(--primary-color);
  border-radius: 6px;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.2;
}

.category-input {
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
  max-width: 200px;
}

.category-input::placeholder {
  color: var(--text-muted);
  font-weight: 400;
  font-size: 13.5px;
}

:deep(.picker-trigger) {
  padding: 2px 8px;
  height: 26px;
  font-size: 13.5px;
  box-sizing: border-box;
}

/* Dark mode overrides */
:global(.dark) .task-card {
  background-color: var(--bg-sidebar);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
}

:global(.dark) .category-tag {
  background-color: color-mix(in srgb, var(--primary-color) 22%, transparent);
  color: var(--primary-color);
}
</style>
