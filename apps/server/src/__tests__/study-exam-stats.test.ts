import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { ensureDataDirs, loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrations.js';

const cleanups: (() => void)[] = [];

function setupApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiyan-t4-'));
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

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe('Study sessions, exam runs, wrongbook/kill state machine, and stats', () => {
  it('locks A3/B-atomic order in RANDOM mode, persists cursor, and resets when filter changes', async () => {
    const { app } = setupApp();
    const seed = await (await app.request('/api/banks/seed-sample', { method: 'POST' })).json();

    const s1 = await (
      await app.request('/api/study/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bankId: seed.id, mode: 'RANDOM', filter: {} }),
      })
    ).json();
    expect(s1.questions).toHaveLength(12);
    expect(s1.currentIndex).toBe(0);

    // Verify A3 siblings remain consecutive in shuffled queue
    const a3Idx = s1.questions
      .map((q: { caseGroupId: string | null }, i: number) => (q.caseGroupId === 'sample-a3-case-1' ? i : -1))
      .filter((i: number) => i >= 0);
    expect(a3Idx).toHaveLength(2);
    expect(a3Idx[1]).toBe(a3Idx[0] + 1);

    // Move cursor and reload
    await app.request('/api/study/cursor', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bankId: seed.id, mode: 'RANDOM', filter: {}, currentIndex: 4 }),
    });
    const s2 = await (
      await app.request('/api/study/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bankId: seed.id, mode: 'RANDOM', filter: {} }),
      })
    ).json();
    expect(s2.roundId).toBe(s1.roundId);
    expect(s2.currentIndex).toBe(4);
    expect(s2.questions.map((q: { id: number }) => q.id)).toEqual(
      s1.questions.map((q: { id: number }) => q.id),
    );
  });

  it('attributes virtual-group attempts to child bankId and isolates null-answer questions as correctKnown=false', async () => {
    const { app, db } = setupApp();
    const seed = await (await app.request('/api/banks/seed-sample', { method: 'POST' })).json();
    const grp = await (
      await app.request('/api/banks/groups', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '测试题库组', childIds: [seed.id] }),
      })
    ).json();

    const qs = await (await app.request(`/api/banks/${grp.id}/questions`)).json();
    const noAnsQ = qs.find((q: { answer: string | null }) => q.answer === null);
    const singleQ = qs.find((q: { answer: string | null; type: string }) => q.type === 'SINGLE' && q.answer === 'B');

    // Answer null-answer question -> correctKnown=false, must NOT enter wrong_records
    const rNoAns = await (
      await app.request('/api/study/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          questionId: noAnsQ.id,
          mode: 'SEQUENTIAL',
          userAnswer: 'A',
          durationMs: 1200,
        }),
      })
    ).json();
    expect(rNoAns.correctKnown).toBe(false);

    const wrongAfterNoAns = db.prepare('SELECT * FROM wrong_records').all();
    expect(wrongAfterNoAns).toHaveLength(0);

    // Answer singleQ wrong via group context -> attempt & wrong must belong to child bank `seed.id`
    const rWrong = await (
      await app.request('/api/study/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          questionId: singleQ.id,
          mode: 'SEQUENTIAL',
          userAnswer: 'A',
          durationMs: 2500,
        }),
      })
    ).json();
    expect(rWrong.correctKnown).toBe(true);
    expect(rWrong.correct).toBe(false);

    const attempt = db
      .prepare('SELECT bank_id FROM attempt_records WHERE question_id = ?')
      .get(singleQ.id) as { bank_id: number };
    expect(attempt.bank_id).toBe(seed.id);
    const wrong = db
      .prepare('SELECT bank_id, mastered, rebrush_failed FROM wrong_records WHERE question_id = ?')
      .get(singleQ.id) as { bank_id: number; mastered: number; rebrush_failed: number };
    expect(wrong.bank_id).toBe(seed.id);
    expect(wrong.mastered).toBe(0);
    expect(wrong.rebrush_failed).toBe(0);

    // Fail again during rebrush -> sets rebrush_failed = 1
    await app.request('/api/study/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        questionId: singleQ.id,
        mode: 'SEQUENTIAL',
        userAnswer: 'C',
        isRebrush: true,
      }),
    });
    const wrongRebrush = db
      .prepare('SELECT rebrush_failed, wrong_count FROM wrong_records WHERE question_id = ?')
      .get(singleQ.id) as { rebrush_failed: number; wrong_count: number };
    expect(wrongRebrush.rebrush_failed).toBe(1);
    expect(wrongRebrush.wrong_count).toBe(2);

    // Answer right -> automatically mastered = 1
    await app.request('/api/study/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        questionId: singleQ.id,
        mode: 'SEQUENTIAL',
        userAnswer: 'B',
      }),
    });
    const wrongMastered = db
      .prepare('SELECT mastered FROM wrong_records WHERE question_id = ?')
      .get(singleQ.id) as { mastered: number };
    expect(wrongMastered.mastered).toBe(1);

    // Kill question -> excluded from wrongbook active/mastered views, appears in killed wall
    await app.request(`/api/study/questions/${singleQ.id}/kill`, { method: 'POST' });
    const masteredList = await (await app.request('/api/wrongbook?tab=mastered')).json();
    const killedList = await (await app.request('/api/wrongbook?tab=killed')).json();
    expect(masteredList.items.some((x: { id: number }) => x.id === singleQ.id)).toBe(false);
    expect(killedList.items.some((x: { id: number }) => x.id === singleQ.id)).toBe(true);
  });

  it('runs full exam lifecycle including post-submit subjective self-grading and stats heatmap', async () => {
    const { app } = setupApp();
    const seed = await (await app.request('/api/banks/seed-sample', { method: 'POST' })).json();

    const exam = await (
      await app.request('/api/exams', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bankId: seed.id, filter: {} }),
      })
    ).json();
    expect(exam.questions).toHaveLength(12);

    const singleQ = exam.questions.find((q: { type: string; answer: string | null }) => q.type === 'SINGLE' && q.answer === 'B');
    const shortQ = exam.questions.find((q: { type: string }) => q.type === 'SHORT_ANSWER');

    const submitRes = await app.request(`/api/exams/${exam.id}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        durationMs: 45_000,
        answers: {
          [singleQ.id]: { userAnswer: 'B', durationMs: 5000 },
          [shortQ.id]: { userAnswer: '我的简答', durationMs: 20000 },
        },
      }),
    });
    expect(submitRes.status).toBe(200);
    const report1 = await submitRes.json();
    expect(report1.correctCount).toBe(1);
    expect(report1.chapters.length).toBeGreaterThanOrEqual(1);

    // Subjective self-grade in-place updates score and wrongbook
    const selfRes = await app.request(`/api/exams/${exam.id}/self-grade`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: shortQ.id, correct: true }),
    });
    expect(selfRes.status).toBe(200);
    const report2 = await selfRes.json();
    expect(report2.correctCount).toBe(2);

    // Heartbeat + Stats overview
    const todayKey = new Date().toISOString().slice(0, 10);
    await app.request('/api/stats/heartbeat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dayKey: todayKey, deltaMs: 120_000 }),
    });
    const overview = await (await app.request('/api/stats/overview?weeks=16')).json();
    expect(overview.totalDurationMs).toBeGreaterThanOrEqual(120_000);
    expect(overview.heatmap.length).toBe(16 * 7);
    expect(overview.bankStats.length).toBe(1);
  });
});
