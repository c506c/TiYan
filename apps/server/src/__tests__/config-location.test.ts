import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';

afterEach(() => vi.unstubAllEnvs());

it('uses port 3099 and project-relative data and assets from any working directory', () => {
  vi.stubEnv('PORT', undefined);
  vi.stubEnv('DATA_DIR', undefined);
  const project = fileURLToPath(new URL('../../../../', import.meta.url));
  const config = loadConfig();
  expect(config.port).toBe(3099);
  expect(config.dataDir).toBe(path.join(project, 'data'));
  expect(config.webDistDir).toBe(path.join(project, 'apps/web/dist'));
});

it('keeps explicit environment overrides', () => {
  vi.stubEnv('PORT', '3199');
  vi.stubEnv('DATA_DIR', 'custom-data');
  expect(loadConfig().port).toBe(3199);
  expect(loadConfig().dataDir).toBe(path.resolve('custom-data'));
});
