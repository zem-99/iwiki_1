import { apiUrl } from '@/config/api-base';
import { getToken } from './api';

/** 与后端 services/agent/loop.ts 的 AgentSseEvent 对应 */

export interface AgentKbHit {
  pageId: string;
  spaceId: string;
  title: string;
  excerpt: string;
  score?: number;
}

export interface AgentWebHit {
  title: string;
  url: string;
  snippet: string;
}

export interface AgentNoteRef {
  pageId: string;
  spaceId: string;
  spaceName: string;
  title: string;
}

export type AgentStepStatus = 'running' | 'ok' | 'error';

/** 一次工具调用的完整生命周期（卡片） */
export interface AgentStep {
  id: string;
  name: string;
  argsSummary: string;
  turn: number;
  status: AgentStepStatus;
  /** 原始入参（失败重试用） */
  args?: Record<string, unknown>;
  /** 执行耗时 ms（完成才有） */
  ms?: number;
  /** 服务端工具降级但循环继续（未配置联网等） */
  degraded?: boolean;
  summary?: string;
  error?: string;
  kbHits?: AgentKbHit[];
  webHits?: AgentWebHit[];
  noteRef?: AgentNoteRef;
}

export type AgentStreamEvent =
  | { type: 'meta'; model: string; agent: true; maxTurns: number }
  | { type: 'ping'; ts: number }
  | { type: 'thinking'; content: string }
  | { type: 'interlude'; content: string }
  | { type: 'delta'; content: string }
  | { type: 'tool_call'; id: string; name: string; argsSummary: string; args?: Record<string, unknown>; turn: number }
  | {
      type: 'tool_result';
      id: string;
      name: string;
      ok: boolean;
      ms: number;
      summary: string;
      degraded?: boolean;
      error?: string;
      kbHits?: AgentKbHit[];
      webHits?: AgentWebHit[];
      noteRef?: AgentNoteRef;
    }
  | { type: 'clarify'; question: string }
  | {
      type: 'done';
      kbCitations: AgentKbHit[];
      webCitations: AgentWebHit[];
      notes: AgentNoteRef[];
      turns: number;
    }
  | { type: 'error'; message: string; fatal: boolean };

export interface AgentStreamHandlers {
  onEvent?: (event: AgentStreamEvent) => void;
}

export interface AgentRunOptions {
  question: string;
  model?: string;
  pageId?: string;
  spaceId?: string;
  /** 是否允许 search_web（前端「含全网」勾选，默认允许） */
  allowWeb?: boolean;
  history?: { role: 'user' | 'assistant'; content: string }[];
}

function parseSseBuffer(buffer: string, onEvent: (payload: string) => void): string {
  const parts = buffer.split('\n');
  const rest = parts.pop() ?? '';
  for (const line of parts) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload) continue;
    onEvent(payload);
  }
  return rest;
}

/** 调用 POST /api/ai/agent/stream 并逐事件回调 */
export async function runAgentStream(
  options: AgentRunOptions,
  handlers: AgentStreamHandlers = {},
  signal?: AbortSignal
): Promise<void> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(apiUrl('/ai/agent/stream'), {
    method: 'POST',
    headers,
    body: JSON.stringify(options),
    signal,
  });

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `请求失败 (${res.status})`);
  }
  if (!res.body) {
    throw new Error('未收到流式响应');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let streamError: string | null = null;

  const handlePayload = (payload: string) => {
    try {
      const event = JSON.parse(payload) as AgentStreamEvent;
      if (event.type === 'error') streamError = event.message;
      handlers.onEvent?.(event);
    } catch {
      /* ignore malformed chunk */
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: true });
      buffer = parseSseBuffer(buffer, handlePayload);
    }
    if (done) break;
  }
  if (buffer.trim()) {
    parseSseBuffer(`${buffer}\n`, handlePayload);
  }
  if (streamError) {
    throw new Error(streamError);
  }
}

export interface AgentToolRetryResult {
  ok: boolean;
  ms: number;
  summary: string;
  data?: unknown;
  kbHits?: AgentKbHit[];
  webHits?: AgentWebHit[];
  noteRef?: AgentNoteRef;
  error?: string;
}

/** 失败步骤重试：单独执行一次工具（同一权限过滤） */
export async function retryAgentTool(
  name: string,
  args: Record<string, unknown> | undefined,
  ctx: { pageId?: string; spaceId?: string } = {}
): Promise<AgentToolRetryResult> {
  return apiRequest<AgentToolRetryResult>('/ai/agent/tool', {
    method: 'POST',
    body: JSON.stringify({ name, args, ...ctx }),
  });
}

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(apiUrl(path), { ...init, headers });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `请求失败 (${res.status})`);
  return data;
}

export type TextTaskKind = 'summarize' | 'continue' | 'translate' | 'polish' | 'table';

/** 选中文本伴写：POST /api/ai/text-task/stream（SSE meta/delta/done/error） */
export async function runTextTaskStream(
  options: {
    task: TextTaskKind;
    text: string;
    title?: string;
    targetLang?: string;
  },
  handlers: { onDelta?: (chunk: string) => void; onError?: (message: string) => void } = {},
  signal?: AbortSignal
): Promise<string> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(apiUrl('/ai/text-task/stream'), {
    method: 'POST',
    headers,
    body: JSON.stringify(options),
    signal,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `请求失败 (${res.status})`);
  }
  if (!res.body) throw new Error('未收到流式响应');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let output = '';
  let streamError: string | null = null;

  const handlePayload = (payload: string) => {
    try {
      const event = JSON.parse(payload) as {
        type: 'meta' | 'delta' | 'done' | 'error';
        content?: string;
        message?: string;
      };
      if (event.type === 'delta' && event.content) {
        output += event.content;
        handlers.onDelta?.(event.content);
      } else if (event.type === 'error' && event.message) {
        streamError = event.message;
        handlers.onError?.(event.message);
      }
    } catch {
      /* ignore malformed chunk */
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: true });
      buffer = parseSseBuffer(buffer, handlePayload);
    }
    if (done) break;
  }
  if (buffer.trim()) parseSseBuffer(`${buffer}\n`, handlePayload);
  if (streamError) throw new Error(streamError);
  return output;
}
