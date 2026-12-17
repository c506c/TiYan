import { spawn } from 'node:child_process';

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const server = spawn(npmCmd, ['run', 'dev', '-w', 'apps/server'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
const web = spawn(npmCmd, ['run', 'dev', '-w', 'apps/web'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

function shutdown() {
  server.kill();
  web.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
