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
  priceHitPerM: number | null;
  priceMissPerM: number | null;
  priceOutPerM: number | null;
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
  price_hit_per_m?: number | null;
  price_miss_per_m?: number | null;
  price_out_per_m?: number | null;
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
    priceHitPerM: r.price_hit_per_m ?? null,
    priceMissPerM: r.price_miss_per_m ?? null,
    priceOutPerM: r.price_out_per_m ?? null,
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
    priceHitPerM: rec.priceHitPerM ?? null,
    priceMissPerM: rec.priceMissPerM ?? null,
    priceOutPerM: rec.priceOutPerM ?? null,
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
      priceHitPerM?: number | null;
      priceMissPerM?: number | null;
      priceOutPerM?: number | null;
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
           (owner_id, name, base_url, api_key, model, wire_api, enabled, is_primary, supports_vision, temperature, request_params_json, created_at, price_hit_per_m, price_miss_per_m, price_out_per_m)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          input.priceHitPerM ?? null,
          input.priceMissPerM ?? null,
          input.priceOutPerM ?? null,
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
      priceHitPerM?: number | null;
      priceMissPerM?: number | null;
      priceOutPerM?: number | null;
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
               supports_vision = ?, temperature = ?, request_params_json = ?,
               price_hit_per_m = ?, price_miss_per_m = ?, price_out_per_m = ?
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
          patch.priceHitPerM !== undefined ? patch.priceHitPerM : cur.priceHitPerM ?? null,
          patch.priceMissPerM !== undefined ? patch.priceMissPerM : cur.priceMissPerM ?? null,
          patch.priceOutPerM !== undefined ? patch.priceOutPerM : cur.priceOutPerM ?? null,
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
        `SELECT r.provider_name, r.model, r.category, r.cache_hit_tokens, r.cache_miss_tokens,
                r.output_tokens, r.created_at, r.provider_id,
                p.base_url, p.price_hit_per_m, p.price_miss_per_m, p.price_out_per_m
         FROM ai_usage_records r
         LEFT JOIN llm_providers p ON p.owner_id = r.owner_id AND p.id = r.provider_id
         WHERE r.owner_id = ? AND r.created_at >= ?
         ORDER BY r.created_at DESC`,
      )
      .all(ownerId, since) as {
      provider_name: string;
      model: string;
      category: string;
      cache_hit_tokens: number;
      cache_miss_tokens: number;
      output_tokens: number;
      created_at: number;
      provider_id: number | null;
      base_url: string | null;
      price_hit_per_m: number | null;
      price_miss_per_m: number | null;
      price_out_per_m: number | null;
    }[];

    // 只为"能诚实计价"的记录计价：
    // 1) 配置了完整自定义单价 → 按单价精确估算
    // 2) DeepSeek 官方端点 → 沿用官方峰谷价估算
    // 3) 其他第三方模型 → 不猜价格，不计入金额
    const costFor = (r: (typeof rows)[number]): { cny: number; basis: 'custom' | 'deepseek' } | null => {
      const hit = r.price_hit_per_m;
      const miss = r.price_miss_per_m;
      const out = r.price_out_per_m;
      if (hit !== null && miss !== null && out !== null) {
        return {
          cny: (r.cache_hit_tokens * hit + r.cache_miss_tokens * miss + r.output_tokens * out) / 1_000_000,
          basis: 'custom',
        };
      }
      if (r.base_url && /api\.deepseek\.com/i.test(r.base_url)) {
        return {
          cny: estimateDeepSeekCostCny(
            r.model,
            { cacheHit: r.cache_hit_tokens, cacheMiss: r.cache_miss_tokens, output: r.output_tokens },
            r.created_at,
          ).cny,
          basis: 'deepseek',
        };
      }
      return null;
    };

    let totalCacheHit = 0;
    let totalCacheMiss = 0;
    let totalOutput = 0;
    let estimatedCny = 0;
    let pricedCalls = 0;
    const basisSet = new Set<'custom' | 'deepseek'>();
    const unpricedModels = new Set<string>();

    const byDayMap = new Map<
      string,
      { day: string; cacheHit: number; cacheMiss: number; output: number; estimatedCny: number; calls: number }
    >();

    for (const r of rows) {
      totalCacheHit += r.cache_hit_tokens;
      totalCacheMiss += r.cache_miss_tokens;
      totalOutput += r.output_tokens;
      const priced = costFor(r);
      const cost = priced?.cny ?? 0;
      if (priced) {
        estimatedCny += cost;
        pricedCalls++;
        basisSet.add(priced.basis);
      } else {
        unpricedModels.add(r.model);
      }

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
    const costBasis: 'custom' | 'deepseek_estimate' | 'mixed' | 'none' =
      pricedCalls === 0
        ? 'none'
        : basisSet.size > 1
          ? 'mixed'
          : basisSet.has('custom')
            ? 'custom'
            : 'deepseek_estimate';
    return {
      days,
      calls: rows.length,
      totalCacheHit,
      totalCacheMiss,
      totalOutput,
      cacheHitRate: totalInput > 0 ? Math.round((totalCacheHit / totalInput) * 1000) / 10 : 0,
      // 只要有未计价记录，金额就不完整 → 返回 null，宁可不显示也不给误导性数字
      estimatedCny: pricedCalls === rows.length ? Math.round(estimatedCny * 10000) / 10000 : null,
      costBasis,
      pricedCalls,
      unpricedModels: [...unpricedModels],
      byDay: [...byDayMap.values()].sort((a, b) => a.day.localeCompare(b.day)),
    };
  }
}
