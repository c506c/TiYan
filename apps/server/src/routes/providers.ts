import { Hono } from 'hono';
import { WireApiSchema } from '@tiyan/shared';
import { z } from 'zod';
import type { AppVariables } from '../middleware/auth-context.js';
import type { ProviderRepo } from '../repos/provider-repo.js';
import type { LlmClient } from '../services/llm-client.js';
import { httpUrlSchema, parsePositiveIntParam } from '../utils/validation.js';

const createProviderSchema = z.object({
  name: z.string().min(1),
  baseUrl: httpUrlSchema,
  apiKey: z.string().min(1),
  model: z.string().min(1),
  wireApi: WireApiSchema.optional(),
  enabled: z.boolean().optional(),
  isPrimary: z.boolean().optional(),
  supportsVision: z.boolean().optional(),
  temperature: z.number().min(0).max(2).nullable().optional(),
  requestParamsJson: z.string().nullable().optional(),
  // 自定义单价（每百万 token，CNY），留空表示不估算成本
  priceHitPerM: z.number().min(0).nullable().optional(),
  priceMissPerM: z.number().min(0).nullable().optional(),
  priceOutPerM: z.number().min(0).nullable().optional(),
});

const updateProviderSchema = createProviderSchema.partial().extend({
  apiKey: z.string().optional(),
});

export function createProviderRoutes(deps: {
  providerRepo: ProviderRepo;
  llmClient: LlmClient;
}) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/', (c) => c.json(deps.providerRepo.listMasked(c.get('ownerId'))));

  app.post('/', async (c) => {
    const body = createProviderSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    return c.json(deps.providerRepo.create(c.get('ownerId'), body.data), 201);
  });

  app.patch('/:id', async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的模型 ID' }, 400);
    const body = updateProviderSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    const updated = deps.providerRepo.update(c.get('ownerId'), id, body.data);
    if (!updated) return c.json({ error: '模型配置不存在' }, 404);
    return c.json(updated);
  });

  app.delete('/:id', (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的模型 ID' }, 400);
    const ok = deps.providerRepo.delete(c.get('ownerId'), id);
    if (!ok) return c.json({ error: '模型配置不存在' }, 404);
    return c.json({ ok: true });
  });

  app.post('/:id/test', async (c) => {
    const ownerId = c.get('ownerId');
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的模型 ID' }, 400);
    const prov = deps.providerRepo.getFull(ownerId, id);
    if (!prov) return c.json({ error: '模型配置不存在' }, 404);
    const started = Date.now();
    try {
      const res = await deps.llmClient.chat(prov, {
        messages: [{ role: 'user', content: 'Reply with JSON: {"ok":true}' }],
        jsonMode: true,
        maxTokens: prov.wireApi === 'responses' ? 512 : 128,
        reasoningEffort: 'off',
      });
      deps.providerRepo.recordUsage(ownerId, prov, 'connectivity_test', res.usage);
      return c.json({
        ok: true,
        latencyMs: Date.now() - started,
        replyPreview: res.content.slice(0, 120),
        usage: res.usage,
      });
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message }, 400);
    }
  });

  app.post('/fetch-models', async (c) => {
    const body = z
      .object({ baseUrl: httpUrlSchema, apiKey: z.string().min(1) })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ ok: false, error: '请先填写合法的 Base URL 和 API Key' }, 400);
    try {
      const models = await deps.llmClient.listModels(body.data);
      return c.json({ ok: true, models });
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message }, 400);
    }
  });

  app.get('/:id/models', async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的模型 ID' }, 400);
    const prov = deps.providerRepo.getFull(c.get('ownerId'), id);
    if (!prov) return c.json({ error: '模型配置不存在' }, 404);
    try {
      const models = await deps.llmClient.listModels(prov);
      return c.json({ ok: true, models });
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message }, 400);
    }
  });

  app.get('/:id/balance', async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的模型 ID' }, 400);
    const prov = deps.providerRepo.getFull(c.get('ownerId'), id);
    if (!prov) return c.json({ error: '模型配置不存在' }, 404);
    const bal = await deps.llmClient.queryDeepSeekBalance(prov);
    return c.json(bal);
  });

  return app;
}
