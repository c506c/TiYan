// Portable local supervisor. A named pipe prevents duplicate guardians.
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('.', import.meta.url));
const port = 3099;
const run = path.join(project, 'run');
const entry = path.join(project, 'apps/server/dist/index.js');
fs.mkdirSync(run, { recursive: true });
const log = (message) => fs.appendFileSync(path.join(run, 'guardian.log'), `[${new Date().toISOString()}] ${message}\n`);
const lock = net.createServer((socket) => socket.end());
const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\TiYanServiceGuard3099' : path.join(run, 'guardian.sock');
let child;
let timer;
let stopping = false;
let busy = false;
let failures = 0;
let nextStart = 0;
let output;

function state() {
  fs.writeFileSync(path.join(run, 'processes.json'), JSON.stringify({
    guardianPid: process.pid, serverPid: child?.pid ?? null, project, port,
  }));
}
async function portOpen() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const finish = (value) => { socket.destroy(); resolve(value); };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });
}
async function check() {
  if (busy || stopping) return;
  busy = true;
  try {
    if (child && child.exitCode === null && !child.killed) return;
    if (Date.now() < nextStart) return;
    if (await portOpen()) {
      log('Port 3099 is already occupied; leaving the existing process untouched.');
      nextStart = Date.now() + 30000;
      return;
    }
    const started = Date.now();
    const current = spawn(process.execPath, [entry], {
      cwd: project, windowsHide: true, stdio: ['ignore', output, output],
      env: { ...process.env, PORT: String(port), DATA_DIR: path.join(project, 'data') },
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
  } finally { busy = false; }
}
function shutdown() {
  stopping = true;
  clearInterval(timer);
  if (child && child.exitCode === null) child.kill();
  lock.close();
  if (output !== undefined) fs.closeSync(output);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
lock.on('error', (error) => {
  if (error.code === 'EADDRINUSE') { log('Guardian already running.'); process.exit(0); }
  log('Guardian lock failed: ' + error.message);
  process.exit(1);
});
lock.listen(pipe, () => {
  output = fs.openSync(path.join(run, 'server.log'), 'a');
  log('Guardian started pid=' + process.pid + ' project=' + project);
  state();
  timer = setInterval(() => void check(), 2000);
  void check();
});
