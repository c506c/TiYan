import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { ensureDataDirs, loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrations.js';

const cleanups: (() => Promise<void> | void)[] = [];

async function startMockBatchLlm(
  onCall: (body: Record<string, unknown>) => { items: Array<{ id: number; answer: string; analysis: string; confidence: number }> },
): Promise<string> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}');
      const payload = onCall(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }],
          usage: { prompt_cache_hit_tokens: 100, prompt_cache_miss_tokens: 50, completion_tokens: 40 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return `http://127.0.0.1:${addr.port}`;
}

function setupApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiyan-p0-'));
  const config = loadConfig({ dataDir: dir });
  ensureDataDirs(config);
  const db = openDatabase(config.dbPath);
  runMigrations(db);
  const app = createApp({ db, config });
  cleanups.push(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { app, db, config };
}

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

describe('P0 audit fixes', () => {
  it('excludes assisted (open-book) answers from accuracy, coverage and wrongbook mastery', async () => {
    const { app } = setupApp();
    const bank = await (await app.request('/api/banks/seed-sample', { method: 'POST' })).json();
    const qs = await (await app.request(`/api/banks/${bank.id}/questions`)).json();
    const target = qs.find(
      (q: { type: string; answer: string | null; orderInBank: number }) =>
        q.type === 'SINGLE' && q.answer === 'B',
    );
    expect(target).toBeTruthy();

    const session = await (
      await app.request('/api/study/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bankId: bank.id, mode: 'RECITE', filter: {} }),
      })
    ).json();

    // 背题模式（assisted）答对：不计入统计、不进错题本、不标掌握
    const a1 = await (
      await app.request('/api/study/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          questionId: target.id,
          mode: 'RECITE',
          userAnswer: 'B',
          runId: session.roundId,
          assisted: true,
        }),
      })
    ).json();
    expect(a1.assisted).toBe(true);
    expect(a1.correct).toBe(true);

    const overview1 = await (await app.request('/api/stats/overview?weeks=8')).json();
    expect(overview1.totalAttempts).toBe(0);
    expect(overview1.todayAttempts).toBe(0);
    expect(overview1.overallAccuracy).toBe(0);
    expect(overview1.bankStats[0].attempts).toBe(0);
    expect(overview1.bankStats[0].uniqueDone).toBe(0);
    const bankAfter = await (await app.request(`/api/banks/${bank.id}`)).json();
    expect(bankAfter.bank.answeredCount).toBe(0);

    // 背题轮次内可回放 assisted 标记
    const resumed = await (
      await app.request('/api/study/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bankId: bank.id, mode: 'RECITE', filter: {} }),
      })
    ).json();
    expect(resumed.roundAnswers[target.id]?.assisted).toBe(true);

    // 先闭卷答错进入错题本
    await app.request('/api/study/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: target.id, mode: 'SEQUENTIAL', userAnswer: 'A' }),
    });
    const wrong1 = await (await app.request('/api/wrongbook?tab=unmastered')).json();
    expect(wrong1.items.some((x: { id: number }) => x.id === target.id)).toBe(true);

    // 背题模式答对不得把错题标为已掌握
    await app.request('/api/study/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        questionId: target.id,
        mode: 'RECITE',
        userAnswer: 'B',
        assisted: true,
      }),
    });
    const wrong2 = await (await app.request('/api/wrongbook?tab=unmastered')).json();
    expect(wrong2.items.some((x: { id: number }) => x.id === target.id)).toBe(true);

    // 闭卷答对后才计分并自动掌握
    await app.request('/api/study/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: target.id, mode: 'SEQUENTIAL', userAnswer: 'B' }),
    });
    const overview2 = await (await app.request('/api/stats/overview?weeks=8')).json();
    expect(overview2.totalAttempts).toBe(2); // 一次闭卷答错 + 一次闭卷答对；assisted 两次被排除
    expect(overview2.overallAccuracy).toBe(50);
    const mastered = await (await app.request('/api/wrongbook?tab=mastered')).json();
    expect(mastered.items.some((x: { id: number }) => x.id === target.id)).toBe(true);
  });

  it('saves and restores exam drafts, lists history with progress, and rejects re-submission', async () => {
    const { app } = setupApp();
    const bank = await (await app.request('/api/banks/seed-sample', { method: 'POST' })).json();
    const exam = await (
      await app.request('/api/exams', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bankId: bank.id, filter: {}, count: 3 }),
      })
    ).json();
    expect(exam.questions).toHaveLength(3);
    const q1 = exam.questions[0];
    const q2 = exam.questions[1];

    const draftRes = await app.request(`/api/exams/${exam.id}/draft`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        durationMs: 23_000,
        currentIndex: 2,
        answers: {
          [q1.id]: { userAnswer: 'B', durationMs: 1200 },
          [q2.id]: { userAnswer: '我的简答', durationMs: 3400 },
          '999999': { userAnswer: 'X' },
        },
      }),
    });
    expect(draftRes.status).toBe(200);

    const hydrated = await (await app.request(`/api/exams/${exam.id}`)).json();
    expect(hydrated.status).toBe('IN_PROGRESS');
    expect(hydrated.currentIndex).toBe(2);
    expect(hydrated.durationMs).toBe(23_000);
    expect(hydrated.answers[String(q1.id)].userAnswer).toBe('B');
    expect(hydrated.answers[String(q1.id)].durationMs).toBe(1200);
    expect(hydrated.answers[String(q2.id)].userAnswer).toBe('我的简答');
    expect(hydrated.answers['999999']).toBeUndefined();

    // Saving a draft must not create attempts or affect stats
    const overviewBefore = await (await app.request('/api/stats/overview?weeks=8')).json();
    expect(overviewBefore.totalAttempts).toBe(0);

    const history1 = await (await app.request('/api/exams')).json();
    const item1 = history1.find((e: { id: string }) => e.id === exam.id);
    expect(item1.status).toBe('IN_PROGRESS');
    expect(item1.answeredCount).toBe(2);
    expect(item1.currentIndex).toBe(2);
    expect(item1.durationMs).toBe(23_000);

    const submitted = await app.request(`/api/exams/${exam.id}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        durationMs: 30_000,
        answers: {
          [q1.id]: { userAnswer: 'B', durationMs: 1200 },
          [q2.id]: { userAnswer: '我的简答', durationMs: 3400 },
        },
      }),
    });
    expect(submitted.status).toBe(200);

    // Only answered exam questions are recorded as attempts; blank/unanswered ones stay out of coverage & stats
    const overviewAfter = await (await app.request('/api/stats/overview?weeks=8')).json();
    expect(overviewAfter.totalAttempts).toBe(2);

    // After submission drafts can no longer overwrite answers, and re-submit is rejected
    const lateDraft = await app.request(`/api/exams/${exam.id}/draft`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ durationMs: 1, answers: { [q1.id]: { userAnswer: 'A' } } }),
    });
    expect(lateDraft.status).toBe(409);
    const resubmit = await app.request(`/api/exams/${exam.id}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ durationMs: 1, answers: {} }),
    });
    expect(resubmit.status).toBe(409);

    const history2 = await (await app.request('/api/exams')).json();
    const item2 = history2.find((e: { id: string }) => e.id === exam.id);
    expect(item2.status).toBe('SUBMITTED');
    expect(item2.answeredCount).toBe(2);
  });

  it('previews batch generation with exact counts and cost, aligns text AI answers, archives previous analysis, and retries failed questions only', async () => {
    let hideId: number | null = null;
    const baseUrl = await startMockBatchLlm((body) => {
      const messages = body.messages as Array<{ content: string }>;
      const content = messages[messages.length - 1].content;
      const ids = [...content.matchAll(/\[ID:(\d+)\]/g)].map((m) => Number(m[1]));
      return {
        items: ids
          .filter((id) => id !== hideId)
          .map((id) => {
            if (id === qTextId) {
              return {
                id,
                answer: '社会主义时期（选项无正确项）',
                analysis: '新解析：社会主义时期',
                confidence: 96,
              };
            }
            return { id, answer: 'A', analysis: `新解析 ${id}`, confidence: 92 };
          }),
      };
    });

    const { app } = setupApp();
    // No provider yet -> preview explains why it cannot start
    const bank = await (
      await app.request('/api/banks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '预检测试库' }),
      })
    ).json();
    const emptyPreview = await (
      await app.request(`/api/generate/${bank.id}/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'ALL' }),
      })
    ).json();
    expect(emptyPreview.ready).toBe(false);
    expect(emptyPreview.reason).toContain('模型');

    await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '主部',
        baseUrl,
        apiKey: 'sk-1',
        model: 'deepseek-flash',
        isPrimary: true,
        priceHitPerM: 0.5,
        priceMissPerM: 2,
        priceOutPerM: 8,
      }),
    });

    const mk = async (body: Record<string, unknown>) =>
      (
        await app.request(`/api/banks/${bank.id}/questions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json();
    const qMissing1 = await mk({ stem: '缺答案一', type: 'SINGLE', options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }], answer: null });
    const qMissing2 = await mk({ stem: '缺答案二', type: 'SINGLE', options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }], answer: null });
    const qOld = await mk({
      stem: '有答案有旧解析',
      type: 'SINGLE',
      options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
      answer: 'A',
      analysis: '旧解析原文',
    });
    const qTextId = (
      await mk({
        stem: '文字答案对齐测试',
        type: 'SINGLE',
        options: [
          { key: 'A', text: '过渡时期' },
          { key: 'B', text: '新民主主义时期' },
          { key: 'C', text: '社会主义初级阶段' },
          { key: 'D', text: '社会主义时期' },
        ],
        answer: 'D',
        analysis: '旧解析：社会主义时期',
      })
    ).id as number;

    const previewAll = await (
      await app.request(`/api/generate/${bank.id}/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'ALL' }),
      })
    ).json();
    expect(previewAll.ready).toBe(true);
    expect(previewAll.targetCount).toBe(4);
    expect(previewAll.skipCount).toBe(0);
    expect(previewAll.byScope.MISSING).toBe(2);
    expect(previewAll.tokensIn).toBeGreaterThan(0);
    expect(previewAll.tokensOut).toBeGreaterThan(0);
    expect(previewAll.estimatedCny).toBeGreaterThan(0);
    expect(previewAll.priceBasis).toBe('custom');

    const previewMissing = await (
      await app.request(`/api/generate/${bank.id}/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'MISSING' }),
      })
    ).json();
    expect(previewMissing.targetCount).toBe(2);
    expect(previewMissing.skipCount).toBe(2);

    const job1 = await (
      await app.request(`/api/generate/${bank.id}/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'ALL', waitForCompletion: true }),
      })
    ).json();
    expect(job1.stage).toBe('COMPLETED');
    expect(job1.done).toBe(4);
    expect(job1.failedIds).toEqual([]);

    const oldAfter = await (await app.request(`/api/questions/${qOld.id}`)).json();
    expect(oldAfter.analysis).toContain('新解析');
    expect(oldAfter.previousAnalysis).toBe('旧解析原文');
    expect(oldAfter.answerVerified).toBe(true);

    // AI 返回文字 + 括号注释，唯一对齐到选项 D → 不再误报冲突
    const textAfter = await (await app.request(`/api/questions/${qTextId}`)).json();
    expect(textAfter.aiAnswer).toBe('D');
    expect(textAfter.answerVerified).toBe(true);
    expect(textAfter.answer).toBe('D');
    expect(textAfter.previousAnalysis).toBe('旧解析：社会主义时期');
    const jobAfter = await (await app.request(`/api/generate/${bank.id}`)).json();
    expect(jobAfter.conflictCount).toBe(0);
    expect(jobAfter.failedIds).toEqual([]);

    // Simulate one question failing (mock omits it) -> failed list captured; targeted retry only processes it
    hideId = qMissing2.id;
    // reset missing answers so MISSING has two targets, then hide one
    await app.request(`/api/questions/${qMissing1.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answer: null }),
    });
    await app.request(`/api/questions/${qMissing2.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answer: null }),
    });
    const jobFail = await (
      await app.request(`/api/generate/${bank.id}/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'MISSING', waitForCompletion: true }),
      })
    ).json();
    expect(jobFail.failedIds).toContain(qMissing2.id);
    expect(jobFail.failedIds).not.toContain(qMissing1.id);
    expect(jobFail.fail).toBe(1);

    hideId = null;
    const jobRetry = await (
      await app.request(`/api/generate/${bank.id}/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          scope: 'MISSING',
          questionIds: jobFail.failedIds,
          waitForCompletion: true,
        }),
      })
    ).json();
    expect(jobRetry.total).toBe(1);
    expect(jobRetry.ok).toBe(1);
    expect(jobRetry.failedIds).toEqual([]);
    const retried = await (await app.request(`/api/questions/${qMissing2.id}`)).json();
    expect(retried.answer).toBe('A');
  });

  it('lists conflicts for review and restores archived analysis when keeping the original answer', async () => {
    const { app, db } = setupApp();
    const bank = await (
      await app.request('/api/banks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '复核台测试库' }),
      })
    ).json();
    const q = await (
      await app.request(`/api/banks/${bank.id}/questions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stem: '冲突题',
          type: 'SINGLE',
          options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
          answer: 'B',
          analysis: '新解析偏向 A',
          previousAnalysis: '旧解析支持 B',
        }),
      })
    ).json();
    db.prepare(
      'UPDATE questions SET original_answer = ?, ai_answer = ?, answer_verified = 0 WHERE id = ?',
    ).run('B', 'A', q.id);

    const detail = await (await app.request(`/api/banks/${bank.id}`)).json();
    expect(detail.conflictCount).toBe(1);

    const conflicts = await (await app.request(`/api/banks/${bank.id}/conflicts`)).json();
    expect(conflicts.questions).toHaveLength(1);
    expect(conflicts.questions[0].id).toBe(q.id);
    expect(conflicts.questions[0].aiAnswer).toBe('A');
    expect(conflicts.questions[0].originalAnswer).toBe('B');
    expect(conflicts.questions[0].previousAnalysis).toBe('旧解析支持 B');

    // Keeping original restores archived analysis and clears the conflict
    const resolved = await (
      await app.request(`/api/ai/conflict/${q.id}/resolve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ choice: 'original' }),
      })
    ).json();
    expect(resolved.answer).toBe('B');
    expect(resolved.answerVerified).toBe(true);
    expect(resolved.originalAnswer).toBeNull();
    expect(resolved.analysis).toBe('旧解析支持 B');
    expect(resolved.previousAnalysis).toBeNull();

    const after = await (await app.request(`/api/banks/${bank.id}/conflicts`)).json();
    expect(after.questions).toHaveLength(0);
    // Review resolution must not create any attempt records
    const overview = await (await app.request('/api/stats/overview?weeks=8')).json();
    expect(overview.totalAttempts).toBe(0);
  });
});
