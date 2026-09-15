import { Router } from 'express';
import { nanoid } from 'nanoid';
import { db } from '../db/init.js';
import { authMiddleware } from '../middleware/auth.js';
import {
  canCreateInSpace,
  canEditPage,
  canViewPage,
  canViewSpace,
  getAllowedPageTeamsByPage,
  getAllowedUserIdsByPage,
  getUserNameMap,
  getGrantedPageIds,
  getSpaceRow,
  mapPage,
  mapPageTreeMeta,
  mapSpace,
  setAllowedPageTeams,
  setAllowedUsers,
  setPageEditors,
  recordPageEditors,
  withCreatorAllowed,
  getTeamMemberRole,
  normalizeTeamGrants,
  sanitizeUserName,
} from '../services/permission.js';
import { isPlatformAdmin } from '../services/platform-admin.js';
import type { SpaceAccessRole, Visibility } from '../types.js';
import { deleteOwnPage, publishPageToSpace } from '../services/page-publish.js';
import { broadcastCatalogChange } from '../websocket-server-new.js';
import { indexPageAsync } from '../services/rag-index.js';
import { setPublished } from '../services/page-state.js';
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

/** 递归收集空间及其全部后代子空间 id（搜索按空间筛选时含子空间文档） */
function collectSpaceTreeIds(spaceId: string): string[] {
  const ids = new Set<string>([spaceId]);
  const rows = db.prepare('SELECT id, parent_id FROM spaces').all() as {
    id: string;
    parent_id: string | null;
  }[];
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) {
      if (row.parent_id && ids.has(row.parent_id) && !ids.has(row.id)) {
        ids.add(row.id);
        grew = true;
      }
    }
  }
  return [...ids];
}

/** 解析可选的 ISO 时间参数；无效返回 null */
function parseTimeParam(value: string): number | null {
  const t = value ? Date.parse(value) : NaN;
  return Number.isNaN(t) ? null : t;
}

/** 搜索打分：标题优先 + 多词 AND 语义 + 词元兜底 */
function searchScore(title: string, content: string, rawQuery: string): number {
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

router.get('/search', authMiddleware, (req, res) => {
  const q = String(req.query.q ?? '').trim();
  const spaceId = String(req.query.spaceId ?? '').trim();
  const authorId = String(req.query.authorId ?? '').trim();
  const fromMs = parseTimeParam(String(req.query.from ?? ''));
  const toMs = parseTimeParam(String(req.query.to ?? ''));

  // 1) 权限过滤 + 空间范围（含子空间）
  let candidates = accessiblePages(req.user!);
  if (spaceId) {
    const spaceIds = new Set(collectSpaceTreeIds(spaceId));
    candidates = candidates.filter((p) => spaceIds.has(p.spaceId));
  }

  // 2) 作者候选：仅受「权限 + 空间」影响，与关键词/作者/时间无关，保证下拉稳定
  const authorMap = new Map<string, string>();
  for (const p of candidates) authorMap.set(p.editorId, p.editor);
  const authors = [...authorMap.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'));

  // 3) 作者 / 更新时间范围过滤
  if (authorId) candidates = candidates.filter((p) => p.editorId === authorId);
  if (fromMs != null) candidates = candidates.filter((p) => Date.parse(p.updatedAt) >= fromMs);
  if (toMs != null) candidates = candidates.filter((p) => Date.parse(p.updatedAt) <= toMs);

  // 4) 无关键词时按筛选浏览：更新时间倒序，最多 50 篇
  if (!q) {
    const ranked = [...candidates]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title, 'zh'))
      .slice(0, 50);
    res.json({ pages: ranked, authors });
    return;
  }

  const pages = candidates
    .map((p) => ({ p, score: searchScore(p.title, p.content, q) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score || a.p.title.localeCompare(b.p.title, 'zh'))
    .slice(0, 50)
    .map((x) => x.p);
  res.json({ pages, authors });
});

/**
 * 文档选择器（AI 挂载等）：按关键词在服务端搜索可见文档，只返回轻量元数据。
 * 避免前端为了一个下拉框拉取全站文档目录。
 * query: q、spaceId（可选，限定空间及其子空间）、limit
 */
router.get('/picker', authMiddleware, (req, res) => {
  const userId = req.user!.id;
  const q = String(req.query.q ?? '').trim().toLowerCase();
  const spaceId = typeof req.query.spaceId === 'string' ? req.query.spaceId.trim() : '';
  const limitRaw = Number(req.query.limit ?? 40);
  const limit = Number.isFinite(limitRaw) ? Math.min(80, Math.max(1, Math.floor(limitRaw))) : 40;

  const granted = getGrantedPageIds(userId);

  // 限定空间：递归收集可见后代子空间
  let spaceFilter: Set<string> | null = null;
  if (spaceId) {
    const rootRow = getSpaceRow(spaceId);
    if (!rootRow) {
      res.status(404).json({ error: '空间不存在' });
      return;
    }
    const visibleByParent = new Map<string, ReturnType<typeof mapSpace>[]>();
    for (const row of db.prepare('SELECT * FROM spaces').all() as Parameters<typeof mapSpace>[0][]) {
      const s = mapSpace(row);
      if (!canViewSpace(s, userId)) continue;
      const key = s.parentId ?? '';
      const list = visibleByParent.get(key) ?? [];
      list.push(s);
      visibleByParent.set(key, list);
    }
    spaceFilter = new Set<string>();
    const collect = (id: string) => {
      if (spaceFilter!.has(id)) return;
      spaceFilter!.add(id);
      for (const child of visibleByParent.get(id) ?? []) collect(child.id);
    };
    collect(spaceId);
  }

  const metaRows = db
    .prepare(
      `SELECT id, space_id, parent_id, title, editor_id, visibility, updated_at, editor_mode
       FROM pages ORDER BY updated_at DESC`
    )
    .all() as Parameters<typeof mapPageTreeMeta>[0][];
  const allowedByPage = getAllowedUserIdsByPage();
  const teamsByPage = getAllowedPageTeamsByPage();
  const userNames = getUserNameMap();
  const spaceCache = new Map<string, ReturnType<typeof mapSpace>>();
  const out: {
    id: string;
    spaceId: string;
    title: string;
    updatedAt: string;
    spaceName: string;
  }[] = [];

  for (const row of metaRows) {
    if (spaceFilter && !spaceFilter.has(row.space_id)) continue;
    let space = spaceCache.get(row.space_id);
    if (!space) {
      const spaceRow = getSpaceRow(row.space_id);
      if (!spaceRow) continue;
      space = mapSpace(spaceRow);
      spaceCache.set(row.space_id, space);
    }
    if (!canViewPage(mapPageTreeMeta(
        row,
        allowedByPage.get(row.id) ?? [],
        teamsByPage.get(row.id) ?? [],
        userNames
      ), space, userId, granted))
      continue;
    if (q && !row.title.toLowerCase().includes(q)) continue;
    out.push({
      id: row.id,
      spaceId: row.space_id,
      title: row.title,
      updatedAt: row.updated_at,
      spaceName: space.name,
    });
    if (out.length >= limit) break;
  }

  res.json({ pages: out });
});

/**
 * 文档面包屑路径：从根到当前文档的祖先链（轻量元数据），
 * 供阅读页在「不整树加载」的前提下显示层级位置。
 */
router.get('/:pageId/path', authMiddleware, (req, res) => {
  const userId = req.user!.id;
  const granted = getGrantedPageIds(userId);
  const spaceCache = new Map<string, ReturnType<typeof mapSpace>>();
  const allowedByPage = getAllowedUserIdsByPage();
  const teamsByPage = getAllowedPageTeamsByPage();
  const userNames = getUserNameMap();

  const chain: { id: string; title: string; spaceId: string }[] = [];
  let cursor: string | null = req.params.pageId;
  let guard = 0;
  let rootSpaceId = '';
  while (cursor && guard++ < 100) {
    const row = db
      .prepare(
        `SELECT id, space_id, parent_id, title, editor_id, visibility, updated_at, editor_mode
         FROM pages WHERE id = ?`
      )
      .get(cursor) as Parameters<typeof mapPageTreeMeta>[0] | undefined;
    if (!row) break;
    let space = spaceCache.get(row.space_id);
    if (!space) {
      const spaceRow = getSpaceRow(row.space_id);
      if (!spaceRow) break;
      space = mapSpace(spaceRow);
      spaceCache.set(row.space_id, space);
    }
    if (
      !canViewPage(mapPageTreeMeta(
        row,
        allowedByPage.get(row.id) ?? [],
        teamsByPage.get(row.id) ?? [],
        userNames
      ), space, userId, granted)
    ) {
      // 祖先不可见时截断路径，避免泄露标题
      break;
    }
    rootSpaceId = row.space_id;
    chain.unshift({ id: row.id, title: row.title, spaceId: row.space_id });
    cursor = row.parent_id;
  }

  if (!chain.length) {
    res.status(404).json({ error: '页面不存在' });
    return;
  }
  const space = spaceCache.get(rootSpaceId);

  // 空间祖先链（含自身）：面包屑第一段用「根知识库」标识当前 wiki
  const spaceAncestors: ReturnType<typeof mapSpace>[] = [];
  let spaceCursor = space;
  let spaceGuard = 0;
  while (spaceCursor && spaceGuard++ < 50) {
    spaceAncestors.unshift(spaceCursor);
    if (!spaceCursor.parentId) break;
    const parent = spaceCache.get(spaceCursor.parentId) ?? (() => {
      const row = getSpaceRow(spaceCursor!.parentId!);
      if (!row) return undefined;
      const mapped = mapSpace(row);
      spaceCache.set(mapped.id, mapped);
      return mapped;
    })();
    if (!parent) break;
    spaceCursor = parent;
  }

  res.json({ space: space ?? null, ancestors: chain, spaceAncestors });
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
      // 「最近阅读」列表只用于展示标题/时间/摘要（摘要取前 ~96 个纯文本字符），
      // 返回整篇正文会让这个接口撑到 200KB 量级，手机端每次进站都要白拉一遍。
      if (page.content && page.content.length > 800) {
        page.content = page.content.slice(0, 800);
      }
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
  const teamsByPage = getAllowedPageTeamsByPage();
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
      allowedTeams: teamsByPage.get(row.id) ?? [],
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
      // 轻量详情：目录元数据只有创建者、没有协作者，弹窗（编辑人/权限）按需补全
      editorId: page.editorId,
      editor: page.editor,
      editors: page.editors ?? [],
      editorUserIds: page.editorUserIds ?? [],
      allowedUserIds: page.allowedUserIds ?? [],
      allowedTeams: page.allowedTeams ?? [],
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
      name: sanitizeUserName(r.name),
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
    allowedTeams = [],
    editorUserIds = [],
    content = '',
    editorMode,
    collabMode,
  } = req.body as {
    spaceId?: string;
    title?: string;
    parentId?: string | null;
    visibility?: Visibility;
    allowedUserIds?: string[];
    allowedTeams?: { teamId: string; role: SpaceAccessRole }[];
    editorUserIds?: string[];
    content?: string;
    editorMode?: string;
    collabMode?: string;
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
  const collab = collabMode === 'normal' ? 'normal' : 'collab';
  const id = `page-${nanoid(8)}`;
  const now = new Date().toISOString().slice(0, 10);
  // 新建即落库，但 published=0：这是创建者的「未发布草稿」，他人不可见；
  // 首次保存/发布时才置 published=1。带正文创建（模板/导入）同样按草稿处理。
  db.prepare(`
    INSERT INTO pages (id, space_id, parent_id, title, content, visibility, editor_id, view_count, updated_at, editor_mode, published, collab_mode)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?)
  `).run(
    id,
    spaceId,
    parentId,
    title.trim(),
    normalizedContent,
    vis,
    req.user!.id,
    now,
    mode,
    collab
  );
  setAllowedUsers('page', id, allowed);
  setAllowedPageTeams(id, normalizeTeamGrants(allowedTeams));
  recordPageEditors(id, userId, userId, editorUserIds);
  db.prepare('UPDATE spaces SET updated_at = ? WHERE id = ?').run(now, spaceId);
  const page = mapPage(
    db.prepare('SELECT * FROM pages WHERE id = ?').get(id) as Parameters<typeof mapPage>[0]
  );
  if (normalizedContent.trim()) {
    indexPageAsync(page.id, page.title, page.content);
  }
  // 通知其他在线客户端刷新该空间的文档列表/目录树
  broadcastCatalogChange(page.spaceId, page.parentId ?? null);
  res.status(201).json({ page });
});

/**
 * 显式设置文档可编辑成员（成员管理 UI「完成」时调用）。
 * 与发布路径不同：这里是覆盖式写入，允许移除成员。始终保留创建者与本次操作者。
 */
router.put('/:pageId/members', authMiddleware, (req, res) => {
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
    res.status(403).json({ error: '无权管理该文档成员' });
    return;
  }
  const { editorUserIds } = req.body as { editorUserIds?: unknown };
  if (!Array.isArray(editorUserIds)) {
    res.status(400).json({ error: '缺少 editorUserIds' });
    return;
  }
  const ids = [...new Set([page.editorId, req.user!.id, ...editorUserIds.filter((x): x is string => typeof x === 'string' && Boolean(x))])];
  setPageEditors(page.id, ids);
  const updated = mapPage(
    db.prepare('SELECT * FROM pages WHERE id = ?').get(page.id) as Parameters<typeof mapPage>[0]
  );
  res.json({ page: updated });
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

  const { title, content, visibility, allowedUserIds, allowedTeams, editorUserIds, editorMode } = req.body as {
    title?: string;
    content?: string;
    visibility?: Visibility;
    allowedUserIds?: string[];
    allowedTeams?: { teamId: string; role: SpaceAccessRole }[];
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
  // PUT 是「正式保存」：无论之前是不是未发布草稿，保存即发布（published=1）
  db.prepare(`
    UPDATE pages SET title = ?, content = ?, visibility = ?, updated_at = ?, editor_mode = ?, published = 1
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
  if (allowedTeams !== undefined) setAllowedPageTeams(page.id, normalizeTeamGrants(allowedTeams));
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
  const spaceRow = db
    .prepare('SELECT space_id FROM pages WHERE id = ?')
    .get(req.params.pageId) as { space_id: string } | undefined;
  try {
    const result = deleteOwnPage(req.params.pageId, req.user!.id);
    if (spaceRow) broadcastCatalogChange(spaceRow.space_id, null);
    res.json(result);
  } catch (e) {
    const message = e instanceof Error ? e.message : '删除失败';
    const status = message === '文档不存在' ? 404 : message === '无权删除该文档' ? 403 : 400;
    res.status(status).json({ error: message });
  }
});

/**
 * 移动文档（目录树拖拽）：改父文档 / 跨空间移动。
 * 权限：源空间可编辑 + 目标空间可创建；防环（不能移到自己后代下）。
 */
router.patch('/:pageId/move', authMiddleware, (req, res) => {
  const { targetSpaceId, targetParentPageId } = req.body as {
    targetSpaceId?: string | null;
    targetParentPageId?: string | null;
  };

  const row = db.prepare('SELECT * FROM pages WHERE id = ?').get(req.params.pageId) as
    | Parameters<typeof mapPage>[0]
    | undefined;
  if (!row) {
    res.status(404).json({ error: '页面不存在' });
    return;
  }
  const page = mapPage(row);

  // 目标父文档校验（同空间内才能挂到文档下）
  let nextParentId: string | null = null;
  if (targetParentPageId) {
    const parentRow = db
      .prepare('SELECT * FROM pages WHERE id = ?')
      .get(targetParentPageId) as Parameters<typeof mapPage>[0] | undefined;
    if (!parentRow) {
      res.status(404).json({ error: '目标父文档不存在' });
      return;
    }
    const parent = mapPage(parentRow);
    // 防环：目标不能是自己或自己的后代
    const ancestorIds = new Set<string>();
    let cursor: string | null = parent.id;
    let guard = 0;
    while (cursor && guard++ < 100) {
      if (cursor === page.id) {
        res.status(400).json({ error: '不能移动到自己的子文档下' });
        return;
      }
      ancestorIds.add(cursor);
      const pRow = db.prepare('SELECT parent_id FROM pages WHERE id = ?').get(cursor) as
        | { parent_id: string | null }
        | undefined;
      cursor = pRow?.parent_id ?? null;
    }
    nextParentId = parent.id;
    // 目标父文档所在空间即目标空间
    if (!targetSpaceId) {
      const targetSpaceRow = getSpaceRow(parent.spaceId);
      if (!targetSpaceRow || !canCreateInSpace(mapSpace(targetSpaceRow), req.user!.id)) {
        res.status(403).json({ error: '无权在目标位置创建文档' });
        return;
      }
    }
  }

  // 跨空间移动：需要目标空间可创建
  const nextSpaceId = targetSpaceId?.trim() || page.spaceId;
  if (nextSpaceId !== page.spaceId) {
    const targetSpaceRow = getSpaceRow(nextSpaceId);
    if (!targetSpaceRow) {
      res.status(404).json({ error: '目标空间不存在' });
      return;
    }
    if (!canCreateInSpace(mapSpace(targetSpaceRow), req.user!.id)) {
      res.status(403).json({ error: '无权在目标空间创建文档' });
      return;
    }
  }

  // 源空间需要可编辑（移动 = 编辑目录结构）
  const sourceSpaceRow = getSpaceRow(page.spaceId);
  if (!sourceSpaceRow || !canEditPage(page, mapSpace(sourceSpaceRow), req.user!.id, req.user!.role)) {
    res.status(403).json({ error: '无权移动该文档' });
    return;
  }

  const now = new Date().toISOString().slice(0, 10);
  db.prepare('UPDATE pages SET space_id = ?, parent_id = ?, updated_at = ? WHERE id = ?').run(
    nextSpaceId,
    nextParentId,
    now,
    page.id
  );
  // 目录结构变了：两边空间的 catalog 缓存都要失效（bump updated_at 让前端刷新）
  db.prepare('UPDATE spaces SET updated_at = ? WHERE id IN (?, ?)').run(now, page.spaceId, nextSpaceId);

  const updated = mapPage(
    db.prepare('SELECT * FROM pages WHERE id = ?').get(page.id) as Parameters<typeof mapPage>[0]
  );
  // 源空间与目标空间都要刷新目录
  broadcastCatalogChange(page.spaceId, null);
  if (nextSpaceId !== page.spaceId) broadcastCatalogChange(nextSpaceId, null);
  res.json({ page: updated });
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
    // 发布到空间 = 正式发布：未发布草稿同时转为已发布
    setPublished(req.params.pageId, true);
    res.json({ page });
  } catch (e) {
    const message = e instanceof Error ? e.message : '发布失败';
    const status = message === '文档不存在' ? 404 : message === '无权发布该文档' ? 403 : 400;
    res.status(status).json({ error: message });
  }
});

export default router;