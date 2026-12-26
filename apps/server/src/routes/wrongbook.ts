import { Hono } from 'hono';
import { z } from 'zod';
import type { AppVariables } from '../middleware/auth-context.js';
import type { StudyRepo } from '../repos/study-repo.js';
import { parsePositiveIntParam } from '../utils/validation.js';

const tabSchema = z.enum(['unmastered', 'mastered', 'flagged', 'favorites', 'killed']);

const patchWrongSchema = z.object({
  mastered: z.boolean().optional(),
  flagged: z.boolean().optional(),
  remove: z.boolean().optional(),
});

export function createWrongbookRoutes(deps: { studyRepo: StudyRepo }) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/', (c) => {
    const tabParam = tabSchema.safeParse(c.req.query('tab') ?? 'unmastered');
    const tab = tabParam.success ? tabParam.data : 'unmastered';
    return c.json(deps.studyRepo.listWrongbook(c.get('ownerId'), tab));
  });

  app.patch('/:questionId', async (c) => {
    const qid = parsePositiveIntParam(c.req.param('questionId'));
    if (!qid) return c.json({ error: '无效的题目 ID' }, 400);
    const body = patchWrongSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    try {
      return c.json(deps.studyRepo.updateWrongRecord(c.get('ownerId'), qid, body.data));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });

  return app;
}
