import { db } from '../../db/init.js';
import type { ChatToolDefinition } from '../openai-chat.js';
import {
  buildAccessContext,
  canCreateInSpace,
  canEditPage,
  canViewPageInContext,
  canViewSpace,
  getSpaceRow,
  mapPageForList,
  mapSpace,
} from '../permission.js';
import { getAccessiblePages, retrieveForQuestion } from '../ai-rag.js';
import { ensurePersonalSpace, personalSpaceId } from '../personal-space.js';
import { savePageWithMerge } from '../collab/collab-service.js';
import { getLatestRevNo } from '../collab/revision-loader.js';
import { setPublished } from '../page-state.js';
import { assertSpaceQuota } from '../space-quota.js';
import { indexPageAsync } from '../rag-index.js';
import { broadcastCatalogChange } from '../../websocket-server-new.js';
import { normalizeMarkdownContent } from '../markdown-normalize.js';
import { webSearch, type WebSearchHit } from '../web-search.js';
import type { Page, Space } from '../../types.js';
import { nanoid } from 'nanoid';

/**
 * Wiki Agent 工具服务层 —— 聊天 Agent 与 MCP Server 共用的唯一业务实现。
 *
 * 硬约束：
 * - 所有读工具严格按当前用户权限过滤（越权返回 ok:false，不抛出）；
 * - 写操作走与网页端相同的暂存/发布语义（建页 published=0 → setPublished 发布；
 *   编辑走三路合并 savePageWithMerge）；
 * - 不修改数据表结构。
 */

/** read_doc 单次返回上限（字符） */
const READ_DOC_MAX_CHARS = 20000;
/** list_docs / list_spaces 单次返回条数上限 */
const LIST_LIMIT_MAX = 100;
/** list_recent_docs 默认/上限条数 */
const RECENT_LIMIT_DEFAULT = 10;

export type AgentToolContext = {
  /** 当前打开文档（阅读/编辑页传入；MCP 场景可空） */
  currentDocId?: string;
  currentSpaceId?: string;
};

export type KbHit = {
  pageId: string;
  spaceId: string;
  title: string;
  heading?: string;
  score?: number;
  excerpt: string;
};

export type AgentNoteRef = {
  pageId: string;
  spaceId: string;
  spaceName: string;
  title: string;
};

export type AgentToolResult = {
  ok: boolean;
  /** 给模型看的结构化结果（循环层统一截断） */
  data: unknown;
  /** 给前端工具卡片的摘要（一行） */
  summary: string;
  /** search_kb 命中（卡片展开 + 来源区「知识库来源」） */
  kbHits?: KbHit[];
  /** search_web 命中（卡片展开 + 来源区「网络来源」） */
  webHits?: WebSearchHit[];
  /** write_note 产物（卡片跳转链接） */
  noteRef?: AgentNoteRef;
  /** ask_clarify：结束本轮等待用户补充 */
  needClarify?: boolean;
  clarifyQuestion?: string;
};

export type AgentToolName =
  | 'list_spaces'
  | 'list_docs'
  | 'read_current_doc'
  | 'read_doc'
  | 'search_kb'
  | 'search_web'
  | 'get_doc_outline'
  | 'list_recent_docs'
  | 'write_note'
  | 'append_to_doc'
  | 'ask_clarify';

/* ------------------------------------------------------------------ */
/* 工具定义（JSON Schema，供 OpenAI function calling 与 MCP 共用）        */
/* ------------------------------------------------------------------ */

export const AGENT_TOOLS: ChatToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'list_spaces',
      description:
        '列出当前用户可访问的所有知识库空间（id / 名称 / 用户角色）。用户问「我们空间里…」时，先用它确认空间与 id，再 list_docs 或 search_kb。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_docs',
      description:
        '列出某空间（或某目录文档）下的文档：标题 / 类型 / 更新时间。需要 space_id（可从 list_spaces 获得）；可选 parent_id 只列某父文档的直接子文档。',
      parameters: {
        type: 'object',
        properties: {
          space_id: { type: 'string', description: '空间 id' },
          parent_id: { type: 'string', description: '父文档 id（可选，缺省列空间根级文档）' },
        },
        required: ['space_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_current_doc',
      description:
        '读取用户当前打开文档的全文（Markdown）。仅当会话附带了当前文档上下文时可用；无上下文时返回失败提示改用 read_doc。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_doc',
      description:
        '按 doc_id 或 doc_path 读取指定文档全文（Markdown）。单次最多返回 2 万字符：超长文档会截断，此时应先调 get_doc_outline 再按章节要点阅读。doc_path 形如「空间名/文档标题」或「空间名/父标题/文档标题」。',
      parameters: {
        type: 'object',
        properties: {
          doc_id: { type: 'string', description: '文档 id（与 doc_path 二选一）' },
          doc_path: { type: 'string', description: '路径「空间名/父标题/文档标题」（与 doc_id 二选一）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_kb',
      description:
        '知识库混合检索（向量 + 关键词，已按用户权限过滤）。返回命中文档片段（doc_id / 标题 / 相关度 / 摘要）。scope：current_doc=仅当前文档、current_space=当前空间、my_all=我有权限的全部、或直接给 space_id 限定某空间。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索问题或关键词' },
          scope: {
            type: 'string',
            enum: ['current_doc', 'current_space', 'my_all'],
            description: '检索范围，缺省 my_all',
          },
          space_id: { type: 'string', description: '指定空间 id（与 scope 互斥，优先级更高）' },
          limit: { type: 'number', description: '返回片段数，缺省 6，最大 10' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_web',
      description:
        '全网搜索（平台配置的搜索 API）。返回网页标题 / 摘要 / URL。知识库没有的内容（外部技术、新闻）可用；引用时注明来自网络。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索词' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_doc_outline',
      description:
        '返回文档大纲（H1/H2/H3 层级树），用于超长文档先看结构再按需 read_doc。doc_id 缺省读当前文档。',
      parameters: {
        type: 'object',
        properties: {
          doc_id: { type: 'string', description: '文档 id（可选，缺省为当前打开文档）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_recent_docs',
      description: '列出当前用户最近访问 / 阅读过的文档（标题 / 空间 / 时间）。',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '条数，缺省 10，最大 20' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_note',
      description:
        '把结论落成一篇 note 文档（Markdown）。默认写到用户个人空间「我的文档」，也可指定 space_id。结构建议：3 句摘要 + 正文 + 来源列表。source_refs 传引用的 doc_id 列表（自动生成来源链接与「基于 N 篇文档」标注）。用户说「写成 note / 存到 XX 空间」时调用。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'note 标题（简洁、概括结论）' },
          content: { type: 'string', description: 'Markdown 正文（含 3 句摘要开头）' },
          space_id: { type: 'string', description: '目标空间 id（缺省写入用户个人空间）' },
          source_refs: {
            type: 'array',
            items: { type: 'string' },
            description: '引用来源 doc_id 列表（可选）',
          },
        },
        required: ['title', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'append_to_doc',
      description:
        '在文档末尾追加一段 Markdown 内容（当前文档或指定 doc_id）。走与人工编辑相同的三路合并保存，冲突时会返回错误。需要文档编辑权限。',
      parameters: {
        type: 'object',
        properties: {
          doc_id: { type: 'string', description: '文档 id（可选，缺省追加到当前打开文档）' },
          content: { type: 'string', description: '要追加的 Markdown 内容' },
        },
        required: ['content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_clarify',
      description:
        '向用户反问以澄清关键信息（如「要总结哪个空间？」「要写进哪个空间？」）。调用后本轮结束、等待用户回答；只在信息确实不足时使用。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '要问用户的问题' },
        },
        required: ['question'],
      },
    },
  },
];

/* ------------------------------------------------------------------ */
/* 内部工具函数                                                         */
/* ------------------------------------------------------------------ */

function err(message: string): AgentToolResult {
  return { ok: false, data: { error: message }, summary: message };
}

/** 当前用户可见页面集合（权限过滤热路径，与 RAG 同源） */
function accessiblePages(userId: string): Page[] {
  return getAccessiblePages(userId);
}

function spaceById(spaceId: string): Space | undefined {
  const row = getSpaceRow(spaceId);
  return row ? mapSpace(row) : undefined;
}

/** 解析用户在空间中的角色标签（owner / admin / editor / viewer） */
function spaceRoleLabel(space: Space, userId: string, isAdmin: boolean): string {
  if (space.ownerId === userId) return 'owner';
  if (isAdmin && !space.isPersonal) return 'admin';
  if (canCreateInSpace(space, userId)) return 'editor';
  return 'viewer';
}

/** 解析 H1–H3 大纲（跳过代码块内内容） */
function parseOutline(content: string): { level: number; text: string; path: string }[] {
  const out: { level: number; text: string; path: string }[] = [];
  const stack: string[] = [];
  let inFence = false;
  for (const line of content.split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,3})\s+(.+?)\s*$/);
    if (!m) continue;
    const level = m[1]!.length;
    const text = m[2]!.replace(/#+\s*$/, '').trim();
    stack[level - 1] = text;
    stack.length = level;
    out.push({ level, text, path: stack.slice(0, level).join(' / ') });
  }
  return out;
}

/** doc_path 解析：在可见文档集合内按「空间/父标题/标题」匹配 */
function resolveDocPath(
  path: string,
  pages: Page[],
  spacesMap: Map<string, Space>
): Page | undefined {
  const parts = path.split('/').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return undefined;

  // 最后一段是标题；第一段若是空间名则消费掉
  let candidates = pages;
  if (parts.length >= 2) {
    const spaceName = parts[0]!.toLowerCase();
    const spaceHit = [...spacesMap.values()].filter((s) => s.name.toLowerCase() === spaceName);
    if (spaceHit.length) {
      const ids = new Set(spaceHit.map((s) => s.id));
      candidates = candidates.filter((p) => ids.has(p.spaceId));
      parts.shift();
    }
  }
  const title = parts.pop()!.toLowerCase();
  const byTitle = candidates.filter((p) => p.title.toLowerCase() === title);
  if (!byTitle.length) return undefined;
  if (byTitle.length === 1 || !parts.length) return byTitle[0];

  // 多个同名标题：用中间段（父标题链）逐级收窄
  let rest = [...parts];
  let group = byTitle;
  while (rest.length && group.length > 1) {
    const parentTitle = rest.pop()!.toLowerCase();
    const parentIds = new Set(
      group.filter((p) => (pages.find((x) => x.id === p.parentId)?.title.toLowerCase() === parentTitle)).map((p) => p.parentId)
    );
    const narrowed = group.filter((p) => parentIds.has(p.parentId));
    if (!narrowed.length) break;
    group = narrowed;
  }
  return group[0];
}

function pageRef(p: Page) {
  return { doc_id: p.id, space_id: p.spaceId, title: p.title, updated_at: p.updatedAt };
}

/* ------------------------------------------------------------------ */
/* 工具执行入口                                                         */
/* ------------------------------------------------------------------ */

export async function executeTool(
  userId: string,
  ctx: AgentToolContext,
  name: string,
  args: Record<string, unknown>
): Promise<AgentToolResult> {
  const isAdmin = db
    .prepare('SELECT 1 FROM users WHERE id = ? AND role = ?')
    .get(userId, '平台管理员')
    ? true
    : false;

  try {
    switch (name as AgentToolName) {
      case 'list_spaces':
        return listSpaces(userId, isAdmin);
      case 'list_docs':
        return listDocs(userId, String(args.space_id ?? ''), args.parent_id ? String(args.parent_id) : undefined);
      case 'read_current_doc':
        return readCurrentDoc(userId, ctx);
      case 'read_doc':
        return readDoc(userId, args.doc_id ? String(args.doc_id) : undefined, args.doc_path ? String(args.doc_path) : undefined);
      case 'search_kb':
        return await searchKb(userId, ctx, {
          query: String(args.query ?? ''),
          scope: args.scope ? String(args.scope) : undefined,
          spaceId: args.space_id ? String(args.space_id) : undefined,
          limit: args.limit ? Number(args.limit) : undefined,
        });
      case 'search_web':
        return await searchWeb(String(args.query ?? ''));
      case 'get_doc_outline':
        return getDocOutline(userId, ctx, args.doc_id ? String(args.doc_id) : undefined);
      case 'list_recent_docs':
        return listRecentDocs(userId, args.limit ? Number(args.limit) : undefined);
      case 'write_note':
        return await writeNote(userId, {
          title: String(args.title ?? ''),
          content: String(args.content ?? ''),
          spaceId: args.space_id ? String(args.space_id) : undefined,
          sourceRefs: Array.isArray(args.source_refs) ? args.source_refs.map(String) : [],
        });
      case 'append_to_doc':
        return appendToDoc(userId, ctx, args.doc_id ? String(args.doc_id) : undefined, String(args.content ?? ''));
      case 'ask_clarify':
        return {
          ok: true,
          needClarify: true,
          clarifyQuestion: String(args.question ?? '请补充更多信息'),
          data: { asked: String(args.question ?? '') },
          summary: `反问用户：${String(args.question ?? '')}`,
        };
      default:
        return err(`未知工具：${name}`);
    }
  } catch (e) {
    return err(e instanceof Error ? e.message : '工具执行失败');
  }
}

function listSpaces(userId: string, isAdmin: boolean): AgentToolResult {
  const rows = db.prepare('SELECT * FROM spaces ORDER BY updated_at DESC').all() as Parameters<typeof mapSpace>[0][];
  const spaces = rows
    .map(mapSpace)
    .filter((s) => canViewSpace(s, userId))
    .slice(0, LIST_LIMIT_MAX)
    .map((s) => ({
      id: s.id,
      name: s.name,
      role: spaceRoleLabel(s, userId, isAdmin),
      is_personal: Boolean(s.isPersonal),
      updated_at: s.updatedAt,
    }));
  return {
    ok: true,
    data: { spaces, total: spaces.length },
    summary: `可访问 ${spaces.length} 个空间`,
  };
}

function listDocs(userId: string, spaceId: string, parentId?: string): AgentToolResult {
  const space = spaceById(spaceId);
  if (!space) return err('空间不存在');
  if (!canViewSpace(space, userId)) return err('无权访问该空间');

  const pages = accessiblePages(userId).filter(
    (p) => p.spaceId === spaceId && (parentId ? p.parentId === parentId : !p.parentId)
  );
  const docs = pages.slice(0, LIST_LIMIT_MAX).map((p) => ({
    ...pageRef(p),
    type: p.editorMode === 'markdown' ? 'markdown' : 'rich',
    collab: p.collabMode === 'normal' ? 'normal' : 'collab',
    ai_generated: p.content.startsWith('> 🤖'),
  }));
  return {
    ok: true,
    data: { space: { id: space.id, name: space.name }, docs, total: pages.length, truncated: pages.length > docs.length },
    summary: `《${space.name}》下 ${pages.length} 篇文档`,
  };
}

function readCurrentDoc(userId: string, ctx: AgentToolContext): AgentToolResult {
  if (!ctx.currentDocId) {
    return err('本次会话没有附带当前文档上下文；请改用 read_doc 指定文档');
  }
  return readDoc(userId, ctx.currentDocId, undefined);
}

function loadVisiblePage(userId: string, pageId: string): { page?: Page; error?: string } {
  const pages = accessiblePages(userId);
  const hit = pages.find((p) => p.id === pageId);
  if (!hit) return { error: '文档不存在或无权访问' };
  return { page: hit };
}

function readDoc(userId: string, docId?: string, docPath?: string): AgentToolResult {
  if (!docId && !docPath) return err('read_doc 需要 doc_id 或 doc_path');
  const pages = accessiblePages(userId);
  let page: Page | undefined;
  if (docId) {
    page = pages.find((p) => p.id === docId);
    if (!page) return err('文档不存在或无权访问');
  } else {
    const spacesMap = new Map<string, Space>();
    const rows = db.prepare('SELECT * FROM spaces').all() as Parameters<typeof mapSpace>[0][];
    for (const row of rows) spacesMap.set(row.id, mapSpace(row));
    page = resolveDocPath(docPath!, pages, spacesMap);
    if (!page) return err('按路径未找到文档或无权访问');
  }

  const content = page.content ?? '';
  const truncated = content.length > READ_DOC_MAX_CHARS;
  const body = truncated ? `${content.slice(0, READ_DOC_MAX_CHARS)}\n…(已截断)` : content;
  return {
    ok: true,
    data: {
      doc_id: page.id,
      title: page.title,
      space_id: page.spaceId,
      total_chars: content.length,
      truncated,
      hint: truncated ? '内容已截断：可调 get_doc_outline 查看结构后按章节 read_doc 关键部分' : undefined,
      content: body,
    },
    summary: `已读取：${page.title}（${content.length} 字${truncated ? '，已截断' : ''}）`,
  };
}

async function searchKb(
  userId: string,
  ctx: AgentToolContext,
  opts: { query: string; scope?: string; spaceId?: string; limit?: number }
): Promise<AgentToolResult> {
  if (!opts.query.trim()) return err('search_kb 缺少 query');

  let scope: 'global' | 'document' | 'space' = 'global';
  let pageId: string | undefined;
  let spaceId: string | undefined;

  if (opts.spaceId) {
    scope = 'space';
    spaceId = opts.spaceId;
  } else if (opts.scope === 'current_doc') {
    if (!ctx.currentDocId) return err('当前会话没有附带当前文档上下文');
    scope = 'document';
    pageId = ctx.currentDocId;
  } else if (opts.scope === 'current_space') {
    if (!ctx.currentSpaceId) return err('当前会话没有附带空间上下文');
    scope = 'space';
    spaceId = ctx.currentSpaceId;
  }

  const limit = Math.min(10, Math.max(1, opts.limit ?? 6));
  const result = await retrieveForQuestion(userId, opts.query, { scope, pageId, spaceId });
  const hits: KbHit[] = result.citations.slice(0, limit).map((c) => ({
    pageId: c.pageId,
    spaceId: c.spaceId,
    title: c.title,
    heading: c.heading,
    score: c.score,
    excerpt: c.excerpt,
  }));
  if (!hits.length) {
    return {
      ok: true,
      data: { hits: [], note: '知识库中没有找到相关内容' },
      summary: `检索「${opts.query.slice(0, 24)}」：无命中`,
      kbHits: [],
    };
  }
  return {
    ok: true,
    data: { hits, mode: result.mode },
    summary: `检索「${opts.query.slice(0, 24)}」：命中 ${hits.length} 篇`,
    kbHits: hits,
  };
}

async function searchWeb(query: string): Promise<AgentToolResult> {
  if (!query.trim()) return err('search_web 缺少 query');
  let hits: WebSearchHit[];
  try {
    hits = await webSearch(query);
  } catch (e) {
    return err(e instanceof Error ? e.message : '全网搜索失败');
  }
  return {
    ok: true,
    data: { hits },
    summary: `全网搜索「${query.slice(0, 24)}」：${hits.length} 条结果`,
    webHits: hits,
  };
}

function getDocOutline(userId: string, ctx: AgentToolContext, docId?: string): AgentToolResult {
  const targetId = docId ?? ctx.currentDocId;
  if (!targetId) return err('get_doc_outline 需要 doc_id（或会话附带当前文档）');
  const { page, error } = loadVisiblePage(userId, targetId);
  if (!page) return err(error ?? '文档不存在或无权访问');
  const outline = parseOutline(page.content ?? '');
  return {
    ok: true,
    data: { doc_id: page.id, title: page.title, total_chars: page.content.length, outline },
    summary: `大纲：${page.title}（${outline.length} 个标题）`,
  };
}

function listRecentDocs(userId: string, limit?: number): AgentToolResult {
  const n = Math.min(20, Math.max(1, limit ?? RECENT_LIMIT_DEFAULT));
  const rows = db
    .prepare(
      `SELECT page_id, MAX(viewed_at) AS viewed_at
       FROM page_views WHERE user_id = ?
       GROUP BY page_id ORDER BY viewed_at DESC LIMIT ?`
    )
    .all(userId, n * 2) as { page_id: string; viewed_at: string }[];

  const ctx = buildAccessContext({ id: userId });
  const docs: Record<string, unknown>[] = [];
  for (const row of rows) {
    const dbRow = db
      .prepare(
        `SELECT id, space_id, parent_id, title, substr(content,1,64) AS content, visibility,
                editor_id, view_count, updated_at, editor_mode, published
         FROM pages WHERE id = ?`
      )
      .get(row.page_id) as Parameters<typeof mapPageForList>[0] | undefined;
    if (!dbRow) continue;
    const space = ctx.spaceMap.get(dbRow.space_id);
    if (!space) continue;
    const page = mapPageForList(dbRow, ctx);
    if (!canViewPageInContext(page, space, ctx)) continue;
    docs.push({ ...pageRef(page), space_name: space.name, viewed_at: row.viewed_at });
    if (docs.length >= n) break;
  }
  return {
    ok: true,
    data: { docs },
    summary: `最近访问 ${docs.length} 篇文档`,
  };
}

async function writeNote(
  userId: string,
  opts: { title: string; content: string; spaceId?: string; sourceRefs: string[] }
): Promise<AgentToolResult> {
  if (!opts.title.trim()) return err('write_note 缺少 title');
  if (!opts.content.trim()) return err('write_note 缺少 content');

  // 目标空间：指定空间 > 个人空间「我的文档」（缺省不写共享空间，避免误写）
  let target: Space | undefined;
  if (opts.spaceId) {
    target = spaceById(opts.spaceId);
    if (!target) return err('目标空间不存在');
  }
  if (!target) {
    const userRow = db.prepare('SELECT name FROM users WHERE id = ?').get(userId) as
      | { name?: string | null }
      | undefined;
    const personalId = ensurePersonalSpace(userId, userRow?.name ?? '我的文档');
    target = spaceById(personalId);
    if (!target) return err('个人空间初始化失败');
  }
  if (!canCreateInSpace(target, userId)) return err(`无权在空间「${target.name}」创建文档`);

  // 来源引用：只保留用户可见的 doc_id，附标题链接
  const pages = accessiblePages(userId);
  const sources = opts.sourceRefs
    .map((id) => pages.find((p) => p.id === id))
    .filter((p): p is Page => Boolean(p));

  const now = new Date();
  const header = `> 🤖 由 AI Agent 生成于 ${now.toISOString().slice(0, 16).replace('T', ' ')}，基于 ${sources.length} 篇文档\n`;
  const sourceList = sources.length
    ? `\n\n## 来源\n\n${sources.map((p, i) => `${i + 1}. [${p.title}](/space/${p.spaceId}/page/${p.id})`).join('\n')}\n`
    : '';

  const content = normalizeMarkdownContent(`${header}\n${opts.content.trim()}${sourceList}`);

  // 与网页端建页同语义：配额 → insert published=0 → 发布 → 索引 → 广播目录刷新
  try {
    assertSpaceQuota(target.id, {
      pages: 1,
      bytes: Buffer.byteLength(content, 'utf8'),
    });
  } catch (e) {
    return err(e instanceof Error ? e.message : '空间配额不足，无法创建 note');
  }

  const id = `page-${nanoid(8)}`;
  const today = now.toISOString().slice(0, 10);
  db.prepare(
    `INSERT INTO pages (id, space_id, parent_id, title, content, visibility, editor_id, view_count, updated_at, editor_mode, published, collab_mode)
     VALUES (?, ?, NULL, ?, ?, ?, ?, 0, ?, 'rich', 0, 'collab')`
  ).run(id, target.id, opts.title.trim().slice(0, 200), content, target.isPersonal ? 'private' : 'public', userId, today);
  setPublished(id, true);
  indexPageAsync(id, opts.title.trim().slice(0, 200), content);
  broadcastCatalogChange(target.id, null);

  return {
    ok: true,
    data: { doc_id: id, space_id: target.id, space_name: target.name, title: opts.title.trim() },
    summary: `已创建 note：${opts.title.trim()} → ${target.name}`,
    noteRef: { pageId: id, spaceId: target.id, spaceName: target.name, title: opts.title.trim() },
  };
}

async function appendToDoc(
  userId: string,
  ctx: AgentToolContext,
  docId: string | undefined,
  content: string
): Promise<AgentToolResult> {
  if (!content.trim()) return err('append_to_doc 缺少 content');
  const targetId = docId ?? ctx.currentDocId;
  if (!targetId) return err('append_to_doc 需要 doc_id（或会话附带当前文档）');

  const { page, error } = loadVisiblePage(userId, targetId);
  if (!page) return err(error ?? '文档不存在或无权访问');
  const space = spaceById(page.spaceId);
  if (!space) return err('空间不存在');
  if (!canEditPage(page, space, userId)) return err('无权编辑该文档');

  const baseRevNo = getLatestRevNo(page.id);
  const draftContent = normalizeMarkdownContent(`${page.content}\n\n${content.trim()}\n`);
  const result = await savePageWithMerge({
    pageId: page.id,
    userId,
    baseRevNo,
    draftContent,
  });

  if (result.code === 409) {
    return err(`追加遇到并发冲突（他人正在编辑）：${result.msg}；可稍后重试`);
  }

  indexPageAsync(page.id, page.title, draftContent);
  return {
    ok: true,
    data: { doc_id: page.id, title: page.title, new_rev_no: result.newRevNo, appended_chars: content.trim().length },
    summary: `已追加 ${content.trim().length} 字到《${page.title}》`,
  };
}
