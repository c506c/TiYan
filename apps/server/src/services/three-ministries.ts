import {
  judgeAnswer,
  judgeLetterFor,
  type DissentEntry,
  type QuestionDto,
  type ReasoningEffort,
} from '@tiyan/shared';
import type { AppDb } from '../db/database.js';
import type { ProviderRepo } from '../repos/provider-repo.js';
import type { QuestionRepo } from '../repos/question-repo.js';
import {
  extractJsonFromText,
  isRetryableError,
  type LlmClient,
  type LlmProviderRecord,
  type LlmUsage,
} from './llm-client.js';
import { getEffectivePrompt } from './prompts.js';

export interface SingleModelVerdict {
  answer: string;
  analysis: string;
  confidence: number;
}

export interface AggregatedVerdict {
  answer: string;
  analysis: string;
  confidence: number;
  agreement: string | null;
  dissents: DissentEntry[];
}

function normalizeAnswerComparable(q: QuestionDto, raw: string): string {
  const s = raw.trim();
  if (q.type === 'JUDGE') {
    return judgeLetterFor(s) ?? s.toUpperCase();
  }
  if (q.type === 'SINGLE' || q.type === 'MULTIPLE') {
    const letters = s.toUpperCase().replace(/[^A-Z]/g, '');
    if (letters) return [...new Set([...letters])].sort().join('');
  }
  return s;
}

export function formatCompactQuestion(q: QuestionDto): string {
  const parts: string[] = [`[ID:${q.id}] [${q.type}${q.subtype ? '/' + q.subtype : ''}]`];
  if (q.sharedStem) parts.push(`共用材料：${q.sharedStem}`);
  parts.push(`题干：${q.stem}`);
  const opts = q.options.length > 0 ? q.options : q.sharedOptions;
  if (opts.length > 0) {
    parts.push('选项：\n' + opts.map((o) => `${o.key}. ${o.text}`).join('\n'));
  }
  return parts.join('\n');
}

export function aggregateVerdicts(
  q: QuestionDto,
  primary: SingleModelVerdict,
  secondaries: Array<{ provider: LlmProviderRecord; verdict: SingleModelVerdict }>,
): AggregatedVerdict {
  const normPrimary = normalizeAnswerComparable(q, primary.answer);
  if (secondaries.length === 0) {
    return {
      answer: normPrimary,
      analysis: primary.analysis,
      confidence: Math.max(0, Math.min(100, Math.round(primary.confidence))),
      agreement: null,
      dissents: [],
    };
  }

  let agreeCount = 1;
  const totalCount = 1 + secondaries.length;
  const dissents: DissentEntry[] = [];

  for (const sec of secondaries) {
    const normSec = normalizeAnswerComparable(q, sec.verdict.answer);
    if (normSec === normPrimary) {
      agreeCount++;
    } else {
      dissents.push({
        providerName: sec.provider.name,
        model: sec.provider.model,
        answer: normSec,
        reason: sec.verdict.analysis.slice(0, 240),
      });
    }
  }

  const agreementRate = (agreeCount / totalCount) * 100;
  const confidence = Math.max(
    0,
    Math.min(100, Math.round(0.6 * primary.confidence + 0.4 * agreementRate)),
  );

  return {
    answer: normPrimary,
    analysis: primary.analysis,
    confidence,
    agreement: `${agreeCount}/${totalCount}`,
    dissents,
  };
}

export function parseDeepSolveMarkdown(raw: string): {
  answer: string | null;
  analysis: string;
  confidence: number;
} {
  const lines = raw.trim().split(/\r?\n/);
  let answer: string | null = null;
  let confidence = 88;
  const bodyLines: string[] = [];

  for (const line of lines) {
    const ansMatch = line.match(/^(?:\*\*)?答案(?:\*\*)?\s*[:：]\s*(.+)$/);
    if (ansMatch && answer === null) {
      answer = ansMatch[1].replace(/\*\*/g, '').trim();
      continue;
    }
    const confMatch = line.match(/^(?:\*\*)?置信度(?:\*\*)?\s*[:：]\s*(\d{1,3})/);
    if (confMatch) {
      confidence = Math.max(0, Math.min(100, Number(confMatch[1])));
      continue;
    }
    bodyLines.push(line);
  }

  return {
    answer,
    analysis: bodyLines.join('\n').replace(/^(?:\*\*)?解析(?:\*\*)?\s*[:：]\s*/, '').trim() || raw.trim(),
    confidence,
  };
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

export class ThreeMinistriesService {
  constructor(
    private readonly db: AppDb,
    private readonly client: LlmClient,
    private readonly providerRepo: ProviderRepo,
    private readonly questionRepo: QuestionRepo,
  ) {}

  /**
   * Non-destructive conflict preservation:
   * - If bank already has an authoritative `answer` and AI disagrees, keep `questions.answer` unchanged,
   *   store existing answer in `original_answer`, AI suggestion in `ai_answer`, `answer_verified = 0`.
   * - If bank had no answer, populate `questions.answer = aiAnswer` directly.
   */
  applyVerdictToQuestion(
    ownerId: string,
    q: QuestionDto,
    verdict: AggregatedVerdict,
    flags: { deepSolved?: boolean; minimalSolved?: boolean },
  ): QuestionDto {
    const existingBankAnswer = q.originalAnswer?.trim() || q.answer?.trim() || null;
    const aiAns = verdict.answer.trim();

    let nextAnswer = q.answer;
    let nextOriginal = q.originalAnswer;
    let answerVerified = false;

    if (!existingBankAnswer) {
      nextAnswer = aiAns || null;
      nextOriginal = null;
      answerVerified = true;
    } else if (aiAns) {
      const match = judgeAnswer({ ...q, answer: existingBankAnswer }, aiAns).correct;
      if (match) {
        nextAnswer = existingBankAnswer;
        nextOriginal = null;
        answerVerified = true;
      } else {
        // Non-destructive: preserve original answer until user explicitly adopts AI answer
        nextAnswer = existingBankAnswer;
        nextOriginal = existingBankAnswer;
        answerVerified = false;
      }
    }

    return this.questionRepo.updateQuestion(ownerId, q.id, {
      answer: nextAnswer,
      originalAnswer: nextOriginal,
      aiAnswer: aiAns || null,
      answerVerified,
      analysis: verdict.analysis || q.analysis,
      aiGenerated: true,
      deepSolved: flags.deepSolved ?? q.deepSolved,
      minimalSolved: flags.minimalSolved ?? (flags.deepSolved ? false : q.minimalSolved),
      confidence: verdict.confidence,
      agreement: verdict.agreement,
      dissent: verdict.dissents,
    })!;
  }

  async solveBatch(
    ownerId: string,
    questions: QuestionDto[],
    opts: {
      minimal: boolean;
      reasoningEffort: ReasoningEffort;
      useThreeMinistries: boolean;
      taskId?: string;
    },
  ): Promise<{ verdicts: Map<number, AggregatedVerdict>; usage: LlmUsage }> {
    const { primary, secondaries } = this.providerRepo.getPrimaryAndSecondaries(ownerId);
    if (!primary) throw new Error('尚未配置已启用的 AI 模型，请先前往设置页添加');

    const systemPrompt = getEffectivePrompt(
      this.db,
      ownerId,
      opts.minimal ? 'MINIMAL' : 'ANSWER',
    );
    const userPrompt = questions.map(formatCompactQuestion).join('\n\n---\n\n');
    const effort: ReasoningEffort = opts.minimal ? 'off' : opts.reasoningEffort;

    const totalUsage: LlmUsage = { cacheHit: 0, cacheMiss: 0, output: 0 };

    const askOneProvider = async (
      provider: LlmProviderRecord,
    ): Promise<Map<number, SingleModelVerdict>> => {
      const res = await this.client.chat(provider, {
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        jsonMode: true,
        maxTokens: opts.minimal ? 1600 : 3200,
        reasoningEffort: effort,
      });
      this.providerRepo.recordUsage(
        ownerId,
        provider,
        opts.minimal ? 'batch_minimal' : 'batch_answer',
        res.usage,
        opts.taskId,
      );
      totalUsage.cacheHit += res.usage.cacheHit;
      totalUsage.cacheMiss += res.usage.cacheMiss;
      totalUsage.output += res.usage.output;

      const parsed = extractJsonFromText(res.content) as {
        items?: Array<{ id: number; answer?: string; analysis?: string; confidence?: number }>;
      };
      const map = new Map<number, SingleModelVerdict>();
      for (const item of parsed.items ?? []) {
        if (!item || typeof item.id !== 'number' || !item.answer) continue;
        map.set(item.id, {
          answer: String(item.answer).trim(),
          analysis: String(item.analysis ?? '').trim(),
          confidence: Number(item.confidence ?? 85),
        });
      }
      return map;
    };

    const runSecondaries = !opts.minimal && opts.useThreeMinistries && secondaries.length > 0;
    const [primaryMap, ...secMaps] = await Promise.all([
      askOneProvider(primary),
      ...(runSecondaries
        ? secondaries.map((sec) =>
            askOneProvider(sec).catch(() => new Map<number, SingleModelVerdict>()),
          )
        : []),
    ]);

    const verdicts = new Map<number, AggregatedVerdict>();
    for (const q of questions) {
      const pv = primaryMap.get(q.id);
      if (!pv) continue;
      const secs: Array<{ provider: LlmProviderRecord; verdict: SingleModelVerdict }> = [];
      if (runSecondaries) {
        secondaries.forEach((sec, idx) => {
          const sv = secMaps[idx]?.get(q.id);
          if (sv) secs.push({ provider: sec, verdict: sv });
        });
      }
      verdicts.set(q.id, aggregateVerdicts(q, pv, secs));
    }

    return { verdicts, usage: totalUsage };
  }

  async streamDeepSolve(
    ownerId: string,
    questionId: number,
    opts: {
      reasoningEffort: ReasoningEffort;
      useThreeMinistries: boolean;
      signal?: AbortSignal;
    },
    onEvent: (evt: { event: string; data: unknown }) => Promise<void> | void,
  ): Promise<QuestionDto> {
    const q = this.questionRepo.getById(ownerId, questionId);
    if (!q) throw new Error('题目不存在');

    const { primary, secondaries } = this.providerRepo.getPrimaryAndSecondaries(ownerId);
    if (!primary) throw new Error('尚未配置 AI 模型，请到设置页添加');

    const deepPrompt = getEffectivePrompt(this.db, ownerId, 'DEEP_SOLVE');
    const answerPrompt = getEffectivePrompt(this.db, ownerId, 'ANSWER');
    const qText = formatCompactQuestion(q);

    // Launch secondary consensus models in parallel (non-streaming) if Three-Ministries enabled
    const secPromise =
      opts.useThreeMinistries && secondaries.length > 0
        ? Promise.all(
            secondaries.map(async (sec) => {
              try {
                const res = await this.client.chat(sec, {
                  messages: [
                    { role: 'system', content: answerPrompt },
                    { role: 'user', content: qText },
                  ],
                  jsonMode: true,
                  maxTokens: 1200,
                  reasoningEffort: 'low',
                  signal: opts.signal,
                });
                this.providerRepo.recordUsage(ownerId, sec, 'deep_solve_secondary', res.usage);
                const parsed = extractJsonFromText(res.content) as {
                  answer?: string;
                  analysis?: string;
                  confidence?: number;
                  items?: Array<{ answer?: string; analysis?: string; confidence?: number }>;
                };
                const item = parsed.items?.[0] ?? parsed;
                if (!item.answer) return null;
                return {
                  provider: sec,
                  verdict: {
                    answer: String(item.answer),
                    analysis: String(item.analysis ?? ''),
                    confidence: Number(item.confidence ?? 85),
                  },
                };
              } catch {
                return null;
              }
            }),
          )
        : Promise.resolve([]);

    // Primary model streams live with 3x retry backoff (0, 900, 2200 ms) on retryable / empty-truncation
    const backoffs = [0, 900, 2200];
    let primaryRes = null;
    let lastErr: unknown = null;

    for (let attempt = 0; attempt < backoffs.length; attempt++) {
      if (backoffs[attempt] > 0) await sleep(backoffs[attempt]);
      try {
        const res = await this.client.chatStream(
          primary,
          {
            messages: [
              { role: 'system', content: deepPrompt },
              { role: 'user', content: qText },
            ],
            maxTokens: 4096,
            reasoningEffort: opts.reasoningEffort,
            signal: opts.signal,
          },
          (delta) => {
            void onEvent({ event: delta.type, data: { text: delta.text } });
          },
        );
        // Never persist empty/truncated garbage
        if (res.truncated && !res.content.trim()) {
          throw new Error('模型输出被截断且正文为空');
        }
        if (!res.content.trim()) {
          throw new Error('模型返回空内容');
        }
        primaryRes = res;
        break;
      } catch (err) {
        lastErr = err;
        if (!isRetryableError(err) || attempt === backoffs.length - 1) throw err;
        await onEvent({ event: 'retry', data: { attempt: attempt + 1 } });
      }
    }

    if (!primaryRes) throw lastErr ?? new Error('深度解题失败');
    this.providerRepo.recordUsage(ownerId, primary, 'deep_solve', primaryRes.usage);

    const parsedPrimary = parseDeepSolveMarkdown(primaryRes.content);
    const secResults = (await secPromise).filter(
      (x): x is { provider: LlmProviderRecord; verdict: SingleModelVerdict } => x !== null,
    );

    const agg = aggregateVerdicts(
      q,
      {
        answer: parsedPrimary.answer ?? q.answer ?? '',
        analysis: parsedPrimary.analysis,
        confidence: parsedPrimary.confidence,
      },
      secResults,
    );

    const updated = this.applyVerdictToQuestion(ownerId, q, agg, { deepSolved: true });
    await onEvent({ event: 'done', data: { question: updated, usage: primaryRes.usage } });
    return updated;
  }
}
