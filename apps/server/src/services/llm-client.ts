import type { ReasoningEffort } from '@tiyan/shared';

export interface LlmProviderRecord {
  id: number;
  ownerId: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  enabled: boolean;
  isPrimary: boolean;
  supportsVision: boolean;
  temperature: number | null;
  requestParamsJson: string | null;
  createdAt: number;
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
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
}

export function normalizeBaseUrl(rawUrl: string): string {
  const cleaned = rawUrl.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(cleaned)) return cleaned;
  if (/\/v\d+$/i.test(cleaned)) return `${cleaned}/chat/completions`;
  return `${cleaned}/v1/chat/completions`;
}

export function normalizeApiRoot(rawUrl: string): string {
  return rawUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/v\d+$/i, '');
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
  const promptTokens = Number(rawUsage.prompt_tokens ?? 0);
  const output = Number(rawUsage.completion_tokens ?? 0);

  // Support both DeepSeek `prompt_cache_hit_tokens` and OpenAI `prompt_tokens_details.cached_tokens`
  const details = rawUsage.prompt_tokens_details as Record<string, unknown> | undefined;
  const hit = Number(
    rawUsage.prompt_cache_hit_tokens ?? details?.cached_tokens ?? 0,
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

function buildRequestBody(
  provider: LlmProviderRecord,
  opts: ChatRequestOptions,
  stream: boolean,
  forceNoJsonMode = false,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: provider.model,
    messages: opts.messages,
    stream,
  };
  if (stream) {
    body.stream_options = { include_usage: true };
  }
  if (opts.maxTokens) {
    body.max_tokens = opts.maxTokens;
  }
  if (provider.temperature !== null && provider.temperature !== undefined) {
    body.temperature = provider.temperature;
  }
  if (opts.jsonMode && !forceNoJsonMode) {
    body.response_format = { type: 'json_object' };
  }
  if (opts.reasoningEffort && opts.reasoningEffort !== 'off') {
    body.reasoning_effort = opts.reasoningEffort;
  }

  // Merge custom request_params_json; explicit `null` deletes incompatible upstream fields
  if (provider.requestParamsJson) {
    try {
      const extra = JSON.parse(provider.requestParamsJson) as Record<string, unknown>;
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

  return body;
}

export function isRetryableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (/\b(401|402|403|404|422)\b/.test(msg)) return false;
  if (msg.includes('AbortError') || msg.includes('aborted')) return false;
  return true;
}

export class LlmClient {
  async chat(
    provider: LlmProviderRecord,
    opts: ChatRequestOptions,
  ): Promise<ChatCompletionResult> {
    const endpoint = normalizeBaseUrl(provider.baseUrl);
    const attemptFetch = async (forceNoJson: boolean) => {
      const body = buildRequestBody(provider, opts, false, forceNoJson);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: opts.signal,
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
    onDelta: (delta: { type: 'reasoning' | 'content'; text: string }) => void,
  ): Promise<ChatCompletionResult> {
    const endpoint = normalizeBaseUrl(provider.baseUrl);
    const body = buildRequestBody(provider, opts, true, false);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: opts.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }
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

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{
              finish_reason?: string | null;
              delta?: { content?: string | null; reasoning_content?: string | null };
            }>;
            usage?: Record<string, unknown>;
          };
          if (parsed.usage) {
            usage = parseUsage(parsed.usage);
          }
          const ch = parsed.choices?.[0];
          if (ch?.finish_reason) finishReason = ch.finish_reason;
          if (ch?.delta?.reasoning_content) {
            reasoning += ch.delta.reasoning_content;
            onDelta({ type: 'reasoning', text: ch.delta.reasoning_content });
          }
          if (ch?.delta?.content) {
            content += ch.delta.content;
            onDelta({ type: 'content', text: ch.delta.content });
          }
        } catch {
          // ignore partial/keepalive JSON lines
        }
      }
    }

    return {
      content,
      reasoning,
      finishReason,
      truncated: finishReason === 'length',
      usage,
    };
  }

  async queryDeepSeekBalance(
    provider: LlmProviderRecord,
  ): Promise<{ available: boolean; currency?: string; totalBalance?: string; message?: string }> {
    const root = normalizeApiRoot(provider.baseUrl);
    if (!/api\.deepseek\.com/i.test(root)) {
      return { available: false, message: '仅 DeepSeek 官方端点支持余额查询' };
    }
    const res = await fetch(`${root}/user/balance`, {
      headers: { Authorization: `Bearer ${provider.apiKey}` },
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
