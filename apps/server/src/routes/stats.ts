import { Hono } from 'hono';
import { z } from 'zod';
import type { AppVariables } from '../middleware/auth-context.js';
import type { StatsRepo } from '../repos/stats-repo.js';

const heartbeatSchema = z.object({
  dayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  deltaMs: z.number().min(0),
});

export function createStatsRoutes(deps: { statsRepo: StatsRepo }) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.post('/heartbeat', async (c) => {
    const body = heartbeatSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    deps.statsRepo.recordHeartbeat(c.get('ownerId'), body.data.dayKey, body.data.deltaMs);
    return c.json({ ok: true });
  });

  app.get('/overview', (c) => {
    const w = Number(c.req.query('weeks') ?? 16);
    const weeks = w === 8 || w === 32 ? w : 16;
    return c.json(deps.statsRepo.getOverview(c.get('ownerId'), weeks));
  });

  app.get('/day/:dayKey/wrong-ids', (c) => {
    const dayKey = c.req.param('dayKey');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return c.json({ error: '日期格式无效' }, 400);
    return c.json({ questionIds: deps.statsRepo.getDayWrongQuestionIds(c.get('ownerId'), dayKey) });
  });

  return app;
}
