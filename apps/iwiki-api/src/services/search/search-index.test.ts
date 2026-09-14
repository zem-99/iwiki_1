/** SearchEngine 单元测试：切词 / AND 语义 / 打分 / matches 配额 / 缓存行为。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SearchEngine, tokenize } from './search-index.js';
import type { PageCore } from './search-index.js';

test('tokenize：中英混排按语言边界切开', () => {
  assert.deepEqual(tokenize('部署 nginx 网关'), ['部署', 'nginx', '网关']);
  assert.deepEqual(tokenize('API网关'), ['api', '网关']); // 紧贴也能切
  assert.deepEqual(tokenize('deploy the gateway'), ['deploy', 'the', 'gateway']);
});

test('tokenize：去重 + 大小写折叠', () => {
  assert.deepEqual(tokenize('网关 网关 Nginx nginx'), ['网关', 'nginx']);
});

test('tokenize：纯符号/空串返回空数组', () => {
  assert.deepEqual(tokenize('!!!'), []);
  assert.deepEqual(tokenize('   '), []);
  assert.deepEqual(tokenize(''), []);
});

/** 测试工厂：建一个引擎，正文由内存 map 提供 */
function makeEngine(pages: Record<string, string>) {
  const engine = new SearchEngine();
  engine.setTextLoader((id) =>
    id in pages ? { content: pages[id]!, updatedAt: 't0' } : null
  );
  return engine;
}

const meta = (id: string, title: string, extra?: Partial<PageCore>): PageCore => ({
  id,
  title,
  updatedAt: 't0',
  ...extra,
});

test('AND 语义：缺任一词的文档被过滤', () => {
  const engine = makeEngine({
    a: '本文讲网关配置',
    b: 'nginx 反向代理大全',
  });
  assert.deepEqual(engine.search('网关 nginx', [meta('a', '网关'), meta('b', 'nginx')]), []);
});

test('AND 语义：两词分布在不同位置（标题+正文）也算命中', () => {
  const engine = makeEngine({ a: '涵盖超时重试策略' });
  assert.equal(engine.search('网关 超时', [meta('a', '网关设计')]).length, 1);
});

test('打分：标题全等 > 标题含词 > 仅正文命中', () => {
  // contentOnly 单独用单关键词查询验证（两词查询会被 AND 淘汰）
  const engine = makeEngine({
    exact: '占位正文',
    partial: '占位正文',
    contentOnly: '这里只提网关二字',
  });
  const hits = engine.search('网关 设计', [
    meta('partial', '网关设计草案'),
    meta('exact', '网关设计'),
  ]);
  // exact: 全等 1000 + 双词标题 1000 → 2000；partial: 1000
  assert.equal(hits[0]!.pageId, 'exact');
  assert.ok(hits[0]!.score >= 2000);
  assert.equal(hits[1]!.pageId, 'partial');
  assert.ok(hits[1]!.score < hits[0]!.score);

  const single = engine.search('网关', [meta('contentOnly', '随笔')]);
  assert.equal(single[0]!.pageId, 'contentOnly');
  assert.ok(single[0]!.score > 0);
  assert.ok(single[0]!.score < 500);
});

test('matches：行号与片段正确（1-based）', () => {
  const engine = makeEngine({ doc: '第一行\n第二行提到网关\n第三行' });
  const hits = engine.search('网关', [meta('doc', '文档')]);
  assert.equal(hits[0]!.matches[0]!.line, 2);
  assert.ok(hits[0]!.matches[0]!.snippet.includes('网关'));
});

test('matches：多关键词配额分配（每词优先保留样本，总数不超上限）', () => {
  // 轮转配额：网关 3 + 超时 1（回填）+ 网关 1 = 5 条，稀有词不被刷掉
  const engine = makeEngine({
    doc: ['网关配置', '网关配置', '网关配置', '网关配置', '网关配置', '网关超时也常见'].join('\n'),
  });
  const hits = engine.search('网关 超时', [meta('doc', '文档')]);
  const ms = hits[0]!.matches;
  assert.equal(ms.length, 5);
  const kwCount = (kw: string) => ms.filter((m) => m.keyword === kw).length;
  assert.equal(kwCount('网关'), 4);
  assert.equal(kwCount('超时'), 1);
  assert.equal(hits[0]!.matchCount, 7);
  // 轮转配额决定「取哪些」，但输出必须按文档位置（行号）升序，否则结果列表顺序是乱的
  const lines = ms.map((m) => m.line);
  assert.deepEqual(lines, [...lines].sort((a, b) => a - b));
});

test('标题独中：正文为空也能命中，matches 为空', () => {
  const engine = makeEngine({ a: '' });
  const hits = engine.search('网关', [meta('a', '网关设计')]);
  assert.equal(hits.length, 1);
  assert.ok(hits[0]!.score > 0);
  assert.deepEqual(hits[0]!.matches, []);
});

test('空查询 / 纯符号查询返回空', () => {
  const engine = makeEngine({ a: '网关' });
  assert.deepEqual(engine.search('', [meta('a', '网关')]), []);
  assert.deepEqual(engine.search('!!!', [meta('a', '网关')]), []);
});

test('updatedAt 变化：缓存正文过期后经 loader 重建', () => {
  const sources = new Map([['a', { content: '旧内容提到苹果', updatedAt: 'v1' }]]);
  const engine = new SearchEngine();
  engine.setTextLoader((id) => sources.get(id) ?? null);

  assert.equal(engine.search('苹果', [meta('a', 'x', { updatedAt: 'v1' })]).length, 1);
  sources.set('a', { content: '新内容提到香蕉', updatedAt: 'v2' });
  assert.equal(engine.search('苹果', [meta('a', 'x', { updatedAt: 'v2' })]).length, 0);
  assert.equal(engine.search('香蕉', [meta('a', 'x', { updatedAt: 'v2' })]).length, 1);
});

test('upsertText / invalidate：保存与删除钩子直接维护缓存', () => {
  const engine = makeEngine({}); // loader 永远 null
  engine.upsertText({ id: 'a', title: 'x', updatedAt: 'v1', content: '热更新内容网关' });
  assert.equal(engine.search('网关', [meta('a', 'x', { updatedAt: 'v1' })]).length, 1);

  engine.invalidate('a');
  assert.equal(engine.search('网关', [meta('a', 'x', { updatedAt: 'v1' })]).length, 0);
});

test('LRU 淘汰：超容量时逐出最久未使用条目', () => {
  const engine = new SearchEngine({ maxEntries: 2 });
  engine.setTextLoader((id) => ({ content: `内容-${id}`, updatedAt: 't0' }));
  engine.search('内容', [meta('a', 'A'), meta('b', 'B')]);
  engine.search('内容', [meta('a', 'A')]); // 触碰 a → b 最久未用
  engine.search('内容', [meta('c', 'C')]); // 装入 c → 逐出 b
  const s = engine.stats();
  assert.equal(s.entries, 2);
  assert.equal(s.has('b'), false);
  assert.equal(s.has('a'), true);
  assert.equal(s.has('c'), true);
});

test('字节预算：超长正文计入统计（预算接口为后续演进预留）', () => {
  const engine = new SearchEngine();
  engine.setTextLoader(() => ({ content: 'x'.repeat(1000), updatedAt: 't0' }));
  engine.search('x', [meta('big', '大文档')]);
  assert.ok(engine.stats().bytes >= 2000);
});

test('snippet 保留原文大小写：英文与标识符不被小写化', () => {
  const engine = makeEngine({
    doc: 'The Gateway uses RetryPolicy=ExponentialBackoff for HTTP 504 errors.',
  });
  const hits = engine.search('gateway', [meta('doc', '运维手册')]);
  assert.equal(hits.length, 1);
  const snip = hits[0]!.matches[0]!.snippet;
  assert.ok(snip.includes('Gateway'), '应保留 Gateway 的原始大小写');
  assert.ok(snip.includes('RetryPolicy=ExponentialBackoff'));
  assert.ok(!snip.includes('gateway uses'));
});

test('大小写不敏感仍然成立：小写查询命中混排正文并保留各自大小写', () => {
  const engine = makeEngine({ a: '使用 Nginx 与 API 网关，Nginx 超时重试。' });
  const hits = engine.search('nginx api', [meta('a', '网关设计')]);
  assert.equal(hits.length, 1);
  const snip = hits[0]!.matches[0]!.snippet;
  assert.ok(snip.includes('Nginx'));
  assert.ok(snip.includes('API'));
});
