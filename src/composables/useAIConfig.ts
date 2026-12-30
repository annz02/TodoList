import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';

// The AI assistant talks to ONE connection (a request address + API key).
// A single endpoint can serve many models, so the config holds a *list* of
// model names under that one connection.
// Config is persisted to Rust app_local_data_dir (`ai_config.json`) so API keys
// are kept out of WebView localStorage; legacy localStorage keys are migrated
// automatically on first load and then cleared.

export const DEFAULT_ENDPOINT = 'https://api.deepseek.com/v1';
export const DEFAULT_MODEL = 'deepseek-chat';

const KEY_CONNECTION = 'ai_connection';
const KEY_STREAMING = 'ai_chat_streaming';
const KEY_WEB_SEARCH = 'ai_chat_web_search';
const KEY_SEARCH_ENGINE = 'ai_chat_search_engine';
const KEY_TAVILY_KEY = 'ai_chat_tavily_key';
const KEY_BOCHA_KEY = 'ai_chat_bocha_key';
const KEY_ALLOW_INSECURE_TLS = 'ai_chat_allow_insecure_tls';

const loadBool = (key: string, fallback: boolean): boolean => {
  const raw = localStorage.getItem(key);
  if (raw === null) return fallback;
  return raw === 'true';
};

const trimEndpoint = (v: string) => v.trim().replace(/\/+$/, '');
const cleanModel = (v: string) => v.trim();

interface ConnectionState {
  endpoint: string;
  apiKey: string;
  models: string[];
  activeModel: string | null;
}

interface PersistedAIConfig extends ConnectionState {
  streaming: boolean;
  webSearch: boolean;
  searchEngine: string;
  tavilyApiKey: string;
  bochaApiKey: string;
  allowInsecureTls: boolean;
}

const seedConnection = (): ConnectionState => ({
  endpoint: DEFAULT_ENDPOINT,
  apiKey: '',
  models: [DEFAULT_MODEL],
  activeModel: DEFAULT_MODEL,
});

const sanitizeConnection = (raw: any): ConnectionState | null => {
  if (!raw || typeof raw !== 'object') return null;
  const ep = typeof raw.endpoint === 'string' ? trimEndpoint(raw.endpoint) : '';
  const list: string[] = Array.isArray(raw.models)
    ? raw.models.map(cleanModel).filter((m: string) => m.length > 0)
    : [];
  const uniqueModels: string[] = Array.from(new Set(list));
  if (uniqueModels.length === 0) uniqueModels.push(DEFAULT_MODEL);
  let active: string =
    typeof raw.activeModel === 'string' ? cleanModel(raw.activeModel) : '';
  if (!uniqueModels.some((m) => m === active)) active = uniqueModels[0];
  return {
    endpoint: ep || DEFAULT_ENDPOINT,
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    models: uniqueModels,
    activeModel: active,
  };
};

function readLegacyFromLocalStorage(): { config: PersistedAIConfig; hadLegacyKeys: boolean } {
  const rawConnStr = localStorage.getItem(KEY_CONNECTION);
  let parsedConn: ConnectionState | null = null;
  try {
    if (rawConnStr) parsedConn = sanitizeConnection(JSON.parse(rawConnStr));
  } catch {
    parsedConn = null;
  }
  const conn = parsedConn ?? seedConnection();
  const tavily = (localStorage.getItem(KEY_TAVILY_KEY) || '').trim();
  const bocha = (localStorage.getItem(KEY_BOCHA_KEY) || '').trim();
  const hadLegacyKeys = Boolean(
    rawConnStr !== null ||
      localStorage.getItem(KEY_TAVILY_KEY) !== null ||
      localStorage.getItem(KEY_BOCHA_KEY) !== null ||
      localStorage.getItem(KEY_STREAMING) !== null ||
      localStorage.getItem(KEY_WEB_SEARCH) !== null ||
      localStorage.getItem(KEY_SEARCH_ENGINE) !== null,
  );
  return {
    config: {
      ...conn,
      streaming: loadBool(KEY_STREAMING, true),
      webSearch: loadBool(KEY_WEB_SEARCH, true),
      searchEngine: localStorage.getItem(KEY_SEARCH_ENGINE) || 'builtin',
      tavilyApiKey: tavily,
      bochaApiKey: bocha,
      allowInsecureTls: loadBool(KEY_ALLOW_INSECURE_TLS, false),
    },
    hadLegacyKeys,
  };
}

function clearLegacyLocalStorage() {
  try {
    localStorage.removeItem(KEY_CONNECTION);
    localStorage.removeItem(KEY_TAVILY_KEY);
    localStorage.removeItem(KEY_BOCHA_KEY);
    localStorage.removeItem(KEY_STREAMING);
    localStorage.removeItem(KEY_WEB_SEARCH);
    localStorage.removeItem(KEY_SEARCH_ENGINE);
    localStorage.removeItem(KEY_ALLOW_INSECURE_TLS);
  } catch {}
}

const initialLegacy = readLegacyFromLocalStorage();
const endpoint = ref<string>(initialLegacy.config.endpoint);
const apiKey = ref<string>(initialLegacy.config.apiKey);
const models = ref<string[]>(initialLegacy.config.models);
const activeModel = ref<string | null>(initialLegacy.config.activeModel);
const streaming = ref<boolean>(initialLegacy.config.streaming);
const webSearch = ref<boolean>(initialLegacy.config.webSearch);
const searchEngine = ref<string>(initialLegacy.config.searchEngine);
const tavilyApiKey = ref<string>(initialLegacy.config.tavilyApiKey);
const bochaApiKey = ref<string>(initialLegacy.config.bochaApiKey);
const allowInsecureTls = ref<boolean>(initialLegacy.config.allowInsecureTls);

let useBackendStorage = true;
let userMutatedBeforeHydrate = false;

const buildSnapshot = (): PersistedAIConfig => ({
  endpoint: endpoint.value,
  apiKey: apiKey.value,
  models: models.value,
  activeModel: activeModel.value,
  streaming: streaming.value,
  webSearch: webSearch.value,
  searchEngine: searchEngine.value,
  tavilyApiKey: tavilyApiKey.value,
  bochaApiKey: bochaApiKey.value,
  allowInsecureTls: allowInsecureTls.value,
});

const persistToLocalFallback = () => {
  try {
    localStorage.setItem(
      KEY_CONNECTION,
      JSON.stringify({
        endpoint: endpoint.value,
        apiKey: apiKey.value,
        models: models.value,
        activeModel: activeModel.value,
      }),
    );
    localStorage.setItem(KEY_STREAMING, String(streaming.value));
    localStorage.setItem(KEY_WEB_SEARCH, String(webSearch.value));
    localStorage.setItem(KEY_SEARCH_ENGINE, searchEngine.value);
    localStorage.setItem(KEY_TAVILY_KEY, tavilyApiKey.value);
    localStorage.setItem(KEY_BOCHA_KEY, bochaApiKey.value);
    localStorage.setItem(KEY_ALLOW_INSECURE_TLS, String(allowInsecureTls.value));
  } catch (e) {
    console.error('Failed to persist AI config to localStorage:', e);
  }
};

const persist = () => {
  if (!useBackendStorage) {
    persistToLocalFallback();
    return;
  }
  const data = JSON.stringify(buildSnapshot());
  invoke('save_ai_config', { data })
    .then(() => {
      clearLegacyLocalStorage();
    })
    .catch((err) => {
      console.warn('save_ai_config failed, falling back to localStorage:', err);
      useBackendStorage = false;
      persistToLocalFallback();
    });
};

// One-time async hydration from Rust app_local_data_dir (`ai_config.json`)
void (async () => {
  try {
    const raw = await invoke<string>('load_ai_config');
    const parsed = JSON.parse(raw || '{}');
    const hasBackendData = parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0;

    if (hasBackendData && !userMutatedBeforeHydrate) {
      const conn = sanitizeConnection(parsed);
      if (conn) {
        endpoint.value = conn.endpoint;
        apiKey.value = conn.apiKey;
        models.value = conn.models;
        activeModel.value = conn.activeModel;
      }
      if (typeof parsed.streaming === 'boolean') streaming.value = parsed.streaming;
      if (typeof parsed.webSearch === 'boolean') webSearch.value = parsed.webSearch;
      if (typeof parsed.searchEngine === 'string' && parsed.searchEngine) {
        searchEngine.value = parsed.searchEngine;
      }
      if (typeof parsed.tavilyApiKey === 'string') tavilyApiKey.value = parsed.tavilyApiKey.trim();
      if (typeof parsed.bochaApiKey === 'string') bochaApiKey.value = parsed.bochaApiKey.trim();
      if (typeof parsed.allowInsecureTls === 'boolean') {
        allowInsecureTls.value = parsed.allowInsecureTls;
      }
      clearLegacyLocalStorage();
    } else if (!hasBackendData && initialLegacy.hadLegacyKeys) {
      // Migrate legacy localStorage config to Rust backend and remove plaintext keys from localStorage
      await invoke('save_ai_config', { data: JSON.stringify(buildSnapshot()) });
      clearLegacyLocalStorage();
    }
  } catch (err) {
    console.warn('load_ai_config unavailable, using localStorage fallback:', err);
    useBackendStorage = false;
  }
})();

// Always resolves because the list is never empty and activeModel is normalized.
const activeModelName = computed<string>(() =>
  models.value.find((m) => m === activeModel.value) ?? models.value[0],
);

// The exact payload used when building a request — stable snapshot source.
const connectionCfg = computed<{
  endpoint: string;
  apiKey: string;
  model: string;
  allowInsecureTls: boolean;
}>(() => ({
  endpoint: endpoint.value,
  apiKey: apiKey.value,
  model: activeModelName.value,
  allowInsecureTls: allowInsecureTls.value,
}));

export interface AIConfigStore {
  endpoint: Ref<string>;
  apiKey: Ref<string>;
  models: Ref<string[]>;
  activeModel: Ref<string | null>;
  activeModelName: ComputedRef<string>;
  connection: typeof connectionCfg;
  streaming: Ref<boolean>;
  webSearch: Ref<boolean>;
  searchEngine: Ref<string>;
  tavilyApiKey: Ref<string>;
  bochaApiKey: Ref<string>;
  allowInsecureTls: Ref<boolean>;
  setConnection: (ep: string, key: string) => void;
  setModels: (names: string[], active: string | null) => void;
  setActiveModel: (name: string) => void;
  setStreaming: (v: boolean) => void;
  setWebSearch: (v: boolean) => void;
  setSearchEngine: (v: string) => void;
  setTavilyApiKey: (v: string) => void;
  setBochaApiKey: (v: string) => void;
  setAllowInsecureTls: (v: boolean) => void;
}

export function useAIConfig(): AIConfigStore {
  const setConnection = (ep: string, key: string) => {
    userMutatedBeforeHydrate = true;
    endpoint.value = trimEndpoint(ep) || DEFAULT_ENDPOINT;
    apiKey.value = (key ?? '').trim();
    persist();
  };

  const setModels = (names: string[], active: string | null) => {
    userMutatedBeforeHydrate = true;
    const list = Array.from(new Set((names || []).map(cleanModel).filter((m) => m.length > 0)));
    if (list.length === 0) list.push(DEFAULT_MODEL);
    let act = active ? cleanModel(active) : '';
    if (!list.some((m) => m === act)) act = list[0];
    models.value = list;
    activeModel.value = act;
    persist();
  };

  const setActiveModel = (name: string) => {
    if (!models.value.some((m) => m === name)) return;
    userMutatedBeforeHydrate = true;
    activeModel.value = name;
    persist();
  };

  const setStreaming = (v: boolean) => {
    userMutatedBeforeHydrate = true;
    streaming.value = v;
    persist();
  };

  const setWebSearch = (v: boolean) => {
    userMutatedBeforeHydrate = true;
    webSearch.value = v;
    persist();
  };

  const setSearchEngine = (v: string) => {
    userMutatedBeforeHydrate = true;
    searchEngine.value = v;
    persist();
  };

  const setTavilyApiKey = (v: string) => {
    userMutatedBeforeHydrate = true;
    tavilyApiKey.value = v.trim();
    persist();
  };

  const setBochaApiKey = (v: string) => {
    userMutatedBeforeHydrate = true;
    bochaApiKey.value = v.trim();
    persist();
  };

  const setAllowInsecureTls = (v: boolean) => {
    userMutatedBeforeHydrate = true;
    allowInsecureTls.value = v;
    persist();
  };

  return {
    endpoint,
    apiKey,
    models,
    activeModel,
    activeModelName,
    connection: connectionCfg,
    streaming,
    webSearch,
    searchEngine,
    tavilyApiKey,
    bochaApiKey,
    allowInsecureTls,
    setConnection,
    setModels,
    setActiveModel,
    setStreaming,
    setWebSearch,
    setSearchEngine,
    setTavilyApiKey,
    setBochaApiKey,
    setAllowInsecureTls,
  };
}
