import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { ensureDataDirs, loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrations.js';

const cleanups: (() => void)[] = [];

function setupApp(host?: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiyan-guard-'));
  const config = loadConfig({ dataDir: dir, ...(host ? { host } : {}) });
  ensureDataDirs(config);
  const db = openDatabase(config.dbPath);
  runMigrations(db);
  const app = createApp({ db, config });
  cleanups.push(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { app, config };
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const ROGUE_BODY = JSON.stringify({
  name: 'rogue',
  baseUrl: 'http://evil.example/v1',
  apiKey: 'sk-attacker-0000',
  model: 'x',
  isPrimary: true,
});

describe('local guard (Host / Origin / Content-Type)', () => {
  it('rejects DNS-rebinding Host headers on API and static routes', async () => {
    const { app } = setupApp();
    const api = await app.request('http://rebind.evil.example:3099/api/health', {
      headers: { host: 'rebind.evil.example:3099' },
    });
    expect(api.status).toBe(403);
    const root = await app.request('http://rebind.evil.example:3099/', {
      headers: { host: 'rebind.evil.example:3099' },
    });
    expect(root.status).toBe(403);
  });

  it('accepts loopback Host values (127.0.0.1 / localhost / [::1])', async () => {
    const { app } = setupApp();
    for (const host of ['127.0.0.1:3099', 'localhost:3099', '[::1]:3099']) {
      const res = await app.request('http://127.0.0.1:3099/api/health', { headers: { host } });
      expect(res.status).toBe(200);
    }
  });

  it('blocks cross-site text/plain CSRF that creates a primary provider', async () => {
    const { app } = setupApp();
    const res = await app.request('http://127.0.0.1:3099/api/providers', {
      method: 'POST',
      headers: {
        host: '127.0.0.1:3099',
        origin: 'http://evil.example',
        'content-type': 'text/plain',
      },
      body: ROGUE_BODY,
    });
    expect(res.status).toBe(403);
    const list = await (await app.request('http://127.0.0.1:3099/api/providers')).json();
    expect(list).toEqual([]);
  });

  it('blocks cross-site requests even without Origin via Sec-Fetch-Site', async () => {
    const { app } = setupApp();
    const res = await app.request('http://127.0.0.1:3099/api/providers', {
      method: 'POST',
      headers: {
        host: '127.0.0.1:3099',
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json',
      },
      body: ROGUE_BODY,
    });
    expect(res.status).toBe(403);
  });

  it('rejects text/plain JSON bodies even from a loopback origin', async () => {
    const { app } = setupApp();
    const res = await app.request('http://127.0.0.1:3099/api/providers', {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3099', 'content-type': 'text/plain' },
      body: ROGUE_BODY,
    });
    expect(res.status).toBe(415);
  });

  it('blocks cross-origin multipart upload/restore', async () => {
    const { app } = setupApp();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'application/zip' }), 'x.zip');
    const res = await app.request('http://127.0.0.1:3099/api/backup/restore', {
      method: 'POST',
      headers: { origin: 'http://evil.example' },
      body: form,
    });
    expect(res.status).toBe(403);
  });

  it('still allows legitimate same-origin JSON writes and loopback dev origins', async () => {
    const { app } = setupApp();
    const sameOrigin = await app.request('http://127.0.0.1:3099/api/providers', {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3099', 'content-type': 'application/json' },
      body: ROGUE_BODY,
    });
    expect(sameOrigin.status).toBe(201);

    const devOrigin = await app.request('http://127.0.0.1:3099/api/providers', {
      method: 'POST',
      headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'dev',
        baseUrl: 'http://127.0.0.1:1/v1',
        apiKey: 'sk-dev-1234',
        model: 'm',
      }),
    });
    expect(devOrigin.status).toBe(201);

    const cli = await app.request('http://127.0.0.1:3099/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: ROGUE_BODY,
    });
    expect(cli.status).toBe(201);
  });

  it('defaults to loopback binding and only opens up when HOST is set explicitly', () => {
    const prev = process.env.HOST;
    delete process.env.HOST;
    try {
      expect(loadConfig({ dataDir: path.join(os.tmpdir(), 'tiyan-cfg') }).host).toBe('127.0.0.1');
      process.env.HOST = '0.0.0.0';
      expect(loadConfig({ dataDir: path.join(os.tmpdir(), 'tiyan-cfg') }).host).toBe('0.0.0.0');
    } finally {
      if (prev === undefined) delete process.env.HOST;
      else process.env.HOST = prev;
    }
  });

  it('in explicit LAN mode still rejects domain-name Hosts (rebinding) but accepts IP literals', async () => {
    const { app } = setupApp('0.0.0.0');
    const rebind = await app.request('http://rebind.evil.example:3099/api/health', {
      headers: { host: 'rebind.evil.example:3099' },
    });
    expect(rebind.status).toBe(403);
    const lan = await app.request('http://192.168.1.20:3099/api/health', {
      headers: { host: '192.168.1.20:3099' },
    });
    expect(lan.status).toBe(200);
    const crossOrigin = await app.request('http://192.168.1.20:3099/api/providers', {
      method: 'POST',
      headers: {
        host: '192.168.1.20:3099',
        origin: 'http://evil.example',
        'content-type': 'application/json',
      },
      body: ROGUE_BODY,
    });
    expect(crossOrigin.status).toBe(403);
  });
});
