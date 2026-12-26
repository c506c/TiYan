import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { ReasoningEffortSchema, type ChatTurn, type QuestionDto } from '@tiyan/shared';
import { z } from 'zod';
import type { AppDb } from '../db/database.js';
import type { AppVariables } from '../middleware/auth-context.js';
import type { ProviderRepo } from '../repos/provider-repo.js';
import type { QuestionRepo } from '../repos/question-repo.js';
import type { ChatMessage, LlmClient } from '../services/llm-client.js';
import { getEffectivePrompt } from '../services/prompts.js';
import { formatCompactQuestion, type ThreeMinistriesService } from '../services/three-ministries.js';
import { parsePositiveIntParam } from '../utils/validation.js';

const MAX_ASK_HISTORY_TURNS = 20;
const MAX_ASK_HISTORY_CHARS = 24_000;

function trimAskHistory(turns: ChatTurn[]): ChatTurn[] {
  const recent = turns.slice(-MAX_ASK_HISTORY_TURNS);
  const kept: ChatTurn[] = [];
  let totalChars = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const t = recent[i];
    if (kept.length > 0 && totalChars + t.content.length > MAX_ASK_HISTORY_CHARS) break;
    kept.unshift(t);
    totalChars += t.content.length;
  }
  return kept;
}

export function createAiRoutes(deps: {
  db: AppDb;
  llmClient: LlmClient;
  providerRepo: ProviderRepo;
  questionRepo: QuestionRepo;
  threeMinistries: ThreeMinistriesService;
}) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/usage', (c) => {
    const days = Number(c.req.query('days') ?? 7) === 30 ? 30 : 7;
    return c.json(deps.providerRepo.getUsageSummary(c.get('ownerId'), days));
  });

  app.post('/conflict/:questionId/resolve', async (c) => {
    const ownerId = c.get('ownerId');
    const qid = parsePositiveIntParam(c.req.param('questionId'));
    if (!qid) return c.json({ error: '无效的题目 ID' }, 400);
    const body = z.object({ choice: z.enum(['original', 'ai']) }).safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);

    const q = deps.questionRepo.getById(ownerId, qid);
    if (!q) return c.json({ error: '题目不存在' }, 404);
    if (!q.originalAnswer?.trim()) {
      return c.json({ error: '当前题目不存在待复核的答案冲突' }, 409);
    }

    const chosenAnswer =
      body.data.choice === 'ai'
        ? q.aiAnswer ?? q.answer
        : q.originalAnswer ?? q.answer;

    const patch: Partial<QuestionDto> = {
      answer: chosenAnswer,
      originalAnswer: null,
      answerVerified: true,
    };
    // 维持原答案时，若此前覆盖过解析，则恢复上一版旧解析，避免答案与解析互相矛盾。
    if (body.data.choice === 'original' && q.previousAnalysis?.trim()) {
      patch.analysis = q.previousAnalysis;
      patch.previousAnalysis = null;
    }
    const updated = deps.questionRepo.updateQuestion(ownerId, qid, patch);
    return c.json(updated);
  });

  app.post('/deep-solve/:questionId', async (c) => {
    const ownerId = c.get('ownerId');
    const qid = parsePositiveIntParam(c.req.param('questionId'));
    if (!qid) return c.json({ error: '无效的题目 ID' }, 400);
    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = z
      .object({
        reasoningEffort: ReasoningEffortSchema.default('low'),
        useThreeMinistries: z.boolean().default(false),
      })
      .safeParse(rawBody);
    const opts = parsed.success ? parsed.data : { reasoningEffort: 'low' as const, useThreeMinistries: false };

    return streamSSE(c, async (stream) => {
      const controller = new AbortController();
      stream.onAbort(() => controller.abort());
      try {
        await deps.threeMinistries.streamDeepSolve(
          ownerId,
          qid,
          { ...opts, signal: controller.signal },
          async (evt) => {
            await stream.writeSSE({ event: evt.event, data: JSON.stringify(evt.data) });
          },
        );
      } catch (err) {
        await stream.writeSSE({
          event: 'error',
          data: JSON.stringify({ error: (err as Error).message }),
        });
      }
    });
  });

  app.post('/ask/:questionId', async (c) => {
    const ownerId = c.get('ownerId');
    const qid = parsePositiveIntParam(c.req.param('questionId'));
    if (!qid) return c.json({ error: '无效的题目 ID' }, 400);
    const body = z
      .object({
        message: z.string().min(1),
        userAnswer: z.string().optional(),
      })
      .safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);

    const q = deps.questionRepo.getById(ownerId, qid);
    if (!q) return c.json({ error: '题目不存在' }, 404);

    const { primary } = deps.providerRepo.getPrimaryAndSecondaries(ownerId);
    if (!primary) return c.json({ error: '尚未配置 AI 模型，请先到设置页添加' }, 400);

    // Persist user message immediately so history survives reload/cancel
    const userTurn: ChatTurn = {
      role: 'user',
      content: body.data.message.trim(),
      createdAt: Date.now(),
    };
    const historyAfterUser = [...q.askChat, userTurn];
    deps.questionRepo.updateAskChat(ownerId, qid, historyAfterUser);

    const contextBlock = [
      formatCompactQuestion(q),
      q.answer ? `参考答案：${q.answer}` : '参考答案：（暂无）',
      q.analysis ? `现有解析：${q.analysis}` : '',
      body.data.userAnswer ? `我的作答：${body.data.userAnswer}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const historyForLlm = trimAskHistory(historyAfterUser);
    const messages: ChatMessage[] = [
      { role: 'system', content: `${getEffectivePrompt(deps.db, ownerId, 'ASK')}\n\n当前题目信息：\n${contextBlock}` },
      ...historyForLlm.map((t) => ({ role: t.role, content: t.content })),
    ];

    return streamSSE(c, async (stream) => {
      const controller = new AbortController();
      let aborted = false;
      stream.onAbort(() => {
        aborted = true;
        controller.abort();
      });

      try {
        const res = await deps.llmClient.chatStream(
          primary,
          {
            messages,
            maxTokens: 1600,
            reasoningEffort: 'low',
            signal: controller.signal,
          },
          async (delta) => {
            await stream.writeSSE({ event: delta.type, data: JSON.stringify({ text: delta.text }) });
          },
        );
        deps.providerRepo.recordUsage(ownerId, primary, 'ask_ai', res.usage);

        if (!aborted && res.content.trim()) {
          const assistantTurn: ChatTurn = {
            role: 'assistant',
            content: res.content.trim(),
            createdAt: Date.now(),
          };
          const fullChat = [...historyAfterUser, assistantTurn];
          deps.questionRepo.updateAskChat(ownerId, qid, fullChat);
          await stream.writeSSE({
            event: 'done',
            data: JSON.stringify({ chat: fullChat, usage: res.usage }),
          });
        }
      } catch (err) {
        if (!aborted) {
          await stream.writeSSE({
            event: 'error',
            data: JSON.stringify({ error: (err as Error).message }),
          });
        }
      }
    });
  });

  app.delete('/ask/:questionId', (c) => {
    const ownerId = c.get('ownerId');
    const qid = parsePositiveIntParam(c.req.param('questionId'));
    if (!qid) return c.json({ error: '无效的题目 ID' }, 400);
    deps.questionRepo.updateAskChat(ownerId, qid, []);
    return c.json({ ok: true });
  });

  return app;
}
