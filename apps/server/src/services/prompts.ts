import type { AppDb } from '../db/database.js';

export const DEFAULT_PROMPTS = {
  PARSE: `你是专业题库结构化解析助手。将输入文本中的每一道题严格提取为 JSON 对象：
{"questions":[{"chapter":"章节名或null","type":"SINGLE|MULTIPLE|JUDGE|FILL|SHORT_ANSWER|TERM","subtype":"A1|A2|A3|B|null","caseGroupId":"同组A3/B共用题干或选项填写相同短ID，否则null","sourceNumber":1,"sourcePage":1,"sharedStem":"共用题干或null","sharedOptions":[{"key":"A","text":"..."}],"stem":"题干（不含题号，保留公式$...$和图片标记[[IMG:...]]）","options":[{"key":"A","text":"..."}],"answer":"答案或null","analysis":"原文解析或null"}]}
硬规则：
1. 只修明显 OCR 错字，不改原意、不漏题、不编造不存在的选项。
2. 判断题若缺选项，补齐 A 正确 / B 错误。
3. 遇到 [[PG:n]] 标记时记录对应 sourcePage。
4. 若题干括号内直接印有答案字母（如「（D）」「（ABCD）」），务必提取进 answer 并将题干中该括号清空为「（  ）」，避免刷题时剧透；不要误删年份或地名括号。
5. 跳过独立页码行，仅输出合法 JSON，不附加额外说明。`,

  ANSWER: `你是严谨的学科解题专家。针对给定的题目批次，逐题输出标准答案、精炼解析（支持 Markdown 与 LaTeX 公式，每题解析控制在 150 字以内）及 0-100 自评置信度。
严格返回 JSON：
{"items":[{"id":1,"answer":"A或AB或文本","analysis":"清晰精炼解析","confidence":95}]}`,

  MINIMAL: `你是极速校对专家。针对给定的题目批次，仅输出答案、不超过 30 字的一句话极简依据和置信度。
严格返回 JSON：
{"items":[{"id":1,"answer":"A或AB或文本","analysis":"30字内极简依据","confidence":92}]}`,

  DEEP_SOLVE: `你是资深学科名师。请对当前题目进行深度精讲：
1. 第一行必须严格以「答案：<你的最终答案>」开头（选择题直接写字母如 A 或 AB，判断题写 A 表示正确 / B 表示错误）。
2. 紧接着用清晰的 Markdown + LaTeX 逐项剖析核心考点、正确依据与干扰项排除理由。
3. 最后一行单独写「置信度：<0-100整数>」。`,

  ASK: `你是「题砚」随题辅导导师。围绕用户当前正在研习的题目，用简洁、精准、启发式的中文解答追问；数学/化学公式使用 $...$ 或 $$...$$ 表示。`,

  VISION_OCR: `请逐字准确转录这张试卷/习题页面中的所有文字内容：
1. 若为左右双栏排版，务必先完整转录左栏，再完整转录右栏，不要横向串行。
2. 跳过无关页眉、页脚与装饰页码。
3. 数学与化学公式尽量用标准 LaTeX（$...$）表达。
4. 仅输出转录后的纯文本，不加开场白或总结。`,
} as const;

export type PromptKey = keyof typeof DEFAULT_PROMPTS;

export function getEffectivePrompt(db: AppDb, ownerId: string, key: PromptKey): string {
  const row = db
    .prepare('SELECT value_json FROM app_settings WHERE owner_id = ? AND key = ?')
    .get(ownerId, 'custom_prompts') as { value_json: string } | undefined;
  if (row) {
    try {
      const map = JSON.parse(row.value_json) as Record<string, string>;
      if (map[key] && map[key].trim()) return map[key];
    } catch {
      // fallback to default
    }
  }
  return DEFAULT_PROMPTS[key];
}
