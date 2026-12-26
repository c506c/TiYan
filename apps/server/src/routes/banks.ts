import { Hono } from 'hono';
import { ShuaQuestionJsonSchema } from '@tiyan/shared';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { AppVariables } from '../middleware/auth-context.js';
import type { BankRepo } from '../repos/bank-repo.js';
import type { QuestionRepo } from '../repos/question-repo.js';
import { parsePositiveIntParam } from '../utils/validation.js';

const createBankSchema = z.object({
  name: z.string().min(1),
  sourceFileName: z.string().nullable().optional(),
  accentColor: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  pinned: z.boolean().optional(),
});

const updateBankSchema = z.object({
  name: z.string().min(1).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  accentColor: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  sortOrder: z.number().int().optional(),
});

const createGroupSchema = z.object({
  name: z.string().min(1),
  note: z.string().nullable().optional(),
  accentColor: z.string().nullable().optional(),
  childIds: z.array(z.number().int()).min(1),
});

const updateGroupSchema = z.object({
  name: z.string().min(1).optional(),
  note: z.string().nullable().optional(),
  accentColor: z.string().nullable().optional(),
  childIds: z.array(z.number().int()).optional(),
});

const batchChapterSchema = z
  .object({
    chapter: z.string(),
    by: z.enum(['page', 'order']),
    from: z.number().int(),
    to: z.number().int(),
  })
  .refine((d) => d.from <= d.to, { message: '起始范围不能大于结束范围' });

export function createBankRoutes(deps: {
  bankRepo: BankRepo;
  questionRepo: QuestionRepo;
  config: AppConfig;
}) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/', (c) => {
    return c.json(deps.bankRepo.listBanks(c.get('ownerId')));
  });

  app.post('/seed-sample', (c) => {
    const bank = deps.bankRepo.seedSampleBank(c.get('ownerId'));
    return c.json(bank, 201);
  });

  app.post('/', async (c) => {
    const body = createBankSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    const bank = deps.bankRepo.createBank(c.get('ownerId'), body.data);
    return c.json(bank, 201);
  });

  app.post('/groups', async (c) => {
    const body = createGroupSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    try {
      const group = deps.bankRepo.createGroup(c.get('ownerId'), body.data);
      return c.json(group, 201);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.patch('/groups/:id', async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的题库组 ID' }, 400);
    const body = updateGroupSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    try {
      const updated = deps.bankRepo.updateGroup(c.get('ownerId'), id, body.data);
      if (!updated) return c.json({ error: '题库组不存在' }, 404);
      return c.json(updated);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.delete('/groups/:id/split', (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的题库组 ID' }, 400);
    const ok = deps.bankRepo.splitGroup(c.get('ownerId'), id);
    if (!ok) return c.json({ error: '题库组不存在' }, 404);
    return c.json({ ok: true });
  });

  app.get('/:id', (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的题库 ID' }, 400);
    const detail = deps.bankRepo.getBankDetail(c.get('ownerId'), id);
    if (!detail) return c.json({ error: '题库不存在' }, 404);
    return c.json(detail);
  });

  app.patch('/:id', async (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的题库 ID' }, 400);
    const body = updateBankSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    const updated = deps.bankRepo.updateBank(c.get('ownerId'), id, body.data);
    if (!updated) return c.json({ error: '题库不存在' }, 404);
    return c.json(updated);
  });

  app.delete('/:id', (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的题库 ID' }, 400);
    const ok = deps.bankRepo.deleteBank(c.get('ownerId'), id, deps.config.imagesDir);
    if (!ok) return c.json({ error: '题库不存在' }, 404);
    return c.json({ ok: true });
  });

  app.get('/:id/questions', (c) => {
    const id = parsePositiveIntParam(c.req.param('id'));
    if (!id) return c.json({ error: '无效的题库 ID' }, 400);
    return c.json(deps.questionRepo.listByBank(c.get('ownerId'), id));
  });

  app.post('/:id/questions', async (c) => {
    const bankId = parsePositiveIntParam(c.req.param('id'));
    if (!bankId) return c.json({ error: '无效的题库 ID' }, 400);
    const bank = deps.bankRepo.getBank(c.get('ownerId'), bankId);
    if (!bank || bank.isGroup) return c.json({ error: '目标题库不存在或为题库组' }, 400);
    const body = ShuaQuestionJsonSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    const created = deps.questionRepo.createQuestion(c.get('ownerId'), bankId, body.data);
    return c.json(created, 201);
  });

  app.get('/:id/conflicts', (c) => {
    const ownerId = c.get('ownerId');
    const bankId = parsePositiveIntParam(c.req.param('id'));
    if (!bankId) return c.json({ error: '无效的题库 ID' }, 400);
    const ids = deps.bankRepo.getFilteredQuestionIds(ownerId, bankId, { status: 'CONFLICT' });
    const questions = deps.questionRepo.getByIds(ownerId, ids);
    return c.json({ questions });
  });

  app.post('/:id/batch-chapter', async (c) => {
    const bankId = parsePositiveIntParam(c.req.param('id'));
    if (!bankId) return c.json({ error: '无效的题库 ID' }, 400);
    const body = batchChapterSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    const updated = deps.questionRepo.batchAssignChapter(c.get('ownerId'), bankId, body.data);
    return c.json({ updated });
  });

  return app;
}
