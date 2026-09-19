import { defineStore } from 'pinia';
import { computed, ref, triggerRef } from 'vue';
import type { RagMessage } from '@/services/ai-rag';
import type { AgentStep, AgentStreamEvent } from '@/services/ai-agent-client';
import { applyAgentEvent } from '@/services/agent-message';

const STORAGE_PREFIX = 'iwiki-ai-chat-v2';
const LEGACY_PREFIX = 'iwiki-ai-home';
const MAX_SESSIONS = 40;

export type AiMountMode = 'global' | 'space' | 'document' | 'pages';

export type AiMountConfig = {
  mode: AiMountMode;
  /** space / pages 模式下的空间（pages 可选，用于筛选添加文档） */
  spaceId?: string;
  /** document 模式 */
  pageId?: string;
  /** pages 模式：显式挂载的文档 id */
  pageIds?: string[];
};

export type AiChatSession = {
  id: string;
  title: string;
  messages: RagMessage[];
  draft: string;
  mount: AiMountConfig;
  createdAt: number;
  updatedAt: number;
};

type PersistedPayload = {
  sessions: AiChatSession[];
  activeSessionId: string | null;
};

function storageKey(userId: string) {
  return `${STORAGE_PREFIX}:${userId}`;
}

function legacyKey(userId: string) {
  return `${LEGACY_PREFIX}:${userId}`;
}

function newId() {
  return `s-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function toPersistedMessages(messages: RagMessage[]): RagMessage[] {
  return messages
    .filter((m) => !m.streaming || m.agentRun)
    .map((m) => m.agentRun?.status === 'running' ? m : compactAgentPayload({ ...m, streaming: false }));
}

/** 落盘时压缩 agent 过程数据：保留完整过程展示，但控制 localStorage 体积（每步摘要 ≤2k 字符） */
function compactAgentPayload(msg: RagMessage): RagMessage {
  if (!msg.agentSteps?.length && !msg.kbCitations?.length && !msg.webCitations?.length) {
    return msg;
  }
  const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
  return {
    ...msg,
    agentSteps: msg.agentSteps?.map((step) => ({
      ...step,
      summary: step.summary ? clip(step.summary, 2000) : undefined,
      error: step.error ? clip(step.error, 2000) : undefined,
      kbHits: step.kbHits
        ?.slice(0, 8)
        .map((h) => ({ ...h, excerpt: clip(h.excerpt, 200) })),
      webHits: step.webHits
        ?.slice(0, 8)
        .map((h) => ({ ...h, snippet: clip(h.snippet, 200) })),
    })),
    kbCitations: msg.kbCitations
      ?.slice(0, 20)
      .map((h) => ({ ...h, excerpt: clip(h.excerpt, 200) })),
    webCitations: msg.webCitations?.slice(0, 20),
  };
}

function deriveTitle(messages: RagMessage[]): string {
  const firstUser = messages.find((m) => m.role === 'user' && m.content.trim());
  if (!firstUser) return '新对话';
  const t = firstUser.content.trim().replace(/\s+/g, ' ');
  return t.length > 28 ? `${t.slice(0, 28)}…` : t;
}

function createEmptySession(mount: AiMountConfig = { mode: 'global' }): AiChatSession {
  const now = Date.now();
  return {
    id: newId(),
    title: '新对话',
    messages: [],
    draft: '',
    mount: { ...mount, pageIds: mount.pageIds ? [...mount.pageIds] : undefined },
    createdAt: now,
    updatedAt: now,
  };
}

function migrateLegacy(userId: string): PersistedPayload | null {
  try {
    const raw = localStorage.getItem(legacyKey(userId));
    if (!raw) return null;
    const data = JSON.parse(raw) as { messages?: RagMessage[]; draft?: string };
    const session = createEmptySession({ mode: 'global' });
    session.messages = (data.messages ?? []).map((m) => ({ ...m, streaming: false }));
    session.draft = data.draft ?? '';
    session.title = deriveTitle(session.messages);
    session.updatedAt = Date.now();
    localStorage.removeItem(legacyKey(userId));
    return { sessions: [session], activeSessionId: session.id };
  } catch {
    return null;
  }
}

export const useAiHomeChatStore = defineStore('aiHomeChat', () => {
  const userId = ref<string | null>(null);
  const sessions = ref<AiChatSession[]>([]);
  const activeSessionId = ref<string | null>(null);
  const loaded = ref(false);
  /** 每次消息变更递增，保证 UI 一定刷新（嵌套数组 mutation 有时不触发） */
  const messagesRevision = ref(0);

  const activeSession = computed(() =>
    sessions.value.find((s) => s.id === activeSessionId.value) ?? null
  );

  const messages = computed(() => {
    // 显式依赖 revision，避免只读到同一数组引用时不刷新
    void messagesRevision.value;
    return activeSession.value?.messages ?? [];
  });

  const draft = computed({
    get: () => activeSession.value?.draft ?? '',
    set: (value: string) => {
      const s = activeSession.value;
      if (!s) return;
      s.draft = value;
      s.updatedAt = Date.now();
    },
  });

  const sessionList = computed(() =>
    [...sessions.value].sort((a, b) => b.updatedAt - a.updatedAt)
  );

  function bumpMessages(_reason: string) {
    messagesRevision.value += 1;
    triggerRef(sessions);
  }

  function getActiveMessages(): RagMessage[] | null {
    const s = sessions.value.find((x) => x.id === activeSessionId.value);
    return s?.messages ?? null;
  }

  function pushMessage(msg: RagMessage) {
    const s = ensureActive();
    s.messages.push(msg);
    s.updatedAt = Date.now();
    if (msg.role === 'user') s.title = deriveTitle(s.messages);
    bumpMessages(`push:${msg.role}:${msg.id}`);
  }

  function appendToMessage(id: string, field: 'content' | 'thinking', chunk: string) {
    const list = getActiveMessages();
    if (!list) return false;
    const index = list.findIndex((m) => m.id === id);
    if (index < 0) return false;
    const current = list[index]!;
    list.splice(index, 1, {
      ...current,
      [field]: `${current[field] ?? ''}${chunk}`,
    });
    bumpMessages(`append:${field}:${id}`);
    return true;
  }

  function patchMessage(id: string, patch: Partial<RagMessage>) {
    const list = getActiveMessages();
    if (!list) return false;
    const index = list.findIndex((m) => m.id === id);
    if (index < 0) return false;
    list.splice(index, 1, { ...list[index]!, ...patch });
    bumpMessages(`patch:${id}`);
    return true;
  }

  /** Agent 模式：向消息追加过程步骤卡片 */
  function pushAgentStep(msgId: string, step: AgentStep): boolean {
    const list = getActiveMessages();
    if (!list) return false;
    const index = list.findIndex((m) => m.id === msgId);
    if (index < 0) return false;
    const current = list[index]!;
    list.splice(index, 1, {
      ...current,
      agentSteps: [...(current.agentSteps ?? []), step],
    });
    bumpMessages(`step+:${msgId}`);
    return true;
  }

  /** Agent 模式：更新某个过程步骤（完成/失败/展开数据） */
  function patchAgentStep(msgId: string, stepId: string, patch: Partial<AgentStep>): boolean {
    const list = getActiveMessages();
    if (!list) return false;
    const index = list.findIndex((m) => m.id === msgId);
    if (index < 0) return false;
    const current = list[index]!;
    if (!current.agentSteps) return false;
    list.splice(index, 1, {
      ...current,
      agentSteps: current.agentSteps.map((s) => (s.id === stepId ? { ...s, ...patch } : s)),
    });
    bumpMessages(`step~:${stepId}`);
    return true;
  }

  function persist() {
    if (!userId.value) return;
    const payload: PersistedPayload = {
      sessions: sessions.value.map((s) => ({
        ...s,
        // Agent 的正文、工具结果与游标在同一次 setItem 中提交。
        messages: toPersistedMessages(s.messages),
        mount: {
          ...s.mount,
          pageIds: s.mount.pageIds ? [...s.mount.pageIds] : undefined,
        },
      })),
      activeSessionId: activeSessionId.value,
    };
    localStorage.setItem(storageKey(userId.value), JSON.stringify(payload));
  }

  function updateSessionMessage(ownerId: string, sessionId: string, messageId: string, update: (message: RagMessage) => RagMessage) {
    if (userId.value !== ownerId) return false;
    const session = sessions.value.find((item) => item.id === sessionId);
    const index = session?.messages.findIndex((item) => item.id === messageId) ?? -1;
    if (!session || index < 0) return false;
    const previous = session.messages[index]!;
    const next = update(previous);
    if (next === previous) return true;
    session.messages.splice(index, 1, next);
    try { persist(); }
    catch (error) {
      session.messages.splice(index, 1, previous);
      throw error;
    }
    bumpMessages(`agent:${messageId}`);
    return true;
  }

  function applySessionAgentEvent(ownerId: string, sessionId: string, messageId: string, event: AgentStreamEvent) {
    return updateSessionMessage(ownerId, sessionId, messageId, (message) => applyAgentEvent(message, event));
  }

  function loadForUser(id: string) {
    if (userId.value === id && loaded.value) return;
    userId.value = id;
    try {
      const raw = localStorage.getItem(storageKey(id));
      let data: PersistedPayload | null = raw
        ? (JSON.parse(raw) as PersistedPayload)
        : migrateLegacy(id);

      if (!data?.sessions?.length) {
        const s = createEmptySession({ mode: 'global' });
        sessions.value = [s];
        activeSessionId.value = s.id;
      } else {
        sessions.value = data.sessions.map((s) => ({
          ...s,
          messages: (s.messages ?? []).map((m) => ({ ...m, streaming: m.agentRun?.status === 'running' })),
          mount: s.mount ?? { mode: 'global' },
          title: s.title || deriveTitle(s.messages ?? []),
          createdAt: s.createdAt || Date.now(),
          updatedAt: s.updatedAt || Date.now(),
        }));
        activeSessionId.value =
          data.activeSessionId && sessions.value.some((s) => s.id === data!.activeSessionId)
            ? data.activeSessionId
            : sessions.value[0]!.id;
      }
    } catch {
      const s = createEmptySession({ mode: 'global' });
      sessions.value = [s];
      activeSessionId.value = s.id;
    }
    loaded.value = true;
    persist();
  }

  function save() {
    const s = activeSession.value;
    if (s) {
      s.title = deriveTitle(s.messages);
      s.updatedAt = Date.now();
    }
    persist();
  }

  function ensureActive() {
    if (activeSession.value) return activeSession.value;
    const s = createEmptySession({ mode: 'global' });
    sessions.value.unshift(s);
    activeSessionId.value = s.id;
    persist();
    return s;
  }

  function newSession(mount?: AiMountConfig) {
    const s = createEmptySession(mount ?? activeSession.value?.mount ?? { mode: 'global' });
    sessions.value.unshift(s);
    if (sessions.value.length > MAX_SESSIONS) {
      sessions.value = sessions.value
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_SESSIONS);
    }
    activeSessionId.value = s.id;
    persist();
    return s;
  }

  function switchSession(id: string) {
    if (!sessions.value.some((s) => s.id === id)) return;
    activeSessionId.value = id;
    persist();
  }

  function deleteSession(id: string) {
    const idx = sessions.value.findIndex((s) => s.id === id);
    if (idx < 0) return;
    sessions.value.splice(idx, 1);
    if (!sessions.value.length) {
      const s = createEmptySession({ mode: 'global' });
      sessions.value = [s];
      activeSessionId.value = s.id;
    } else if (activeSessionId.value === id) {
      activeSessionId.value = sessions.value[0]!.id;
    }
    persist();
  }

  function clearMessages() {
    const s = ensureActive();
    s.messages = [];
    s.draft = '';
    s.title = '新对话';
    s.updatedAt = Date.now();
    bumpMessages('clear');
    persist();
  }

  function setMount(mount: AiMountConfig) {
    const s = ensureActive();
    s.mount = {
      ...mount,
      pageIds: mount.pageIds ? [...mount.pageIds] : undefined,
    };
    s.updatedAt = Date.now();
    persist();
  }

  function resetSession() {
    userId.value = null;
    sessions.value = [];
    activeSessionId.value = null;
    loaded.value = false;
  }

  return {
    userId,
    sessions,
    sessionList,
    activeSessionId,
    activeSession,
    messages,
    messagesRevision,
    draft,
    loaded,
    loadForUser,
    save,
    persist,
    ensureActive,
    newSession,
    switchSession,
    deleteSession,
    clearMessages,
    setMount,
    resetSession,
    pushMessage,
    appendToMessage,
    patchMessage,
    pushAgentStep,
    patchAgentStep,
    updateSessionMessage,
    applySessionAgentEvent,
  };
});
