import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { AppConfig } from './config.js';
import type { AppDb } from './db/database.js';
import { authContextMiddleware, type AppVariables } from './middleware/auth-context.js';
import { BankRepo } from './repos/bank-repo.js';
import { ExamRepo } from './repos/exam-repo.js';
import { QuestionRepo } from './repos/question-repo.js';
import { StatsRepo } from './repos/stats-repo.js';
import { StudyRepo } from './repos/study-repo.js';
import { createBankRoutes } from './routes/banks.js';
import { createExamRoutes } from './routes/exams.js';
import { createImageRoutes } from './routes/images.js';
import { createImportRoutes } from './routes/imports.js';
import { createQuestionRoutes } from './routes/questions.js';
import { createStatsRoutes } from './routes/stats.js';
import { createStudyRoutes } from './routes/study.js';
import { createWrongbookRoutes } from './routes/wrongbook.js';
import { exportBankArchive } from './services/archive-qbk.js';
import { ImportWorker } from './services/import-worker.js';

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

  app.use('/api/*', authContextMiddleware);

  const questionRepo = new QuestionRepo(deps.db);
  const bankRepo = new BankRepo(deps.db, questionRepo);
  const studyRepo = new StudyRepo(deps.db, bankRepo, questionRepo);
  const examRepo = new ExamRepo(deps.db, bankRepo, questionRepo, studyRepo);
  const statsRepo = new StatsRepo(deps.db);
  const importWorker = new ImportWorker(deps.db, deps.config, bankRepo, questionRepo);

  app.get('/api/health', (c) => c.json({ ok: true, name: 'TiYan' }));

  app.get('/api/banks/:id/export', async (c) => {
    const id = Number(c.req.param('id'));
    const includeAiGenerated = c.req.query('includeAiGenerated') !== 'false';
    try {
      const exported = await exportBankArchive(
        deps.db,
        c.get('ownerId'),
        id,
        deps.config.imagesDir,
        { includeAiGenerated },
      );
      return new Response(exported.bytes, {
        status: 200,
        headers: {
          'Content-Type': exported.contentType,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
        },
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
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
    }),
  );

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
    const distDir = path.resolve(deps.config.webDistDir);
    if (!fs.existsSync(distDir)) {
      return c.text('TiYan API server running. Build apps/web or run Vite dev server.', 200);
    }
    const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
    const candidate = path.resolve(distDir, '.' + reqPath);
    let target = path.join(distDir, 'index.html');
    if (candidate.startsWith(distDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      target = candidate;
    }
    if (!fs.existsSync(target)) return c.text('Not Found', 404);
    const ext = path.extname(target).toLowerCase();
    return new Response(fs.readFileSync(target), {
      status: 200,
      headers: { 'Content-Type': STATIC_MIME[ext] ?? 'application/octet-stream' },
    });
  });

  return app;
}
