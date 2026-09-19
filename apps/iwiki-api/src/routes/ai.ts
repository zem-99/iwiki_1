import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import {
  buildRagSystemPrompt,
  retrieveForQuestion,
} from '../services/ai-rag.js';
import {
  getModelDefinition,
  isKnownModel,
  listAllModels,
  pickDefaultModel,
} from '../services/ai-models.js';
import { streamChatCompletion } from '../services/openai-chat.js';
import {
  getDisabledModelSet,
  getModelDefault,
  isAgentEnabled,
  isModelAvailableToUser,
  isModelConfigured,
} from '../services/platform-settings.js';
import { isPlatformAdmin } from '../services/platform-admin.js';
import { runAgentStream } from '../services/agent/loop.js';
import {
  AGENT_TOOLS,
  executeTool,
  type AgentToolContext,
} from '../services/agent/tools.js';

const AGENT_TOOL_NAMES = new Set(AGENT_TOOLS.map((t) => t.function.name));

const router = Router();

type AskScope = 'global' | 'document' | 'space' | 'pages';

/** 文档文本任务：总结 / 续写 / 翻译 / 润色 / 改成表格 */
type TextTaskKind = 'summarize' | 'continue' | 'translate' | 'polish' | 'table';

const TEXT_TASK_KINDS = new Set<TextTaskKind>([
  'summarize',
  'continue',
  'translate',
  'polish',
  'table',
]);
/** 单次文本任务的最大字符数（防止超长文本打爆模型上下文） */
const TEXT_TASK_MAX_CHARS = 30000;
/** 翻译目标语言默认值 */
const TEXT_TASK_DEFAULT_LANG = '英语';
/** 常见目标语言（可自由填写，此处仅做下拉选项） */
const TEXT_TASK_LANGS = [
  '英语',
  '日语',
  '韩语',
  '法语',
  '德语',
  '俄语',
  '西班牙语',
  '繁体中文',
];

/** 解析并校验用户可用的模型，供 ask / text-task 共用 */
function resolveModelForRequest(
  bodyModel: string | undefined,
  isAdmin: boolean
): { error: string; status: number } | { model: string } {
  const modelPayload = listModelsPayload(isAdmin);
  if (!modelPayload.configured) {
    return {
      error: 'AI 服务未配置，请管理员在「平台管理 → AI 问答」配置模型 API Key',
      status: 503,
    };
  }
  const resolvedModel = bodyModel?.trim() || modelPayload.default;
  if (!resolvedModel || !isKnownModel(resolvedModel)) {
    return { error: '不支持的模型', status: 400 };
  }
  if (!isModelConfigured(resolvedModel)) {
    const definition = getModelDefinition(resolvedModel);
    return {
      error: `${definition?.label ?? resolvedModel} 未配置 API Key`,
      status: 503,
    };
  }
  if (!isModelAvailableToUser(resolvedModel, isAdmin)) {
    const definition = getModelDefinition(resolvedModel);
    return {
      error: `${definition?.label ?? resolvedModel} 未对普通用户开放，请联系管理员`,
      status: 403,
    };
  }
  if (getDisabledModelSet().has(resolvedModel)) {
    const definition = getModelDefinition(resolvedModel);
    return {
      error: `${definition?.label ?? resolvedModel} 当前不可用，请切换其他模型`,
      status: 503,
    };
  }
  return { model: resolvedModel };
}

/** 组装文本任务的 system + user 消息（不检索文档，直接基于传入文本） */
function buildTextTaskMessages(
  task: TextTaskKind,
  text: string,
  options: { title?: string; targetLang?: string }
): { role: 'system' | 'user'; content: string }[] {
  const titleNote = options.title ? `\n（文档标题：${options.title}）` : '';
  const system =
    task === 'summarize'
      ? `你是 sse-iwiki 的写作助手。下面是一篇文档${titleNote}。请用简体中文输出 Markdown 结构化的内容摘要：
1. 开头先用一句话概括全文主旨；
2. 再用列表分点概括关键内容与结论；
3. 只依据给定原文，不要编造原文没有的信息；若原文没有实质内容，请如实说明。`
      : task === 'continue'
        ? `你是 sse-iwiki 的写作助手。下面是一篇文档的现有内容${titleNote}。请用与原文相同的语言与 Markdown 风格自然续写：
- 顺着末尾内容的逻辑继续展开，补充合理、具体的细节与示例；
- 不要重复已写内容，不要编造与原文冲突的设定；
- 直接输出续写出的内容本身，不要额外解释。`
        : task === 'polish'
          ? `你是专业的文档润色助手。请润色下面这段文字${titleNote}：
- 修正错别字、语病与标点，使表达更准确流畅；
- 保持原意与信息量不变，不新增观点或编造内容；
- 保持原文语言与 Markdown 结构（标题、列表、代码块等原样保留）；
- 直接输出润色后的全文，不要解释改动。`
          : task === 'table'
            ? `你是专业的文档整理助手。请把下面这段内容整理成 Markdown 表格${titleNote}：
- 提取其中的关键信息（名称、属性、步骤、对比项等）组织为表格，信息多时可拆成多张表并加小标题；
- 表格必须有表头行，内容忠实原文，不遗漏关键信息、不编造数据；
- 保留原文中不适合进表格的说明文字作为表格前后的简短备注；
- 直接输出整理结果。`
            : `你是专业的文档翻译助手。请把下面这篇文档${titleNote}完整翻译成${options.targetLang || TEXT_TASK_DEFAULT_LANG}：
- 保留 Markdown 结构（标题层级、列表、表格、代码块、引用）；
- 忠实原文，不增删内容，不添加额外说明；
- 直接输出译文本身。`;
  return [
    { role: 'system', content: system },
    { role: 'user', content: `## 原文\n\n${text}` },
  ];
}

type AskBody = {
  question?: string;
  model?: string;
  scope?: AskScope;
  pageId?: string;
  spaceId?: string;
  pageIds?: string[];
  searchQuery?: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
};

const ASK_SCOPES = new Set<AskScope>(['global', 'document', 'space', 'pages']);

function listModelsPayload(isAdmin: boolean) {
  // 管理员显式标记「当前不可用」的模型（如端点宕机）：对所有用户灰显
  const disabled = getDisabledModelSet();
  const models = listAllModels().map((model) => ({
    id: model.id,
    label: model.label,
    provider: model.provider,
    format: model.format,
    available: isModelAvailableToUser(model.id, isAdmin) && !disabled.has(model.id),
  }));
  const availableIds = models.filter((model) => model.available).map((model) => model.id);
  const defaultModel = pickDefaultModel(availableIds, getModelDefault());

  return {
    models,
    default: defaultModel,
    configured: availableIds.length > 0,
    /** Wiki Agent 工具模式总开关（管理后台） */
    agentEnabled: isAgentEnabled(),
  };
}

function validateAskBody(body: AskBody, isAdmin: boolean) {
  const {
    question,
    model,
    scope: rawScope = 'global',
    pageId,
    spaceId,
    pageIds,
    searchQuery,
    history = [],
  } = body;

  if (!question?.trim()) {
    return { error: '缺少 question' as const };
  }

  const scope: AskScope = ASK_SCOPES.has(rawScope) ? rawScope : 'global';

  if (scope === 'document' && !pageId?.trim()) {
    return { error: 'document 范围需要 pageId' as const };
  }
  if (scope === 'space' && !spaceId?.trim()) {
    return { error: 'space 范围需要 spaceId' as const };
  }
  if (scope === 'pages' && (!Array.isArray(pageIds) || pageIds.length === 0)) {
    return { error: 'pages 范围需要非空 pageIds' as const };
  }

  const modelRes = resolveModelForRequest(model, isAdmin);
  if ('error' in modelRes) {
    return { error: modelRes.error, status: modelRes.status };
  }
  const resolvedModel = modelRes.model;

  const cleanedPageIds = Array.isArray(pageIds)
    ? [...new Set(pageIds.map((id) => String(id).trim()).filter(Boolean))].slice(0, 200)
    : undefined;

  return {
    question: question.trim(),
    model: resolvedModel,
    scope,
    pageId: pageId?.trim() || undefined,
    spaceId: spaceId?.trim() || undefined,
    pageIds: cleanedPageIds,
    searchQuery,
    history,
  };
}

function buildChatMessages(
  userId: string,
  question: string,
  options: {
    scope: AskScope;
    pageId?: string;
    spaceId?: string;
    pageIds?: string[];
    searchQuery?: string;
    history: { role: 'user' | 'assistant'; content: string }[];
  }
) {
  return retrieveForQuestion(userId, question, {
    scope: options.scope,
    pageId: options.pageId,
    spaceId: options.spaceId,
    pageIds: options.pageIds,
    searchQuery: options.searchQuery,
    history: options.history,
  }).then(({ citations, contextBlocks, scopePage }) => {
    if (options.scope === 'document' && options.pageId && !scopePage) {
      return { error: '无权访问该文档' as const, status: 403 as const };
    }

    const system = buildRagSystemPrompt(contextBlocks);
    const prior = options.history
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    return {
      citations,
      messages: [
        { role: 'system' as const, content: system },
        ...prior,
        { role: 'user' as const, content: question },
      ],
    };
  });
}

function writeSse(res: import('express').Response, data: unknown) {
  if (res.writableEnded || res.destroyed || !res.writable) return;
  res.write(`data: ${JSON.stringify(data)}\n\n`);
  (res as import('express').Response & { flush?: () => void }).flush?.();
}

router.get('/models', authMiddleware, (req, res) => {
  res.json(listModelsPayload(isPlatformAdmin(req.user!.id)));
});

router.post('/ask', authMiddleware, async (req, res) => {
  const validated = validateAskBody(req.body as AskBody, isPlatformAdmin(req.user!.id));
  if ('error' in validated) {
    res.status(validated.status ?? 400).json({ error: validated.error });
    return;
  }

  const userId = req.user!.id;
  const built = await buildChatMessages(userId, validated.question, {
    scope: validated.scope,
    pageId: validated.pageId,
    spaceId: validated.spaceId,
    pageIds: validated.pageIds,
    searchQuery: validated.searchQuery,
    history: validated.history,
  });

  if ('error' in built) {
    res.status(built.status ?? 403).json({ error: built.error });
    return;
  }

  try {
    let answer = '';
    await streamChatCompletion(
      built.messages,
      {
        onContent: (delta) => {
          answer += delta;
        },
        onThinking: () => {},
      },
      validated.model
    );

    res.json({ answer, citations: built.citations, model: validated.model });
  } catch (e) {
    res.status(502).json({
      error: e instanceof Error ? e.message : 'AI 服务暂时不可用',
    });
  }
});

router.post('/ask/stream', authMiddleware, async (req, res) => {
  const validated = validateAskBody(req.body as AskBody, isPlatformAdmin(req.user!.id));
  if ('error' in validated) {
    res.status(validated.status ?? 400).json({ error: validated.error });
    return;
  }

  const userId = req.user!.id;
  const built = await buildChatMessages(userId, validated.question, {
    scope: validated.scope,
    pageId: validated.pageId,
    spaceId: validated.spaceId,
    pageIds: validated.pageIds,
    searchQuery: validated.searchQuery,
    history: validated.history,
  });

  if ('error' in built) {
    res.status(built.status ?? 403).json({ error: built.error });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  writeSse(res, { type: 'meta', citations: built.citations, model: validated.model });

  let clientAborted = false;
  req.on('aborted', () => {
    clientAborted = true;
  });

  try {
    await streamChatCompletion(
      built.messages,
      {
        onContent: (delta) => {
          if (clientAborted) return;
          writeSse(res, { type: 'delta', content: delta });
        },
        onThinking: (thinking) => {
          if (clientAborted) return;
          writeSse(res, { type: 'thinking', content: thinking });
        },
      },
      validated.model
    );

    if (!clientAborted) {
      writeSse(res, { type: 'done' });
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : 'AI 服务暂时不可用';
    if (!clientAborted) {
      writeSse(res, {
        type: 'error',
        message,
      });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

type TextTaskBody = {
  task?: string;
  text?: string;
  title?: string;
  targetLang?: string;
  model?: string;
};

router.post('/text-task', authMiddleware, async (req, res) => {
  const body = (req.body ?? {}) as TextTaskBody;
  const task = String(body.task ?? '').trim() as TextTaskKind;
  const text = String(body.text ?? '').trim();
  const title = String(body.title ?? '').trim().slice(0, 200) || undefined;
  const targetLang = String(body.targetLang ?? '').trim().slice(0, 20) || undefined;

  if (!TEXT_TASK_KINDS.has(task)) {
    res.status(400).json({ error: '不支持的 task，可选：summarize / continue / translate' });
    return;
  }
  if (!text) {
    res.status(400).json({ error: '缺少 text' });
    return;
  }
  if (text.length > TEXT_TASK_MAX_CHARS) {
    res.status(400).json({
      error: `文本过长（${text.length} 字符），单次最多 ${TEXT_TASK_MAX_CHARS} 字符`,
    });
    return;
  }
  if (task === 'translate' && !targetLang) {
    res.status(400).json({ error: '翻译任务缺少 targetLang' });
    return;
  }

  const modelRes = resolveModelForRequest(body.model, isPlatformAdmin(req.user!.id));
  if ('error' in modelRes) {
    res.status(modelRes.status).json({ error: modelRes.error });
    return;
  }

  const messages = buildTextTaskMessages(task, text, { title, targetLang });
  try {
    let answer = '';
    await streamChatCompletion(
      messages,
      {
        onContent: (delta) => {
          answer += delta;
        },
        onThinking: () => {},
      },
      modelRes.model
    );
    res.json({ answer, model: modelRes.model, task });
  } catch (e) {
    res.status(502).json({
      error: e instanceof Error ? e.message : 'AI 服务暂时不可用',
    });
  }
});

/** 选中文本伴写等场景的流式文本任务（SSE：meta/delta/done/error） */
router.post('/text-task/stream', authMiddleware, async (req, res) => {
  const body = (req.body ?? {}) as TextTaskBody;
  const task = String(body.task ?? '').trim() as TextTaskKind;
  const text = String(body.text ?? '').trim();
  const title = String(body.title ?? '').trim().slice(0, 200) || undefined;
  const targetLang = String(body.targetLang ?? '').trim().slice(0, 20) || undefined;

  if (!TEXT_TASK_KINDS.has(task)) {
    res.status(400).json({ error: '不支持的 task，可选：summarize / continue / translate / polish / table' });
    return;
  }
  if (!text) {
    res.status(400).json({ error: '缺少 text' });
    return;
  }
  if (text.length > TEXT_TASK_MAX_CHARS) {
    res.status(400).json({
      error: `文本过长（${text.length} 字符），单次最多 ${TEXT_TASK_MAX_CHARS} 字符`,
    });
    return;
  }
  if (task === 'translate' && !targetLang) {
    res.status(400).json({ error: '翻译任务缺少 targetLang' });
    return;
  }

  const modelRes = resolveModelForRequest(body.model, isPlatformAdmin(req.user!.id));
  if ('error' in modelRes) {
    res.status(modelRes.status).json({ error: modelRes.error });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  writeSse(res, { type: 'meta', model: modelRes.model, task });

  let clientAborted = false;
  req.on('aborted', () => {
    clientAborted = true;
  });

  try {
    await streamChatCompletion(
      buildTextTaskMessages(task, text, { title, targetLang }),
      {
        onContent: (delta) => {
          if (clientAborted) return;
          writeSse(res, { type: 'delta', content: delta });
        },
        onThinking: () => {},
      },
      modelRes.model
    );
    if (!clientAborted) writeSse(res, { type: 'done' });
  } catch (e) {
    if (!clientAborted) {
      writeSse(res, {
        type: 'error',
        message: e instanceof Error ? e.message : 'AI 服务暂时不可用',
      });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
});

type AgentStreamBody = {
  question?: string;
  model?: string;
  pageId?: string;
  spaceId?: string;
  allowWeb?: boolean;
  history?: { role: 'user' | 'assistant'; content: string }[];
};

/**
 * Wiki Agent 工具调用流（SSE）。
 * 过程事件：meta/thinking/delta/tool_call/tool_result/clarify/done/error（见 services/agent/loop.ts）。
 * 权限：所有工具内部按当前登录用户过滤，接口本身只做「总开关 + 模型可用性」校验。
 */
router.post('/agent/stream', authMiddleware, async (req, res) => {
  if (!isAgentEnabled()) {
    res.status(403).json({ error: 'Agent 工具模式未开启，请联系管理员在「平台管理 → AI 问答」开启' });
    return;
  }

  const body = (req.body ?? {}) as AgentStreamBody;
  const question = String(body.question ?? '').trim();
  if (!question) {
    res.status(400).json({ error: '缺少 question' });
    return;
  }
  if (question.length > 4000) {
    res.status(400).json({ error: '问题过长（最多 4000 字符）' });
    return;
  }

  const modelRes = resolveModelForRequest(body.model, isPlatformAdmin(req.user!.id));
  if ('error' in modelRes) {
    res.status(modelRes.status).json({ error: modelRes.error });
    return;
  }

  const userId = req.user!.id;
  const ctx: AgentToolContext = {
    currentDocId: String(body.pageId ?? '').trim() || undefined,
    currentSpaceId: String(body.spaceId ?? '').trim() || undefined,
  };
  const history = Array.isArray(body.history)
    ? body.history
        .filter(
          (m): m is { role: 'user' | 'assistant'; content: string } =>
            (m?.role === 'user' || m?.role === 'assistant') && typeof m?.content === 'string'
        )
        .slice(-8)
    : [];

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let clientAborted = false;
  const controller = new AbortController();
  const abortClient = () => {
    if (clientAborted) return;
    clientAborted = true;
    controller.abort();
  };
  req.on('aborted', abortClient);
  res.on('close', () => {
    if (!res.writableEnded) abortClient();
  });

  try {
    await runAgentStream({
      userId,
      ctx,
      question,
      model: modelRes.model,
      history,
      allowWeb: body.allowWeb !== false,
      signal: controller.signal,
      write: (event) => {
        if (!clientAborted) writeSse(res, event);
      },
      isAborted: () => clientAborted || controller.signal.aborted,
    });
  } finally {
    req.off('aborted', abortClient);
    if (!res.writableEnded) res.end();
  }
});

/** 单工具重试：失败步骤卡片「重试」按钮用（与 Agent 循环同一权限过滤） */
router.post('/agent/tool', authMiddleware, async (req, res) => {
  if (!isAgentEnabled()) {
    res.status(403).json({ error: 'Agent 工具模式未开启' });
    return;
  }
  const body = (req.body ?? {}) as {
    name?: string;
    args?: Record<string, unknown>;
    pageId?: string;
    spaceId?: string;
  };
  const name = String(body.name ?? '');
  if (!AGENT_TOOL_NAMES.has(name)) {
    res.status(400).json({ error: '不支持的工具' });
    return;
  }
  if (name === 'ask_clarify') {
    res.status(400).json({ error: '该工具不支持单独执行' });
    return;
  }
  const ctx: AgentToolContext = {
    currentDocId: String(body.pageId ?? '').trim() || undefined,
    currentSpaceId: String(body.spaceId ?? '').trim() || undefined,
  };
  const started = Date.now();
  try {
    const result = await executeTool(req.user!.id, ctx, name, body.args ?? {});
    res.json({
      ok: result.ok && !result.needClarify,
      ms: Date.now() - started,
      summary: result.summary,
      degraded: result.degraded,
      data: result.data,
      kbHits: result.kbHits,
      webHits: result.webHits,
      noteRef: result.noteRef,
    });
  } catch (e) {
    res.status(500).json({
      ok: false,
      error: e instanceof Error ? e.message : '执行失败',
    });
  }
});

export default router;
