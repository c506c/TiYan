import type { QuestionOption, QuestionType } from './types.js';

export function normalizeText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。；：、,.!！?？（）()【】[\]「」『』"'`·\-—]/g, '');
}

const TRUE_TOKENS = new Set(['a', '对', '正确', '√', 't', 'true', 'yes', 'y', '是', '1']);
const FALSE_TOKENS = new Set(['b', '错', '错误', '×', '✗', 'f', 'false', 'no', 'n', '否', '0']);

export function judgeLetterFor(raw?: string | null): 'A' | 'B' | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase().replace(/[（）()【】[\].、\s]/g, '');
  if (!cleaned) return null;
  if (TRUE_TOKENS.has(cleaned)) return 'A';
  if (FALSE_TOKENS.has(cleaned)) return 'B';
  return null;
}

export function normalizeJudgeOptions(
  type: QuestionType,
  options: QuestionOption[],
  answer?: string | null,
): { options: QuestionOption[]; answer: string | null } {
  if (type !== 'JUDGE') {
    return { options, answer: answer ?? null };
  }
  const normalizedOptions =
    options.length >= 2
      ? options
      : [
          { key: 'A', text: '正确' },
          { key: 'B', text: '错误' },
        ];
  const letter = judgeLetterFor(answer);
  return {
    options: normalizedOptions,
    answer: letter ?? (answer?.trim() || null),
  };
}

export function resolveAnswerOptionKey(
  raw: string | null | undefined,
  options: QuestionOption[],
): string | null {
  if (!raw || options.length === 0) return null;
  const norm = normalizeText(raw);
  if (!norm) return null;
  const exact = options.find((o) => normalizeText(o.text) === norm);
  if (exact) return exact.key.trim().toUpperCase();

  // 去掉 AI 常见的括号注释（如 "社会主义时期（选项无正确项）"）后再做唯一包含匹配。
  const base = normalizeText(raw.replace(/[（(【\[].*?[）)】\]]/g, ''));
  if (base.length >= 2) {
    const matches = options.filter((o) => {
      const t = normalizeText(o.text);
      if (!t || t.length < 2) return false;
      return t === base || t.includes(base) || base.includes(t);
    });
    if (matches.length === 1) return matches[0].key.trim().toUpperCase();
  }
  return null;
}

export function resolveToLetters(raw: string, options: QuestionOption[]): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const validKeys = new Set(options.map((o) => o.key.trim().toUpperCase()));
  const stripped = trimmed.toUpperCase().replace(/[^A-Z]/g, '');
  // 提取开头的选项字母 token：允许用户作答后附带解释（如 "D。因为教材主线"、"B. 1949年"）。
  // 仅当字母序列本身都是合法选项 key（或未配置选项）时采信，避免把 "1949年" 之类误判为字母。
  const prefixMatch = trimmed.match(
    /^([A-Za-z](?:[\s,，、/;；+&]*[A-Za-z])*)(?=[\s,，、.。;；:：\-—（(]|$)/,
  );
  if (prefixMatch?.[1]) {
    const letters = [...new Set(prefixMatch[1].toUpperCase().replace(/[^A-Z]/g, ''))].sort().join('');
    if (letters && (validKeys.size === 0 || [...letters].every((ch) => validKeys.has(ch)))) {
      return letters;
    }
  }
  // If raw contains only option letters and separators, resolve directly as letters
  if (
    stripped.length > 0 &&
    /^[A-Za-z\s,，、.;；/|+]+$/.test(trimmed) &&
    (validKeys.size === 0 || [...stripped].every((ch) => validKeys.has(ch)))
  ) {
    return [...new Set([...stripped])].sort().join('');
  }

  // Try splitting by separators and matching option texts
  if (options.length > 0) {
    const fuzzyKey = resolveAnswerOptionKey(trimmed, options);
    if (fuzzyKey) return fuzzyKey;

    const parts = trimmed
      .split(/[,，、;；|\n]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 1) {
      const matchedKeys: string[] = [];
      for (const part of parts) {
        const up = part.toUpperCase();
        if (validKeys.has(up)) {
          matchedKeys.push(up);
          continue;
        }
        const opt = options.find((o) => normalizeText(o.text) === normalizeText(part));
        if (opt) matchedKeys.push(opt.key.trim().toUpperCase());
      }
      if (matchedKeys.length === parts.length) {
        return [...new Set(matchedKeys)].sort().join('');
      }
    }
  }

  return null;
}

export interface JudgeInput {
  type: QuestionType;
  answer?: string | null;
  options?: QuestionOption[];
  sharedOptions?: QuestionOption[];
}

export function judgeAnswer(
  question: JudgeInput,
  userAnswer: string,
): { correct: boolean; correctKnown: boolean } {
  const expectedRaw = question.answer?.trim();
  if (!expectedRaw) {
    return { correct: false, correctKnown: false };
  }

  const effectiveOptions =
    question.options && question.options.length > 0
      ? question.options
      : question.sharedOptions ?? [];

  if (question.type === 'JUDGE') {
    const { options: normOpts, answer: normAns } = normalizeJudgeOptions(
      question.type,
      effectiveOptions,
      expectedRaw,
    );
    const expected = judgeLetterFor(normAns) ?? judgeLetterFor(expectedRaw);
    const actual =
      judgeLetterFor(userAnswer) ??
      (normOpts.find((o) => normalizeText(o.text) === normalizeText(userAnswer))?.key.toUpperCase() as
        | 'A'
        | 'B'
        | undefined) ??
      null;
    if (expected && actual) {
      return { correct: expected === actual, correctKnown: true };
    }
  }

  if (question.type === 'SINGLE' || question.type === 'MULTIPLE') {
    const expected = resolveToLetters(expectedRaw, effectiveOptions) ?? expectedRaw.toUpperCase();
    const actual = resolveToLetters(userAnswer, effectiveOptions) ?? userAnswer.trim().toUpperCase();
    if (expected === actual) {
      return { correct: true, correctKnown: true };
    }
    return { correct: false, correctKnown: true };
  }

  // Subjective text comparison hint (FILL / SHORT_ANSWER / TERM)
  const exactMatch = normalizeText(expectedRaw) === normalizeText(userAnswer);
  return { correct: exactMatch, correctKnown: true };
}
