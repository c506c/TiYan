import type { AppDb } from './database.js';

export function recoverInterruptedJobs(db: AppDb): {
  pausedImports: number;
  pausedGenerates: number;
} {
  const now = Date.now();
  const impRes = db
    .prepare(
      `UPDATE import_jobs
       SET stage = 'PAUSED',
           message = '服务重启已自动暂停，可从已落盘断点继续',
           updated_at = ?
       WHERE stage IN ('RUNNING', 'OCR_RUNNING', 'PARSING')`,
    )
    .run(now);

  const genRes = db
    .prepare(
      `UPDATE generate_jobs
       SET stage = 'PAUSED',
           message = '服务重启已自动暂停，可从断点继续（已完成题自动跳过）',
           updated_at = ?
       WHERE stage = 'RUNNING'`,
    )
    .run(now);

  return {
    pausedImports: Number(impRes.changes ?? 0),
    pausedGenerates: Number(genRes.changes ?? 0),
  };
}
