import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Check,
  Copy,
  FileUp,
  Pause,
  Play,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { QuestionDto } from '@tiyan/shared';
import { RichText } from '../components/RichText';
import { api, type ImportJobDto } from '../lib/api';
import { rasterizePdfPages } from '../lib/pdf-rasterizer';

const TYPE_ZH: Record<string, string> = {
  SINGLE: '单选题',
  MULTIPLE: '多选题',
  JUDGE: '判断题',
  FILL: '填空题',
  SHORT_ANSWER: '简答题',
  TERM: '名词解释',
};

const PRESS_STAGES = [
  { key: 'PENDING', label: '1. 原稿摄取' },
  { key: 'OCR_RUNNING', label: '2. 视觉识图' },
  { key: 'RUNNING', label: '3. 预热与并发解析' },
  { key: 'PREVIEW', label: '4. 质检预览' },
  { key: 'COMPLETED', label: '5. 压印入库' },
];

function stageIndex(stage: string): number {
  if (stage === 'PENDING') return 0;
  if (stage === 'OCR_RUNNING') return 1;
  if (stage === 'RUNNING' || stage === 'PAUSED') return 2;
  if (stage === 'PREVIEW') return 3;
  if (stage === 'COMPLETED') return 4;
  return 0;
}

export function ImportPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const navState =
    (location.state as {
      pastedText?: string;
      targetBankId?: number;
      targetBankName?: string;
    } | null) ?? {};

  const [tab, setTab] = useState<'file' | 'paste' | 'archive'>(
    navState.pastedText ? 'paste' : 'file',
  );
  const [bankName, setBankName] = useState(navState.targetBankName ?? '');
  const [targetBankId] = useState<number | null>(navState.targetBankId ?? null);
  const [sourceMode, setSourceMode] = useState<'AI' | 'OFFLINE'>('AI');
  const [extractImages, setExtractImages] = useState(true);
  const [concurrency, setConcurrency] = useState(3);
  const [rawText, setRawText] = useState(navState.pastedText ?? '');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Active & historical jobs
  const [activeJob, setActiveJob] = useState<ImportJobDto | null>(null);
  const [streamTail, setStreamTail] = useState('');
  const [previewQs, setPreviewQs] = useState<Partial<QuestionDto>[]>([]);
  const [recentJobs, setRecentJobs] = useState<ImportJobDto[]>([]);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const loadJobs = () => {
    api.listImportJobs().then(setRecentJobs).catch(() => {});
  };

  useEffect(() => {
    loadJobs();
  }, []);

  // Subscribe to SSE progress whenever an activeJob is running
  useEffect(() => {
    if (!activeJob) return;
    if (activeJob.stage === 'PREVIEW') {
      api
        .getImportPreview(activeJob.id)
        .then((p) => setPreviewQs(p.questions))
        .catch(() => {});
      return;
    }
    if (!['RUNNING', 'OCR_RUNNING', 'PENDING'].includes(activeJob.stage)) return;

    const es = new EventSource(`/api/imports/${activeJob.id}/events`);
    es.addEventListener('progress', (ev) => {
      const next = JSON.parse((ev as MessageEvent).data) as ImportJobDto;
      setActiveJob(next);
      if (next.stage === 'PREVIEW') {
        api
          .getImportPreview(next.id)
          .then((p) => setPreviewQs(p.questions))
          .catch(() => {});
        es.close();
        loadJobs();
      } else if (['COMPLETED', 'FAILED', 'PAUSED'].includes(next.stage)) {
        es.close();
        loadJobs();
      }
    });
    es.addEventListener('stream', (ev) => {
      const d = JSON.parse((ev as MessageEvent).data) as { tail?: string };
      if (d.tail) setStreamTail(d.tail);
    });
    return () => es.close();
  }, [activeJob?.id, activeJob?.stage]);

  const handleCopyPrompt = async () => {
    const { prompt } = await api.getFormatPrompt();
    await navigator.clipboard.writeText(prompt);
    setCopiedPrompt(true);
    setTimeout(() => setCopiedPrompt(false), 2000);
  };

  const handleStartFileImport = async () => {
    if (!selectedFile) return;
    setError(null);
    setBusy(true);
    setStatusMsg('正在摄取文件…');
    try {
      const ext = selectedFile.name.toLowerCase();
      if (tab === 'archive' || ext.endsWith('.json') || ext.endsWith('.qbk') || ext.endsWith('.zip')) {
        const res = await api.importArchiveFile(selectedFile, targetBankId);
        navigate(`/banks/${res.bankId}`);
        return;
      }

      const up = await api.uploadImportFile(selectedFile, {
        bankName: bankName.trim() || selectedFile.name.replace(/\.[^.]+$/, ''),
        sourceMode,
        extractImages,
        targetBankId,
      });

      // If PDF contains scanned pages without text, render them in browser Canvas for Stage-0 Vision OCR
      if (ext.endsWith('.pdf') && up.scannedPages.length > 0) {
        setStatusMsg(
          `检测到 ${up.scannedPages.length} 页扫描页，正在浏览器端渲染页面供视觉模型识图…`,
        );
        let done = 0;
        for await (const { page, blob } of rasterizePdfPages(selectedFile, up.scannedPages)) {
          await api.uploadScannedPage(up.job.id, page, blob);
          done++;
          setStatusMsg(`已上传扫描页 ${done}/${up.scannedPages.length}…`);
        }
      }

      setActiveJob(up.job);
      setStatusMsg(null);
      const started = await api.startImportJob(up.job.id, concurrency);
      if (started.job) setActiveJob(started.job);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      setStatusMsg(null);
    }
  };

  const handleStartPasteImport = async () => {
    if (!rawText.trim()) return;
    setError(null);
    setBusy(true);
    try {
      const job = await api.createPasteImport({
        bankName: bankName.trim() || '粘贴题册',
        rawText,
        sourceMode,
        targetBankId,
      });
      setActiveJob(job);
      const started = await api.startImportJob(job.id, concurrency);
      if (started.job) setActiveJob(started.job);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async () => {
    if (!activeJob) return;
    setBusy(true);
    try {
      const res = await api.commitImportJob(activeJob.id, {
        bankName: bankName.trim() || activeJob.bankName,
        targetBankId,
        questions: previewQs,
      });
      navigate(`/banks/${res.bankId}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const curStageIdx = activeJob ? stageIndex(activeJob.stage) : -1;

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-8 py-6 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-[var(--text-faint)] mb-1">
            Type-Setting Import Press · 题册压印工坊
          </p>
          <h1 className="tiyan-heading text-3xl font-bold">
            {targetBankId ? `向「${navState.targetBankName}」追加题目` : '导入与智能解析题库'}
          </h1>
        </div>
        <button
          type="button"
          onClick={handleCopyPrompt}
          className="tiyan-btn tiyan-btn-ghost px-3.5 py-2 text-xs"
        >
          {copiedPrompt ? <Check className="h-3.5 w-3.5 text-[var(--ok)]" /> : <Copy className="h-3.5 w-3.5" />}
          {copiedPrompt ? '已复制提示词' : '复制 AI 整理题库提示词'}
        </button>
      </div>

      {/* Mode Switcher */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            { id: 'file', label: '文件导入（docx / PDF / md / 图 / json / qbk）' },
            { id: 'paste', label: '粘贴文本解析' },
            { id: 'archive', label: '直接导入 .json / .qbk 题库包' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-2 rounded-[var(--radius-pill)] text-xs sm:text-sm border transition cursor-pointer ${
              tab === t.id
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold'
                : 'border-[var(--line-strong)] bg-[var(--bg-surface)] text-[var(--text-soft)]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Input Form Card */}
      <section className="tiyan-card p-6 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {!targetBankId && (
            <div className="sm:col-span-2">
              <label className="block text-xs text-[var(--text-faint)] mb-1">题册名称</label>
              <input
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder="留空则自动沿用文件名"
                className="tiyan-input w-full text-sm"
              />
            </div>
          )}
          {tab !== 'archive' && (
            <div>
              <label className="block text-xs text-[var(--text-faint)] mb-1">解析引擎</label>
              <select
                value={sourceMode}
                onChange={(e) => setSourceMode(e.target.value as 'AI' | 'OFFLINE')}
                className="tiyan-input w-full text-sm"
              >
                <option value="AI">AI 智能解析（无模型自动离线兜底）</option>
                <option value="OFFLINE">纯离线正则（零费用秒级）</option>
              </select>
            </div>
          )}
        </div>

        {tab === 'file' || tab === 'archive' ? (
          <div className="space-y-3">
            <label
              className="flex flex-col items-center justify-center border-2 border-dashed border-[var(--line-strong)] hover:border-[var(--accent)] rounded-xl p-8 text-center cursor-pointer transition bg-[var(--bg-sunken)]/50"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const f = e.dataTransfer.files?.[0];
                if (f) {
                  setSelectedFile(f);
                  if (!bankName) setBankName(f.name.replace(/\.[^.]+$/, ''));
                }
              }}
            >
              <Upload className="h-8 w-8 text-[var(--accent)] mb-2" />
              <div className="text-sm font-medium">
                {selectedFile ? selectedFile.name : '点击选择或拖拽文件到这里'}
              </div>
              <div className="text-xs text-[var(--text-faint)] mt-1">
                {tab === 'archive'
                  ? '支持双向兼容 ShuaLeGeTi v3 的 .json 与含图 .qbk 压缩包'
                  : '支持 .docx（自动抽图）/ 文字与扫描 .pdf / .md / .txt / 图片 / .json / .qbk'}
              </div>
              <input
                type="file"
                className="hidden"
                accept={
                  tab === 'archive'
                    ? '.json,.qbk,.zip'
                    : '.docx,.pdf,.md,.txt,.json,.qbk,.png,.jpg,.jpeg,.webp'
                }
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    setSelectedFile(f);
                    if (!bankName) setBankName(f.name.replace(/\.[^.]+$/, ''));
                  }
                }}
              />
            </label>

            {tab === 'file' && (
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-soft)]">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={extractImages}
                    onChange={(e) => setExtractImages(e.target.checked)}
                  />
                  同时提取 Word 内嵌配图
                </label>
                <div className="flex items-center gap-2">
                  <span>并发分块数：</span>
                  <select
                    value={concurrency}
                    onChange={(e) => setConcurrency(Number(e.target.value))}
                    className="tiyan-input py-1 text-xs"
                  >
                    {[1, 2, 3, 4, 5, 6].map((n) => (
                      <option key={n} value={n}>
                        {n} 路
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={!selectedFile || busy}
              onClick={handleStartFileImport}
              className="tiyan-btn tiyan-btn-primary px-6 py-2.5 text-sm"
            >
              <FileUp className="h-4 w-4" />
              {busy ? statusMsg ?? '处理中…' : tab === 'archive' ? '一键导入题库包' : '开始压印解析'}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <textarea
              rows={8}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="在此粘贴任意题库文本、Markdown 或带章末答案表的试题（支持 1. 题干 + A. 选项 + 参考答案）…"
              className="tiyan-input w-full text-sm font-mono"
            />
            <button
              type="button"
              disabled={!rawText.trim() || busy}
              onClick={handleStartPasteImport}
              className="tiyan-btn tiyan-btn-primary px-6 py-2.5 text-sm"
            >
              <Sparkles className="h-4 w-4" /> {busy ? '启动中…' : '开始解析粘贴文本'}
            </button>
          </div>
        )}

        {error && (
          <div className="rounded-lg bg-[var(--err-soft)] text-[var(--err)] px-4 py-2.5 text-xs flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" /> {error}
          </div>
        )}
      </section>

      {/* Visual 5-Stage Press Pipeline & Live Telemetry */}
      {activeJob && (
        <section className="tiyan-card p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="tiyan-heading text-lg font-bold">压印流水线 · {activeJob.bankName}</h2>
              <p className="text-xs text-[var(--text-soft)] mt-0.5">
                {activeJob.stage === 'FAILED'
                  ? activeJob.errorMessage || activeJob.message || '导入失败'
                  : activeJob.message || activeJob.stage}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {['RUNNING', 'OCR_RUNNING'].includes(activeJob.stage) && (
                <button
                  type="button"
                  onClick={() => void api.pauseImportJob(activeJob.id)}
                  className="tiyan-btn tiyan-btn-ghost px-3.5 py-1.5 text-xs"
                >
                  <Pause className="h-3.5 w-3.5" /> 暂停（保留断点）
                </button>
              )}
              {['PAUSED', 'FAILED'].includes(activeJob.stage) && (
                <button
                  type="button"
                  onClick={async () => {
                    const r = await api.startImportJob(activeJob.id, concurrency);
                    if (r.job) setActiveJob(r.job);
                  }}
                  className="tiyan-btn tiyan-btn-primary px-3.5 py-1.5 text-xs"
                >
                  <Play className="h-3.5 w-3.5" /> {activeJob.stage === 'FAILED' ? '重试任务' : '从断点继续'}
                </button>
              )}
            </div>
          </div>

          {activeJob.errorMessage && (
            <div className="rounded-lg bg-[var(--err-soft)] text-[var(--err)] px-4 py-2.5 text-xs flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{activeJob.errorMessage}</span>
            </div>
          )}

          {/* 5-Stage Visual Track */}
          <div className="grid grid-cols-5 gap-2">
            {PRESS_STAGES.map((st, idx) => {
              const done = idx < curStageIdx;
              const current = idx === curStageIdx;
              return (
                <div
                  key={st.key}
                  className={`rounded-lg p-2.5 text-center text-xs border transition ${
                    current
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold'
                      : done
                        ? 'border-[var(--ok)] bg-[var(--ok-soft)] text-[var(--ok)]'
                        : 'border-[var(--line)] text-[var(--text-faint)]'
                  }`}
                >
                  {st.label}
                </div>
              );
            })}
          </div>

          {/* Live Token & Chunk Metrics */}
          <div className="flex flex-wrap gap-5 text-xs text-[var(--text-soft)]">
            <span>
              分块进度：<strong>{activeJob.doneUnits}/{activeJob.totalUnits}</strong>
            </span>
            <span>
              已识别题数：<strong>{activeJob.parsedCount}</strong>
            </span>
            {(activeJob.cacheHitTokens > 0 || activeJob.cacheMissTokens > 0) && (
              <span>
                Token（命中/未命中/输出）：{activeJob.cacheHitTokens} / {activeJob.cacheMissTokens} /{' '}
                {activeJob.outputTokens}
              </span>
            )}
          </div>

          {streamTail && ['RUNNING', 'OCR_RUNNING'].includes(activeJob.stage) && (
            <pre className="text-[11px] bg-[var(--bg-sunken)] p-3 rounded-lg max-h-28 overflow-hidden text-[var(--text-soft)] whitespace-pre-wrap">
              {streamTail}
            </pre>
          )}

          {/* Parse Audit Report & Preview Commit */}
          {activeJob.stage === 'PREVIEW' && (
            <div className="space-y-4 pt-3 border-t border-[var(--line)]">
              {activeJob.parseReport && (
                <div className="rounded-xl bg-[var(--bg-sunken)] p-3.5 text-xs space-y-1.5">
                  <div className="font-semibold">
                    质检报告：共 {activeJob.parseReport.totalChunks} 段 · 失败段{' '}
                    {activeJob.parseReport.failedChunks} · 缺答案题{' '}
                    {activeJob.parseReport.missingAnswerCount}
                  </div>
                  {activeJob.parseReport.issues.slice(0, 6).map((iss, i) => (
                    <div key={i} className="text-[var(--text-soft)]">
                      • [{iss.kind === 'chunk_failed' ? '分块失败' : '缺答案'}]{' '}
                      {iss.chapter ? `${iss.chapter} ` : ''}
                      {iss.page ? `P.${iss.page} ` : ''}
                      {iss.summary} {iss.reason ? `(${iss.reason})` : ''}
                    </div>
                  ))}
                </div>
              )}

              <div className="max-h-80 overflow-y-auto space-y-2 pr-1">
                {previewQs.slice(0, 50).map((q, idx) => (
                  <div
                    key={idx}
                    className="p-3 rounded-xl border border-[var(--line)] bg-[var(--bg-surface)] text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between text-[var(--text-faint)]">
                      <span>
                        #{idx + 1} · {TYPE_ZH[q.type ?? 'SINGLE'] ?? q.type}{' '}
                        {q.subtype ? `(${q.subtype}型)` : ''} · {q.chapter || '未分章节'}
                      </span>
                      <span className={q.answer ? 'text-[var(--ok)] font-bold' : 'text-[var(--warn)]'}>
                        答案：{q.answer ?? '缺失'}
                      </span>
                    </div>
                    <div className="text-sm">
                      <RichText content={q.stem} allowDisplay={false} />
                    </div>
                  </div>
                ))}
                {previewQs.length > 50 && (
                  <div className="text-center text-xs text-[var(--text-faint)]">
                    仅预览前 50 题，共 {previewQs.length} 题将全部入库
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  disabled={busy || previewQs.length === 0}
                  onClick={handleCommit}
                  className="tiyan-btn tiyan-btn-primary px-6 py-2.5 text-sm"
                >
                  <Check className="h-4 w-4" /> 确认入库（{previewQs.length} 题）
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Recent Resumable Jobs */}
      {recentJobs.length > 0 && (
        <section className="tiyan-card p-5 space-y-3">
          <h2 className="tiyan-heading text-base font-bold">最近导入任务（支持断点续传与重进预览）</h2>
          <div className="divide-y divide-[var(--line)] text-sm">
            {recentJobs.slice(0, 6).map((j) => (
              <div key={j.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-medium truncate">{j.bankName}</div>
                  <div className="text-xs text-[var(--text-faint)]">
                    {j.stage} · {j.parsedCount} 题 · {j.stage === 'FAILED' ? j.errorMessage || j.message : j.message}
                  </div>
                </div>
                {['PAUSED', 'PREVIEW', 'RUNNING', 'OCR_RUNNING', 'FAILED'].includes(j.stage) && (
                  <button
                    type="button"
                    onClick={() => setActiveJob(j)}
                    className="tiyan-btn tiyan-btn-ghost px-3 py-1.5 text-xs shrink-0"
                  >
                    打开查看
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
