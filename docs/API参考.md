# sse-iwiki API 参考

> **产品**：sse-iwiki  
> **版本**：v3.3  
> **Base URL**：生产 `https://ssemarket.cn/iwiki-api` · 本地 `http://localhost:3001`  
> **鉴权**：除 OAuth 与健康检查外，请求头 `Authorization: Bearer <token>`（登录会话 token 或 API Token，见第 11 节）

---

## 1. 通用约定

### 1.1 响应格式

- 成功：JSON 对象
- 失败：`{ "error": "说明" }` 或 `{ "code": 4xx, "msg": "说明" }` + HTTP 状态码

| 状态码 | 含义 |
|--------|------|
| 401 | 未登录 |
| 403 | 无权限 |
| 404 | 资源不存在 |
| 400 | 参数错误 |
| 409 | 并发冲突（协同保存） |

---

## 2. 认证

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/auth/oauth/config` | OAuth 应用信息 |
| GET | `/api/auth/oauth/login-url` | 获取授权 URL |
| POST | `/api/auth/oauth/token` | code 换 sessionId |
| POST | `/api/auth/oauth/userinfo` | sessionId 换用户 + token |
| GET | `/api/auth/me` | 当前用户 |
| GET | `/api/auth/users` | 用户列表（**仅管理员**） |

---

## 3. 启动数据

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/bootstrap` | 用户、空间、页面、授权页 ID 等 |

---

## 4. 空间与页面

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/spaces` | 空间列表 |
| POST | `/api/spaces` | 创建空间 |
| GET | `/api/pages` | 可访问页面列表 |
| GET | `/api/pages/:id` | 页面详情（**正式版**） |
| POST | `/api/pages` | 新建页面 |
| PUT | `/api/pages/:id` | 直接更新正式版（兼容 / 管理） |
| DELETE | `/api/pages/:id` | 删除（创建者） |
| GET | `/api/pages/search?q=` | 全文搜索 |
| GET | `/api/pages/hot` | 热榜 |
| GET | `/api/pages/recent` | 最近阅读 |
| GET | `/api/pages/favorites` | 我的收藏（置顶优先） |
| POST | `/api/pages/:id/favorite` | 收藏文档（body：`pinned` 可选） |
| PATCH | `/api/pages/:id/favorite` | 置顶 / 取消置顶（body：`pinned`） |
| DELETE | `/api/pages/:id/favorite` | 取消收藏 |
| POST | `/api/pages/:id/view` | 记录浏览 |
| POST | `/api/pages/:id/publish-to-space` | 发布到其他空间 |

### 4.1 用户组与团队空间

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/teams` | 当前用户加入或管理的用户组；平台管理员可查看全部 |
| POST | `/api/teams` | 创建用户组，创建者自动成为 owner |
| GET | `/api/teams/:teamId` | 用户组详情 |
| PUT | `/api/teams/:teamId` | 修改名称或简介（owner/admin） |
| DELETE | `/api/teams/:teamId` | 删除无团队空间的用户组（owner） |
| GET | `/api/teams/:teamId/members` | 成员列表 |
| POST | `/api/teams/:teamId/members` | 批量添加成员，body：`userIds`、`role` |
| PUT | `/api/teams/:teamId/members/:userId` | 修改成员角色 |
| DELETE | `/api/teams/:teamId/members/:userId` | 移除非 owner 成员 |
| GET | `/api/teams/:teamId/spaces` | 该用户组的团队空间 |

创建团队空间时，`POST /api/spaces` 可额外传入：

```json
{
  "name": "软工1班资料库",
  "teamId": "team-xxx",
  "visibility": "team",
  "allowedTeams": [{ "teamId": "team-yyy", "role": "viewer" }],
  "allowedUserIds": ["user-xxx"]
}
```

用户组角色为 `owner/admin/member`；额外空间授权为 `viewer/editor`。权限以后端判断为准，前端隐藏按钮不作为安全措施。

### 4.2 文档收藏与置顶

收藏是**用户维度**的数据，与文档权限解耦：只要当前用户可见该文档就能收藏；失去可见权限后该条目不再出现在列表（记录保留，权限恢复后自动回来）。

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/pages/favorites` | 我的收藏：置顶在前，其余按收藏时间倒序；返回 `{ favorites: [{ record, page, space }] }` |
| POST | `/api/pages/:pageId/favorite` | 收藏；body `{ "pinned": true }` 可同时置顶；重复调用幂等 |
| PATCH | `/api/pages/:pageId/favorite` | 置顶开关；body `{ "pinned": true }` / `{ "pinned": false }`；未收藏时 404 |
| DELETE | `/api/pages/:pageId/favorite` | 取消收藏（幂等） |

`record` 结构：`{ pageId, spaceId, pinned, favoritedAt, pinnedAt }`。

---

## 5. 多人协作（推荐）

前缀：`/api/wiki/page`

### 5.1 获取编辑信息

```
GET /api/wiki/page/:pageId
```

**响应：**

```json
{
  "code": 0,
  "data": {
    "title": "部署指南",
    "latestRevNo": 15,
    "baseRevNo": 15,
    "content": "最新 Markdown 正文",
    "lock": {
      "locked": true,
      "lockedByMe": true,
      "expireTs": 1720000000000
    }
  }
}
```

打开编辑页时调用；同时尝试获取 5 分钟编辑锁。

### 5.2 保存（三路合并）

```
POST /api/wiki/page/:pageId/save
Content-Type: application/json

{
  "baseRevNo": 15,
  "draftContent": "# 标题\n正文...",
  "title": "可选",
  "visibility": "public",
  "allowedUserIds": []
}
```

**成功（200）：**

```json
{
  "code": 0,
  "msg": "保存成功",
  "newRevNo": 16,
  "page": { /* WikiPage */ }
}
```

**冲突（409）：**

```json
{
  "code": 409,
  "msg": "多人并发修改，请处理冲突后重新提交",
  "data": {
    "mergedDraft": "<<<<<<<\n...\n=======\n...\n>>>>>>>",
    "conflictList": [
      {
        "startLine": 3,
        "endLine": 7,
        "oursContent": ["我方段落"],
        "theirsContent": ["线上段落"]
      }
    ]
  }
}
```

### 5.3 冲突处理完成

```
POST /api/wiki/page/:pageId/resolve-conflict

{
  "finalContent": "无冲突标记的纯净正文",
  "title": "可选",
  "visibility": "public",
  "allowedUserIds": []
}
```

**响应：**

```json
{
  "code": 0,
  "msg": "冲突处理完成，保存成功",
  "newRevNo": 17,
  "page": { /* WikiPage */ }
}
```

### 5.4 恢复冲突草稿

```
GET /api/wiki/page/:pageId/draft
```

5 分钟内未处理的冲突草稿；无则 `data: null`。

> 注意：与 `GET /api/pages/:id/draft`（整篇编辑暂存）路径不同，用途不同。

---

## 6. 整篇暂存（编辑辅助）

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/pages/:id/draft` | 获取整篇暂存 |
| PUT | `/api/pages/:id/draft` | 保存整篇暂存（编辑时自动调用） |
| POST | `/api/pages/:id/draft/publish` | 旧版发布（编辑页已改用 collab save） |
| DELETE | `/api/pages/:id/draft` | 删除暂存 |

---

## 7. 权限

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/permissions/:pageId/access-requests` | 申请权限，body `{ type: "view"\|"edit", message? }` |
| GET | `/api/permissions/:pageId/access-requests/pending` | 该文档待处理申请（创建者/管理员） |
| GET | `/api/permissions/me/access-requests` | 我的申请 |
| GET | `/api/permissions/me/pending-approvals` | 待我审批（文档创建者 + 平台管理员） |
| POST | `/api/permissions/access-requests/:id/approve` | 通过（view → 授权查看；edit → 加入可编辑成员） |
| POST | `/api/permissions/access-requests/:id/reject` | 拒绝 |
| POST | `/api/permissions/access-requests/:id/remind` | 申请人发送/重发邮件提醒（5 分钟限频） |
| GET | `/api/permissions/email-action?token=` | 邮件一键审批（免登录，一次性 token，72h 有效） |
| GET | `/api/permissions/me/grants` | 我的授权 |

用户搜索（成员选择器用）：`GET /api/auth/users/search?q=`，所有登录用户可用，仅返回 `id/name/avatar_url`。

### 7.1 邮件通知（SMTP）

支持两种 `.env` 写法（可混用，优先读 SSE Market 风格）：

| 用途 | 变量 |
|------|------|
| 主发信（审批提醒等） | `SMTP_EMAIL_USERNAME` / `SMTP_EMAIL_PASSWORD` / `SMTP_ADDR`（如 `smtp.163.com:465`）/ `SMTP_HOST` |
| 通知发信（审批结果等，可选） | `SMTP_NOTICE_EMAIL_USERNAME` / `SMTP_NOTICE_EMAIL_PASSWORD` / `SMTP_NOTICE_ADDR` / `SMTP_NOTICE_HOST` |
| 通用备选 | `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` |
| 邮件内链接 | `PUBLIC_WEB_URL` / `PUBLIC_API_URL` |

未配置时相关接口返回「未配置邮件服务」，其余流程不受影响。端口 465 默认 SSL；25/587 自动启用 STARTTLS。

- 申请人点击「发送邮件提醒」→ 审批人（文档创建者 + 平台管理员）收到含「通过 / 拒绝」按钮的邮件，点击后免登录完成审批；
- 审批完成后申请人收到结果邮件（需已绑定邮箱，OAuth 登录自动获取）。

---

## 8. AI 问答

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/ai/models` | 可用模型列表 |
| POST | `/api/ai/ask` | 非流式问答 |
| POST | `/api/ai/ask/stream` | **SSE 流式**问答 |

流式事件类型：`meta` · `thinking` · `delta` · `done` · `error`

---

## 9. 平台管理（管理员）

| 方法 | 路径 | 说明 |
|------|------|------|
| GET/POST/DELETE | `/api/admin/admins` | 管理员 CRUD |
| GET/PUT/DELETE | `/api/admin/settings/ai` | AI Key 配置 |
| GET/PUT/DELETE | `/api/admin/settings/rag` | RAG 配置 |
| POST | `/api/admin/rag/reindex` | 全量重建 RAG 索引 |
| GET | `/api/admin/users` | 用户列表 |
| GET | `/api/admin/pages/:id` | 页面详情 |
| DELETE | `/api/admin/pages/:id` | 删除页面 |
| POST | `/api/admin/spaces` | 创建空间 |
| PUT/DELETE | `/api/admin/spaces/:id` | 空间管理 |

---

## 10. 健康检查

```
GET /api/health
→ { "ok": true, "service": "iwiki-api" }
```

---

## 11. API Token（开放 API）

供脚本 / AI 助手调用开放 API。用户在个人页「API Token」区块创建，Token 明文格式 `iwk_<48位hex>`，**仅创建时返回一次**，服务端只存 sha256 hash。

鉴权：任意接口的 `Authorization: Bearer` 值以 `iwk_` 开头时按 API Token 校验，命中后以 Token 所属用户身份执行（权限与本人一致），并记录 `last_used_at`。

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/tokens` | 创建，body `{ "name": "用途" }`，响应含明文 `token`（仅此一次） |
| GET | `/api/tokens` | 我的有效 Token 列表（id/name/createdAt/lastUsedAt，不含明文） |
| DELETE | `/api/tokens/:id` | 吊销（仅本人） |

每用户上限 10 个有效 Token；吊销后立即失效。

AI 助手使用指南（含 curl / PowerShell 示例、协作保存 409 冲突处理）：[`docs/skills/iwiki-api/SKILL.md`](./skills/iwiki-api/SKILL.md)

---

## 12. CodeWiki（代码仓库 Wiki）

粘贴 Git 地址后异步克隆、过滤资源文件；Agent **自行判断项目类型**，依次探索功能 / 技术架构 /（若有）HTTP API 入参出参，再经 Writer + Verifier 生成专业 Markdown，写入全局空间 `space-code-wiki`（`editorId` = 生成者）。删除登记时级联删除文档树。

依赖：已配置的 AI Chat Key。**默认模型 `deepseek-v4-flash`**（DeepSeek 可用时），也可在登记时传 `modelId`。源码拉取**不依赖本机 `git`**：GitHub 优先 ZIP；Gitee 用 `isomorphic-git` 浅克隆（网页 ZIP 有人机验证，不可用）。可选管理员配置平台 Gitee 账号做鉴权重试。

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/code-wiki` | 登记并入队，body `{ "repoUrl", "modelId?" }`；同仓已存在返回 `kind: "existing"`；失败任务自动重试 |
| GET | `/api/code-wiki/me` | 我的列表 + 配额 |
| GET | `/api/code-wiki/:id` | 任务详情（含 `progressDetail` 清单：功能/架构/API 是否探索完毕） |
| POST | `/api/code-wiki/:id/update` | 手动全量更新，body `{ "modelId?" }` |
| POST | `/api/code-wiki/:id/retry` | 失败重试，body `{ "modelId?" }` |
| DELETE | `/api/code-wiki/:id` | 删除登记并级联删 Wiki 树 |
| GET | `/api/code-wiki/quota-approvers` | 可选审批人（平台管理员） |
| GET | `/api/code-wiki/quota-requests/me` | 我的配额申请 |
| GET | `/api/code-wiki/quota-requests/pending` | 待审批配额申请（管理员） |
| POST | `/api/code-wiki/quota-requests` | 发起配额申请，body `{ "requestedQuota", "message?" }` |
| POST | `/api/code-wiki/quota-requests/:id/remind` | 向所选管理员发邮件，body `{ "approverIds?" }` |
| POST | `/api/code-wiki/quota-requests/:id/approve\|reject` | 管理员站内审批 |
| GET/PUT | `/api/admin/settings/code-wiki` | 管理员：默认配额 `defaultQuota`；GET 另含 `users`、`gitCredentials.gitee` |
| PUT/DELETE | `/api/admin/settings/code-wiki/git-credentials` | 管理员：保存/清除平台 Gitee 拉取账号，body `{ "username", "secret" }`（secret 可为私人令牌） |
| PUT | `/api/admin/settings/code-wiki/users/:userId` | 管理员：设置用户专属配额 `{ "quota": number }`；传 `null` 清除覆盖 |

配额申请邮件一键审批复用 `GET /api/permissions/email-action?token=`（token `kind=code_wiki_quota`）。

状态：`pending` → `cloning` / `analyzing` / `writing` / `indexing` → `ready`，或 `failed`；更新时为 `updating`。

任务持久化在表 `code_wiki_jobs`；API 重启后重新入队并从 `checkpoint.json` **断点续跑**。源码默认全量分批探索（`CODE_WIKI_MAX_FILES` / `CODE_WIKI_EXPLORE_BATCH` 可调）。

实现原理与流水线说明：[`docs/CodeWiki原理与实现.md`](./CodeWiki原理与实现.md)

---

## 修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| v3.3 | 2026-07-25 | CodeWiki 拉取不再依赖本机 git；git-credentials 管理接口 |
| v3.2 | 2026-07-23 | 新增 CodeWiki API |
| v3.1 | 2026-07-11 | 新增 API Token 与开放 API Skill 文档 |
| v3.0 | 2026-07-06 | sse-iwiki；新增 `/api/wiki/page` 三路合并 API |
| v2.0 | 2026-07-05 | edit-session 行级 ops（已废弃） |
| v1.0 | 2026-07-04 | 初版 MVP |
