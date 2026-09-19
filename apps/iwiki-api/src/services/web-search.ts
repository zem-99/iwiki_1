import { db } from '../db/init.js';
import { decryptSecret, encryptSecret } from './secret-crypto.js';

/**
 * search_web 全网搜索适配器。
 *
 * 设计：不绑定具体厂商，管理后台配置 baseUrl + apiKey（Tavily 兼容形态）。
 * - POST {baseUrl}  body: { query, max_results, include_answer: false }
 * - Header: Authorization: Bearer {apiKey}（Tavily / 博查等均兼容 Bearer 形态）
 * - 响应兼容：{ results: [{ title, url, content }] }（Tavily / 博查主形态），
 *   并兼容 { data: [{ title, url, snippet | content }] }（部分国内厂商）。
 * 未配置时 isWebSearchConfigured() = false，search_web 工具返回明确的「未配置」结果。
 */

const SETTINGS_KEY = 'search_web_config';

export type WebSearchConfig = {
  enabled: boolean;
  baseUrl: string;
  /** SM4 密文入库，读出时解密 */
  apiKeyEncrypted: string | null;
};

export type WebSearchHit = {
  title: string;
  url: string;
  snippet: string;
};

export function getWebSearchConfig(): WebSearchConfig {
  const raw = db
    .prepare('SELECT value FROM platform_settings WHERE key = ?')
    .get(SETTINGS_KEY) as { value: string } | undefined;
  if (!raw?.value) {
    return { enabled: false, baseUrl: '', apiKeyEncrypted: null };
  }
  try {
    const parsed = JSON.parse(raw.value) as {
      enabled?: boolean;
      baseUrl?: string;
      apiKeyEncrypted?: string | null;
    };
    return {
      enabled: Boolean(parsed.enabled),
      baseUrl: String(parsed.baseUrl ?? '').trim(),
      apiKeyEncrypted: parsed.apiKeyEncrypted ?? null,
    };
  } catch {
    return { enabled: false, baseUrl: '', apiKeyEncrypted: null };
  }
}

export function isWebSearchConfigured(): boolean {
  const cfg = getWebSearchConfig();
  return cfg.enabled && Boolean(cfg.baseUrl);
}

export function setWebSearchConfig(
  input: { enabled: boolean; baseUrl: string; apiKey?: string },
  updatedBy: string | null
): void {
  const current = getWebSearchConfig();
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '');
  // apiKey 留空 = 保留旧 Key；传 '__clear__' 表示清除
  let apiKeyEncrypted = current.apiKeyEncrypted;
  if (input.apiKey === '__clear__') {
    apiKeyEncrypted = null;
  } else if (input.apiKey?.trim()) {
    apiKeyEncrypted = encryptSecret(input.apiKey.trim());
  }
  db.prepare(
    `INSERT INTO platform_settings (key, value, updated_at, updated_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).run(
    SETTINGS_KEY,
    JSON.stringify({ enabled: Boolean(input.enabled), baseUrl, apiKeyEncrypted }),
    new Date().toISOString(),
    updatedBy
  );
}

type ProviderPayload = {
  results?: { title?: string; url?: string; content?: string; snippet?: string }[];
  data?: { title?: string; url?: string; content?: string; snippet?: string }[];
};

function normalizeHits(payload: ProviderPayload): WebSearchHit[] {
  const list = payload.results ?? payload.data ?? [];
  const hits: WebSearchHit[] = [];
  for (const item of list) {
    const title = String(item.title ?? '').trim();
    const url = String(item.url ?? '').trim();
    const snippet = String(item.content ?? item.snippet ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300);
    if (!url) continue;
    hits.push({ title: title || url, url, snippet });
  }
  return hits;
}

/** 执行全网搜索；未配置抛错由调用方转为工具结果 */
export async function webSearch(query: string, limit = 6, signal?: AbortSignal): Promise<WebSearchHit[]> {
  const cfg = getWebSearchConfig();
  if (!cfg.enabled || !cfg.baseUrl) {
    throw new Error('全网搜索未配置：请管理员在「平台管理 → AI 问答」配置搜索 API');
  }
  const apiKey = decryptSecret(cfg.apiKeyEncrypted) ?? '';

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const res = await fetch(cfg.baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, max_results: Math.min(10, Math.max(1, limit)), include_answer: false }),
    signal,
  });

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    throw new Error(`搜索 API 请求失败 (${res.status})${raw.slice(0, 120)}`);
  }

  const json = (await res.json()) as ProviderPayload;
  return normalizeHits(json).slice(0, limit);
}
