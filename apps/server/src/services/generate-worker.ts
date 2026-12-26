import {
  estimateDeepSeekCostCny,
  type GenerateScope,
  type QuestionDto,
  type ReasoningEffort,
} from '@tiyan/shared';
import type { AppDb } from '../db/database.js';
import type { ProviderRepo } from '../repos/provider-repo.js';
import type { QuestionRepo } from '../repos/question-repo.js';
import type { ThreeMinistriesService } from './three-ministries.js';

export interface GenerateJobDto {
  bankId: number;
  stage: string;
  scope: GenerateScope;
  chapters: string[];
  concurrency: number;
  reasoningEffort: ReasoningEffort;
  useThreeMinistries: boolean;
  total: number;
  done: number;
  ok: number;
  fail: number;
  conflictCount: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  outputTokens: number;
  message: string | null;
  errorMessage: string | null;
  updatedAt: number;
  /** 处理失败、可单独重跑的题目 ID 列表（成功后自动移出） */
  failedIds: number[];
}

export interface GeneratePreviewDto {
  ready: boolean;
  reason?: string;
  scope: GenerateScope;
  chapters: string[];
  targetCount: number;
  skipCount: number;
  totalInScope: number;
  totalInBank: number;
  byScope: { MISSING: number; MINIMAL: number; BROKEN: number; ALL: number };
  providerName: string | null;
  model: string | null;
  secondaryCount: number;
  threeMinistriesActive: boolean;
  effectiveReasoningEffort: ReasoningEffort;
  tokensIn: number;
  tokensOut: number;
  estimatedCny: number | null;
  priceBasis: 'custom' | 'deepseek_estimate' | 'none';
}

type SseListener = (event: { type: string; data: unknown }) => void;

const BATCH_SIZE = 4;

function parseIdList(raw: unknown): number[] {
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
    if (!Array.isArray(arr)) return [];
    return [...new Set(arr.map((x) => Number(x)).filter((n) => Number.isFinite(n)))];
  } catch {
    return [];
  }
}

export class GenerateWorker {
  private readonly pausedKeys = new Set<string>();
  private readonly runningKeys = new Set<string>();
  private readonly listeners = new Map<string, Set<SseListener>>();
  private readonly activeControllers = new Map<string, Set<AbortController>>();

  constructor(
    private readonly db: AppDb,
    private readonly questionRepo: QuestionRepo,
    private readonly threeMinistries: ThreeMinistriesService,
    private readonly providerRepo?: ProviderRepo,
  ) {}

  private keyOf(ownerId: string, bankId: number) {
    return `${ownerId}:${bankId}`;
  }

  subscribe(ownerId: string, bankId: number, fn: SseListener): () => void {
    const k = this.keyOf(ownerId, bankId);
    const set = this.listeners.get(k) ?? new Set<SseListener>();
    set.add(fn);
    this.listeners.set(k, set);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.listeners.delete(k);
    };
  }

  private emit(ownerId: string, bankId: number, type: string, data: unknown) {
    const set = this.listeners.get(this.keyOf(ownerId, bankId));
    if (!set) return;
    for (const fn of set) {
      try {
        fn({ type, data });
      } catch {
        // ignore
      }
    }
  }

  pause(ownerId: string, bankId: number): void {
    const key = this.keyOf(ownerId, bankId);
    this.pausedKeys.add(key);
    for (const controller of this.activeControllers.get(key) ?? []) controller.abort();
  }

  getJob(ownerId: string, bankId: number): GenerateJobDto | null {
    const row = this.db
      .prepare('SELECT * FROM generate_jobs WHERE owner_id = ? AND bank_id = ?')
      .get(ownerId, bankId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      bankId: Number(row.bank_id),
      stage: String(row.stage),
      scope: String(row.scope) as GenerateScope,
      chapters: JSON.parse(String(row.chapters_json || '[]')) as string[],
      concurrency: Number(row.concurrency ?? 3),
      reasoningEffort: String(row.reasoning_effort ?? 'low') as ReasoningEffort,
      useThreeMinistries: Boolean(row.use_three_ministries),
      total: Number(row.total ?? 0),
      done: Number(row.done ?? 0),
      ok: Number(row.ok ?? 0),
      fail: Number(row.fail ?? 0),
      conflictCount: Number(row.conflict_count ?? 0),
      cacheHitTokens: Number(row.cache_hit_tokens ?? 0),
      cacheMissTokens: Number(row.cache_miss_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      message: (row.message as string | null) ?? null,
      errorMessage: (row.error_message as string | null) ?? null,
      updatedAt: Number(row.updated_at),
      failedIds: parseIdList(row.failed_ids_json),
    };
  }

  private questionsForChapters(ownerId: string, bankId: number, chapters: string[]): QuestionDto[] {
    let all = this.questionRepo.listByBank(ownerId, bankId);
    if (chapters.length > 0) {
      const set = new Set(chapters);
      all = all.filter((q) => set.has(q.chapter?.trim() || '未分章节'));
    }
    return all;
  }

  private filterTargets(all: QuestionDto[], scope: GenerateScope): QuestionDto[] {
    if (scope === 'MISSING' || scope === 'MINIMAL') {
      return all.filter((q) => !q.answer?.trim());
    }
    if (scope === 'BROKEN') {
      return all.filter((q) => Boolean(q.answer?.trim()) && (!q.analysis?.trim() || q.minimalSolved));
    }
    return all;
  }

  private selectTargetQuestions(
    ownerId: string,
    bankId: number,
    scope: GenerateScope,
    chapters: string[],
  ): QuestionDto[] {
    return this.filterTargets(this.questionsForChapters(ownerId, bankId, chapters), scope);
  }

  /**
   * 开始前的预检：精确处理题数 + Token / 费用估算（不发起任何模型请求）。
   * 费用为启发式估算，仅用于确认规模，实际以服务商账单为准。
   */
  preview(
    ownerId: string,
    input: {
      bankId: number;
      scope: GenerateScope;
      chapters?: string[];
      reasoningEffort?: ReasoningEffort;
      useThreeMinistries?: boolean;
    },
  ): GeneratePreviewDto {
    const bankRow = this.db
      .prepare('SELECT id, is_group FROM banks WHERE owner_id = ? AND id = ?')
      .get(ownerId, input.bankId) as { id: number; is_group: number } | undefined;
    if (!bankRow || bankRow.is_group) {
      throw new Error('题库不存在或无法对合集直接批量生成');
    }
    const isMinimal = input.scope === 'MINIMAL';
    const reasoningEffort: ReasoningEffort = isMinimal ? 'off' : input.reasoningEffort ?? 'low';
    const chapters = input.chapters ?? [];
    const all = this.questionsForChapters(ownerId, input.bankId, chapters);
    const byScope = {
      MISSING: this.filterTargets(all, 'MISSING').length,
      MINIMAL: this.filterTargets(all, 'MINIMAL').length,
      BROKEN: this.filterTargets(all, 'BROKEN').length,
      ALL: all.length,
    };
    const targets = this.filterTargets(all, input.scope);
    const targetCount = targets.length;

    const base: GeneratePreviewDto = {
      ready: false,
      scope: input.scope,
      chapters,
      targetCount,
      skipCount: Math.max(0, all.length - targetCount),
      totalInScope: all.length,
      totalInBank: this.questionRepo.listByBank(ownerId, input.bankId).length,
      byScope,
      providerName: null,
      model: null,
      secondaryCount: 0,
      threeMinistriesActive: false,
      effectiveReasoningEffort: reasoningEffort,
      tokensIn: 0,
      tokensOut: 0,
      estimatedCny: null,
      priceBasis: 'none',
    };

    const providers = this.providerRepo?.getPrimaryAndSecondaries(ownerId);
    const primary = providers?.primary ?? null;
    if (!primary) {
      return { ...base, reason: '尚未配置已启用的 AI 模型，请先到设置页添加。' };
    }

    const secondaryCount = providers?.secondaries.length ?? 0;
    const threeMinistriesActive = !isMinimal && Boolean(input.useThreeMinistries) && secondaryCount > 0;
    const modelCalls = threeMinistriesActive ? 1 + secondaryCount : 1;

    const charCount = targets.reduce((sum, q) => {
      const opts = q.options.length > 0 ? q.options : q.sharedOptions;
      const optChars = opts.reduce((s, o) => s + o.key.length + o.text.length, 0);
      return sum + q.stem.length + (q.sharedStem?.length ?? 0) + optChars + 30;
    }, 0);
    const perQIn = targetCount > 0 ? Math.min(3000, Math.max(160, Math.round(charCount / targetCount / 1.6) + 90)) : 0;
    const outputPerQ = isMinimal
      ? 140
      : reasoningEffort === 'off'
        ? 320
        : reasoningEffort === 'low'
          ? 700
          : reasoningEffort === 'high'
            ? 1800
            : 3800;
    // +300 为每批共享系统提示词的分摊
    const tokensIn = Math.round(targetCount * (perQIn + 300) * modelCalls);
    const tokensOut = Math.round(targetCount * outputPerQ * modelCalls);

    let estimatedCny: number | null = null;
    let priceBasis: GeneratePreviewDto['priceBasis'] = 'none';
    if (
      primary.priceHitPerM != null &&
      primary.priceMissPerM != null &&
      primary.priceOutPerM != null
    ) {
      const hit = tokensIn * 0.35;
      const miss = tokensIn - hit;
      estimatedCny =
        (hit * primary.priceHitPerM + miss * primary.priceMissPerM + tokensOut * primary.priceOutPerM) /
        1_000_000;
      priceBasis = 'custom';
    } else if (/api\.deepseek\.com/i.test(primary.baseUrl)) {
      estimatedCny = estimateDeepSeekCostCny(primary.model, {
        cacheHit: tokensIn * 0.35,
        cacheMiss: tokensIn * 0.65,
        output: tokensOut,
      }).cny;
      priceBasis = 'deepseek_estimate';
    }
    if (estimatedCny != null && Number.isFinite(estimatedCny)) {
      estimatedCny = Math.round(estimatedCny * 100) / 100;
    } else {
      estimatedCny = null;
      priceBasis = 'none';
    }

    return {
      ...base,
      ready: true,
      providerName: primary.name,
      model: primary.model,
      secondaryCount,
      threeMinistriesActive,
      tokensIn,
      tokensOut,
      estimatedCny,
      priceBasis,
    };
  }

  private upsertJob(
    ownerId: string,
    job: GenerateJobDto,
    completedIds: number[] = [],
    failedIds: number[] = [],
  ) {
    this.db
      .prepare(
        `INSERT INTO generate_jobs
         (owner_id, bank_id, stage, scope, chapters_json, concurrency, reasoning_effort, use_three_ministries,
          total, done, ok, fail, conflict_count, cache_hit_tokens, cache_miss_tokens, output_tokens,
          completed_ids_json, failed_ids_json, message, error_message, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner_id, bank_id) DO UPDATE SET
           stage = excluded.stage,
           scope = excluded.scope,
           chapters_json = excluded.chapters_json,
           concurrency = excluded.concurrency,
           reasoning_effort = excluded.reasoning_effort,
           use_three_ministries = excluded.use_three_ministries,
           total = excluded.total,
           done = excluded.done,
           ok = excluded.ok,
           fail = excluded.fail,
           conflict_count = excluded.conflict_count,
           cache_hit_tokens = excluded.cache_hit_tokens,
           cache_miss_tokens = excluded.cache_miss_tokens,
           output_tokens = excluded.output_tokens,
           completed_ids_json = excluded.completed_ids_json,
           failed_ids_json = excluded.failed_ids_json,
           message = excluded.message,
           error_message = excluded.error_message,
           updated_at = excluded.updated_at`,
      )
      .run(
        ownerId,
        job.bankId,
        job.stage,
        job.scope,
        JSON.stringify(job.chapters),
        job.concurrency,
        job.reasoningEffort,
        job.useThreeMinistries ? 1 : 0,
        job.total,
        job.done,
        job.ok,
        job.fail,
        job.conflictCount,
        job.cacheHitTokens,
        job.cacheMissTokens,
        job.outputTokens,
        JSON.stringify(completedIds),
        JSON.stringify(failedIds),
        job.message,
        job.errorMessage,
        job.updatedAt,
      );
    this.emit(ownerId, job.bankId, 'progress', job);
  }

  async run(
    ownerId: string,
    input: {
      bankId: number;
      scope: GenerateScope;
      chapters?: string[];
      concurrency?: number;
      reasoningEffort?: ReasoningEffort;
      useThreeMinistries?: boolean;
      /** 只重跑指定题目（失败题精准重试），优先级高于 scope/chapters */
      questionIds?: number[];
    },
  ): Promise<GenerateJobDto> {
    // Verify bank ownership and disallow virtual groups
    const bankRow = this.db
      .prepare('SELECT id, is_group FROM banks WHERE owner_id = ? AND id = ?')
      .get(ownerId, input.bankId) as { id: number; is_group: number } | undefined;
    if (!bankRow || bankRow.is_group) {
      throw new Error('题库不存在或无法对合集直接批量生成');
    }

    const k = this.keyOf(ownerId, input.bankId);
    if (this.runningKeys.has(k)) {
      return this.getJob(ownerId, input.bankId)!;
    }

    this.pausedKeys.delete(k);
    this.runningKeys.add(k);

    try {
      const chapters = input.chapters ?? [];
      const rawConc = Number(input.concurrency ?? 3);
      const concurrency = Math.max(1, Math.min(6, Number.isFinite(rawConc) ? Math.floor(rawConc) : 3));
      const isMinimal = input.scope === 'MINIMAL';
      const reasoningEffort: ReasoningEffort = isMinimal ? 'off' : input.reasoningEffort ?? 'low';
      const useThreeMinistries = isMinimal ? false : Boolean(input.useThreeMinistries);
      const retryIds =
        Array.isArray(input.questionIds) && input.questionIds.length > 0
          ? [...new Set(input.questionIds.map((n) => Number(n)).filter((n) => Number.isFinite(n)))]
          : null;

      // Check if we are resuming a PAUSED job with matching scope + chapters (never for targeted retry)
      const prevRow = this.db
        .prepare('SELECT * FROM generate_jobs WHERE owner_id = ? AND bank_id = ?')
        .get(ownerId, input.bankId) as Record<string, unknown> | undefined;
      const prevChapters = prevRow
        ? (JSON.parse(String(prevRow.chapters_json || '[]')) as string[])
        : [];
      const sameChapters =
        [...prevChapters].sort().join('\u0000') === [...chapters].sort().join('\u0000');
      const isResumePaused =
        !retryIds &&
        Boolean(prevRow) &&
        String(prevRow!.stage) === 'PAUSED' &&
        String(prevRow!.scope) === input.scope &&
        sameChapters;

      const completedIds = new Set<number>();
      const failedIds = new Set<number>();
      if (isResumePaused && prevRow) {
        for (const id of parseIdList(prevRow.completed_ids_json)) completedIds.add(id);
        for (const id of parseIdList(prevRow.failed_ids_json)) failedIds.add(id);
      }

      let targets: QuestionDto[];
      if (retryIds) {
        const wanted = new Set(retryIds);
        targets = this.questionRepo
          .listByBank(ownerId, input.bankId)
          .filter((q) => wanted.has(q.id));
      } else {
        const allTargets = this.selectTargetQuestions(ownerId, input.bankId, input.scope, chapters);
        targets = isResumePaused
          ? allTargets.filter((q) => !completedIds.has(q.id))
          : allTargets;
      }

      const priorDone = isResumePaused ? Number(prevRow!.done ?? completedIds.size) : 0;
      const priorOk = isResumePaused ? Number(prevRow!.ok ?? completedIds.size) : 0;
      const priorConflictCount = isResumePaused ? Number(prevRow!.conflict_count ?? 0) : 0;
      const priorTotal = isResumePaused
        ? Math.max(Number(prevRow!.total ?? 0), priorDone + targets.length)
        : targets.length;

      const state: GenerateJobDto = {
        bankId: input.bankId,
        stage: targets.length === 0 ? 'COMPLETED' : 'RUNNING',
        scope: input.scope,
        chapters,
        concurrency,
        reasoningEffort,
        useThreeMinistries,
        total: priorTotal,
        done: priorDone,
        ok: priorOk,
        fail: failedIds.size,
        conflictCount: priorConflictCount,
        cacheHitTokens: isResumePaused ? Number(prevRow!.cache_hit_tokens ?? 0) : 0,
        cacheMissTokens: isResumePaused ? Number(prevRow!.cache_miss_tokens ?? 0) : 0,
        outputTokens: isResumePaused ? Number(prevRow!.output_tokens ?? 0) : 0,
        message:
          targets.length === 0
            ? retryIds
              ? '失败清单中的题目已不存在，无需重跑'
              : '所选范围内所有题目均已完成，无需重复生成'
            : retryIds
              ? `重跑失败题：共 ${targets.length} 题（只处理失败清单，已成功题目不会重复计费）`
              : isResumePaused
                ? `从断点继续批量生成，剩余 ${targets.length} 题（已完成 ${priorDone} 题）`
                : `开始批量生成，共 ${targets.length} 题（每批 ${BATCH_SIZE} 题）`,
        errorMessage: null,
        updatedAt: Date.now(),
        failedIds: [...failedIds],
      };

      this.upsertJob(ownerId, state, [...completedIds], [...failedIds]);
      if (targets.length === 0) {
        return state;
      }

      const batches: QuestionDto[][] = [];
      for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        batches.push(targets.slice(i, i + BATCH_SIZE));
      }

      const taskId = `gen_${input.bankId}_${Date.now()}`;
      let cursor = 0;

      const publish = (completedList = [...completedIds]) => {
        state.failedIds = [...failedIds];
        state.fail = failedIds.size;
        state.updatedAt = Date.now();
        this.upsertJob(ownerId, state, completedList, [...failedIds]);
      };

      const processBatch = async (batch: QuestionDto[]) => {
        if (this.pausedKeys.has(k)) return;
        const controller = new AbortController();
        const controllers = this.activeControllers.get(k) ?? new Set<AbortController>();
        controllers.add(controller);
        this.activeControllers.set(k, controllers);
        try {
          const { verdicts, usage } = await this.threeMinistries.solveBatch(ownerId, batch, {
            minimal: isMinimal,
            reasoningEffort,
            useThreeMinistries,
            taskId,
            signal: controller.signal,
          });

          state.cacheHitTokens += usage.cacheHit;
          state.cacheMissTokens += usage.cacheMiss;
          state.outputTokens += usage.output;

          for (const q of batch) {
            const v = verdicts.get(q.id);
            if (v) {
              const saved = this.threeMinistries.applyVerdictToQuestion(ownerId, q, v, {
                minimalSolved: isMinimal,
                deepSolved: false,
              });
              completedIds.add(q.id);
              failedIds.delete(q.id);
              state.ok++;
              if (!saved.answerVerified) state.conflictCount++;
            } else {
              failedIds.add(q.id);
            }
            state.done++;
          }
          state.message = `已完成 ${state.done}/${state.total} 题（已生成 ${state.ok}，答案冲突 ${state.conflictCount}，失败 ${failedIds.size}）`;
          publish();
        } catch (err) {
          if (controller.signal.aborted && this.pausedKeys.has(k)) return;
          for (const q of batch) failedIds.add(q.id);
          state.done += batch.length;
          state.errorMessage = (err as Error).message;
          state.message = `批次异常：${(err as Error).message}`;
          publish();
        } finally {
          controllers.delete(controller);
          if (controllers.size === 0) this.activeControllers.delete(k);
        }
      };

      // Send the first small batch by itself, then start the remaining requests concurrently.
      if (batches.length > 0) {
        await processBatch(batches[0]);
        cursor = 1;
      }

      const workers = Array.from(
        { length: Math.min(concurrency, Math.max(0, batches.length - cursor)) },
        async () => {
          while (cursor < batches.length && !this.pausedKeys.has(k)) {
            const next = batches[cursor++];
            await processBatch(next);
          }
        },
      );
      await Promise.all(workers);

      if (this.pausedKeys.has(k)) {
        state.stage = 'PAUSED';
        state.message = `已暂停（${state.done}/${state.total}），继续时自动跳过已完成题`;
      } else if (state.ok === 0 && state.fail > 0) {
        state.stage = 'FAILED';
        state.message = `生成失败：${state.fail} 题未成功（保留失败清单，可只重跑失败题）`;
      } else {
        state.stage = 'COMPLETED';
        state.message = `生成完成：已生成 ${state.ok} 题，答案冲突 ${state.conflictCount} 题，失败 ${state.fail} 题`;
      }
      state.updatedAt = Date.now();
      state.failedIds = [...failedIds];
      this.upsertJob(ownerId, state, state.stage === 'PAUSED' ? [...completedIds] : [], [...failedIds]);
      return state;
    } finally {
      this.runningKeys.delete(k);
      this.pausedKeys.delete(k);
    }
  }
}
