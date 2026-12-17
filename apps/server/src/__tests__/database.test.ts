import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupStaleImports, ensureDataDirs, loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrations.js';
import { recoverInterruptedJobs } from '../db/startup-recovery.js';

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiyan-db-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SQLite persistence, 14-table migrations, and startup recovery', () => {
  it('creates all 14 tables with owner_id column and runs migrations idempotently', () => {
    const dir = makeTmpDir();
    const config = loadConfig({ dataDir: dir });
    ensureDataDirs(config);

    const db = openDatabase(config.dbPath);
    try {
      const applied1 = runMigrations(db);
      expect(applied1).toBeGreaterThanOrEqual(1);
      const applied2 = runMigrations(db);
      expect(applied2).toBe(0);

      const expectedTables = [
        'banks',
        'questions',
        'study_progress',
        'exam_runs',
        'attempt_records',
        'wrong_records',
        'favorites',
        'kill_records',
        'llm_providers',
        'import_jobs',
        'generate_jobs',
        'ai_usage_records',
        'study_daily_durations',
        'app_settings',
      ];

      const rows = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as { name: string }[];
      const names = new Set(rows.map((r) => r.name));
      for (const tbl of expectedTables) {
        expect(names.has(tbl), `missing table ${tbl}`).toBe(true);
        const cols = db.prepare(`PRAGMA table_info(${tbl})`).all() as {
          name: string;
          dflt_value: string | null;
        }[];
        const ownerCol = cols.find((c) => c.name === 'owner_id');
        expect(ownerCol, `missing owner_id on ${tbl}`).toBeDefined();
      }

      const mode = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
      expect(mode.journal_mode.toLowerCase()).toBe('wal');
    } finally {
      db.close();
    }
  });

  it('recovers lingering RUNNING import/generate jobs to PAUSED on startup without touching COMPLETED rows', () => {
    const dir = makeTmpDir();
    const config = loadConfig({ dataDir: dir });
    ensureDataDirs(config);
    const db = openDatabase(config.dbPath);
    try {
      runMigrations(db);
      const now = Date.now();
      db.prepare(
        `INSERT INTO banks (name, created_at, updated_at) VALUES ('TestBank', ?, ?)`,
      ).run(now, now);
      const bank = db.prepare('SELECT id FROM banks LIMIT 1').get() as { id: number };

      db.prepare(
        `INSERT INTO import_jobs (id, bank_name, stage, created_at, updated_at) VALUES ('imp-1', 'A', 'RUNNING', ?, ?)`,
      ).run(now, now);
      db.prepare(
        `INSERT INTO import_jobs (id, bank_name, stage, created_at, updated_at) VALUES ('imp-2', 'B', 'COMPLETED', ?, ?)`,
      ).run(now, now);
      db.prepare(
        `INSERT INTO generate_jobs (bank_id, stage, scope, updated_at) VALUES (?, 'RUNNING', 'MISSING', ?)`,
      ).run(bank.id, now);

      const rec = recoverInterruptedJobs(db);
      expect(rec.pausedImports).toBe(1);
      expect(rec.pausedGenerates).toBe(1);

      const imp1 = db.prepare("SELECT stage, message FROM import_jobs WHERE id = 'imp-1'").get() as {
        stage: string;
        message: string;
      };
      const imp2 = db.prepare("SELECT stage FROM import_jobs WHERE id = 'imp-2'").get() as {
        stage: string;
      };
      const gen1 = db.prepare('SELECT stage FROM generate_jobs WHERE bank_id = ?').get(bank.id) as {
        stage: string;
      };
      expect(imp1.stage).toBe('PAUSED');
      expect(imp1.message).toContain('断点');
      expect(imp2.stage).toBe('COMPLETED');
      expect(gen1.stage).toBe('PAUSED');
    } finally {
      db.close();
    }
  });

  it('cleans up stale import cache files older than threshold while preserving fresh ones', () => {
    const dir = makeTmpDir();
    const config = loadConfig({ dataDir: dir });
    ensureDataDirs(config);

    const oldFile = path.join(config.importsDir, 'old_raw.txt');
    const freshFile = path.join(config.importsDir, 'fresh_raw.txt');
    fs.writeFileSync(oldFile, 'stale');
    fs.writeFileSync(freshFile, 'fresh');

    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 3600 * 1000);
    fs.utimesSync(oldFile, tenDaysAgo, tenDaysAgo);

    const removed = cleanupStaleImports(config.importsDir, 7 * 24 * 3600 * 1000);
    expect(removed).toBe(1);
    expect(fs.existsSync(oldFile)).toBe(false);
    expect(fs.existsSync(freshFile)).toBe(true);
  });
});
