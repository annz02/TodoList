<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import type { UpdateInfo } from '../composables/useUpdate';
import { renderMarkdown } from '../utils/markdown';

const props = defineProps<{
  show: boolean;
  currentVersion: string;
  updateInfo: UpdateInfo | null;
  /** Whether an update install/download is in progress */
  updateBusy: boolean;
  /** Download progress 0-100, null = indeterminate */
  progressPercent: number | null;
  /** Optional error message when update check/install fails */
  errorMsg?: string | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'viewChangelog'): void;
  (e: 'install'): void;
}>();

const handleStartUpdate = () => {
  emit('install');
};

const handleNotesClick = (e: MouseEvent) => {
  const anchor = (e.target as HTMLElement | null)?.closest('a') as HTMLAnchorElement | null;
  if (!anchor) return;
  const href = (anchor.getAttribute('href') || '').trim();
  e.preventDefault();
  if (/^https?:\/\//i.test(href)) {
    invoke('open_url', { url: href }).catch(() => window.open(href, '_blank'));
  }
};

const handleEsc = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && props.show && !props.updateBusy) {
    emit('close');
  }
};

onMounted(() => window.addEventListener('keydown', handleEsc));
onUnmounted(() => window.removeEventListener('keydown', handleEsc));
</script>

<template>
  <Transition name="modal-fade">
    <div v-if="show" class="modal-overlay" @click.self="!updateBusy && emit('close')">
      <div class="update-modal-card">
        <!-- 头部图标与版本变化 -->
        <div class="update-header">
          <div class="update-icon-wrapper">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
              <polyline points="7 10 12 15 17 10"></polyline>
              <line x1="12" y1="15" x2="12" y2="3"></line>
            </svg>
          </div>
          <div class="update-header-info">
            <div class="update-title">发现新版本！</div>
            <div class="version-badges">
              <span class="badge old-badge">v{{ currentVersion }}</span>
              <svg class="arrow-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                <line x1="5" y1="12" x2="19" y2="12"></line>
                <polyline points="12 5 19 12 12 19"></polyline>
              </svg>
              <span class="badge new-badge">v{{ updateInfo?.version }}</span>
            </div>
          </div>
        </div>

        <!-- 更新日志内容 -->
        <div class="update-body">
          <div class="notes-header">
            <span class="notes-title">更新日志：</span>
            <span v-if="updateInfo?.releaseDate" class="release-date">{{ updateInfo.releaseDate }}</span>
          </div>
          <div class="notes-content custom-scrollbar">
            <div
              v-if="updateInfo?.notes && updateInfo.notes.trim()"
              class="notes-markdown"
              v-html="renderMarkdown(updateInfo.notes)"
              @click="handleNotesClick"
            ></div>
            <p v-else class="empty-notes">包含最新的功能优化与性能提升，建议升级体验。</p>
          </div>
        </div>

        <!-- 下载进度条（下载中显示，含不确定进度兜底） -->
        <div v-if="updateBusy" class="progress-section">
          <div class="progress-info">
            <span>{{ progressPercent != null && progressPercent >= 100 ? '下载完成，正在启动安装程序...' : '正在在应用内下载更新包...' }}</span>
            <span v-if="progressPercent != null">{{ progressPercent }}%</span>
          </div>
          <div class="progress-bar-bg">
            <div class="progress-bar-fill" :style="{ width: `${progressPercent != null ? Math.max(progressPercent, 5) : 35}%` }"></div>
          </div>
        </div>

        <!-- 安装/下载失败提示 -->
        <div v-if="errorMsg && !updateBusy" class="update-error-box" role="alert">
          {{ errorMsg }}
        </div>

        <!-- 底部按钮操作区 -->
        <div class="update-footer">
          <button type="button" class="btn btn-text" :disabled="updateBusy" @click="emit('viewChangelog')">
            查看完整 Changelog
          </button>
          <div class="footer-actions">
            <button type="button" class="btn btn-secondary" :disabled="updateBusy" @click="emit('close')">
              暂不更新
            </button>
            <button type="button" class="btn btn-primary" :disabled="updateBusy" @click="handleStartUpdate">
              <span v-if="updateBusy">更新中...</span>
              <span v-else>立即更新</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(4px);
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.update-modal-card {
  width: 440px;
  max-width: 90vw;
  background: var(--bg-main, #ffffff);
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 16px;
  box-shadow: 0 20px 40px -10px rgba(0, 0, 0, 0.25);
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 20px;
  animation: modalPop 0.26s cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes modalPop {
  from {
    opacity: 0;
    transform: scale(0.92) translateY(10px);
  }
  to {
    opacity: 1;
    transform: scale(1) translateY(0);
  }
}

.update-header {
  display: flex;
  align-items: center;
  gap: 16px;
}

.update-icon-wrapper {
  width: 50px;
  height: 50px;
  border-radius: 14px;
  background: var(--primary-light, rgba(59, 130, 246, 0.12));
  color: var(--primary-color, #3b82f6);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.update-header-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.update-title {
  font-size: 1.15rem;
  font-weight: 700;
  color: var(--text-main, #1f2937);
}

.version-badges {
  display: flex;
  align-items: center;
  gap: 8px;
}

.arrow-icon {
  color: var(--text-muted, #9ca3af);
}

.badge {
  font-size: 0.8rem;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 6px;
}

.old-badge {
  background: var(--bg-sidebar, #f3f4f6);
  color: var(--text-muted, #6b7280);
}

.new-badge {
  background: var(--primary-color, #3b82f6);
  color: #ffffff;
}

.update-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.notes-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.notes-title {
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--text-main, #374151);
}

.release-date {
  font-size: 0.8rem;
  color: var(--text-muted, #9ca3af);
}

.notes-content {
  background: var(--bg-sidebar, #f9fafb);
  border: 1px solid var(--border-color, #e5e7eb);
  border-radius: 10px;
  padding: 14px;
  max-height: 180px;
  overflow-y: auto;
  font-size: 0.86rem;
  color: var(--text-main, #4b5563);
  line-height: 1.55;
}

.notes-markdown {
  word-break: break-word;
  font-size: 0.85rem;
  line-height: 1.6;
}
.notes-markdown :deep(h1),
.notes-markdown :deep(h2),
.notes-markdown :deep(h3) {
  font-size: 0.92rem;
  font-weight: 600;
  color: var(--text-main, #1f2937);
  margin: 10px 0 6px;
}
.notes-markdown :deep(h1:first-child),
.notes-markdown :deep(h2:first-child),
.notes-markdown :deep(h3:first-child) {
  margin-top: 0;
}
.notes-markdown :deep(p) {
  margin: 0 0 6px;
}
.notes-markdown :deep(ul),
.notes-markdown :deep(ol) {
  margin: 4px 0 8px;
  padding-left: 18px;
}
.notes-markdown :deep(li) {
  margin: 2px 0;
}
.notes-markdown :deep(hr) {
  border: none;
  border-top: 1px dashed var(--border-color, #e5e7eb);
  margin: 10px 0;
}
.notes-markdown :deep(code) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.8rem;
  padding: 1px 4px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--text-muted, #9ca3af) 16%, transparent);
}
.notes-markdown :deep(a) {
  color: var(--primary-color, #3b82f6);
  text-decoration: underline;
}

.empty-notes {
  margin: 0;
  color: var(--text-muted, #9ca3af);
}

.progress-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  animation: fadeIn 0.2s ease-in;
}

.progress-info {
  display: flex;
  justify-content: space-between;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--primary-color, #3b82f6);
}

.progress-bar-bg {
  width: 100%;
  height: 7px;
  background: var(--bg-sidebar, #e5e7eb);
  border-radius: 4px;
  overflow: hidden;
}

.progress-bar-fill {
  height: 100%;
  background: var(--primary-color, #3b82f6);
  border-radius: 4px;
  transition: width 0.2s ease;
}

.update-error-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.3);
  color: #ef4444;
  font-size: 0.82rem;
  line-height: 1.5;
  word-break: break-word;
}

.update-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 4px;
}

.footer-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.btn {
  padding: 9px 16px;
  border-radius: 8px;
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.18s ease;
  border: none;
}

.btn-text {
  background: transparent;
  color: var(--primary-color, #3b82f6);
  padding: 0;
  font-size: 0.82rem;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.btn-text:hover {
  opacity: 0.85;
}

.btn-secondary {
  background: var(--bg-sidebar, #f3f4f6);
  color: var(--text-secondary, #4b5563);
}

.btn-secondary:hover {
  background: var(--border-color, #e5e7eb);
  color: var(--text-main, #1f2937);
}

.btn-primary {
  background: var(--primary-color, #3b82f6);
  color: #ffffff;
  box-shadow: 0 4px 12px rgba(59, 130, 246, 0.25);
}

.btn-primary:hover {
  opacity: 0.92;
  transform: translateY(-1px);
}

.modal-fade-enter-active,
.modal-fade-leave-active {
  transition: opacity 0.24s ease;
}

.modal-fade-enter-from,
.modal-fade-leave-to {
  opacity: 0;
}
</style>
