import crypto from 'node:crypto';
import {
  judgeAnswer,
  sampleCaseAtomic,
  StudyFilterSchema,
  type QuestionDto,
  type StudyFilter,
} from '@tiyan/shared';
import type { AppDb } from '../db/database.js';
import type { BankRepo } from './bank-repo.js';
import type { QuestionRepo } from './question-repo.js';
import type { StudyRepo } from './study-repo.js';

interface ExamAnswerEntry {
  userAnswer: string;
  durationMs: number;
  correct: boolean;
  correctKnown: boolean;
  selfRated: boolean;
  /** 交卷时未作答的题目：不算答错、不进错题本、不计入正确率分母。 */
  unanswered?: boolean;
}

interface ExamRunRow {
  id: string;
  owner_id: string;
  bank_id: number;
  bank_name: string;
  filter_json: string;
  question_ids_json: string;
  answers_json: string;
  status: string;
  total_count: number;
  graded_count: number;
  correct_count: number;
  score: number;
  duration_ms: number;
  created_at: number;
  submitted_at: number | null;
  current_index: number;
}

export interface ExamDraftEntry {
  userAnswer: string;
  durationMs?: number;
}

function countAnswered(raw: unknown): number {
  try {
    const map = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw;
    if (!map || typeof map !== 'object') return 0;
    return Object.values(map as Record<string, unknown>).filter((v) => {
      if (typeof v === 'string') return v.trim().length > 0;
      if (v && typeof v === 'object') {
        const ua = (v as { userAnswer?: unknown }).userAnswer;
        return typeof ua === 'string' && ua.trim().length > 0;
      }
      return false;
    }).length;
  } catch {
    return 0;
  }
}

const SUBJECTIVE_TYPES = new Set(['FILL', 'SHORT_ANSWER', 'TERM']);

export class ExamRepo {
  constructor(
    private readonly db: AppDb,
    private readonly bankRepo: BankRepo,
    private readonly questionRepo: QuestionRepo,
    private readonly studyRepo: StudyRepo,
  ) {}

  createExam(
    ownerId: string,
    input: { bankId: number; filter?: Partial<StudyFilter>; count?: number },
  ): {
    id: string;
    bankId: number;
    bankName: string;
    questions: QuestionDto[];
    createdAt: number;
  } {
    const bank = this.bankRepo.getBank(ownerId, input.bankId);
    if (!bank) throw new Error('题库不存在');

    const normalizedFilter = StudyFilterSchema.parse(input.filter ?? {});
    const filteredIds = this.bankRepo.getFilteredQuestionIds(ownerId, input.bankId, normalizedFilter);
    const allQs = this.questionRepo.getByIds(ownerId, filteredIds);
    const selectedQs =
      input.count && input.count > 0 && input.count < allQs.length
        ? sampleCaseAtomic(allQs, input.count)
        : allQs;

    const id = crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO exam_runs
         (id, owner_id, bank_id, bank_name, filter_json, question_ids_json, answers_json, status, total_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, '{}', 'IN_PROGRESS', ?, ?)`,
      )
      .run(
        id,
        ownerId,
        bank.id,
        bank.name,
        JSON.stringify(normalizedFilter),
        JSON.stringify(selectedQs.map((q) => q.id)),
        selectedQs.length,
        now,
      );

    return {
      id,
      bankId: bank.id,
      bankName: bank.name,
      questions: selectedQs,
      createdAt: now,
    };
  }

  getExam(ownerId: string, runId: string) {
    const row = this.db
      .prepare('SELECT * FROM exam_runs WHERE owner_id = ? AND id = ?')
      .get(ownerId, runId) as ExamRunRow | undefined;
    if (!row) return null;
    const ids = JSON.parse(row.question_ids_json || '[]') as number[];
    const questions = this.questionRepo.getByIds(ownerId, ids);
    return {
      id: row.id,
      bankId: row.bank_id,
      bankName: row.bank_name,
      status: row.status,
      durationMs: row.duration_ms,
      currentIndex: row.current_index ?? 0,
      createdAt: row.created_at,
      submittedAt: row.submitted_at,
      questions,
      answers: JSON.parse(row.answers_json || '{}') as Record<string, ExamDraftEntry>,
    };
  }

  /**
   * 保存考试草稿：只写回题号、作答字母与每题用时，不做判分、不写 attempt_records。
   * 刷新/关闭/崩溃后可恢复整张卷子与计时。
   */
  saveDraft(
    ownerId: string,
    runId: string,
    input: {
      answers: Record<string, ExamDraftEntry>;
      durationMs: number;
      currentIndex?: number;
    },
  ): { ok: true; updatedAt: number } {
    const row = this.db
      .prepare('SELECT id, status, question_ids_json FROM exam_runs WHERE owner_id = ? AND id = ?')
      .get(ownerId, runId) as { id: string; status: string; question_ids_json: string } | undefined;
    if (!row) throw new Error('测试卷不存在');
    if (row.status === 'SUBMITTED') throw new Error('该试卷已交卷，不能再保存草稿');

    const validIds = new Set<number>(JSON.parse(row.question_ids_json || '[]') as number[]);
    const clean: Record<string, { userAnswer: string; durationMs: number }> = {};
    for (const [k, v] of Object.entries(input.answers)) {
      const qid = Number(k);
      if (!validIds.has(qid) || !v || typeof v.userAnswer !== 'string') continue;
      clean[String(qid)] = {
        userAnswer: v.userAnswer.slice(0, 4000),
        durationMs: Math.max(0, Math.round(Number(v.durationMs ?? 0) || 0)),
      };
    }
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE exam_runs
         SET answers_json = ?, duration_ms = ?, current_index = ?
         WHERE owner_id = ? AND id = ? AND status = 'IN_PROGRESS'`,
      )
      .run(
        JSON.stringify(clean),
        Math.max(0, Math.round(Number(input.durationMs) || 0)),
        Math.max(0, Math.round(Number(input.currentIndex) || 0)),
        ownerId,
        runId,
      );
    return { ok: true, updatedAt: now };
  }

  submitExam(
    ownerId: string,
    runId: string,
    input: {
      durationMs: number;
      answers: Record<string, { userAnswer: string; durationMs?: number }>;
    },
  ) {
    const row = this.db
      .prepare('SELECT * FROM exam_runs WHERE owner_id = ? AND id = ?')
      .get(ownerId, runId) as ExamRunRow | undefined;
    if (!row) throw new Error('测试卷不存在');
    if (row.status === 'SUBMITTED') throw new Error('该试卷已交卷，不能重复提交');

    const ids = JSON.parse(row.question_ids_json || '[]') as number[];
    const questions = this.questionRepo.getByIds(ownerId, ids);
    const now = Date.now();

    const evaluated: Record<string, ExamAnswerEntry> = {};
    let gradedCount = 0;
    let correctCount = 0;
    let unansweredCount = 0;

    this.db.transaction(() => {
      for (const q of questions) {
        const rawEntry = input.answers[String(q.id)];
        const userAnswer = rawEntry?.userAnswer ?? '';
        const itemDuration = Math.max(0, rawEntry?.durationMs ?? 0);

        let correct = false;
        let correctKnown = false;
        const isSubjective = SUBJECTIVE_TYPES.has(q.type);
        // 只要交卷时没有作答，就标记为未作答（与题型、是否有参考答案无关）。
        // 未作答题不计入正确率、不进错题本。
        const unanswered = !userAnswer.trim();

        if (!unanswered && isSubjective) {
          // Subjective questions stay ungraded until user clicks self-grade in Exam Report
          correct = false;
          correctKnown = false;
        } else if (!unanswered && q.answer && q.answer.trim()) {
          const judged = judgeAnswer(q, userAnswer);
          correct = judged.correct;
          correctKnown = judged.correctKnown;
        }

        if (unanswered) unansweredCount++;
        if (correctKnown) {
          gradedCount++;
          if (correct) correctCount++;
        }

        evaluated[String(q.id)] = {
          userAnswer,
          durationMs: itemDuration,
          correct,
          correctKnown,
          selfRated: false,
          unanswered,
        };

        // 未作答题目不写入 attempt_records：避免把空白题计入「已刷 / 累计题数」与热力图
        if (!unanswered) {
          this.db
            .prepare(
              `INSERT INTO attempt_records
               (owner_id, bank_id, question_id, mode, user_answer, correct, correct_known, self_rated, run_id, duration_ms, answered_at)
               VALUES (?, ?, ?, 'EXAM', ?, ?, ?, 0, ?, ?, ?)`,
            )
            .run(
              ownerId,
              q.bankId,
              q.id,
              userAnswer,
              correct ? 1 : 0,
              correctKnown ? 1 : 0,
              runId,
              itemDuration,
              now,
            );
        }

        if (correctKnown) {
          this.studyRepo.applyWrongbookEffect(ownerId, q.bankId, q.id, {
            correct,
            now,
            isRebrush: false,
            deferMastered: false,
          });
        }
      }

      const score =
        questions.length > 0 ? Math.round((correctCount / questions.length) * 1000) / 10 : 0;

      this.db
        .prepare(
          `UPDATE exam_runs
           SET answers_json = ?, status = 'SUBMITTED', total_count = ?, graded_count = ?,
               correct_count = ?, score = ?, duration_ms = ?, submitted_at = ?, current_index = 0
           WHERE owner_id = ? AND id = ?`,
        )
        .run(
          JSON.stringify(evaluated),
          questions.length,
          gradedCount,
          correctCount,
          score,
          Math.max(0, input.durationMs),
          now,
          ownerId,
          runId,
        );
    });

    return this.getExamReport(ownerId, runId)!;
  }

  selfGradeExamItem(
    ownerId: string,
    runId: string,
    input: { questionId: number; correct: boolean },
  ) {
    const row = this.db
      .prepare('SELECT * FROM exam_runs WHERE owner_id = ? AND id = ?')
      .get(ownerId, runId) as ExamRunRow | undefined;
    if (!row) throw new Error('测试卷不存在');
    if (row.status !== 'SUBMITTED') throw new Error('测试卷尚未交卷，无法自评');

    const examIds = new Set<number>(JSON.parse(row.question_ids_json || '[]') as number[]);
    if (!examIds.has(input.questionId)) throw new Error('该题目不属于本试卷');

    const question = this.questionRepo.getById(ownerId, input.questionId);
    if (!question) throw new Error('题目不存在');

    const answers = JSON.parse(row.answers_json || '{}') as Record<string, ExamAnswerEntry>;
    const key = String(input.questionId);
    const prev = answers[key] ?? {
      userAnswer: '',
      durationMs: 0,
      correct: false,
      correctKnown: false,
      selfRated: false,
    };
    if (prev.unanswered) throw new Error('未作答的题目不可自评');
    if (!prev.userAnswer?.trim()) throw new Error('未作答的题目不可自评');

    answers[key] = {
      ...prev,
      correct: input.correct,
      correctKnown: true,
      selfRated: true,
      unanswered: false,
    };

    const allEntries = Object.values(answers);
    const gradedCount = allEntries.filter((e) => e.correctKnown).length;
    const correctCount = allEntries.filter((e) => e.correctKnown && e.correct).length;
    const score =
      row.total_count > 0 ? Math.round((correctCount / row.total_count) * 1000) / 10 : 0;
    const now = Date.now();

    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE exam_runs
           SET answers_json = ?, graded_count = ?, correct_count = ?, score = ?
           WHERE owner_id = ? AND id = ?`,
        )
        .run(JSON.stringify(answers), gradedCount, correctCount, score, ownerId, runId);

      this.db
        .prepare(
          `UPDATE attempt_records
           SET correct = ?, correct_known = 1, self_rated = 1
           WHERE owner_id = ? AND run_id = ? AND question_id = ?`,
        )
        .run(input.correct ? 1 : 0, ownerId, runId, input.questionId);

      this.studyRepo.applyWrongbookEffect(ownerId, question.bankId, question.id, {
        correct: input.correct,
        now,
        isRebrush: false,
        deferMastered: false,
      });
    });

    return this.getExamReport(ownerId, runId)!;
  }

  getExamReport(ownerId: string, runId: string) {
    const row = this.db
      .prepare('SELECT * FROM exam_runs WHERE owner_id = ? AND id = ?')
      .get(ownerId, runId) as ExamRunRow | undefined;
    if (!row) return null;

    const ids = JSON.parse(row.question_ids_json || '[]') as number[];
    const questions = this.questionRepo.getByIds(ownerId, ids);
    const answers = JSON.parse(row.answers_json || '{}') as Record<string, ExamAnswerEntry>;

    const chapterMap = new Map<
      string,
      { chapter: string; total: number; graded: number; correct: number }
    >();
    const items = questions.map((q) => {
      const entry = answers[String(q.id)] ?? {
        userAnswer: '',
        durationMs: 0,
        correct: false,
        correctKnown: false,
        selfRated: false,
      };
      const ch = q.chapter?.trim() || '未分章节';
      const stat = chapterMap.get(ch) ?? { chapter: ch, total: 0, graded: 0, correct: 0 };
      stat.total++;
      if (entry.correctKnown) {
        stat.graded++;
        if (entry.correct) stat.correct++;
      }
      chapterMap.set(ch, stat);

      return {
        question: q,
        ...entry,
        unanswered: Boolean(entry.unanswered),
        needsSelfGrade:
          SUBJECTIVE_TYPES.has(q.type) && !entry.correctKnown && !Boolean(entry.unanswered),
      };
    });

    const avgDurationMs =
      items.length > 0
        ? items.reduce((sum, it) => sum + it.durationMs, 0) / items.length
        : 0;

    // Surgical slow-wrong highlights: wrong items taking > 1.5x average time (or > 15s)
    const slowWrongIds = items
      .filter(
        (it) =>
          it.correctKnown &&
          !it.correct &&
          it.durationMs > Math.max(15_000, avgDurationMs * 1.5),
      )
      .map((it) => it.question.id);

    const chapters = [...chapterMap.values()].map((c) => ({
      ...c,
      accuracy: c.graded > 0 ? Math.round((c.correct / c.graded) * 100) : 0,
    }));

    const unansweredCount = items.filter((it) => it.unanswered).length;

    return {
      id: row.id,
      bankId: row.bank_id,
      bankName: row.bank_name,
      status: row.status,
      totalCount: row.total_count,
      gradedCount: row.graded_count,
      correctCount: row.correct_count,
      // 真正答错的题：已判分且判错（已排除未作答与待自评主观题）
      wrongCount: items.filter((it) => it.correctKnown && !it.correct).length,
      unansweredCount,
      score: row.score,
      accuracy: row.graded_count > 0 ? Math.round((row.correct_count / row.graded_count) * 100) : 0,
      durationMs: row.duration_ms,
      createdAt: row.created_at,
      submittedAt: row.submitted_at,
      chapters,
      slowWrongIds,
      items,
    };
  }

  listRecentExams(ownerId: string, limit = 20) {
    const rows = this.db
      .prepare(
        `SELECT id, bank_id, bank_name, status, total_count, graded_count, correct_count, score,
                duration_ms, created_at, submitted_at, answers_json, current_index
         FROM exam_runs WHERE owner_id = ?
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(ownerId, limit) as Partial<ExamRunRow>[];
    return rows.map((r) => ({
      id: r.id,
      bankId: r.bank_id,
      bankName: r.bank_name,
      status: r.status,
      totalCount: r.total_count,
      gradedCount: r.graded_count,
      correctCount: r.correct_count,
      answeredCount: countAnswered(r.answers_json),
      currentIndex: r.current_index ?? 0,
      score: r.score,
      durationMs: r.duration_ms,
      createdAt: r.created_at,
      submittedAt: r.submitted_at,
    }));
  }
}
