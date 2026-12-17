import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { ensureDataDirs, loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrations.js';
import { extractJsonFromText, normalizeBaseUrl } from '../services/llm-client.js';
import { aggregateVerdicts, parseDeepSolveMarkdown } from '../services/three-ministries.js';

const cleanups: (() => Promise<void> | void)[] = [];

async function startMockOpenAi(
  handler: (req: { url: string; body: Record<string, unknown> }, res: http.ServerResponse) => void,
): Promise<string> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf-8');
      const body = text ? JSON.parse(text) : {};
      handler({ url: req.url ?? '', body }, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  cleanups.push(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  return `http://127.0.0.1:${addr.port}`;
}

function setupApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiyan-t6-'));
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
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe('OpenAI-compatible AI gateway, three-ministries verification, and SSE streaming', () => {
  it('normalizes Base URLs, strips null request params, masks keys, and parses heterogeneous cached tokens + fenced JSON', async () => {
    expect(normalizeBaseUrl('https://api.deepseek.com')).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(normalizeBaseUrl('https://proxy.example.com/v1/')).toBe('https://proxy.example.com/v1/chat/completions');

    let lastRequestBody: Record<string, unknown> | null = null;
    let callCount = 0;
    const baseUrl = await startMockOpenAi(({ body }, res) => {
      lastRequestBody = body;
      callCount++;
      // First call rejects response_format json_object -> triggers auto-fallback retry
      if (body.response_format) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'response_format json_object not supported' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content:
                  '这是外围说明：\n```json\n{"answer":"B","analysis":"线粒体供能","confidence":90}\n```\n祝好！',
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 120,
            prompt_tokens_details: { cached_tokens: 700 },
          },
        }),
      );
    });

    const { app, db } = setupApp();
    const provRes = await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Kimi 主部',
        baseUrl,
        apiKey: 'sk-super-secret-987654',
        model: 'kimi-k2',
        isPrimary: true,
        temperature: 0.7,
        requestParamsJson: JSON.stringify({ temperature: null, top_p: 0.9 }),
      }),
    });
    expect(provRes.status).toBe(201);

    // Keys must always be masked on GET
    const list = (await (await app.request('/api/providers')).json()) as {
      id: number;
      apiKeyMasked: string;
      apiKey?: string;
    }[];
    expect(list[0].apiKey).toBeUndefined();
    expect(list[0].apiKeyMasked).not.toContain('super-secret');
    expect(list[0].apiKeyMasked).toContain('****');

    // Run connectivity test -> verifies null param stripping (temperature omitted, top_p present)
    const testRes = await app.request(`/api/providers/${list[0].id}/test`, { method: 'POST' });
    expect(testRes.status).toBe(200);
    expect((lastRequestBody as Record<string, unknown>).temperature).toBeUndefined();
    expect((lastRequestBody as Record<string, unknown>).top_p).toBe(0.9);
    expect(callCount).toBeGreaterThanOrEqual(1);

    // Check usage ledger captures OpenAI prompt_tokens_details.cached_tokens
    const usage = db.prepare('SELECT cache_hit_tokens, cache_miss_tokens, output_tokens FROM ai_usage_records').all() as {
      cache_hit_tokens: number;
      cache_miss_tokens: number;
      output_tokens: number;
    }[];
    expect(usage.length).toBeGreaterThanOrEqual(1);
    expect(usage[0].cache_hit_tokens).toBe(700);
    expect(usage[0].cache_miss_tokens).toBe(300);
    expect(usage[0].output_tokens).toBe(120);
  });

  it('computes three-ministries confidence, preserves original answer non-destructively on conflict, and supports SSE streaming + Ask AI persistence', async () => {
    const baseUrl = await startMockOpenAi(({ body }, res) => {
      const model = String(body.model);
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (model === 'primary-model') {
          res.write(
            `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '逐步推演...' } }] })}\n\n`,
          );
          const payload = body.messages && JSON.stringify(body.messages).includes('【追问】')
            ? '这是流式追问回答。'
            : '答案：A\n\n解析：主模型深度推演认为 A 正确。\n置信度：90';
          res.write(
            `data: ${JSON.stringify({ choices: [{ delta: { content: payload } }] })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: {}, finish_reason: 'stop' }],
              usage: { prompt_cache_hit_tokens: 400, prompt_cache_miss_tokens: 100, completion_tokens: 50 },
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
      }

      // Secondary models (1 agrees with A, 1 dissents with B)
      const answer = model === 'sec-agree' ? 'A' : 'B';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  answer,
                  analysis: `${model} 判断为 ${answer}`,
                  confidence: 85,
                }),
              },
            },
          ],
          usage: { prompt_tokens: 300, completion_tokens: 40 },
        }),
      );
    });

    const { app } = setupApp();
    // Create 3 providers
    await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '主部', baseUrl, apiKey: 'sk-1', model: 'primary-model', isPrimary: true }),
    });
    await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '辅部甲', baseUrl, apiKey: 'sk-2', model: 'sec-agree', isPrimary: false }),
    });
    await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '辅部乙', baseUrl, apiKey: 'sk-3', model: 'sec-dissent', isPrimary: false }),
    });

    const bank = await (
      await app.request('/api/banks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '冲突测试库' }),
      })
    ).json();
    const q = await (
      await app.request(`/api/banks/${bank.id}/questions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stem: '测试冲突题',
          type: 'SINGLE',
          options: [
            { key: 'A', text: '甲' },
            { key: 'B', text: '乙' },
            { key: 'C', text: '丙' },
          ],
          answer: 'C',
        }),
      })
    ).json();

    // Stream deep solve with 3-ministries enabled
    const sseRes = await app.request(`/api/ai/deep-solve/${q.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ useThreeMinistries: true }),
    });
    expect(sseRes.status).toBe(200);
    const sseText = await sseRes.text();
    expect(sseText).toContain('逐步推演');
    expect(sseText).toContain('event: done');

    // Verify non-destructive conflict preservation: answer stays 'C', originalAnswer='C', aiAnswer='A', confidence=round(0.6*90+0.4*66.67)=81
    const updatedQ = await (await app.request(`/api/questions/${q.id}`)).json();
    expect(updatedQ.answer).toBe('C');
    expect(updatedQ.originalAnswer).toBe('C');
    expect(updatedQ.aiAnswer).toBe('A');
    expect(updatedQ.answerVerified).toBe(false);
    expect(updatedQ.agreement).toBe('2/3');
    expect(updatedQ.confidence).toBe(81);
    expect(updatedQ.dissent).toHaveLength(1);
    expect(updatedQ.dissent[0].answer).toBe('B');

    // Adopt AI answer explicitly
    const adoptRes = await app.request(`/api/ai/conflict/${q.id}/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ choice: 'ai' }),
    });
    expect(adoptRes.status).toBe(200);
    const adoptedQ = await (await app.request(`/api/questions/${q.id}`)).json();
    expect(adoptedQ.answer).toBe('A');
    expect(adoptedQ.answerVerified).toBe(true);

    // Ask AI streaming persists conversation turns
    const askRes = await app.request(`/api/ai/ask/${q.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '【追问】为什么选A？' }),
    });
    expect(askRes.status).toBe(200);
    const askSse = await askRes.text();
    expect(askSse).toContain('这是流式追问回答');

    const withChat = await (await app.request(`/api/questions/${q.id}`)).json();
    expect(withChat.askChat).toHaveLength(2);
    expect(withChat.askChat[0].role).toBe('user');
    expect(withChat.askChat[1].content).toContain('这是流式追问回答');
  });

  it('extracts JSON containing inner fenced code blocks and accurately parses **答案：** and acronym answers like A（ATP供能）', () => {
    const wrapped = '说明如下：\n```json\n{"answer":"A","analysis":"示例代码:\\n```ts\\nconst x = 1;\\n```"}\n```';
    const obj = extractJsonFromText(wrapped) as { answer: string; analysis: string };
    expect(obj.answer).toBe('A');
    expect(obj.analysis).toContain('const x = 1');

    const md = parseDeepSolveMarkdown('### **答案：** B\n\n解析内容\n**置信度：** 93');
    expect(md.answer).toBe('B');
    expect(md.confidence).toBe(93);

    const agg = aggregateVerdicts(
      {
        id: 1, bankId: 1, orderInBank: 1, chapter: null, type: 'SINGLE', subtype: null,
        caseGroupId: null, stem: 's', sharedStem: null, sharedOptions: [],
        options: [{ key: 'A', text: 'ATP' }, { key: 'B', text: 'GTP' }],
        sourcePage: null, answer: 'A', originalAnswer: null, aiAnswer: null,
        answerVerified: false, deepSolved: false, minimalSolved: false, analysis: null,
        aiGenerated: false, confidence: null, agreement: null, dissent: [], askChat: [],
        notes: [], images: [], createdAt: 0,
      },
      { answer: 'A（ATP供能）', analysis: 'ok', confidence: 90 },
      [],
    );
    expect(agg.answer).toBe('A');
  });
});
