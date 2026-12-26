import fs from 'node:fs';
import path from 'node:path';
import type {
  ChatTurn,
  DissentEntry,
  QuestionDto,
  QuestionNote,
  QuestionOption,
  QuestionType,
  ShuaQuestionJson,
} from '@tiyan/shared';
import type { AppDb } from '../db/database.js';
import {
  collectAllReferencedImages,
  collectQuestionImages,
  IMAGE_GC_GRACE_MS,
} from '../utils/validation.js';

interface QuestionRow {
  id: number;
  owner_id: string;
  bank_id: number;
  order_in_bank: number;
  chapter: string | null;
  type: string;
  subtype: string | null;
  case_group_id: string | null;
  stem: string;
  shared_stem: string | null;
  shared_options_json: string;
  options_json: string;
  source_page: number | null;
  answer: string | null;
  original_answer: string | null;
  ai_answer: string | null;
  answer_verified: number;
  deep_solved: number;
  minimal_solved: number;
  analysis: string | null;
  analysis_prev: string | null;
  ai_generated: number;
  confidence: number | null;
  agreement: string | null;
  dissent_json: string;
  ask_chat_json: string;
  notes_json: string;
  images_json: string;
  created_at: number;
  is_fav?: number;
  is_killed?: number;
  wrong_count?: number | null;
  wrong_mastered?: number | null;
  wrong_flagged?: number | null;
  rebrush_failed?: number | null;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function rowToQuestionDto(r: QuestionRow): QuestionDto {
  return {
    id: r.id,
    bankId: r.bank_id,
    orderInBank: r.order_in_bank,
    chapter: r.chapter,
    type: r.type as QuestionType,
    subtype: r.subtype,
    caseGroupId: r.case_group_id,
    stem: r.stem,
    sharedStem: r.shared_stem,
    sharedOptions: safeJsonParse<QuestionOption[]>(r.shared_options_json, []),
    options: safeJsonParse<QuestionOption[]>(r.options_json, []),
    sourcePage: r.source_page,
    answer: r.answer,
    originalAnswer: r.original_answer,
    aiAnswer: r.ai_answer,
    answerVerified: Boolean(r.answer_verified),
    deepSolved: Boolean(r.deep_solved),
    minimalSolved: Boolean(r.minimal_solved),
    analysis: r.analysis,
    previousAnalysis: r.analysis_prev ?? null,
    aiGenerated: Boolean(r.ai_generated),
    confidence: r.confidence,
    agreement: r.agreement,
    dissent: safeJsonParse<DissentEntry[]>(r.dissent_json, []),
    askChat: safeJsonParse<ChatTurn[]>(r.ask_chat_json, []),
    notes: safeJsonParse<QuestionNote[]>(r.notes_json, []),
    images: safeJsonParse<string[]>(r.images_json, []),
    createdAt: r.created_at,
    favorite: r.is_fav !== undefined ? Boolean(r.is_fav) : undefined,
    killed: r.is_killed !== undefined ? Boolean(r.is_killed) : undefined,
    wrongCount: r.wrong_count ?? undefined,
    wrongMastered: r.wrong_mastered != null ? Boolean(r.wrong_mastered) : undefined,
    wrongFlagged: r.wrong_flagged != null ? Boolean(r.wrong_flagged) : undefined,
    rebrushFailed: r.rebrush_failed != null ? Boolean(r.rebrush_failed) : undefined,
  };
}

const ENRICHED_SELECT = `
  SELECT q.*,
    CASE WHEN fav.question_id IS NOT NULL THEN 1 ELSE 0 END AS is_fav,
    CASE WHEN kr.question_id IS NOT NULL THEN 1 ELSE 0 END AS is_killed,
    wr.wrong_count AS wrong_count,
    wr.mastered AS wrong_mastered,
    wr.flagged AS wrong_flagged,
    wr.rebrush_failed AS rebrush_failed
  FROM questions q
  LEFT JOIN favorites fav ON fav.owner_id = q.owner_id AND fav.question_id = q.id
  LEFT JOIN kill_records kr ON kr.owner_id = q.owner_id AND kr.question_id = q.id
  LEFT JOIN wrong_records wr ON wr.owner_id = q.owner_id AND wr.question_id = q.id
`;

export class QuestionRepo {
  constructor(private readonly db: AppDb) {}

  syncBankCount(ownerId: string, bankId: number): void {
    const cnt = (
      this.db
        .prepare('SELECT COUNT(*) AS c FROM questions WHERE owner_id = ? AND bank_id = ?')
        .get(ownerId, bankId) as { c: number }
    ).c;
    this.db
      .prepare('UPDATE banks SET question_count = ?, updated_at = ? WHERE owner_id = ? AND id = ?')
      .run(cnt, Date.now(), ownerId, bankId);
  }

  listByBank(ownerId: string, bankId: number): QuestionDto[] {
    const bank = this.db
      .prepare('SELECT id, is_group FROM banks WHERE owner_id = ? AND id = ?')
      .get(ownerId, bankId) as { id: number; is_group: number } | undefined;
    if (!bank) return [];

    let bankIds = [bank.id];
    if (bank.is_group) {
      const kids = this.db
        .prepare('SELECT id FROM banks WHERE owner_id = ? AND group_id = ? ORDER BY sort_order ASC, id ASC')
        .all(ownerId, bank.id) as { id: number }[];
      bankIds = kids.map((k) => k.id);
      if (bankIds.length === 0) return [];
    }

    const ph = bankIds.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `${ENRICHED_SELECT}
         WHERE q.owner_id = ? AND q.bank_id IN (${ph})
         ORDER BY q.bank_id ASC, q.order_in_bank ASC, q.id ASC`,
      )
      .all(ownerId, ...bankIds) as unknown as QuestionRow[];
    return rows.map(rowToQuestionDto);
  }

  getById(ownerId: string, questionId: number): QuestionDto | null {
    const row = this.db
      .prepare(`${ENRICHED_SELECT} WHERE q.owner_id = ? AND q.id = ?`)
      .get(ownerId, questionId) as unknown as QuestionRow | undefined;
    return row ? rowToQuestionDto(row) : null;
  }

  getByIds(ownerId: string, ids: number[]): QuestionDto[] {
    if (ids.length === 0) return [];
    const ph = ids.map(() => '?').join(',');
    const rows = this.db
      .prepare(`${ENRICHED_SELECT} WHERE q.owner_id = ? AND q.id IN (${ph})`)
      .all(ownerId, ...ids) as unknown as QuestionRow[];
    const map = new Map(rows.map((r) => [r.id, rowToQuestionDto(r)]));
    return ids.map((id) => map.get(id)).filter((q): q is QuestionDto => Boolean(q));
  }

  insertMany(ownerId: string, bankId: number, items: Partial<ShuaQuestionJson>[]): number[] {
    const now = Date.now();
    const maxOrderRow = this.db
      .prepare('SELECT COALESCE(MAX(order_in_bank), 0) AS m FROM questions WHERE owner_id = ? AND bank_id = ?')
      .get(ownerId, bankId) as { m: number };
    let nextOrder = maxOrderRow.m + 1;

    const stmt = this.db.prepare(
      `INSERT INTO questions (
        owner_id, bank_id, order_in_bank, chapter, type, subtype, case_group_id,
        stem, shared_stem, shared_options_json, options_json, source_page,
        answer, original_answer, ai_answer, answer_verified, deep_solved, minimal_solved,
        analysis, analysis_prev, ai_generated, confidence, agreement, dissent_json, ask_chat_json,
        notes_json, images_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertedIds: number[] = [];
    this.db.transaction(() => {
      for (const q of items) {
        const res = stmt.run(
          ownerId,
          bankId,
          nextOrder++,
          q.chapter ?? null,
          q.type ?? 'SINGLE',
          q.subtype ?? null,
          q.caseGroupId ?? null,
          q.stem ?? '',
          q.sharedStem ?? null,
          JSON.stringify(q.sharedOptions ?? []),
          JSON.stringify(q.options ?? []),
          q.sourcePage ?? null,
          q.answer ?? null,
          q.originalAnswer ?? null,
          q.aiAnswer ?? null,
          q.answerVerified ? 1 : 0,
          q.deepSolved ? 1 : 0,
          q.minimalSolved ? 1 : 0,
          q.analysis ?? null,
          q.previousAnalysis ?? null,
          q.aiGenerated ? 1 : 0,
          q.confidence ?? null,
          q.agreement ?? null,
          JSON.stringify(q.dissent ?? []),
          JSON.stringify(q.askChat ?? []),
          JSON.stringify(q.notes ?? []),
          JSON.stringify(q.images ?? []),
          now,
        );
        insertedIds.push(Number(res.lastInsertRowid));
      }
      this.syncBankCount(ownerId, bankId);
    });

    return insertedIds;
  }

  createQuestion(ownerId: string, bankId: number, input: Partial<ShuaQuestionJson>): QuestionDto {
    const [id] = this.insertMany(ownerId, bankId, [input]);
    return this.getById(ownerId, id)!;
  }

  updateQuestion(
    ownerId: string,
    questionId: number,
    patch: Partial<ShuaQuestionJson> & { syncCaseGroup?: boolean },
  ): QuestionDto | null {
    const current = this.getById(ownerId, questionId);
    if (!current) return null;

    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE questions
           SET chapter = ?, type = ?, subtype = ?, case_group_id = ?,
               stem = ?, shared_stem = ?, shared_options_json = ?, options_json = ?,
               source_page = ?, answer = ?, original_answer = ?, ai_answer = ?,
               answer_verified = ?, deep_solved = ?, minimal_solved = ?, analysis = ?, analysis_prev = ?,
               ai_generated = ?, confidence = ?, agreement = ?, dissent_json = ?,
               notes_json = ?, images_json = ?
           WHERE owner_id = ? AND id = ?`,
        )
        .run(
          patch.chapter !== undefined ? patch.chapter : current.chapter,
          patch.type !== undefined ? patch.type : current.type,
          patch.subtype !== undefined ? patch.subtype : current.subtype,
          patch.caseGroupId !== undefined ? patch.caseGroupId : current.caseGroupId,
          patch.stem !== undefined ? patch.stem : current.stem,
          patch.sharedStem !== undefined ? patch.sharedStem : current.sharedStem,
          JSON.stringify(patch.sharedOptions !== undefined ? patch.sharedOptions : current.sharedOptions),
          JSON.stringify(patch.options !== undefined ? patch.options : current.options),
          patch.sourcePage !== undefined ? patch.sourcePage : current.sourcePage,
          patch.answer !== undefined ? patch.answer : current.answer,
          patch.originalAnswer !== undefined ? patch.originalAnswer : current.originalAnswer,
          patch.aiAnswer !== undefined ? patch.aiAnswer : current.aiAnswer,
          patch.answerVerified !== undefined ? (patch.answerVerified ? 1 : 0) : current.answerVerified ? 1 : 0,
          patch.deepSolved !== undefined ? (patch.deepSolved ? 1 : 0) : current.deepSolved ? 1 : 0,
          patch.minimalSolved !== undefined ? (patch.minimalSolved ? 1 : 0) : current.minimalSolved ? 1 : 0,
          patch.analysis !== undefined ? patch.analysis : current.analysis,
          patch.previousAnalysis !== undefined ? patch.previousAnalysis : current.previousAnalysis ?? null,
          patch.aiGenerated !== undefined ? (patch.aiGenerated ? 1 : 0) : current.aiGenerated ? 1 : 0,
          patch.confidence !== undefined ? patch.confidence : current.confidence,
          patch.agreement !== undefined ? patch.agreement : current.agreement,
          JSON.stringify(patch.dissent !== undefined ? patch.dissent : current.dissent),
          JSON.stringify(patch.notes !== undefined ? patch.notes : current.notes),
          JSON.stringify(patch.images !== undefined ? patch.images : current.images),
          ownerId,
          questionId,
        );

      // Sync shared stem/options to all A3/B siblings when requested
      const effectiveGroupId = patch.caseGroupId !== undefined ? patch.caseGroupId : current.caseGroupId;
      if (patch.syncCaseGroup && effectiveGroupId) {
        if (patch.sharedStem !== undefined || patch.sharedOptions !== undefined) {
          this.db
            .prepare(
              `UPDATE questions
               SET shared_stem = ?, shared_options_json = ?
               WHERE owner_id = ? AND bank_id = ? AND case_group_id = ?`,
            )
            .run(
              patch.sharedStem !== undefined ? patch.sharedStem : current.sharedStem,
              JSON.stringify(patch.sharedOptions !== undefined ? patch.sharedOptions : current.sharedOptions),
              ownerId,
              current.bankId,
              effectiveGroupId,
            );
        }
      }
    });

    return this.getById(ownerId, questionId);
  }

  deleteQuestion(ownerId: string, questionId: number, imagesDir: string): boolean {
    const q = this.getById(ownerId, questionId);
    if (!q) return false;
    const immediateCandidates = collectQuestionImages(q);
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM questions WHERE owner_id = ? AND id = ?').run(ownerId, questionId);
      this.syncBankCount(ownerId, q.bankId);
    });
    this.gcUnreferencedImages(imagesDir, IMAGE_GC_GRACE_MS, immediateCandidates);
    return true;
  }

  batchAssignChapter(
    ownerId: string,
    bankId: number,
    input: { chapter: string; by: 'page' | 'order'; from: number; to: number },
  ): number {
    const col = input.by === 'page' ? 'source_page' : 'order_in_bank';
    const res = this.db
      .prepare(
        `UPDATE questions
         SET chapter = ?
         WHERE owner_id = ? AND bank_id = ? AND ${col} IS NOT NULL AND ${col} >= ? AND ${col} <= ?`,
      )
      .run(input.chapter.trim() || null, ownerId, bankId, input.from, input.to);
    return Number(res.changes ?? 0);
  }

  updateNotes(ownerId: string, questionId: number, notes: QuestionNote[]): QuestionDto | null {
    const res = this.db
      .prepare('UPDATE questions SET notes_json = ? WHERE owner_id = ? AND id = ?')
      .run(JSON.stringify(notes), ownerId, questionId);
    if (!res.changes) return null;
    return this.getById(ownerId, questionId);
  }

  updateAskChat(ownerId: string, questionId: number, chat: ChatTurn[]): void {
    this.db
      .prepare('UPDATE questions SET ask_chat_json = ? WHERE owner_id = ? AND id = ?')
      .run(JSON.stringify(chat), ownerId, questionId);
  }

  search(
    ownerId: string,
    query: string,
    limit = 60,
  ): (QuestionDto & { bankName: string; matchFields: string[]; matchSnippet: string | null })[] {
    const q = query.trim();
    if (!q) return [];
    const lowerQ = q.toLocaleLowerCase();
    const like = `%${q}%`;
    const rows = this.db
      .prepare(
        `SELECT q.*,
                b.name AS bank_name,
                CASE WHEN fav.question_id IS NOT NULL THEN 1 ELSE 0 END AS is_fav,
                CASE WHEN kr.question_id IS NOT NULL THEN 1 ELSE 0 END AS is_killed,
                wr.wrong_count AS wrong_count,
                wr.mastered AS wrong_mastered,
                wr.flagged AS wrong_flagged,
                wr.rebrush_failed AS rebrush_failed
         FROM questions q
         JOIN banks b ON b.id = q.bank_id
         LEFT JOIN favorites fav ON fav.owner_id = q.owner_id AND fav.question_id = q.id
         LEFT JOIN kill_records kr ON kr.owner_id = q.owner_id AND kr.question_id = q.id
         LEFT JOIN wrong_records wr ON wr.owner_id = q.owner_id AND wr.question_id = q.id
         WHERE q.owner_id = ?
           AND (q.stem LIKE ? OR q.options_json LIKE ? OR q.analysis LIKE ? OR q.shared_stem LIKE ? OR q.chapter LIKE ?)
         ORDER BY q.bank_id ASC, q.order_in_bank ASC
         LIMIT ?`,
      )
      .all(ownerId, like, like, like, like, like, limit) as unknown as (QuestionRow & {
      bank_name: string;
    })[];

    return rows.map((r) => {
      const fields: Array<{ key: string; label: string; value: string | null }> = [
        { key: 'stem', label: '题干', value: r.stem },
        { key: 'options', label: '选项', value: r.options_json },
        { key: 'analysis', label: '解析', value: r.analysis },
        { key: 'sharedStem', label: '共用材料', value: r.shared_stem },
        { key: 'chapter', label: '章节', value: r.chapter },
      ];
      const hitFields = fields.filter(
        (f) => typeof f.value === 'string' && f.value.toLocaleLowerCase().includes(lowerQ),
      );
      const matchFields = hitFields.map((f) => f.label);
      // 命中非题干字段时，给一段包含关键词的摘要，说明"为什么命中"
      const nonStemHit = hitFields.find((f) => f.key !== 'stem');
      let matchSnippet: string | null = null;
      if (nonStemHit?.value) {
        const raw = nonStemHit.key === 'options'
          ? nonStemHit.value.replace(/\\"/g, '"').replace(/[\[\]{}]/g, ' ')
          : nonStemHit.value;
        const idx = raw.toLocaleLowerCase().indexOf(lowerQ);
        const start = Math.max(0, idx - 24);
        matchSnippet = (start > 0 ? '…' : '') + raw.slice(start, idx + q.length + 24).trim() + '…';
      }
      return {
        ...rowToQuestionDto(r),
        bankName: r.bank_name,
        matchFields,
        matchSnippet,
      };
    });
  }

  gcUnreferencedImages(
    imagesDir: string,
    graceMs = IMAGE_GC_GRACE_MS,
    immediateCandidates?: Set<string>,
  ): number {
    if (!fs.existsSync(imagesDir)) return 0;
    const referenced = collectAllReferencedImages(this.db);
    const cutoff = Date.now() - Math.max(0, graceMs);
    let deleted = 0;
    for (const file of fs.readdirSync(imagesDir)) {
      if (referenced.has(file)) continue;
      const fullPath = path.join(imagesDir, file);
      try {
        const stat = fs.statSync(fullPath);
        if (!stat.isFile()) continue;
        const allowImmediate = Boolean(immediateCandidates?.has(file));
        if (!allowImmediate && graceMs > 0 && stat.mtimeMs > cutoff) continue;
        fs.unlinkSync(fullPath);
        deleted++;
      } catch {
        // ignore
      }
    }
    return deleted;
  }
}
