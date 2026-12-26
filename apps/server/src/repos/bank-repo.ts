import {
  createSampleBankFile,
  type BankDto,
  type ChapterSummary,
  type StudyFilter,
} from '@tiyan/shared';
import type { AppDb } from '../db/database.js';
import type { QuestionRepo } from './question-repo.js';
import { collectQuestionImages, IMAGE_GC_GRACE_MS } from '../utils/validation.js';

interface BankRow {
  id: number;
  owner_id: string;
  name: string;
  source_file_name: string | null;
  question_count: number;
  pinned: number;
  archived: number;
  group_id: number | null;
  is_group: number;
  accent_color: string | null;
  note: string | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

function rowToDto(r: BankRow): BankDto {
  return {
    id: r.id,
    name: r.name,
    sourceFileName: r.source_file_name,
    questionCount: r.question_count,
    pinned: Boolean(r.pinned),
    archived: Boolean(r.archived),
    groupId: r.group_id,
    isGroup: Boolean(r.is_group),
    accentColor: r.accent_color,
    note: r.note,
    sortOrder: r.sort_order,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export class BankRepo {
  constructor(
    private readonly db: AppDb,
    private readonly questionRepo: QuestionRepo,
  ) {}

  listBanks(ownerId: string): BankDto[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM banks WHERE owner_id = ?
         ORDER BY archived ASC, pinned DESC, sort_order ASC, updated_at DESC`,
      )
      .all(ownerId) as unknown as BankRow[];

    const childrenByGroup = new Map<number, BankRow[]>();
    for (const r of rows) {
      if (r.group_id != null) {
        const list = childrenByGroup.get(r.group_id) ?? [];
        list.push(r);
        childrenByGroup.set(r.group_id, list);
      }
    }

    const answerCovRows = this.db
      .prepare(
        `SELECT bank_id,
                SUM(CASE WHEN answer IS NOT NULL AND TRIM(answer) != '' THEN 1 ELSE 0 END) AS ans_cov,
                SUM(CASE WHEN ai_generated = 1 THEN 1 ELSE 0 END) AS ai_cov
         FROM questions WHERE owner_id = ? GROUP BY bank_id`,
      )
      .all(ownerId) as { bank_id: number; ans_cov: number; ai_cov: number }[];
    const covMap = new Map(answerCovRows.map((x) => [x.bank_id, x]));

    const answeredRows = this.db
      .prepare(
        `SELECT bank_id, COUNT(DISTINCT question_id) AS done_cnt
         FROM attempt_records WHERE owner_id = ? AND assisted = 0 GROUP BY bank_id`,
      )
      .all(ownerId) as { bank_id: number; done_cnt: number }[];
    const doneMap = new Map(answeredRows.map((x) => [x.bank_id, x.done_cnt]));

    return rows.map((r) => {
      const dto = rowToDto(r);
      if (dto.isGroup) {
        const kids = childrenByGroup.get(dto.id) ?? [];
        dto.childIds = kids.map((k) => k.id);
        dto.questionCount = kids.reduce((s, k) => s + k.question_count, 0);
        dto.answerCoverageCount = kids.reduce((s, k) => s + (covMap.get(k.id)?.ans_cov ?? 0), 0);
        dto.aiCoverageCount = kids.reduce((s, k) => s + (covMap.get(k.id)?.ai_cov ?? 0), 0);
        dto.answeredCount = kids.reduce((s, k) => s + (doneMap.get(k.id) ?? 0), 0);
      } else {
        dto.answerCoverageCount = covMap.get(dto.id)?.ans_cov ?? 0;
        dto.aiCoverageCount = covMap.get(dto.id)?.ai_cov ?? 0;
        dto.answeredCount = doneMap.get(dto.id) ?? 0;
      }
      return dto;
    });
  }

  getBank(ownerId: string, bankId: number): BankDto | null {
    const all = this.listBanks(ownerId);
    return all.find((b) => b.id === bankId) ?? null;
  }

  getTargetBankIds(ownerId: string, bankId: number, selectedChildIds?: number[]): number[] {
    const bank = this.db
      .prepare('SELECT id, is_group FROM banks WHERE owner_id = ? AND id = ?')
      .get(ownerId, bankId) as { id: number; is_group: number } | undefined;
    if (!bank) return [];
    if (!bank.is_group) return [bank.id];

    const kids = this.db
      .prepare('SELECT id FROM banks WHERE owner_id = ? AND group_id = ? ORDER BY sort_order ASC, id ASC')
      .all(ownerId, bank.id) as { id: number }[];
    const kidIds = kids.map((k) => k.id);
    if (selectedChildIds && selectedChildIds.length > 0) {
      const allowed = new Set(kidIds);
      return selectedChildIds.filter((id) => allowed.has(id));
    }
    return kidIds;
  }

  getBankDetail(ownerId: string, bankId: number): {
    bank: BankDto;
    childBanks: BankDto[];
    chapters: ChapterSummary[];
    types: Record<string, number>;
    subtypes: Record<string, number>;
    answerCoverageCount: number;
    aiCoverageCount: number;
    killedCount: number;
    wrongCount: number;
    favoriteCount: number;
    conflictCount: number;
  } | null {
    const all = this.listBanks(ownerId);
    const bank = all.find((b) => b.id === bankId);
    if (!bank) return null;

    const childBanks = bank.isGroup
      ? all.filter((b) => b.groupId === bank.id)
      : [];
    const targetIds = bank.isGroup ? childBanks.map((c) => c.id) : [bank.id];

    if (targetIds.length === 0) {
      return {
        bank,
        childBanks,
        chapters: [],
        types: {},
        subtypes: {},
        answerCoverageCount: 0,
        aiCoverageCount: 0,
        killedCount: 0,
        wrongCount: 0,
        favoriteCount: 0,
        conflictCount: 0,
      };
    }

    const placeholders = targetIds.map(() => '?').join(',');
    const qRows = this.db
      .prepare(
        `SELECT chapter, type, subtype, source_page, answer, ai_generated, original_answer, answer_verified
         FROM questions WHERE owner_id = ? AND bank_id IN (${placeholders})
         ORDER BY bank_id ASC, order_in_bank ASC`,
      )
      .all(ownerId, ...targetIds) as {
      chapter: string | null;
      type: string;
      subtype: string | null;
      source_page: number | null;
      answer: string | null;
      ai_generated: number;
      original_answer: string | null;
      answer_verified: number;
    }[];

    const chapterMap = new Map<string, ChapterSummary>();
    const types: Record<string, number> = {};
    const subtypes: Record<string, number> = {};
    let answerCoverageCount = 0;
    let aiCoverageCount = 0;
    let conflictCount = 0;

    for (const q of qRows) {
      const chName = q.chapter?.trim() || '未分章节';
      let summary = chapterMap.get(chName);
      if (!summary) {
        summary = { chapter: chName, count: 0, types: {}, subtypes: {}, pageFrom: null, pageTo: null };
        chapterMap.set(chName, summary);
      }
      summary.count++;
      summary.types[q.type] = (summary.types[q.type] ?? 0) + 1;
      types[q.type] = (types[q.type] ?? 0) + 1;
      if (q.subtype) {
        summary.subtypes[q.subtype] = (summary.subtypes[q.subtype] ?? 0) + 1;
        subtypes[q.subtype] = (subtypes[q.subtype] ?? 0) + 1;
      }
      if (q.source_page != null) {
        summary.pageFrom = summary.pageFrom == null ? q.source_page : Math.min(summary.pageFrom, q.source_page);
        summary.pageTo = summary.pageTo == null ? q.source_page : Math.max(summary.pageTo, q.source_page);
      }
      if (q.answer && q.answer.trim()) answerCoverageCount++;
      if (q.ai_generated) aiCoverageCount++;
      if (!q.answer_verified && q.original_answer && q.original_answer.trim()) conflictCount++;
    }

    const killedCount = (
      this.db
        .prepare(`SELECT COUNT(*) AS c FROM kill_records WHERE owner_id = ? AND bank_id IN (${placeholders})`)
        .get(ownerId, ...targetIds) as { c: number }
    ).c;
    const wrongCount = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM wrong_records
           WHERE owner_id = ? AND bank_id IN (${placeholders}) AND mastered = 0
             AND question_id NOT IN (SELECT question_id FROM kill_records WHERE owner_id = ?)`,
        )
        .get(ownerId, ...targetIds, ownerId) as { c: number }
    ).c;
    const favoriteCount = (
      this.db
        .prepare(`SELECT COUNT(*) AS c FROM favorites WHERE owner_id = ? AND bank_id IN (${placeholders})`)
        .get(ownerId, ...targetIds) as { c: number }
    ).c;

    return {
      bank,
      childBanks,
      chapters: [...chapterMap.values()],
      types,
      subtypes,
      answerCoverageCount,
      aiCoverageCount,
      killedCount,
      wrongCount,
      favoriteCount,
      conflictCount,
    };
  }

  createBank(
    ownerId: string,
    input: {
      name: string;
      sourceFileName?: string | null;
      accentColor?: string | null;
      note?: string | null;
      pinned?: boolean;
    },
  ): BankDto {
    const now = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO banks (owner_id, name, source_file_name, accent_color, note, pinned, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ownerId,
        input.name.trim(),
        input.sourceFileName ?? null,
        input.accentColor ?? '#D97757',
        input.note ?? null,
        input.pinned ? 1 : 0,
        now,
        now,
      );
    return this.getBank(ownerId, Number(res.lastInsertRowid))!;
  }

  updateBank(
    ownerId: string,
    bankId: number,
    patch: {
      name?: string;
      pinned?: boolean;
      archived?: boolean;
      accentColor?: string | null;
      note?: string | null;
      sortOrder?: number;
    },
  ): BankDto | null {
    const existing = this.db
      .prepare('SELECT * FROM banks WHERE owner_id = ? AND id = ?')
      .get(ownerId, bankId) as BankRow | undefined;
    if (!existing) return null;

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE banks
         SET name = ?, pinned = ?, archived = ?, accent_color = ?, note = ?, sort_order = ?, updated_at = ?
         WHERE owner_id = ? AND id = ?`,
      )
      .run(
        patch.name !== undefined ? patch.name.trim() : existing.name,
        patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned,
        patch.archived !== undefined ? (patch.archived ? 1 : 0) : existing.archived,
        patch.accentColor !== undefined ? patch.accentColor : existing.accent_color,
        patch.note !== undefined ? patch.note : existing.note,
        patch.sortOrder !== undefined ? patch.sortOrder : existing.sort_order,
        now,
        ownerId,
        bankId,
      );
    return this.getBank(ownerId, bankId);
  }

  deleteBank(ownerId: string, bankId: number, imagesDir: string): boolean {
    const row = this.db
      .prepare('SELECT id, is_group FROM banks WHERE owner_id = ? AND id = ?')
      .get(ownerId, bankId) as { id: number; is_group: number } | undefined;
    if (!row) return false;

    const immediateCandidates = new Set<string>();
    if (!row.is_group) {
      for (const q of this.questionRepo.listByBank(ownerId, bankId)) {
        for (const img of collectQuestionImages(q)) {
          immediateCandidates.add(img);
        }
      }
    }

    this.db.transaction(() => {
      if (row.is_group) {
        // Virtual group delete behaves like split: unlink children, never destroy their questions
        this.db
          .prepare('UPDATE banks SET group_id = NULL, updated_at = ? WHERE owner_id = ? AND group_id = ?')
          .run(Date.now(), ownerId, bankId);
      }
      this.db.prepare('DELETE FROM banks WHERE owner_id = ? AND id = ?').run(ownerId, bankId);
    });

    this.questionRepo.gcUnreferencedImages(imagesDir, IMAGE_GC_GRACE_MS, immediateCandidates);
    return true;
  }

  createGroup(
    ownerId: string,
    input: { name: string; note?: string | null; accentColor?: string | null; childIds: number[] },
  ): BankDto {
    const uniqueIds = [...new Set(input.childIds)];
    if (uniqueIds.length === 0) {
      throw new Error('题库组至少需要包含 1 个子题库');
    }
    const placeholders = uniqueIds.map(() => '?').join(',');
    const children = this.db
      .prepare(`SELECT id, is_group FROM banks WHERE owner_id = ? AND id IN (${placeholders})`)
      .all(ownerId, ...uniqueIds) as { id: number; is_group: number }[];
    if (children.length !== uniqueIds.length) {
      throw new Error('部分所选题库不存在');
    }
    if (children.some((c) => c.is_group === 1)) {
      throw new Error('题库组暂不支持嵌套，请选择普通子题库');
    }

    const now = Date.now();
    const groupId = this.db.transaction(() => {
      const res = this.db
        .prepare(
          `INSERT INTO banks (owner_id, name, note, accent_color, is_group, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(ownerId, input.name.trim(), input.note ?? null, input.accentColor ?? '#3F6B4A', now, now);
      const gid = Number(res.lastInsertRowid);
      const upd = this.db.prepare(
        'UPDATE banks SET group_id = ?, updated_at = ? WHERE owner_id = ? AND id = ?',
      );
      for (const cid of uniqueIds) {
        upd.run(gid, now, ownerId, cid);
      }
      return gid;
    });

    return this.getBank(ownerId, groupId)!;
  }

  updateGroup(
    ownerId: string,
    groupId: number,
    input: { name?: string; note?: string | null; accentColor?: string | null; childIds?: number[] },
  ): BankDto | null {
    const grp = this.db
      .prepare('SELECT id, is_group FROM banks WHERE owner_id = ? AND id = ?')
      .get(ownerId, groupId) as { id: number; is_group: number } | undefined;
    if (!grp || !grp.is_group) return null;

    if (input.childIds) {
      const uniqueIds = [...new Set(input.childIds)];
      if (uniqueIds.length > 0) {
        const placeholders = uniqueIds.map(() => '?').join(',');
        const kids = this.db
          .prepare(`SELECT id, is_group FROM banks WHERE owner_id = ? AND id IN (${placeholders})`)
          .all(ownerId, ...uniqueIds) as { id: number; is_group: number }[];
        if (kids.length !== uniqueIds.length) throw new Error('部分所选题库不存在');
        if (kids.some((k) => k.is_group === 1)) throw new Error('题库组暂不支持嵌套');
      }
      const now = Date.now();
      this.db.transaction(() => {
        this.db
          .prepare('UPDATE banks SET group_id = NULL, updated_at = ? WHERE owner_id = ? AND group_id = ?')
          .run(now, ownerId, groupId);
        const upd = this.db.prepare(
          'UPDATE banks SET group_id = ?, updated_at = ? WHERE owner_id = ? AND id = ?',
        );
        for (const cid of uniqueIds) {
          upd.run(groupId, now, ownerId, cid);
        }
      });
    }

    return this.updateBank(ownerId, groupId, {
      name: input.name,
      note: input.note,
      accentColor: input.accentColor,
    });
  }

  splitGroup(ownerId: string, groupId: number): boolean {
    const grp = this.db
      .prepare('SELECT id, is_group FROM banks WHERE owner_id = ? AND id = ?')
      .get(ownerId, groupId) as { id: number; is_group: number } | undefined;
    if (!grp || !grp.is_group) return false;

    const now = Date.now();
    this.db.transaction(() => {
      this.db
        .prepare('UPDATE banks SET group_id = NULL, updated_at = ? WHERE owner_id = ? AND group_id = ?')
        .run(now, ownerId, groupId);
      this.db.prepare('DELETE FROM banks WHERE owner_id = ? AND id = ?').run(ownerId, groupId);
    });
    return true;
  }

  getFilteredQuestionIds(ownerId: string, bankId: number, filter?: Partial<StudyFilter>): number[] {
    if (filter?.questionIds && filter.questionIds.length > 0) {
      const ph = filter.questionIds.map(() => '?').join(',');
      const valid = this.db
        .prepare(`SELECT id FROM questions WHERE owner_id = ? AND id IN (${ph})`)
        .all(ownerId, ...filter.questionIds) as { id: number }[];
      const validSet = new Set(valid.map((v) => v.id));
      return filter.questionIds.filter((id) => validSet.has(id));
    }

    const targetIds = this.getTargetBankIds(ownerId, bankId, filter?.bankIds);
    if (targetIds.length === 0) return [];

    const conditions: string[] = ['q.owner_id = ?'];
    const params: (string | number)[] = [ownerId];

    conditions.push(`q.bank_id IN (${targetIds.map(() => '?').join(',')})`);
    params.push(...targetIds);

    if (filter?.chapters && filter.chapters.length > 0) {
      const hasUnassigned = filter.chapters.includes('未分章节');
      const named = filter.chapters.filter((c) => c !== '未分章节');
      const parts: string[] = [];
      if (named.length > 0) {
        parts.push(`q.chapter IN (${named.map(() => '?').join(',')})`);
        params.push(...named);
      }
      if (hasUnassigned) {
        parts.push("(q.chapter IS NULL OR TRIM(q.chapter) = '')");
      }
      conditions.push(`(${parts.join(' OR ')})`);
    }

    if (filter?.types && filter.types.length > 0) {
      conditions.push(`q.type IN (${filter.types.map(() => '?').join(',')})`);
      params.push(...filter.types);
    }

    if (filter?.subtypes && filter.subtypes.length > 0) {
      conditions.push(`q.subtype IN (${filter.subtypes.map(() => '?').join(',')})`);
      params.push(...filter.subtypes);
    }

    const status = filter?.status ?? 'ALL';
    if (status === 'KILLED') {
      conditions.push(
        `EXISTS (SELECT 1 FROM kill_records kr WHERE kr.owner_id = q.owner_id AND kr.question_id = q.id)`,
      );
    } else {
      // Killed questions are hidden by default unless explicitly viewing KILLED or FAVORITE
      if (status !== 'FAVORITE') {
        conditions.push(
          `NOT EXISTS (SELECT 1 FROM kill_records kr WHERE kr.owner_id = q.owner_id AND kr.question_id = q.id)`,
        );
      }
      if (status === 'UNDONE') {
        conditions.push(
          `NOT EXISTS (SELECT 1 FROM attempt_records ar WHERE ar.owner_id = q.owner_id AND ar.question_id = q.id AND ar.assisted = 0)`,
        );
      } else if (status === 'WRONG') {
        conditions.push(
          `EXISTS (SELECT 1 FROM wrong_records wr WHERE wr.owner_id = q.owner_id AND wr.question_id = q.id AND wr.mastered = 0)`,
        );
      } else if (status === 'FAVORITE') {
        conditions.push(
          `EXISTS (SELECT 1 FROM favorites fav WHERE fav.owner_id = q.owner_id AND fav.question_id = q.id)`,
        );
      } else if (status === 'CONFLICT') {
        // AI 生成答案与题库原答案冲突、等待人工复核的题目
        conditions.push(
          `(q.answer_verified = 0 AND q.original_answer IS NOT NULL AND TRIM(q.original_answer) <> '')`,
        );
      }
    }

    const rows = this.db
      .prepare(
        `SELECT q.id FROM questions q
         WHERE ${conditions.join(' AND ')}
         ORDER BY q.bank_id ASC, q.order_in_bank ASC, q.id ASC`,
      )
      .all(...params) as { id: number }[];
    return rows.map((r) => r.id);
  }

  seedSampleBank(ownerId: string): BankDto {
    const sample = createSampleBankFile();
    return this.db.transaction(() => {
      const bank = this.createBank(ownerId, {
        name: sample.name,
        sourceFileName: sample.sourceFileName,
        accentColor: typeof sample.accentColor === 'string' ? sample.accentColor : '#D97757',
        note: sample.note,
        pinned: sample.pinned,
      });
      this.questionRepo.insertMany(ownerId, bank.id, sample.questions);
      return this.getBank(ownerId, bank.id)!;
    });
  }
}
