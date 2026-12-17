import crypto from 'node:crypto';
import { estimateDeepSeekCostCny, type WireApi } from '@tiyan/shared';
import type { AppDb } from '../db/database.js';
import type { LlmProviderRecord } from '../services/llm-client.js';

export interface MaskedProviderDto {
  id: number;
  name: string;
  baseUrl: string;
  apiKeyMasked: string;
  model: string;
  wireApi: WireApi;
  enabled: boolean;
  isPrimary: boolean;
  supportsVision: boolean;
  temperature: number | null;
  requestParamsJson: string | null;
  createdAt: number;
}

export function maskApiKey(key: string): string {
  const s = key.trim();
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

interface ProviderRow {
  id: number;
  owner_id: string;
  name: string;
  base_url: string;
  api_key: string;
  model: string;
  wire_api?: string | null;
  enabled: number;
  is_primary: number;
  supports_vision: number;
  temperature: number | null;
  request_params_json: string | null;
  created_at: number;
}

function normalizeWireApi(raw?: string | null): WireApi {
  return raw === 'responses' ? 'responses' : 'chat_completions';
}

function rowToRecord(r: ProviderRow): LlmProviderRecord {
  return {
    id: r.id,
    ownerId: r.owner_id,
    name: r.name,
    baseUrl: r.base_url,
    apiKey: r.api_key,
    model: r.model,
    wireApi: normalizeWireApi(r.wire_api),
    enabled: Boolean(r.enabled),
    isPrimary: Boolean(r.is_primary),
    supportsVision: Boolean(r.supports_vision),
    temperature: r.temperature,
    requestParamsJson: r.request_params_json,
    createdAt: r.created_at,
  };
}

function recordToMasked(rec: LlmProviderRecord): MaskedProviderDto {
  return {
    id: rec.id,
    name: rec.name,
    baseUrl: rec.baseUrl,
    apiKeyMasked: maskApiKey(rec.apiKey),
    model: rec.model,
    wireApi: rec.wireApi ?? 'chat_completions',
    enabled: rec.enabled,
    isPrimary: rec.isPrimary,
    supportsVision: rec.supportsVision,
    temperature: rec.temperature,
    requestParamsJson: rec.requestParamsJson,
    createdAt: rec.createdAt,
  };
}

export class ProviderRepo {
  constructor(private readonly db: AppDb) {}

  listMasked(ownerId: string): MaskedProviderDto[] {
    return this.listFull(ownerId).map(recordToMasked);
  }

  listFull(ownerId: string): LlmProviderRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM llm_providers WHERE owner_id = ? ORDER BY is_primary DESC, created_at ASC',
      )
      .all(ownerId) as unknown as ProviderRow[];
    return rows.map(rowToRecord);
  }

  getFull(ownerId: string, id: number): LlmProviderRecord | null {
    const row = this.db
      .prepare('SELECT * FROM llm_providers WHERE owner_id = ? AND id = ?')
      .get(ownerId, id) as unknown as ProviderRow | undefined;
    return row ? rowToRecord(row) : null;
  }

  getPrimaryAndSecondaries(ownerId: string): {
    primary: LlmProviderRecord | null;
    secondaries: LlmProviderRecord[];
  } {
    const enabled = this.listFull(ownerId).filter((p) => p.enabled);
    if (enabled.length === 0) return { primary: null, secondaries: [] };
    const primary = enabled.find((p) => p.isPrimary) ?? enabled[0];
    const secondaries = enabled.filter((p) => p.id !== primary.id);
    return { primary, secondaries };
  }

  getVisionProvider(ownerId: string): LlmProviderRecord | null {
    const enabled = this.listFull(ownerId).filter((p) => p.enabled && p.supportsVision);
    return enabled.find((p) => p.isPrimary) ?? enabled[0] ?? null;
  }

  create(
    ownerId: string,
    input: {
      name: string;
      baseUrl: string;
      apiKey: string;
      model: string;
      wireApi?: WireApi;
      enabled?: boolean;
      isPrimary?: boolean;
      supportsVision?: boolean;
      temperature?: number | null;
      requestParamsJson?: string | null;
    },
  ): MaskedProviderDto {
    const now = Date.now();
    const id = this.db.transaction(() => {
      if (input.isPrimary) {
        this.db
          .prepare('UPDATE llm_providers SET is_primary = 0 WHERE owner_id = ?')
          .run(ownerId);
      }
      const res = this.db
        .prepare(
          `INSERT INTO llm_providers
           (owner_id, name, base_url, api_key, model, wire_api, enabled, is_primary, supports_vision, temperature, request_params_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          ownerId,
          input.name.trim(),
          input.baseUrl.trim(),
          input.apiKey.trim(),
          input.model.trim(),
          normalizeWireApi(input.wireApi),
          input.enabled === false ? 0 : 1,
          input.isPrimary ? 1 : 0,
          input.supportsVision ? 1 : 0,
          input.temperature ?? null,
          input.requestParamsJson ?? null,
          now,
        );
      return Number(res.lastInsertRowid);
    });
    return recordToMasked(this.getFull(ownerId, id)!);
  }

  update(
    ownerId: string,
    id: number,
    patch: {
      name?: string;
      baseUrl?: string;
      apiKey?: string;
      model?: string;
      wireApi?: WireApi;
      enabled?: boolean;
      isPrimary?: boolean;
      supportsVision?: boolean;
      temperature?: number | null;
      requestParamsJson?: string | null;
    },
  ): MaskedProviderDto | null {
    const cur = this.getFull(ownerId, id);
    if (!cur) return null;

    this.db.transaction(() => {
      if (patch.isPrimary) {
        this.db
          .prepare('UPDATE llm_providers SET is_primary = 0 WHERE owner_id = ?')
          .run(ownerId);
      }
      this.db
        .prepare(
          `UPDATE llm_providers
           SET name = ?, base_url = ?, api_key = ?, model = ?, wire_api = ?, enabled = ?, is_primary = ?,
               supports_vision = ?, temperature = ?, request_params_json = ?
           WHERE owner_id = ? AND id = ?`,
        )
        .run(
          patch.name !== undefined ? patch.name.trim() : cur.name,
          patch.baseUrl !== undefined ? patch.baseUrl.trim() : cur.baseUrl,
          patch.apiKey && patch.apiKey.trim() ? patch.apiKey.trim() : cur.apiKey,
          patch.model !== undefined ? patch.model.trim() : cur.model,
          patch.wireApi !== undefined ? normalizeWireApi(patch.wireApi) : normalizeWireApi(cur.wireApi),
          patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled ? 1 : 0,
          patch.isPrimary !== undefined ? (patch.isPrimary ? 1 : 0) : cur.isPrimary ? 1 : 0,
          patch.supportsVision !== undefined
            ? patch.supportsVision
              ? 1
              : 0
            : cur.supportsVision
              ? 1
              : 0,
          patch.temperature !== undefined ? patch.temperature : cur.temperature,
          patch.requestParamsJson !== undefined ? patch.requestParamsJson : cur.requestParamsJson,
          ownerId,
          id,
        );
    });
    return recordToMasked(this.getFull(ownerId, id)!);
  }

  delete(ownerId: string, id: number): boolean {
    const res = this.db
      .prepare('DELETE FROM llm_providers WHERE owner_id = ? AND id = ?')
      .run(ownerId, id);
    return Number(res.changes ?? 0) > 0;
  }

  recordUsage(
    ownerId: string,
    provider: Pick<LlmProviderRecord, 'id' | 'name' | 'model'>,
    category: string,
    usage: { cacheHit: number; cacheMiss: number; output: number },
    taskId?: string | null,
  ): void {
    if (usage.cacheHit === 0 && usage.cacheMiss === 0 && usage.output === 0) return;
    this.db
      .prepare(
        `INSERT INTO ai_usage_records
         (owner_id, call_id, task_id, provider_id, provider_name, model, category, cache_hit_tokens, cache_miss_tokens, output_tokens, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ownerId,
        crypto.randomUUID(),
        taskId ?? null,
        provider.id,
        provider.name,
        provider.model,
        category,
        usage.cacheHit,
        usage.cacheMiss,
        usage.output,
        Date.now(),
      );
  }

  getUsageSummary(ownerId: string, days: 7 | 30 = 7) {
    const since = Date.now() - days * 24 * 3600 * 1000;
    const rows = this.db
      .prepare(
        `SELECT provider_name, model, category, cache_hit_tokens, cache_miss_tokens, output_tokens, created_at
         FROM ai_usage_records
         WHERE owner_id = ? AND created_at >= ?
         ORDER BY created_at DESC`,
      )
      .all(ownerId, since) as {
      provider_name: string;
      model: string;
      category: string;
      cache_hit_tokens: number;
      cache_miss_tokens: number;
      output_tokens: number;
      created_at: number;
    }[];

    let totalCacheHit = 0;
    let totalCacheMiss = 0;
    let totalOutput = 0;
    let estimatedCny = 0;

    const byDayMap = new Map<
      string,
      { day: string; cacheHit: number; cacheMiss: number; output: number; estimatedCny: number; calls: number }
    >();

    for (const r of rows) {
      totalCacheHit += r.cache_hit_tokens;
      totalCacheMiss += r.cache_miss_tokens;
      totalOutput += r.output_tokens;
      const cost = estimateDeepSeekCostCny(
        r.model,
        { cacheHit: r.cache_hit_tokens, cacheMiss: r.cache_miss_tokens, output: r.output_tokens },
        r.created_at,
      ).cny;
      estimatedCny += cost;

      const day = new Date(r.created_at).toISOString().slice(0, 10);
      const bucket = byDayMap.get(day) ?? {
        day,
        cacheHit: 0,
        cacheMiss: 0,
        output: 0,
        estimatedCny: 0,
        calls: 0,
      };
      bucket.cacheHit += r.cache_hit_tokens;
      bucket.cacheMiss += r.cache_miss_tokens;
      bucket.output += r.output_tokens;
      bucket.estimatedCny += cost;
      bucket.calls++;
      byDayMap.set(day, bucket);
    }

    const totalInput = totalCacheHit + totalCacheMiss;
    return {
      days,
      calls: rows.length,
      totalCacheHit,
      totalCacheMiss,
      totalOutput,
      cacheHitRate: totalInput > 0 ? Math.round((totalCacheHit / totalInput) * 1000) / 10 : 0,
      estimatedCny: Math.round(estimatedCny * 10000) / 10000,
      byDay: [...byDayMap.values()].sort((a, b) => a.day.localeCompare(b.day)),
    };
  }
}
