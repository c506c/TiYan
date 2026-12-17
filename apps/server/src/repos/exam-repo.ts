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
      createdAt: row.created_at,
      submittedAt: row.submitted_at,
      questions,
      answers: JSON.parse(row.answers_json || '{}') as Record<string, ExamAnswerEntry>,
    };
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

    const ids = JSON.parse(row.question_ids_json || '[]') as number[];
    const questions = this.questionRepo.getByIds(ownerId, ids);
    const now = Date.now();

    const evaluated: Record<string, ExamAnswerEntry> = {};
    let gradedCount = 0;
    let correctCount = 0;

    this.db.transaction(() => {
      for (const q of questions) {
        const rawEntry = input.answers[String(q.id)];
        const userAnswer = rawEntry?.userAnswer ?? '';
        const itemDuration = Math.max(0, rawEntry?.durationMs ?? 0);

        let correct = false;
        let correctKnown = false;
        const isSubjective = SUBJECTIVE_TYPES.has(q.type);

        if (isSubjective) {
          // Subjective questions stay ungraded until user clicks self-grade in Exam Report
          correct = false;
          correctKnown = false;
        } else if (q.answer && q.answer.trim()) {
          if (userAnswer.trim()) {
            const judged = judgeAnswer(q, userAnswer);
            correct = judged.correct;
            correctKnown = judged.correctKnown;
          } else {
            // Unanswered objective item counts as incorrect on exam
            correct = false;
            correctKnown = true;
          }
        }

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
        };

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
               correct_count = ?, score = ?, duration_ms = ?, submitted_at = ?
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

    answers[key] = {
      ...prev,
      correct: input.correct,
      correctKnown: true,
      selfRated: true,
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
        needsSelfGrade: SUBJECTIVE_TYPES.has(q.type) && !entry.correctKnown,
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

    return {
      id: row.id,
      bankId: row.bank_id,
      bankName: row.bank_name,
      status: row.status,
      totalCount: row.total_count,
      gradedCount: row.graded_count,
      correctCount: row.correct_count,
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
        `SELECT id, bank_id, bank_name, status, total_count, graded_count, correct_count, score, duration_ms, created_at, submitted_at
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
      score: r.score,
      durationMs: r.duration_ms,
      createdAt: r.created_at,
      submittedAt: r.submitted_at,
    }));
  }
}
