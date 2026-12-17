import { Hono } from 'hono';
import type { AppConfig } from '../config.js';
import type { AppDb } from '../db/database.js';
import type { AppVariables } from '../middleware/auth-context.js';
import type { BackupService } from '../services/backup-service.js';

export function createBackupRoutes(deps: {
  db: AppDb;
  config: AppConfig;
  backupService: BackupService;
}) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.get('/export', async (c) => {
    const bytes = await deps.backupService.exportFullBackup(
      deps.db,
      c.get('ownerId'),
      deps.config.imagesDir,
    );
    const stamp = new Date().toISOString().slice(0, 10);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="tiyan-backup-${stamp}.zip"`,
      },
    });
  });

  app.post('/restore', async (c) => {
    const form = await c.req.parseBody();
    const file = form['file'];
    if (!(file instanceof File)) return c.json({ error: '缺少备份文件 file' }, 400);
    try {
      const bytes = Buffer.from(await file.arrayBuffer());
      const summary = await deps.backupService.restoreFullBackup(
        deps.db,
        c.get('ownerId'),
        deps.config.imagesDir,
        bytes,
      );
      return c.json({ ok: true, summary });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  return app;
}
