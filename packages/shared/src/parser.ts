import { judgeLetterFor, normalizeJudgeOptions } from './grading.js';
import type { ParsedQuestion, QuestionOption, QuestionType, TextChunk } from './types.js';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function cleanChapterHeading(raw: string): string {
  return raw
    .replace(/\[\[PG:\d+\]\]/g, '')
    .replace(/^#+\s*/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function normalizeOptions(
  options: QuestionOption[],
  answer?: string | null,
): { options: QuestionOption[]; answer: string | null } {
  if (options.length === 0) return { options, answer: answer ?? null };

  const seen = new Set<string>();
  let hasDuplicate = false;
  for (const opt of options) {
    const k = opt.key.trim().toUpperCase();
    if (seen.has(k)) {
      hasDuplicate = true;
      break;
    }
    seen.add(k);
  }

  if (!hasDuplicate) {
    return {
      options: options.map((o) => ({ key: o.key.trim().toUpperCase(), text: o.text.trim() })),
      answer: answer?.trim() || null,
    };
  }

  // Re-assign sequential letters A..Z when OCR/source duplicated a letter
  const remapped: QuestionOption[] = [];
  const oldToNew = new Map<string, string>();
  const usedKeys = new Set<string>();

  for (let i = 0; i < options.length; i++) {
    const origKey = options[i].key.trim().toUpperCase();
    const expectedKey = LETTERS[i] ?? origKey;
    const assigned = usedKeys.has(origKey) ? expectedKey : origKey;
    const finalKey = usedKeys.has(assigned) ? expectedKey : assigned;
    usedKeys.add(finalKey);
    if (!oldToNew.has(origKey)) oldToNew.set(origKey, finalKey);
    remapped.push({ key: finalKey, text: options[i].text.trim() });
  }

  let remappedAnswer = answer?.trim() || null;
  if (remappedAnswer && /^[A-Za-z,\s、]+$/.test(remappedAnswer)) {
    const chars = remappedAnswer.toUpperCase().replace(/[^A-Z]/g, '').split('');
    remappedAnswer = [...new Set(chars.map((c) => oldToNew.get(c) ?? c))].sort().join('');
  }

  return { options: remapped, answer: remappedAnswer };
}

function detectSectionType(line: string): QuestionType | null {
  const s = line.trim();
  if (/(单选题|单项选择题|最佳选择题|A1型题|A2型题|A3型题|A4型题|B型题|B1型题)/i.test(s)) {
    return 'SINGLE';
  }
  if (/(多选题|多项选择题|X型题)/i.test(s)) return 'MULTIPLE';
  if (/(判断题|是非题)/i.test(s)) return 'JUDGE';
  if (/(填空题)/i.test(s)) return 'FILL';
  if (/(名词解释)/i.test(s)) return 'TERM';
  if (/(简答题|论述题|问答题|病例分析)/i.test(s)) return 'SHORT_ANSWER';
  return null;
}

function detectSubtype(line: string): string | null {
  const m = line.match(/\b(A1|A2|A3|A4|B1?)\s*型题?/i);
  if (!m) return null;
  const code = m[1].toUpperCase();
  if (code === 'B1') return 'B';
  if (code === 'A4') return 'A3';
  return code;
}

function isChapterHeading(line: string): boolean {
  const s = line.trim();
  if (s.length > 60) return false;
  return /^(?:#{1,3}\s+)?(?:第[一二三四五六七八九十百千0-9]+[章篇单元节讲]|Chapter\s+\d+|模块[一二三四五六七八九十0-9]+)/i.test(
    s,
  );
}

function isAnswerSectionHeading(line: string): boolean {
  const s = line.trim().replace(/^#+\s*/, '');
  return /^(?:参考答案|标准答案|本章答案|答案与解析|参考答案及解析|答案速查)[\s：:]*$/i.test(s);
}

export function planChunks(
  rawText: string,
  maxChars = 6000,
  overlapChars = 250,
): TextChunk[] {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) {
    const pg = normalized.match(/\[\[PG:(\d+)\]\]/);
    return [{ index: 0, text: normalized, startPage: pg ? Number(pg[1]) : null }];
  }

  const lines = normalized.split('\n');
  const chunks: TextChunk[] = [];
  let buffer: string[] = [];
  let charCount = 0;
  let currentPage: number | null = null;
  let chunkStartPage: number | null = null;

  const isBoundaryLine = (line: string): boolean => {
    const t = line.trim();
    return (
      isChapterHeading(t) ||
      isAnswerSectionHeading(t) ||
      /^(?:\d{1,4}[.、．)）]|[(（]\d{1,4}[)）])\s*\S/.test(t) ||
      /^[一二三四五六七八九十]+[、.．]\s*/.test(t)
    );
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const pgMatch = line.match(/\[\[PG:(\d+)\]\]/);
    if (pgMatch) currentPage = Number(pgMatch[1]);
    if (buffer.length === 0) chunkStartPage = currentPage;

    const nextLen = charCount + line.length + 1;
    if (buffer.length > 0 && nextLen > maxChars && (isBoundaryLine(line) || nextLen > maxChars + 400)) {
      const chunkText = buffer.join('\n').trim();
      chunks.push({ index: chunks.length, text: chunkText, startPage: chunkStartPage });

      // Keep small overlap tail for context continuity
      const overlapLines: string[] = [];
      let overlapLen = 0;
      for (let j = buffer.length - 1; j >= 0 && overlapLen < overlapChars; j--) {
        overlapLines.unshift(buffer[j]);
        overlapLen += buffer[j].length + 1;
      }
      buffer = [...overlapLines, line];
      charCount = buffer.reduce((sum, l) => sum + l.length + 1, 0);
      chunkStartPage = currentPage;
    } else {
      buffer.push(line);
      charCount = nextLen;
    }
  }

  if (buffer.length > 0) {
    const text = buffer.join('\n').trim();
    if (text) {
      chunks.push({ index: chunks.length, text, startPage: chunkStartPage });
    }
  }

  return chunks;
}

function joinWrappedLine(prev: string, next: string): string {
  const a = prev.trimEnd();
  const b = next.trimStart();
  if (!a) return b;
  if (!b) return a;
  // Avoid spurious spaces when CJK text wraps mid-sentence in PDFs
  const lastChar = a[a.length - 1];
  const firstChar = b[0];
  const isCjk = (ch: string) => /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch);
  if (isCjk(lastChar) || isCjk(firstChar)) {
    return a + b;
  }
  return `${a} ${b}`;
}

export function parseOfflineText(rawText: string): ParsedQuestion[] {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const results: ParsedQuestion[] = [];

  let currentChapter: string | null = null;
  let currentSectionType: QuestionType | null = null;
  let currentSubtype: string | null = null;
  let currentPage: number | null = null;
  let inAnswerSheet = false;
  let current: ParsedQuestion | null = null;
  let readingAnalysis = false;

  const flush = () => {
    if (!current) return;
    current.stem = current.stem.trim();
    if (current.stem) {
      // Extract inline bracketed choice answers like `（D）` or `（ABCD）` from stem and mask them
      if (
        !current.answer &&
        (current.type === 'SINGLE' || current.type === 'MULTIPLE' || current.options.length >= 2)
      ) {
        const inlineAnsMatches = [...current.stem.matchAll(/[（(]\s*([A-Fa-f]{1,6})\s*[)）]/g)];
        if (inlineAnsMatches.length > 0) {
          const letters = [
            ...new Set(
              inlineAnsMatches
                .flatMap((m) => m[1].toUpperCase().split(''))
                .filter((ch) => /^[A-F]$/.test(ch)),
            ),
          ]
            .sort()
            .join('');
          if (letters) {
            current.answer = letters;
            current.stem = current.stem.replace(/[（(]\s*[A-Fa-f]{1,6}\s*[)）]/g, '（  ）');
          }
        }
      }

      const normOpt = normalizeOptions(current.options, current.answer);
      current.options = normOpt.options;
      current.answer = normOpt.answer;

      // Infer MULTIPLE if answer has multiple letters A-Z
      if (
        current.type === 'SINGLE' &&
        current.answer &&
        /^[A-Z]{2,}$/.test(current.answer.replace(/[^A-Za-z]/g, '').toUpperCase())
      ) {
        current.type = 'MULTIPLE';
      }

      if (current.type === 'JUDGE') {
        const judged = normalizeJudgeOptions(current.type, current.options, current.answer);
        current.options = judged.options;
        current.answer = judged.answer;
      }

      results.push(current);
    }
    current = null;
    readingAnalysis = false;
  };

  for (const rawLine of lines) {
    let line = rawLine.trim();
    const pgMatch = line.match(/\[\[PG:(\d+)\]\]/);
    if (pgMatch) {
      currentPage = Number(pgMatch[1]);
      line = line.replace(/\[\[PG:\d+\]\]/g, '').trim();
    }
    if (!line) continue;

    // Skip standalone PDF page-footer numbers (e.g. "1", "2", ..., "146")
    if (!inAnswerSheet && !readingAnalysis && /^\d{1,4}$/.test(line)) {
      continue;
    }

    if (isChapterHeading(line)) {
      flush();
      inAnswerSheet = false;
      currentChapter = cleanChapterHeading(line);
      currentSectionType = null;
      currentSubtype = null;
      continue;
    }

    if (isAnswerSectionHeading(line)) {
      flush();
      inAnswerSheet = true;
      continue;
    }

    if (inAnswerSheet) {
      continue;
    }

    // Section heading like "一、单选题" or "二、判断题"
    if (/^(?:#{1,4}\s*)?[一二三四五六七八九十]+[、.．]\s*/.test(line)) {
      const secType = detectSectionType(line);
      const sub = detectSubtype(line);
      if (secType || sub) {
        flush();
        if (secType) currentSectionType = secType;
        currentSubtype = sub;
        continue;
      }
    }

    // Inline answer line
    const ansMatch = line.match(/^(?:【?(?:参考)?答案】?|[Aa]nswer)\s*[:：]\s*(.+)$/);
    if (ansMatch && current) {
      current.answer = ansMatch[1].trim();
      readingAnalysis = false;
      continue;
    }

    // Inline analysis line
    const anaMatch = line.match(/^(?:【?(?:答案)?解析】?|[Aa]nalysis)\s*[:：]\s*(.*)$/);
    if (anaMatch && current) {
      current.analysis = (current.analysis ? `${current.analysis}\n` : '') + anaMatch[1].trim();
      readingAnalysis = true;
      continue;
    }

    // Option line: A. xxx  (supports both multi-space and single-space inline options like "A.xx B.yy C.zz D.ww")
    const optStart = line.match(/^([A-Ha-h])[.、．)）]\s*(.+)$/);
    if (optStart && current && !readingAnalysis) {
      const inlineMatches = [
        ...line.matchAll(
          /(?:^|\s+)([A-Ha-h])[.、．)）]\s*([^\n]+?)(?=(?:\s+[A-Ha-h][.、．)）])|$)/g,
        ),
      ];
      if (inlineMatches.length > 1) {
        for (const m of inlineMatches) {
          current.options.push({ key: m[1].toUpperCase(), text: m[2].trim() });
        }
      } else {
        current.options.push({ key: optStart[1].toUpperCase(), text: optStart[2].trim() });
      }
      continue;
    }

    // Question start: 1. / 1、 / (1) / （1）
    const qMatch = line.match(/^(?:(\d{1,4})[.、．)）]|[(（](\d{1,4})[)）])\s*(.+)$/);
    if (qMatch) {
      flush();
      const num = Number(qMatch[1] ?? qMatch[2]);
      let stem = qMatch[3].trim();
      let inlineAns: string | null = null;
      // Extract trailing inline answer like "（A）" or "（√）" if present at very end
      const trailingJudge = stem.match(/[（(]\s*([对错√×TF])\s*[)）]\s*$/i);
      if (trailingJudge && currentSectionType === 'JUDGE') {
        inlineAns = trailingJudge[1];
        stem = stem.slice(0, trailingJudge.index).trim() + '（）';
      }
      const qType: QuestionType = currentSectionType ?? 'SINGLE';
      current = {
        chapter: currentChapter,
        type: qType,
        sectionType: currentSectionType,
        subtype: currentSubtype,
        caseGroupId: null,
        stem,
        sourceNumber: num,
        sharedStem: null,
        sharedOptions: [],
        options: [],
        answer: inlineAns,
        analysis: null,
        sourcePage: currentPage,
        images: [],
      };
      continue;
    }

    // Continuation line
    if (current) {
      if (readingAnalysis) {
        current.analysis = `${current.analysis ?? ''}\n${line}`.trim();
      } else if (current.options.length > 0) {
        const lastOpt = current.options[current.options.length - 1];
        lastOpt.text = joinWrappedLine(lastOpt.text, line);
      } else {
        current.stem = joinWrappedLine(current.stem, line);
      }
    }
  }

  flush();
  return results;
}

/**
 * Extracts chapter-end answer keys indexed by (chapter, sectionType, sourceNumber)
 * and backfills missing answers onto parsed questions.
 */
export function bindAnswerSheet(
  questions: ParsedQuestion[],
  rawText: string,
): ParsedQuestion[] {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  let currentChapter: string | null = null;
  let inAnswerSheet = false;
  let sheetSectionType: QuestionType | null = null;

  // Map key: `${chapter ?? ''}|${type ?? ''}|${num}` -> answer
  const scopedAnswers = new Map<string, string>();
  const chapterNumberAnswers = new Map<string, string>();

  for (const rawLine of lines) {
    const line = rawLine.replace(/\[\[PG:\d+\]\]/g, '').trim();
    if (!line) continue;

    if (isChapterHeading(line)) {
      currentChapter = cleanChapterHeading(line);
      inAnswerSheet = false;
      sheetSectionType = null;
      continue;
    }

    if (isAnswerSectionHeading(line)) {
      inAnswerSheet = true;
      sheetSectionType = null;
      continue;
    }

    if (!inAnswerSheet) continue;

    const secType = detectSectionType(line);
    if (secType && line.length < 30) {
      sheetSectionType = secType;
      continue;
    }

    // Parse compact pairs like "1.B 2.AB 3.√" or "1、A  2、对"
    const pairs = [...line.matchAll(/(\d{1,4})\s*[.、．:：)）]\s*([A-Ha-h]{1,6}|对|错|正确|错误|√|×|[TFtf])(?=\s|$|[,，;；])/g)];
    for (const m of pairs) {
      const num = Number(m[1]);
      const ans = m[2].trim();
      const chKey = currentChapter ?? '';
      if (sheetSectionType) {
        scopedAnswers.set(`${chKey}|${sheetSectionType}|${num}`, ans);
      }
      if (!chapterNumberAnswers.has(`${chKey}|${num}`)) {
        chapterNumberAnswers.set(`${chKey}|${num}`, ans);
      }
    }
  }

  if (scopedAnswers.size === 0 && chapterNumberAnswers.size === 0) {
    return questions;
  }

  return questions.map((q) => {
    if (q.answer?.trim() || q.sourceNumber == null) return q;
    const chKey = q.chapter ?? '';
    const secKey = q.sectionType ?? q.type;
    const found =
      scopedAnswers.get(`${chKey}|${secKey}|${q.sourceNumber}`) ??
      scopedAnswers.get(`|${secKey}|${q.sourceNumber}`) ??
      chapterNumberAnswers.get(`${chKey}|${q.sourceNumber}`) ??
      chapterNumberAnswers.get(`|${q.sourceNumber}`);

    if (!found) return q;

    const next: ParsedQuestion = { ...q };
    if (next.type === 'JUDGE') {
      const judged = normalizeJudgeOptions(next.type, next.options, found);
      next.options = judged.options;
      next.answer = judgeLetterFor(found) ?? judged.answer;
    } else {
      const upper = found.toUpperCase();
      next.answer = upper;
      if (next.type === 'SINGLE' && /^[A-Z]{2,}$/.test(upper)) {
        next.type = 'MULTIPLE';
      }
    }
    return next;
  });
}
