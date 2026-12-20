import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDir = fileURLToPath(new URL('../../../', import.meta.url));

export interface AppConfig {
  port: number;
  /** 监听地址。默认仅回环 127.0.0.1；只有显式设置 HOST 才会暴露到局域网。 */
  host: string;
  dataDir: string;
  dbPath: string;
  imagesDir: string;
  importsDir: string;
  webDistDir: string;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const defaultDataDir = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.join(projectDir, 'data');
  const dataDir = overrides.dataDir ? path.resolve(overrides.dataDir) : defaultDataDir;

  return {
    port: overrides.port ?? Number(process.env.PORT ?? 3099),
    host: overrides.host ?? (process.env.HOST?.trim() || '127.0.0.1'),
    dataDir,
    dbPath: overrides.dbPath ?? path.join(dataDir, 'tiyan.db'),
    imagesDir: overrides.imagesDir ?? path.join(dataDir, 'question_images'),
    importsDir: overrides.importsDir ?? path.join(dataDir, 'imports'),
    webDistDir:
      overrides.webDistDir ??
      path.join(projectDir, 'apps', 'web', 'dist'),
  };
}

export function ensureDataDirs(config: AppConfig): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.imagesDir, { recursive: true });
  fs.mkdirSync(config.importsDir, { recursive: true });
}

export function cleanupStaleImports(
  importsDir: string,
  maxAgeMs = 7 * 24 * 3600 * 1000,
): number {
  if (!fs.existsSync(importsDir)) return 0;
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;

  for (const entry of fs.readdirSync(importsDir)) {
    const full = path.join(importsDir, entry);
    try {
      const stat = fs.statSync(full);
      if (stat.mtimeMs < cutoff) {
        fs.rmSync(full, { recursive: true, force: true });
        removed++;
      }
    } catch {
      // ignore transient errors
    }
  }

  return removed;
}
