import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { cleanupStaleImports, ensureDataDirs, loadConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { runMigrations } from './db/migrations.js';
import { recoverInterruptedJobs } from './db/startup-recovery.js';

const config = loadConfig();
ensureDataDirs(config);
cleanupStaleImports(config.importsDir);

const db = openDatabase(config.dbPath);
runMigrations(db);
const recovered = recoverInterruptedJobs(db);
if (recovered.pausedImports > 0 || recovered.pausedGenerates > 0) {
  console.log(
    `[TiYan] Startup recovery paused ${recovered.pausedImports} import job(s) and ${recovered.pausedGenerates} generate job(s).`,
  );
}

const app = createApp({ db, config });

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`[TiYan] Server listening on http://127.0.0.1:${info.port}`);
  console.log(`[TiYan] DATA_DIR: ${config.dataDir}`);
  // node:sqlite 在 Node 22 为实验特性（启动会打印 ExperimentalWarning），Node 24 起稳定。
  // 当前版本实测可用，仅作提示，不阻断启动。
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 24) {
    console.warn(
      `[TiYan] 提示：当前 Node ${process.versions.node} 的 node:sqlite 为实验特性，可能出现行为差异；` +
        `推荐使用 Node 24 或以上版本。`,
    );
  }
});
