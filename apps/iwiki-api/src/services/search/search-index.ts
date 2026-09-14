/** 搜索引擎编排：切词、正文 LRU 缓存、AC 扫描、AND 过滤与打分。

 * 打分：标题全等 1000 + 标题命中词 500/个 + 正文命中 5×次数（≤200）。
 * 正文由 setTextLoader 注入（服务层不依赖 db），按 updatedAt 失效。 */

import { AhoCorasick, type AcHit } from './ac-automaton.js';
import { buildLineIndex, locateLineCol, extractSnippet, type LineIndex } from './text-locate.js';

/** 候选页最小元数据；spaceId 可选透传到结果 */
export type PageCore = {
  id: string;
  title: string;
  updatedAt: string;
  spaceId?: string;
};

/** 一条命中（1-based 行列 + 命中行片段） */
export type SearchMatch = {
  keyword: string;
  line: number;
  col: number;
  snippet: string;
};

/** 一篇文档的搜索结果 */
export type SearchHit = {
  pageId: string;
  spaceId: string;
  title: string;
  score: number;
  matchCount: number; // 正文命中总次数
  matches: SearchMatch[];
  updatedAt: string; // 供结果行展示更新时间 / 空关键词浏览排序
};

/** 正文加载器：返回 null 按空正文处理（标题仍可命中） */
export type TextLoader = (pageId: string) => { content: string; updatedAt: string } | null;

export type SearchEngineOptions = {
  maxEntries?: number; // 正文缓存条数上限
  maxBytes?: number; // 正文缓存字节预算（UTF-16 约 2B/字符）
  maxPerPattern?: number; // 每词在阶段一保留的样本数
  maxPerPage?: number; // 每页 matches 总上限
};

type PageText = {
  idx: LineIndex; // 含原文，不另存文本
  updatedAt: string;
  bytes: number;
};

const DEFAULTS = {
  maxEntries: 200,
  maxBytes: 64 * 1024 * 1024,
  maxPerPattern: 3,
  maxPerPage: 5,
} as const;

/**
 * 查询切词：英文/数字/连字符为词元，连续汉字为整段（不分词），其余为分隔符；小写去重。
 * tokenize('部署 nginx 网关') → ['部署', 'nginx', '网关']
 */
export function tokenize(q: string): string[] {
  const parts = q.toLowerCase().match(/[\w-]+|[\u4e00-\u9fff]+/gu) ?? [];
  return [...new Set(parts)];
}

export class SearchEngine {
  private opts: Required<SearchEngineOptions>;
  private loader: TextLoader = () => null;
  private store = new Map<string, PageText>(); // Map 插入序即 LRU 序
  private acCache = new Map<string, AhoCorasick>(); // key = 模式串 \u0000 连接
  private static AC_CACHE_MAX = 32;

  constructor(opts: SearchEngineOptions = {}) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  /** 注入正文加载器（路由层用 db 实现，测试用内存 map） */
  setTextLoader(loader: TextLoader): void {
    this.loader = loader;
  }

  /** 执行搜索：候选为权限过滤后的页面，引擎不再做权限判断 */
  search(q: string, candidates: PageCore[]): SearchHit[] {
    const tokens = tokenize(q);
    if (tokens.length === 0) return [];

    const ac = this.getAutomaton(tokens);
    const queryLower = q.trim().toLowerCase();
    const hits: SearchHit[] = [];

    for (const page of candidates) {
      const titleLower = page.title.toLowerCase();
      const pt = this.loadPageText(page.id, page.updatedAt);
      const contentHits = ac.search(pt.idx.text);

      // 按词归组 + AND 过滤：每词至少命中标题或正文之一
      const byToken = new Map<string, AcHit[]>();
      for (const h of contentHits) {
        const list = byToken.get(h.keyword);
        if (list) list.push(h);
        else byToken.set(h.keyword, [h]);
      }
      let titleTokenHits = 0;
      let andOk = true;
      for (const tk of tokens) {
        const inTitle = titleLower.includes(tk);
        if (inTitle) titleTokenHits++;
        if (!inTitle && !byToken.has(tk)) {
          andOk = false;
          break;
        }
      }
      if (!andOk) continue;

      const totalContentHits = contentHits.length;
      const isExactTitle = titleLower === queryLower || titleLower === tokens.join('');
      const score =
        (isExactTitle ? 1000 : 0) + titleTokenHits * 500 + Math.min(200, totalContentHits * 5);

      hits.push({
        pageId: page.id,
        spaceId: page.spaceId ?? '',
        title: page.title,
        score,
        matchCount: totalContentHits,
        matches: this.selectMatches(pt.idx, byToken, tokens),
        updatedAt: page.updatedAt,
      });
    }

    hits.sort((a, b) => b.score - a.score);
    return hits;
  }

  /** 直接写入/更新正文缓存（保存钩子用） */
  upsertText(entry: { id: string; title?: string; content: string; updatedAt: string }): void {
    this.evictOnInsert();
    this.store.delete(entry.id);
    this.store.set(entry.id, {
      // 索引建在原文上：匹配的大小写折叠由 AC 内部完成（且保证码点数不变），
      // snippet 因此能原样保留 API / RetryPolicy 这类原始大小写
      idx: buildLineIndex(entry.content),
      updatedAt: entry.updatedAt,
      bytes: entry.content.length * 2,
    });
  }

  /** 从缓存移除（删除钩子用） */
  invalidate(pageId: string): void {
    this.store.delete(pageId);
  }

  /** 诊断统计 */
  stats(): { entries: number; bytes: number; has: (id: string) => boolean } {
    let bytes = 0;
    for (const t of this.store.values()) bytes += t.bytes;
    return { entries: this.store.size, bytes, has: (id) => this.store.has(id) };
  }

  /** 取自动机：缓存命中复用（LRU 触碰），否则构建并入缓存 */
  private getAutomaton(tokens: string[]): AhoCorasick {
    const key = tokens.join('\u0000');
    const cached = this.acCache.get(key);
    if (cached) {
      this.acCache.delete(key);
      this.acCache.set(key, cached);
      return cached;
    }
    const ac = AhoCorasick.build(tokens);
    if (this.acCache.size >= SearchEngine.AC_CACHE_MAX) {
      const oldest = this.acCache.keys().next().value;
      if (oldest !== undefined) this.acCache.delete(oldest);
    }
    this.acCache.set(key, ac);
    return ac;
  }

  /** 取正文：updatedAt 不符则经 loader 重建；拿不到按空正文处理且不缓存 */
  private loadPageText(pageId: string, updatedAt: string): PageText {
    const existing = this.store.get(pageId);
    if (existing && existing.updatedAt === updatedAt) {
      this.store.delete(pageId);
      this.store.set(pageId, existing);
      return existing;
    }

    const loaded = this.loader(pageId);
    if (loaded && loaded.updatedAt === updatedAt) {
      const entry: PageText = {
        idx: buildLineIndex(loaded.content), // 同上：索引建在原文上，保留大小写
        updatedAt,
        bytes: loaded.content.length * 2,
      };
      this.evictOnInsert();
      this.store.set(pageId, entry);
      return entry;
    }
    return { idx: buildLineIndex(''), updatedAt, bytes: 0 };
  }

  /** 插入前按条数+字节双预算淘汰队首（最久未用） */
  private evictOnInsert(): void {
    while (this.store.size >= this.opts.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
    let bytes = 0;
    for (const t of this.store.values()) bytes += t.bytes;
    while (bytes > this.opts.maxBytes) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      bytes -= this.store.get(oldest)!.bytes;
      this.store.delete(oldest);
    }
  }

  /** matches 选取：阶段一按词轮转各取 maxPerPattern 条保多样性，阶段二解除配额回填到 maxPerPage */
  private selectMatches(
    idx: LineIndex,
    byToken: Map<string, AcHit[]>,
    tokens: string[]
  ): SearchMatch[] {
    const pools: AcHit[][] = [];
    for (const tk of tokens) {
      const list = byToken.get(tk);
      if (list && list.length > 0) pools.push(list);
    }

    const picked: AcHit[] = [];
    const cursors = pools.map(() => 0);
    const taken = pools.map(() => 0);

    const takeRound = (respectCap: boolean): boolean => {
      let advanced = false;
      for (let p = 0; p < pools.length && picked.length < this.opts.maxPerPage; p++) {
        if (respectCap && taken[p]! >= this.opts.maxPerPattern) continue;
        const i = cursors[p]!;
        if (i < pools[p]!.length) {
          picked.push(pools[p]![i]!);
          cursors[p] = i + 1;
          taken[p] = taken[p]! + 1;
          advanced = true;
        }
      }
      return advanced;
    };

    while (picked.length < this.opts.maxPerPage && takeRound(true));
    while (picked.length < this.opts.maxPerPage && takeRound(false));

    // 按文档位置排序再输出：轮转配额决定了「取哪些」，但展示顺序应当跟行号一致
    picked.sort((a, b) => a.start - b.start);

    return picked.map((h) => {
      const { line, col } = locateLineCol(idx, h.start);
      return { keyword: h.keyword, line, col, snippet: extractSnippet(idx, [h]) };
    });
  }
}

/** 模块级单例：路由与保存/删除钩子必须共用同一实例，否则缓存失效失效 */
export const searchEngine = new SearchEngine();
