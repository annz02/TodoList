import { ref, computed, watch, type Ref, type ComputedRef } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import type { SearchResult } from './useWebSearch';

// ---------------------------------------------------------------------------
// Persistent multi-conversation store for the AI assistant.
//
// Persisted to Rust app_local_data_dir (`conversations.json`) to avoid the
// ~5MB WebView localStorage quota cliff. Legacy localStorage data is migrated
// automatically on first load and cleaned up once written to disk.
// ---------------------------------------------------------------------------

export interface AgentStep {
  name: string;
  title: string;
  status: 'running' | 'done' | 'error';
}

export interface LocalMsg {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  sources?: SearchResult[];
  steps?: AgentStep[];
}

export interface Conversation {
  id: string;
  label: string;
  messages: LocalMsg[];
  updatedAt: number;
}

export interface ConversationMeta {
  id: string;
  label: string;
  timeText: string;
  updatedAt: number;
}

const KEY_CONVERSATIONS = 'ai_chat_conversations';
const KEY_ACTIVE_ID = 'ai_chat_active_id';
const MAX_CONVERSATIONS = 100;

const helpText = `你好，我是 AI 助手 ✨

我可以：
- **自由对话 & 任务管理**：在下方输入框提问，支持日程规划、增删改查任务与联网搜索（需配置大模型）。
- **工作日报**：直接说「生成今天的工作日报」，我会结合今日任务与各任务代码路径的当日提交（今天/昨天/指定日期）生成总结。

请先点击左下角 ⚙️「设置」完成模型配置，配置后即可在输入框下方自由切换模型；未配置 API Key 时无法进行通用问答。`;

let convSeq = 0;
let idSeq = 0;

function formatConvTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();

  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');

  if (isToday) {
    return `${hh}:${mm}`;
  }

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();

  if (isYesterday) {
    return '昨天';
  }

  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

const titleOf = (msgs: LocalMsg[]): string => {
  const firstUser = msgs.find((m) => m.role === 'user');
  const t = (firstUser?.content || '').trim().replace(/\s+/g, ' ').slice(0, 30);
  return t ? `${t}…` : '新对话';
};

function sanitizeConversationsList(
  parsed: unknown,
  preferredActiveId: string,
): { list: Conversation[]; activeId: string } | null {
  if (!Array.isArray(parsed) || parsed.length === 0) return null;

  let maxConv = convSeq;
  let maxId = idSeq;
  const list: Conversation[] = [];

  for (const item of parsed) {
    if (!item || typeof item !== 'object' || typeof (item as any).id !== 'string') continue;
    const rawItem = item as any;
    const m = rawItem.id.match(/^c(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (!isNaN(n) && n > maxConv) maxConv = n;
    }
    const msgs: LocalMsg[] = Array.isArray(rawItem.messages)
      ? rawItem.messages.filter((msg: any) => {
          if (!msg || typeof msg !== 'object') return false;
          if (typeof msg.id === 'number' && msg.id > maxId) maxId = msg.id;
          return typeof msg.role === 'string' && typeof msg.content === 'string';
        })
      : [];
    list.push({
      id: rawItem.id,
      label: typeof rawItem.label === 'string' && rawItem.label ? rawItem.label : '新对话',
      messages: msgs,
      updatedAt: typeof rawItem.updatedAt === 'number' ? rawItem.updatedAt : Date.now(),
    });
  }

  if (list.length === 0) return null;

  convSeq = maxConv;
  idSeq = maxId;

  const trimmedList = list.length > MAX_CONVERSATIONS ? list.slice(-MAX_CONVERSATIONS) : list;
  const active = trimmedList.some((c) => c.id === preferredActiveId)
    ? preferredActiveId
    : trimmedList[trimmedList.length - 1].id;

  return { list: trimmedList, activeId: active };
}

function loadLegacyLocalStorage(): { list: Conversation[]; activeId: string } | null {
  try {
    const raw = localStorage.getItem(KEY_CONVERSATIONS);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const savedActiveId = localStorage.getItem(KEY_ACTIVE_ID) || '';
    return sanitizeConversationsList(parsed, savedActiveId);
  } catch (e) {
    console.error('Failed to load stored conversations:', e);
    return null;
  }
}

function clearLegacyLocalStorage() {
  try {
    localStorage.removeItem(KEY_CONVERSATIONS);
    localStorage.removeItem(KEY_ACTIVE_ID);
  } catch {}
}

const storedLegacy = loadLegacyLocalStorage();
const conversations = ref<Conversation[]>(storedLegacy?.list ?? []);
const activeId = ref<string>(storedLegacy?.activeId ?? '');

let useBackendStorage = true;
let userMutatedBeforeHydrate = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function trimExcessConversations() {
  if (conversations.value.length > MAX_CONVERSATIONS) {
    const excess = conversations.value.length - MAX_CONVERSATIONS;
    conversations.value.splice(0, excess);
  }
}

function persistLocalFallback(): void {
  try {
    localStorage.setItem(KEY_CONVERSATIONS, JSON.stringify(conversations.value));
    localStorage.setItem(KEY_ACTIVE_ID, activeId.value);
  } catch (e) {
    console.error('Failed to save conversations to localStorage:', e);
  }
}

function flushPersist(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  trimExcessConversations();
  if (!useBackendStorage) {
    persistLocalFallback();
    return;
  }
  const payload = JSON.stringify({
    activeId: activeId.value,
    conversations: conversations.value,
  });
  invoke('save_conversations', { data: payload })
    .then(() => {
      clearLegacyLocalStorage();
    })
    .catch((e) => {
      console.warn('save_conversations failed, falling back to localStorage:', e);
      useBackendStorage = false;
      persistLocalFallback();
    });
}

function persist(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushPersist();
  }, 400);
}

function freshConversation(skipPersist = false): void {
  const id = `c${++convSeq}`;
  const conv: Conversation = {
    id,
    label: '新对话',
    messages: [{ id: ++idSeq, role: 'assistant', content: helpText }],
    updatedAt: Date.now(),
  };
  conversations.value.push(conv);
  activeId.value = id;
  if (!skipPersist) flushPersist();
}

if (conversations.value.length === 0) {
  freshConversation(true);
}

// Hydrate from Rust backend on startup (and migrate legacy localStorage if needed)
void (async () => {
  try {
    const raw = await invoke<string>('load_conversations');
    const parsed = JSON.parse(raw || '{}');
    const backendList = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.conversations)
        ? parsed.conversations
        : null;
    const backendActive = typeof parsed?.activeId === 'string' ? parsed.activeId : '';

    if (backendList && backendList.length > 0 && !userMutatedBeforeHydrate) {
      const normalized = sanitizeConversationsList(backendList, backendActive);
      if (normalized) {
        conversations.value = normalized.list;
        activeId.value = normalized.activeId;
        clearLegacyLocalStorage();
      }
    } else if ((!backendList || backendList.length === 0) && storedLegacy) {
      await invoke('save_conversations', {
        data: JSON.stringify({
          activeId: activeId.value,
          conversations: conversations.value,
        }),
      });
      clearLegacyLocalStorage();
    }
  } catch (e) {
    console.warn('load_conversations unavailable, using localStorage fallback:', e);
    useBackendStorage = false;
  }
})();

// Persist activeId switch cleanly; message mutations call `saveNow` / `scheduleSave`
// explicitly instead of deep-watching all 100 conversations on every streaming token.
watch(activeId, () => {
  userMutatedBeforeHydrate = true;
  persist();
});

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', flushPersist);
}

const activeConversation = computed<Conversation | undefined>(() =>
  conversations.value.find((c) => c.id === activeId.value),
);

export interface ConversationsStore {
  conversations: Ref<Conversation[]>;
  conversationsMeta: ComputedRef<ConversationMeta[]>;
  activeId: Ref<string>;
  messages: ComputedRef<LocalMsg[]>;
  nextMessageId: () => number;
  selectConversation: (id: string) => void;
  newConversation: () => void;
  deleteConversation: (id: string) => void;
  refreshLabelIfUntitled: () => void;
  saveNow: () => void;
  scheduleSave: () => void;
}

export function useConversations(): ConversationsStore {
  const conversationsMeta = computed<ConversationMeta[]>(() =>
    conversations.value.map((c) => ({
      id: c.id,
      label: c.label,
      timeText: formatConvTime(c.updatedAt),
      updatedAt: c.updatedAt,
    })),
  );

  const messages = computed<LocalMsg[]>(() => activeConversation.value?.messages ?? []);

  function refreshLabelIfUntitled(): void {
    userMutatedBeforeHydrate = true;
    const c = activeConversation.value;
    if (!c) return;
    if (c.messages.some((m) => m.role === 'user') && c.label === '新对话') {
      c.label = titleOf(c.messages);
    }
    c.updatedAt = Date.now();
    flushPersist();
  }

  function selectConversation(id: string): void {
    if (!conversations.value.some((c) => c.id === id)) return;
    userMutatedBeforeHydrate = true;
    activeId.value = id;
  }

  function newConversation(): void {
    userMutatedBeforeHydrate = true;
    freshConversation();
  }

  function deleteConversation(id: string): void {
    const idx = conversations.value.findIndex((c) => c.id === id);
    if (idx < 0) return;
    userMutatedBeforeHydrate = true;
    conversations.value.splice(idx, 1);
    if (conversations.value.length === 0) {
      freshConversation();
    } else if (activeId.value === id) {
      const nextIdx = Math.max(0, idx - 1);
      activeId.value = conversations.value[nextIdx].id;
    }
    flushPersist();
  }

  function saveNow(): void {
    userMutatedBeforeHydrate = true;
    const c = activeConversation.value;
    if (c) c.updatedAt = Date.now();
    flushPersist();
  }

  function scheduleSave(): void {
    userMutatedBeforeHydrate = true;
    const c = activeConversation.value;
    if (c) c.updatedAt = Date.now();
    persist();
  }

  return {
    conversations,
    conversationsMeta,
    activeId,
    messages,
    nextMessageId: () => ++idSeq,
    selectConversation,
    newConversation,
    deleteConversation,
    refreshLabelIfUntitled,
    saveNow,
    scheduleSave,
  };
}
