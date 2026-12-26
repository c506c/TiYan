import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  bindAnswerSheet,
  normalizeJudgeOptions,
  normalizeOptions,
  parseOfflineText,
  planChunks,
  type ParsedQuestion,
  type ParseIssue,
  type ParseReport,
  type ShuaQuestionJson,
  type TextChunk,
} from '@tiyan/shared';
import type { AppConfig } from '../config.js';
import type { AppDb } from '../db/database.js';
import type { BankRepo } from '../repos/bank-repo.js';
import type { QuestionRepo } from '../repos/question-repo.js';
import { sanitizeImageFilename } from '../routes/images.js';
import { extractInlineImagesFromQuestionFields } from '../utils/validation.js';

export interface ImportJobDto {
  id: string;
  bankName: string;
  sourceName: string | null;
  targetBankId: number | null;
  stage: string;
  sourceMode: string;
  extractImages: boolean;
  ocrTotal: number;
  ocrDone: number;
  totalUnits: number;
  doneUnits: number;
  parsedCount: number;
  parseReport: ParseReport | null;
  streamTail: string | null;
  cacheHitTokens: number;
  cacheMissTokens: number;
  outputTokens: number;
  message: string | null;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ChunkLlmResult {
  questions: ParsedQuestion[];
  usage?: { cacheHit: number; cacheMiss: number; output: number };
  streamPreview?: string;
}

export interface RunImportOptions {
  concurrency?: number;
  llmParseChunk?: (chunk: TextChunk, onStream?: (text: string) => void) => Promise<ChunkLlmResult>;
  visionOcrPage?: (
    pageNum: number,
    imageBytes: Buffer,
    mimeType: string,
  ) => Promise<{ text: string; usage?: { cacheHit: number; cacheMiss: number; output: number } }>;
}

interface ParsedJsonlLine {
  chunkIndex: number;
  indexInChunk: number;
  empty?: true;
  question?: ParsedQuestion;
}

interface OcrPageLine {
  page: number;
  text: string;
}

type SseListener = (event: { type: string; data: unknown }) => void;

export class ImportWorker {
  private readonly pausedJobs = new Set<string>();
  private readonly runningJobs = new Set<string>();
  private readonly listeners = new Map<string, Set<SseListener>>();

  constructor(
    private readonly db: AppDb,
    private readonly config: AppConfig,
    private readonly bankRepo: BankRepo,
    private readonly questionRepo: QuestionRepo,
  ) {}

  subscribe(jobId: string, fn: SseListener): () => void {
    const set = this.listeners.get(jobId) ?? new Set<SseListener>();
    set.add(fn);
    this.listeners.set(jobId, set);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.listeners.delete(jobId);
    };
  }

  private emit(jobId: string, type: string, data: unknown) {
    const set = this.listeners.get(jobId);
    if (!set) return;
    for (const fn of set) {
      try {
        fn({ type, data });
      } catch {
        // ignore listener errors
      }
    }
  }

  pauseJob(jobId: string): void {
    this.pausedJobs.add(jobId);
  }

  isRunning(jobId: string): boolean {
    return this.runningJobs.has(jobId);
  }

  private mapRow(r: Record<string, unknown>): ImportJobDto {
    return {
      id: String(r.id),
      bankName: String(r.bank_name),
      sourceName: (r.source_name as string | null) ?? null,
      targetBankId: (r.target_bank_id as number | null) ?? null,
      stage: String(r.stage),
      sourceMode: String(r.source_mode),
      extractImages: Boolean(r.extract_images),
      ocrTotal: Number(r.ocr_total ?? 0),
      ocrDone: Number(r.ocr_done ?? 0),
      totalUnits: Number(r.total_units ?? 0),
      doneUnits: Number(r.done_units ?? 0),
      parsedCount: Number(r.parsed_count ?? 0),
      parseReport: r.parse_report_json
        ? (JSON.parse(String(r.parse_report_json)) as ParseReport)
        : null,
      streamTail: (r.stream_tail as string | null) ?? null,
      cacheHitTokens: Number(r.cache_hit_tokens ?? 0),
      cacheMissTokens: Number(r.cache_miss_tokens ?? 0),
      outputTokens: Number(r.output_tokens ?? 0),
      message: (r.message as string | null) ?? null,
      errorMessage: (r.error_message as string | null) ?? null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  listJobs(ownerId: string, limit = 20): ImportJobDto[] {
    const rows = this.db
      .prepare('SELECT * FROM import_jobs WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(ownerId, limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapRow(r));
  }

  getJob(ownerId: string, jobId: string): ImportJobDto | null {
    const row = this.db
      .prepare('SELECT * FROM import_jobs WHERE owner_id = ? AND id = ?')
      .get(ownerId, jobId) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  createTextJob(
    ownerId: string,
    input: {
      bankName: string;
      sourceName?: string | null;
      targetBankId?: number | null;
      rawText: string;
      sourceMode?: 'AI' | 'OFFLINE';
      extractImages?: boolean;
      stagedImages?: Map<string, Buffer>;
    },
  ): ImportJobDto {
    const id = `imp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    fs.mkdirSync(this.config.importsDir, { recursive: true });
    const rawPath = path.join(this.config.importsDir, `raw_${id}.txt`);
    const baseRawPath = path.join(this.config.importsDir, `base_raw_${id}.txt`);
    const parsedPath = path.join(this.config.importsDir, `parsed_${id}.jsonl`);
    const ocrPath = path.join(this.config.importsDir, `ocr_pages_${id}.jsonl`);
    const imgStageDir = path.join(this.config.importsDir, `qimgs_${id}`);
    fs.writeFileSync(rawPath, input.rawText, 'utf-8');
    fs.writeFileSync(baseRawPath, input.rawText, 'utf-8');

    if (input.stagedImages && input.stagedImages.size > 0) {
      fs.mkdirSync(imgStageDir, { recursive: true });
      for (const [name, buf] of input.stagedImages) {
        const safe = sanitizeImageFilename(name);
        if (safe) fs.writeFileSync(path.join(imgStageDir, safe), buf);
      }
    }

    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO import_jobs
         (id, owner_id, bank_name, source_name, target_bank_id, stage, source_mode, extract_images,
          raw_text_path, ocr_pages_path, parsed_path, images_stage_dir, message, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, '等待开始解析', ?, ?)`,
      )
      .run(
        id,
        ownerId,
        input.bankName.trim() || '新建题库',
        input.sourceName ?? null,
        input.targetBankId ?? null,
        input.sourceMode ?? 'AI',
        input.extractImages ? 1 : 0,
        rawPath,
        ocrPath,
        parsedPath,
        imgStageDir,
        now,
        now,
      );

    return this.getJob(ownerId, id)!;
  }

  createScannedJob(
    ownerId: string,
    input: {
      bankName: string;
      sourceName?: string | null;
      targetBankId?: number | null;
      sourceMode?: 'AI' | 'OFFLINE';
    },
  ): ImportJobDto {
    return this.createTextJob(ownerId, {
      ...input,
      rawText: '',
    });
  }

  addScannedPage(
    ownerId: string,
    jobId: string,
    pageNum: number,
    bytes: Buffer,
    mimeType = 'image/jpeg',
  ): { ocrTotal: number } {
    const row = this.db
      .prepare('SELECT images_stage_dir FROM import_jobs WHERE owner_id = ? AND id = ?')
      .get(ownerId, jobId) as { images_stage_dir: string } | undefined;
    if (!row) throw new Error('导入任务不存在');

    const pagesDir = path.join(row.images_stage_dir, 'scan_pages');
    fs.mkdirSync(pagesDir, { recursive: true });
    const ext = mimeType.includes('png') ? '.png' : '.jpg';
    const filePath = path.join(pagesDir, `page_${String(pageNum).padStart(4, '0')}${ext}`);
    fs.writeFileSync(filePath, bytes);

    const files = fs.readdirSync(pagesDir).filter((f) => f.startsWith('page_'));
    this.db
      .prepare('UPDATE import_jobs SET ocr_total = ?, updated_at = ? WHERE owner_id = ? AND id = ?')
      .run(files.length, Date.now(), ownerId, jobId);

    return { ocrTotal: files.length };
  }

  private updateJobDb(ownerId: string, jobId: string, fields: Record<string, string | number | null>) {
    const keys = Object.keys(fields);
    if (keys.length === 0) return;
    const setSql = keys.map((k) => `${k} = ?`).join(', ');
    this.db
      .prepare(`UPDATE import_jobs SET ${setSql}, updated_at = ? WHERE owner_id = ? AND id = ?`)
      .run(...keys.map((k) => fields[k]), Date.now(), ownerId, jobId);
    const snapshot = this.getJob(ownerId, jobId);
    if (snapshot) this.emit(jobId, 'progress', snapshot);
  }

  async runJob(ownerId: string, jobId: string, opts: RunImportOptions = {}): Promise<ImportJobDto> {
    if (this.runningJobs.has(jobId)) {
      return this.getJob(ownerId, jobId)!;
    }

    const row = this.db
      .prepare('SELECT * FROM import_jobs WHERE owner_id = ? AND id = ?')
      .get(ownerId, jobId) as Record<string, unknown> | undefined;
    if (!row) throw new Error('导入任务不存在');

    this.pausedJobs.delete(jobId);
    this.runningJobs.add(jobId);

    try {
      const rawTextPath = String(row.raw_text_path);
      const baseRawPath = path.join(path.dirname(rawTextPath), `base_raw_${jobId}.txt`);
      const ocrPagesPath = String(row.ocr_pages_path);
      const parsedPath = String(row.parsed_path);
      const imagesStageDir = String(row.images_stage_dir);
      const sourceMode = String(row.source_mode);

      let cacheHit = Number(row.cache_hit_tokens ?? 0);
      let cacheMiss = Number(row.cache_miss_tokens ?? 0);
      let outputTokens = Number(row.output_tokens ?? 0);

      // ---- Stage 0: Resumable Vision OCR for uploaded scanned pages ----
      const pagesDir = path.join(imagesStageDir, 'scan_pages');
      if (fs.existsSync(pagesDir)) {
        const pageFiles = fs
          .readdirSync(pagesDir)
          .filter((f) => f.startsWith('page_'))
          .sort();

        if (pageFiles.length > 0) {
          // Ensure base extracted text (pre-OCR) is snapshotted once so resumes never append OCR twice
          if (!fs.existsSync(baseRawPath)) {
            const initialRaw = fs.existsSync(rawTextPath) ? fs.readFileSync(rawTextPath, 'utf-8') : '';
            fs.writeFileSync(baseRawPath, initialRaw, 'utf-8');
          }

          const donePages = new Map<number, string>();
          if (fs.existsSync(ocrPagesPath)) {
            for (const line of fs.readFileSync(ocrPagesPath, 'utf-8').split('\n')) {
              if (!line.trim()) continue;
              try {
                const rec = JSON.parse(line) as OcrPageLine;
                if (typeof rec.page === 'number' && typeof rec.text === 'string') {
                  donePages.set(rec.page, rec.text);
                }
              } catch {
                // Skip truncated trailing JSONL line from abrupt process exit
              }
            }
          }

          this.updateJobDb(ownerId, jobId, {
            stage: 'OCR_RUNNING',
            ocr_total: pageFiles.length,
            ocr_done: donePages.size,
            error_message: null,
            message: `视觉模型识图中（${donePages.size}/${pageFiles.length} 页）`,
          });

          for (const file of pageFiles) {
            if (this.pausedJobs.has(jobId)) {
              this.updateJobDb(ownerId, jobId, {
                stage: 'PAUSED',
                message: `已在识图阶段暂停（${donePages.size}/${pageFiles.length} 页）`,
              });
              return this.getJob(ownerId, jobId)!;
            }
            const pageNum = Number(file.match(/page_(\d+)/)?.[1] ?? 0);
            if (donePages.has(pageNum)) continue;
            if (!opts.visionOcrPage) {
              const errMsg = '未配置支持视觉识图的模型，请先在设置中启用带「支持视觉」的模型后再试';
              this.updateJobDb(ownerId, jobId, {
                stage: 'FAILED',
                message: errMsg,
                error_message: errMsg,
              });
              return this.getJob(ownerId, jobId)!;
            }
            const imgBytes = fs.readFileSync(path.join(pagesDir, file));
            const mime = file.endsWith('.png') ? 'image/png' : 'image/jpeg';
            const res = await opts.visionOcrPage(pageNum, imgBytes, mime);
            if (res.usage) {
              cacheHit += res.usage.cacheHit;
              cacheMiss += res.usage.cacheMiss;
              outputTokens += res.usage.output;
            }
            donePages.set(pageNum, res.text);
            fs.appendFileSync(
              ocrPagesPath,
              JSON.stringify({ page: pageNum, text: res.text } satisfies OcrPageLine) + '\n',
              'utf-8',
            );
            this.updateJobDb(ownerId, jobId, {
              ocr_done: donePages.size,
              cache_hit_tokens: cacheHit,
              cache_miss_tokens: cacheMiss,
              output_tokens: outputTokens,
              message: `已完成第 ${donePages.size}/${pageFiles.length} 页视觉识图`,
            });
          }

          // Deterministically rebuild rawTextPath from baseRawPath + donePages (idempotent across resumes)
          const assembled = [...donePages.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([pg, txt]) => `[[PG:${pg}]]\n${txt}`)
            .join('\n\n');
          const baseRaw = fs.existsSync(baseRawPath) ? fs.readFileSync(baseRawPath, 'utf-8').trim() : '';
          fs.writeFileSync(rawTextPath, baseRaw ? `${baseRaw}\n\n${assembled}` : assembled, 'utf-8');
        }
      }

      if (this.pausedJobs.has(jobId)) {
        this.updateJobDb(ownerId, jobId, {
          stage: 'PAUSED',
          message: '任务已暂停，可从断点继续',
        });
        return this.getJob(ownerId, jobId)!;
      }

      const rawText = fs.existsSync(rawTextPath) ? fs.readFileSync(rawTextPath, 'utf-8') : '';
      if (!rawText.trim()) {
        const errMsg = '未提取到任何文本内容';
        this.updateJobDb(ownerId, jobId, {
          stage: 'FAILED',
          message: errMsg,
          error_message: errMsg,
        });
        return this.getJob(ownerId, jobId)!;
      }

      // ---- Stage 1: Offline Regex or Chunked AI Parsing ----
      if (sourceMode === 'OFFLINE' || !opts.llmParseChunk) {
        this.updateJobDb(ownerId, jobId, {
          stage: 'RUNNING',
          total_units: 1,
          done_units: 0,
          error_message: null,
          message:
            sourceMode === 'AI' && !opts.llmParseChunk
              ? '未配置 AI 模型，自动回退到离线正则解析...'
              : '正在执行离线正则结构化解析...',
        });
        const parsed = bindAnswerSheet(parseOfflineText(rawText), rawText);
        const lines = parsed.map((q, idx) =>
          JSON.stringify({ chunkIndex: 0, indexInChunk: idx, question: q } satisfies ParsedJsonlLine),
        );
        fs.writeFileSync(parsedPath, lines.join('\n') + (lines.length ? '\n' : ''), 'utf-8');
        const report = this.buildParseReport(parsed, 1, []);
        this.updateJobDb(ownerId, jobId, {
          stage: 'PREVIEW',
          total_units: 1,
          done_units: 1,
          parsed_count: parsed.length,
          parse_report_json: JSON.stringify(report),
          error_message: null,
          message: `解析完成，共识别 ${parsed.length} 题，请预览确认`,
        });
        return this.getJob(ownerId, jobId)!;
      }

      // Chunked AI Parsing with chunk-0 warm-up + fixed concurrency pool + JSONL resume
      const chunks = planChunks(rawText, 6000, 250);
      const completedChunks = new Set<number>();
      let existingParsedCount = 0;
      if (fs.existsSync(parsedPath)) {
        for (const line of fs.readFileSync(parsedPath, 'utf-8').split('\n')) {
          if (!line.trim()) continue;
          try {
            const rec = JSON.parse(line) as ParsedJsonlLine;
            if (typeof rec.chunkIndex === 'number') {
              completedChunks.add(rec.chunkIndex);
              if (!rec.empty && rec.question) existingParsedCount++;
            }
          } catch {
            // Skip truncated trailing JSONL line from abrupt process exit
          }
        }
      }

      this.updateJobDb(ownerId, jobId, {
        stage: 'RUNNING',
        total_units: chunks.length,
        done_units: completedChunks.size,
        parsed_count: existingParsedCount,
        error_message: null,
        message: `准备解析 ${chunks.length} 段（已完成 ${completedChunks.size} 段）`,
      });

      const failedChunks: { chunkIndex: number; page: number | null; reason: string }[] = [];
      let parsedCount = existingParsedCount;
      let doneUnits = completedChunks.size;

      const processOneChunk = async (chunk: TextChunk) => {
        if (this.pausedJobs.has(jobId)) return;
        try {
          const res = await opts.llmParseChunk!(chunk, (tail) => {
            this.emit(jobId, 'stream', { chunkIndex: chunk.index, tail: tail.slice(-300) });
          });
          if (res.usage) {
            cacheHit += res.usage.cacheHit;
            cacheMiss += res.usage.cacheMiss;
            outputTokens += res.usage.output;
          }
          // Single writer append for this chunk; namespace caseGroupId per job+chunk so parallel chunks never collide
          if (res.questions.length > 0) {
            const serialized = res.questions
              .map((q, idx) => {
                const cleaned = this.extractInlineImgTokens(q);
                if (cleaned.caseGroupId?.trim() && !cleaned.caseGroupId.startsWith(`${jobId}_`)) {
                  cleaned.caseGroupId = `${jobId}_c${chunk.index}_${cleaned.caseGroupId.trim()}`;
                }
                return JSON.stringify({
                  chunkIndex: chunk.index,
                  indexInChunk: idx,
                  question: cleaned,
                } satisfies ParsedJsonlLine);
              })
              .join('\n');
            fs.appendFileSync(parsedPath, serialized + '\n', 'utf-8');
          } else {
            // Record empty-chunk sentinel so resuming never re-bills cover/TOC chunks
            fs.appendFileSync(
              parsedPath,
              JSON.stringify({ chunkIndex: chunk.index, indexInChunk: -1, empty: true } satisfies ParsedJsonlLine) + '\n',
              'utf-8',
            );
          }
          completedChunks.add(chunk.index);
          parsedCount += res.questions.length;
          doneUnits = completedChunks.size;
          this.updateJobDb(ownerId, jobId, {
            done_units: doneUnits,
            parsed_count: parsedCount,
            cache_hit_tokens: cacheHit,
            cache_miss_tokens: cacheMiss,
            output_tokens: outputTokens,
            stream_tail: res.streamPreview?.slice(-400) ?? null,
            message: `已完成 ${doneUnits}/${chunks.length} 段（共 ${parsedCount} 题）`,
          });
        } catch (err) {
          failedChunks.push({
            chunkIndex: chunk.index,
            page: chunk.startPage,
            reason: (err as Error).message,
          });
        }
      };

      const remaining = chunks.filter((c) => !completedChunks.has(c.index));

      // Warm-up chunk 0 alone first to populate prompt prefix cache
      if (remaining.length > 0 && remaining[0].index === 0) {
        const first = remaining.shift()!;
        await processOneChunk(first);
      }

      if (this.pausedJobs.has(jobId)) {
        this.updateJobDb(ownerId, jobId, {
          stage: 'PAUSED',
          message: `已暂停（已完成 ${doneUnits}/${chunks.length} 段，可断点续传）`,
        });
        return this.getJob(ownerId, jobId)!;
      }

      // Fixed worker pool for remaining chunks (guard against NaN concurrency)
      const rawConc = Number(opts.concurrency ?? 3);
      const concurrency = Math.max(1, Math.min(6, Number.isFinite(rawConc) ? Math.floor(rawConc) : 3));
      let cursor = 0;
      const workers = Array.from({ length: Math.min(concurrency, remaining.length) }, async () => {
        while (cursor < remaining.length && !this.pausedJobs.has(jobId)) {
          const next = remaining[cursor++];
          await processOneChunk(next);
        }
      });
      await Promise.all(workers);

      if (this.pausedJobs.has(jobId)) {
        this.updateJobDb(ownerId, jobId, {
          stage: 'PAUSED',
          message: `已暂停（已完成 ${doneUnits}/${chunks.length} 段，可断点续传）`,
        });
        return this.getJob(ownerId, jobId)!;
      }

      if (completedChunks.size === 0 && failedChunks.length > 0) {
        const errMsg = `全部 ${failedChunks.length} 个分块解析失败：${failedChunks[0].reason}`;
        this.updateJobDb(ownerId, jobId, {
          stage: 'FAILED',
          message: errMsg,
          error_message: errMsg,
        });
        return this.getJob(ownerId, jobId)!;
      }

      const assembled = this.assemblePreviewQuestions(parsedPath, rawText);
      const report = this.buildParseReport(assembled, chunks.length, failedChunks);

      this.updateJobDb(ownerId, jobId, {
        stage: 'PREVIEW',
        parsed_count: assembled.length,
        parse_report_json: JSON.stringify(report),
        error_message: null,
        message: `解析完成：共 ${assembled.length} 题${failedChunks.length ? `（${failedChunks.length} 段失败可查看报告）` : ''}`,
      });

      return this.getJob(ownerId, jobId)!;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.updateJobDb(ownerId, jobId, {
        stage: 'FAILED',
        message: errMsg,
        error_message: errMsg,
      });
      return this.getJob(ownerId, jobId)!;
    } finally {
      this.runningJobs.delete(jobId);
      this.pausedJobs.delete(jobId);
    }
  }

  private extractInlineImgTokens(q: ParsedQuestion): ParsedQuestion {
    const extracted = extractInlineImagesFromQuestionFields(q);
    return {
      ...extracted,
      stem: extracted.stem ?? '',
      sharedStem: extracted.sharedStem ?? null,
      analysis: extracted.analysis ?? null,
    };
  }

  private assemblePreviewQuestions(parsedPath: string, rawText: string): ParsedQuestion[] {
    if (!fs.existsSync(parsedPath)) return [];
    const lines: ParsedJsonlLine[] = [];
    for (const raw of fs.readFileSync(parsedPath, 'utf-8').split('\n')) {
      if (!raw.trim()) continue;
      try {
        const parsed = JSON.parse(raw) as ParsedJsonlLine;
        if (!parsed.empty && parsed.question) {
          lines.push(parsed);
        }
      } catch {
        // Skip truncated trailing JSONL line
      }
    }
    lines.sort((a, b) => a.chunkIndex * 100000 + a.indexInChunk - (b.chunkIndex * 100000 + b.indexInChunk));

    // Deduplicate overlap window duplicates by normalized stem + chapter
    const seen = new Set<string>();
    const deduped: ParsedQuestion[] = [];
    for (const l of lines) {
      if (!l.question) continue;
      const q = this.extractInlineImgTokens(l.question);
      const normOpt = normalizeOptions(q.options ?? [], q.answer);
      q.options = normOpt.options;
      q.answer = normOpt.answer;
      if (q.type === 'JUDGE') {
        const j = normalizeJudgeOptions(q.type, q.options, q.answer);
        q.options = j.options;
        q.answer = j.answer;
      }
      const fp = `${q.chapter ?? ''}|${q.stem.replace(/\s+/g, '').slice(0, 80)}`;
      if (seen.has(fp)) continue;
      seen.add(fp);
      deduped.push(q);
    }

    return bindAnswerSheet(deduped, rawText);
  }

  private buildParseReport(
    questions: ParsedQuestion[],
    totalChunks: number,
    failedChunks: { chunkIndex: number; page: number | null; reason: string }[],
  ): ParseReport {
    const issues: ParseIssue[] = [];
    for (const f of failedChunks) {
      issues.push({
        kind: 'chunk_failed',
        chunkIndex: f.chunkIndex,
        page: f.page,
        summary: `第 ${f.chunkIndex + 1} 分块解析失败`,
        reason: f.reason,
      });
    }
    let missingAnswerCount = 0;
    questions.forEach((q, idx) => {
      if (!q.answer?.trim()) {
        missingAnswerCount++;
        if (issues.length < 100) {
          issues.push({
            kind: 'missing_answer',
            page: q.sourcePage,
            chapter: q.chapter,
            questionNumber: q.sourceNumber ?? idx + 1,
            summary: q.stem.slice(0, 40),
          });
        }
      }
    });
    return {
      totalChunks,
      failedChunks: failedChunks.length,
      missingAnswerCount,
      issues,
    };
  }

  getPreview(
    ownerId: string,
    jobId: string,
  ): { job: ImportJobDto; questions: ParsedQuestion[] } | null {
    const row = this.db
      .prepare('SELECT * FROM import_jobs WHERE owner_id = ? AND id = ?')
      .get(ownerId, jobId) as Record<string, unknown> | undefined;
    if (!row) return null;
    const rawTextPath = String(row.raw_text_path);
    const parsedPath = String(row.parsed_path);
    const rawText = fs.existsSync(rawTextPath) ? fs.readFileSync(rawTextPath, 'utf-8') : '';
    const questions = this.assemblePreviewQuestions(parsedPath, rawText);
    return { job: this.mapRow(row), questions };
  }

  commitJob(
    ownerId: string,
    jobId: string,
    input: {
      bankName?: string;
      targetBankId?: number | null;
      questions?: Partial<ShuaQuestionJson>[];
    },
  ): { bankId: number; addedCount: number } {
    const row = this.db
      .prepare('SELECT * FROM import_jobs WHERE owner_id = ? AND id = ?')
      .get(ownerId, jobId) as Record<string, unknown> | undefined;
    if (!row) throw new Error('导入任务不存在');
    if (String(row.stage) === 'COMPLETED') {
      throw new Error('该导入任务已完成入库，请勿重复提交');
    }

    const targetId = input.targetBankId ?? (row.target_bank_id as number | null);
    if (targetId != null) {
      if (!Number.isInteger(targetId) || targetId <= 0) {
        throw new Error('无效的目标题库 ID');
      }
      const existing = this.bankRepo.getBank(ownerId, targetId);
      if (!existing || existing.isGroup) throw new Error('目标追加题库不存在');
    }

    const preview = this.getPreview(ownerId, jobId)!;
    const rawQuestions: Partial<ShuaQuestionJson>[] =
      input.questions ??
      preview.questions.map((q) => ({
        chapter: q.chapter,
        type: q.type,
        subtype: q.subtype,
        caseGroupId: q.caseGroupId ?? null,
        stem: q.stem,
        sharedStem: q.sharedStem,
        sharedOptions: q.sharedOptions,
        options: q.options,
        answer: q.answer,
        analysis: q.analysis,
        sourcePage: q.sourcePage,
        images: q.images,
      }));

    // Build collision-free image rename map before persisting
    const stageDir = String(row.images_stage_dir);
    const renameMap = new Map<string, string>();
    const filesToCopy: Array<{ src: string; dest: string }> = [];
    if (fs.existsSync(stageDir)) {
      for (const q of rawQuestions) {
        for (const img of q.images ?? []) {
          const safe = sanitizeImageFilename(img);
          if (!safe || renameMap.has(safe)) continue;
          const src = path.join(stageDir, safe);
          if (fs.existsSync(src)) {
            const namespaced = sanitizeImageFilename(`${jobId}_${safe}`) ?? safe;
            renameMap.set(safe, namespaced);
            filesToCopy.push({ src, dest: path.join(this.config.imagesDir, namespaced) });
          }
        }
      }
    }

    const rewriteTextTokens = (txt: string | null | undefined): string | null | undefined => {
      if (!txt || renameMap.size === 0) return txt;
      return txt.replace(/\[\[IMG:([a-zA-Z0-9._-]+)\]\]/g, (full, name) => {
        const mapped = renameMap.get(name);
        return mapped ? `[[IMG:${mapped}]]` : full;
      });
    };

    const finalQuestions: Partial<ShuaQuestionJson>[] = rawQuestions.map((q) => {
      const mapped = {
        ...q,
        stem: rewriteTextTokens(q.stem) ?? '',
        sharedStem: rewriteTextTokens(q.sharedStem),
        analysis: rewriteTextTokens(q.analysis),
        images: (q.images ?? []).map((img) => {
          const safe = sanitizeImageFilename(img);
          return (safe && renameMap.get(safe)) || img;
        }),
      };
      return extractInlineImagesFromQuestionFields(mapped);
    });

    // Stage copied image files before mutating DB so disk errors fail cleanly
    const stagedCopies: Array<{ tmpPath: string; dest: string }> = [];
    if (filesToCopy.length > 0) {
      fs.mkdirSync(this.config.imagesDir, { recursive: true });
      const stageTag = crypto.randomBytes(4).toString('hex');
      try {
        for (const f of filesToCopy) {
          const tmpPath = path.join(
            this.config.imagesDir,
            `.imp_${stageTag}_${path.basename(f.dest)}.tmp`,
          );
          fs.copyFileSync(f.src, tmpPath);
          stagedCopies.push({ tmpPath, dest: f.dest });
        }
      } catch (err) {
        for (const item of stagedCopies) {
          try {
            fs.rmSync(item.tmpPath, { force: true });
          } catch {
            // ignore cleanup failure
          }
        }
        throw err;
      }
    }

    let bankId: number;

    try {
      this.db.transaction(() => {
        // Re-check COMPLETED inside transaction to prevent concurrent double-commits
        const cur = this.db
          .prepare('SELECT stage FROM import_jobs WHERE owner_id = ? AND id = ?')
          .get(ownerId, jobId) as { stage: string } | undefined;
        if (cur?.stage === 'COMPLETED') {
          throw new Error('该导入任务已完成入库，请勿重复提交');
        }

        if (targetId) {
          const existing = this.bankRepo.getBank(ownerId, targetId);
          if (!existing || existing.isGroup) throw new Error('目标追加题库不存在');
          bankId = existing.id;
        } else {
          const created = this.bankRepo.createBank(ownerId, {
            name: (input.bankName ?? String(row.bank_name)).trim() || '新建题库',
            sourceFileName: (row.source_name as string | null) ?? null,
          });
          bankId = created.id;
        }
        this.questionRepo.insertMany(ownerId, bankId, finalQuestions);
        this.db
          .prepare(
            `UPDATE import_jobs SET stage = 'COMPLETED', target_bank_id = ?, message = ?, error_message = NULL, updated_at = ?
             WHERE owner_id = ? AND id = ?`,
          )
          .run(bankId, `已成功入库 ${finalQuestions.length} 题`, Date.now(), ownerId, jobId);
      });
    } catch (err) {
      for (const item of stagedCopies) {
        try {
          fs.rmSync(item.tmpPath, { force: true });
        } catch {
          // ignore cleanup failure
        }
      }
      throw err;
    }

    for (const item of stagedCopies) {
      fs.renameSync(item.tmpPath, item.dest);
    }

    return { bankId: bankId!, addedCount: finalQuestions.length };
  }
}
