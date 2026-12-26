import JSZip from 'jszip';
import { z } from 'zod';
import type { AppDb } from '../db/database.js';
import { sanitizeImageFilename } from '../routes/images.js';

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024; // 100 MB
export const MAX_BACKUP_ZIP_BYTES = 500 * 1024 * 1024; // 500 MB
export const MAX_ZIP_ENTRIES = 10_000;
export const MAX_ZIP_ENTRY_BYTES = 200 * 1024 * 1024; // 200 MB
export const MAX_BACKUP_UNCOMPRESSED_BYTES = 600 * 1024 * 1024; // 600 MB
export const MAX_DOC_UNCOMPRESSED_BYTES = 300 * 1024 * 1024; // 300 MB
export const IMAGE_GC_GRACE_MS = 10 * 60 * 1000; // 10 min

export const IMG_TOKEN_PATTERN = /\[\[IMG:([a-zA-Z0-9._-]+)\]\]/g;

export class PayloadLimitError extends Error {
  readonly status = 413 as const;
  constructor(message: string) {
    super(message);
    this.name = 'PayloadLimitError';
  }
}

export function parsePositiveIntParam(raw: string | undefined): number | null {
  if (!raw || !/^[1-9]\d*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export const httpUrlSchema = z
  .string()
  .url()
  .refine(
    (val) => {
      try {
        const protocol = new URL(val).protocol;
        return protocol === 'http:' || protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Base URL 仅支持 http:// 或 https:// 协议' },
  );

export function assertFileSizeLimit(file: File, maxBytes: number, label: string): void {
  if (file.size > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    throw new PayloadLimitError(`${label}超出大小限制（最大 ${mb} MB）`);
  }
}

export function isValidImageBytes(bytes: Buffer, ext: string): boolean {
  if (bytes.length < 4) return false;
  const lower = ext.toLowerCase();
  if (lower === '.png') {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (lower === '.jpg' || lower === '.jpeg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (lower === '.gif') {
    const head = bytes.subarray(0, 6).toString('ascii');
    return head === 'GIF87a' || head === 'GIF89a';
  }
  if (lower === '.webp') {
    return (
      bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (lower === '.svg') {
    const head = bytes.subarray(0, 2048).toString('utf-8').trimStart();
    return /^(<\?xml|<!doctype\s+svg|<svg\b)/i.test(head);
  }
  return false;
}

export interface ZipReadLimits {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
}

export interface ZipReadState {
  totalBytes: number;
}

export async function loadZipChecked(
  bytes: Buffer,
  limits: ZipReadLimits = {},
): Promise<JSZip> {
  const maxEntries = limits.maxEntries ?? MAX_ZIP_ENTRIES;
  const zip = await JSZip.loadAsync(bytes);
  let entryCount = 0;
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    entryCount++;
    if (entryCount > maxEntries) {
      throw new PayloadLimitError(`压缩包条目数超出上限（最多 ${maxEntries} 个文件）`);
    }
  }
  return zip;
}

export async function readZipEntryBuffer(
  entry: JSZip.JSZipObject,
  state: ZipReadState,
  limits: ZipReadLimits = {},
): Promise<Buffer> {
  const maxEntryBytes = limits.maxEntryBytes ?? MAX_ZIP_ENTRY_BYTES;
  const maxTotalBytes = limits.maxTotalBytes ?? MAX_BACKUP_UNCOMPRESSED_BYTES;

  const stream = entry.nodeStream('nodebuffer');
  const chunks: Buffer[] = [];
  let entryBytes = 0;

  return new Promise<Buffer>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      if ('destroy' in stream && typeof stream.destroy === 'function') {
        stream.destroy();
      }
      reject(err);
    };

    stream.on('data', (chunk: Buffer) => {
      if (settled) return;
      entryBytes += chunk.length;
      state.totalBytes += chunk.length;
      if (entryBytes > maxEntryBytes) {
        fail(
          new PayloadLimitError(
            `压缩包内文件过大（超过 ${Math.round(maxEntryBytes / (1024 * 1024))} MB 上限）`,
          ),
        );
        return;
      }
      if (state.totalBytes > maxTotalBytes) {
        fail(
          new PayloadLimitError(
            `压缩包解压总体积超出上限（超过 ${Math.round(maxTotalBytes / (1024 * 1024))} MB）`,
          ),
        );
        return;
      }
      chunks.push(chunk);
    });
    stream.on('error', (err) => fail(err instanceof Error ? err : new Error(String(err))));
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
  });
}

export async function readZipEntryString(
  entry: JSZip.JSZipObject,
  state: ZipReadState,
  limits: ZipReadLimits = {},
): Promise<string> {
  const buf = await readZipEntryBuffer(entry, state, limits);
  return buf.toString('utf-8');
}

export function extractInlineImagesFromText(
  text: string | null | undefined,
  sink: Set<string>,
): string | null | undefined {
  if (!text) return text;
  const cleaned = text.replace(IMG_TOKEN_PATTERN, (_, rawName: string) => {
    const safe = sanitizeImageFilename(rawName);
    if (safe) sink.add(safe);
    return '';
  });
  return cleaned.trim();
}

export function extractInlineImagesFromQuestionFields<
  T extends {
    stem?: string | null;
    sharedStem?: string | null;
    analysis?: string | null;
    images?: string[] | null;
  },
>(q: T): T & { images: string[] } {
  const imgs = new Set<string>();
  for (const img of q.images ?? []) {
    const safe = sanitizeImageFilename(img);
    if (safe) imgs.add(safe);
  }
  const stem = extractInlineImagesFromText(q.stem, imgs);
  const sharedStem = extractInlineImagesFromText(q.sharedStem, imgs);
  const analysis = extractInlineImagesFromText(q.analysis, imgs);
  return {
    ...q,
    stem: (stem ?? '') as T['stem'],
    sharedStem: (sharedStem ?? null) as T['sharedStem'],
    analysis: (analysis ?? null) as T['analysis'],
    images: [...imgs],
  };
}

export function collectQuestionImages(q: {
  images?: string[] | null;
  stem?: string | null;
  sharedStem?: string | null;
  analysis?: string | null;
}): Set<string> {
  const result = new Set<string>();
  for (const img of q.images ?? []) {
    const safe = sanitizeImageFilename(img);
    if (safe) result.add(safe);
  }
  for (const field of [q.stem, q.sharedStem, q.analysis]) {
    if (!field || !field.includes('[[IMG:')) continue;
    for (const m of field.matchAll(IMG_TOKEN_PATTERN)) {
      const safe = sanitizeImageFilename(m[1]);
      if (safe) result.add(safe);
    }
  }
  return result;
}

export function collectAllReferencedImages(db: AppDb, ownerId?: string): Set<string> {
  const sql = ownerId
    ? `SELECT images_json, stem, shared_stem, analysis FROM questions WHERE owner_id = ?`
    : `SELECT images_json, stem, shared_stem, analysis FROM questions`;
  const rows = (ownerId ? db.prepare(sql).all(ownerId) : db.prepare(sql).all()) as Array<{
    images_json: string | null;
    stem: string | null;
    shared_stem: string | null;
    analysis: string | null;
  }>;

  const referenced = new Set<string>();
  for (const r of rows) {
    if (r.images_json && r.images_json !== '[]') {
      try {
        const parsed = JSON.parse(r.images_json);
        if (Array.isArray(parsed)) {
          for (const img of parsed) {
            if (typeof img !== 'string') continue;
            const safe = sanitizeImageFilename(img);
            if (safe) referenced.add(safe);
          }
        }
      } catch {
        // ignore malformed images_json
      }
    }
    for (const field of [r.stem, r.shared_stem, r.analysis]) {
      if (!field || !field.includes('[[IMG:')) continue;
      for (const m of field.matchAll(IMG_TOKEN_PATTERN)) {
        const safe = sanitizeImageFilename(m[1]);
        if (safe) referenced.add(safe);
      }
    }
  }
  return referenced;
}
