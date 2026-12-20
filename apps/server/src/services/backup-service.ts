import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import type { AppDb } from '../db/database.js';
import { sanitizeImageFilename } from '../routes/images.js';

interface BackupPayload {
  version: number;
  exportedAt: number;
  banks: Record<string, unknown>[];
  questions: Record<string, unknown>[];
  study_progress: Record<string, unknown>[];
  exam_runs: Record<string, unknown>[];
  attempt_records: Record<string, unknown>[];
  wrong_records: Record<string, unknown>[];
  favorites: Record<string, unknown>[];
  kill_records: Record<string, unknown>[];
  study_daily_durations: Record<string, unknown>[];
}

interface BackupManifest {
  app: string;
  formatVersion: number;
  exportedAt: number;
  dataSha256: string;
  bankCount: number;
  questionCount: number;
  imageCount: number;
}

export class BackupService {
  async exportFullBackup(db: AppDb, ownerId: string, imagesDir: string): Promise<Buffer> {
    const queryAll = (sql: string) =>
      db.prepare(sql).all(ownerId) as Record<string, unknown>[];

    const payload: BackupPayload = {
      version: 1,
      exportedAt: Date.now(),
      banks: queryAll('SELECT * FROM banks WHERE owner_id = ? ORDER BY is_group DESC, id ASC'),
      questions: queryAll('SELECT * FROM questions WHERE owner_id = ? ORDER BY id ASC'),
      study_progress: queryAll('SELECT * FROM study_progress WHERE owner_id = ?'),
      exam_runs: queryAll('SELECT * FROM exam_runs WHERE owner_id = ?'),
      attempt_records: queryAll('SELECT * FROM attempt_records WHERE owner_id = ? ORDER BY id ASC'),
      wrong_records: queryAll('SELECT * FROM wrong_records WHERE owner_id = ?'),
      favorites: queryAll('SELECT * FROM favorites WHERE owner_id = ?'),
      kill_records: queryAll('SELECT * FROM kill_records WHERE owner_id = ?'),
      study_daily_durations: queryAll('SELECT * FROM study_daily_durations WHERE owner_id = ?'),
    };

    const dataJson = JSON.stringify(payload, null, 2);
    const dataSha256 = crypto.createHash('sha256').update(dataJson, 'utf-8').digest('hex');

    const zip = new JSZip();
    zip.file('data.json', dataJson);

    // Collect referenced images safely
    const referencedImages = new Set<string>();
    for (const q of payload.questions) {
      try {
        const imgs = JSON.parse(String(q.images_json || '[]')) as string[];
        for (const img of imgs) {
          const safe = sanitizeImageFilename(img);
          if (safe) referencedImages.add(safe);
        }
      } catch {
        // ignore
      }
    }

    let imageCount = 0;
    for (const img of referencedImages) {
      const full = path.join(imagesDir, img);
      if (fs.existsSync(full)) {
        zip.file(`images/${img}`, fs.readFileSync(full));
        imageCount++;
      }
    }

    const manifest: BackupManifest = {
      app: 'TiYan',
      formatVersion: 1,
      exportedAt: payload.exportedAt,
      dataSha256,
      bankCount: payload.banks.length,
      questionCount: payload.questions.length,
      imageCount,
    };
    zip.file('manifest.json', JSON.stringify(manifest, null, 2));

    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  }

  async restoreFullBackup(
    db: AppDb,
    ownerId: string,
    imagesDir: string,
    zipBytes: Buffer,
  ): Promise<{ banks: number; questions: number; images: number }> {
    const zip = await JSZip.loadAsync(zipBytes);
    const manifestFile = zip.file('manifest.json');
    const dataFile = zip.file('data.json');
    if (!manifestFile || !dataFile) {
      throw new Error('备份包无效：缺少 manifest.json 或 data.json');
    }

    const manifest = JSON.parse(await manifestFile.async('string')) as BackupManifest;
    const dataJson = await dataFile.async('string');
    const actualSha = crypto.createHash('sha256').update(dataJson, 'utf-8').digest('hex');
    if (manifest.dataSha256 !== actualSha) {
      throw new Error('备份包校验失败（SHA-256 不匹配），已终止恢复，原数据不受影响');
    }

    const payload = JSON.parse(dataJson) as BackupPayload;

    // Extract images to memory first (validating filenames strictly)
    const imagesToWrite = new Map<string, Buffer>();
    for (const [entryPath, entry] of Object.entries(zip.files)) {
      if (entry.dir || !entryPath.startsWith('images/')) continue;
      const safe = sanitizeImageFilename(entryPath.slice('images/'.length));
      if (!safe) continue;
      imagesToWrite.set(safe, await entry.async('nodebuffer'));
    }

    // Transactional atomic wipe-and-replace ONLY for learning tables of current `ownerId`.
    // Local `llm_providers`, `app_settings`, and `ai_usage_records` stay completely untouched!
    db.transaction(() => {
      db.prepare('DELETE FROM attempt_records WHERE owner_id = ?').run(ownerId);
      db.prepare('DELETE FROM wrong_records WHERE owner_id = ?').run(ownerId);
      db.prepare('DELETE FROM favorites WHERE owner_id = ?').run(ownerId);
      db.prepare('DELETE FROM kill_records WHERE owner_id = ?').run(ownerId);
      db.prepare('DELETE FROM study_progress WHERE owner_id = ?').run(ownerId);
      db.prepare('DELETE FROM exam_runs WHERE owner_id = ?').run(ownerId);
      db.prepare('DELETE FROM generate_jobs WHERE owner_id = ?').run(ownerId);
      db.prepare('DELETE FROM study_daily_durations WHERE owner_id = ?').run(ownerId);
      db.prepare('DELETE FROM questions WHERE owner_id = ?').run(ownerId);
      db.prepare('DELETE FROM banks WHERE owner_id = ?').run(ownerId);

      // Re-insert banks (groups first, then children, mapping oldId -> newId)
      const bankIdMap = new Map<number, number>();
      const groupsFirst = [...payload.banks].sort(
        (a, b) => Number(b.is_group ?? 0) - Number(a.is_group ?? 0),
      );
      const insBank = db.prepare(
        `INSERT INTO banks
         (owner_id, name, source_file_name, question_count, pinned, archived, group_id, is_group, accent_color, note, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const b of groupsFirst) {
        const mappedGroup =
          b.group_id != null ? bankIdMap.get(Number(b.group_id)) ?? null : null;
        const res = insBank.run(
          ownerId,
          String(b.name),
          (b.source_file_name as string | null) ?? null,
          Number(b.question_count ?? 0),
          Number(b.pinned ?? 0),
          Number(b.archived ?? 0),
          mappedGroup,
          Number(b.is_group ?? 0),
          (b.accent_color as string | null) ?? null,
          (b.note as string | null) ?? null,
          Number(b.sort_order ?? 0),
          Number(b.created_at ?? Date.now()),
          Number(b.updated_at ?? Date.now()),
        );
        bankIdMap.set(Number(b.id), Number(res.lastInsertRowid));
      }

      // Re-insert questions mapping oldId -> newId
      const qIdMap = new Map<number, number>();
      const insQ = db.prepare(
        `INSERT INTO questions
         (owner_id, bank_id, order_in_bank, chapter, type, subtype, case_group_id, stem, shared_stem,
          shared_options_json, options_json, source_page, answer, original_answer, ai_answer,
          answer_verified, deep_solved, minimal_solved, analysis, ai_generated, confidence, agreement,
          dissent_json, ask_chat_json, notes_json, images_json, created_at, analysis_prev)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const q of payload.questions) {
        const newBankId = bankIdMap.get(Number(q.bank_id));
        if (!newBankId) continue;
        const res = insQ.run(
          ownerId,
          newBankId,
          Number(q.order_in_bank ?? 0),
          (q.chapter as string | null) ?? null,
          String(q.type ?? 'SINGLE'),
          (q.subtype as string | null) ?? null,
          (q.case_group_id as string | null) ?? null,
          String(q.stem ?? ''),
          (q.shared_stem as string | null) ?? null,
          String(q.shared_options_json ?? '[]'),
          String(q.options_json ?? '[]'),
          q.source_page != null ? Number(q.source_page) : null,
          (q.answer as string | null) ?? null,
          (q.original_answer as string | null) ?? null,
          (q.ai_answer as string | null) ?? null,
          Number(q.answer_verified ?? 0),
          Number(q.deep_solved ?? 0),
          Number(q.minimal_solved ?? 0),
          (q.analysis as string | null) ?? null,
          Number(q.ai_generated ?? 0),
          q.confidence != null ? Number(q.confidence) : null,
          (q.agreement as string | null) ?? null,
          String(q.dissent_json ?? '[]'),
          String(q.ask_chat_json ?? '[]'),
          String(q.notes_json ?? '[]'),
          String(q.images_json ?? '[]'),
          Number(q.created_at ?? Date.now()),
          (q.analysis_prev as string | null) ?? null,
        );
        qIdMap.set(Number(q.id), Number(res.lastInsertRowid));
      }

      const remapIdList = (raw: unknown, idMap: Map<number, number>): number[] => {
        try {
          const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
          if (!Array.isArray(arr)) return [];
          return arr
            .map((v) => idMap.get(Number(v)))
            .filter((v): v is number => v !== undefined);
        } catch {
          return [];
        }
      };

      const remapFilterJson = (raw: unknown): string => {
        try {
          const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
          if (!obj || typeof obj !== 'object') return '{}';
          const copy = { ...(obj as Record<string, unknown>) };
          if (Array.isArray(copy.bankIds)) {
            copy.bankIds = remapIdList(copy.bankIds, bankIdMap);
          }
          if (Array.isArray(copy.questionIds)) {
            copy.questionIds = remapIdList(copy.questionIds, qIdMap);
          }
          return JSON.stringify(copy);
        } catch {
          return '{}';
        }
      };

      const insProgress = db.prepare(
        `INSERT INTO study_progress
         (owner_id, bank_id, mode, filter_hash, filter_json, current_index, round_id, locked_question_ids_json, random_order_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const sp of payload.study_progress ?? []) {
        const nb = bankIdMap.get(Number(sp.bank_id));
        if (!nb) continue;
        const lockedIds = remapIdList(sp.locked_question_ids_json, qIdMap);
        const randomOrder =
          sp.random_order_json != null
            ? JSON.stringify(remapIdList(sp.random_order_json, qIdMap))
            : null;
        insProgress.run(
          ownerId,
          nb,
          String(sp.mode ?? 'SEQUENTIAL'),
          String(sp.filter_hash ?? ''),
          remapFilterJson(sp.filter_json),
          Number(sp.current_index ?? 0),
          String(sp.round_id ?? ''),
          JSON.stringify(lockedIds),
          randomOrder,
          Number(sp.updated_at ?? Date.now()),
        );
      }

      const runIdMap = new Map<string, string>();
      const insExam = db.prepare(
        `INSERT INTO exam_runs
         (id, owner_id, bank_id, bank_name, filter_json, question_ids_json, answers_json, status,
          total_count, graded_count, correct_count, score, duration_ms, created_at, submitted_at, current_index)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const ex of payload.exam_runs ?? []) {
        const nb = bankIdMap.get(Number(ex.bank_id));
        if (!nb) continue;
        const oldRunId = String(ex.id ?? '');
        if (!oldRunId) continue;
        const collision = db
          .prepare('SELECT 1 FROM exam_runs WHERE id = ?')
          .get(oldRunId);
        const newRunId = collision ? crypto.randomUUID() : oldRunId;
        runIdMap.set(oldRunId, newRunId);
        const remappedQIds = remapIdList(ex.question_ids_json, qIdMap);
        const remappedAnswers: Record<string, unknown> = {};
        try {
          const parsedAns =
            typeof ex.answers_json === 'string'
              ? JSON.parse(ex.answers_json)
              : ex.answers_json;
          if (parsedAns && typeof parsedAns === 'object') {
            for (const [k, v] of Object.entries(parsedAns as Record<string, unknown>)) {
              const nq = qIdMap.get(Number(k));
              if (nq === undefined) continue;
              if (v && typeof v === 'object') {
                remappedAnswers[String(nq)] = v;
              } else {
                remappedAnswers[String(nq)] = String(v ?? '');
              }
            }
          }
        } catch {
          // ignore malformed answers_json
        }
        insExam.run(
          newRunId,
          ownerId,
          nb,
          String(ex.bank_name ?? ''),
          remapFilterJson(ex.filter_json),
          JSON.stringify(remappedQIds),
          JSON.stringify(remappedAnswers),
          String(ex.status ?? 'IN_PROGRESS'),
          Number(ex.total_count ?? remappedQIds.length),
          Number(ex.graded_count ?? 0),
          Number(ex.correct_count ?? 0),
          Number(ex.score ?? 0),
          Number(ex.duration_ms ?? 0),
          Number(ex.created_at ?? Date.now()),
          ex.submitted_at != null ? Number(ex.submitted_at) : null,
          Number(ex.current_index ?? 0),
        );
      }

      const insAttempt = db.prepare(
        `INSERT INTO attempt_records
         (owner_id, bank_id, question_id, mode, user_answer, correct, correct_known, self_rated, run_id, duration_ms, answered_at, assisted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const a of payload.attempt_records ?? []) {
        const nb = bankIdMap.get(Number(a.bank_id));
        const nq = qIdMap.get(Number(a.question_id));
        if (!nb || !nq) continue;
        const oldRun = (a.run_id as string | null) ?? null;
        const mappedRun = oldRun ? runIdMap.get(oldRun) ?? oldRun : null;
        insAttempt.run(
          ownerId,
          nb,
          nq,
          String(a.mode),
          String(a.user_answer ?? ''),
          Number(a.correct ?? 0),
          Number(a.correct_known ?? 1),
          Number(a.self_rated ?? 0),
          mappedRun,
          Number(a.duration_ms ?? 0),
          Number(a.answered_at ?? Date.now()),
          Number(a.assisted ?? 0),
        );
      }

      const insWrong = db.prepare(
        `INSERT INTO wrong_records (owner_id, question_id, bank_id, wrong_count, last_wrong_at, mastered, flagged, rebrush_failed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const w of payload.wrong_records ?? []) {
        const nb = bankIdMap.get(Number(w.bank_id));
        const nq = qIdMap.get(Number(w.question_id));
        if (!nb || !nq) continue;
        insWrong.run(
          ownerId,
          nq,
          nb,
          Number(w.wrong_count ?? 1),
          Number(w.last_wrong_at ?? Date.now()),
          Number(w.mastered ?? 0),
          Number(w.flagged ?? 0),
          Number(w.rebrush_failed ?? 0),
        );
      }

      const insFav = db.prepare(
        'INSERT INTO favorites (owner_id, question_id, bank_id, created_at) VALUES (?, ?, ?, ?)',
      );
      for (const f of payload.favorites ?? []) {
        const nb = bankIdMap.get(Number(f.bank_id));
        const nq = qIdMap.get(Number(f.question_id));
        if (!nb || !nq) continue;
        insFav.run(ownerId, nq, nb, Number(f.created_at ?? Date.now()));
      }

      const insKill = db.prepare(
        'INSERT INTO kill_records (owner_id, question_id, bank_id, killed_at) VALUES (?, ?, ?, ?)',
      );
      for (const k of payload.kill_records ?? []) {
        const nb = bankIdMap.get(Number(k.bank_id));
        const nq = qIdMap.get(Number(k.question_id));
        if (!nb || !nq) continue;
        insKill.run(ownerId, nq, nb, Number(k.killed_at ?? Date.now()));
      }

      const insDur = db.prepare(
        'INSERT INTO study_daily_durations (owner_id, day_key, duration_ms, updated_at) VALUES (?, ?, ?, ?)',
      );
      for (const d of payload.study_daily_durations ?? []) {
        insDur.run(
          ownerId,
          String(d.day_key),
          Number(d.duration_ms ?? 0),
          Number(d.updated_at ?? Date.now()),
        );
      }
    });

    // Write restored images into imagesDir
    fs.mkdirSync(imagesDir, { recursive: true });
    for (const [name, buf] of imagesToWrite) {
      fs.writeFileSync(path.join(imagesDir, name), buf);
    }

    return {
      banks: payload.banks.length,
      questions: payload.questions.length,
      images: imagesToWrite.size,
    };
  }
}
