import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
  ShuaBankFileSchema,
  type ShuaBankFile,
  type ShuaQuestionJson,
} from '@tiyan/shared';
import type { AppDb } from '../db/database.js';
import { BankRepo } from '../repos/bank-repo.js';
import { QuestionRepo } from '../repos/question-repo.js';
import { sanitizeImageFilename } from '../routes/images.js';
import {
  extractInlineImagesFromQuestionFields,
  loadZipChecked,
  MAX_DOC_UNCOMPRESSED_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  readZipEntryBuffer,
  readZipEntryString,
} from '../utils/validation.js';

export function isZipBuffer(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

export async function exportBankArchive(
  db: AppDb,
  ownerId: string,
  bankId: number,
  imagesDir: string,
  opts: { includeAiGenerated: boolean },
): Promise<{ filename: string; contentType: string; bytes: Buffer }> {
  const qRepo = new QuestionRepo(db);
  const bRepo = new BankRepo(db, qRepo);
  const detail = bRepo.getBankDetail(ownerId, bankId);
  if (!detail) throw new Error('题库不存在');

  const rawQuestions = qRepo.listByBank(ownerId, bankId);
  const imageSet = new Set<string>();

  const questions: ShuaQuestionJson[] = rawQuestions.map((q) => {
    for (const img of q.images) imageSet.add(img);
    if (opts.includeAiGenerated) {
      return {
        id: q.id,
        chapter: q.chapter,
        type: q.type,
        subtype: q.subtype,
        caseGroupId: q.caseGroupId,
        stem: q.stem,
        sharedStem: q.sharedStem,
        sharedOptions: q.sharedOptions,
        options: q.options,
        answer: q.answer,
        originalAnswer: q.originalAnswer,
        aiAnswer: q.aiAnswer,
        answerVerified: q.answerVerified,
        analysis: q.analysis,
        sourcePage: q.sourcePage,
        aiGenerated: q.aiGenerated,
        deepSolved: q.deepSolved,
        minimalSolved: q.minimalSolved,
        confidence: q.confidence,
        agreement: q.agreement,
        dissent: q.dissent,
        askChat: q.askChat,
        notes: q.notes,
        images: q.images,
      };
    }

    // Strip AI-generated content and restore originalAnswer if AI had diverged
    const restoredAnswer = q.originalAnswer
      ? q.originalAnswer
      : q.aiGenerated && !q.originalAnswer && q.aiAnswer === q.answer
        ? null
        : q.answer;

    return {
      id: q.id,
      chapter: q.chapter,
      type: q.type,
      subtype: q.subtype,
      caseGroupId: q.caseGroupId,
      stem: q.stem,
      sharedStem: q.sharedStem,
      sharedOptions: q.sharedOptions,
      options: q.options,
      answer: restoredAnswer,
      originalAnswer: null,
      aiAnswer: null,
      answerVerified: false,
      analysis: q.aiGenerated ? null : q.analysis,
      sourcePage: q.sourcePage,
      aiGenerated: false,
      deepSolved: false,
      minimalSolved: false,
      confidence: null,
      agreement: null,
      dissent: [],
      askChat: [],
      notes: q.notes,
      images: q.images,
    };
  });

  const payload: ShuaBankFile = {
    version: 3,
    bankId: detail.bank.id,
    groupId: detail.bank.groupId,
    isGroup: detail.bank.isGroup,
    pinned: detail.bank.pinned,
    archived: detail.bank.archived,
    accentColor: detail.bank.accentColor,
    note: detail.bank.note,
    sortOrder: detail.bank.sortOrder,
    name: detail.bank.name,
    sourceFileName: detail.bank.sourceFileName,
    exportedAt: Date.now(),
    includeAiGenerated: opts.includeAiGenerated,
    chapters: detail.chapters,
    questions,
  };

  const jsonBytes = Buffer.from(JSON.stringify(payload, null, 2), 'utf-8');
  const safeBaseName = detail.bank.name.replace(/[<>:"/\\|?*]+/g, '_').slice(0, 60) || 'bank';

  // Collect actual existing image files
  const existingImages = new Map<string, Buffer>();
  for (const img of imageSet) {
    const safe = sanitizeImageFilename(img);
    if (!safe) continue;
    const p = path.join(imagesDir, safe);
    if (fs.existsSync(p)) {
      existingImages.set(safe, fs.readFileSync(p));
    }
  }

  if (existingImages.size === 0) {
    return {
      filename: `${safeBaseName}.json`,
      contentType: 'application/json; charset=utf-8',
      bytes: jsonBytes,
    };
  }

  const zip = new JSZip();
  zip.file('bank.json', jsonBytes);
  for (const [name, buf] of existingImages) {
    zip.file(`images/${name}`, buf);
  }
  const zipBytes = await zip.generateAsync({ type: 'nodebuffer' });
  return {
    filename: `${safeBaseName}.qbk`,
    contentType: 'application/zip',
    bytes: zipBytes,
  };
}

export async function parseBankArchive(
  bytes: Buffer,
  filename: string,
): Promise<{ bank: ShuaBankFile; images: Map<string, Buffer> }> {
  const images = new Map<string, Buffer>();
  let rawJsonText = '';

  if (isZipBuffer(bytes) || filename.toLowerCase().endsWith('.qbk')) {
    const limits = {
      maxEntries: MAX_ZIP_ENTRIES,
      maxEntryBytes: MAX_ZIP_ENTRY_BYTES,
      maxTotalBytes: MAX_DOC_UNCOMPRESSED_BYTES,
    };
    const state = { totalBytes: 0 };
    const zip = await loadZipChecked(bytes, limits);
    const bankEntry = zip.file('bank.json');
    if (!bankEntry) throw new Error('无效的 .qbk 文件：缺少 bank.json');
    rawJsonText = await readZipEntryString(bankEntry, state, limits);

    for (const [entryPath, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      if (!entryPath.startsWith('images/')) continue;
      const rel = entryPath.slice('images/'.length);
      // Reject traversal or nested directories strictly
      const safeName = sanitizeImageFilename(rel);
      if (!safeName) continue;
      const buf = await readZipEntryBuffer(entry, state, limits);
      images.set(safeName, buf);
    }
  } else {
    rawJsonText = bytes.toString('utf-8');
  }

  // Strip UTF-8 BOM if present (common on Windows editors)
  rawJsonText = rawJsonText.replace(/^\uFEFF/, '').trim();
  const rawObj = JSON.parse(rawJsonText);
  const fallbackName = path.basename(filename, path.extname(filename)).trim() || '导入题库';
  // Tolerate bare array of questions or ShuaBankFile envelope (including blank/null name)
  const normalizedObj = Array.isArray(rawObj)
    ? { name: fallbackName, questions: rawObj }
    : rawObj && typeof rawObj === 'object'
      ? {
          ...(rawObj as Record<string, unknown>),
          name:
            typeof (rawObj as Record<string, unknown>).name === 'string' &&
            String((rawObj as Record<string, unknown>).name).trim()
              ? String((rawObj as Record<string, unknown>).name).trim()
              : fallbackName,
        }
      : rawObj;

  const bank = ShuaBankFileSchema.parse(normalizedObj);
  if (!bank.name.trim()) {
    bank.name = fallbackName;
  }

  // Extract inline [[IMG:...]] tokens into images[] and sanitize references
  bank.questions = bank.questions.map((q) => {
    const extracted = extractInlineImagesFromQuestionFields(q);
    return {
      ...extracted,
      images: extracted.images.filter((safe) => images.size === 0 || images.has(safe)),
    };
  });

  return { bank, images };
}
