import { db } from '../db/init.js';
import {
  listCustomEndpointsForAdmin,
  listCustomEndpoints,
  isCustomEndpointConfigured,
} from './ai-custom-endpoints.js';
import type { BuiltinAiProviderId } from './ai-models.js';
import { AI_MODELS, isCustomModelConfigured, listAllModels } from './ai-models.js';
import { decryptSecret, encryptSecret, isStoredEncrypted } from './secret-crypto.js';

const PROVIDER_KEYS: Record<BuiltinAiProviderId, string> = {
  deepseek: 'deepseek_api_key',
};

function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 3)}****${trimmed.slice(-4)}`;
}

function getDbSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM platform_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  const value = row?.value?.trim();
  return value || null;
}

/** 读取并解密供应商 Key（历史明文自动兼容） */
function getDbProviderKey(provider: BuiltinAiProviderId): string | null {
  return decryptSecret(getDbSetting(PROVIDER_KEYS[provider]));
}

/**
 * 供应商 API Key 一律从数据库（SM4 密文）读取。
 * 不再支持 DEEPSEEK_API_KEY 环境变量，避免两处配置互相覆盖。
 */
export function getDeepSeekApiKey(): string | null {
  return getDbProviderKey('deepseek');
}

export function isDeepSeekConfigured(): boolean {
  return Boolean(getDeepSeekApiKey());
}

export function isProviderConfigured(provider: BuiltinAiProviderId): boolean {
  if (provider === 'deepseek') return isDeepSeekConfigured();
  return false;
}

export function isAiConfigured(): boolean {
  if (
    AI_MODELS.some((model) =>
      model.provider === 'custom' ? false : isProviderConfigured(model.provider)
    )
  ) {
    return true;
  }
  return listCustomEndpoints().some((endpoint) => isCustomEndpointConfigured(endpoint));
}

export function isModelConfigured(modelId: string): boolean {
  const model = listAllModels().find((item) => item.id === modelId);
  if (!model) return false;
  if (model.provider === 'custom') return isCustomModelConfigured(modelId);
  return isProviderConfigured(model.provider);
}

const USER_MODELS_ENABLED_KEY = 'ai_models_user_enabled';

/** 普通用户可用模型开关；缺省为开启 */
export function getUserModelEnabledMap(): Record<string, boolean> {
  const raw = getDbSetting(USER_MODELS_ENABLED_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, boolean> = {};
    for (const [id, v] of Object.entries(parsed)) {
      out[id] = Boolean(v);
    }
    return out;
  } catch {
    return {};
  }
}

export function isModelEnabledForUsers(modelId: string): boolean {
  const map = getUserModelEnabledMap();
  if (Object.prototype.hasOwnProperty.call(map, modelId)) {
    return map[modelId] !== false;
  }
  return true;
}

/** 用户侧是否可用：已配置密钥，且（管理员 或 对普通用户开启） */
export function isModelAvailableToUser(modelId: string, isAdmin: boolean): boolean {
  if (!isModelConfigured(modelId)) return false;
  if (isAdmin) return true;
  return isModelEnabledForUsers(modelId);
}

export function setUserModelEnabled(
  updates: Record<string, boolean>,
  updatedBy: string | null
) {
  const allModels = listAllModels();
  const next = { ...getUserModelEnabledMap() };
  for (const model of allModels) {
    if (Object.prototype.hasOwnProperty.call(updates, model.id)) {
      next[model.id] = Boolean(updates[model.id]);
    }
  }
  // 只保留已知模型 id
  const cleaned: Record<string, boolean> = {};
  for (const model of allModels) {
    cleaned[model.id] = Object.prototype.hasOwnProperty.call(next, model.id)
      ? next[model.id] !== false
      : true;
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO platform_settings (key, value, updated_at, updated_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).run(USER_MODELS_ENABLED_KEY, JSON.stringify(cleaned), now, updatedBy);
  return cleaned;
}

export type AiProviderAdminStatus = {
  configured: boolean;
  source: 'database' | null;
  maskedKey: string | null;
  encrypted: boolean;
};

function getProviderAdminStatus(provider: BuiltinAiProviderId): AiProviderAdminStatus {
  const stored = getDbSetting(PROVIDER_KEYS[provider]);
  const activeKey = getDbProviderKey(provider);

  const status: AiProviderAdminStatus = {
    configured: Boolean(activeKey),
    source: stored ? 'database' : null,
    maskedKey: activeKey ? maskApiKey(activeKey) : null,
    encrypted: isStoredEncrypted(stored),
  };

  return status;
}

export function getAiSettingsForAdmin() {
  const enabledMap = getUserModelEnabledMap();
  return {
    configured: isAiConfigured(),
    providers: {
      deepseek: getProviderAdminStatus('deepseek'),
    },
    customEndpoints: listCustomEndpointsForAdmin(),
    models: listAllModels().map((model) => ({
      id: model.id,
      label: model.label,
      provider: model.provider,
      format: model.format,
      apiModel: model.apiModel,
      configured: isModelConfigured(model.id),
      enabledForUsers: Object.prototype.hasOwnProperty.call(enabledMap, model.id)
        ? enabledMap[model.id] !== false
        : true,
    })),
  };
}

/** @deprecated 兼容旧调用 */
export function getDeepSeekSettingsForAdmin() {
  const deepseek = getProviderAdminStatus('deepseek');
  return {
    configured: deepseek.configured,
    source: deepseek.source,
    maskedKey: deepseek.maskedKey,
    encrypted: deepseek.encrypted,
  };
}

/** 保存供应商 Key：SM4 加密后入库（不再依赖环境变量） */
export function setProviderApiKey(
  provider: BuiltinAiProviderId,
  apiKey: string,
  updatedBy: string | null
) {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    throw new Error('API Key 不能为空');
  }
  if (provider === 'deepseek' && !trimmed.startsWith('sk-')) {
    throw new Error('DeepSeek API Key 通常以 sk- 开头，请检查是否粘贴完整');
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO platform_settings (key, value, updated_at, updated_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).run(PROVIDER_KEYS[provider], encryptSecret(trimmed), now, updatedBy);
}

export function clearProviderApiKey(provider: BuiltinAiProviderId) {
  db.prepare('DELETE FROM platform_settings WHERE key = ?').run(PROVIDER_KEYS[provider]);
}

/** @deprecated 兼容旧调用 */
export function setDeepSeekApiKey(apiKey: string, updatedBy: string | null) {
  setProviderApiKey('deepseek', apiKey, updatedBy);
}

/** @deprecated 兼容旧调用 */
export function clearDeepSeekApiKey() {
  clearProviderApiKey('deepseek');
}
