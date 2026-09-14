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
import { isModelAvailableToUser, isModelConfigured } from '../services/platform-settings.js';
import { isPlatformAdmin } from '../services/platform-admin.js';

const router = Router();

type AskScope = 'global' | 'document' | 'space' | 'pages';

/** 文档文本任务：总结 / 续写 / 翻译 */
type TextTaskKind = 'summarize' | 'continue' | 'translate';

const TEXT_TASK_KINDS = new Set<TextTaskKind>(['summarize', 'continue', 'translate']);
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
  const models = listAllModels().map((model) => ({
    id: model.id,
    label: model.label,
    provider: model.provider,
    format: model.format,
    available: isModelAvailableToUser(model.id, isAdmin),
  }));
  const availableIds = models.filter((model) => model.available).map((model) => model.id);
  const defaultModel = pickDefaultModel(availableIds);

  return {
    models,
    default: defaultModel,
    configured: availableIds.length > 0,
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

export default router;
