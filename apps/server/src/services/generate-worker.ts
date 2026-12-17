import type { GenerateScope, QuestionDto, ReasoningEffort } from '@tiyan/shared';
import type { AppDb } from '../db/database.js';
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
  cacheHitTokens: number;
  cacheMissTokens: number;
  outputTokens: number;
  message: string | null;
  errorMessage: string | null;
  updatedAt: number;
}

type SseListener = (event: { type: string; data: unknown }) => void;

const BATCH_SIZE = 12;

export class GenerateWorker {
  private readonly pausedKeys = new Set<string>();
  private readonly runningKeys = new Set<string>();
  private readonly listeners = new Map<string, Set<SseListener>>();

  constructor(
    private readonly db: AppDb,
    private readonly questionRepo: QuestionRepo,
    private readonly threeMinistries: ThreeMinistriesService,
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
    this.pausedKeys.add(this.keyOf(ownerId, bankId));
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
      cacheHitTokens: Number(row.cache_hit_tokens ?? 0),
      cacheMissTokens: Number(row.cache_miss_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      message: (row.message as string | null) ?? null,
      errorMessage: (row.error_message as string | null) ?? null,
      updatedAt: Number(row.updated_at),
    };
  }

  private selectTargetQuestions(
    ownerId: string,
    bankId: number,
    scope: GenerateScope,
    chapters: string[],
  ): QuestionDto[] {
    let all = this.questionRepo.listByBank(ownerId, bankId);
    if (chapters.length > 0) {
      const set = new Set(chapters);
      all = all.filter((q) => set.has(q.chapter?.trim() || '未分章节'));
    }

    if (scope === 'MISSING' || scope === 'MINIMAL') {
      return all.filter((q) => !q.answer?.trim());
    }
    if (scope === 'BROKEN') {
      return all.filter((q) => Boolean(q.answer?.trim()) && (!q.analysis?.trim() || q.minimalSolved));
    }
    return all;
  }

  private upsertJob(ownerId: string, job: GenerateJobDto, completedIds: number[] = []) {
    this.db
      .prepare(
        `INSERT INTO generate_jobs
         (owner_id, bank_id, stage, scope, chapters_json, concurrency, reasoning_effort, use_three_ministries,
          total, done, ok, fail, cache_hit_tokens, cache_miss_tokens, output_tokens, completed_ids_json, message, error_message, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
           cache_hit_tokens = excluded.cache_hit_tokens,
           cache_miss_tokens = excluded.cache_miss_tokens,
           output_tokens = excluded.output_tokens,
           completed_ids_json = excluded.completed_ids_json,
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
        job.cacheHitTokens,
        job.cacheMissTokens,
        job.outputTokens,
        JSON.stringify(completedIds),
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

    const chapters = input.chapters ?? [];
    const rawConc = Number(input.concurrency ?? 3);
    const concurrency = Math.max(1, Math.min(6, Number.isFinite(rawConc) ? Math.floor(rawConc) : 3));
    const isMinimal = input.scope === 'MINIMAL';
    const reasoningEffort: ReasoningEffort = isMinimal ? 'off' : input.reasoningEffort ?? 'low';
    const useThreeMinistries = isMinimal ? false : Boolean(input.useThreeMinistries);

    // Check if we are resuming a PAUSED job with matching scope + chapters
    const prevRow = this.db
      .prepare('SELECT * FROM generate_jobs WHERE owner_id = ? AND bank_id = ?')
      .get(ownerId, input.bankId) as Record<string, unknown> | undefined;
    const prevChapters = prevRow
      ? (JSON.parse(String(prevRow.chapters_json || '[]')) as string[])
      : [];
    const sameChapters =
      [...prevChapters].sort().join('\u0000') === [...chapters].sort().join('\u0000');
    const isResumePaused =
      Boolean(prevRow) &&
      String(prevRow!.stage) === 'PAUSED' &&
      String(prevRow!.scope) === input.scope &&
      sameChapters;

    const completedIds = new Set<number>();
    if (isResumePaused && prevRow?.completed_ids_json) {
      try {
        const arr = JSON.parse(String(prevRow.completed_ids_json));
        if (Array.isArray(arr)) {
          for (const id of arr) {
            if (typeof id === 'number') completedIds.add(id);
          }
        }
      } catch {
        // ignore malformed checkpoint
      }
    }

    const allTargets = this.selectTargetQuestions(ownerId, input.bankId, input.scope, chapters);
    const targets = isResumePaused
      ? allTargets.filter((q) => !completedIds.has(q.id))
      : allTargets;

    const priorDone = isResumePaused ? Number(prevRow!.done ?? completedIds.size) : 0;
    const priorOk = isResumePaused ? Number(prevRow!.ok ?? completedIds.size) : 0;
    const priorFail = isResumePaused ? Number(prevRow!.fail ?? 0) : 0;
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
      fail: priorFail,
      cacheHitTokens: isResumePaused ? Number(prevRow!.cache_hit_tokens ?? 0) : 0,
      cacheMissTokens: isResumePaused ? Number(prevRow!.cache_miss_tokens ?? 0) : 0,
      outputTokens: isResumePaused ? Number(prevRow!.output_tokens ?? 0) : 0,
      message:
        targets.length === 0
          ? '所选范围内所有题目均已完成，无需重复生成'
          : isResumePaused
            ? `从断点继续批量生成，剩余 ${targets.length} 题（已完成 ${priorDone} 题）`
            : `开始批量生成，共 ${targets.length} 题（每批 ${BATCH_SIZE} 题）`,
      errorMessage: null,
      updatedAt: Date.now(),
    };

    this.upsertJob(ownerId, state, [...completedIds]);
    if (targets.length === 0) {
      this.runningKeys.delete(k);
      return state;
    }

    try {
      const batches: QuestionDto[][] = [];
      for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        batches.push(targets.slice(i, i + BATCH_SIZE));
      }

      const taskId = `gen_${input.bankId}_${Date.now()}`;
      let cursor = 0;

      const processBatch = async (batch: QuestionDto[]) => {
        if (this.pausedKeys.has(k)) return;
        try {
          const { verdicts, usage } = await this.threeMinistries.solveBatch(ownerId, batch, {
            minimal: isMinimal,
            reasoningEffort,
            useThreeMinistries,
            taskId,
          });

          state.cacheHitTokens += usage.cacheHit;
          state.cacheMissTokens += usage.cacheMiss;
          state.outputTokens += usage.output;

          for (const q of batch) {
            const v = verdicts.get(q.id);
            if (v) {
              this.threeMinistries.applyVerdictToQuestion(ownerId, q, v, {
                minimalSolved: isMinimal,
                deepSolved: false,
              });
              completedIds.add(q.id);
              state.ok++;
            } else {
              state.fail++;
            }
            state.done++;
          }
          state.message = `已完成 ${state.done}/${state.total} 题（成功 ${state.ok}，失败 ${state.fail}）`;
          state.updatedAt = Date.now();
          this.upsertJob(ownerId, state, [...completedIds]);
        } catch (err) {
          state.fail += batch.length;
          state.done += batch.length;
          state.errorMessage = (err as Error).message;
          state.message = `批次异常：${(err as Error).message}`;
          state.updatedAt = Date.now();
          this.upsertJob(ownerId, state, [...completedIds]);
        }
      };

      // Warm-up batch 0 alone for prefix cache, then concurrency pool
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
      } else {
        state.stage = 'COMPLETED';
        state.message = `生成完成：成功 ${state.ok} 题，失败 ${state.fail} 题`;
      }
      state.updatedAt = Date.now();
      this.upsertJob(ownerId, state, state.stage === 'PAUSED' ? [...completedIds] : []);
      return state;
    } finally {
      this.runningKeys.delete(k);
      this.pausedKeys.delete(k);
    }
  }
}
