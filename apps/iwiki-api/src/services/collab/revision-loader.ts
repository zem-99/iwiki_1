import { db } from '../../db/init.js';
import { gunzipText } from './gzip.js';
import { applyForwardPatch } from './diff-generator.js';
import type { WikiRevisionRow } from './types.js';

function listValidRevisions(pageId: string): WikiRevisionRow[] {
  return db
    .prepare(
      `SELECT * FROM wiki_revision
       WHERE page_id = ? AND expire_mark = 0
       ORDER BY rev_no ASC`
    )
    .all(pageId) as WikiRevisionRow[];
}

/** 还原 pageId 在 targetRevNo 的完整文本 */
export function loadRevisionText(pageId: string, targetRevNo: number): string {
  if (!Number.isSafeInteger(targetRevNo) || targetRevNo <= 0) {
    throw new Error('基线版本已过期，请刷新页面获取最新文档');
  }

  const revs = listValidRevisions(pageId);
  if (!revs.length) {
    throw new Error('基线版本已过期，请刷新页面获取最新文档');
  }

  const target = revs.find((r) => r.rev_no === targetRevNo);
  if (!target) {
    throw new Error('基线版本已过期，请刷新页面获取最新文档');
  }

  const snapshot = [...revs].reverse().find((r) => r.rev_no <= targetRevNo && r.is_snapshot === 1);
  if (!snapshot?.full_content) {
    throw new Error('基线版本已过期，请刷新页面获取最新文档');
  }

  let text = gunzipText(snapshot.full_content);
  const between = revs.filter((r) => r.rev_no > snapshot.rev_no && r.rev_no <= targetRevNo);

  let previousRevNo = snapshot.rev_no;
  for (const rev of between) {
    if (rev.rev_no !== previousRevNo + 1) {
      throw new Error('版本链不完整，请选择其他版本');
    }
    previousRevNo = rev.rev_no;
    if (rev.is_snapshot === 1 && rev.full_content) {
      text = gunzipText(rev.full_content);
      continue;
    }
    if (!rev.reverse_diff) {
      throw new Error('基线版本已过期，请刷新页面获取最新文档');
    }
    text = applyForwardPatch(text, rev.reverse_diff);
  }

  return text;
}

export function getLatestRevNo(pageId: string): number {
  const row = db
    .prepare(`SELECT MAX(rev_no) AS revNo FROM wiki_revision WHERE page_id = ? AND expire_mark = 0`)
    .get(pageId) as { revNo: number | null } | undefined;
  return row?.revNo ?? 0;
}

export type RevisionSummary = {
  revNo: number;
  editorId: string;
  createdAt: string;
  isSnapshot: boolean;
  /** 该版本是否带有结构化配置快照（表格/流程图/PPT/简历/画布） */
  hasConfig: boolean;
};

/** 只读版本列表，正文仍按需通过 loadRevisionText 读取。 */
export function listRevisionSummaries(pageId: string, limit = 50): RevisionSummary[] {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const rows = db.prepare(
    `SELECT rev_no, editor_uid, create_ts, is_snapshot, config_snapshot
     FROM wiki_revision WHERE page_id = ? AND expire_mark = 0
     ORDER BY rev_no DESC LIMIT ?`
  ).all(pageId, safeLimit) as {
    rev_no: number;
    editor_uid: string;
    create_ts: number;
    is_snapshot: number;
    config_snapshot: string | null;
  }[];
  return rows.map((row) => ({
    revNo: row.rev_no,
    editorId: row.editor_uid,
    createdAt: new Date(row.create_ts).toISOString(),
    isSnapshot: Boolean(row.is_snapshot),
    hasConfig: Boolean(row.config_snapshot),
  }));
}

export function getLatestPageText(pageId: string): string {
  const latestRevNo = getLatestRevNo(pageId);
  if (latestRevNo === 0) {
    const page = db.prepare('SELECT content FROM pages WHERE id = ?').get(pageId) as
      | { content: string }
      | undefined;
    return page?.content ?? '';
  }
  return loadRevisionText(pageId, latestRevNo);
}

/** 读取某个版本的配置快照；旧版本或普通文档返回 null。 */
export function loadRevisionConfig(pageId: string, targetRevNo: number): Record<string, unknown> | null {
  const row = db.prepare(
    `SELECT config_snapshot FROM wiki_revision WHERE page_id = ? AND rev_no = ? AND expire_mark = 0`
  ).get(pageId, targetRevNo) as { config_snapshot: string | null } | undefined;
  if (!row?.config_snapshot) return null;
  try {
    const parsed: unknown = JSON.parse(row.config_snapshot);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
