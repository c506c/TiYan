import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { ensureDataDirs, loadConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { runMigrations } from '../db/migrations.js';
import { BankRepo } from '../repos/bank-repo.js';
import { QuestionRepo } from '../repos/question-repo.js';
import { exportBankArchive, parseBankArchive } from '../services/archive-qbk.js';
import { extractDocx } from '../services/document-extract.js';
import { ImportWorker } from '../services/import-worker.js';

const cleanups: (() => void)[] = [];

function setupEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiyan-t5-'));
  const config = loadConfig({ dataDir: dir });
  ensureDataDirs(config);
  const db = openDatabase(config.dbPath);
  runMigrations(db);
  const questionRepo = new QuestionRepo(db);
  const bankRepo = new BankRepo(db, questionRepo);
  const app = createApp({ db, config });
  cleanups.push(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { app, db, config, bankRepo, questionRepo };
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe('Archive (.json/.qbk), docx extraction, and resumable import pipeline', () => {
  it('round-trips .qbk with images and strips AI fields / reverts originalAnswer when includeAiGenerated=false', async () => {
    const { db, config, bankRepo, questionRepo } = setupEnv();
    const imgName = 'sample_img_1.png';
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    fs.writeFileSync(path.join(config.imagesDir, imgName), pngBytes);

    const bank = bankRepo.createBank('local', { name: '导出测试册' });
    questionRepo.insertMany('local', bank.id, [
      {
        chapter: '第一章',
        type: 'SINGLE',
        stem: '带图冲突题',
        options: [
          { key: 'A', text: '甲' },
          { key: 'B', text: '乙' },
        ],
        answer: 'B',
        originalAnswer: 'A',
        aiAnswer: 'B',
        aiGenerated: true,
        analysis: 'AI 生成解析',
        confidence: 92,
        images: [imgName],
      },
    ]);

    // Export with AI included -> .qbk
    const withAi = await exportBankArchive(db, 'local', bank.id, config.imagesDir, {
      includeAiGenerated: true,
    });
    expect(withAi.filename.endsWith('.qbk')).toBe(true);
    const parsedWithAi = await parseBankArchive(withAi.bytes, withAi.filename);
    expect(parsedWithAi.bank.questions[0].aiGenerated).toBe(true);
    expect(parsedWithAi.bank.questions[0].answer).toBe('B');
    expect(parsedWithAi.images.get(imgName)?.equals(pngBytes)).toBe(true);

    // Export WITHOUT AI -> strips AI fields and reverts answer to originalAnswer ('A')
    const noAi = await exportBankArchive(db, 'local', bank.id, config.imagesDir, {
      includeAiGenerated: false,
    });
    const parsedNoAi = await parseBankArchive(noAi.bytes, noAi.filename);
    expect(parsedNoAi.bank.questions[0].aiGenerated).toBe(false);
    expect(parsedNoAi.bank.questions[0].aiAnswer).toBeNull();
    expect(parsedNoAi.bank.questions[0].answer).toBe('A');
    expect(parsedNoAi.bank.questions[0].analysis).toBeNull();
  });

  it('rejects path-traversal image entries in .qbk ZIP while safely importing valid questions', async () => {
    const zip = new JSZip();
    zip.file(
      'bank.json',
      JSON.stringify({
        name: '安全检验题库',
        questions: [
          {
            stem: '合法题目',
            type: 'SINGLE',
            options: [{ key: 'A', text: '选项' }],
            answer: 'A',
            images: ['../../evil.png', 'safe.png'],
          },
        ],
      }),
    );
    zip.file('images/../../evil.png', Buffer.from('evil'));
    zip.file('images/safe.png', Buffer.from('safe'));
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });

    const parsed = await parseBankArchive(bytes, 'malicious.qbk');
    expect(parsed.images.has('safe.png')).toBe(true);
    expect([...parsed.images.keys()].some((k) => k.includes('..') || k.includes('evil'))).toBe(false);
    expect(parsed.bank.questions[0].images).toEqual(['safe.png']);
  });

  it('extracts text and embedded images from .docx archive', async () => {
    const zip = new JSZip();
    zip.file(
      'word/document.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>1. 下图展示的细胞结构是？</w:t></w:r></w:p>
          <w:p><w:r><w:drawing><a:blip r:embed="rId5"/></w:drawing></w:r></w:p>
          <w:p><w:r><w:t>A. 线粒体</w:t></w:r></w:p>
        </w:body>
      </w:document>`,
    );
    zip.file(
      'word/_rels/document.xml.rels',
      `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId5" Target="media/image1.png"/>
      </Relationships>`,
    );
    const imgBytes = Buffer.from([137, 80, 78, 71]);
    zip.file('word/media/image1.png', imgBytes);
    const docxBytes = await zip.generateAsync({ type: 'nodebuffer' });

    const res = await extractDocx(docxBytes);
    expect(res.text).toContain('1. 下图展示的细胞结构是？');
    expect(res.text).toContain('[[IMG:');
    expect(res.images.size).toBe(1);
  });

  it('supports resumable chunked AI parsing without duplicating persisted chunks and supports Stage-0 vision OCR checkpoints', async () => {
    const { db, config, bankRepo, questionRepo } = setupEnv();
    const worker = new ImportWorker(db, config, bankRepo, questionRepo);

    // Build a 2-chunk text (~9000 chars)
    const block = (n: number) =>
      `${n}. 第${n}题题干说明文字用于构造超过单个六千字分块的长文本测试内容。\nA. 甲选项\nB. 乙选项\n答案：A\n\n`;
    const bigText = Array.from({ length: 140 }, (_, i) => block(i + 1)).join('');

    const job = worker.createTextJob('local', {
      bankName: '续传测试题库',
      rawText: bigText,
      sourceMode: 'AI',
    });

    const calledChunks: number[] = [];
    // First run pauses right after chunk 0 succeeds
    await worker.runJob('local', job.id, {
      concurrency: 2,
      llmParseChunk: async (chunk) => {
        calledChunks.push(chunk.index);
        if (chunk.index === 0) {
          worker.pauseJob(job.id);
        }
        return {
          questions: [
            {
              chapter: '第一章',
              type: 'SINGLE',
              subtype: null,
              stem: `来自第${chunk.index}块的题目`,
              sharedStem: null,
              sharedOptions: [],
              options: [{ key: 'A', text: '甲' }],
              answer: 'A',
              analysis: null,
              sourcePage: chunk.index + 1,
              images: [],
            },
          ],
          usage: { cacheHit: 100, cacheMiss: 200, output: 80 },
        };
      },
    });

    const afterPause = worker.getJob('local', job.id)!;
    expect(afterPause.stage).toBe('PAUSED');
    expect(calledChunks).toEqual([0]);

    // Resume: must NOT re-call chunk 0!
    await worker.runJob('local', job.id, {
      concurrency: 2,
      llmParseChunk: async (chunk) => {
        calledChunks.push(chunk.index);
        return {
          questions: [
            {
              chapter: '第一章',
              type: 'SINGLE',
              subtype: null,
              stem: `来自第${chunk.index}块的题目`,
              sharedStem: null,
              sharedOptions: [],
              options: [{ key: 'A', text: '甲' }],
              answer: 'A',
              analysis: null,
              sourcePage: chunk.index + 1,
              images: [],
            },
          ],
          usage: { cacheHit: 150, cacheMiss: 50, output: 80 },
        };
      },
    });

    const finished = worker.getJob('local', job.id)!;
    expect(finished.stage).toBe('PREVIEW');
    expect(calledChunks.filter((x) => x === 0)).toHaveLength(1);

    const preview = worker.getPreview('local', job.id)!;
    expect(preview.questions.length).toBe(finished.totalUnits);
    expect(preview.questions[0].stem).toBe('来自第0块的题目');

    // Commit to new bank, then test append commit
    const committed = worker.commitJob('local', job.id, {});
    expect(committed.addedCount).toBe(finished.totalUnits);

    // Stage-0 Vision OCR checkpoint test
    const visionJob = worker.createScannedJob('local', {
      bankName: '扫描件测试',
      sourceMode: 'OFFLINE',
    });
    worker.addScannedPage('local', visionJob.id, 1, Buffer.from([1, 2, 3]), 'image/jpeg');
    worker.addScannedPage('local', visionJob.id, 2, Buffer.from([4, 5, 6]), 'image/jpeg');
    const ocrPagesCalled: number[] = [];
    await worker.runJob('local', visionJob.id, {
      visionOcrPage: async (pageNum) => {
        ocrPagesCalled.push(pageNum);
        if (pageNum === 1) worker.pauseJob(visionJob.id);
        return { text: `${pageNum}. 扫描识图题${pageNum}\nA. 是\nB. 否\n答案：A` };
      },
    });
    expect(worker.getJob('local', visionJob.id)!.stage).toBe('PAUSED');
    expect(ocrPagesCalled).toEqual([1]);

    await worker.runJob('local', visionJob.id, {
      visionOcrPage: async (pageNum) => {
        ocrPagesCalled.push(pageNum);
        return { text: `${pageNum}. 扫描识图题${pageNum}\nA. 是\nB. 否\n答案：A` };
      },
    });
    expect(ocrPagesCalled).toEqual([1, 2]);
    expect(worker.getJob('local', visionJob.id)!.stage).toBe('PREVIEW');
    expect(worker.getPreview('local', visionJob.id)!.questions).toHaveLength(2);

    // Critical #3: committing twice must be idempotent/rejected, and Stage-0 resume during Stage-1 must NOT duplicate OCR text, and OCR errors mark FAILED instead of hanging
    const firstCommit = worker.commitJob('local', visionJob.id, {});
    expect(firstCommit.addedCount).toBe(2);
    expect(() => worker.commitJob('local', visionJob.id, {})).toThrow(/已完成/);

    // Stage-0 completes, Stage-1 pauses, then resumes -> rawText must NOT duplicate Stage-0 text
    const hybridJob = worker.createScannedJob('local', { bankName: '防重拼测试', sourceMode: 'AI' });
    worker.addScannedPage('local', hybridJob.id, 1, Buffer.from([1, 2]), 'image/jpeg');
    let chunkCalls = 0;
    await worker.runJob('local', hybridJob.id, {
      visionOcrPage: async () => ({ text: '1. 唯一识图题\nA. 甲\nB. 乙\n答案：A' }),
      llmParseChunk: async () => {
        chunkCalls++;
        worker.pauseJob(hybridJob.id);
        return { questions: [] }; // 0-question chunk must also be checkpointed!
      },
    });
    expect(worker.getJob('local', hybridJob.id)!.stage).toBe('PAUSED');
    await worker.runJob('local', hybridJob.id, {
      visionOcrPage: async () => {
        throw new Error('should not re-run completed OCR page');
      },
      llmParseChunk: async (ch) => {
        chunkCalls++;
        expect(ch.text.match(/唯一识图题/g)?.length).toBe(1);
        return { questions: [] };
      },
    });
    expect(chunkCalls).toBe(1); // 0-question chunk 0 was checkpointed so NOT re-called!

    // OCR network error cleanly transitions job to FAILED with errorMessage
    const failJob = worker.createScannedJob('local', { bankName: '失败测试', sourceMode: 'OFFLINE' });
    worker.addScannedPage('local', failJob.id, 1, Buffer.from([1, 2]), 'image/jpeg');
    const failed = await worker.runJob('local', failJob.id, {
      visionOcrPage: async () => {
        throw new Error('Vision API 503');
      },
    });
    expect(failed.stage).toBe('FAILED');
    expect(failed.errorMessage).toContain('Vision API 503');
  });
});
