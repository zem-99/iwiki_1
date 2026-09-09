/**
 * 搜索高亮工具（前端）—— 把 snippet 按"命中的关键词"切成片段，
 * 供模板用 <mark> 渲染（**不拼 HTML 字符串**，杜绝 XSS）。
 *
 * 另含 tokenizeQuery：与后端 services/search/search-index.ts 的 tokenize()
 * 语义一致的轻量副本（英文词元 + 中文连续段，去重小写）。两侧各自实现、
 * 注释互指——避免跨包共享代码引入构建依赖；若后端切词规则变化，同步这里。
 */

/** 片段：hit=true 的段用 <mark> 包裹 */
export type SnippetSeg = { text: string; hit: boolean };

/** 正则元字符转义（关键词来自用户输入，必须转义后再拼交替表达式） */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把 snippet 按关键词切成片段序列（原文顺序）。
 *
 * @param snippet  后端返回的上下文片段
 * @param keywords 切词后的关键词列表（tokenizeQuery 的产物）
 * @returns 片段数组；空 snippet 返回 []；无关键词时整体视为未命中
 *
 * @example
 * splitSnippet('本文讲api网关', ['api', '网关'])
 * // → [{text:'本文讲',hit:false},{text:'api',hit:true},{text:'网关',hit:true}]
 */
export function splitSnippet(snippet: string, keywords: string[]): SnippetSeg[] {
  const kws = keywords.filter((k) => k.length > 0);
  if (!snippet) return [];
  if (kws.length === 0) return [{ text: snippet, hit: false }];

  const re = new RegExp(kws.map(escapeRegExp).join('|'), 'gi');
  const segs: SnippetSeg[] = [];
  let last = 0;

  for (const m of snippet.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) segs.push({ text: snippet.slice(last, idx), hit: false });
    segs.push({ text: m[0], hit: true });
    last = idx + m[0].length;
  }
  if (last < snippet.length) segs.push({ text: snippet.slice(last), hit: false });
  return segs;
}

/**
 * 查询切词（与后端 tokenize 同语义）：
 * 英文/数字/连字符 → 词元；连续汉字 → 整体；其余是分隔符；小写去重。
 *
 * @example tokenizeQuery('部署 nginx 网关') → ['部署', 'nginx', '网关']
 */
export function tokenizeQuery(q: string): string[] {
  const parts = q.toLowerCase().match(/[\w-]+|[\u4e00-\u9fff]+/gu) ?? [];
  return [...new Set(parts)];
}
