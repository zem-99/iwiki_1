/** 超长文本演示种子：向演示空间追加 12 万行巨型文档（幂等，按标题跳过）。
 *
 * DB 路径与 API 一致（IWIKI_DATA_DIR 或模块相对的 apps/iwiki-api/data），
 * 从仓库根跑 `npx tsx apps/iwiki-api/seed-huge.ts` 也不会写到别处。 */
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const dataDir = process.env.IWIKI_DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), 'data');
const db = new Database(join(dataDir, 'iwiki.db'));
db.pragma('journal_mode = WAL');

const ADMIN_ID = 'user-oauth-561';
const TITLE = '超长文本加载演示（12万行）';

const existing = db.prepare('SELECT id FROM pages WHERE title = ?').get(TITLE) as { id: string } | undefined;
if (existing) {
  console.log(`SKIP: "${TITLE}" 已存在 (${existing.id})`);
  process.exit(0);
}

const space = db.prepare('SELECT id FROM spaces WHERE name = ?').get('搜索演示空间') as { id: string } | undefined;
if (!space) {
  console.log('ERROR: 演示空间不存在，先跑 setup-demo.ts');
  process.exit(1);
}

// 12 万行结构化 Markdown：每 500 行一节，含网关/数据库/超时关键词配合搜索演示
const TOTAL_LINES = 120_000;
const parts: string[] = [
  '# 超长文本加载演示',
  '',
  `> 本文档共 ${TOTAL_LINES.toLocaleString()} 行，用于演示「分块加载 + 增量渲染」的无感阅读体验。`,
  '> 快速滚动到底部：内容按 500 行/块流式出现，而非一次性渲染。',
  '',
];
for (let i = 1; i <= TOTAL_LINES; i++) {
  if (i % 500 === 1 && i > 1) {
    parts.push(`## 第 ${Math.floor(i / 500) + 1} 节`, '');
  }
  const kw = i % 7 === 0 ? '网关' : i % 11 === 0 ? '数据库' : i % 13 === 0 ? '超时' : '';
  parts.push(`L${i}: 这是第 ${i} 行的演示内容。${kw ? `本行提到${kw}。` : '系统各模块运行正常，无需人工干预。'}`);
}
const content = parts.join('\n');

const now = new Date().toISOString();
const pageId = `p-${randomUUID().slice(0, 8)}`;
db.prepare(
  'INSERT INTO pages (id, space_id, parent_id, title, content, visibility, editor_id, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)'
).run(pageId, space.id, TITLE, content, 'public', ADMIN_ID, now);

console.log(`OK: page=${pageId} chars=${content.length}`);
