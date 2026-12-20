import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { ensureDataDirs, loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrations.js';
import { extractJsonFromText, isRetryableError, LlmClient, normalizeBaseUrl, normalizeEndpoint, normalizeModelsUrl } from '../services/llm-client.js';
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

function responsesProvider(baseUrl: string) {
  return {
    id: 1,
    ownerId: 'local',
    name: 'test',
    baseUrl,
    apiKey: 'test-key',
    model: 'test-model',
    wireApi: 'responses' as const,
    enabled: true,
    isPrimary: true,
    supportsVision: false,
    temperature: null,
    requestParamsJson: null,
    createdAt: Date.now(),
  };
}

function sendResponsesResult(res: http.ServerResponse) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(
    'event: response.completed\ndata: ' +
      JSON.stringify({
        type: 'response.completed',
        response: { status: 'completed', output_text: '{"ok":true}', usage: { input_tokens: 10, output_tokens: 4 } },
      }) +
      '\n\n',
  );
}

describe('OpenAI-compatible AI gateway, three-ministries verification, and SSE streaming', () => {
  it('sends the Responses output cap and falls back when the endpoint rejects it', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const baseUrl = await startMockOpenAi(({ body }, res) => {
      seen.push(body);
      if (body.max_output_tokens !== undefined) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unknown parameter: max_output_tokens' } }));
        return;
      }
      sendResponsesResult(res);
    });
    const client = new LlmClient();
    await client.chat(responsesProvider(baseUrl), {
      messages: [{ role: 'user', content: 'Reply with JSON' }],
      maxTokens: 700,
      reasoningEffort: 'off',
    });
    expect(seen).toHaveLength(2);
    expect(seen[0].max_output_tokens).toBe(700);
    expect(seen[1].max_output_tokens).toBeUndefined();
  });

  it('aborts a model request when its configured timeout expires', async () => {
    let requestedResolve!: () => void;
    const requested = new Promise<void>((resolve) => { requestedResolve = resolve; });
    const baseUrl = await startMockOpenAi(() => requestedResolve());
    const client = new LlmClient();
    const request = client.chat(responsesProvider(baseUrl), {
      messages: [{ role: 'user', content: 'Reply with JSON' }],
      maxTokens: 100,
      timeoutMs: 50,
    });
    await requested;
    await expect(request).rejects.toThrow();
  });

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

  it('treats timeouts as retryable but user aborts as non-retryable', () => {
    const timeout = Object.assign(new Error('模型请求超过 120 秒，已自动超时'), { name: 'TimeoutError' });
    const abort = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    expect(isRetryableError(timeout)).toBe(true);
    expect(isRetryableError(abort)).toBe(false);
    expect(isRetryableError(new Error('HTTP 500: server error'))).toBe(true);
    expect(isRetryableError(new Error('HTTP 401: unauthorized'))).toBe(false);
  });

  it('normalizes unresolvable choice/judge answers to empty so dirty AI answers never land', () => {
    const base = {
      id: 1, bankId: 1, orderInBank: 1, chapter: null, type: 'SINGLE' as const, subtype: null,
      caseGroupId: null, stem: 's', sharedStem: null, sharedOptions: [],
      options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
      sourcePage: null, answer: 'A', originalAnswer: null, aiAnswer: null,
      answerVerified: false, deepSolved: false, minimalSolved: false, analysis: null,
      aiGenerated: false, confidence: null, agreement: null, dissent: [], askChat: [],
      notes: [], images: [], createdAt: 0,
    };
    const dirty = aggregateVerdicts(base, { answer: '无正确选项（选项设置有误）', analysis: 'x', confidence: 90 }, []);
    expect(dirty.answer).toBe('');
    const judge = aggregateVerdicts({ ...base, type: 'JUDGE' }, { answer: '无法判断', analysis: 'x', confidence: 90 }, []);
    expect(judge.answer).toBe('');
    const good = aggregateVerdicts(base, { answer: 'B. 乙', analysis: 'x', confidence: 90 }, []);
    expect(good.answer).toBe('B');
  });

  it('supports Codex wire_api="responses" with forced SSE streaming, reasoning deltas, cached usage, and 400 format fallback', async () => {
    expect(normalizeEndpoint('https://api.openai.com', 'responses')).toBe(
      'https://api.openai.com/v1/responses',
    );
    expect(normalizeEndpoint('https://api.openai.com/v1/', 'responses')).toBe(
      'https://api.openai.com/v1/responses',
    );
    expect(normalizeEndpoint('https://chatgpt.com/backend-api/codex', 'responses')).toBe(
      'https://chatgpt.com/backend-api/codex/responses',
    );
    expect(normalizeEndpoint('https://proxy.example/v1/chat/completions', 'responses')).toBe(
      'https://proxy.example/v1/responses',
    );
    expect(normalizeEndpoint('https://proxy.example/v1/responses', 'responses')).toBe(
      'https://proxy.example/v1/responses',
    );

    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const baseUrl = await startMockOpenAi(({ url, body }, res) => {
      seen.push({ url, body });
      if (url === '/v1/models') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'gpt-5.3-codex' }, { id: 'gpt-5.1-codex' }] }));
        return;
      }
      // Strict Codex proxy assertions: MUST hit /v1/responses AND MUST have stream: true
      if (url !== '/v1/responses' || body.stream !== true) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'Codex Responses requires /v1/responses with stream=true' } }));
        return;
      }
      // Strict Codex backend assertions: rejects max_output_tokens and text.format=json_object via SSE error (like Codex relays)
      const textCfg = body.text as { format?: { type?: string } } | undefined;
      if (body.max_output_tokens !== undefined || textCfg?.format?.type === 'json_object') {
        res.setHeader('Content-Type', 'text/event-stream');
        res.write(
          `event: error\ndata: ${JSON.stringify({
            type: 'error',
            error: { message: 'Upstream service temporarily unavailable' },
          })}\n\n`,
        );
        res.end();
        return;
      }

      const inputStr = JSON.stringify(body.input ?? []);
      res.setHeader('Content-Type', 'text/event-stream');
      if (inputStr.includes('Reply with JSON')) {
        res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: '{"ok":' })}\n\n`);
        res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'true}' })}\n\n`);
        res.write(
          `event: response.completed\ndata: ${JSON.stringify({
            type: 'response.completed',
            response: {
              status: 'completed',
              usage: {
                input_tokens: 120,
                output_tokens: 18,
                input_tokens_details: { cached_tokens: 80 },
              },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }

      if (inputStr.includes('【追问】')) {
        res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'Codex 流式追问回复' })}\n\n`);
        res.write(
          `data: ${JSON.stringify({
            type: 'response.completed',
            response: {
              status: 'completed',
              usage: { input_tokens: 200, output_tokens: 30, input_tokens_details: { cached_tokens: 100 } },
            },
          })}\n\n`,
        );
        res.end();
        return;
      }

      // Deep solve stream with reasoning summary + output_text deltas
      res.write(`event: response.reasoning_summary_text.delta\ndata: ${JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: '先分析题干核心考点。' })}\n\n`);
      res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: '答案：A\n置信度：95\n解析：' })}\n\n`);
      res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'Responses 流式精解完成。' })}\n\n`);
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: 'response.completed',
          response: {
            status: 'completed',
            usage: {
              input_tokens: 500,
              output_tokens: 60,
              input_tokens_details: { cached_tokens: 320 },
            },
          },
        })}\n\n`,
      );
      res.end();
    });

    const { app } = setupApp();
    const provRes = await app.request('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Codex 主部',
        baseUrl,
        apiKey: 'sk-codex-secret-9999',
        model: 'gpt-5.3-codex',
        wireApi: 'responses',
        requestParamsJson: JSON.stringify({ max_output_tokens: null }),
        isPrimary: true,
      }),
    });
    expect(provRes.status).toBe(201);
    const prov = await provRes.json();
    expect(prov.wireApi).toBe('responses');

    // 1. Connectivity test uses stream=true on /v1/responses and falls back when text.format rejected
    const testRes = await app.request(`/api/providers/${prov.id}/test`, { method: 'POST' });
    expect(testRes.status).toBe(200);
    const testJson = await testRes.json();
    expect(testJson.ok).toBe(true);
    expect(testJson.replyPreview).toContain('"ok":true');
    expect(testJson.usage).toEqual({ cacheHit: 80, cacheMiss: 40, output: 18 });

    // 2. Deep solve via Responses streaming emits both reasoning and content deltas
    const bank = await (
      await app.request('/api/banks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Codex测试库' }),
      })
    ).json();
    const q = await (
      await app.request(`/api/banks/${bank.id}/questions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stem: 'Codex Responses 流式测试题',
          type: 'SINGLE',
          options: [
            { key: 'A', text: '正确选项' },
            { key: 'B', text: '干扰项' },
          ],
          answer: null,
        }),
      })
    ).json();

    const solveRes = await app.request(`/api/ai/deep-solve/${q.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reasoningEffort: 'high', useThreeMinistries: false }),
    });
    expect(solveRes.status).toBe(200);
    const solveSse = await solveRes.text();
    expect(solveSse).toContain('event: reasoning');
    expect(solveSse).toContain('先分析题干核心考点');
    expect(solveSse).toContain('Responses 流式精解完成');
    expect(solveSse).toContain('event: done');

    // Verify request sent reasoning effort + store: false + instructions
    const solveReq = seen.find((s) => JSON.stringify(s.body.input ?? []).includes('Codex Responses'));
    expect(solveReq).toBeTruthy();
    expect(solveReq!.body.store).toBe(false);
    expect(typeof solveReq!.body.instructions).toBe('string');
    expect((solveReq!.body.reasoning as { effort?: string })?.effort).toBe('high');

    const updatedQ = await (await app.request(`/api/questions/${q.id}`)).json();
    expect(updatedQ.answer).toBe('A');
    expect(updatedQ.analysis).toContain('Responses 流式精解完成');

    // 3. Ask AI streaming via Responses API
    const askRes = await app.request(`/api/ai/ask/${q.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '【追问】再讲细一点' }),
    });
    expect(askRes.status).toBe(200);
    const askText = await askRes.text();
    expect(askText).toContain('Codex 流式追问回复');

    // 4. Models list discovery for Responses providers
    expect(normalizeModelsUrl('https://jarvisai.to/v1')).toBe('https://jarvisai.to/v1/models');
    expect(normalizeModelsUrl('https://api.openai.com')).toBe('https://api.openai.com/v1/models');
    const modelsRes = await app.request(`/api/providers/${prov.id}/models`);
    expect(modelsRes.status).toBe(200);
    const modelsJson = await modelsRes.json();
    expect(modelsJson.ok).toBe(true);
    expect(modelsJson.models).toEqual(['gpt-5.1-codex', 'gpt-5.3-codex']);
  });
});
