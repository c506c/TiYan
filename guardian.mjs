// Portable local supervisor. A per-instance named pipe prevents duplicate guardians
// and accepts graceful STOP commands from stop.ps1 so SQLite checkpoints cleanly.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('.', import.meta.url));
const parsedPort = Number(process.env.PORT ?? 3099);
const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort < 65536 ? parsedPort : 3099;
const run = path.join(project, 'run');
const entry = path.join(project, 'apps/server/dist/index.js');
const guardianLogPath = path.join(run, 'guardian.log');
const serverLogPath = path.join(run, 'server.log');
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const GRACEFUL_STOP_MS = 5000;

fs.mkdirSync(run, { recursive: true });

function rotateLogIfNeeded(filePath) {
  try {
    if (!fs.existsSync(filePath)) return;
    const stat = fs.statSync(filePath);
    if (stat.size >= MAX_LOG_BYTES) {
      const backupPath = `${filePath}.1`;
      fs.rmSync(backupPath, { force: true });
      fs.renameSync(filePath, backupPath);
    }
  } catch {
    // ignore rotation failure so supervisor keeps running
  }
}

const log = (message) => {
  rotateLogIfNeeded(guardianLogPath);
  fs.appendFileSync(guardianLogPath, `[${new Date().toISOString()}] ${message}\n`);
};

const normalizedProject = path.resolve(project).replace(/[\\/]+$/, '').toLowerCase();
const instanceHash = crypto.createHash('sha256').update(normalizedProject).digest('hex').slice(0, 8);
const pipe =
  process.platform === 'win32'
    ? `\\\\.\\pipe\\TiYanServiceGuard_${port}_${instanceHash}`
    : path.join(run, `guardian-${port}.sock`);

let child;
let timer;
let stopping = false;
let busy = false;
let failures = 0;
let nextStart = 0;
let output;

function state() {
  fs.writeFileSync(
    path.join(run, 'processes.json'),
    JSON.stringify({
      guardianPid: process.pid,
      serverPid: child?.pid ?? null,
      project,
      port,
      pipe,
    }),
  );
}

async function portOpen() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const finish = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });
}

function openServerLog() {
  if (output !== undefined) {
    try {
      fs.closeSync(output);
    } catch {
      // ignore
    }
  }
  rotateLogIfNeeded(serverLogPath);
  output = fs.openSync(serverLogPath, 'a');
}

async function check() {
  if (busy || stopping) return;
  busy = true;
  try {
    if (child && child.exitCode === null && !child.killed) return;
    if (Date.now() < nextStart) return;
    if (await portOpen()) {
      log(`Port ${port} is already occupied; leaving the existing process untouched.`);
      nextStart = Date.now() + 30000;
      return;
    }
    openServerLog();
    const started = Date.now();
    const current = spawn(process.execPath, [entry], {
      cwd: project,
      windowsHide: true,
      stdio: ['pipe', output, output],
      env: {
        ...process.env,
        PORT: String(port),
        DATA_DIR: path.join(project, 'data'),
        TIYAN_SHUTDOWN_ON_STDIN_END: '1',
      },
    });
    child = current;
    state();
    log('Started server pid=' + current.pid);
    current.once('error', (error) => log('Server spawn error: ' + error.message));
    current.once('close', (code, signal) => {
      if (child !== current) return;
      child = undefined;
      failures = Date.now() - started > 30000 ? 0 : failures + 1;
      const delay = Math.min(30000, 2000 * 2 ** Math.min(failures, 4));
      nextStart = Date.now() + delay;
      log(`Server exited code=${code} signal=${signal}; retry in ${delay}ms`);
      state();
    });
  } catch (error) {
    log('Supervisor error: ' + error.message);
    nextStart = Date.now() + 10000;
  } finally {
    busy = false;
  }
}

function finalizeShutdown(exitCode = 0) {
  try {
    lock.close();
  } catch {
    // ignore
  }
  if (output !== undefined) {
    try {
      fs.closeSync(output);
    } catch {
      // ignore
    }
    output = undefined;
  }
  process.exit(exitCode);
}

function shutdown(reason = 'signal') {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  log(`Guardian shutting down (${reason}).`);

  const current = child;
  if (!current || current.exitCode !== null) {
    finalizeShutdown(0);
    return;
  }

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(forceTimer);
    finalizeShutdown(0);
  };

  current.once('close', finish);
  const forceTimer = setTimeout(() => {
    log('Child did not exit gracefully in time; sending kill.');
    try {
      current.kill();
    } catch {
      // ignore
    }
    finish();
  }, GRACEFUL_STOP_MS);
  forceTimer.unref?.();

  try {
    if (current.stdin && !current.stdin.destroyed) {
      current.stdin.end();
    } else {
      current.kill('SIGTERM');
    }
  } catch {
    current.kill();
  }
}

const lock = net.createServer((socket) => {
  let buf = '';
  socket.setEncoding('utf-8');
  socket.on('data', (chunk) => {
    buf += chunk;
    if (/\bSTOP\b/i.test(buf)) {
      socket.end('OK\n');
      shutdown('STOP command');
    }
  });
  socket.on('error', () => {});
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
lock.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    log('Guardian already running.');
    process.exit(0);
  }
  log('Guardian lock failed: ' + error.message);
  process.exit(1);
});
lock.listen(pipe, () => {
  log(`Guardian started pid=${process.pid} port=${port} project=${project}`);
  state();
  timer = setInterval(() => void check(), 2000);
  void check();
});
