import { DatabaseSync, type StatementSync } from 'node:sqlite';

export interface AppDb {
  raw: DatabaseSync;
  prepare(sql: string): StatementSync;
  exec(sql: string): void;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export function openDatabase(dbPath: string): AppDb {
  const raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA journal_mode = WAL;');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec('PRAGMA busy_timeout = 5000;');

  let txDepth = 0;

  return {
    raw,
    prepare(sql: string) {
      return raw.prepare(sql);
    },
    exec(sql: string) {
      raw.exec(sql);
    },
    transaction<T>(fn: () => T): T {
      const isOuter = txDepth === 0;
      const savepoint = `sp_${txDepth}`;
      txDepth++;
      try {
        if (isOuter) {
          raw.exec('BEGIN IMMEDIATE');
        } else {
          raw.exec(`SAVEPOINT ${savepoint}`);
        }
        const result = fn();
        if (isOuter) {
          raw.exec('COMMIT');
        } else {
          raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
        }
        return result;
      } catch (err) {
        try {
          if (isOuter) {
            raw.exec('ROLLBACK');
          } else {
            raw.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
            raw.exec(`RELEASE SAVEPOINT ${savepoint}`);
          }
        } catch {
          // ignore rollback error
        }
        throw err;
      } finally {
        txDepth--;
      }
    },
    close() {
      raw.close();
    },
  };
}
