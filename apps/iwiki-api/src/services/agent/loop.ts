import {
  streamChatCompletion,
  type ChatMessage,
  type ChatToolCall,
} from '../openai-chat.js';
import {
  AGENT_TOOLS,
  executeTool,
  type AgentNoteRef,
  type AgentToolContext,
  type KbHit,
} from './tools.js';
import type { WebSearchHit } from '../web-search.js';

/**
 * Wiki Agent 工具调用循环（ReAct / OpenAI function calling）。
 *
 * - 每轮流式输出：thinking → SSE `thinking`；正文说明 → SSE `interlude`（工具间隙的旁白）；
 * - 模型给出 tool_calls → 执行工具并回 `tool_call` / `tool_result` 事件，进入下一轮；
 * - 无 tool_calls 的正文 = 终稿（已在流中输出），收尾 `done` 汇总来源；
 * - `ask_clarify` 反问 → 发 `clarify` 事件结束本轮等待用户补充；
 * - 任何一步失败都发 `error` 事件，绝不静默卡死。
 */

const MAX_TURNS = 10;
/** 单个工具结果回传给模型的最大字符数 */
const MAX_TOOL_RESULT_CHARS = 12000;

export type AgentSseEvent =
  | { type: 'meta'; model: string; agent: true; maxTurns: number }
  | { type: 'thinking'; content: string }
  | { type: 'interlude'; content: string }
  | { type: 'delta'; content: string }
  | {
      type: 'tool_call';
      id: string;
      name: string;
      argsSummary: string;
      turn: number;
    }
  | {
      type: 'tool_result';
      id: string;
      name: string;
      ok: boolean;
      ms: number;
      summary: string;
      error?: string;
      kbHits?: KbHit[];
      webHits?: WebSearchHit[];
      noteRef?: AgentNoteRef;
    }
  | { type: 'clarify'; question: string }
  | {
      type: 'done';
      kbCitations: KbHit[];
      webCitations: WebSearchHit[];
      notes: AgentNoteRef[];
      turns: number;
    }
  | { type: 'error'; message: string; fatal: boolean };

type RunOptions = {
  userId: string;
  ctx: AgentToolContext;
  question: string;
  model: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  /** 是否允许 search_web（前端「含全网」勾选，默认允许） */
  allowWeb?: boolean;
  write: (event: AgentSseEvent) => void;
  isAborted: () => boolean;
};

const SYSTEM_PROMPT = `你是 sse-iwiki（企业知识库平台）的 Wiki Agent，可以调用工具多步完成用户的任务。

可用工具见 function 定义。行为准则：
1. 必须实际调用工具获取信息，禁止只说要做什么而不调用工具：涉及「我们空间 / 权限 / 文档内容」的问题优先 search_kb 或 list_docs + read_doc；知识库没有的外部内容可用 search_web（引用时注明来自网络）。
2. 证据不足就继续检索，不要编造。read_doc 内容超长被截断时，先 get_doc_outline 再按需阅读。
3. 工具间隙如需向用户解释进展，输出一小段说明文字（会被单独展示）；最终回答在所有工具调用完成后一次性完整输出。
4. 涉及总结多篇文档、调研、会议纪要等复杂任务时，完成后主动把结论整理成 note：调 write_note（默认写入用户个人空间「我的文档」），正文以 3 句摘要开头，并把它引用的 doc_id 放进 source_refs。用户明确说「写成 note / 存到 XX 空间」时必须调用。
5. 用户请求的信息确实不足时用 ask_clarify 反问，不要瞎猜。
6. 回答使用简体中文，条理清晰，可用 Markdown；引用文档内容时在句末标注来源文档标题，如（《三级权限配置指南》）。
7. 无权限或检索不到时如实说明，不要假设内容存在。`;

function truncate(s: string, max = MAX_TOOL_RESULT_CHARS): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n…(截断，剩余内容省略)`;
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw || '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** 工具卡片上的入参摘要 */
function summarizeArgs(name: string, args: Record<string, unknown>): string {
  const s = (v: unknown) => String(v ?? '');
  switch (name) {
    case 'search_kb':
      return `「${s(args.query).slice(0, 40)}」${args.space_id ? '· 指定空间' : args.scope && args.scope !== 'my_all' ? `· ${s(args.scope)}` : ''}`;
    case 'search_web':
      return `「${s(args.query).slice(0, 40)}」`;
    case 'read_doc':
      return s(args.doc_path) || s(args.doc_id);
    case 'list_docs':
      return s(args.space_id) + (args.parent_id ? ` / ${s(args.parent_id)}` : '');
    case 'write_note':
      return `《${s(args.title).slice(0, 30)}》${args.space_id ? ` → ${s(args.space_id)}` : ' → 我的文档'}`;
    case 'append_to_doc':
      return s(args.doc_id) || '当前文档';
    case 'get_doc_outline':
      return s(args.doc_id) || '当前文档';
    case 'ask_clarify':
      return s(args.question).slice(0, 40);
    default:
      return Object.keys(args).length ? JSON.stringify(args).slice(0, 60) : '';
  }
}

export async function runAgentStream(opts: RunOptions): Promise<void> {
  const { userId, ctx, model, write, isAborted } = opts;

  write({ type: 'meta', model, agent: true, maxTurns: MAX_TURNS });

  const prior = opts.history
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim())
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.content }));

  const systemPrompt = opts.allowWeb === false
    ? `${SYSTEM_PROMPT}\n8. 本次任务用户未开启「含全网」，不要调用 search_web，仅依据知识库内容回答；知识库没有的内容如实说明。`
    : SYSTEM_PROMPT;

  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...prior,
    { role: 'user', content: opts.question },
  ];

  const kbByPage = new Map<string, KbHit>();
  const webByUrl = new Map<string, WebSearchHit>();
  const notes: AgentNoteRef[] = [];

  try {
    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      if (isAborted()) return;

      let toolCalls: ChatToolCall[] = [];
      let streamedAnswer = '';

      await streamChatCompletion(
        messages,
        {
          onThinking: (text) => {
            if (!isAborted()) write({ type: 'thinking', content: text });
          },
          onContent: (text) => {
            if (isAborted()) return;
            streamedAnswer += text;
            // 同轮里正文既可能是旁白（后面还有工具调用），也可能是终稿——
            // 先按 delta 流出，若本轮最终有工具调用，前端会把已流出内容折叠为旁白。
            write({ type: 'delta', content: text });
          },
          onToolCalls: (calls) => {
            toolCalls = calls;
          },
        },
        model,
        { tools: AGENT_TOOLS }
      );

      if (isAborted()) return;

      // 无工具调用 → streamedAnswer 即终稿，结束
      if (!toolCalls.length) {
        write({
          type: 'done',
          kbCitations: [...kbByPage.values()],
          webCitations: [...webByUrl.values()],
          notes,
          turns: turn,
        });
        return;
      }

      // 有工具调用：本轮已流出的正文改为旁白（前端收到 tool_call 后自行折叠 delta 内容）
      const assistantMsg: ChatMessage = {
        role: 'assistant',
        content: streamedAnswer || null,
        tool_calls: toolCalls,
      };
      messages.push(assistantMsg);

      for (const call of toolCalls) {
        if (isAborted()) return;
        const name = call.function?.name || '';
        const args = parseArgs(call.function?.arguments || '{}');

        write({
          type: 'tool_call',
          id: call.id,
          name,
          argsSummary: summarizeArgs(name, args),
          turn,
        });

        const started = Date.now();
        const result = await executeTool(userId, ctx, name, args);
        const ms = Date.now() - started;

        write({
          type: 'tool_result',
          id: call.id,
          name,
          ok: result.ok && !result.needClarify,
          ms,
          summary: result.summary,
          error: result.ok ? undefined : result.summary,
          kbHits: result.kbHits,
          webHits: result.webHits,
          noteRef: result.noteRef,
        });

        if (result.kbHits) {
          for (const hit of result.kbHits) kbByPage.set(hit.pageId, hit);
        }
        if (result.webHits) {
          for (const hit of result.webHits) webByUrl.set(hit.url, hit);
        }
        if (result.noteRef) notes.push(result.noteRef);

        // ask_clarify：本轮终止，等待用户补充
        if (result.needClarify) {
          write({ type: 'clarify', question: result.clarifyQuestion ?? '请补充更多信息' });
          return;
        }

        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name,
          content: truncate(JSON.stringify({ ok: result.ok, data: result.data })),
        });
      }
    }

    // 超过 MAX_TURNS：强制要一版结论
    messages.push({
      role: 'user',
      content: `已经执行了 ${MAX_TURNS} 轮工具调用，请基于以上已获取的信息直接给出最终回答，不要再调用工具。`,
    });
    let finalAnswer = '';
    await streamChatCompletion(
      messages,
      {
        onThinking: (text) => {
          if (!isAborted()) write({ type: 'thinking', content: text });
        },
        onContent: (text) => {
          if (isAborted()) return;
          finalAnswer += text;
          write({ type: 'delta', content: text });
        },
      },
      model,
      { tools: AGENT_TOOLS, tool_choice: 'none' }
    );
    write({
      type: 'done',
      kbCitations: [...kbByPage.values()],
      webCitations: [...webByUrl.values()],
      notes,
      turns: MAX_TURNS,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Agent 执行失败';
    if (!isAborted()) {
      write({ type: 'error', message, fatal: true });
    }
  }
}
