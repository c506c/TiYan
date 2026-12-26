import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { ShuaQuestionJsonSchema } from '@tiyan/shared';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { AppVariables } from '../middleware/auth-context.js';
import type { BankRepo } from '../repos/bank-repo.js';
import type { QuestionRepo } from '../repos/question-repo.js';
import { parseBankArchive } from '../services/archive-qbk.js';
import { extractDocx, extractTextPdf } from '../services/document-extract.js';
import type { ImportWorker, RunImportOptions } from '../services/import-worker.js';
import { sanitizeImageFilename } from './images.js';
import {
  assertFileSizeLimit,
  extractInlineImagesFromQuestionFields,
  isValidImageBytes,
  MAX_DOCUMENT_BYTES,
  MAX_IMAGE_BYTES,
  parsePositiveIntParam,
  PayloadLimitError,
} from '../utils/validation.js';

const commitImportSchema = z.object({
  bankName: z.string().min(1).optional(),
  targetBankId: z.number().int().positive().nullable().optional(),
  questions: z.array(ShuaQuestionJsonSchema.partial()).optional(),
});

export const EXTERNAL_FORMAT_PROMPT = `请把下面提供的题库原文整理成标准 JSON（兼容题砚 TiYan & 刷了个题 ShuaBankFile v3），严格输出合法 JSON（不要附加解释）：
{
  "version": 3,
  "name": "题库名称",
  "questions": [
    {
      "chapter": "第一章 名称",
      "type": "SINGLE | MULTIPLE | JUDGE | FILL | SHORT_ANSWER | TERM",
      "subtype": "A1 | A2 | A3 | B | null",
      "caseGroupId": "同组 A3/B 共用题干或选项时填相同字符串，否则 null",
      "sharedStem": "A3共用题干，否则 null",
      "sharedOptions": [],
      "stem": "题干内容（公式用 $...$ 或 $$...$$）",
      "options": [{"key":"A","text":"选项A"},{"key":"B","text":"选项B"}],
      "answer": "A 或 AB 或 文本答案",
      "analysis": "答案解析"
    }
  ]
}`;

export function createImportRoutes(deps: {
  worker: ImportWorker;
  bankRepo: BankRepo;
  questionRepo: QuestionRepo;
  config: AppConfig;
  getAiRunners?: (ownerId: string) => Promise<RunImportOptions>;
}) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/format-prompt', (c) => c.json({ prompt: EXTERNAL_FORMAT_PROMPT }));

  app.get('/', (c) => c.json(deps.worker.listJobs(c.get('ownerId'))));

  app.post('/paste', async (c) => {
    const body = z
      .object({
        bankName: z.string().min(1),
        rawText: z.string().min(1),
        sourceMode: z.enum(['AI', 'OFFLINE']).default('AI'),
        targetBankId: z.number().int().nullable().optional(),
      })
      .safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    const job = deps.worker.createTextJob(c.get('ownerId'), {
      ...body.data,
      sourceName: '粘贴文本',
    });
    return c.json(job, 201);
  });

  app.post('/archive', async (c) => {
    const form = await c.req.parseBody();
    const file = form['file'];
    if (!(file instanceof File)) return c.json({ error: '缺少文件 file' }, 400);
    const targetBankIdRaw = form['targetBankId'];
    let targetBankId: number | null = null;
    if (targetBankIdRaw !== undefined && String(targetBankIdRaw).trim() !== '') {
      const parsedId = parsePositiveIntParam(String(targetBankIdRaw).trim());
      if (!parsedId) {
        return c.json({ error: '无效的目标题库 ID' }, 400);
      }
      targetBankId = parsedId;
    }
    assertFileSizeLimit(file, MAX_DOCUMENT_BYTES, '题库包');
    const bytes = Buffer.from(await file.arrayBuffer());

    try {
      const ownerId = c.get('ownerId');
      if (targetBankId !== null) {
        const target = deps.bankRepo.getBank(ownerId, targetBankId);
        if (!target || target.isGroup) return c.json({ error: '目标题库不存在' }, 400);
      }

      const { bank, images } = await parseBankArchive(bytes, file.name);

      // Namespace imported image filenames to avoid cross-bank overwrites
      const prefix = `arc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const renameMap = new Map<string, string>();
      const filesToWrite: Array<{ destName: string; buf: Buffer }> = [];
      for (const [imgName, imgBuf] of images) {
        const safe = sanitizeImageFilename(imgName);
        if (!safe) continue;
        const destName = sanitizeImageFilename(`${prefix}_${safe}`) ?? safe;
        renameMap.set(safe, destName);
        filesToWrite.push({ destName, buf: imgBuf });
      }

      const rewriteTokens = (txt: string | null | undefined): string | null | undefined => {
        if (!txt || renameMap.size === 0) return txt;
        return txt.replace(/\[\[IMG:([a-zA-Z0-9._-]+)\]\]/g, (full, name) => {
          const mapped = renameMap.get(name);
          return mapped ? `[[IMG:${mapped}]]` : full;
        });
      };

      const rewrittenQuestions = bank.questions.map((q) =>
        extractInlineImagesFromQuestionFields({
          ...q,
          stem: rewriteTokens(q.stem) ?? q.stem,
          sharedStem: rewriteTokens(q.sharedStem),
          analysis: rewriteTokens(q.analysis),
          images: (q.images ?? []).map((img) => {
            const safe = sanitizeImageFilename(img);
            return (safe && renameMap.get(safe)) || img;
          }),
        }),
      );

      let finalBankId: number;
      if (targetBankId !== null) {
        finalBankId = targetBankId;
      } else {
        const created = deps.bankRepo.createBank(ownerId, {
          name: bank.name,
          sourceFileName: file.name,
          accentColor: typeof bank.accentColor === 'string' ? bank.accentColor : '#D97757',
          note: bank.note ?? null,
        });
        finalBankId = created.id;
      }
      deps.questionRepo.insertMany(ownerId, finalBankId, rewrittenQuestions);

      if (filesToWrite.length > 0) {
        fs.mkdirSync(deps.config.imagesDir, { recursive: true });
        for (const f of filesToWrite) {
          fs.writeFileSync(path.join(deps.config.imagesDir, f.destName), f.buf);
        }
      }
      return c.json({ bankId: finalBankId, addedCount: rewrittenQuestions.length }, 201);
    } catch (err) {
      if (err instanceof PayloadLimitError) {
        return c.json({ error: err.message }, 413);
      }
      return c.json({ error: `解析题库包失败：${(err as Error).message}` }, 400);
    }
  });

  app.post('/upload', async (c) => {
    const form = await c.req.parseBody();
    const file = form['file'];
    if (!(file instanceof File)) return c.json({ error: '缺少文件 file' }, 400);

    const bankName =
      String(form['bankName'] || '').trim() ||
      path.basename(file.name, path.extname(file.name)) ||
      '新建题库';
    const sourceMode = form['sourceMode'] === 'OFFLINE' ? 'OFFLINE' : 'AI';
    const extractImages = form['extractImages'] === 'true' || form['extractImages'] === '1';
    const targetBankIdRaw = form['targetBankId'];
    let targetBankId: number | null = null;
    if (targetBankIdRaw !== undefined && String(targetBankIdRaw).trim() !== '') {
      const parsedId = parsePositiveIntParam(String(targetBankIdRaw).trim());
      if (!parsedId) return c.json({ error: '无效的目标题库 ID' }, 400);
      targetBankId = parsedId;
    }
    const ext = path.extname(file.name).toLowerCase();
    const isImageExt = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
    assertFileSizeLimit(
      file,
      isImageExt ? MAX_IMAGE_BYTES : MAX_DOCUMENT_BYTES,
      isImageExt ? '图片' : '文档',
    );
    const bytes = Buffer.from(await file.arrayBuffer());
    const ownerId = c.get('ownerId');

    try {
      if (ext === '.docx') {
        const extracted = await extractDocx(bytes, extractImages);
        const job = deps.worker.createTextJob(ownerId, {
          bankName,
          sourceName: file.name,
          targetBankId,
          rawText: extracted.text,
          sourceMode,
          extractImages,
          stagedImages: extracted.images,
        });
        return c.json({ job, scannedPages: [] }, 201);
      }

      if (ext === '.pdf') {
        const extracted = await extractTextPdf(bytes);
        const job = deps.worker.createTextJob(ownerId, {
          bankName,
          sourceName: file.name,
          targetBankId,
          rawText: extracted.text,
          sourceMode,
          extractImages,
        });
        return c.json({ job, pageCount: extracted.pageCount, scannedPages: extracted.scannedPages }, 201);
      }

      if (isImageExt) {
        if (!isValidImageBytes(bytes, ext)) {
          return c.json({ error: '图片文件内容无效或与扩展名不匹配' }, 400);
        }
        const job = deps.worker.createScannedJob(ownerId, {
          bankName,
          sourceName: file.name,
          targetBankId,
          sourceMode,
        });
        deps.worker.addScannedPage(ownerId, job.id, 1, bytes, file.type || 'image/jpeg');
        return c.json({ job: deps.worker.getJob(ownerId, job.id), scannedPages: [1] }, 201);
      }

      // Default: .md / .txt / plain text
      const rawText = bytes.toString('utf-8');
      const job = deps.worker.createTextJob(ownerId, {
        bankName,
        sourceName: file.name,
        targetBankId,
        rawText,
        sourceMode,
      });
      return c.json({ job, scannedPages: [] }, 201);
    } catch (err) {
      if (err instanceof PayloadLimitError) {
        return c.json({ error: err.message }, 413);
      }
      return c.json({ error: `文件摄取失败：${(err as Error).message}` }, 400);
    }
  });

  app.post('/:id/pages', async (c) => {
    const ownerId = c.get('ownerId');
    const jobId = c.req.param('id');
    if (!deps.worker.getJob(ownerId, jobId)) {
      return c.json({ error: '导入任务不存在' }, 404);
    }
    const form = await c.req.parseBody();
    const file = form['file'];
    const pageNum = parsePositiveIntParam(String(form['page'] ?? '1').trim());
    if (!pageNum) return c.json({ error: '页码必须为正整数' }, 400);
    if (!(file instanceof File)) return c.json({ error: '缺少页面图片 file' }, 400);
    assertFileSizeLimit(file, MAX_IMAGE_BYTES, '页面图片');
    const origExt = path.extname(file.name || '').toLowerCase() || (file.type.includes('png') ? '.png' : '.jpg');
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!isValidImageBytes(bytes, origExt)) {
      return c.json({ error: '页面图片内容无效' }, 400);
    }
    const res = deps.worker.addScannedPage(
      ownerId,
      jobId,
      pageNum,
      bytes,
      file.type || 'image/jpeg',
    );
    return c.json(res);
  });

  app.post('/:id/start', async (c) => {
    const ownerId = c.get('ownerId');
    const jobId = c.req.param('id');
    const existing = deps.worker.getJob(ownerId, jobId);
    if (!existing) return c.json({ error: '导入任务不存在' }, 404);
    const body = await c.req.json().catch(() => ({}));
    const rawConc = Number(body.concurrency ?? 3);
    if (!Number.isInteger(rawConc) || rawConc < 1 || rawConc > 6) {
      return c.json({ error: '并发度必须为 1–6 的整数' }, 400);
    }
    const runners = deps.getAiRunners ? await deps.getAiRunners(ownerId) : {};

    // Run asynchronously in background so HTTP responds immediately and browser can observe via SSE
    void deps.worker
      .runJob(ownerId, jobId, {
        ...runners,
        concurrency: rawConc,
      })
      .catch((err) => {
        console.error('[TiYan] Import job failed unexpectedly:', err);
      });
    return c.json({ ok: true, job: deps.worker.getJob(ownerId, jobId) });
  });

  app.post('/:id/pause', (c) => {
    const ownerId = c.get('ownerId');
    const jobId = c.req.param('id');
    const job = deps.worker.getJob(ownerId, jobId);
    if (!job) return c.json({ error: '任务不存在' }, 404);
    deps.worker.pauseJob(jobId);
    return c.json({ ok: true });
  });

  app.get('/:id', (c) => {
    const job = deps.worker.getJob(c.get('ownerId'), c.req.param('id'));
    if (!job) return c.json({ error: '任务不存在' }, 404);
    return c.json(job);
  });

  app.get('/:id/events', (c) => {
    const ownerId = c.get('ownerId');
    const jobId = c.req.param('id');
    const current = deps.worker.getJob(ownerId, jobId);
    if (!current) return c.json({ error: '任务不存在' }, 404);
    return streamSSE(c, async (stream) => {
      await stream.writeSSE({ event: 'progress', data: JSON.stringify(current) });
      if (['PREVIEW', 'COMPLETED', 'FAILED', 'PAUSED'].includes(current.stage)) {
        return;
      }
      await new Promise<void>((resolve) => {
        const unsub = deps.worker.subscribe(jobId, async (evt) => {
          await stream.writeSSE({ event: evt.type, data: JSON.stringify(evt.data) });
          if (
            evt.type === 'progress' &&
            ['PREVIEW', 'COMPLETED', 'FAILED', 'PAUSED'].includes(
              String((evt.data as { stage?: string }).stage),
            )
          ) {
            unsub();
            resolve();
          }
        });
        stream.onAbort(() => {
          unsub();
          resolve();
        });
      });
    });
  });

  app.get('/:id/preview', (c) => {
    const preview = deps.worker.getPreview(c.get('ownerId'), c.req.param('id'));
    if (!preview) return c.json({ error: '任务不存在' }, 404);
    return c.json(preview);
  });

  app.post('/:id/commit', async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const body = commitImportSchema.safeParse(raw);
    if (!body.success) return c.json({ error: body.error.message }, 400);
    try {
      const res = deps.worker.commitJob(c.get('ownerId'), c.req.param('id'), body.data);
      return c.json(res, 201);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  return app;
}
