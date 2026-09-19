import express from 'express';
import cors from 'cors';
import { existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { loadEnvFile } from './config/load-env.js';
import { initSchema } from './db/init.js';
import { ensureNotificationsTable } from './db/notifications-init.js';
import { seedDatabase } from './db/seed.js';
import { ensureBootstrapAdmins } from './services/platform-admin.js';
import { ensureDefaultTeam } from './services/default-team.js';
import authRoutes from './routes/auth.js';
import spacesRoutes from './routes/spaces.js';
import teamsRoutes from './routes/teams.js';
import pagesRoutes from './routes/pages.js';
import draftsRoutes from './routes/drafts.js';
import permissionsRoutes from './routes/permissions.js';
import postsRoutes from './routes/posts.js';
import aiRoutes from './routes/ai.js';
import { mcpHttpRouter } from './mcp/http.js';
import bootstrapRoutes from './routes/bootstrap.js';
import adminRoutes from './routes/admin.js';
import wikiCollabRoutes from './routes/wiki-collab.js';
import tokensRoutes from './routes/tokens.js';
import codeWikiRoutes from './routes/code-wiki.js';
import uploadsRoutes from './routes/uploads.js';
import notificationsRoutes from './routes/notifications.js';
import commentsRoutes from './routes/comments.js';
import glossaryRoutes from './routes/glossary.js';
import { oauthConfig } from './config/oauth.js';
import { runCollabMaintenance } from './services/collab/maintenance.js';
import { countStaleChunks } from './services/rag-index.js';
import { isRagVectorConfigured } from './services/rag-settings.js';
import { migrateLegacySecrets } from './services/secret-migration.js';
import { ensureCodeWikiSpace } from './services/code-wiki-space.js';
import { backfillCodeWikiSubSpaces } from './services/code-wiki.js';
import { startCodeWikiWorker } from './services/code-wiki-queue.js';
import { getUploadDir } from './services/upload-store.js';
import { apiConcurrencyMiddleware, getApiConcurrencyStatus } from './services/api-concurrency.js';
import { getMailQueueStatus } from './services/mailer.js';
import { getMentionMailQueueStatus } from './services/comment-mentions.js';
import { getRagIndexQueueStatus } from './services/rag-index.js';
import { auditMiddleware } from './middleware/audit.js';
import { WebSocketServerManager } from './websocket-server-new.js';
import { setupCollabServer } from './collab/yjs-server.js';

// 确保 .env 已加载（oauth 也会加载；此处再调一次保证 PORT 等生效）
loadEnvFile();

const PORT = Number(process.env.PORT) || 3001;
const __dirname = dirname(fileURLToPath(import.meta.url));
const isProduction = process.env.NODE_ENV === 'production';
const staticDir = process.env.STATIC_DIR
  ? resolve(process.env.STATIC_DIR)
  : isProduction
    ? resolve(__dirname, '../public')
    : null;

// 初始化数据库
initSchema();
ensureNotificationsTable();
seedDatabase({
  force: process.env.FORCE_RESEED === '1',
});
ensureBootstrapAdmins();
ensureDefaultTeam();
ensureCodeWikiSpace();
backfillCodeWikiSubSpaces();
// 把 .env / 明文密钥一次性迁移为数据库 SM4 密文（幂等）
migrateLegacySecrets();
startCodeWikiWorker();

// 创建Express应用
const app = express();

// 设置CORS
const corsOrigins = process.env.CORS_ORIGIN?.split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if (corsOrigins?.length) {
  app.use(cors({ origin: corsOrigins }));
} else if (!isProduction) {
  app.use(cors({ origin: ['http://localhost:5173', 'http://127.0.0.1:5173'] }));
}

// 设置中间件
app.use(express.json({ limit: '2mb' }));

// 健康检查
app.get('/api/health', (_req, res) => {
  // 顺带暴露各队列水位：健康检查豁免并发闸门，是压力期间唯一能观测到真实排队的地方
  res.json({
    ok: true,
    service: 'iwiki-api',
    queues: {
      api: getApiConcurrencyStatus(),
      mail: getMailQueueStatus(),
      mentionMail: getMentionMailQueueStatus(),
      ragIndex: getRagIndexQueueStatus(),
    },
  });
});

// 应用API并发控制中间件
app.use('/api', apiConcurrencyMiddleware);
// 操作审计：记录所有写操作（响应结束时落库，拿到用户与状态码）
app.use('/api', auditMiddleware);

// 设置路由
app.use('/api/auth', authRoutes);
app.use('/api/spaces', spacesRoutes);
app.use('/api/teams', teamsRoutes);
app.use('/api/pages', pagesRoutes);
app.use('/api/pages', draftsRoutes);
app.use('/api/permissions', permissionsRoutes);
app.use('/api/posts', postsRoutes);
app.use('/api/ai', aiRoutes);
// MCP Server（Streamable HTTP）：自带 Bearer 鉴权（会话 token / iwk_ API Token），不依赖全局 authMiddleware
app.use('/api/mcp', mcpHttpRouter());
app.use('/api/admin', adminRoutes);
app.use('/api/wiki/page', wikiCollabRoutes);
app.use('/api/tokens', tokensRoutes);
app.use('/api/code-wiki', codeWikiRoutes);
app.use('/api/uploads', uploadsRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/glossary', glossaryRoutes);
app.use('/api', commentsRoutes);
app.use('/api/uploads/files', express.static(getUploadDir(), { fallthrough: false, maxAge: '7d' }));
app.use('/api', bootstrapRoutes);

// 静态文件服务
if (staticDir && existsSync(staticDir)) {
  app.use(express.static(staticDir, { index: false }));
  app.get(/^(?!\/api\/).*/, (_req, res, next) => {
    const indexHtml = join(staticDir, 'index.html');
    if (!existsSync(indexHtml)) {
      next();
      return;
    }
    res.sendFile(indexHtml);
  });
}

// 404处理
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// 创建HTTP服务器
const server = app.listen(PORT, () => {
  console.log(`iWiki running at http://localhost:${PORT}`);
  console.log(`Uploads: ${getUploadDir()}`);
  if (staticDir && existsSync(staticDir)) {
    console.log(`Static web: ${staticDir}`);
  }
  console.log(`OAuth appId: ${oauthConfig.appId || '(未配置)'}`);
  console.log(`OAuth redirect: ${oauthConfig.redirectUri}`);
  console.log(`OAuth 授权页: ${oauthConfig.webBaseUrl}${oauthConfig.authorizePath}`);
  console.log(`OAuth API:    ${oauthConfig.apiBaseUrl}/api/auth/connect/*`);
  
  // 启动维护任务
  runCollabMaintenance();
  setInterval(runCollabMaintenance, 60 * 60 * 1000);
  if (isRagVectorConfigured()) {
    const stale = countStaleChunks();
    if (stale > 0) {
      console.warn(
        `[rag] 检测到 ${stale} 个旧版本索引块（分块策略已升级），请在管理后台执行「重建全部索引」`
      );
    }
  }
});

// 初始化WebSocket服务器
const wsServer = new WebSocketServerManager(server);
// 实时协同编辑通道（Yjs）：/ws/collab/:pageId
setupCollabServer(server);
