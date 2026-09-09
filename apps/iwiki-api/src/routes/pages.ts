import { Router } from 'express';
import { nanoid } from 'nanoid';
import { db } from '../db/init.js';
import { authMiddleware } from '../middleware/auth.js';
import {
  canCreateInSpace,
  canEditPage,
  canViewPage,
  getAllowedUserIdsByPage,
  getGrantedPageIds,
  getSpaceRow,
  mapPage,
  mapSpace,
  setAllowedUsers,
  recordPageEditors,
  withCreatorAllowed,
  getTeamMemberRole,
} from '../services/permission.js';
import { isPlatformAdmin } from '../services/platform-admin.js';
import { searchEngine } from '../services/search/search-index.js';
import type { Visibility } from '../types.js';
import { deleteOwnPage, publishPageToSpace } from '../services/page-publish.js';
import { indexPageAsync } from '../services/rag-index.js';
import {
  normalizeMarkdownContent,
  parseEditorMode,
  resolveCreateEditorMode,
} from '../services/markdown-normalize.js';

const router = Router();

function allPages() {
  return db.prepare('SELECT * FROM pages').all() as Parameters<typeof mapPage>[0][];
}

function accessiblePages(user: { id: string; role: string }) {
  const granted = getGrantedPageIds(user.id);
  return allPages()
    .map(mapPage)
    .filter((p) => {
      const spaceRow = getSpaceRow(p.spaceId);
      if (!spaceRow) return false;
      return canViewPage(p, mapSpace(spaceRow), user.id, granted, user.role);
    });
}

router.get('/', authMiddleware, (req, res) => {
  res.json({ pages: accessiblePages(req.user!) });
});

router.get('/hot', authMiddleware, (req, res) => {
  const pages = accessiblePages(req.user!)
    .sort((a, b) => b.viewCount - a.viewCount)
    .slice(0, 8);
  res.json({ pages });
});

/**
 * 搜索打分（旧实现）：标题优先 + 多词 AND 语义 + 词元兜底。
 * 已由 services/search/ 的 AC 自动机搜索引擎取代，保留仅供回滚参考。
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function searchScoreLegacy(title: string, content: string, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return -1;
  const t = title.toLowerCase();
  const c = content.toLowerCase();

  // 英文/空格切词；中文整体保留参与子串匹配
  const tokens = q.split(/\s+/).filter(Boolean);

  const titleHas = t.includes(q);
  const contentHas = c.includes(q);

  let score = 0;
  if (t === q) score += 1000;
  else if (t.startsWith(q)) score += 500;
  else if (titleHas) score += 300;
  if (contentHas) score += 120;

  // 多词：全部命中标题/正文额外加分（AND 语义）
  if (tokens.length > 1) {
    if (tokens.every((tk) => t.includes(tk))) score += 200;
    else if (tokens.every((tk) => c.includes(tk))) score += 80;
  }

  if (titleHas || contentHas) return score;

  // 兜底：部分词元命中（标题权重高）
  const titleHit = tokens.filter((tk) => t.includes(tk)).length;
  const contentHit = tokens.filter((tk) => c.includes(tk)).length;
  return titleHit || contentHit ? titleHit * 20 + contentHit * 5 : -1;
}

/**
 * GET /pages/search —— AC 自动机搜索引擎版（services/search/）。
 *
 * 相比旧实现的升级点：
 *  - 多关键词一次 AC 扫描定位所有命中（含 行号/列/snippet）；
 *  - 正文 LRU 缓存 + updatedAt 失效（重复查询不重复读表）；
 *  - 响应瘦身：不再返回全文 content（消费方只用标题/空间名）。
 */
router.get('/search', authMiddleware, (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (!q) {
    res.json({ pages: [] });
    return;
  }

  // 权限过滤后取一次候选（含正文映射表，供引擎 loader 取正文）
  const accessible = accessiblePages(req.user!);
  const contentById = new Map(accessible.map((p) => [p.id, p]));

  // 引擎正文加载器：从候选映射取正文（引擎自身不碰 db）
  searchEngine.setTextLoader((id) => {
    const p = contentById.get(id);
    return p ? { content: p.content, updatedAt: p.updatedAt } : null;
  });

  const candidates = accessible.map((p) => ({
    id: p.id,
    title: p.title,
    spaceId: p.spaceId,
    updatedAt: p.updatedAt,
  }));

  const hits = searchEngine.search(q, candidates).slice(0, 50);
  res.json({ pages: hits });
});

router.get('/recent', authMiddleware, (req, res) => {
  const rows = db
    .prepare(
      `SELECT pv.page_id, pv.space_id, pv.viewed_at
       FROM page_views pv
       WHERE pv.user_id = ?
       ORDER BY pv.viewed_at DESC
       LIMIT 20`
    )
    .all(req.user!.id) as { page_id: string; space_id: string; viewed_at: string }[];

  const granted = getGrantedPageIds(req.user!.id);
  const records = rows
    .map((r) => {
      const row = db.prepare('SELECT * FROM pages WHERE id = ?').get(r.page_id) as
        | Parameters<typeof mapPage>[0]
        | undefined;
      if (!row) return null;
      const page = mapPage(row);
      const spaceRow = getSpaceRow(page.spaceId);
      if (!spaceRow) return null;
      const space = mapSpace(spaceRow);
      if (!canViewPage(page, space, req.user!.id, granted, req.user!.role)) return null;
      return {
        record: { pageId: r.page_id, spaceId: r.space_id, readAt: r.viewed_at },
        page,
        space,
      };
    })
    .filter(Boolean);
  res.json({ records });
});

/**
 * 批量取文档正文（仅返回当前用户可见的文档），供前端在目录加载后预取正文、加快打开速度。
 * 单次上限 200 篇，避免超大 in 列表；可见成员一次性批量读出，无 N+1。
 */
router.post('/batch-content', authMiddleware, (req, res) => {
  const userId = req.user!.id;
  const raw = Array.isArray((req.body as { ids?: unknown })?.ids) ? (req.body as { ids: unknown[] }).ids : [];
  const unique = [
    ...new Set(raw.filter((x): x is string => typeof x === 'string' && Boolean(x))),
  ].slice(0, 200);
  if (!unique.length) {
    res.json({ pages: [] });
    return;
  }

  const granted = getGrantedPageIds(userId);
  const placeholders = unique.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT id, space_id, title, content, visibility, editor_id, updated_at
       FROM pages WHERE id IN (${placeholders})`
    )
    .all(...unique) as {
    id: string;
    space_id: string;
    title: string;
    content: string;
    visibility: Visibility;
    editor_id: string;
    updated_at: string;
  }[];

  const allowedByPage = getAllowedUserIdsByPage();
  const spaceCache = new Map<string, ReturnType<typeof mapSpace>>();
  const out: { id: string; content: string; updatedAt: string }[] = [];

  for (const row of rows) {
    let space = spaceCache.get(row.space_id);
    if (!space) {
      const spaceRow = getSpaceRow(row.space_id);
      if (!spaceRow) continue;
      space = mapSpace(spaceRow);
      spaceCache.set(row.space_id, space);
    }
    const page = {
      id: row.id,
      spaceId: row.space_id,
      parentId: null as string | null,
      title: row.title,
      content: row.content,
      updatedAt: row.updated_at,
      editor: '',
      editorId: row.editor_id,
      visibility: row.visibility,
      allowedUserIds: allowedByPage.get(row.id) ?? [],
      editorUserIds: [] as string[],
      editors: [] as { id: string; name: string }[],
      viewCount: 0,
    };
    if (canViewPage(page, space, userId, granted)) {
      out.push({ id: row.id, content: row.content, updatedAt: row.updated_at });
    }
  }

  res.json({ pages: out });
});

router.get('/:pageId/meta', authMiddleware, (req, res) => {
  const row = db.prepare('SELECT * FROM pages WHERE id = ?').get(req.params.pageId) as
    | Parameters<typeof mapPage>[0]
    | undefined;
  if (!row) {
    res.status(404).json({ error: '页面不存在' });
    return;
  }
  const page = mapPage(row);
  const spaceRow = getSpaceRow(page.spaceId);
  if (!spaceRow) {
    res.status(404).json({ error: '空间不存在' });
    return;
  }
  const space = mapSpace(spaceRow);
  const granted = getGrantedPageIds(req.user!.id);
  if (!canViewPage(page, space, req.user!.id, granted, req.user!.role)) {
    res.status(403).json({ error: '无权查看' });
    return;
  }
  res.json({
    page: {
      id: page.id,
      spaceId: page.spaceId,
      title: page.title,
      updatedAt: page.updatedAt,
      visibility: page.visibility,
    },
  });
});

router.get('/:pageId', authMiddleware, (req, res) => {
  const row = db.prepare('SELECT * FROM pages WHERE id = ?').get(req.params.pageId) as
    | Parameters<typeof mapPage>[0]
    | undefined;
  if (!row) {
    res.status(404).json({ error: '页面不存在' });
    return;
  }
  const page = mapPage(row);
  const spaceRow = getSpaceRow(page.spaceId);
  if (!spaceRow) {
    res.status(404).json({ error: '空间不存在' });
    return;
  }
  const space = mapSpace(spaceRow);
  const granted = getGrantedPageIds(req.user!.id);
  if (!canViewPage(page, space, req.user!.id, granted, req.user!.role)) {
    res.status(403).json({ error: '无权查看', page: { id: page.id, visibility: page.visibility } });
    return;
  }
  res.json({ page, space });
});

/**
 * GET /pages/:pageId/content-chunk?chunkIndex=N
 * 超长文本分块读取（题目4「无感加载」的取数层）：
 *  - 正文按固定行数切块（默认 500 行/块），一次只传一块；
 *  - 权限语义与 GET /:pageId 完全一致（同一 canViewPage 判断）；
 *  - 返回分块元信息（总块数/总行数），前端据此做进度与预取调度。
 *
 * PoC 边界（生产化前需补）：
 *  - 块按「行数」切而非按字节，极端长行时单块仍可能偏大；
 *  - 正文全量在 DB 一行里，读块时仍整体出列一次（SQLite TEXT 上限 1GB，
 *    100 万字量级可接受；真正的流式要落块表或换存储，见计划文档 Future）。
 */
const CHUNK_LINES = 500;
router.get('/:pageId/content-chunk', authMiddleware, (req, res) => {
  const row = db.prepare('SELECT content, space_id, visibility, editor_id, updated_at FROM pages WHERE id = ?').get(req.params.pageId) as
    | { content: string; space_id: string; visibility: Visibility; editor_id: string; updated_at: string }
    | undefined;
  if (!row) {
    res.status(404).json({ error: '页面不存在' });
    return;
  }
  const spaceRow = getSpaceRow(row.space_id);
  if (!spaceRow) {
    res.status(404).json({ error: '空间不存在' });
    return;
  }
  // 与详情接口同一套权限判断；mapPage 不取正文外的重字段，构造轻量 page 过 canViewPage
  const space = mapSpace(spaceRow);
  const granted = getGrantedPageIds(req.user!.id);
  const pageForPerm = {
    id: req.params.pageId,
    spaceId: row.space_id,
    parentId: null,
    title: '',
    content: '',
    editor: '',
    editorId: row.editor_id,
    updatedAt: row.updated_at,
    visibility: row.visibility,
    allowedUserIds: getAllowedUserIdsByPage().get(req.params.pageId) ?? [],
  };
  if (!canViewPage(pageForPerm as never, space, req.user!.id, granted, req.user!.role)) {
    res.status(403).json({ error: '无权查看' });
    return;
  }

  // 分块：按 \n 切行（content 为空时给 1 个空行，保证 chunkIndex=0 恒可读）
  const lines = row.content.length ? row.content.split('\n') : [''];
  const totalLines = lines.length;
  const totalChunks = Math.ceil(totalLines / CHUNK_LINES);
  const idx = Math.max(0, Math.min(Number(req.query.chunkIndex ?? 0) || 0, totalChunks - 1));
  const chunkContent = lines.slice(idx * CHUNK_LINES, (idx + 1) * CHUNK_LINES).join('\n');

  res.json({
    pageId: req.params.pageId,
    chunkIndex: idx,
    chunkCount: totalChunks,
    totalLines,
    linesInChunk: Math.min(CHUNK_LINES, totalLines - idx * CHUNK_LINES),
    content: chunkContent,
    updatedAt: row.updated_at,
    chunkLines: CHUNK_LINES,
  });
});

/** 获取文章读者列表（仅 owner / admin 可见） */
router.get('/:pageId/readers', authMiddleware, (req, res) => {
  const row = db.prepare('SELECT * FROM pages WHERE id = ?').get(req.params.pageId) as
    | Parameters<typeof mapPage>[0]
    | undefined;
  if (!row) {
    res.status(404).json({ error: '页面不存在' });
    return;
  }
  const page = mapPage(row);
  const spaceRow = getSpaceRow(page.spaceId);
  if (!spaceRow) {
    res.status(404).json({ error: '空间不存在' });
    return;
  }
  const space = mapSpace(spaceRow);
  const userId = req.user!.id;
  const granted = getGrantedPageIds(userId);

  // 权限：owner / admin / 平台管理员
  const isOwner = page.editorId === userId;
  const teamRole = getTeamMemberRole(space.teamId, userId);
  const isTeamAdmin = teamRole === 'owner' || teamRole === 'admin';
  const isAdmin = isPlatformAdmin(userId);
  if (!isOwner && !isTeamAdmin && !isAdmin) {
    res.status(403).json({ error: '仅文档所有者或管理员可查看读者列表' });
    return;
  }

  const readers = db
    .prepare(
      `SELECT pv.user_id, pv.viewed_at, u.name, u.avatar_url
       FROM page_views pv
       LEFT JOIN users u ON u.id = pv.user_id
       WHERE pv.page_id = ?
       ORDER BY pv.viewed_at DESC
       LIMIT 50`
    )
    .all(page.id) as { user_id: string; viewed_at: string; name: string | null; avatar_url: string | null }[];

  res.json({
    readers: readers.map((r) => ({
      userId: r.user_id,
      name: r.name ?? '未知用户',
      avatarUrl: r.avatar_url?.trim() || undefined,
      readAt: r.viewed_at,
    })),
  });
});

router.post('/:pageId/view', authMiddleware, (req, res) => {
  const row = db.prepare('SELECT * FROM pages WHERE id = ?').get(req.params.pageId) as
    | Parameters<typeof mapPage>[0]
    | undefined;
  if (!row) {
    res.status(404).json({ error: '页面不存在' });
    return;
  }
  const page = mapPage(row);
  const spaceRow = getSpaceRow(page.spaceId);
  if (!spaceRow) {
    res.status(404).json({ error: '空间不存在' });
    return;
  }
  const granted = getGrantedPageIds(req.user!.id);
  if (!canViewPage(page, mapSpace(spaceRow), req.user!.id, granted, req.user!.role)) {
    res.status(403).json({ error: '无权查看' });
    return;
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE pages SET view_count = view_count + 1 WHERE id = ?').run(page.id);
  db.prepare('DELETE FROM page_views WHERE user_id = ? AND page_id = ?').run(req.user!.id, page.id);
  db.prepare(
    'INSERT INTO page_views (user_id, page_id, space_id, viewed_at) VALUES (?, ?, ?, ?)'
  ).run(req.user!.id, page.id, page.spaceId, now);
  res.json({ ok: true, viewCount: page.viewCount + 1 });
});

router.post('/', authMiddleware, (req, res) => {
  const {
    spaceId,
    title,
    parentId = null,
    visibility = 'public',
    allowedUserIds = [],
    editorUserIds = [],
    content = '',
    editorMode,
  } = req.body as {
    spaceId?: string;
    title?: string;
    parentId?: string | null;
    visibility?: Visibility;
    allowedUserIds?: string[];
    editorUserIds?: string[];
    content?: string;
    editorMode?: string;
  };
  if (!spaceId || !title?.trim()) {
    res.status(400).json({ error: '缺少 spaceId 或 title' });
    return;
  }
  const spaceRow = getSpaceRow(spaceId);
  if (!spaceRow) {
    res.status(404).json({ error: '空间不存在' });
    return;
  }
  const space = mapSpace(spaceRow);
  const userId = req.user!.id;
  if (!canCreateInSpace(space, userId, req.user!.role)) {
    res.status(403).json({ error: '无权在该空间创建文档' });
    return;
  }
  const defaultVis: Visibility = space.isPersonal ? 'private' : 'public';
  const vis = visibility ?? defaultVis;
  const allowed =
    vis === 'public' ? [] : withCreatorAllowed(userId, allowedUserIds ?? []);
  const rawContent = typeof content === 'string' ? content : '';
  const normalizedContent = normalizeMarkdownContent(rawContent);
  const mode = resolveCreateEditorMode(editorMode, normalizedContent);
  const id = `page-${nanoid(8)}`;
  const now = new Date().toISOString().slice(0, 10);
  db.prepare(`
    INSERT INTO pages (id, space_id, parent_id, title, content, visibility, editor_id, view_count, updated_at, editor_mode)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `).run(
    id,
    spaceId,
    parentId,
    title.trim(),
    normalizedContent,
    vis,
    req.user!.id,
    now,
    mode
  );
  setAllowedUsers('page', id, allowed);
  recordPageEditors(id, userId, userId, editorUserIds);
  db.prepare('UPDATE spaces SET updated_at = ? WHERE id = ?').run(now, spaceId);
  const page = mapPage(
    db.prepare('SELECT * FROM pages WHERE id = ?').get(id) as Parameters<typeof mapPage>[0]
  );
  if (normalizedContent.trim()) {
    indexPageAsync(page.id, page.title, page.content);
  }
  res.status(201).json({ page });
});

router.put('/:pageId', authMiddleware, (req, res) => {
  const row = db.prepare('SELECT * FROM pages WHERE id = ?').get(req.params.pageId) as
    | Parameters<typeof mapPage>[0]
    | undefined;
  if (!row) {
    res.status(404).json({ error: '页面不存在' });
    return;
  }
  const page = mapPage(row);
  const spaceRow = getSpaceRow(page.spaceId);
  if (!spaceRow) {
    res.status(404).json({ error: '空间不存在' });
    return;
  }
  const space = mapSpace(spaceRow);
  if (!canEditPage(page, space, req.user!.id, req.user!.role)) {
    res.status(403).json({ error: '无权编辑' });
    return;
  }

  const { title, content, visibility, allowedUserIds, editorUserIds, editorMode } = req.body as {
    title?: string;
    content?: string;
    visibility?: Visibility;
    allowedUserIds?: string[];
    editorUserIds?: string[];
    editorMode?: string;
  };
  const vis = visibility ?? page.visibility;
  const allowed =
    vis === 'public'
      ? []
      : withCreatorAllowed(req.user!.id, allowedUserIds ?? page.allowedUserIds);
  const now = new Date().toISOString().slice(0, 10);
  const nextContent =
    content !== undefined
      ? normalizeMarkdownContent(typeof content === 'string' ? content : '')
      : page.content;
  const mode = parseEditorMode(editorMode) ?? page.editorMode ?? 'rich';
  db.prepare(`
    UPDATE pages SET title = ?, content = ?, visibility = ?, updated_at = ?, editor_mode = ?
    WHERE id = ?
  `).run(
    title ?? page.title,
    nextContent,
    vis,
    now,
    mode,
    page.id
  );
  setAllowedUsers('page', page.id, allowed);
  recordPageEditors(page.id, page.editorId, req.user!.id, editorUserIds);
  db.prepare('DELETE FROM page_drafts WHERE page_id = ? AND user_id = ?').run(
    page.id,
    req.user!.id
  );
  db.prepare('UPDATE spaces SET updated_at = ? WHERE id = ?').run(now, page.spaceId);
  const updated = mapPage(
    db.prepare('SELECT * FROM pages WHERE id = ?').get(page.id) as Parameters<typeof mapPage>[0]
  );
  indexPageAsync(updated.id, updated.title, updated.content);
  res.json({ page: updated });
});

router.delete('/:pageId', authMiddleware, (req, res) => {
  try {
    const result = deleteOwnPage(req.params.pageId, req.user!.id);
    res.json(result);
  } catch (e) {
    const message = e instanceof Error ? e.message : '删除失败';
    const status = message === '文档不存在' ? 404 : message === '无权删除该文档' ? 403 : 400;
    res.status(status).json({ error: message });
  }
});

router.post('/:pageId/publish-to-space', authMiddleware, (req, res) => {
  const { targetSpaceId, visibility = 'public', allowedUserIds = [] } = req.body as {
    targetSpaceId?: string;
    visibility?: Visibility;
    allowedUserIds?: string[];
  };
  if (!targetSpaceId?.trim()) {
    res.status(400).json({ error: '缺少 targetSpaceId' });
    return;
  }
  try {
    const page = publishPageToSpace(
      req.params.pageId,
      req.user!.id,
      targetSpaceId.trim(),
      visibility,
      allowedUserIds
    );
    res.json({ page });
  } catch (e) {
    const message = e instanceof Error ? e.message : '发布失败';
    const status = message === '文档不存在' ? 404 : message === '无权发布该文档' ? 403 : 400;
    res.status(status).json({ error: message });
  }
});

export default router;