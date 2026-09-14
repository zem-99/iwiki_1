/** 演示数据初始化（本地演示用）：管理员用户 + 演示空间 + 3 篇含关键词文档。
 *
 * 幂等：空间按名称复用、文档按「空间 + 标题」判重，重复执行不会造出第二份数据。
 * DB 路径与 API 一致（IWIKI_DATA_DIR 或模块相对的 apps/iwiki-api/data），
 * 因此从仓库根跑 `npx tsx apps/iwiki-api/setup-demo.ts` 也不会写到别处。 */
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const dataDir = process.env.IWIKI_DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), 'data');
const db = new Database(join(dataDir, 'iwiki.db'));
db.pragma('journal_mode = WAL');

const ADMIN_ID = 'user-oauth-561';
db.prepare(
  'INSERT OR IGNORE INTO users (id, name, role, oauth_id, email, avatar_url) VALUES (?, ?, ?, ?, ?, ?)'
).run(ADMIN_ID, '演示管理员', '管理员', '561', '', '');

// 平台管理员登记（表结构仅 oauth_id）
db.prepare('INSERT OR IGNORE INTO platform_admins (oauth_id) VALUES (?)').run('561');

// spaces.team_id 外键指向内部占位团队
const DEFAULT_TEAM_ID = 'team-default';
db.prepare('INSERT OR IGNORE INTO teams (id, name, description) VALUES (?, ?, ?)').run(
  DEFAULT_TEAM_ID,
  '',
  ''
);

const SPACE_NAME = '搜索演示空间';
const now = new Date().toISOString();

// 空间按名称复用（幂等关键之一：原来每次都随机生成新 spaceId 并裸 INSERT）
const existingSpace = db.prepare('SELECT id FROM spaces WHERE name = ? LIMIT 1').get(SPACE_NAME) as
  | { id: string }
  | undefined;
const spaceId = existingSpace?.id ?? `s-${randomUUID().slice(0, 8)}`;
if (existingSpace) {
  console.log(`REUSE: 空间「${SPACE_NAME}」已存在 (${spaceId})`);
} else {
  db.prepare(
    'INSERT INTO spaces (id, team_id, name, description, visibility, owner_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(
    spaceId,
    DEFAULT_TEAM_ID,
    SPACE_NAME,
    '题目3 搜索/AC自动机/高亮 演示数据',
    'public',
    ADMIN_ID,
    now
  );
}

const pages: { title: string; content: string }[] = [
  {
    title: '网关设计规范',
    content: [
      '# 网关设计规范',
      '',
      '本文描述 API 网关的超时与重试策略。',
      '',
      '## 超时配置',
      '',
      '😀 状态码 504 表示网关超时，网关会自动重试三次。',
      '',
      '参考：nginx timeout 配置，默认 30 秒。',
    ].join('\n'),
  },
  {
    title: '数据库选型指南',
    content: [
      '# 数据库选型指南',
      '',
      '关系型数据库与文档数据库的取舍。',
      '',
      '- **网关日志**建议写入时序数据库',
      '- 数据库索引失效是常见性能问题',
      '- 连接池大小与数据库超时需要联动配置',
    ].join('\n'),
  },
  {
    title: '部署运维手册',
    content: [
      '# 部署运维手册',
      '',
      '部署 nginx 时注意网关与后端服务的超时对齐。',
      '',
      '```yaml',
      'gateway:',
      '  timeout: 30s',
      '```',
      '',
      '上线前检查数据库迁移与缓存预热。',
    ].join('\n'),
  },
];

const insPage = db.prepare(
  'INSERT INTO pages (id, space_id, parent_id, title, content, visibility, editor_id, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)'
);
// 文档按「空间 + 标题」判重（幂等关键之二：原来每次都随机生成新 pageId 并裸 INSERT）
const findPage = db.prepare('SELECT id FROM pages WHERE space_id = ? AND title = ? LIMIT 1');

let created = 0;
let skipped = 0;
for (const p of pages) {
  if (findPage.get(spaceId, p.title)) {
    skipped++;
    continue;
  }
  insPage.run(`p-${randomUUID().slice(0, 8)}`, spaceId, p.title, p.content, 'public', ADMIN_ID, now);
  created++;
}

console.log(
  `OK: admin=${ADMIN_ID}, space=${spaceId}, 新建文档=${created}, 已存在跳过=${skipped}`
);
