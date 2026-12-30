<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import type { Note, Todo } from '../types';
import { useAIConfig } from '../composables/useAIConfig';
import { useConversations, type LocalMsg } from '../composables/useConversations';
import { useAIAssistant } from '../composables/useAIAssistant';
import { useChatStream, type ChatMessage } from '../composables/useChatStream';
import { useWebSearch } from '../composables/useWebSearch';
import { renderMarkdown, cleanDSMLTags } from '../utils/markdown';
import { getActiveTools } from '../ai/tools';
import { parseDSMLToolCalls } from '../ai/helpers';
import { buildSystemPrompt } from '../ai/prompt';
import { executeToolCall } from '../ai/executor';

const props = defineProps<{ todos: Todo[]; notes: Note[]; now?: Date }>();
const emit = defineEmits<{
  (e: 'create-task', task: { title: string; description?: string; category?: string; dueDate?: string; startTime?: string; gitUrl?: string; noTimeConfirmed?: boolean }): void;
  (e: 'batch-create-tasks', tasks: Array<{ title: string; description?: string; category?: string; dueDate?: string; startTime?: string; gitUrl?: string; noTimeConfirmed?: boolean }>): void;
  (e: 'complete-task', taskTitleOrId: string): void;
  (e: 'reopen-task', taskTitleOrId: string): void;
  (e: 'delete-task', taskTitleOrId: string): void;
  (e: 'clear-completed-tasks'): void;
  (e: 'update-task', data: { taskTitleOrId: string; newTitle?: string; newCategory?: string; newDueDate?: string; newStartTime?: string; newDescription?: string; newGitUrl?: string }): void;
  (e: 'restore-last-deleted', callback?: (res: { count: number; titles: string[] }) => void): void;
  (e: 'create-note', data: { title: string; content: string; color?: string; pinned?: boolean }): void;
  (e: 'update-note', data: { noteId: string; newTitle?: string; newContent?: string; newColor?: string; pinned?: boolean }): void;
  (e: 'convert-note-to-todo', note: Note): void;
  (e: 'open-settings', tab?: 'general' | 'ai' | 'shortcuts'): void;
}>();

const {
  apiKey,
  models,
  connection,
  streaming,
  webSearch,
  searchEngine,
  tavilyApiKey,
  bochaApiKey,
  setActiveModel,
} = useAIConfig();
const { sendChat } = useChatStream();
const { search, fetchWebpage } = useWebSearch();
const assistant = useAIAssistant(
  computed(() => props.todos),
  computed(() => props.now ?? new Date()),
);

const QUICK_PROMPTS = [
  { label: '📝 生成今日工作日报', prompt: '请根据我今天的任务和代码提交记录，生成一份结构清晰的工作日报。' },
  { label: '📊 生成本周工作周报', prompt: '请汇总我本周完成的任务和各仓库的 Git 提交，帮我整理一份工作周报。' },
  { label: '📋 梳理今日待办', prompt: '帮我查看今天的待办进展和未完成事项，给出接下来的推进建议。' },
  { label: '🗒️ 整理便笺转待办', prompt: '请查看我尚未转为待办的便笺内容，帮我梳理哪些需要转为待办任务。' },
];

const modelPickerOpen = ref(false);
const histWrapRef = ref<HTMLElement | null>(null);
const modelWrapRef = ref<HTMLElement | null>(null);

const activeModelName = computed(() => connection.value.model);
const input = ref('');
const isWaiting = ref(false);
const abortCtrl = ref<AbortController | null>(null);

// Cache sanitized Markdown HTML per message so streaming updates to the active
// tail never re-parse or re-sanitize historical bubbles.
const markdownCache = new WeakMap<LocalMsg, { raw: string; html: string }>();
const getRenderedMarkdown = (msg: LocalMsg): string => {
  const raw = msg.content || '';
  const hit = markdownCache.get(msg);
  if (hit && hit.raw === raw) return hit.html;
  const html = renderMarkdown(raw);
  markdownCache.set(msg, { raw, html });
  return html;
};

const openSourceMsgIds = ref<number[]>([]);
const toggleSources = (msgId: number) => {
  const idx = openSourceMsgIds.value.indexOf(msgId);
  if (idx >= 0) openSourceMsgIds.value.splice(idx, 1);
  else openSourceMsgIds.value.push(msgId);
};

const openUrl = async (url: string) => {
  const raw = (url || '').trim();
  if (!/^https?:\/\//i.test(raw)) return;
  try {
    await invoke('open_url', { url: raw });
  } catch {
    window.open(raw, '_blank');
  }
};

const handleMarkdownClick = (e: MouseEvent) => {
  const anchor = (e.target as HTMLElement | null)?.closest('a') as HTMLAnchorElement | null;
  if (!anchor) return;
  const href = (anchor.getAttribute('href') || '').trim();
  e.preventDefault();
  if (/^https?:\/\//i.test(href)) {
    void openUrl(href);
  }
};

const handleDocumentClick = (e: MouseEvent) => {
  const target = e.target as Node | null;
  if (historyOpen.value && histWrapRef.value && target && !histWrapRef.value.contains(target)) {
    historyOpen.value = false;
  }
  if (modelPickerOpen.value && modelWrapRef.value && target && !modelWrapRef.value.contains(target)) {
    modelPickerOpen.value = false;
  }
};

const handleGlobalEsc = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    historyOpen.value = false;
    modelPickerOpen.value = false;
  }
};

const conversations = useConversations();
const messages = conversations.messages;
const nextMessageId = conversations.nextMessageId;
const refreshConversationTitle = conversations.refreshLabelIfUntitled;
const scroller = ref<HTMLElement | null>(null);
const chatContainerEl = ref<HTMLElement | null>(null);
const textareaEl = ref<HTMLTextAreaElement | null>(null);

const showQuickPrompts = computed(
  () => !isWaiting.value && !messages.value.some((m) => m.role === 'user'),
);

const autoGrowTextarea = () => {
  const el = textareaEl.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
  el.scrollTop = 0;
};

const isAutoScrollEnabled = ref(true);
let resizeObserver: ResizeObserver | null = null;

const onScroll = () => {
  const el = scroller.value;
  if (!el) return;
  const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
  isAutoScrollEnabled.value = distanceToBottom <= 48;
};

const scrollToBottom = async (force = false) => {
  if (!force && !isAutoScrollEnabled.value) return;
  await nextTick();
  requestAnimationFrame(() => {
    if (scroller.value) {
      scroller.value.scrollTop = scroller.value.scrollHeight;
    }
  });
};

onMounted(() => {
  if (chatContainerEl.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (isAutoScrollEnabled.value && scroller.value) {
        scroller.value.scrollTop = scroller.value.scrollHeight;
      }
    });
    resizeObserver.observe(chatContainerEl.value);
  }
  document.addEventListener('click', handleDocumentClick);
  window.addEventListener('keydown', handleGlobalEsc);
  scrollToBottom(true);
});

onUnmounted(() => {
  abortCtrl.value?.abort();
  abortCtrl.value = null;
  document.removeEventListener('click', handleDocumentClick);
  window.removeEventListener('keydown', handleGlobalEsc);
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
});

watch(
  () => conversations.activeId.value,
  () => {
    openSourceMsgIds.value = [];
    copiedMsgId.value = null;
    input.value = '';
  },
);

const lastAssistant = (): LocalMsg => messages.value[messages.value.length - 1];

async function streamInto(tail: LocalMsg, extraContext: ChatMessage[] = []): Promise<boolean> {
  const ctrl = new AbortController();
  abortCtrl.value = ctrl;
  isWaiting.value = true;
  const stream = streaming.value;
  const cfg = connection.value;

  const system = buildSystemPrompt({
    hasApiKey: Boolean(apiKey.value.trim()),
    endpoint: cfg.endpoint,
    model: cfg.model,
    now: props.now ?? new Date(),
  });

  const HISTORY_TURNS = 20;
  const beforeCurrent = messages.value.slice(0, -1);
  const trimmedHistory = beforeCurrent.slice(-HISTORY_TURNS).map((m) => ({
    role: m.role as 'system' | 'user' | 'assistant' | 'tool',
    content: cleanDSMLTags(m.content),
  }));

  const conversation: ChatMessage[] = [
    { role: 'system', content: system },
    ...extraContext,
    ...trimmedHistory,
  ];

  try {
    let toolTurn = 0;
    const MAX_TOOL_TURNS = 4;

    while (toolTurn < MAX_TOOL_TURNS) {
      toolTurn++;
      const tools = getActiveTools(webSearch.value);

      const result = await sendChat({
        endpoint: cfg.endpoint,
        apiKey: cfg.apiKey,
        model: cfg.model,
        messages: conversation,
        tools,
        stream,
        allowInsecureTls: cfg.allowInsecureTls,
        signal: ctrl.signal,
        onChunk: (chunk) => {
          tail.content += chunk;
          scrollToBottom();
        },
      });

      let toolCalls = result.toolCalls;
      if ((!toolCalls || toolCalls.length === 0) && result.content && result.content.includes('DSML')) {
        const dsmlCalls = parseDSMLToolCalls(result.content);
        if (dsmlCalls.length > 0) toolCalls = dsmlCalls;
      }

      if (!toolCalls || toolCalls.length === 0) {
        if (!stream && result.content) tail.content = result.content;
        if (cleanDSMLTags(tail.content) === '') {
          tail.content =
            result.content ||
            '（模型未返回可显示的内容：可能是请求被限流、上下文过长被截断，或该模型未正常应答。可稍后重试，或将问题说得更简短具体。）';
        }
        tail.content = cleanDSMLTags(tail.content);
        await scrollToBottom();
        return true;
      }

      const cleanContent = cleanDSMLTags(result.content);
      conversation.push({
        role: 'assistant',
        content: cleanContent || '',
        tool_calls: toolCalls,
      });
      tail.content = '';

      for (const call of toolCalls) {
        if (ctrl.signal.aborted) break;
        await executeToolCall(call, {
          getTodos: () => props.todos,
          getNotes: () => props.notes,
          getNow: () => props.now ?? new Date(),
          getTodayStats: () => assistant.stats.value,
          fetchGitCommits: (s, e) => assistant.fetchGitCommits(s, e),
          fetchTaskCommits: (t, s, e) => assistant.fetchTaskCommits(t, s, e),
          webSearch: search,
          fetchWebpage,
          getSearchOptions: () => ({
            engine: searchEngine.value,
            api_key:
              searchEngine.value === 'bocha'
                ? bochaApiKey.value
                : searchEngine.value === 'tavily'
                  ? tavilyApiKey.value
                  : '',
          }),
          actions: {
            createTask: (t) => emit('create-task', t),
            batchCreateTasks: (list) => emit('batch-create-tasks', list),
            updateTask: (d) => emit('update-task', d),
            completeTask: (id) => emit('complete-task', id),
            reopenTask: (id) => emit('reopen-task', id),
            deleteTask: (id) => emit('delete-task', id),
            clearCompletedTasks: () => emit('clear-completed-tasks'),
            restoreLastDeleted: () => {
              let out: { count: number; titles: string[] } = { count: 0, titles: [] };
              emit('restore-last-deleted', (res) => {
                if (res) out = res;
              });
              return out;
            },
            createNote: (d) => emit('create-note', d),
            updateNote: (d) => emit('update-note', d),
            convertNoteToTodo: (n) => emit('convert-note-to-todo', n),
          },
          tail,
          conversation,
          scrollToBottom: () => scrollToBottom(),
        });
      }
    }

    conversation.push({
      role: 'user',
      content:
        '请依据上文已经执行完成的工具调用结果，直接为当前问题给出清晰完整的最终回答。注意排版要求：使用规范优雅的 Markdown 格式，分段空行，使用加粗小节标题与列表，直接输出正文即可。',
    });

    const finalResult = await sendChat({
      endpoint: cfg.endpoint,
      apiKey: cfg.apiKey,
      model: cfg.model,
      messages: conversation,
      tools: undefined,
      stream,
      allowInsecureTls: cfg.allowInsecureTls,
      signal: ctrl.signal,
      onChunk: (chunk) => {
        tail.content += chunk;
        scrollToBottom();
      },
    });

    if (!stream && finalResult.content) tail.content = finalResult.content;
    if (cleanDSMLTags(tail.content) === '') {
      tail.content =
        finalResult.content ||
        '（模型已完成上述工具调用，但未返回可显示的文本总结。可再追问一次，或把需求说得更具体。）';
    }
    tail.content = cleanDSMLTags(tail.content);
    await scrollToBottom();
    return true;
  } catch (err: any) {
    if (ctrl.signal.aborted) {
      if (!tail.content) tail.content = '⏹️ 已停止生成。';
    } else {
      tail.content += `\n\n> ⚠️ 调用出错：${err?.message || err}\n> 请检查当前模型的请求地址 / API Key / 模型，或网络是否可用。`;
    }
    await scrollToBottom();
    return false;
  } finally {
    abortCtrl.value = null;
    isWaiting.value = false;
    conversations.saveNow();
  }
}

const sendMessage = async (presetText?: string) => {
  const text = (presetText ?? input.value).trim();
  if (!text || isWaiting.value) return;
  if (abortCtrl.value) return;

  isAutoScrollEnabled.value = true;
  if (!presetText) {
    input.value = '';
    autoGrowTextarea();
  }
  messages.value.push({ id: nextMessageId(), role: 'user', content: text });
  refreshConversationTitle();
  const tail: LocalMsg = { id: nextMessageId(), role: 'assistant', content: '', sources: [], steps: [] };
  messages.value.push(tail);
  await scrollToBottom(true);

  if (apiKey.value.trim()) {
    await streamInto(tail);
  } else {
    tail.content = '（尚未配置 API Key，请先点击左下角 ⚙️「设置」完成模型配置后即可与我对话；通用问答需要模型支持。）';
    conversations.saveNow();
    await scrollToBottom(true);
  }
};

const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    void sendMessage();
  }
};

const stopGenerating = () => {
  abortCtrl.value?.abort();
};

const copiedMsgId = ref<number | null>(null);

const copyMessage = async (msg: LocalMsg) => {
  const text = msg.content.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    copiedMsgId.value = msg.id;
    setTimeout(() => {
      if (copiedMsgId.value === msg.id) copiedMsgId.value = null;
    }, 1800);
  } catch (e) {
    console.error('copy failed', e);
  }
};

const historyOpen = ref(false);

const startNewConversation = () => {
  if (isWaiting.value) return;
  conversations.newConversation();
  historyOpen.value = false;
  isAutoScrollEnabled.value = true;
  scrollToBottom(true);
};

const switchConversation = (id: string) => {
  if (isWaiting.value) return;
  conversations.selectConversation(id);
  historyOpen.value = false;
  isAutoScrollEnabled.value = true;
  scrollToBottom(true);
};

const pickModel = (name: string) => {
  setActiveModel(name);
  modelPickerOpen.value = false;
};

const currentTypingMsg = computed(() =>
  isWaiting.value ? (lastAssistant()?.id ?? 0) : 0,
);
</script>

<template>
  <div class="ai-chat">
    <!-- Toolbar -->
    <div class="chat-toolbar">
      <div class="toolbar-actions" style="margin-left: auto;">
        <div ref="histWrapRef" class="hist-wrap">
          <button
            class="tool-btn icon"
            :class="{ active: historyOpen }"
            title="历史记录"
            :disabled="isWaiting"
            @click="historyOpen = !historyOpen"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path><polyline points="3 3 3 8 8 8"></polyline><polyline points="12 7 12 12 15 15"></polyline></svg>
          </button>

          <div v-if="historyOpen" class="hist-panel">
            <div class="hist-head">
              <span>最近</span>
              <button
                type="button"
                class="hist-new"
                :disabled="isWaiting"
                @click="startNewConversation"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                <span>新聊天</span>
              </button>
            </div>
            <div class="hist-list">
              <div
                v-for="c in conversations.conversationsMeta.value"
                :key="c.id"
                class="hist-item"
                :class="{ active: c.id === conversations.activeId.value }"
                :title="c.label"
                @click="switchConversation(c.id)"
              >
                <span class="hist-item-title">{{ c.label }}</span>
                <span v-if="c.timeText" class="hist-item-time">{{ c.timeText }}</span>
                <button
                  type="button"
                  class="hist-item-delete"
                  title="删除会话"
                  @click.stop="conversations.deleteConversation(c.id)"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Conversation -->
    <div ref="scroller" class="chat-scroll" @scroll="onScroll">
      <div ref="chatContainerEl" class="chat-messages">
        <div v-for="msg in messages" :key="msg.id" class="msg-row" :class="msg.role">
          <div class="avatar" :class="msg.role">
            <svg v-if="msg.role === 'assistant'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 8V4H8"></path>
              <rect width="16" height="12" x="4" y="8" rx="2"></rect>
              <path d="M2 14h2"></path>
              <path d="M20 14h2"></path>
              <path d="M15 13v2"></path>
              <path d="M9 13v2"></path>
            </svg>
            <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"></path>
              <circle cx="12" cy="7" r="4"></circle>
            </svg>
          </div>
          <div class="bubble" :class="msg.role">
            <template v-if="msg.role === 'assistant'">
              <div v-if="msg.steps && msg.steps.length > 0" class="agent-steps">
                <div v-for="(st, sIdx) in msg.steps" :key="sIdx" class="agent-step-item" :class="st.status">
                  <span v-if="st.status === 'running'" class="agent-step-spinner"></span>
                  <svg v-else-if="st.status === 'done'" class="agent-step-check" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
                  <svg v-else class="agent-step-err" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                  <span class="agent-step-title">{{ st.title }}</span>
                </div>
              </div>

              <div class="md-content" v-html="getRenderedMarkdown(msg)" @click="handleMarkdownClick"></div>

              <div v-if="msg.sources && msg.sources.length > 0" class="sources-wrap">
                <button
                  type="button"
                  class="sources-toggle-btn"
                  :class="{ open: openSourceMsgIds.includes(msg.id) }"
                  @click="toggleSources(msg.id)"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>
                  <span>参考来源 ({{ msg.sources.length }})</span>
                  <svg class="sources-chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"></polyline></svg>
                </button>
                <div v-if="openSourceMsgIds.includes(msg.id)" class="sources-panel">
                  <a
                    v-for="(src, idx) in msg.sources"
                    :key="idx"
                    class="source-card"
                    :href="src.link"
                    :title="src.link"
                    @click.prevent="openUrl(src.link)"
                  >
                    <div class="source-card-header">
                      <span class="source-card-num">{{ idx + 1 }}</span>
                      <span class="source-card-title">{{ src.title }}</span>
                      <span class="source-card-tag">{{ src.source }}</span>
                    </div>
                    <div v-if="src.snippet" class="source-card-snippet">{{ src.snippet }}</div>
                  </a>
                </div>
              </div>

              <span
                v-if="isWaiting && msg.id === currentTypingMsg && msg.content === '' && (!msg.steps || !msg.steps.some((s) => s.status === 'running'))"
                class="typing"
              >
                <i></i><i></i><i></i>
              </span>
              <button
                v-if="(msg.content || '').trim() !== ''"
                class="copy-msg-btn"
                :class="{ copied: copiedMsgId === msg.id }"
                :title="copiedMsgId === msg.id ? '已复制' : '复制'"
                @click="copyMessage(msg)"
              >
                <svg v-if="copiedMsgId !== msg.id" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>
              </button>
            </template>
            <pre v-else class="user-content">{{ msg.content }}</pre>
          </div>
        </div>
      </div>
    </div>

    <!-- Input -->
    <div class="chat-footer">
      <!-- Quick prompt chips for fresh conversations -->
      <div v-if="showQuickPrompts" class="quick-prompts">
        <button
          v-for="qp in QUICK_PROMPTS"
          :key="qp.label"
          type="button"
          class="quick-prompt-chip"
          @click="sendMessage(qp.prompt)"
        >
          {{ qp.label }}
        </button>
      </div>

      <div class="chat-box">
        <textarea
          ref="textareaEl"
          v-model="input"
          rows="1"
          class="input-area"
          placeholder="输入消息，Enter 发送，Shift+Enter 换行"
          @keydown="onKeydown"
          @input="autoGrowTextarea"
        ></textarea>

        <div class="chat-controls">
          <div class="control-left-group">
            <div ref="modelWrapRef" class="model-select-wrap">
              <button
                type="button"
                class="model-chip"
                :title="activeModelName"
                @click="modelPickerOpen = !modelPickerOpen"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="7" x2="20" y2="7"></line><line x1="4" y1="12" x2="20" y2="12"></line><line x1="4" y1="17" x2="14" y2="17"></line></svg>
                <span class="model-chip-label">{{ activeModelName }}</span>
                <svg class="model-chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
              </button>

              <div v-if="modelPickerOpen" class="model-dropdown">
                <div
                  v-for="m in models"
                  :key="m"
                  class="model-option"
                  :class="{ active: m === activeModelName }"
                  :title="m"
                  @click="pickModel(m)"
                >
                  <div class="model-option-head">
                    <span class="model-option-name">{{ m }}</span>
                  </div>
                </div>
                <div class="model-dropdown-divider"></div>
                <div
                  class="model-option model-option-settings"
                  title="前往设置配置模型"
                  @click="modelPickerOpen = false; emit('open-settings', 'ai')"
                >
                  <div class="model-option-head">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                    <span class="model-option-name">配置模型...</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <button
            v-if="isWaiting"
            type="button"
            class="send-circle stop"
            title="停止生成"
            @click="stopGenerating"
          >
            <span class="stop-inner-square"></span>
          </button>
          <button
            v-else
            type="button"
            class="send-circle"
            :disabled="!input.trim()"
            title="发送"
            @click="sendMessage()"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="12" x2="20" y2="12"></line><polyline points="13 5 20 12 13 19"></polyline></svg>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ai-chat {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  user-select: text;
}

/* Toolbar */
.chat-toolbar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  padding-bottom: 6px;
}
.tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: var(--bg-sidebar);
  border: 1px solid var(--border-color);
  color: var(--text-secondary);
  border-radius: 8px;
  padding: 6px 12px;
  font-size: 12.5px;
  cursor: pointer;
  transition: all .18s ease;
}
.tool-btn:hover:not(:disabled) { color: var(--primary-color); border-color: var(--primary-color); }
.tool-btn:disabled { opacity: .6; cursor: not-allowed; }
.tool-btn.icon { padding: 6px; }
.toolbar-actions { display: flex; gap: 6px; }

/* Conversation history popover */
.hist-wrap { position: relative; }
.hist-wrap .tool-btn.active {
  color: var(--primary-color);
  border-color: var(--primary-color);
  background: var(--primary-light);
}
.hist-panel {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 50;
  width: 290px;
  max-height: 340px;
  display: flex;
  flex-direction: column;
  padding: 6px;
  background: var(--bg-main);
  border: 1px solid var(--border-color);
  border-radius: 12px;
  box-shadow: 0 12px 30px rgba(0, 0, 0, .16);
}
.hist-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-main);
}
.hist-new {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: transparent;
  border: none;
  color: var(--primary-color);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  padding: 3px 7px;
  border-radius: 6px;
  transition: all .15s ease;
}
.hist-new:hover { background: var(--primary-light); }
.hist-new svg { flex-shrink: 0; }
.hist-new:disabled { opacity: .5; cursor: not-allowed; }
.hist-list {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.hist-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 12.5px;
  color: var(--text-main);
  cursor: pointer;
  overflow: hidden;
  transition: all .15s ease;
}
.hist-item:hover { background: var(--primary-light); }
.hist-item.active {
  background: color-mix(in srgb, var(--primary-color) 14%, transparent);
  font-weight: 600;
}
.hist-item-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hist-item-time {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-muted);
  font-weight: 400;
}
.hist-item.active .hist-item-time {
  color: var(--primary-color);
  opacity: 0.9;
}
.hist-item-delete {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--primary-color);
  border-radius: 4px;
  cursor: pointer;
  flex-shrink: 0;
  opacity: 0.75;
  transition: all .15s ease;
}
.hist-item:hover .hist-item-delete { opacity: 1; }
.hist-item-delete:hover {
  background: var(--primary-light);
  color: var(--primary-color);
}

/* Scroll + messages */
.chat-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 6px 12px 4px; }
.chat-messages { display: flex; flex-direction: column; gap: 16px; }
.msg-row { display: flex; gap: 10px; align-items: flex-start; }
.msg-row.user { flex-direction: row-reverse; }
.avatar {
  width: 28px; height: 28px; border-radius: 8px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
}
.avatar.assistant { background: var(--primary-light); color: var(--primary-color); }
.avatar.user { background: color-mix(in srgb, var(--text-muted) 20%, transparent); color: var(--text-secondary); }
.bubble {
  max-width: 78%; padding: 10px 14px; border-radius: 12px; font-size: 13.5px; line-height: 1.65;
  word-break: break-word;
}
.bubble.assistant { background: var(--bg-sidebar); border: 1px solid var(--border-color); border-top-left-radius: 4px; position: relative; padding-right: 28px; }
.bubble.user { background: var(--primary-color); color: #fff; border-top-right-radius: 4px; }
.user-content { margin: 0; white-space: pre-wrap; font-family: inherit; font-size: 13.5px; color: inherit; }

.copy-msg-btn {
  position: absolute; top: 6px; right: 6px;
  display: inline-flex; align-items: center; justify-content: center;
  width: 22px; height: 22px; padding: 0;
  background: color-mix(in srgb, var(--text-muted) 10%, transparent);
  border: none; border-radius: 5px;
  color: var(--text-secondary); cursor: pointer;
  transition: color .15s ease, background-color .15s ease;
}
.copy-msg-btn:hover { color: var(--primary-color); background: color-mix(in srgb, var(--primary-color) 14%, transparent); }
.copy-msg-btn.copied { color: var(--success-color, #16a34a); background: transparent; }

.typing { display: inline-flex; gap: 4px; align-items: center; padding-top: 2px; }
.typing i { width: 6px; height: 6px; border-radius: 50%; background: var(--text-muted); animation: blink 1.2s infinite; }
.typing i:nth-child(2) { animation-delay: .2s; }
.typing i:nth-child(3) { animation-delay: .4s; }
@keyframes blink { 0%,80%,100% { opacity: .25; } 40% { opacity: 1; } }

/* markdown body - Full GFM Support */
.md-content { font-size: 13.5px; line-height: 1.7; color: var(--text-main); word-break: break-word; }
.md-content :deep(p) { margin: 0 0 10px 0; line-height: 1.7; }
.md-content :deep(p:last-child) { margin-bottom: 0; }
.md-content :deep(h1),
.md-content :deep(h2),
.md-content :deep(h3),
.md-content :deep(h4),
.md-content :deep(h5),
.md-content :deep(h6) { font-weight: 600; color: var(--text-main); margin: 16px 0 8px; line-height: 1.4; }
.md-content :deep(h1) { font-size: 17px; border-bottom: 1px solid var(--border-color); padding-bottom: 4px; }
.md-content :deep(h2) { font-size: 15.5px; }
.md-content :deep(h3) { font-size: 14.5px; }
.md-content :deep(h4) { font-size: 13.8px; }
.md-content :deep(ul),
.md-content :deep(ol) { margin: 6px 0 12px 0; padding-left: 20px; }
.md-content :deep(li) { margin: 4px 0; line-height: 1.65; }
.md-content :deep(li > p) { margin: 0; }
.md-content :deep(ul > li) { list-style-type: disc; }
.md-content :deep(ol > li) { list-style-type: decimal; }
.md-content :deep(li::marker) { color: var(--primary-color); font-weight: 600; }
.md-content :deep(table) { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 13px; border-radius: 8px; overflow: hidden; border: 1px solid var(--border-color); }
.md-content :deep(th),
.md-content :deep(td) { border: 1px solid var(--border-color); padding: 8px 12px; text-align: left; }
.md-content :deep(th) { background: color-mix(in srgb, var(--primary-color) 10%, var(--bg-sidebar)); font-weight: 600; color: var(--text-main); }
.md-content :deep(tr:nth-child(even)) { background: color-mix(in srgb, var(--text-main) 3%, transparent); }
.md-content :deep(tr:hover) { background: color-mix(in srgb, var(--primary-color) 4%, transparent); }
.md-content :deep(blockquote) { margin: 10px 0; padding: 6px 14px; border-left: 3px solid var(--primary-color); background: color-mix(in srgb, var(--primary-color) 6%, var(--bg-sidebar)); border-radius: 0 6px 6px 0; color: var(--text-secondary); }
.md-content :deep(blockquote p) { margin: 0; }
.md-content :deep(code) { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: color-mix(in srgb, var(--text-muted) 15%, transparent); padding: 2px 6px; border-radius: 4px; font-size: 12px; }
.md-content :deep(pre) { background: color-mix(in srgb, var(--text-main) 6%, var(--bg-main)); border: 1px solid var(--border-color); border-radius: 8px; padding: 10px 14px; overflow: auto; margin: 10px 0; }
.md-content :deep(pre code) { background: transparent; padding: 0; border-radius: 0; font-size: 12.5px; }
.md-content :deep(a) { color: var(--primary-color); text-decoration: underline; text-underline-offset: 2px; }
.md-content :deep(strong) { font-weight: 600; color: var(--text-main); }
.md-content :deep(hr) { border: none; border-top: 1px dashed var(--border-color); margin: 14px 0; }

/* Quick prompt chips */
.quick-prompts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}
.quick-prompt-chip {
  appearance: none;
  border: 1px solid var(--border-color);
  background: var(--bg-sidebar);
  color: var(--text-secondary);
  border-radius: 999px;
  padding: 5px 12px;
  font-size: 12.5px;
  cursor: pointer;
  transition: all 0.16s ease;
}
.quick-prompt-chip:hover {
  border-color: var(--primary-color);
  color: var(--primary-color);
  background: var(--primary-light);
}

/* Input footer */
.chat-footer {
  padding-top: 10px;
  border-top: 1px solid var(--border-color);
}
.chat-box {
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: var(--bg-sidebar);
  border: 1px solid var(--border-color);
  border-radius: 14px;
  padding: 8px 8px 6px;
  transition: border-color .18s ease;
}
.chat-box:focus-within { border-color: var(--primary-color); }

.model-select-wrap { position: relative; flex-shrink: 0; align-self: center; }
.model-chip {
  display: inline-flex; align-items: center; gap: 6px;
  max-width: 230px;
  background: transparent; border: 1px solid transparent; border-radius: 9px;
  color: var(--text-secondary); padding: 6px 8px; font-size: 13px; cursor: pointer;
  transition: color .18s ease, background-color .18s ease;
}
.model-chip:hover { color: var(--primary-color); background: var(--bg-main); }
.model-chip-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-chip > svg { flex-shrink: 0; }
.model-chevron { flex-shrink: 0; color: var(--text-muted); transition: transform .18s ease; }
.model-chip:hover .model-chevron { transform: translateY(1px); }

.input-area {
  width: 100%; resize: none; min-height: 34px; max-height: 120px;
  background: transparent; border: none; outline: none;
  padding: 4px 2px; font-size: 13.5px; color: var(--text-main);
  line-height: 1.55;
}

.chat-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 38px;
  padding-top: 2px;
}

.send-circle {
  flex-shrink: 0;
  display: inline-flex; align-items: center; justify-content: center;
  width: 34px; height: 34px; padding: 0;
  background: var(--primary-color); color: #fff; border: none; border-radius: 50%;
  cursor: pointer; transition: opacity .18s ease, background-color .18s ease;
}
.send-circle:hover:not(:disabled) { filter: brightness(1.06); }
.send-circle:disabled { opacity: .4; cursor: not-allowed; }
.send-circle.stop {
  background: color-mix(in srgb, var(--text-main) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--border-color) 70%, transparent);
}
.send-circle.stop:hover {
  background: color-mix(in srgb, var(--text-main) 18%, transparent);
  filter: none;
}
.stop-inner-square {
  width: 12px; height: 12px;
  background-color: var(--primary-color);
  border-radius: 2.5px;
  display: block;
  transition: transform 0.15s ease, background-color 0.2s ease;
}
.send-circle.stop:hover .stop-inner-square { transform: scale(0.92); }

.model-dropdown {
  position: absolute; left: 0; bottom: calc(100% + 8px); z-index: 30;
  width: max-content; min-width: 140px; max-width: 340px;
  max-height: 280px; overflow-y: auto;
  background: var(--bg-main); border: 1px solid var(--border-color);
  border-radius: 11px; box-shadow: 0 10px 28px rgba(0,0,0,.14);
  padding: 5px; display: flex; flex-direction: column;
}
.model-option {
  display: flex; flex-direction: column; gap: 2px;
  padding: 8px 10px; border-radius: 8px; cursor: pointer;
  color: var(--text-main);
}
.model-option:hover { background: var(--primary-light); }
.model-option.active { background: color-mix(in srgb, var(--primary-color) 12%, transparent); }
.model-option-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.model-option-name { font-size: 14px; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-dropdown-divider { height: 1px; background: var(--border-color); margin: 4px 0; }
.model-option-settings { color: var(--primary-color); }
.model-option-settings .model-option-name { font-size: 13px; font-weight: 500; }

.control-left-group { display: flex; align-items: center; gap: 8px; min-width: 0; }

/* Agent Execution Steps */
.agent-steps {
  display: flex; flex-direction: column; gap: 5px;
  margin-bottom: 8px; padding: 6px 10px;
  background: color-mix(in srgb, var(--primary-color) 7%, var(--bg-main));
  border: 1px solid color-mix(in srgb, var(--primary-color) 18%, transparent);
  border-radius: 8px; font-size: 12px;
}
.agent-step-item { display: flex; align-items: center; gap: 7px; color: var(--text-secondary); }
.agent-step-item.running { color: var(--primary-color); font-weight: 500; }
.agent-step-item.done { color: var(--text-secondary); }
.agent-step-spinner {
  width: 12px; height: 12px; flex-shrink: 0;
  border: 2px solid color-mix(in srgb, var(--primary-color) 25%, transparent);
  border-top-color: var(--primary-color);
  border-radius: 50%; animation: spin 0.8s linear infinite;
}
.agent-step-check { flex-shrink: 0; color: var(--success-color, #16a34a); }
.agent-step-err { flex-shrink: 0; color: var(--danger-color, #ef4444); }
.agent-step-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@keyframes spin { to { transform: rotate(360deg); } }

/* Citations accordion inside bubble */
.sources-wrap { margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--border-color); }
.sources-toggle-btn {
  display: inline-flex; align-items: center; gap: 6px;
  background: color-mix(in srgb, var(--text-muted) 8%, transparent);
  border: 1px solid transparent; border-radius: 7px;
  padding: 3px 8px; font-size: 11.5px; color: var(--text-secondary);
  cursor: pointer; transition: all .16s ease;
}
.sources-toggle-btn:hover {
  color: var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 10%, transparent);
  border-color: color-mix(in srgb, var(--primary-color) 25%, transparent);
}
.sources-chevron { transition: transform .18s ease; }
.sources-toggle-btn.open .sources-chevron { transform: rotate(180deg); }
.sources-panel { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.source-card {
  display: flex; flex-direction: column; gap: 3px;
  padding: 7px 10px; background: var(--bg-main);
  border: 1px solid var(--border-color); border-radius: 8px;
  text-decoration: none; color: inherit; transition: all .15s ease;
}
.source-card:hover {
  border-color: var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 4%, var(--bg-main));
  transform: translateY(-1px);
  box-shadow: 0 2px 8px rgba(0,0,0,.06);
}
.source-card-header { display: flex; align-items: center; gap: 6px; }
.source-card-num { font-size: 10.5px; font-weight: 700; color: var(--primary-color); background: var(--primary-light); border-radius: 4px; padding: 1px 5px; }
.source-card-title { font-size: 12px; font-weight: 600; color: var(--text-main); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.source-card-tag { font-size: 10.5px; color: var(--text-muted); }
.source-card-snippet { font-size: 11.5px; color: var(--text-secondary); line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
</style>
