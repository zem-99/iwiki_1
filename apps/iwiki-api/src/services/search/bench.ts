/** AC 搜索管线性能基准（手动脚本）：npx tsx src/services/search/bench.ts [码点数]
 * 验收：默认 100 万码点 × 20 关键词，单次扫描 < 50ms。 */

import { performance } from 'node:perf_hooks';
import { AhoCorasick } from './ac-automaton.js';
import { buildLineIndex } from './text-locate.js';
import { SearchEngine } from './search-index.js';

const TARGET_CP = Number(process.argv[2] ?? 1_000_000);

// 基础句约 47 码点，中英混排，天然含多个高频关键词
const UNIT =
  '网关连接数据库超时后自动重试。The gateway connects to the database and retries automatically. ';

// 前 10 个在文内高频命中（压报告热路径），后 10 个零命中（压失配回退路径）
const KEYWORDS = [
  '网关', '数据库', '超时', '重试', '连接',
  'gateway', 'database', 'retry', 'connects', 'automatically',
  '分布式', '缓存淘汰', '一致性哈希', '蓝绿发布', '影子库',
  'kubernetes', 'observability', 'backpressure', 'sharding', 'circuitbreaker',
];

let text = '';
while (text.length < TARGET_CP) text += UNIT;
console.log(`文本: ${text.length.toLocaleString()} UTF-16 单元 / ${[...text].length.toLocaleString()} 码点`);

const t0 = performance.now();
const ac = AhoCorasick.build(KEYWORDS);
console.log(`\nAC build（20 patterns）      : ${(performance.now() - t0).toFixed(2)} ms`);

const scanOnce = () => {
  const s = performance.now();
  const hits = ac.search(text);
  return { ms: performance.now() - s, hits: hits.length };
};

scanOnce(); // 预热
const runs: number[] = [];
let hitCount = 0;
for (let i = 0; i < 5; i++) {
  const r = scanOnce();
  runs.push(r.ms);
  hitCount = r.hits;
}
runs.sort((a, b) => a - b);
const median = runs[Math.floor(runs.length / 2)]!;
console.log(`AC search ×5（中位）         : ${median.toFixed(2)} ms  （命中 ${hitCount.toLocaleString()} 处）`);

const t1 = performance.now();
const idx = buildLineIndex(text.toLowerCase());
console.log(`buildLineIndex               : ${(performance.now() - t1).toFixed(2)} ms（${idx.lineStartsCp.length.toLocaleString()} 行）`);

const engine = new SearchEngine();
engine.setTextLoader(() => ({ content: text, updatedAt: 'v1' }));
const candidates = [{ id: 'bench-doc', title: '基准文档', updatedAt: 'v1' }];
const coldStart = performance.now();
engine.search('网关 数据库', candidates);
const coldMs = performance.now() - coldStart;
const warmStart = performance.now();
engine.search('网关 数据库', candidates);
console.log(`Engine 冷调用（含装载正文）   : ${coldMs.toFixed(2)} ms`);
console.log(`Engine 热调用（缓存命中）     : ${(performance.now() - warmStart).toFixed(2)} ms`);

const pass = median < 50;
console.log(`\n验收（单次扫描 < 50ms）      : ${pass ? '✅ PASS' : '❌ FAIL'}`);
process.exitCode = pass ? 0 : 1;
