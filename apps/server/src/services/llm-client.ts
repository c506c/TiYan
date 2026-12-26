import type { ReasoningEffort, WireApi } from '@tiyan/shared';

export interface LlmProviderRecord {
  id: number;
  ownerId: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  wireApi?: WireApi;
  enabled: boolean;
  isPrimary: boolean;
  supportsVision: boolean;
  temperature: number | null;
  requestParamsJson: string | null;
  createdAt: number;
  /** 可选自定义单价（每百万 token，CNY）；三者齐全时用于用量成本估算。 */
  priceHitPerM?: number | null;
  priceMissPerM?: number | null;
  priceOutPerM?: number | null;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content:
    | string
    | Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      >;
}

export interface LlmUsage {
  cacheHit: number;
  cacheMiss: number;
  output: number;
}

export interface ChatCompletionResult {
  content: string;
  reasoning: string;
  finishReason: string | null;
  truncated: boolean;
  usage: LlmUsage;
}

export interface ChatRequestOptions {
  messages: ChatMessage[];
  jsonMode?: boolean;
  maxTokens?: number;
  timeoutMs?: number;
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;
const DEFAULT_META_TIMEOUT_MS = 15_000;

function requestSignal(opts: Pick<ChatRequestOptions, 'signal' | 'timeoutMs'>): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
  return opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;
}

export function normalizeEndpoint(rawUrl: string, wireApi: WireApi = 'chat_completions'): string {
  const cleaned = rawUrl.trim().replace(/\/+$/, '');
  if (wireApi === 'responses') {
    if (/\/responses$/i.test(cleaned)) return cleaned;
    if (/\/chat\/completions$/i.test(cleaned)) {
      return cleaned.replace(/\/chat\/completions$/i, '/responses');
    }
    if (/\/(v\d+|codex)$/i.test(cleaned)) return `${cleaned}/responses`;
    return `${cleaned}/v1/responses`;
  }
  if (/\/chat\/completions$/i.test(cleaned)) return cleaned;
  if (/\/responses$/i.test(cleaned)) {
    return cleaned.replace(/\/responses$/i, '/chat/completions');
  }
  if (/\/v\d+$/i.test(cleaned)) return `${cleaned}/chat/completions`;
  return `${cleaned}/v1/chat/completions`;
}

export function normalizeBaseUrl(rawUrl: string): string {
  return normalizeEndpoint(rawUrl, 'chat_completions');
}

export function normalizeApiRoot(rawUrl: string): string {
  return rawUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/responses$/i, '')
    .replace(/\/models$/i, '')
    .replace(/\/v\d+$/i, '');
}

export function normalizeModelsUrl(rawUrl: string): string {
  const cleaned = rawUrl.trim().replace(/\/+$/, '');
  if (/\/models$/i.test(cleaned)) return cleaned;
  const stripped = cleaned
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/responses$/i, '');
  if (/\/(v\d+|codex)$/i.test(stripped)) return `${stripped}/models`;
  return `${stripped}/v1/models`;
}

export function extractJsonFromText(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('模型返回内容为空');
  try {
    return JSON.parse(trimmed);
  } catch {
    // 1. Try fenced markdown block (first try outermost ```...``` span so inner code blocks inside JSON strings don't prematurely terminate it)
    const firstFence = trimmed.match(/```(?:json)?\s*\r?\n?/i);
    if (firstFence && firstFence.index !== undefined) {
      const innerStart = firstFence.index + firstFence[0].length;
      const lastFenceIdx = trimmed.lastIndexOf('```');
      if (lastFenceIdx > innerStart) {
        try {
          return JSON.parse(trimmed.slice(innerStart, lastFenceIdx).trim());
        } catch {
          // Fall through to non-greedy fence & outermost bracket extraction
        }
      }
    }
    const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence?.[1]) {
      try {
        return JSON.parse(fence[1].trim());
      } catch {
        // Fall through to outermost {...} / [...] extraction
      }
    }
    // 2. Try extracting outermost {...} or [...]
    const objStart = trimmed.indexOf('{');
    const objEnd = trimmed.lastIndexOf('}');
    if (objStart !== -1 && objEnd > objStart) {
      try {
        return JSON.parse(trimmed.slice(objStart, objEnd + 1));
      } catch {
        // Fall through to [...]
      }
    }
    const arrStart = trimmed.indexOf('[');
    const arrEnd = trimmed.lastIndexOf(']');
    if (arrStart !== -1 && arrEnd > arrStart) {
      try {
        return JSON.parse(trimmed.slice(arrStart, arrEnd + 1));
      } catch {
        // Fall through to error
      }
    }
    throw new Error('无法从模型输出中提取有效 JSON');
  }
}

export function parseUsage(rawUsage?: Record<string, unknown> | null): LlmUsage {
  if (!rawUsage) return { cacheHit: 0, cacheMiss: 0, output: 0 };
  // Support Chat Completions (prompt_tokens/completion_tokens) AND Responses API (input_tokens/output_tokens)
  const promptTokens = Number(rawUsage.prompt_tokens ?? rawUsage.input_tokens ?? 0);
  const output = Number(rawUsage.completion_tokens ?? rawUsage.output_tokens ?? 0);

  // Support DeepSeek `prompt_cache_hit_tokens`, OpenAI Chat `prompt_tokens_details.cached_tokens`,
  // and OpenAI/Codex Responses `input_tokens_details.cached_tokens`
  const promptDetails = rawUsage.prompt_tokens_details as Record<string, unknown> | undefined;
  const inputDetails = rawUsage.input_tokens_details as Record<string, unknown> | undefined;
  const hit = Number(
    rawUsage.prompt_cache_hit_tokens ??
      promptDetails?.cached_tokens ??
      inputDetails?.cached_tokens ??
      0,
  );
  const miss =
    rawUsage.prompt_cache_miss_tokens !== undefined
      ? Number(rawUsage.prompt_cache_miss_tokens)
      : Math.max(0, promptTokens - hit);

  return {
    cacheHit: Number.isFinite(hit) ? Math.max(0, hit) : 0,
    cacheMiss: Number.isFinite(miss) ? Math.max(0, miss) : 0,
    output: Number.isFinite(output) ? Math.max(0, output) : 0,
  };
}

function applyCustomRequestParams(
  body: Record<string, unknown>,
  requestParamsJson: string | null,
): void {
  if (!requestParamsJson) return;
  try {
    const extra = JSON.parse(requestParamsJson) as Record<string, unknown>;
    for (const [k, v] of Object.entries(extra)) {
      if (v === null) {
        delete body[k];
      } else {
        body[k] = v;
      }
    }
  } catch {
    // ignore invalid custom json
  }
}

interface ChatCompatFlags {
  noJsonFormat?: boolean;
  noStreamOptions?: boolean;
  noTemperature?: boolean;
  noReasoningEffort?: boolean;
}

function buildRequestBody(
  provider: LlmProviderRecord,
  opts: ChatRequestOptions,
  stream: boolean,
  forceNoJsonMode = false,
  compat: ChatCompatFlags = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: provider.model,
    messages: opts.messages,
    stream,
  };
  if (stream && !compat.noStreamOptions) {
    body.stream_options = { include_usage: true };
  }
  if (opts.maxTokens) {
    body.max_tokens = opts.maxTokens;
  }
  if (provider.temperature !== null && provider.temperature !== undefined && !compat.noTemperature) {
    body.temperature = provider.temperature;
  }
  if (opts.jsonMode && !forceNoJsonMode && !compat.noJsonFormat) {
    body.response_format = { type: 'json_object' };
  }
  if (opts.reasoningEffort && opts.reasoningEffort !== 'off' && !compat.noReasoningEffort) {
    body.reasoning_effort = opts.reasoningEffort;
  }

  applyCustomRequestParams(body, provider.requestParamsJson);
  return body;
}

interface ResponsesCompatFlags {
  noJsonFormat?: boolean;
  noReasoningSummary?: boolean;
  noReasoning?: boolean;
  noMaxOutputTokens?: boolean;
  noTemperature?: boolean;
}

function buildResponsesRequestBody(
  provider: LlmProviderRecord,
  opts: ChatRequestOptions,
  compat: ResponsesCompatFlags = {},
): Record<string, unknown> {
  const systemParts: string[] = [];
  const inputItems: Array<Record<string, unknown>> = [];

  for (const msg of opts.messages) {
    if (msg.role === 'system') {
      if (typeof msg.content === 'string') {
        if (msg.content.trim()) systemParts.push(msg.content);
      } else {
        const joined = msg.content
          .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
          .map((p) => p.text)
          .join('\n');
        if (joined.trim()) systemParts.push(joined);
      }
      continue;
    }

    const isAssistant = msg.role === 'assistant';
    if (typeof msg.content === 'string') {
      inputItems.push({
        type: 'message',
        role: msg.role,
        content: [
          {
            type: isAssistant ? 'output_text' : 'input_text',
            text: msg.content,
          },
        ],
      });
    } else {
      const parts = msg.content.map((part) => {
        if (part.type === 'text') {
          return { type: isAssistant ? 'output_text' : 'input_text', text: part.text };
        }
        return { type: 'input_image', image_url: part.image_url.url };
      });
      inputItems.push({
        type: 'message',
        role: msg.role,
        content: parts,
      });
    }
  }

  const body: Record<string, unknown> = {
    model: provider.model,
    instructions: systemParts.join('\n\n') || 'You are a helpful assistant.',
    input: inputItems,
    stream: true,
    store: false,
  };
  if (opts.maxTokens && !compat.noMaxOutputTokens) {
    body.max_output_tokens = opts.maxTokens;
  }

  // Some Codex-compatible backends reject max_output_tokens; the 400 fallback below retries
  // without it. Providers that return opaque SSE errors can explicitly omit it with a null value
  // in requestParamsJson.
  if (
    provider.temperature !== null &&
    provider.temperature !== undefined &&
    !compat.noTemperature
  ) {
    body.temperature = provider.temperature;
  }
  if (opts.reasoningEffort && opts.reasoningEffort !== 'off' && !compat.noReasoning) {
    const mappedEffort = opts.reasoningEffort === 'max' ? 'high' : opts.reasoningEffort;
    body.reasoning = compat.noReasoningSummary
      ? { effort: mappedEffort }
      : { effort: mappedEffort, summary: 'auto' };
  }

  applyCustomRequestParams(body, provider.requestParamsJson);
  return body;
}

function extractTextFromCompletedResponse(resp: Record<string, unknown>): {
  content: string;
  reasoning: string;
} {
  let content = typeof resp.output_text === 'string' ? resp.output_text : '';
  let reasoning = '';
  const output = Array.isArray(resp.output) ? (resp.output as Array<Record<string, unknown>>) : [];
  for (const item of output) {
    if (item.type === 'message' && Array.isArray(item.content) && !content) {
      for (const part of item.content as Array<Record<string, unknown>>) {
        if ((part.type === 'output_text' || part.type === 'text') && typeof part.text === 'string') {
          content += part.text;
        }
      }
    } else if (item.type === 'reasoning' && Array.isArray(item.summary)) {
      for (const s of item.summary as Array<Record<string, unknown>>) {
        if (typeof s.text === 'string') reasoning += s.text;
      }
    }
  }
  return { content, reasoning };
}

export function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : '';
  if (/\b(401|402|403|404|422)\b/.test(msg)) return false;
  // 用户主动取消（暂停/中止）不重试：AbortController.abort() 产生 AbortError。
  // 注意：AbortSignal.timeout() 产生的是 TimeoutError（超时），应当可重试，不能与 AbortError 混为一谈。
  if (name === 'AbortError' || msg.includes('AbortError') || msg.includes('aborted')) return false;
  return true;
}

export class LlmClient {
  private async responsesStream(
    provider: LlmProviderRecord,
    opts: ChatRequestOptions,
    onDelta: (delta: { type: 'reasoning' | 'content'; text: string }) => Promise<void> | void,
  ): Promise<ChatCompletionResult> {
    const endpoint = normalizeEndpoint(provider.baseUrl, 'responses');
    const compat: ResponsesCompatFlags = {};

    const executeRequest = async (depth: number): Promise<Response> => {
      const body = buildResponsesRequestBody(provider, opts, compat);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: requestSignal(opts),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        if (res.status === 400 && depth < 4) {
          if (
            opts.jsonMode &&
            !compat.noJsonFormat &&
            /text\.format|json_object|response_format|format/i.test(errText)
          ) {
            compat.noJsonFormat = true;
            return executeRequest(depth + 1);
          }
          if (!compat.noReasoningSummary && /reasoning\.summary|summary/i.test(errText)) {
            compat.noReasoningSummary = true;
            return executeRequest(depth + 1);
          }
          if (!compat.noReasoning && /reasoning/i.test(errText)) {
            compat.noReasoning = true;
            return executeRequest(depth + 1);
          }
          if (!compat.noMaxOutputTokens && /max_output_tokens/i.test(errText)) {
            compat.noMaxOutputTokens = true;
            return executeRequest(depth + 1);
          }
          if (!compat.noTemperature && /temperature/i.test(errText)) {
            compat.noTemperature = true;
            return executeRequest(depth + 1);
          }
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }
      return res;
    };

    const res = await executeRequest(0);
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();

    // Graceful fallback if an upstream proxy ignores stream=true and replies with plain JSON
    if (contentType.includes('application/json')) {
      const data = (await res.json()) as Record<string, unknown>;
      const extracted = extractTextFromCompletedResponse(data);
      if (extracted.reasoning) await onDelta({ type: 'reasoning', text: extracted.reasoning });
      if (extracted.content) await onDelta({ type: 'content', text: extracted.content });
      const status = String(data.status ?? 'completed');
      const incReason = (data.incomplete_details as { reason?: string } | undefined)?.reason;
      const truncated =
        status === 'incomplete' && (incReason === 'max_output_tokens' || incReason === 'length');
      return {
        content: extracted.content,
        reasoning: extracted.reasoning,
        finishReason: truncated ? 'length' : status === 'completed' ? 'stop' : status,
        truncated,
        usage: parseUsage(data.usage as Record<string, unknown> | undefined),
      };
    }

    if (!res.body) {
      throw new Error('上游未返回 Responses 流式响应体');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoning = '';
    let finishReason: string | null = null;
    let truncated = false;
    let usage: LlmUsage = { cacheHit: 0, cacheMiss: 0, output: 0 };
    let currentEventType = '';

    const processLine = async (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) {
        currentEventType = '';
        return;
      }
      if (line.startsWith('event:')) {
        currentEventType = line.slice(6).trim();
        return;
      }
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(payload) as Record<string, unknown>;
      } catch {
        return;
      }

      const evType = String(parsed.type ?? currentEventType);
      if (evType === 'response.output_text.delta' && typeof parsed.delta === 'string') {
        content += parsed.delta;
        await onDelta({ type: 'content', text: parsed.delta });
      } else if (
        (evType === 'response.reasoning_summary_text.delta' ||
          evType === 'response.reasoning_text.delta' ||
          evType === 'response.reasoning.delta') &&
        typeof parsed.delta === 'string'
      ) {
        reasoning += parsed.delta;
        await onDelta({ type: 'reasoning', text: parsed.delta });
      } else if (evType === 'response.output_text.done' && typeof parsed.text === 'string' && !content) {
        content = parsed.text;
        await onDelta({ type: 'content', text: parsed.text });
      } else if (
        evType === 'response.completed' ||
        evType === 'response.incomplete' ||
        evType === 'response.done'
      ) {
        const resp = (parsed.response as Record<string, unknown> | undefined) ?? parsed;
        if (resp.usage && typeof resp.usage === 'object') {
          usage = parseUsage(resp.usage as Record<string, unknown>);
        }
        const status = String(resp.status ?? (evType === 'response.incomplete' ? 'incomplete' : 'completed'));
        const incReason = (resp.incomplete_details as { reason?: string } | undefined)?.reason;
        if (evType === 'response.incomplete' || status === 'incomplete') {
          truncated = incReason === 'max_output_tokens' || incReason === 'length' || !incReason;
          finishReason = truncated ? 'length' : (incReason ?? 'incomplete');
        } else {
          finishReason = 'stop';
        }
        if (!content || !reasoning) {
          const fallback = extractTextFromCompletedResponse(resp);
          if (!reasoning && fallback.reasoning) {
            reasoning = fallback.reasoning;
            await onDelta({ type: 'reasoning', text: fallback.reasoning });
          }
          if (!content && fallback.content) {
            content = fallback.content;
            await onDelta({ type: 'content', text: fallback.content });
          }
        }
      } else if (evType === 'response.failed' || evType === 'error') {
        const respErr = (parsed.response as { error?: { message?: string } } | undefined)?.error?.message;
        const directErr = (parsed.error as { message?: string } | undefined)?.message;
        const msg = respErr ?? directErr ?? String(parsed.message ?? 'Responses 流式调用失败');
        throw new Error(msg);
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const l of lines) await processLine(l);
    }
    if (buffer.trim()) {
      for (const l of buffer.split(/\r?\n/)) await processLine(l);
    }

    return {
      content,
      reasoning,
      finishReason,
      truncated,
      usage,
    };
  }

  async chat(
    provider: LlmProviderRecord,
    opts: ChatRequestOptions,
  ): Promise<ChatCompletionResult> {
    // Codex / OpenAI Responses endpoints always use SSE streaming
    if (provider.wireApi === 'responses') {
      return this.responsesStream(provider, opts, () => {});
    }

    const endpoint = normalizeEndpoint(provider.baseUrl, 'chat_completions');
    const attemptFetch = async (forceNoJson: boolean) => {
      const body = buildRequestBody(provider, opts, false, forceNoJson);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: requestSignal(opts),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        // Auto-fallback when upstream rejects json_object
        if (opts.jsonMode && !forceNoJson && res.status === 400 && /response_format|json_object/i.test(errText)) {
          return attemptFetch(true);
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{
          finish_reason?: string | null;
          message?: { content?: string | null; reasoning_content?: string | null };
        }>;
        usage?: Record<string, unknown>;
      };
      const choice = data.choices?.[0];
      const content = choice?.message?.content ?? '';
      const reasoning = choice?.message?.reasoning_content ?? '';
      const finishReason = choice?.finish_reason ?? null;
      return {
        content,
        reasoning,
        finishReason,
        truncated: finishReason === 'length',
        usage: parseUsage(data.usage),
      };
    };

    return attemptFetch(false);
  }

  async chatStream(
    provider: LlmProviderRecord,
    opts: ChatRequestOptions,
    onDelta: (delta: { type: 'reasoning' | 'content'; text: string }) => Promise<void> | void,
  ): Promise<ChatCompletionResult> {
    if (provider.wireApi === 'responses') {
      return this.responsesStream(provider, opts, onDelta);
    }

    const endpoint = normalizeEndpoint(provider.baseUrl, 'chat_completions');
    const compat: ChatCompatFlags = {};

    const executeRequest = async (depth: number): Promise<Response> => {
      const body = buildRequestBody(provider, opts, true, false, compat);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: requestSignal(opts),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        if (res.status === 400 && depth < 3) {
          if (!compat.noStreamOptions && /stream_options|include_usage/i.test(errText)) {
            compat.noStreamOptions = true;
            return executeRequest(depth + 1);
          }
          if (opts.jsonMode && !compat.noJsonFormat && /response_format|json_object/i.test(errText)) {
            compat.noJsonFormat = true;
            return executeRequest(depth + 1);
          }
          if (!compat.noReasoningEffort && /reasoning_effort|reasoning/i.test(errText)) {
            compat.noReasoningEffort = true;
            return executeRequest(depth + 1);
          }
          if (!compat.noTemperature && /temperature/i.test(errText)) {
            compat.noTemperature = true;
            return executeRequest(depth + 1);
          }
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }
      return res;
    };

    const res = await executeRequest(0);
    if (!res.body) {
      throw new Error('上游未返回流式响应体');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let reasoning = '';
    let finishReason: string | null = null;
    let usage: LlmUsage = { cacheHit: 0, cacheMiss: 0, output: 0 };

    const processLine = async (rawLine: string) => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let parsed: {
        choices?: Array<{
          finish_reason?: string | null;
          delta?: { content?: string | null; reasoning_content?: string | null };
        }>;
        usage?: Record<string, unknown>;
      };
      try {
        parsed = JSON.parse(payload);
      } catch {
        // ignore partial/keepalive JSON lines
        return;
      }
      if (parsed.usage) {
        usage = parseUsage(parsed.usage);
      }
      const ch = parsed.choices?.[0];
      if (ch?.finish_reason) finishReason = ch.finish_reason;
      if (ch?.delta?.reasoning_content) {
        reasoning += ch.delta.reasoning_content;
        await onDelta({ type: 'reasoning', text: ch.delta.reasoning_content });
      }
      if (ch?.delta?.content) {
        content += ch.delta.content;
        await onDelta({ type: 'content', text: ch.delta.content });
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) await processLine(rawLine);
    }
    if (buffer.trim()) {
      for (const rawLine of buffer.split(/\r?\n/)) await processLine(rawLine);
    }

    return {
      content,
      reasoning,
      finishReason,
      truncated: finishReason === 'length',
      usage,
    };
  }

  async listModels(
    provider: Pick<LlmProviderRecord, 'baseUrl' | 'apiKey'>,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<string[]> {
    const endpoint = normalizeModelsUrl(provider.baseUrl);
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
      },
      signal: requestSignal({
        signal: opts.signal,
        timeoutMs: opts.timeoutMs ?? DEFAULT_META_TIMEOUT_MS,
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 240)}`);
    }
    const raw = (await res.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ id?: string; name?: string } | string>;
    };
    const ids = new Set<string>();
    if (Array.isArray(raw.data)) {
      for (const item of raw.data) {
        if (item?.id) ids.add(String(item.id).trim());
      }
    } else if (Array.isArray(raw.models)) {
      for (const item of raw.models) {
        if (typeof item === 'string' && item.trim()) ids.add(item.trim());
        else if (item && typeof item === 'object') {
          const val = item.id ?? item.name;
          if (val) ids.add(String(val).trim());
        }
      }
    }
    return [...ids].filter(Boolean).sort();
  }

  async queryDeepSeekBalance(
    provider: LlmProviderRecord,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<{ available: boolean; currency?: string; totalBalance?: string; message?: string }> {
    const root = normalizeApiRoot(provider.baseUrl);
    if (!/api\.deepseek\.com/i.test(root)) {
      return { available: false, message: '仅 DeepSeek 官方端点支持余额查询' };
    }
    const res = await fetch(`${root}/user/balance`, {
      headers: { Authorization: `Bearer ${provider.apiKey}` },
      signal: requestSignal({
        signal: opts.signal,
        timeoutMs: opts.timeoutMs ?? DEFAULT_META_TIMEOUT_MS,
      }),
    });
    if (!res.ok) {
      return { available: false, message: `查询失败 (HTTP ${res.status})` };
    }
    const data = (await res.json()) as {
      is_available?: boolean;
      balance_infos?: Array<{ currency: string; total_balance: string }>;
    };
    const info = data.balance_infos?.[0];
    return {
      available: Boolean(data.is_available),
      currency: info?.currency ?? 'CNY',
      totalBalance: info?.total_balance ?? '0.00',
    };
  }
}
