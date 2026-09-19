/**
 * 本地草稿（localStorage）：编辑过程中的自动保存走这里，零请求、不进服务端。
 *
 * 两态设计：
 * - 本地草稿（这里）：输入即存，仅本浏览器可见；换设备/清缓存即丢，用于防误关。
 * - 云草稿（page_drafts 表）：点「暂存」才写入服务端，跨设备可恢复。
 *
 * Key 按 (pageId, userId) 隔离，避免共用浏览器时串稿。
 */

const PREFIX = 'iwiki.local-draft.';

export interface LocalDraft {
  title: string;
  content: string;
  visibility: string;
  allowedUserIds: string[];
  /** 文档级用户组授权（可选，历史草稿可能没有） */
  allowedTeams?: { teamId: string; role: 'viewer' | 'editor' }[];
  savedAt: string;
  /** Revision the recovered content/config was edited against. */
  baseRevNo?: number;
  /** 以下字段仅「新建未发布草稿」使用（pageId='new'），用于恢复创建上下文 */
  editorMode?: string;
  collabMode?: string;
  pageType?: string;
  pageConfig?: Record<string, unknown>;
  spaceId?: string;
  parentId?: string | null;
}

function keyOf(pageId: string, userId: string) {
  return `${PREFIX}${userId || 'anon'}::${pageId}`;
}

export function loadLocalDraft(pageId: string, userId: string): LocalDraft | null {
  try {
    const raw = localStorage.getItem(keyOf(pageId, userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LocalDraft;
    if (typeof parsed.content !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveLocalDraft(
  pageId: string,
  userId: string,
  draft: Omit<LocalDraft, 'savedAt'>
): LocalDraft {
  const entry: LocalDraft = { ...draft, savedAt: new Date().toISOString() };
  try {
    localStorage.setItem(keyOf(pageId, userId), JSON.stringify(entry));
  } catch {
    /* 容量满/隐私模式：静默失败，不影响编辑 */
  }
  return entry;
}

export function removeLocalDraft(pageId: string, userId: string) {
  try {
    localStorage.removeItem(keyOf(pageId, userId));
  } catch {
    /* ignore */
  }
}

export function formatLocalDraftTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}
