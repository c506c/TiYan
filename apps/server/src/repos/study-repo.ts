import crypto from 'node:crypto';
import {
  judgeAnswer,
  shuffleCaseAtomic,
  StudyFilterSchema,
  type QuestionDto,
  type StudyFilter,
  type StudyMode,
} from '@tiyan/shared';
import type { AppDb } from '../db/database.js';
import type { BankRepo } from './bank-repo.js';
import type { QuestionRepo } from './question-repo.js';

export function computeFilterHash(filter?: Partial<StudyFilter>): string {
  const parsed = StudyFilterSchema.parse(filter ?? {});
  const canonical = {
    bankIds: [...parsed.bankIds].sort((a, b) => a - b),
    chapters: [...parsed.chapters].sort(),
    types: [...parsed.types].sort(),
    subtypes: [...parsed.subtypes].sort(),
    status: parsed.status,
    questionIds: [...parsed.questionIds],
  };
  return crypto.createHash('sha1').update(JSON.stringify(canonical)).digest('hex');
}

interface ProgressRow {
  owner_id: string;
  bank_id: number;
  mode: string;
  filter_hash: string;
  filter_json: string;
  current_index: number;
  round_id: string;
  locked_question_ids_json: string;
  random_order_json: string | null;
  updated_at: number;
}

export class StudyRepo {
  constructor(
    private readonly db: AppDb,
    private readonly bankRepo: BankRepo,
    private readonly questionRepo: QuestionRepo,
  ) {}

  startOrResumeSession(
    ownerId: string,
    input: { bankId: number; mode: StudyMode; filter?: Partial<StudyFilter>; reset?: boolean },
  ): {
    roundId: string;
    mode: StudyMode;
    currentIndex: number;
    questions: QuestionDto[];
    roundAnswers: Record<number, { userAnswer: string; correct: boolean | null; assisted: boolean }>;
  } {
    const bank = this.bankRepo.getBank(ownerId, input.bankId);
    if (!bank) {
      throw new Error('题库不存在');
    }

    const normalizedFilter = StudyFilterSchema.parse(input.filter ?? {});
    const filterHash = computeFilterHash(normalizedFilter);
    const filterJson = JSON.stringify(normalizedFilter);

    const existing = this.db
      .prepare(
        `SELECT * FROM study_progress
         WHERE owner_id = ? AND bank_id = ? AND mode = ? AND filter_hash = ?`,
      )
      .get(ownerId, input.bankId, input.mode, filterHash) as ProgressRow | undefined;

    let roundId: string;
    let currentIndex: number;
    let lockedIds: number[];

    if (existing && !input.reset) {
      roundId = existing.round_id;
      currentIndex = existing.current_index;
      lockedIds = JSON.parse(existing.locked_question_ids_json || '[]') as number[];
    } else {
      const filteredIds = this.bankRepo.getFilteredQuestionIds(
        ownerId,
        input.bankId,
        normalizedFilter,
      );
      if (input.mode === 'RANDOM') {
        const qs = this.questionRepo.getByIds(ownerId, filteredIds);
        lockedIds = shuffleCaseAtomic(qs).map((q) => q.id);
      } else {
        lockedIds = filteredIds;
      }
      roundId = crypto.randomUUID();
      currentIndex = 0;
      const now = Date.now();
      this.db
        .prepare(
          `INSERT INTO study_progress
           (owner_id, bank_id, mode, filter_hash, filter_json, current_index, round_id, locked_question_ids_json, random_order_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (owner_id, bank_id, mode, filter_hash) DO UPDATE SET
             filter_json = excluded.filter_json,
             current_index = excluded.current_index,
             round_id = excluded.round_id,
             locked_question_ids_json = excluded.locked_question_ids_json,
             random_order_json = excluded.random_order_json,
             updated_at = excluded.updated_at`,
        )
        .run(
          ownerId,
          input.bankId,
          input.mode,
          filterHash,
          filterJson,
          currentIndex,
          roundId,
          JSON.stringify(lockedIds),
          input.mode === 'RANDOM' ? JSON.stringify(lockedIds) : null,
          now,
        );
    }

    const questions = this.questionRepo.getByIds(ownerId, lockedIds);
    const boundedIndex = Math.min(currentIndex, Math.max(0, questions.length - 1));

    // Restore latest answer per question for this roundId
    const attemptRows = this.db
      .prepare(
        `SELECT question_id, user_answer, correct, correct_known, assisted, answered_at, id
         FROM attempt_records
         WHERE owner_id = ? AND run_id = ?
         ORDER BY answered_at ASC, id ASC`,
      )
      .all(ownerId, roundId) as {
      question_id: number;
      user_answer: string;
      correct: number;
      correct_known: number;
      assisted: number;
    }[];

    const roundAnswers: Record<
      number,
      { userAnswer: string; correct: boolean | null; assisted: boolean }
    > = {};
    for (const row of attemptRows) {
      roundAnswers[row.question_id] = {
        userAnswer: row.user_answer,
        correct: row.correct_known ? Boolean(row.correct) : null,
        assisted: Boolean(row.assisted),
      };
    }

    return {
      roundId,
      mode: input.mode,
      currentIndex: boundedIndex,
      questions,
      roundAnswers,
    };
  }

  updateCursor(
    ownerId: string,
    input: { bankId: number; mode: StudyMode; filter?: Partial<StudyFilter>; currentIndex: number },
  ): void {
    const filterHash = computeFilterHash(input.filter);
    this.db
      .prepare(
        `UPDATE study_progress
         SET current_index = ?, updated_at = ?
         WHERE owner_id = ? AND bank_id = ? AND mode = ? AND filter_hash = ?`,
      )
      .run(Math.max(0, input.currentIndex), Date.now(), ownerId, input.bankId, input.mode, filterHash);
  }

  getLatestProgress(ownerId: string): {
    bankId: number;
    bankName: string;
    mode: StudyMode;
    currentIndex: number;
    total: number;
    filter: StudyFilter;
    updatedAt: number;
  } | null {
    const row = this.db
      .prepare(
        `SELECT sp.*, b.name AS bank_name
         FROM study_progress sp
         JOIN banks b ON b.id = sp.bank_id
         WHERE sp.owner_id = ?
         ORDER BY sp.updated_at DESC
         LIMIT 1`,
      )
      .get(ownerId) as (ProgressRow & { bank_name: string }) | undefined;
    if (!row) return null;
    const ids = JSON.parse(row.locked_question_ids_json || '[]') as number[];
    return {
      bankId: row.bank_id,
      bankName: row.bank_name,
      mode: row.mode as StudyMode,
      currentIndex: row.current_index,
      total: ids.length,
      filter: StudyFilterSchema.parse(JSON.parse(row.filter_json || '{}')),
      updatedAt: row.updated_at,
    };
  }

  submitAnswer(
    ownerId: string,
    input: {
      questionId: number;
      mode: StudyMode;
      userAnswer: string;
      selfRated?: boolean;
      selfCorrect?: boolean;
      runId?: string | null;
      durationMs?: number;
      isRebrush?: boolean;
      deferMastered?: boolean;
      /** 背题模式 / 提前查看答案后作答：只记录练习轨迹，不计入正确率、错题本与掌握度 */
      assisted?: boolean;
    },
  ): {
    correct: boolean;
    correctKnown: boolean;
    selfRated: boolean;
    assisted: boolean;
    attemptId: number;
  } {
    const question = this.questionRepo.getById(ownerId, input.questionId);
    if (!question) throw new Error('题目不存在');

    const now = Date.now();
    let correct = false;
    let correctKnown = false;
    const selfRated = Boolean(input.selfRated);
    const assisted = Boolean(input.assisted);

    if (selfRated && typeof input.selfCorrect === 'boolean') {
      correct = input.selfCorrect;
      correctKnown = true;
    } else {
      const judged = judgeAnswer(question, input.userAnswer);
      correct = judged.correct;
      correctKnown = judged.correctKnown;
    }

    const attemptId = this.db.transaction(() => {
      // Real child question.bankId is ALWAYS the owner of learning records (virtual group attribution safety)
      const res = this.db
        .prepare(
          `INSERT INTO attempt_records
           (owner_id, bank_id, question_id, mode, user_answer, correct, correct_known, self_rated, run_id, duration_ms, answered_at, assisted)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          ownerId,
          question.bankId,
          question.id,
          input.mode,
          input.userAnswer,
          correct ? 1 : 0,
          correctKnown ? 1 : 0,
          selfRated ? 1 : 0,
          input.runId ?? null,
          Math.max(0, input.durationMs ?? 0),
          now,
          assisted ? 1 : 0,
        );

      if (correctKnown && !assisted) {
        this.applyWrongbookEffect(ownerId, question.bankId, question.id, {
          correct,
          now,
          isRebrush: Boolean(input.isRebrush),
          deferMastered: Boolean(input.deferMastered),
        });
      }

      return Number(res.lastInsertRowid);
    });

    return { correct, correctKnown, selfRated, assisted, attemptId };
  }

  applyWrongbookEffect(
    ownerId: string,
    bankId: number,
    questionId: number,
    opts: { correct: boolean; now: number; isRebrush: boolean; deferMastered: boolean },
  ): void {
    const existing = this.db
      .prepare('SELECT * FROM wrong_records WHERE owner_id = ? AND question_id = ?')
      .get(ownerId, questionId) as
      | { wrong_count: number; rebrush_failed: number; flagged: number }
      | undefined;

    if (!opts.correct) {
      if (existing) {
        this.db
          .prepare(
            `UPDATE wrong_records
             SET wrong_count = wrong_count + 1,
                 last_wrong_at = ?,
                 mastered = 0,
                 rebrush_failed = ?
             WHERE owner_id = ? AND question_id = ?`,
          )
          .run(
            opts.now,
            existing.rebrush_failed || opts.isRebrush ? 1 : 0,
            ownerId,
            questionId,
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO wrong_records (owner_id, question_id, bank_id, wrong_count, last_wrong_at, mastered, flagged, rebrush_failed)
             VALUES (?, ?, ?, 1, ?, 0, 0, ?)`,
          )
          .run(ownerId, questionId, bankId, opts.now, opts.isRebrush ? 1 : 0);
      }
    } else if (existing && !opts.deferMastered) {
      this.db
        .prepare('UPDATE wrong_records SET mastered = 1 WHERE owner_id = ? AND question_id = ?')
        .run(ownerId, questionId);
    }
  }

  toggleFavorite(ownerId: string, questionId: number): { favorite: boolean } {
    const q = this.questionRepo.getById(ownerId, questionId);
    if (!q) throw new Error('题目不存在');
    const existing = this.db
      .prepare('SELECT 1 FROM favorites WHERE owner_id = ? AND question_id = ?')
      .get(ownerId, questionId);
    if (existing) {
      this.db
        .prepare('DELETE FROM favorites WHERE owner_id = ? AND question_id = ?')
        .run(ownerId, questionId);
      return { favorite: false };
    }
    this.db
      .prepare('INSERT INTO favorites (owner_id, question_id, bank_id, created_at) VALUES (?, ?, ?, ?)')
      .run(ownerId, questionId, q.bankId, Date.now());
    return { favorite: true };
  }

  toggleKill(ownerId: string, questionId: number): { killed: boolean } {
    const q = this.questionRepo.getById(ownerId, questionId);
    if (!q) throw new Error('题目不存在');
    const existing = this.db
      .prepare('SELECT 1 FROM kill_records WHERE owner_id = ? AND question_id = ?')
      .get(ownerId, questionId);
    if (existing) {
      this.db
        .prepare('DELETE FROM kill_records WHERE owner_id = ? AND question_id = ?')
        .run(ownerId, questionId);
      return { killed: false };
    }
    this.db
      .prepare('INSERT INTO kill_records (owner_id, question_id, bank_id, killed_at) VALUES (?, ?, ?, ?)')
      .run(ownerId, questionId, q.bankId, Date.now());
    return { killed: true };
  }

  updateWrongRecord(
    ownerId: string,
    questionId: number,
    patch: { mastered?: boolean; flagged?: boolean; remove?: boolean },
  ): { ok: boolean } {
    if (patch.remove) {
      this.db
        .prepare('DELETE FROM wrong_records WHERE owner_id = ? AND question_id = ?')
        .run(ownerId, questionId);
      return { ok: true };
    }

    const q = this.questionRepo.getById(ownerId, questionId);
    if (!q) throw new Error('题目不存在');

    const existing = this.db
      .prepare('SELECT mastered, flagged FROM wrong_records WHERE owner_id = ? AND question_id = ?')
      .get(ownerId, questionId) as { mastered: number; flagged: number } | undefined;

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO wrong_records (owner_id, question_id, bank_id, wrong_count, last_wrong_at, mastered, flagged, rebrush_failed)
           VALUES (?, ?, ?, 1, ?, ?, ?, 0)`,
        )
        .run(
          ownerId,
          questionId,
          q.bankId,
          Date.now(),
          patch.mastered ? 1 : 0,
          patch.flagged ? 1 : 0,
        );
      return { ok: true };
    }

    this.db
      .prepare('UPDATE wrong_records SET mastered = ?, flagged = ? WHERE owner_id = ? AND question_id = ?')
      .run(
        patch.mastered !== undefined ? (patch.mastered ? 1 : 0) : existing.mastered,
        patch.flagged !== undefined ? (patch.flagged ? 1 : 0) : existing.flagged,
        ownerId,
        questionId,
      );
    return { ok: true };
  }

  listWrongbook(
    ownerId: string,
    tab: 'unmastered' | 'mastered' | 'flagged' | 'favorites' | 'killed',
  ): {
    counts: Record<'unmastered' | 'mastered' | 'flagged' | 'favorites' | 'killed', number>;
    items: (QuestionDto & { bankName: string })[];
  } {
    const counts = {
      unmastered: (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM wrong_records wr
             WHERE wr.owner_id = ? AND wr.mastered = 0
               AND NOT EXISTS (SELECT 1 FROM kill_records kr WHERE kr.owner_id = wr.owner_id AND kr.question_id = wr.question_id)`,
          )
          .get(ownerId) as { c: number }
      ).c,
      mastered: (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM wrong_records wr
             WHERE wr.owner_id = ? AND wr.mastered = 1
               AND NOT EXISTS (SELECT 1 FROM kill_records kr WHERE kr.owner_id = wr.owner_id AND kr.question_id = wr.question_id)`,
          )
          .get(ownerId) as { c: number }
      ).c,
      flagged: (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM wrong_records wr
             WHERE wr.owner_id = ? AND wr.flagged = 1
               AND NOT EXISTS (SELECT 1 FROM kill_records kr WHERE kr.owner_id = wr.owner_id AND kr.question_id = wr.question_id)`,
          )
          .get(ownerId) as { c: number }
      ).c,
      favorites: (
        this.db
          .prepare('SELECT COUNT(*) AS c FROM favorites WHERE owner_id = ?')
          .get(ownerId) as { c: number }
      ).c,
      killed: (
        this.db
          .prepare('SELECT COUNT(*) AS c FROM kill_records WHERE owner_id = ?')
          .get(ownerId) as { c: number }
      ).c,
    };

    let idSql = '';
    if (tab === 'unmastered') {
      idSql = `
        SELECT wr.question_id AS id, b.name AS bank_name
        FROM wrong_records wr
        JOIN banks b ON b.id = wr.bank_id
        WHERE wr.owner_id = ? AND wr.mastered = 0
          AND NOT EXISTS (SELECT 1 FROM kill_records kr WHERE kr.owner_id = wr.owner_id AND kr.question_id = wr.question_id)
        ORDER BY wr.rebrush_failed DESC, wr.flagged DESC, wr.last_wrong_at DESC
      `;
    } else if (tab === 'mastered') {
      idSql = `
        SELECT wr.question_id AS id, b.name AS bank_name
        FROM wrong_records wr
        JOIN banks b ON b.id = wr.bank_id
        WHERE wr.owner_id = ? AND wr.mastered = 1
          AND NOT EXISTS (SELECT 1 FROM kill_records kr WHERE kr.owner_id = wr.owner_id AND kr.question_id = wr.question_id)
        ORDER BY wr.last_wrong_at DESC
      `;
    } else if (tab === 'flagged') {
      idSql = `
        SELECT wr.question_id AS id, b.name AS bank_name
        FROM wrong_records wr
        JOIN banks b ON b.id = wr.bank_id
        WHERE wr.owner_id = ? AND wr.flagged = 1
          AND NOT EXISTS (SELECT 1 FROM kill_records kr WHERE kr.owner_id = wr.owner_id AND kr.question_id = wr.question_id)
        ORDER BY wr.rebrush_failed DESC, wr.last_wrong_at DESC
      `;
    } else if (tab === 'favorites') {
      idSql = `
        SELECT fav.question_id AS id, b.name AS bank_name
        FROM favorites fav
        JOIN banks b ON b.id = fav.bank_id
        WHERE fav.owner_id = ?
        ORDER BY fav.created_at DESC
      `;
    } else {
      idSql = `
        SELECT kr.question_id AS id, b.name AS bank_name
        FROM kill_records kr
        JOIN banks b ON b.id = kr.bank_id
        WHERE kr.owner_id = ?
        ORDER BY kr.killed_at DESC
      `;
    }

    const idRows = this.db.prepare(idSql).all(ownerId) as { id: number; bank_name: string }[];
    const bankNameMap = new Map(idRows.map((r) => [r.id, r.bank_name]));
    const qs = this.questionRepo.getByIds(
      ownerId,
      idRows.map((r) => r.id),
    );
    const items = qs.map((q) => ({ ...q, bankName: bankNameMap.get(q.id) ?? '' }));

    return { counts, items };
  }
}
