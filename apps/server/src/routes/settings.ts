import { Hono } from 'hono';
import { ReasoningEffortSchema, UiStyleSchema } from '@tiyan/shared';
import { z } from 'zod';
import type { AppDb } from '../db/database.js';
import type { AppVariables } from '../middleware/auth-context.js';
import { DEFAULT_PROMPTS } from '../services/prompts.js';

const DEFAULT_SETTINGS = {
  uiStyle: 'warm_paper' as const,
  darkMode: 'light' as 'light' | 'dark' | 'system',
  speedSeconds: 2,
  defaultConcurrency: 3,
  defaultReasoningEffort: 'low' as const,
  useThreeMinistries: false,
  reducedMotion: false,
  customPrompts: {} as Record<string, string>,
  onboardingDismissed: false,
  shortcutHintSeen: false,
};

const updateSettingsSchema = z.object({
  uiStyle: UiStyleSchema.optional(),
  darkMode: z.enum(['light', 'dark', 'system']).optional(),
  speedSeconds: z.number().int().min(1).max(10).optional(),
  defaultConcurrency: z.number().int().min(1).max(6).optional(),
  defaultReasoningEffort: ReasoningEffortSchema.optional(),
  useThreeMinistries: z.boolean().optional(),
  reducedMotion: z.boolean().optional(),
  customPrompts: z.record(z.string()).optional(),
  onboardingDismissed: z.boolean().optional(),
  shortcutHintSeen: z.boolean().optional(),
});

export function createSettingsRoutes(deps: { db: AppDb }) {
  const app = new Hono<{ Variables: AppVariables }>();

  const readSettings = (ownerId: string) => {
    const rows = deps.db
      .prepare('SELECT key, value_json FROM app_settings WHERE owner_id = ?')
      .all(ownerId) as { key: string; value_json: string }[];
    const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const r of rows) {
      try {
        if (r.key === 'custom_prompts') {
          merged.customPrompts = JSON.parse(r.value_json);
        } else {
          merged[r.key] = JSON.parse(r.value_json);
        }
      } catch {
        // ignore
      }
    }
    return {
      ...merged,
      defaultPrompts: DEFAULT_PROMPTS,
    };
  };

  app.get('/', (c) => c.json(readSettings(c.get('ownerId'))));

  app.put('/', async (c) => {
    const ownerId = c.get('ownerId');
    const body = updateSettingsSchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);
    const now = Date.now();
    const stmt = deps.db.prepare(
      `INSERT INTO app_settings (owner_id, key, value_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (owner_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    );
    deps.db.transaction(() => {
      for (const [k, v] of Object.entries(body.data)) {
        if (v === undefined) continue;
        const dbKey = k === 'customPrompts' ? 'custom_prompts' : k;
        stmt.run(ownerId, dbKey, JSON.stringify(v), now);
      }
    });
    return c.json(readSettings(ownerId));
  });

  return app;
}
