import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { GenerateScopeSchema, ReasoningEffortSchema } from '@tiyan/shared';
import { z } from 'zod';
import type { AppVariables } from '../middleware/auth-context.js';
import type { GenerateWorker } from '../services/generate-worker.js';
import { parsePositiveIntParam } from '../utils/validation.js';

const startGenerateSchema = z.object({
  scope: GenerateScopeSchema.default('MISSING'),
  chapters: z.array(z.string()).default([]),
  concurrency: z.number().int().min(1).max(6).default(3),
  reasoningEffort: ReasoningEffortSchema.default('low'),
  useThreeMinistries: z.boolean().default(false),
  waitForCompletion: z.boolean().optional(),
  questionIds: z.array(z.number().int()).optional(),
});

const previewGenerateSchema = z.object({
  scope: GenerateScopeSchema.default('MISSING'),
  chapters: z.array(z.string()).default([]),
  reasoningEffort: ReasoningEffortSchema.default('low'),
  useThreeMinistries: z.boolean().default(false),
});

export function createGenerateRoutes(deps: { worker: GenerateWorker }) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/:bankId', (c) => {
    const bankId = parsePositiveIntParam(c.req.param('bankId'));
    if (!bankId) return c.json({ error: '无效的题库 ID' }, 400);
    return c.json(deps.worker.getJob(c.get('ownerId'), bankId));
  });

  app.post('/:bankId/preview', async (c) => {
    const ownerId = c.get('ownerId');
    const bankId = parsePositiveIntParam(c.req.param('bankId'));
    if (!bankId) return c.json({ error: '无效的题库 ID' }, 400);
    const body = previewGenerateSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: body.error.message }, 400);
    try {
      return c.json(deps.worker.preview(ownerId, { bankId, ...body.data }));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/:bankId/start', async (c) => {
    const ownerId = c.get('ownerId');
    const bankId = parsePositiveIntParam(c.req.param('bankId'));
    if (!bankId) return c.json({ error: '无效的题库 ID' }, 400);
    const body = startGenerateSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: body.error.message }, 400);

    try {
      const runPromise = deps.worker.run(ownerId, { bankId, ...body.data });
      if (body.data.waitForCompletion) {
        const done = await runPromise;
        return c.json(done);
      }
      void runPromise.catch(() => {});
      return c.json({ ok: true, job: deps.worker.getJob(ownerId, bankId) });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/:bankId/pause', (c) => {
    const bankId = parsePositiveIntParam(c.req.param('bankId'));
    if (!bankId) return c.json({ error: '无效的题库 ID' }, 400);
    deps.worker.pause(c.get('ownerId'), bankId);
    return c.json({ ok: true });
  });

  app.get('/:bankId/events', (c) => {
    const ownerId = c.get('ownerId');
    const bankId = parsePositiveIntParam(c.req.param('bankId'));
    if (!bankId) return c.json({ error: '无效的题库 ID' }, 400);
    return streamSSE(c, async (stream) => {
      const cur = deps.worker.getJob(ownerId, bankId);
      if (cur) {
        await stream.writeSSE({ event: 'progress', data: JSON.stringify(cur) });
        if (['COMPLETED', 'FAILED', 'PAUSED'].includes(cur.stage)) {
          return;
        }
      }
      await new Promise<void>((resolve) => {
        const unsub = deps.worker.subscribe(ownerId, bankId, async (evt) => {
          await stream.writeSSE({ event: evt.type, data: JSON.stringify(evt.data) });
          if (
            evt.type === 'progress' &&
            ['COMPLETED', 'FAILED', 'PAUSED'].includes(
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

  return app;
}
