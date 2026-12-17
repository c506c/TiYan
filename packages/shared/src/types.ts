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
  createdAt: z.number().optional(),
});
export type ChatTurn = z.infer<typeof ChatTurnSchema>;

export const DissentEntrySchema = z.object({
  providerName: z.string(),
  model: z.string().optional(),
  answer: z.string(),
  reason: z.string().optional(),
});
export type DissentEntry = z.infer<typeof DissentEntrySchema>;

export const StudyFilterSchema = z.object({
  bankIds: z.array(z.number().int()).default([]),
  chapters: z.array(z.string()).default([]),
  types: z.array(QuestionTypeSchema).default([]),
  subtypes: z.array(z.string()).default([]),
  status: z
    .enum(['ALL', 'UNDONE', 'WRONG', 'FAVORITE', 'UNKILLED', 'KILLED'])
    .default('ALL'),
  questionIds: z.array(z.number().int()).default([]),
});
export type StudyFilter = z.infer<typeof StudyFilterSchema>;

export const ChapterSummarySchema = z.object({
  chapter: z.string(),
  count: z.number().int().nonnegative(),
  types: z.record(z.number().int().nonnegative()).default({}),
  subtypes: z.record(z.number().int().nonnegative()).default({}),
  pageFrom: z.number().int().nullable().optional(),
  pageTo: z.number().int().nullable().optional(),
});
export type ChapterSummary = z.infer<typeof ChapterSummarySchema>;

export const ShuaQuestionJsonSchema = z.object({
  id: z.number().int().nullable().optional(),
  chapter: z.string().nullable().optional(),
  type: QuestionTypeSchema.default('SINGLE'),
  subtype: z.string().nullable().optional(),
  caseGroupId: z.string().nullable().optional(),
  stem: z.string(),
  sharedStem: z.string().nullable().optional(),
  sharedOptions: z.array(QuestionOptionSchema).default([]),
  options: z.array(QuestionOptionSchema).default([]),
  answer: z.string().nullable().optional(),
  originalAnswer: z.string().nullable().optional(),
  aiAnswer: z.string().nullable().optional(),
  answerVerified: z.boolean().default(false),
  analysis: z.string().nullable().optional(),
  sourcePage: z.number().int().nullable().optional(),
  aiGenerated: z.boolean().default(false),
  deepSolved: z.boolean().default(false),
  minimalSolved: z.boolean().default(false),
  confidence: z.number().int().min(0).max(100).nullable().optional(),
  agreement: z.string().nullable().optional(),
  dissent: z.array(DissentEntrySchema).default([]),
  askChat: z.array(ChatTurnSchema).default([]),
  notes: z.array(QuestionNoteSchema).default([]),
  images: z.array(z.string()).default([]),
});
export type ShuaQuestionJson = z.infer<typeof ShuaQuestionJsonSchema>;

export const ShuaBankFileSchema = z.object({
  version: z.number().int().default(3),
  bankId: z.number().int().nullable().optional(),
  groupId: z.number().int().nullable().optional(),
  groupName: z.string().nullable().optional(),
  isGroup: z.boolean().default(false),
  pinned: z.boolean().default(false),
  archived: z.boolean().default(false),
  accentColor: z.union([z.string(), z.number()]).nullable().optional(),
  note: z.string().nullable().optional(),
  sortOrder: z.number().int().default(0),
  name: z.string().min(1),
  sourceFileName: z.string().nullable().optional(),
  exportedAt: z.number().default(() => Date.now()),
  includeAiGenerated: z.boolean().default(true),
  chapters: z.array(ChapterSummarySchema).default([]),
  questions: z.array(ShuaQuestionJsonSchema).default([]),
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
