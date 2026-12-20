import { Hono } from 'hono';
import { StudyFilterSchema } from '@tiyan/shared';
import { z } from 'zod';
import type { AppVariables } from '../middleware/auth-context.js';
import type { ExamRepo } from '../repos/exam-repo.js';

const createExamSchema = z.object({
  bankId: z.number().int(),
  filter: StudyFilterSchema.partial().optional(),
  count: z.number().int().positive().optional(),
});

const submitExamSchema = z.object({
  durationMs: z.number().min(0),
  answers: z.record(
    z.object({
      userAnswer: z.string(),
      durationMs: z.number().optional(),
    }),
  ),
});

const selfGradeSchema = z.object({
  questionId: z.number().int(),
  correct: z.boolean(),
});

const draftSchema = z.object({
  durationMs: z.number().min(0),
  currentIndex: z.number().int().min(0).optional(),
  answers: z.record(
    z.object({
      userAnswer: z.string(),
      durationMs: z.number().optional(),
    }),
  ),
});

export function createExamRoutes(deps: { examRepo: ExamRepo }) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/', (c) => {
    return c.json(deps.examRepo.listRecentExams(c.get('ownerId')));
  });

  app.post('/', async (c) => {
    const body = createExamSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    try {
      const exam = deps.examRepo.createExam(c.get('ownerId'), body.data);
      return c.json(exam, 201);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.get('/:id', (c) => {
    const exam = deps.examRepo.getExam(c.get('ownerId'), c.req.param('id'));
    if (!exam) return c.json({ error: '测试卷不存在' }, 404);
    return c.json(exam);
  });

  app.put('/:id/draft', async (c) => {
    const body = draftSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!body.success) return c.json({ error: body.error.message }, 400);
    try {
      return c.json(deps.examRepo.saveDraft(c.get('ownerId'), c.req.param('id'), body.data));
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('已交卷') ? 409 : 404);
    }
  });

  app.post('/:id/submit', async (c) => {
    const body = submitExamSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    try {
      const report = deps.examRepo.submitExam(c.get('ownerId'), c.req.param('id'), body.data);
      return c.json(report);
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg }, msg.includes('已交卷') ? 409 : 404);
    }
  });

  app.post('/:id/self-grade', async (c) => {
    const body = selfGradeSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    try {
      const report = deps.examRepo.selfGradeExamItem(c.get('ownerId'), c.req.param('id'), body.data);
      return c.json(report);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });

  app.get('/:id/report', (c) => {
    const report = deps.examRepo.getExamReport(c.get('ownerId'), c.req.param('id'));
    if (!report) return c.json({ error: '报告不存在' }, 404);
    return c.json(report);
  });

  return app;
}
