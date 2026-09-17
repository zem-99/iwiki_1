import { Router } from 'express';
import { db } from '../db/init.js';
import { authMiddleware } from '../middleware/auth.js';
import {
  canEditPage,
  canViewPage,
  getGrantedPageIds,
  getSpaceRow,
  mapPage,
  mapSpace,
  normalizeTeamGrants,
  recordPageEditors,
  setAllowedPageTeams,
  setAllowedUsers,
  withCreatorAllowed,
} from '../services/permission.js';
import { setPublished } from '../services/page-state.js';
import { ensureSpaceQuota } from '../services/space-quota.js';
import type { Visibility } from '../types.js';

const router = Router({ mergeParams: true });

/** 容错解析草稿里的用户组授权 JSON（历史行可能为空/脏） */
function safeParseTeams(raw?: string): { teamId: string; role: 'viewer' | 'editor' }[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? (parsed as { teamId: string; role: 'viewer' | 'editor' }[])
      : [];
  } catch {
    return [];
  }
}

function getPageOr403(pageId: string, userId: string, userRole?: string) {
  const row = db.prepare('SELECT * FROM pages WHERE id = ?').get(pageId) as
    | Parameters<typeof mapPage>[0]
    | undefined;
  if (!row) return { error: '页面不存在', status: 404 as const };
  const page = mapPage(row);
  const spaceRow = getSpaceRow(page.spaceId);
  if (!spaceRow) return { error: '空间不存在', status: 404 as const };
  const space = mapSpace(spaceRow);
  if (!canEditPage(page, space, userId, userRole)) {
    return { error: '无权编辑', status: 403 as const };
  }
  return { page, space };
}

router.get('/:pageId/draft', authMiddleware, (req, res) => {
  const check = getPageOr403(req.params.pageId, req.user!.id, req.user!.role);
  if ('error' in check && check.error) {
    res.status(check.status).json({ error: check.error });
    return;
  }
  const draft = db
    .prepare('SELECT * FROM page_drafts WHERE page_id = ? AND user_id = ?')
    .get(req.params.pageId, req.user!.id) as
    | {
        page_id: string;
        user_id: string;
        title: string;
        content: string;
        visibility: Visibility;
        allowed_user_ids: string;
        allowed_teams?: string;
        updated_at: string;
      }
    | undefined;
  if (!draft) {
    res.json({ draft: null });
    return;
  }
  res.json({
    draft: {
      pageId: draft.page_id,
      userId: draft.user_id,
      title: draft.title,
      content: draft.content,
      visibility: draft.visibility,
      allowedUserIds: JSON.parse(draft.allowed_user_ids) as string[],
      allowedTeams: safeParseTeams(draft.allowed_teams),
      updatedAt: draft.updated_at,
    },
  });
});

router.put('/:pageId/draft', authMiddleware, (req, res) => {
  const check = getPageOr403(req.params.pageId, req.user!.id, req.user!.role);
  if ('error' in check && check.error) {
    res.status(check.status).json({ error: check.error });
    return;
  }
  const { title, content, visibility, allowedUserIds = [], allowedTeams = [] } = req.body as {
    title: string;
    content: string;
    visibility: Visibility;
    allowedUserIds?: string[];
    allowedTeams?: { teamId: string; role: 'viewer' | 'editor' }[];
  };
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO page_drafts (page_id, user_id, title, content, visibility, allowed_user_ids, allowed_teams, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(page_id, user_id) DO UPDATE SET
      title = excluded.title,
      content = excluded.content,
      visibility = excluded.visibility,
      allowed_user_ids = excluded.allowed_user_ids,
      allowed_teams = excluded.allowed_teams,
      updated_at = excluded.updated_at
  `).run(
    req.params.pageId,
    req.user!.id,
    title,
    content,
    visibility,
    JSON.stringify(allowedUserIds),
    JSON.stringify(normalizeTeamGrants(allowedTeams)),
    now
  );
  res.json({ ok: true, updatedAt: now });
});

router.post('/:pageId/draft/publish', authMiddleware, (req, res) => {
  const check = getPageOr403(req.params.pageId, req.user!.id, req.user!.role);
  if ('error' in check && check.error) {
    res.status(check.status).json({ error: check.error });
    return;
  }
  const draft = db
    .prepare('SELECT * FROM page_drafts WHERE page_id = ? AND user_id = ?')
    .get(req.params.pageId, req.user!.id) as
    | {
        title: string;
        content: string;
        visibility: Visibility;
        allowed_user_ids: string;
        allowed_teams?: string;
      }
    | undefined;

  const body = req.body as {
    title?: string;
    content?: string;
    visibility?: Visibility;
    allowedUserIds?: string[];
    allowedTeams?: { teamId: string; role: 'viewer' | 'editor' }[];
  };

  const title = body.title ?? draft?.title ?? check.page!.title;
  const content = body.content ?? draft?.content ?? check.page!.content;
  const vis = body.visibility ?? draft?.visibility ?? check.page!.visibility;
  const allowed =
    vis === 'public'
      ? []
      : withCreatorAllowed(
          check.page!.editorId,
          body.allowedUserIds ??
            (draft ? (JSON.parse(draft.allowed_user_ids) as string[]) : check.page!.allowedUserIds)
        );
  const teams = normalizeTeamGrants(
    body.allowedTeams ?? safeParseTeams(draft?.allowed_teams)
  );

  const now = new Date().toISOString().slice(0, 10);
  // 发布即写入正式正文：只校验增量字节（含祖先空间配额）
  const sizeDelta = Math.max(
    0,
    Buffer.byteLength(content, 'utf8') - Buffer.byteLength(check.page!.content, 'utf8')
  );
  if (!ensureSpaceQuota(res, check.page!.spaceId, { bytes: sizeDelta })) return;
  db.prepare(`
    UPDATE pages SET title = ?, content = ?, visibility = ?, updated_at = ?
    WHERE id = ?
  `).run(title, content, vis, now, req.params.pageId);
  setAllowedUsers('page', req.params.pageId, allowed);
  setAllowedPageTeams(req.params.pageId, teams);
  recordPageEditors(req.params.pageId, check.page!.editorId, req.user!.id);
  // 云草稿发布 = 正式发布：转为已发布并对允许的用户可见
  setPublished(req.params.pageId, true);
  db.prepare('DELETE FROM page_drafts WHERE page_id = ? AND user_id = ?').run(
    req.params.pageId,
    req.user!.id
  );
  db.prepare('UPDATE spaces SET updated_at = ? WHERE id = ?').run(now, check.page!.spaceId);
  const page = mapPage(
    db.prepare('SELECT * FROM pages WHERE id = ?').get(req.params.pageId) as Parameters<
      typeof mapPage
    >[0]
  );
  res.json({ page });
});

router.delete('/:pageId/draft', authMiddleware, (req, res) => {
  db.prepare('DELETE FROM page_drafts WHERE page_id = ? AND user_id = ?').run(
    req.params.pageId,
    req.user!.id
  );
  res.json({ ok: true });
});

export default router;
