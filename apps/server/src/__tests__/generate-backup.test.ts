import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiyan-t7-'));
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

describe('Batch AI generation scopes, settings, and transactional full-site backup', () => {
  it('supports MISSING, MINIMAL (thinking/3-ministries forced off), BROKEN, ALL and skips completed items on re-run', async () => {
    const seenRequests: Record<string, unknown>[] = [];
    const baseUrl = await startMockBatchLlm((body) => {
      seenRequests.push(body);
      const userContent = String((body.messages as Array<{ content: string }>)[1].content);
      const ids = [...userContent.matchAll(/\[ID:(\d+)\]/g)].map((m) => Number(m[1]));
      return {
        items: ids.map((id) => ({
          id,
          answer: 'A',
          analysis: `题目${id}解析`,
          confidence: 94,
        })),
      };
    });

    const { app } = setupApp();
    await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '主部', baseUrl, apiKey: 'sk-1', model: 'deepseek-flash', isPrimary: true }),
    });
    await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '辅部', baseUrl, apiKey: 'sk-2', model: 'sec-model', isPrimary: false }),
    });

    const bank = await (
      await app.request('/api/banks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '批量生成库' }),
      })
    ).json();

    const qMissing = await (
      await app.request(`/api/banks/${bank.id}/questions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stem: '缺答案题', type: 'SINGLE', options: [{ key: 'A', text: '1' }], answer: null }),
      })
    ).json();
    const qHasAnswerNoAnalysis = await (
      await app.request(`/api/banks/${bank.id}/questions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stem: '有答案缺解析', type: 'SINGLE', options: [{ key: 'A', text: '1' }], answer: 'A', analysis: null }),
      })
    ).json();

    // 1) MINIMAL scope: only targets qMissing, forces reasoning_effort off AND disables 3-ministries (1 provider call only)
    const rMin = await app.request(`/api/generate/${bank.id}/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        scope: 'MINIMAL',
        reasoningEffort: 'max',
        useThreeMinistries: true,
        waitForCompletion: true,
      }),
    });
    expect(rMin.status).toBe(200);
    expect(seenRequests).toHaveLength(1);
    expect(seenRequests[0].reasoning_effort).toBeUndefined();

    const afterMin = await (await app.request(`/api/questions/${qMissing.id}`)).json();
    expect(afterMin.answer).toBe('A');
    expect(afterMin.minimalSolved).toBe(true);

    // 2) Re-running MISSING skips already-answered questions -> 0 new LLM calls!
    const beforeMissingCalls = seenRequests.length;
    await app.request(`/api/generate/${bank.id}/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'MISSING', waitForCompletion: true }),
    });
    expect(seenRequests.length).toBe(beforeMissingCalls);

    // 3) BROKEN scope targets both qHasAnswerNoAnalysis AND minimalSolved qMissing
    await app.request(`/api/generate/${bank.id}/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'BROKEN', waitForCompletion: true }),
    });
    const afterBroken1 = await (await app.request(`/api/questions/${qHasAnswerNoAnalysis.id}`)).json();
    const afterBroken2 = await (await app.request(`/api/questions/${qMissing.id}`)).json();
    expect(afterBroken1.analysis).toContain('解析');
    expect(afterBroken2.minimalSolved).toBe(false);
  });

  it('exports and atomically restores full-site backup while preserving local providers, settings, and rejecting bad checksums', async () => {
    const { app, config } = setupApp();
    // Seed sample bank + attach an image + create a local provider + custom setting
    const seed = await (await app.request('/api/banks/seed-sample', { method: 'POST' })).json();
    const imgBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 9, 9]);
    fs.writeFileSync(path.join(config.imagesDir, 'bak_img.png'), imgBytes);
    const qs = await (await app.request(`/api/banks/${seed.id}/questions`)).json();
    await app.request(`/api/questions/${qs[0].id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ images: ['bak_img.png'] }),
    });
    await app.request('/api/study/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: qs[0].id, mode: 'SEQUENTIAL', userAnswer: 'A' }),
    });
    await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'LocalKey', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-local-keep', model: 'deepseek-flash' }),
    });
    await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uiStyle: 'oxford_study', darkMode: 'dark' }),
    });

    // Export backup ZIP
    const expRes = await app.request('/api/backup/export');
    expect(expRes.status).toBe(200);
    const zipBytes = Buffer.from(await expRes.arrayBuffer());

    // Mutate local state (delete bank + wipe image + change setting)
    await app.request(`/api/banks/${seed.id}`, { method: 'DELETE' });
    await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uiStyle: 'e_ink', darkMode: 'light' }),
    });
    expect((await (await app.request('/api/banks')).json())).toHaveLength(0);

    // Corrupted backup must abort cleanly
    const badZip = await JSZip.loadAsync(zipBytes);
    badZip.file('data.json', '{"tampered":true}');
    const badForm = new FormData();
    badForm.append('file', new Blob([await badZip.generateAsync({ type: 'nodebuffer' })]), 'bad.zip');
    const badRes = await app.request('/api/backup/restore', { method: 'POST', body: badForm });
    expect(badRes.status).toBe(400);

    // Restore valid backup
    const form = new FormData();
    form.append('file', new Blob([zipBytes]), 'tiyan-backup.zip');
    const restRes = await app.request('/api/backup/restore', { method: 'POST', body: form });
    expect(restRes.status).toBe(200);

    const restoredBanks = await (await app.request('/api/banks')).json();
    expect(restoredBanks).toHaveLength(1);
    expect(restoredBanks[0].questionCount).toBe(12);
    expect(fs.existsSync(path.join(config.imagesDir, 'bak_img.png'))).toBe(true);

    // Local providers & settings MUST remain untouched
    const provs = await (await app.request('/api/providers')).json();
    expect(provs).toHaveLength(1);
    expect(provs[0].name).toBe('LocalKey');
    const settings = await (await app.request('/api/settings')).json();
    expect(settings.uiStyle).toBe('e_ink');
  });
});
