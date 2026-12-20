import { z } from 'zod';

export const QuestionTypeValues = [
  'SINGLE',
  'MULTIPLE',
  'JUDGE',
  'FILL',
  'SHORT_ANSWER',
  'TERM',
] as const;
export type QuestionType = (typeof QuestionTypeValues)[number];
export const QuestionTypeSchema = z.enum(QuestionTypeValues);

export const StudyModeValues = [
  'SEQUENTIAL',
  'SPEED',
  'RECITE',
  'RANDOM',
  'EXAM',
] as const;
export type StudyMode = (typeof StudyModeValues)[number];
export const StudyModeSchema = z.enum(StudyModeValues);

export const GenerateScopeValues = ['MISSING', 'MINIMAL', 'BROKEN', 'ALL'] as const;
export type GenerateScope = (typeof GenerateScopeValues)[number];
export const GenerateScopeSchema = z.enum(GenerateScopeValues);

export const ReasoningEffortValues = ['off', 'low', 'high', 'max'] as const;
export type ReasoningEffort = (typeof ReasoningEffortValues)[number];
export const ReasoningEffortSchema = z.enum(ReasoningEffortValues);

export const WireApiValues = ['chat_completions', 'responses'] as const;
export type WireApi = (typeof WireApiValues)[number];
export const WireApiSchema = z.enum(WireApiValues);

export const UiStyleValues = [
  'warm_paper',
  'e_ink',
  'swiss_grid',
  'classic_clean',
  'oxford_study',
  'nordic_slate',
] as const;
export type UiStyleId = (typeof UiStyleValues)[number];
export const UiStyleSchema = z.enum(UiStyleValues);

export const QuestionOptionSchema = z.object({
  key: z.string().min(1),
  text: z.string(),
});
export type QuestionOption = z.infer<typeof QuestionOptionSchema>;

export const QuestionNoteSchema = z.object({
  id: z.string().min(1),
  content: z.string(),
  createdAt: z.number(),
});
export type QuestionNote = z.infer<typeof QuestionNoteSchema>;

export const ChatTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  createdAt: z
    .number()
    .nullish()
    .transform((v) => v ?? undefined),
});
export type ChatTurn = z.infer<typeof ChatTurnSchema>;

export const DissentEntrySchema = z.object({
  providerName: z.string(),
  model: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  answer: z.string(),
  reason: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
});
export type DissentEntry = z.infer<typeof DissentEntrySchema>;

export const StudyFilterSchema = z.object({
  bankIds: z.array(z.number().int()).default([]),
  chapters: z.array(z.string()).default([]),
  types: z.array(QuestionTypeSchema).default([]),
  subtypes: z.array(z.string()).default([]),
  status: z
    .enum(['ALL', 'UNDONE', 'WRONG', 'FAVORITE', 'UNKILLED', 'KILLED', 'CONFLICT'])
    .default('ALL'),
  questionIds: z.array(z.number().int()).default([]),
});
export type StudyFilter = z.infer<typeof StudyFilterSchema>;

const nullishBool = (def: boolean) =>
  z
    .boolean()
    .nullish()
    .transform((v) => v ?? def);

const nullishInt = (def: number) =>
  z
    .number()
    .int()
    .nullish()
    .transform((v) => v ?? def);

const nullishArray = <T extends z.ZodTypeAny>(item: T) =>
  z
    .array(item)
    .nullish()
    .transform((v) => v ?? []);

export const ChapterSummarySchema = z.object({
  chapter: z.string(),
  count: z.number().int().nonnegative(),
  types: z
    .record(z.number().int().nonnegative())
    .nullish()
    .transform((v) => v ?? {}),
  subtypes: z
    .record(z.number().int().nonnegative())
    .nullish()
    .transform((v) => v ?? {}),
  pageFrom: z.number().int().nullable().optional(),
  pageTo: z.number().int().nullable().optional(),
});
export type ChapterSummary = z.infer<typeof ChapterSummarySchema>;

export const ShuaQuestionJsonSchema = z.object({
  id: z.number().int().nullable().optional(),
  chapter: z.string().nullable().optional(),
  type: QuestionTypeSchema.nullish().transform((v) => v ?? 'SINGLE'),
  subtype: z.string().nullable().optional(),
  caseGroupId: z.string().nullable().optional(),
  stem: z.string(),
  sharedStem: z.string().nullable().optional(),
  sharedOptions: nullishArray(QuestionOptionSchema),
  options: nullishArray(QuestionOptionSchema),
  answer: z.string().nullable().optional(),
  originalAnswer: z.string().nullable().optional(),
  aiAnswer: z.string().nullable().optional(),
  answerVerified: nullishBool(false),
  analysis: z.string().nullable().optional(),
  previousAnalysis: z.string().nullable().optional(),
  sourcePage: z.number().int().nullable().optional(),
  aiGenerated: nullishBool(false),
  deepSolved: nullishBool(false),
  minimalSolved: nullishBool(false),
  confidence: z
    .union([z.number(), z.string()])
    .nullish()
    .transform((v) => {
      if (v === null || v === undefined || v === '') return null;
      const n = Math.round(Number(v));
      if (!Number.isFinite(n)) return null;
      return Math.max(0, Math.min(100, n));
    }),
  agreement: z.string().nullable().optional(),
  dissent: nullishArray(DissentEntrySchema),
  askChat: nullishArray(ChatTurnSchema),
  notes: nullishArray(QuestionNoteSchema),
  images: nullishArray(z.string()),
});
export type ShuaQuestionJson = z.infer<typeof ShuaQuestionJsonSchema>;

export const ShuaBankFileSchema = z.object({
  version: nullishInt(3),
  bankId: z.number().int().nullable().optional(),
  groupId: z.number().int().nullable().optional(),
  groupName: z.string().nullable().optional(),
  isGroup: nullishBool(false),
  pinned: nullishBool(false),
  archived: nullishBool(false),
  accentColor: z.union([z.string(), z.number()]).nullable().optional(),
  note: z.string().nullable().optional(),
  sortOrder: nullishInt(0),
  name: z
    .string()
    .nullish()
    .transform((v) => (v ?? '').trim()),
  sourceFileName: z.string().nullable().optional(),
  exportedAt: z
    .number()
    .nullish()
    .transform((v) => v ?? Date.now()),
  includeAiGenerated: nullishBool(true),
  chapters: nullishArray(ChapterSummarySchema),
  questions: nullishArray(ShuaQuestionJsonSchema),
});
export type ShuaBankFile = z.infer<typeof ShuaBankFileSchema>;

export interface ParsedQuestion {
  chapter: string | null;
  type: QuestionType;
  sectionType?: QuestionType | null;
  subtype: string | null;
  caseGroupId?: string | null;
  stem: string;
  sourceNumber?: number | null;
  sharedStem: string | null;
  sharedOptions: QuestionOption[];
  options: QuestionOption[];
  answer: string | null;
  analysis: string | null;
  sourcePage: number | null;
  images: string[];
}

export interface TextChunk {
  index: number;
  text: string;
  startPage: number | null;
}

export interface ParseIssue {
  kind: 'missing_answer' | 'chunk_failed' | 'warning';
  chunkIndex?: number;
  page?: number | null;
  chapter?: string | null;
  questionNumber?: number | null;
  summary: string;
  reason?: string;
}

export interface ParseReport {
  totalChunks: number;
  failedChunks: number;
  missingAnswerCount: number;
  issues: ParseIssue[];
}

export interface BankDto {
  id: number;
  name: string;
  sourceFileName: string | null;
  questionCount: number;
  answeredCount?: number;
  answerCoverageCount?: number;
  aiCoverageCount?: number;
  pinned: boolean;
  archived: boolean;
  groupId: number | null;
  isGroup: boolean;
  childIds?: number[];
  accentColor: string | null;
  note: string | null;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface QuestionDto {
  id: number;
  bankId: number;
  orderInBank: number;
  chapter: string | null;
  type: QuestionType;
  subtype: string | null;
  caseGroupId: string | null;
  stem: string;
  sharedStem: string | null;
  sharedOptions: QuestionOption[];
  options: QuestionOption[];
  sourcePage: number | null;
  answer: string | null;
  originalAnswer: string | null;
  aiAnswer: string | null;
  answerVerified: boolean;
  deepSolved: boolean;
  minimalSolved: boolean;
  analysis: string | null;
  /** 覆盖前的上一版解析（重新生成/深度精讲时自动存档，可对比/回退） */
  previousAnalysis?: string | null;
  aiGenerated: boolean;
  confidence: number | null;
  agreement: string | null;
  dissent: DissentEntry[];
  askChat: ChatTurn[];
  notes: QuestionNote[];
  images: string[];
  createdAt: number;
  favorite?: boolean;
  killed?: boolean;
  wrongCount?: number;
  wrongMastered?: boolean;
  wrongFlagged?: boolean;
  rebrushFailed?: boolean;
}
