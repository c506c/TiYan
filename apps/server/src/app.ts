import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { AppConfig } from './config.js';
import type { AppDb } from './db/database.js';
import { authContextMiddleware, type AppVariables } from './middleware/auth-context.js';
import { createLocalGuard } from './middleware/local-guard.js';
import { BankRepo } from './repos/bank-repo.js';
import { ExamRepo } from './repos/exam-repo.js';
import { ProviderRepo } from './repos/provider-repo.js';
import { QuestionRepo } from './repos/question-repo.js';
import { StatsRepo } from './repos/stats-repo.js';
import { StudyRepo } from './repos/study-repo.js';
import { createAiRoutes } from './routes/ai.js';
import { createBackupRoutes } from './routes/backup.js';
import { createBankRoutes } from './routes/banks.js';
import { createExamRoutes } from './routes/exams.js';
import { createGenerateRoutes } from './routes/generate.js';
import { createImageRoutes } from './routes/images.js';
import { createImportRoutes } from './routes/imports.js';
import { createProviderRoutes } from './routes/providers.js';
import { createQuestionRoutes } from './routes/questions.js';
import { createSettingsRoutes } from './routes/settings.js';
import { createStatsRoutes } from './routes/stats.js';
import { createStudyRoutes } from './routes/study.js';
import { createWrongbookRoutes } from './routes/wrongbook.js';
import { exportBankArchive } from './services/archive-qbk.js';
import { BackupService } from './services/backup-service.js';
import { GenerateWorker } from './services/generate-worker.js';
import { ImportWorker, type RunImportOptions } from './services/import-worker.js';
import { extractJsonFromText, isRetryableError, LlmClient } from './services/llm-client.js';
import { getEffectivePrompt } from './services/prompts.js';
import { ThreeMinistriesService } from './services/three-ministries.js';
import { parsePositiveIntParam, PayloadLimitError } from './utils/validation.js';
import type { ParsedQuestion } from '@tiyan/shared';

export interface AppDeps {
  db: AppDb;
  config: AppConfig;
}

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

export function createApp(deps: AppDeps) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.onError((err, c) => {
    if (err instanceof PayloadLimitError) {
      return c.json({ error: err.message }, 413);
    }
    if (err instanceof SyntaxError) {
      return c.json({ error: '无效的 JSON 请求体' }, 400);
    }
    console.error('[TiYan] Unhandled request error:', err);
    return c.json({ error: '服务器内部错误' }, 500);
  });

  // 本地服务边界：Host / Origin / Content-Type 校验，必须挂在所有路由之前。
  app.use('*', createLocalGuard(deps.config));
  app.use('/api/*', authContextMiddleware);

  const questionRepo = new QuestionRepo(deps.db);
  const bankRepo = new BankRepo(deps.db, questionRepo);
  const studyRepo = new StudyRepo(deps.db, bankRepo, questionRepo);
  const examRepo = new ExamRepo(deps.db, bankRepo, questionRepo, studyRepo);
  const statsRepo = new StatsRepo(deps.db);
  const providerRepo = new ProviderRepo(deps.db);
  const llmClient = new LlmClient();
  const threeMinistries = new ThreeMinistriesService(deps.db, llmClient, providerRepo, questionRepo);
  const importWorker = new ImportWorker(deps.db, deps.config, bankRepo, questionRepo);
  const generateWorker = new GenerateWorker(deps.db, questionRepo, threeMinistries, providerRepo);
  const backupService = new BackupService();

  const getAiRunners = async (ownerId: string): Promise<RunImportOptions> => {
    const { primary } = providerRepo.getPrimaryAndSecondaries(ownerId);
    const vision = providerRepo.getVisionProvider(ownerId);
    const runners: RunImportOptions = {};

    if (primary) {
      const parsePrompt = getEffectivePrompt(deps.db, ownerId, 'PARSE');
      runners.llmParseChunk = async (chunk, onStream) => {
        const backoffs = [0, 600, 1500];
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < backoffs.length; attempt++) {
          if (backoffs[attempt] > 0) {
            await new Promise((r) => setTimeout(r, backoffs[attempt]));
          }
          try {
            let streamedAcc = '';
            const reqOpts = {
              messages: [
                { role: 'system' as const, content: parsePrompt },
                { role: 'user' as const, content: chunk.text },
              ],
              jsonMode: true,
              maxTokens: 4096,
              reasoningEffort: 'off' as const, // Hard spec rule: parse always disables thinking
            };
            const res =
              primary.wireApi === 'responses'
                ? await llmClient.chatStream(primary, reqOpts, (delta) => {
                    if (delta.type === 'content') {
                      streamedAcc += delta.text;
                      onStream?.(streamedAcc);
                    }
                  })
                : await llmClient.chat(primary, reqOpts);
            providerRepo.recordUsage(ownerId, primary, 'import_parse', res.usage);
            if (primary.wireApi !== 'responses') onStream?.(res.content);
            if (res.truncated && !res.content.trim()) {
              throw new Error('HTTP 503: 分块解析响应被截断为空');
            }
            const raw = extractJsonFromText(res.content) as {
              questions?: Partial<ParsedQuestion>[];
            };
            const list = (Array.isArray(raw) ? raw : raw.questions ?? []).map((item) => ({
              chapter: item.chapter ?? null,
              type: item.type ?? 'SINGLE',
              subtype: item.subtype ?? null,
              caseGroupId: item.caseGroupId ?? null,
              stem: String(item.stem ?? '').trim(),
              sourceNumber: item.sourceNumber ?? null,
              sharedStem: item.sharedStem ?? null,
              sharedOptions: item.sharedOptions ?? [],
              options: item.options ?? [],
              answer: item.answer ?? null,
              analysis: item.analysis ?? null,
              sourcePage: item.sourcePage ?? chunk.startPage ?? null,
              images: item.images ?? [],
            })) as ParsedQuestion[];
            if (res.truncated && list.length === 0) {
              throw new Error('HTTP 503: 分块解析输出被截断且无有效题目');
            }
            return {
              questions: list.filter((x) => x.stem.length > 0),
              usage: res.usage,
              streamPreview: res.content.slice(-300),
            };
          } catch (err) {
            lastErr = err;
            const retryable = isRetryableError(err) || String(err).includes('JSON');
            if (!retryable || attempt === backoffs.length - 1) throw err;
          }
        }
        throw lastErr ?? new Error('分块解析失败');
      };
    }

    if (vision) {
      const ocrPrompt = getEffectivePrompt(deps.db, ownerId, 'VISION_OCR');
      runners.visionOcrPage = async (_pageNum, bytes, mime) => {
        const b64 = bytes.toString('base64');
        const res = await llmClient.chat(vision, {
          messages: [
            { role: 'system', content: ocrPrompt },
            {
              role: 'user',
              content: [
                { type: 'text', text: '请识别并转录此页全部试题文字：' },
                { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } },
              ],
            },
          ],
          maxTokens: 3000,
          reasoningEffort: 'off',
        });
        providerRepo.recordUsage(ownerId, vision, 'vision_ocr', res.usage);
        return { text: res.content, usage: res.usage };
      };
    }

    return runners;
  };

  app.get('/api/health', (c) => c.json({ ok: true, name: 'TiYan' }));

  app.get('/api/banks/:id/export', async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的题库 ID' }, 400);
    const includeAiGenerated = c.req.query('includeAiGenerated') !== 'false';
    try {
      const exported = await exportBankArchive(
        deps.db,
        c.get('ownerId'),
        id,
        deps.config.imagesDir,
        { includeAiGenerated },
      );
      return new Response(new Uint8Array(exported.bytes), {
        status: 200,
        headers: {
          'Content-Type': exported.contentType,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
        },
      });
    } catch (err) {
      const msg = (err as Error).message;
      if (msg.includes('题库不存在')) {
        return c.json({ error: msg }, 404);
      }
      throw err;
    }
  });

  app.route('/api/banks', createBankRoutes({ bankRepo, questionRepo, config: deps.config }));
  app.route('/api/questions', createQuestionRoutes({ questionRepo, config: deps.config }));
  app.route('/api/images', createImageRoutes({ config: deps.config }));
  app.route('/api/study', createStudyRoutes({ studyRepo }));
  app.route('/api/exams', createExamRoutes({ examRepo }));
  app.route('/api/wrongbook', createWrongbookRoutes({ studyRepo }));
  app.route('/api/stats', createStatsRoutes({ statsRepo }));
  app.route(
    '/api/imports',
    createImportRoutes({
      worker: importWorker,
      bankRepo,
      questionRepo,
      config: deps.config,
      getAiRunners,
    }),
  );
  app.route('/api/providers', createProviderRoutes({ providerRepo, llmClient }));
  app.route(
    '/api/ai',
    createAiRoutes({
      db: deps.db,
      llmClient,
      providerRepo,
      questionRepo,
      threeMinistries,
    }),
  );
  app.route('/api/generate', createGenerateRoutes({ worker: generateWorker }));
  app.route('/api/settings', createSettingsRoutes({ db: deps.db }));
  app.route('/api/backup', createBackupRoutes({ db: deps.db, config: deps.config, backupService }));

  app.get('/api/search', (c) => {
    const q = c.req.query('q') ?? '';
    const limit = Number(c.req.query('limit') ?? 60);
    return c.json(questionRepo.search(c.get('ownerId'), q, Math.min(200, Math.max(1, limit))));
  });

  // Production static SPA hosting when apps/web/dist exists
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/')) {
      return c.json({ error: 'Not Found' }, 404);
    }
    if (c.req.path.includes('\0')) {
      return c.text('Bad Request', 400);
    }
    const distDir = path.resolve(deps.config.webDistDir);
    if (!fs.existsSync(distDir)) {
      return c.text('TiYan API server running. Build apps/web or run Vite dev server.', 200);
    }
    let reqPath: string;
    try {
      reqPath = decodeURIComponent(c.req.path === '/' ? '/index.html' : c.req.path);
    } catch {
      return c.text('Bad Request', 400);
    }
    if (reqPath.includes('\0')) {
      return c.text('Bad Request', 400);
    }
    const candidate = path.resolve(distDir, '.' + reqPath);
    let target = path.join(distDir, 'index.html');
    if (
      candidate.startsWith(distDir + path.sep) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      target = candidate;
    }
    if (!fs.existsSync(target)) return c.text('Not Found', 404);
    const ext = path.extname(target).toLowerCase();
    return new Response(new Uint8Array(fs.readFileSync(target)), {
      status: 200,
      headers: { 'Content-Type': STATIC_MIME[ext] ?? 'application/octet-stream' },
    });
  });

  return app;
}
