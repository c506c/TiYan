import crypto from 'node:crypto';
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
import { BankRepo } from '../repos/bank-repo.js';
import { QuestionRepo } from '../repos/question-repo.js';
import { BackupService } from '../services/backup-service.js';
import { GenerateWorker } from '../services/generate-worker.js';
import { LlmClient } from '../services/llm-client.js';
import { ThreeMinistriesService } from '../services/three-ministries.js';
import { ProviderRepo } from '../repos/provider-repo.js';
import { createGracefulShutdown } from '../shutdown.js';
import {
  assertFileSizeLimit,
  loadZipChecked,
  MAX_IMAGE_BYTES,
  PayloadLimitError,
  readZipEntryBuffer,
} from '../utils/validation.js';

// Valid minimal 1x1 PNG
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const cleanups: (() => Promise<void> | void)[] = [];

function setupApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiyan-v012-'));
  const config = loadConfig({ dataDir: dir });
  ensureDataDirs(config);
  const db = openDatabase(config.dbPath);
  runMigrations(db);
  const app = createApp({ db, config });
  cleanups.push(() => {
    try {
      db.close();
    } catch {
      // already closed in shutdown test
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { app, db, config, dir };
}

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

describe('v0.1.2 reliability and security fixes', () => {
  it('closes SSE streams immediately for terminal generate and import jobs', async () => {
    const { app, db } = setupApp();
    const bank = await (await app.request('/api/banks/seed-sample', { method: 'POST' })).json();
    const now = Date.now();

    db.prepare(
      `INSERT INTO generate_jobs
       (owner_id, bank_id, stage, scope, chapters_json, concurrency, reasoning_effort, use_three_ministries,
        total, done, ok, fail, conflict_count, cache_hit_tokens, cache_miss_tokens, output_tokens,
        completed_ids_json, failed_ids_json, message, error_message, updated_at)
       VALUES ('local', ?, 'COMPLETED', 'MISSING', '[]', 2, 'low', 0, 1, 1, 1, 0, 0, 0, 0, 0, '[]', '[]', 'done', NULL, ?)`,
    ).run(bank.id, now);

    const genRes = await app.request(`/api/generate/${bank.id}/events`);
    expect(genRes.status).toBe(200);
    const genText = await genRes.text();
    expect(genText).toContain('COMPLETED');

    const pasteRes = await app.request('/api/imports/paste', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        bankName: 'Terminals',
        rawText: '1. 测试题\nA. 甲\nB. 乙\n答案：A',
        sourceMode: 'OFFLINE',
      }),
    });
    const job = await pasteRes.json();
    db.prepare(`UPDATE import_jobs SET stage = 'PREVIEW' WHERE id = ?`).run(job.id);

    const impRes = await app.request(`/api/imports/${job.id}/events`);
    expect(impRes.status).toBe(200);
    const impText = await impRes.text();
    expect(impText).toContain('PREVIEW');
  });

  it('releases generate-worker runningKeys even when upsertJob throws before processing batches', async () => {
    const { db } = setupApp();
    const qRepo = new QuestionRepo(db);
    const bRepo = new BankRepo(db, qRepo);
    const pRepo = new ProviderRepo(db);
    const three = new ThreeMinistriesService(db, new LlmClient(), pRepo, qRepo);
    const worker = new GenerateWorker(db, qRepo, three, pRepo);
    const bank = bRepo.seedSampleBank('local');

    const workerAny = worker as unknown as {
      upsertJob: (...args: unknown[]) => void;
    };
    const origUpsert = workerAny.upsertJob.bind(worker);
    let failOnce = true;
    workerAny.upsertJob = (...args: unknown[]) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('simulated upsert failure');
      }
      origUpsert(...args);
    };

    await expect(worker.run('local', { bankId: bank.id, scope: 'MISSING' })).rejects.toThrow(
      'simulated upsert failure',
    );
    // Must not remain deadlocked
    const retry = await worker.run('local', { bankId: bank.id, scope: 'MISSING', questionIds: [999999] });
    expect(retry.stage).toBe('COMPLETED');
  });

  it('validates IDs, malformed JSON, URL schemes, question payloads, conflict state, and image bytes', async () => {
    const { app } = setupApp();

    // Malformed JSON -> 400 (not 500)
    const badJson = await app.request('/api/banks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{invalid-json',
    });
    expect(badJson.status).toBe(400);

    // Invalid IDs -> 400
    expect((await app.request('/api/banks/abc')).status).toBe(400);
    expect((await app.request('/api/banks/0')).status).toBe(400);
    expect((await app.request('/api/questions/xyz')).status).toBe(400);
    expect((await app.request('/api/providers/bad/models')).status).toBe(400);
    expect((await app.request('/%00')).status).toBe(400);

    // Non-http(s) baseUrl -> 400
    const badUrl = await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'bad',
        baseUrl: 'file:///etc/passwd',
        apiKey: 'sk-test',
        model: 'gpt',
      }),
    });
    expect(badUrl.status).toBe(400);

    // Create sample bank & test question Zod validation + non-conflict resolve + batch-chapter range
    const bank = await (await app.request('/api/banks/seed-sample', { method: 'POST' })).json();
    const qs = await (await app.request(`/api/banks/${bank.id}/questions`)).json();
    const nonConflict = qs.find((q: { originalAnswer: string | null }) => !q.originalAnswer);

    expect(
      (
        await app.request(`/api/banks/${bank.id}/questions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'SINGLE' }), // missing stem
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await app.request(`/api/questions/${nonConflict.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'INVALID_TYPE' }),
        })
      ).status,
    ).toBe(400);

    const patched = await (
      await app.request(`/api/questions/${nonConflict.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chapter: 'Updated Chapter' }),
      })
    ).json();
    expect(patched.chapter).toBe('Updated Chapter');
    expect(patched.type).toBe(nonConflict.type);

    expect(
      (
        await app.request(`/api/banks/${bank.id}/batch-chapter`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chapter: 'X', by: 'order', from: 10, to: 1 }),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await app.request(`/api/ai/conflict/${nonConflict.id}/resolve`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ choice: 'original' }),
        })
      ).status,
    ).toBe(409);

    // Import validation
    expect(
      (
        await app.request('/api/imports/nonexistent/start', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ concurrency: 2 }),
        })
      ).status,
    ).toBe(404);

    // Image magic-byte check
    const fakeForm = new FormData();
    fakeForm.append('file', new File([Buffer.from('<html>xss</html>')], 'evil.png', { type: 'image/png' }));
    expect((await app.request('/api/images', { method: 'POST', body: fakeForm })).status).toBe(400);

    const okForm = new FormData();
    okForm.append('file', new File([TINY_PNG], 'ok.png', { type: 'image/png' }));
    expect((await app.request('/api/images', { method: 'POST', body: okForm })).status).toBe(201);
  });

  it('enforces exam SUBMITTED & membership checks in self-grade', async () => {
    const { app } = setupApp();
    const bank = await (await app.request('/api/banks/seed-sample', { method: 'POST' })).json();
    const qs = await (await app.request(`/api/banks/${bank.id}/questions`)).json();
    const exam = await (
      await app.request('/api/exams', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bankId: bank.id, count: 2 }),
      })
    ).json();

    const res = await app.request(`/api/exams/${exam.id}/self-grade`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ questionId: qs[0].id, correct: true }),
    });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain('尚未交卷');
  });

  it('enforces file/ZIP limits and rejects invalid backup schemas without wiping DB', async () => {
    const { app, db, config } = setupApp();
    const oversized = { size: MAX_IMAGE_BYTES + 1 } as File;
    expect(() => assertFileSizeLimit(oversized, MAX_IMAGE_BYTES, '图片')).toThrow(PayloadLimitError);

    // Compressed bomb test against small limit
    const bombZip = new JSZip();
    bombZip.file('huge.txt', Buffer.alloc(64 * 1024, 'A'));
    const bombBytes = await bombZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const loaded = await loadZipChecked(bombBytes, { maxEntries: 10 });
    await expect(
      readZipEntryBuffer(loaded.file('huge.txt')!, { totalBytes: 0 }, { maxTotalBytes: 1024 }),
    ).rejects.toThrow(PayloadLimitError);

    // Seed existing data, then attempt restore with SHA-valid but schema-invalid backup
    await app.request('/api/banks/seed-sample', { method: 'POST' });
    const beforeCount = (db.prepare('SELECT COUNT(*) AS c FROM banks').get() as { c: number }).c;
    expect(beforeCount).toBe(1);

    const badDataJson = JSON.stringify({ version: 99, exportedAt: Date.now(), banks: 'nope' });
    const badSha = crypto.createHash('sha256').update(badDataJson, 'utf-8').digest('hex');
    const badBackup = new JSZip();
    badBackup.file('data.json', badDataJson);
    badBackup.file(
      'manifest.json',
      JSON.stringify({
        app: 'TiYan',
        formatVersion: 1,
        exportedAt: Date.now(),
        dataSha256: badSha,
        bankCount: 0,
        questionCount: 0,
        imageCount: 0,
      }),
    );
    const badBytes = await badBackup.generateAsync({ type: 'nodebuffer' });
    await expect(
      new BackupService().restoreFullBackup(db, 'local', config.imagesDir, badBytes),
    ).rejects.toThrow('结构校验失败');

    const afterCount = (db.prepare('SELECT COUNT(*) AS c FROM banks').get() as { c: number }).c;
    expect(afterCount).toBe(1);
  });

  it('preserves inline [[IMG:...]] and recent uploads during GC, backs them up, and strips them on archive import', async () => {
    const { app, db, config } = setupApp();
    const qRepo = new QuestionRepo(db);
    const bRepo = new BankRepo(db, qRepo);
    const bank = bRepo.createBank('local', { name: 'Img Test' });

    const inlineImg = 'inline_analysis.png';
    const freshImg = 'fresh_upload.png';
    const staleImg = 'stale_orphan.png';
    fs.writeFileSync(path.join(config.imagesDir, inlineImg), TINY_PNG);
    fs.writeFileSync(path.join(config.imagesDir, freshImg), TINY_PNG);
    fs.writeFileSync(path.join(config.imagesDir, staleImg), TINY_PNG);
    const oldTime = new Date(Date.now() - 20 * 60 * 1000);
    fs.utimesSync(path.join(config.imagesDir, staleImg), oldTime, oldTime);

    qRepo.createQuestion('local', bank.id, {
      stem: '看图题',
      type: 'SINGLE',
      options: [{ key: 'A', text: '甲' }],
      answer: 'A',
      analysis: `详见 [[IMG:${inlineImg}]]`,
      images: [],
    });

    const deleted = qRepo.gcUnreferencedImages(config.imagesDir);
    expect(deleted).toBe(1);
    expect(fs.existsSync(path.join(config.imagesDir, inlineImg))).toBe(true);
    expect(fs.existsSync(path.join(config.imagesDir, freshImg))).toBe(true);
    expect(fs.existsSync(path.join(config.imagesDir, staleImg))).toBe(false);

    // Full backup must include image referenced only via [[IMG:...]]
    const backupBytes = await new BackupService().exportFullBackup(db, 'local', config.imagesDir);
    const backupZip = await JSZip.loadAsync(backupBytes);
    expect(backupZip.file(`images/${inlineImg}`)).toBeTruthy();

    // Archive import strips [[IMG:...]] from analysis into images[]
    const qbk = new JSZip();
    qbk.file(
      'bank.json',
      JSON.stringify({
        version: 3,
        name: 'Inline Archive',
        questions: [
          {
            type: 'SINGLE',
            stem: '题干 [[IMG:fig1.png]]',
            options: [{ key: 'A', text: '甲' }],
            answer: 'A',
            analysis: '解析 [[IMG:fig2.png]]',
            images: [],
          },
        ],
      }),
    );
    qbk.file('images/fig1.png', TINY_PNG);
    qbk.file('images/fig2.png', TINY_PNG);
    const qbkBytes = await qbk.generateAsync({ type: 'nodebuffer' });
    const form = new FormData();
    form.append('file', new File([qbkBytes], 'inline.qbk', { type: 'application/zip' }));
    const imp = await app.request('/api/imports/archive', { method: 'POST', body: form });
    expect(imp.status).toBe(201);
    const impBody = await imp.json();
    const impQs = qRepo.listByBank('local', impBody.bankId);
    expect(impQs[0].stem).not.toContain('[[IMG:');
    expect(impQs[0].analysis).not.toContain('[[IMG:');
    expect(impQs[0].images).toHaveLength(2);
  });

  it('times out hanging metadata requests, falls back on stream_options 400, and awaits async onDelta sequentially', async () => {
    // 1. Hanging server for listModels timeout
    const hangServer = http.createServer(() => {
      // intentionally never respond
    });
    await new Promise<void>((resolve) => hangServer.listen(0, '127.0.0.1', resolve));
    const hangPort = (hangServer.address() as { port: number }).port;
    cleanups.push(() => new Promise<void>((resolve) => hangServer.close(() => resolve())));

    const client = new LlmClient();
    await expect(
      client.listModels(
        { baseUrl: `http://127.0.0.1:${hangPort}`, apiKey: 'sk-test' },
        { timeoutMs: 120 },
      ),
    ).rejects.toThrow();

    // 2. stream_options fallback + ordered async onDelta
    let calls = 0;
    const streamServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        calls++;
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}');
        if (body.stream_options) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'unknown field: stream_options' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'A' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'B' }, finish_reason: 'stop' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((resolve) => streamServer.listen(0, '127.0.0.1', resolve));
    const streamPort = (streamServer.address() as { port: number }).port;
    cleanups.push(() => new Promise<void>((resolve) => streamServer.close(() => resolve())));

    const events: string[] = [];
    const result = await client.chatStream(
      {
        id: 1,
        ownerId: 'local',
        name: 'mock',
        baseUrl: `http://127.0.0.1:${streamPort}`,
        apiKey: 'sk-test',
        model: 'mock-model',
        wireApi: 'chat_completions',
        enabled: true,
        isPrimary: true,
        supportsVision: false,
        temperature: null,
        requestParamsJson: null,
        createdAt: Date.now(),
      },
      { messages: [{ role: 'user', content: 'hi' }] },
      async (delta) => {
        if (delta.text === 'A') {
          await new Promise((r) => setTimeout(r, 40));
        }
        events.push(delta.text);
      },
    );
    expect(calls).toBe(2);
    expect(result.content).toBe('AB');
    expect(events).toEqual(['A', 'B']);
  });

  it('checkpoints WAL and closes DB on graceful shutdown', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiyan-shutdown-'));
    const config = loadConfig({ dataDir: dir });
    ensureDataDirs(config);
    const db = openDatabase(config.dbPath);
    runMigrations(db);
    db.prepare(
      `INSERT INTO banks (owner_id, name, created_at, updated_at) VALUES ('local', 'WAL Check', 1, 1)`,
    ).run();

    let serverClosed = false;
    let exitCode: number | null = null;
    const shutdown = createGracefulShutdown({
      db,
      closeServer: async () => {
        serverClosed = true;
      },
      exit: (code) => {
        exitCode = code;
      },
      logger: { log: () => {}, error: () => {} },
    });

    await shutdown('SIGTERM');
    expect(serverClosed).toBe(true);
    expect(exitCode).toBe(0);

    const walPath = `${config.dbPath}-wal`;
    const walSize = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
    expect(walSize).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
