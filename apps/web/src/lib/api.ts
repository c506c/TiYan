import type {
  BankDto,
  ChapterSummary,
  GenerateScope,
  QuestionDto,
  QuestionNote,
  ReasoningEffort,
  StudyFilter,
  StudyMode,
  UiStyleId,
  WireApi,
} from '@tiyan/shared';
import type { ColorMode } from '../theme/themes';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export async function streamSse(
  url: string,
  init: RequestInit,
  onEvent: (event: string, data: unknown) => void,
): Promise<void> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const d = (await res.json()) as { error?: string };
      if (d.error) msg = d.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      currentEvent = 'message';
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) currentEvent = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length > 0) {
        const raw = dataLines.join('\n');
        try {
          onEvent(currentEvent, JSON.parse(raw));
        } catch {
          onEvent(currentEvent, raw);
        }
      }
    }
  }
}

export interface BankDetailDto {
  bank: BankDto;
  childBanks: BankDto[];
  chapters: ChapterSummary[];
  types: Record<string, number>;
  subtypes: Record<string, number>;
  answerCoverageCount: number;
  aiCoverageCount: number;
  killedCount: number;
  wrongCount: number;
  favoriteCount: number;
  conflictCount: number;
}

export interface SettingsDto {
  uiStyle: UiStyleId;
  darkMode: ColorMode;
  speedSeconds: number;
  defaultConcurrency: number;
  defaultReasoningEffort: ReasoningEffort;
  useThreeMinistries: boolean;
  reducedMotion: boolean;
  customPrompts: Record<string, string>;
  defaultPrompts: Record<string, string>;
  onboardingDismissed: boolean;
  shortcutHintSeen: boolean;
}

export interface MaskedProviderDto {
  id: number;
  name: string;
  baseUrl: string;
  apiKeyMasked: string;
  model: string;
  wireApi: WireApi;
  enabled: boolean;
  isPrimary: boolean;
  supportsVision: boolean;
  temperature: number | null;
  requestParamsJson: string | null;
  createdAt: number;
  priceHitPerM: number | null;
  priceMissPerM: number | null;
  priceOutPerM: number | null;
}

export interface StudySessionDto {
  roundId: string;
  mode: StudyMode;
  currentIndex: number;
  questions: QuestionDto[];
  roundAnswers: Record<number, { userAnswer: string; correct: boolean | null; assisted?: boolean }>;
}

export interface ExamReportDto {
  id: string;
  bankId: number;
  bankName: string;
  status: string;
  totalCount: number;
  gradedCount: number;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
  score: number;
  accuracy: number;
  durationMs: number;
  createdAt: number;
  submittedAt: number | null;
  chapters: Array<{ chapter: string; total: number; graded: number; correct: number; accuracy: number }>;
  slowWrongIds: number[];
  items: Array<{
    question: QuestionDto;
    userAnswer: string;
    durationMs: number;
    correct: boolean;
    correctKnown: boolean;
    selfRated: boolean;
    unanswered: boolean;
    needsSelfGrade: boolean;
  }>;
}

export interface StatsOverviewDto {
  todayKey: string;
  todayAttempts: number;
  totalAttempts: number;
  todayDurationMs: number;
  totalDurationMs: number;
  overallAccuracy: number;
  heatmap: Array<{
    dayKey: string;
    attempts: number;
    correct: number;
    wrong: number;
    accuracy: number;
    durationMs: number;
  }>;
  bankStats: Array<{
    bankId: number;
    bankName: string;
    questionCount: number;
    attempts: number;
    uniqueDone: number;
    accuracy: number;
    avgDurationMs: number;
  }>;
}

export interface ImportJobDto {
  id: string;
  bankName: string;
  sourceName: string | null;
  targetBankId: number | null;
  stage: string;
  sourceMode: string;
  extractImages: boolean;
  ocrTotal: number;
  ocrDone: number;
  totalUnits: number;
  doneUnits: number;
  parsedCount: number;
  parseReport: {
    totalChunks: number;
    failedChunks: number;
    missingAnswerCount: number;
    issues: Array<{
      kind: string;
      chunkIndex?: number;
      page?: number | null;
      chapter?: string | null;
      questionNumber?: number | null;
      summary: string;
      reason?: string;
    }>;
  } | null;
  streamTail: string | null;
  cacheHitTokens: number;
  cacheMissTokens: number;
  outputTokens: number;
  message: string | null;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface GenerateJobDto {
  bankId: number;
  stage: string;
  scope: GenerateScope;
  chapters: string[];
  concurrency: number;
  reasoningEffort: ReasoningEffort;
  useThreeMinistries: boolean;
  total: number;
  done: number;
  ok: number;
  fail: number;
  conflictCount: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  outputTokens: number;
  message: string | null;
  errorMessage: string | null;
  updatedAt: number;
  failedIds: number[];
}

export interface GeneratePreviewDto {
  ready: boolean;
  reason?: string;
  scope: GenerateScope;
  chapters: string[];
  targetCount: number;
  skipCount: number;
  totalInScope: number;
  totalInBank: number;
  byScope: { MISSING: number; MINIMAL: number; BROKEN: number; ALL: number };
  providerName: string | null;
  model: string | null;
  secondaryCount: number;
  threeMinistriesActive: boolean;
  effectiveReasoningEffort: ReasoningEffort;
  tokensIn: number;
  tokensOut: number;
  estimatedCny: number | null;
  priceBasis: 'custom' | 'deepseek_estimate' | 'none';
}

export const api = {
  // Banks & Groups
  listBanks: () => request<BankDto[]>('/api/banks'),
  getBankDetail: (id: number) => request<BankDetailDto>(`/api/banks/${id}`),
  seedSampleBank: () => request<BankDto>('/api/banks/seed-sample', { method: 'POST' }),
  createBank: (body: { name: string; accentColor?: string; note?: string }) =>
    request<BankDto>('/api/banks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateBank: (id: number, patch: Partial<BankDto>) =>
    request<BankDto>(`/api/banks/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  deleteBank: (id: number) => request<{ ok: boolean }>(`/api/banks/${id}`, { method: 'DELETE' }),
  createGroup: (body: { name: string; note?: string; accentColor?: string; childIds: number[] }) =>
    request<BankDto>('/api/banks/groups', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateGroup: (id: number, body: { name?: string; note?: string; accentColor?: string; childIds?: number[] }) =>
    request<BankDto>(`/api/banks/groups/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  splitGroup: (id: number) =>
    request<{ ok: boolean }>(`/api/banks/groups/${id}/split`, { method: 'DELETE' }),

  // Questions & Images
  listQuestions: (bankId: number) => request<QuestionDto[]>(`/api/banks/${bankId}/questions`),
  getQuestion: (id: number) => request<QuestionDto>(`/api/questions/${id}`),
  createQuestion: (bankId: number, body: Partial<QuestionDto>) =>
    request<QuestionDto>(`/api/banks/${bankId}/questions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateQuestion: (id: number, body: Partial<QuestionDto> & { syncCaseGroup?: boolean }) =>
    request<QuestionDto>(`/api/questions/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteQuestion: (id: number) => request<{ ok: boolean }>(`/api/questions/${id}`, { method: 'DELETE' }),
  updateNotes: (id: number, notes: QuestionNote[]) =>
    request<QuestionDto>(`/api/questions/${id}/notes`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ notes }),
    }),
  batchChapter: (bankId: number, body: { chapter: string; by: 'page' | 'order'; from: number; to: number }) =>
    request<{ updated: number }>(`/api/banks/${bankId}/batch-chapter`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  uploadImage: async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ filename: string; url: string }>('/api/images', { method: 'POST', body: form });
  },
  search: (q: string, limit = 60) =>
    request<(QuestionDto & { bankName: string; matchFields: string[]; matchSnippet: string | null })[]>(
      `/api/search?q=${encodeURIComponent(q)}&limit=${limit}`,
    ),

  // Study
  getLatestProgress: () =>
    request<{
      bankId: number;
      bankName: string;
      mode: StudyMode;
      currentIndex: number;
      total: number;
      filter: StudyFilter;
      updatedAt: number;
    } | null>('/api/study/latest'),
  startStudySession: (body: {
    bankId: number;
    mode: StudyMode;
    filter?: Partial<StudyFilter>;
    reset?: boolean;
  }) =>
    request<StudySessionDto>('/api/study/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateStudyCursor: (body: {
    bankId: number;
    mode: StudyMode;
    filter?: Partial<StudyFilter>;
    currentIndex: number;
  }) =>
    request<{ ok: boolean }>('/api/study/cursor', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  submitAnswer: (body: {
    questionId: number;
    mode: StudyMode;
    userAnswer: string;
    selfRated?: boolean;
    selfCorrect?: boolean;
    runId?: string | null;
    durationMs?: number;
    isRebrush?: boolean;
    deferMastered?: boolean;
    assisted?: boolean;
  }) =>
    request<{
      correct: boolean;
      correctKnown: boolean;
      selfRated: boolean;
      assisted?: boolean;
      attemptId: number;
    }>('/api/study/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    ),
  toggleFavorite: (questionId: number) =>
    request<{ favorite: boolean }>(`/api/study/questions/${questionId}/favorite`, { method: 'POST' }),
  toggleKill: (questionId: number) =>
    request<{ killed: boolean }>(`/api/study/questions/${questionId}/kill`, { method: 'POST' }),

  // Wrongbook
  getBankConflicts: (bankId: number) =>
    request<{ questions: QuestionDto[] }>(`/api/banks/${bankId}/conflicts`),
  getWrongbook: (tab: 'unmastered' | 'mastered' | 'flagged' | 'favorites' | 'killed') =>
    request<{
      counts: Record<'unmastered' | 'mastered' | 'flagged' | 'favorites' | 'killed', number>;
      items: (QuestionDto & { bankName: string })[];
    }>(`/api/wrongbook?tab=${tab}`),
  updateWrongRecord: (questionId: number, patch: { mastered?: boolean; flagged?: boolean; remove?: boolean }) =>
    request<{ ok: boolean }>(`/api/wrongbook/${questionId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }),

  // Exams
  createExam: (body: { bankId: number; filter?: Partial<StudyFilter>; count?: number }) =>
    request<{ id: string; bankId: number; bankName: string; questions: QuestionDto[]; createdAt: number }>(
      '/api/exams',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    ),
  getExam: (runId: string) =>
    request<{
      id: string;
      bankId: number;
      bankName: string;
      status: string;
      durationMs: number;
      currentIndex: number;
      questions: QuestionDto[];
      answers: Record<string, { userAnswer?: string; durationMs?: number }>;
    }>(`/api/exams/${runId}`),
  saveExamDraft: (
    runId: string,
    body: {
      durationMs: number;
      currentIndex?: number;
      answers: Record<string, { userAnswer: string; durationMs?: number }>;
    },
  ) =>
    request<{ ok: boolean; updatedAt: number }>(`/api/exams/${runId}/draft`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  listExams: () =>
    request<
      Array<{
        id: string;
        bankId: number;
        bankName: string;
        status: string;
        totalCount: number;
        gradedCount: number;
        correctCount: number;
        answeredCount: number;
        currentIndex: number;
        score: number;
        durationMs: number;
        createdAt: number;
        submittedAt: number | null;
      }>
    >('/api/exams'),
  submitExam: (
    runId: string,
    body: { durationMs: number; answers: Record<string, { userAnswer: string; durationMs?: number }> },
  ) =>
    request<ExamReportDto>(`/api/exams/${runId}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  selfGradeExamItem: (runId: string, body: { questionId: number; correct: boolean }) =>
    request<ExamReportDto>(`/api/exams/${runId}/self-grade`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  getExamReport: (runId: string) => request<ExamReportDto>(`/api/exams/${runId}/report`),

  // Stats
  recordHeartbeat: (dayKey: string, deltaMs: number) =>
    request<{ ok: boolean }>('/api/stats/heartbeat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dayKey, deltaMs }),
    }),
  getStatsOverview: (weeks: 8 | 16 | 32 = 16) =>
    request<StatsOverviewDto>(`/api/stats/overview?weeks=${weeks}`),
  getDayWrongIds: (dayKey: string) =>
    request<{ questionIds: number[] }>(`/api/stats/day/${dayKey}/wrong-ids`),

  // Imports
  getFormatPrompt: () => request<{ prompt: string }>('/api/imports/format-prompt'),
  listImportJobs: () => request<ImportJobDto[]>('/api/imports'),
  createPasteImport: (body: {
    bankName: string;
    rawText: string;
    sourceMode: 'AI' | 'OFFLINE';
    targetBankId?: number | null;
  }) =>
    request<ImportJobDto>('/api/imports/paste', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  importArchiveFile: async (file: File, targetBankId?: number | null) => {
    const form = new FormData();
    form.append('file', file);
    if (targetBankId) form.append('targetBankId', String(targetBankId));
    return request<{ bankId: number; addedCount: number }>('/api/imports/archive', {
      method: 'POST',
      body: form,
    });
  },
  uploadImportFile: async (
    file: File,
    opts: { bankName: string; sourceMode: 'AI' | 'OFFLINE'; extractImages: boolean; targetBankId?: number | null },
  ) => {
    const form = new FormData();
    form.append('file', file);
    form.append('bankName', opts.bankName);
    form.append('sourceMode', opts.sourceMode);
    form.append('extractImages', String(opts.extractImages));
    if (opts.targetBankId) form.append('targetBankId', String(opts.targetBankId));
    return request<{ job: ImportJobDto; pageCount?: number; scannedPages: number[] }>(
      '/api/imports/upload',
      { method: 'POST', body: form },
    );
  },
  uploadScannedPage: async (jobId: string, page: number, blob: Blob) => {
    const form = new FormData();
    form.append('file', blob, `page_${page}.jpg`);
    form.append('page', String(page));
    return request<{ ocrTotal: number }>(`/api/imports/${jobId}/pages`, {
      method: 'POST',
      body: form,
    });
  },
  startImportJob: (jobId: string, concurrency = 3) =>
    request<{ ok: boolean; job: ImportJobDto }>(`/api/imports/${jobId}/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ concurrency }),
    }),
  pauseImportJob: (jobId: string) =>
    request<{ ok: boolean }>(`/api/imports/${jobId}/pause`, { method: 'POST' }),
  getImportPreview: (jobId: string) =>
    request<{ job: ImportJobDto; questions: Partial<QuestionDto>[] }>(`/api/imports/${jobId}/preview`),
  commitImportJob: (
    jobId: string,
    body: { bankName?: string; targetBankId?: number | null; questions?: Partial<QuestionDto>[] },
  ) =>
    request<{ bankId: number; addedCount: number }>(`/api/imports/${jobId}/commit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),

  // Providers & AI
  listProviders: () => request<MaskedProviderDto[]>('/api/providers'),
  createProvider: (body: {
    name: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    wireApi?: WireApi;
    enabled?: boolean;
    isPrimary?: boolean;
    supportsVision?: boolean;
    temperature?: number | null;
    requestParamsJson?: string | null;
  }) =>
    request<MaskedProviderDto>('/api/providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateProvider: (id: number, body: Record<string, unknown>) =>
    request<MaskedProviderDto>(`/api/providers/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteProvider: (id: number) => request<{ ok: boolean }>(`/api/providers/${id}`, { method: 'DELETE' }),
  testProvider: (id: number) =>
    request<{ ok: boolean; latencyMs?: number; replyPreview?: string; error?: string }>(
      `/api/providers/${id}/test`,
      { method: 'POST' },
    ),
  listProviderModels: (id: number) =>
    request<{ ok: boolean; models?: string[]; error?: string }>(`/api/providers/${id}/models`),
  fetchModelsPreview: (baseUrl: string, apiKey: string) =>
    request<{ ok: boolean; models?: string[]; error?: string }>('/api/providers/fetch-models', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl, apiKey }),
    }),
  getProviderBalance: (id: number) =>
    request<{ available: boolean; currency?: string; totalBalance?: string; message?: string }>(
      `/api/providers/${id}/balance`,
    ),
  resolveConflict: (questionId: number, choice: 'original' | 'ai') =>
    request<QuestionDto>(`/api/ai/conflict/${questionId}/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ choice }),
    }),
  clearAskChat: (questionId: number) =>
    request<{ ok: boolean }>(`/api/ai/ask/${questionId}`, { method: 'DELETE' }),
  getAiUsage: (days: 7 | 30 = 7) =>
    request<{
      days: number;
      calls: number;
      totalCacheHit: number;
      totalCacheMiss: number;
      totalOutput: number;
      cacheHitRate: number;
      estimatedCny: number | null;
      costBasis: 'custom' | 'deepseek_estimate' | 'mixed' | 'none';
      pricedCalls: number;
      unpricedModels: string[];
      byDay: Array<{
        day: string;
        cacheHit: number;
        cacheMiss: number;
        output: number;
        estimatedCny: number;
        calls: number;
      }>;
    }>(`/api/ai/usage?days=${days}`),

  // Batch Generate
  getGenerateJob: (bankId: number) => request<GenerateJobDto | null>(`/api/generate/${bankId}`),
  previewGenerateJob: (
    bankId: number,
    body: {
      scope: GenerateScope;
      chapters: string[];
      reasoningEffort: ReasoningEffort;
      useThreeMinistries: boolean;
    },
  ) =>
    request<GeneratePreviewDto>(`/api/generate/${bankId}/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  startGenerateJob: (
    bankId: number,
    body: {
      scope: GenerateScope;
      chapters: string[];
      concurrency: number;
      reasoningEffort: ReasoningEffort;
      useThreeMinistries: boolean;
      questionIds?: number[];
    },
  ) =>
    request<{ ok: boolean; job: GenerateJobDto }>(`/api/generate/${bankId}/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  pauseGenerateJob: (bankId: number) =>
    request<{ ok: boolean }>(`/api/generate/${bankId}/pause`, { method: 'POST' }),

  // Settings & Backup
  getSettings: () => request<SettingsDto>('/api/settings'),
  updateSettings: (patch: Partial<SettingsDto>) =>
    request<SettingsDto>('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  restoreBackup: async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ ok: boolean; summary: { banks: number; questions: number; images: number } }>(
      '/api/backup/restore',
      { method: 'POST', body: form },
    );
  },
};
