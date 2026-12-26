import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { AppConfig } from '../config.js';
import type { AppVariables } from '../middleware/auth-context.js';
import {
  assertFileSizeLimit,
  isValidImageBytes,
  MAX_IMAGE_BYTES,
} from '../utils/validation.js';

const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]+$/;

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

export function sanitizeImageFilename(raw: string): string | null {
  if (!raw || raw.includes('/') || raw.includes('\\') || raw.includes('..')) {
    return null;
  }
  const base = path.basename(raw);
  if (base === '.' || base === '..' || !SAFE_FILENAME_RE.test(base)) return null;
  return base;
}

export function createImageRoutes(deps: { config: AppConfig }) {
  const app = new Hono<{ Variables: AppVariables }>();

  app.post('/', async (c) => {
    const body = await c.req.parseBody();
    const file = body['file'];
    if (!(file instanceof File)) {
      return c.json({ error: '缺少图片文件字段 file' }, 400);
    }
    assertFileSizeLimit(file, MAX_IMAGE_BYTES, '图片');
    const origExt = path.extname(file.name || '').toLowerCase();
    if (!MIME_BY_EXT[origExt]) {
      return c.json({ error: '不支持的图片格式' }, 400);
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!isValidImageBytes(bytes, origExt)) {
      return c.json({ error: '图片文件内容无效或与扩展名不匹配' }, 400);
    }
    const filename = `img_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${origExt}`;
    fs.mkdirSync(deps.config.imagesDir, { recursive: true });
    fs.writeFileSync(path.join(deps.config.imagesDir, filename), bytes);
    return c.json({ filename, url: `/api/images/${filename}` }, 201);
  });

  app.get('/:filename', (c) => {
    const raw = c.req.param('filename');
    const safe = sanitizeImageFilename(raw);
    if (!safe) return c.json({ error: '非法文件名' }, 400);

    const fullPath = path.join(deps.config.imagesDir, safe);
    const resolvedDir = path.resolve(deps.config.imagesDir);
    const resolvedFile = path.resolve(fullPath);
    if (!resolvedFile.startsWith(resolvedDir + path.sep)) {
      return c.json({ error: '非法路径' }, 400);
    }
    if (!fs.existsSync(resolvedFile)) {
      return c.json({ error: '图片不存在' }, 404);
    }
    const ext = path.extname(safe).toLowerCase();
    const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream';
    const bytes = fs.readFileSync(resolvedFile);
    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable',
    };
    if (ext === '.svg') {
      headers['Content-Security-Policy'] =
        "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
    }
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers,
    });
  });

  return app;
}
