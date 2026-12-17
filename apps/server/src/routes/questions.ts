import { Hono } from 'hono';
import { QuestionNoteSchema } from '@tiyan/shared';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { AppVariables } from '../middleware/auth-context.js';
import type { QuestionRepo } from '../repos/question-repo.js';

export function createQuestionRoutes(deps: {
  questionRepo: QuestionRepo;
  config: AppConfig;
}) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/:id', (c) => {
    const id = Number(c.req.param('id'));
    const q = deps.questionRepo.getById(c.get('ownerId'), id);
    if (!q) return c.json({ error: '题目不存在' }, 404);
    return c.json(q);
  });

  app.patch('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const body = await c.req.json();
    const updated = deps.questionRepo.updateQuestion(c.get('ownerId'), id, body);
    if (!updated) return c.json({ error: '题目不存在' }, 404);
    return c.json(updated);
  });

  app.put('/:id/notes', async (c) => {
    const id = Number(c.req.param('id'));
    const body = z.object({ notes: z.array(QuestionNoteSchema) }).safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    const updated = deps.questionRepo.updateNotes(c.get('ownerId'), id, body.data.notes);
    if (!updated) return c.json({ error: '题目不存在' }, 404);
    return c.json(updated);
  });

  app.delete('/:id', (c) => {
    const id = Number(c.req.param('id'));
    const ok = deps.questionRepo.deleteQuestion(c.get('ownerId'), id, deps.config.imagesDir);
    if (!ok) return c.json({ error: '题目不存在' }, 404);
    return c.json({ ok: true });
  });

  return app;
}
