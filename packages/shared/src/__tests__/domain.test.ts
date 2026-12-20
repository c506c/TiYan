import { describe, expect, it } from 'vitest';
import {
  ShuaBankFileSchema,
  bindAnswerSheet,
  createSampleBankFile,
  estimateDeepSeekCostCny,
  judgeAnswer,
  normalizeOptions,
  parseOfflineText,
  planChunks,
  sampleCaseAtomic,
  shuffleCaseAtomic,
} from '../index.js';

describe('judgeAnswer', () => {
  it('matches single-choice by letter (case-insensitive) and falls back to option text', () => {
    const q = {
      type: 'SINGLE' as const,
      answer: 'B',
      options: [
        { key: 'A', text: '细胞核' },
        { key: 'B', text: '线粒体' },
        { key: 'C', text: '高尔基体' },
      ],
      sharedOptions: [],
    };
    expect(judgeAnswer(q, 'b')).toEqual({ correct: true, correctKnown: true });
    expect(judgeAnswer(q, '线粒体')).toEqual({ correct: true, correctKnown: true });
    expect(judgeAnswer(q, 'A')).toEqual({ correct: false, correctKnown: true });
  });

  it('normalizes judge variants 对/错/√/×/T/F/正确/错误', () => {
    const q = {
      type: 'JUDGE' as const,
      answer: '对',
      options: [],
      sharedOptions: [],
    };
    expect(judgeAnswer(q, 'A')).toEqual({ correct: true, correctKnown: true });
    expect(judgeAnswer(q, '√')).toEqual({ correct: true, correctKnown: true });
    expect(judgeAnswer(q, 'T')).toEqual({ correct: true, correctKnown: true });
    expect(judgeAnswer(q, '正确')).toEqual({ correct: true, correctKnown: true });
    expect(judgeAnswer(q, '×')).toEqual({ correct: false, correctKnown: true });
    expect(judgeAnswer(q, 'F')).toEqual({ correct: false, correctKnown: true });
  });

  it('grades multiple-choice as canonical all-or-nothing', () => {
    const q = {
      type: 'MULTIPLE' as const,
      answer: 'A, B',
      options: [
        { key: 'A', text: '甲' },
        { key: 'B', text: '乙' },
        { key: 'C', text: '丙' },
      ],
      sharedOptions: [],
    };
    expect(judgeAnswer(q, 'BA')).toEqual({ correct: true, correctKnown: true });
    expect(judgeAnswer(q, 'A')).toEqual({ correct: false, correctKnown: true });
    expect(judgeAnswer(q, 'ABC')).toEqual({ correct: false, correctKnown: true });
  });

  it('isolates questions with null or blank reference answer as correctKnown=false', () => {
    const q = {
      type: 'SINGLE' as const,
      answer: '   ',
      options: [{ key: 'A', text: '选项1' }],
      sharedOptions: [],
    };
    expect(judgeAnswer(q, 'A')).toEqual({ correct: false, correctKnown: false });
    expect(judgeAnswer({ ...q, answer: null }, 'A')).toEqual({
      correct: false,
      correctKnown: false,
    });
  });

  it('accepts a leading option letter followed by an explanation (D。因为… / B. 文本)', () => {
    const q = {
      type: 'SINGLE' as const,
      answer: 'D',
      options: [
        { key: 'A', text: '甲' },
        { key: 'B', text: '乙' },
        { key: 'C', text: '丙' },
        { key: 'D', text: '丁' },
      ],
      sharedOptions: [],
    };
    expect(judgeAnswer(q, 'D。因为教材主线').correct).toBe(true);
    expect(judgeAnswer(q, 'D. 因为教材主线').correct).toBe(true);
    expect(judgeAnswer(q, 'B. 1949年').correct).toBe(false);
    // 大量多选题字母 + 解释也应取首 token
    expect(judgeAnswer({ ...q, type: 'MULTIPLE', answer: 'BD' }, 'BD（两项正确）').correct).toBe(true);
  });

  it('grades JUDGE answers stored as A/B or 正确/错误 consistently', () => {
    const q = {
      type: 'JUDGE' as const,
      answer: 'A',
      options: [
        { key: 'A', text: '正确' },
        { key: 'B', text: '错误' },
      ],
      sharedOptions: [],
    };
    expect(judgeAnswer(q, '正确').correct).toBe(true);
    expect(judgeAnswer(q, 'A').correct).toBe(true);
    expect(judgeAnswer(q, '错误').correct).toBe(false);
    expect(judgeAnswer({ ...q, answer: '错误' }, 'B').correct).toBe(true);
  });
});

describe('A3/B atomic shuffle and exam sampling', () => {
  const items = [
    { id: 1, caseGroupId: null },
    { id: 2, caseGroupId: 'case-1' },
    { id: 3, caseGroupId: 'case-1' },
    { id: 4, caseGroupId: 'case-1' },
    { id: 5, caseGroupId: null },
    { id: 6, caseGroupId: 'case-2' },
    { id: 7, caseGroupId: 'case-2' },
    { id: 8, caseGroupId: null },
    { id: 9, caseGroupId: null },
    { id: 10, caseGroupId: null },
  ];

  function seededRng(seed: number) {
    let s = seed;
    return () => {
      s = (s * 1664525 + 1013904223) % 4294967296;
      return s / 4294967296;
    };
  }

  it('keeps sibling case-group questions contiguous in original relative order across 20 seeds', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const shuffled = shuffleCaseAtomic(items, seededRng(seed));
      expect(shuffled).toHaveLength(items.length);
      const c1 = shuffled.map((x, idx) => (x.caseGroupId === 'case-1' ? { id: x.id, idx } : null)).filter(Boolean) as { id: number; idx: number }[];
      expect(c1.map((x) => x.id)).toEqual([2, 3, 4]);
      expect(c1[1].idx).toBe(c1[0].idx + 1);
      expect(c1[2].idx).toBe(c1[1].idx + 1);

      const c2 = shuffled.map((x, idx) => (x.caseGroupId === 'case-2' ? { id: x.id, idx } : null)).filter(Boolean) as { id: number; idx: number }[];
      expect(c2.map((x) => x.id)).toEqual([6, 7]);
      expect(c2[1].idx).toBe(c2[0].idx + 1);
    }
  });

  it('never splits a case group mid-way when sampling a subset', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const sampled = sampleCaseAtomic(items, 4, seededRng(seed));
      expect(sampled.length).toBeGreaterThan(0);
      expect(sampled.length).toBeLessThanOrEqual(4);
      const c1Count = sampled.filter((x) => x.caseGroupId === 'case-1').length;
      const c2Count = sampled.filter((x) => x.caseGroupId === 'case-2').length;
      expect([0, 3]).toContain(c1Count);
      expect([0, 2]).toContain(c2Count);
    }
  });
});

describe('offline parser, answer-sheet binding, option normalization & chunking', () => {
  it('parses chapters, page markers, auto-fills judge options, and binds chapter-end answers', () => {
    const raw = `
[[PG:3]]
第一章 细胞基础
一、单选题
1. 细胞内能量代谢的中心是（）
A. 核糖体
B. 线粒体
C. 溶酶体
D. 中心体
2. 下列属于真核细胞特征的是（）
A. 有核膜包被的细胞核
B. 线粒体参与氧化磷酸化
C. 无任何细胞器
D. 仅有环状DNA

二、判断题
1. 线粒体含有少量环状 DNA。

参考答案
一、单选题
1.B 2.AB
二、判断题
1.√
`;
    const parsed = bindAnswerSheet(parseOfflineText(raw), raw);
    expect(parsed).toHaveLength(3);
    expect(parsed[0].chapter).toBe('第一章 细胞基础');
    expect(parsed[0].sourcePage).toBe(3);
    expect(parsed[0].type).toBe('SINGLE');
    expect(parsed[0].answer).toBe('B');
    expect(parsed[1].type).toBe('MULTIPLE');
    expect(parsed[1].answer).toBe('AB');
    expect(parsed[2].type).toBe('JUDGE');
    expect(parsed[2].options).toEqual([
      { key: 'A', text: '正确' },
      { key: 'B', text: '错误' },
    ]);
    expect(parsed[2].answer).toBe('A');
  });

  it('extracts inline bracketed answers (D)/(ABCD) from stems, masks them, skips standalone page footers, and splits single-space inline options', () => {
    const raw = `
[[PG:1]]
2026 年春季学期《毛泽东思想和中国特色社会主义理论体系概论》期末考试参考题库
一、单选题
1、贯穿于《毛泽东思想和中国特色社会主义理论体系概论》（2023 年版）教材的主
线是（D）
A.马克思列宁主义
B.马克思主义中国化
C.马克思主义
D.马克思主义中国化时代化
1
[[PG:2]]
14、我们坚持（A）理念，尊重台湾现有的社会制度和生活方式。
A.两岸一家亲
B.两岸一家人
2
[[PG:83]]
292、中央红军长征途中，跳出敌人包围圈的行动是（B）。
A.四渡赤水 B.巧渡金沙江 C.强渡大渡河 D.飞夺泸定桥
二、多选题
1、党的监督体系包括（ABCD）。
A.党内监督
B.群众监督
C.舆论监督
D.民主党派和无党派人士监督
83
[[PG:135]]
177、准确把握马克思主义中国化时代化的科学内涵，要做到（BD）与（CD）相统
一。
A.学习与研究马克思主义
B.坚持马克思主义
C.发展马克思主义
D.运用马克思主义
135
`;
    const parsed = parseOfflineText(raw);
    expect(parsed).toHaveLength(5);

    // Q1: preserves （2023 年版）, extracts D, masks （D） -> （ ）, ignores page footer "1"
    expect(parsed[0].type).toBe('SINGLE');
    expect(parsed[0].answer).toBe('D');
    expect(parsed[0].stem).toContain('（2023 年版）');
    expect(parsed[0].stem).not.toContain('（D）');
    expect(parsed[0].options[3].text).toBe('马克思主义中国化时代化');

    // Q14: mid-sentence inline answer （A） extracted and masked
    expect(parsed[1].answer).toBe('A');
    expect(parsed[1].stem).not.toContain('（A）');
    expect(parsed[1].options[1].text).toBe('两岸一家人');

    // Q292: single-space inline options split cleanly into 4 options
    expect(parsed[2].answer).toBe('B');
    expect(parsed[2].options).toHaveLength(4);
    expect(parsed[2].options.map((o) => o.text)).toEqual([
      '四渡赤水',
      '巧渡金沙江',
      '强渡大渡河',
      '飞夺泸定桥',
    ]);

    // Multi Q1: （ABCD） extracted and masked
    expect(parsed[3].type).toBe('MULTIPLE');
    expect(parsed[3].answer).toBe('ABCD');
    expect(parsed[3].stem).not.toContain('（ABCD）');
    expect(parsed[3].options[3].text).toBe('民主党派和无党派人士监督');

    // Multi Q177: dual brackets （BD）与（CD） merged to BCD and masked
    expect(parsed[4].type).toBe('MULTIPLE');
    expect(parsed[4].answer).toBe('BCD');
    expect(parsed[4].stem).not.toContain('（BD）');
    expect(parsed[4].stem).not.toContain('（CD）');
  });

  it('deduplicates repeated option letters and remaps answer cleanly', () => {
    const res = normalizeOptions(
      [
        { key: 'A', text: '甲' },
        { key: 'B', text: '乙' },
        { key: 'B', text: '丙' },
        { key: 'D', text: '丁' },
      ],
      'D',
    );
    expect(res.options.map((o) => o.key)).toEqual(['A', 'B', 'C', 'D']);
    expect(res.options[2].text).toBe('丙');
    expect(res.answer).toBe('D');
  });

  it('splits large texts on question boundaries around 6000 chars', () => {
    const blocks = Array.from({ length: 100 }, (_, i) =>
      `${i + 1}. 这是第 ${i + 1} 道测试题干，包含足够的中文字符用于验证分块边界不会被腰斩。\nA. 选项甲内容说明较长文本示例\nB. 选项乙内容说明较长文本示例\nC. 选项丙内容说明较长文本示例\nD. 选项丁内容说明较长文本示例\n答案：A\n解析：这是详细解析文本，用于测试约 6000 字切分块规划。\n`,
    );
    const full = blocks.join('\n');
    expect(full.length).toBeGreaterThan(12000);
    const chunks = planChunks(full, 6000, 300);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const ch of chunks) {
      expect(ch.text.length).toBeLessThanOrEqual(6600);
      expect(ch.text.trim().length).toBeGreaterThan(0);
    }
  });
});

describe('DeepSeek Beijing peak/off-peak pricing & sample bank', () => {
  it('computes Beijing peak price = 2x off-peak price for deepseek-flash', () => {
    const usage = { cacheHit: 1_000_000, cacheMiss: 1_000_000, output: 1_000_000 };
    // Mon 2026-12-14 10:00 Beijing (+08:00) -> peak
    const peak = estimateDeepSeekCostCny(
      'deepseek-flash',
      usage,
      Date.parse('2026-12-14T10:00:00+08:00'),
    );
    // Sat 2026-12-12 10:00 Beijing (+08:00) -> off-peak
    const weekend = estimateDeepSeekCostCny(
      'deepseek-flash',
      usage,
      Date.parse('2026-12-12T10:00:00+08:00'),
    );
    // Mon 2026-12-14 21:00 Beijing (+08:00) -> off-peak
    const night = estimateDeepSeekCostCny(
      'deepseek-flash',
      usage,
      Date.parse('2026-12-14T21:00:00+08:00'),
    );
    expect(peak.isPeak).toBe(true);
    expect(peak.cny).toBeCloseTo(10.04, 4);
    expect(weekend.isPeak).toBe(false);
    expect(weekend.cny).toBeCloseTo(5.02, 4);
    expect(night.isPeak).toBe(false);
    expect(night.cny).toBeCloseTo(5.02, 4);
  });

  it('validates cold-start sample bank against ShuaBankFileSchema covering all 6 types, A3 case, and LaTeX', () => {
    const bank = ShuaBankFileSchema.parse(createSampleBankFile());
    const types = new Set(bank.questions.map((q) => q.type));
    expect(types).toEqual(
      new Set(['SINGLE', 'MULTIPLE', 'JUDGE', 'FILL', 'SHORT_ANSWER', 'TERM']),
    );
    expect(bank.questions.some((q) => q.subtype === 'A3' && !!q.sharedStem)).toBe(true);
    expect(bank.questions.some((q) => q.stem.includes('$') || (q.analysis ?? '').includes('$'))).toBe(true);
  });

  it('accepts null optional array/boolean fields in ShuaBankFileSchema and scopes A3/B shuffle by bankId', () => {
    const parsed = ShuaBankFileSchema.parse({
      name: '含null字段题库',
      pinned: null,
      archived: null,
      questions: [
        {
          stem: '测试题',
          type: 'SINGLE',
          options: null,
          sharedOptions: null,
          notes: null,
          images: null,
          dissent: null,
          askChat: null,
          aiGenerated: null,
        },
      ],
    });
    expect(parsed.questions[0].options).toEqual([]);
    expect(parsed.questions[0].images).toEqual([]);

    // Two distinct banks both using caseGroupId='case-1' must NOT merge into one 4-item block
    const multiBankItems = [
      { id: 1, bankId: 10, caseGroupId: 'case-1' },
      { id: 2, bankId: 10, caseGroupId: 'case-1' },
      { id: 3, bankId: 20, caseGroupId: 'case-1' },
      { id: 4, bankId: 20, caseGroupId: 'case-1' },
    ];
    const sampled = sampleCaseAtomic(multiBankItems, 2, () => 0.1);
    expect(sampled).toHaveLength(2);
    expect(new Set(sampled.map((x) => x.bankId)).size).toBe(1);
  });
});
