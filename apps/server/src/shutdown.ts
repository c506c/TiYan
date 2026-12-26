import type { AppDb } from './db/database.js';

export interface GracefulShutdownOptions {
  db: AppDb;
  closeServer: () => Promise<void>;
  exit?: (code: number) => void;
  timeoutMs?: number;
  logger?: Pick<Console, 'log' | 'error'>;
}

export function createGracefulShutdown(opts: GracefulShutdownOptions): (reason: string) => Promise<void> {
  let shuttingDown = false;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const timeoutMs = opts.timeoutMs ?? 5000;
  const logger = opts.logger ?? console;

  return async (reason: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log(`[TiYan] Shutting down (${reason})...`);

    const forceTimer = setTimeout(() => {
      logger.error(`[TiYan] Graceful shutdown timed out after ${timeoutMs}ms; forcing exit.`);
      exit(1);
    }, timeoutMs);
    forceTimer.unref?.();

    let exitCode = 0;
    try {
      await opts.closeServer();
    } catch (err) {
      exitCode = 1;
      logger.error('[TiYan] Error while closing HTTP server:', err);
    }

    try {
      opts.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch (err) {
      exitCode = 1;
      logger.error('[TiYan] Error during WAL checkpoint:', err);
    }

    try {
      opts.db.close();
    } catch (err) {
      exitCode = 1;
      logger.error('[TiYan] Error while closing database:', err);
    }

    clearTimeout(forceTimer);
    exit(exitCode);
  };
}
