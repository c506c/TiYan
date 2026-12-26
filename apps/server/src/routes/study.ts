import { Hono } from 'hono';
import { StudyFilterSchema, StudyModeSchema } from '@tiyan/shared';
import { z } from 'zod';
import type { AppVariables } from '../middleware/auth-context.js';
import type { StudyRepo } from '../repos/study-repo.js';
import { parsePositiveIntParam } from '../utils/validation.js';

const sessionSchema = z.object({
  bankId: z.number().int(),
  mode: StudyModeSchema,
  filter: StudyFilterSchema.partial().optional(),
  reset: z.boolean().optional(),
});

const cursorSchema = z.object({
  bankId: z.number().int(),
  mode: StudyModeSchema,
  filter: StudyFilterSchema.partial().optional(),
  currentIndex: z.number().int().min(0),
});

const answerSchema = z.object({
  questionId: z.number().int(),
  mode: StudyModeSchema,
  userAnswer: z.string(),
  selfRated: z.boolean().optional(),
  selfCorrect: z.boolean().optional(),
  runId: z.string().nullable().optional(),
  durationMs: z.number().optional(),
  isRebrush: z.boolean().optional(),
  deferMastered: z.boolean().optional(),
  assisted: z.boolean().optional(),
});

export function createStudyRoutes(deps: { studyRepo: StudyRepo }) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/latest', (c) => {
    return c.json(deps.studyRepo.getLatestProgress(c.get('ownerId')));
  });

  app.post('/session', async (c) => {
    const body = sessionSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    try {
      const session = deps.studyRepo.startOrResumeSession(c.get('ownerId'), body.data);
      return c.json(session);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });

  app.post('/cursor', async (c) => {
    const body = cursorSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    deps.studyRepo.updateCursor(c.get('ownerId'), body.data);
    return c.json({ ok: true });
  });

  app.post('/answer', async (c) => {
    const body = answerSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    try {
      const res = deps.studyRepo.submitAnswer(c.get('ownerId'), body.data);
      return c.json(res);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });

  app.post('/questions/:id/favorite', (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的题目 ID' }, 400);
    try {
      return c.json(deps.studyRepo.toggleFavorite(c.get('ownerId'), id));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });

  app.post('/questions/:id/kill', (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的题目 ID' }, 400);
    try {
      return c.json(deps.studyRepo.toggleKill(c.get('ownerId'), id));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });

  return app;
}
