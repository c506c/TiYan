import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { sanitizeImageFilename } from '../routes/images.js';
import { ensureDataDirs, loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrations.js';

const cleanups: (() => void)[] = [];

function setupApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiyan-t3-'));
  const config = loadConfig({ dataDir: dir });
  ensureDataDirs(config);
  const db = openDatabase(config.dbPath);
  runMigrations(db);
  const app = createApp({ db, config });
  cleanups.push(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { app, db, config };
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe('Banks, virtual groups, questions, images, and search APIs', () => {
  it('seeds sample bank with 12 questions, chapters, and coverage summary', async () => {
    const { app } = setupApp();
    const seedRes = await app.request('/api/banks/seed-sample', { method: 'POST' });
    expect(seedRes.status).toBe(201);
    const seeded = (await seedRes.json()) as { id: number; questionCount: number };
    expect(seeded.questionCount).toBe(12);

    const detailRes = await app.request(`/api/banks/${seeded.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      bank: { id: number; questionCount: number };
      chapters: { chapter: string; count: number }[];
      answerCoverageCount: number;
    };
    expect(detail.bank.questionCount).toBe(12);
    expect(detail.chapters.length).toBe(3);
    expect(detail.answerCoverageCount).toBe(11);
  });

  it('creates virtual bank groups without moving questions, rejects nesting, and splits cleanly', async () => {
    const { app, db } = setupApp();
    const b1 = await (
      await app.request('/api/banks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '生理学' }),
      })
    ).json();
    const b2 = await (
      await app.request('/api/banks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '病理学' }),
      })
    ).json();

    await app.request(`/api/banks/${b1.id}/questions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stem: '生理题1', type: 'SINGLE', answer: 'A', options: [{ key: 'A', text: '1' }] }),
    });
    await app.request(`/api/banks/${b2.id}/questions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stem: '病理题1', type: 'SINGLE', answer: 'B', options: [{ key: 'B', text: '2' }] }),
    });

    const grpRes = await app.request('/api/banks/groups', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '基础医学合集', childIds: [b1.id, b2.id] }),
    });
    expect(grpRes.status).toBe(201);
    const grp = await grpRes.json();
    expect(grp.isGroup).toBe(true);
    expect(grp.questionCount).toBe(2);

    // Questions stay owned by child banks
    const rows = db.prepare('SELECT bank_id FROM questions').all() as { bank_id: number }[];
    expect(rows.map((r) => r.bank_id).sort()).toEqual([b1.id, b2.id].sort());

    // Reject nested group
    const nestedRes = await app.request('/api/banks/groups', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '嵌套组', childIds: [grp.id] }),
    });
    expect(nestedRes.status).toBe(400);

    // Split group cleanly
    const splitRes = await app.request(`/api/banks/groups/${grp.id}/split`, {
      method: 'DELETE',
    });
    expect(splitRes.status).toBe(200);
    const listRes = await app.request('/api/banks');
    const list = (await listRes.json()) as { id: number; groupId: number | null; isGroup: boolean }[];
    expect(list.some((b) => b.id === grp.id)).toBe(false);
    expect(list.filter((b) => b.groupId === null)).toHaveLength(2);
  });

  it('supports A3/B sibling sync, batch chapter assignment, image upload/GC, and cross-bank owner-isolated search', async () => {
    const { app, db, config } = setupApp();
    const seed = await (await app.request('/api/banks/seed-sample', { method: 'POST' })).json();
    const qList = await (await app.request(`/api/banks/${seed.id}/questions`)).json();

    // Update sharedStem with syncCaseGroup=true
    const a3First = qList.find((q: { caseGroupId: string | null }) => q.caseGroupId === 'sample-a3-case-1');
    const patchRes = await app.request(`/api/questions/${a3First.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sharedStem: '更新后的共用病例材料', syncCaseGroup: true }),
    });
    expect(patchRes.status).toBe(200);
    const updatedList = await (await app.request(`/api/banks/${seed.id}/questions`)).json();
    const a3Siblings = updatedList.filter((q: { caseGroupId: string | null }) => q.caseGroupId === 'sample-a3-case-1');
    expect(a3Siblings).toHaveLength(2);
    expect(a3Siblings.every((q: { sharedStem: string }) => q.sharedStem === '更新后的共用病例材料')).toBe(true);

    // Batch assign chapter by order
    const chapRes = await app.request(`/api/banks/${seed.id}/batch-chapter`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chapter: '自定义重点章', by: 'order', from: 1, to: 2 }),
    });
    expect(chapRes.status).toBe(200);
    const afterChap = await (await app.request(`/api/banks/${seed.id}/questions`)).json();
    expect(afterChap[0].chapter).toBe('自定义重点章');
    expect(afterChap[1].chapter).toBe('自定义重点章');

    // Image upload, serve, traversal reject, and GC on question delete
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' }), 'diagram.png');
    const upRes = await app.request('/api/images', { method: 'POST', body: form });
    expect(upRes.status).toBe(201);
    const { filename } = (await upRes.json()) as { filename: string };
    expect(fs.existsSync(path.join(config.imagesDir, filename))).toBe(true);

    const serveRes = await app.request(`/api/images/${filename}`);
    expect(serveRes.status).toBe(200);
    expect(serveRes.headers.get('x-content-type-options')).toBe('nosniff');

    // SVG image must serve sandboxed CSP so scripts cannot execute on direct navigation
    const svgForm = new FormData();
    svgForm.append('file', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], { type: 'image/svg+xml' }), 'vec.svg');
    const svgUp = await app.request('/api/images', { method: 'POST', body: svgForm });
    expect(svgUp.status).toBe(201);
    const { filename: svgFile } = (await svgUp.json()) as { filename: string };
    const svgServe = await app.request(`/api/images/${svgFile}`);
    expect(svgServe.status).toBe(200);
    expect(svgServe.headers.get('content-security-policy')).toContain('sandbox');
    expect(svgServe.headers.get('x-content-type-options')).toBe('nosniff');
    expect(sanitizeImageFilename('.')).toBeNull();
    expect(sanitizeImageFilename('..')).toBeNull();

    const evilRes = await app.request('/api/images/..%2Ftiyan.db');
    expect(evilRes.status).toBe(400);

    const createdQ = await (
      await app.request(`/api/banks/${seed.id}/questions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stem: '配图测试题', type: 'SINGLE', images: [filename] }),
      })
    ).json();
    await app.request(`/api/questions/${createdQ.id}`, { method: 'DELETE' });
    expect(fs.existsSync(path.join(config.imagesDir, filename))).toBe(false);

    // Search respects owner_id isolation
    const now = Date.now();
    db.prepare(`INSERT INTO banks (owner_id, name, created_at, updated_at) VALUES ('other-user', 'Other', ?, ?)`).run(now, now);
    const otherBank = db.prepare(`SELECT id FROM banks WHERE owner_id = 'other-user'`).get() as { id: number };
    db.prepare(`INSERT INTO questions (owner_id, bank_id, stem, created_at) VALUES ('other-user', ?, '动作电位绝密题', ?)`).run(
      otherBank.id,
      now,
    );

    const searchRes = await app.request('/api/search?q=' + encodeURIComponent('动作电位'));
    expect(searchRes.status).toBe(200);
    const hits = (await searchRes.json()) as { stem: string }[];
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits.some((h) => h.stem.includes('绝密题'))).toBe(false);
  });
});
