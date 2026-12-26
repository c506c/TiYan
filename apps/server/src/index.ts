import { serve } from '@hono/node-server';
import { isLoopbackAddress } from './middleware/local-guard.js';
import { createApp } from './app.js';
import { cleanupStaleImports, ensureDataDirs, loadConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { runMigrations } from './db/migrations.js';
import { recoverInterruptedJobs } from './db/startup-recovery.js';
import { createGracefulShutdown } from './shutdown.js';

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

// 默认只绑定回环地址，避免无鉴权的本地 API 被同网段设备访问；需要局域网访问时显式设置 HOST。
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  const displayHost = config.host.includes(':') ? `[${config.host}]` : config.host;
  console.log(`[TiYan] Server listening on http://${displayHost}:${info.port}`);
  if (!isLoopbackAddress(config.host)) {
    console.warn(
      `[TiYan] 警告：HOST=${config.host} 已对非本机地址开放。本应用没有登录鉴权，请只在可信局域网内使用，切勿暴露到公网。`,
    );
  }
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

const shutdown = createGracefulShutdown({
  db,
  closeServer: () =>
    new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
      // 及时关闭空闲 keep-alive 连接，避免等待浏览器连接超时
      if ('closeIdleConnections' in server && typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
    }),
});

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
if (process.env.TIYAN_SHUTDOWN_ON_STDIN_END === '1') {
  process.stdin.resume();
  process.stdin.once('end', () => void shutdown('stdin-eof'));
}
