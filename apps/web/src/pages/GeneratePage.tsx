import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Coins,
  Cpu,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type { GenerateScope, ReasoningEffort } from '@tiyan/shared';
import { api, type BankDetailDto, type GenerateJobDto, type GeneratePreviewDto } from '../lib/api';

const SCOPES: Array<{ value: GenerateScope; label: string; desc: string }> = [
  { value: 'MISSING', label: '仅补缺失答案', desc: '跳过已有答案题，避免重复计费' },
  { value: 'MINIMAL', label: '极简省钱生成', desc: '仅补缺失，强制关思考与三省六部，解析≤30字' },
  { value: 'BROKEN', label: '补漏/升级解析', desc: '已有答案但缺解析或仅为极简解析的题目' },
  { value: 'ALL', label: '全部重生成', desc: '覆盖所选章节全部题目（冲突原答案受保护，旧解析自动存档）' },
];

const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  off: 'Off（关闭思考，最快最省）',
  low: 'Low（推荐，均衡）',
  high: 'High（深度推演）',
  max: 'Max（最高推理）',
};

export function GeneratePage() {
  const { id } = useParams();
  const bankId = Number(id);
  const navigate = useNavigate();

  const [detail, setDetail] = useState<BankDetailDto | null>(null);
  const [job, setJob] = useState<GenerateJobDto | null>(null);
  const [scope, setScope] = useState<GenerateScope>('MISSING');
  const [selectedChapters, setSelectedChapters] = useState<string[]>([]);
  const [concurrency, setConcurrency] = useState(3);
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>('low');
  const [useThreeMinistries, setUseThreeMinistries] = useState(false);

  // Preflight confirmation
  const [preview, setPreview] = useState<GeneratePreviewDto | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [ackChecked, setAckChecked] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  // Failed list detail
  const [failedItems, setFailedItems] = useState<Array<{ id: number; orderInBank: number; stem: string }>>([]);

  const refreshDetail = () =>
    api
      .getBankDetail(bankId)
      .then(setDetail)
      .catch(() => {});

  useEffect(() => {
    Promise.all([api.getBankDetail(bankId), api.getGenerateJob(bankId)])
      .then(([d, j]) => {
        setDetail(d);
        setJob(j);
        if (j) {
          setScope(j.scope);
          setSelectedChapters(j.chapters ?? []);
          setConcurrency(j.concurrency ?? 3);
          setReasoningEffort(j.reasoningEffort ?? 'low');
          setUseThreeMinistries(Boolean(j.useThreeMinistries));
        }
      })
      .catch(() => {});
  }, [bankId]);

  useEffect(() => {
    if (!job || job.stage !== 'RUNNING') return;
    const es = new EventSource(`/api/generate/${bankId}/events`);
    es.addEventListener('progress', (ev) => {
      const next = JSON.parse((ev as MessageEvent).data) as GenerateJobDto;
      setJob(next);
      if (['COMPLETED', 'FAILED', 'PAUSED'].includes(next.stage)) es.close();
    });
    return () => es.close();
  }, [bankId, job?.stage]);

  // When a job settles: refresh live conflict count, and resolve failed IDs to readable items
  useEffect(() => {
    if (!job || !['COMPLETED', 'FAILED', 'PAUSED'].includes(job.stage)) return;
    void refreshDetail();
    const ids = job.failedIds ?? [];
    if (ids.length === 0) {
      setFailedItems([]);
      return;
    }
    let cancelled = false;
    api
      .listQuestions(bankId)
      .then((qs) => {
        if (cancelled) return;
        const byId = new Map(qs.map((q) => [q.id, q]));
        setFailedItems(
          ids.map((qid) => {
            const q = byId.get(qid);
            return {
              id: qid,
              orderInBank: q?.orderInBank ?? 0,
              stem: q?.stem ?? `题目 #${qid}`,
            };
          }),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [job?.stage, job?.updatedAt, bankId]);

  const beginStart = async () => {
    setStartError(null);
    setPreviewLoading(true);
    try {
      const p = await api.previewGenerateJob(bankId, {
        scope,
        chapters: selectedChapters,
        reasoningEffort,
        useThreeMinistries,
      });
      setPreview(p);
      setAckChecked(false);
      setConfirmOpen(true);
    } catch (err) {
      setStartError((err as Error).message || '预检失败，请稍后重试');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleStartClick = async () => {
    if (job?.stage === 'RUNNING') {
      await api.pauseGenerateJob(bankId);
      return;
    }
    if (job?.stage === 'PAUSED') {
      // 断点续跑已由用户事先确认；仅追加少量剩余题调用
      setStarting(true);
      setStartError(null);
      try {
        const res = await api.startGenerateJob(bankId, {
          scope,
          chapters: selectedChapters,
          concurrency,
          reasoningEffort,
          useThreeMinistries,
        });
        if (res.job) setJob(res.job);
      } catch (err) {
        setStartError((err as Error).message);
      } finally {
        setStarting(false);
      }
      return;
    }
    await beginStart();
  };

  const highRisk = Boolean(
    preview &&
      preview.ready &&
      preview.targetCount > 0 &&
      (preview.scope === 'ALL' ||
        preview.effectiveReasoningEffort === 'high' ||
        preview.effectiveReasoningEffort === 'max' ||
        preview.threeMinistriesActive),
  );

  const confirmStart = async () => {
    if (!preview) return;
    if (!preview.ready || preview.targetCount === 0) return;
    if (highRisk && !ackChecked) return;
    setStarting(true);
    setStartError(null);
    try {
      const res = await api.startGenerateJob(bankId, {
        scope,
        chapters: selectedChapters,
        concurrency,
        reasoningEffort,
        useThreeMinistries,
      });
      if (res.job) setJob(res.job);
      setConfirmOpen(false);
    } catch (err) {
      setStartError((err as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const handleRetryFailed = async () => {
    if (!job || !job.failedIds?.length || starting) return;
    const n = job.failedIds.length;
    if (!window.confirm(`将只重跑失败清单中的 ${n} 道题（已完成题不会重复计费），确认继续？`)) return;
    setStarting(true);
    setStartError(null);
    try {
      const res = await api.startGenerateJob(bankId, {
        scope: job.scope,
        chapters: job.chapters ?? [],
        concurrency: job.concurrency ?? concurrency,
        reasoningEffort: job.reasoningEffort ?? reasoningEffort,
        useThreeMinistries: Boolean(job.useThreeMinistries),
        questionIds: job.failedIds,
      });
      if (res.job) setJob(res.job);
    } catch (err) {
      setStartError((err as Error).message);
    } finally {
      setStarting(false);
    }
  };

  if (!detail) return <div className="p-8 text-sm text-[var(--text-faint)]">加载中…</div>;

  const pct = job && job.total > 0 ? Math.round((job.done / job.total) * 100) : 0;
  const totalIn = (job?.cacheHitTokens ?? 0) + (job?.cacheMissTokens ?? 0);
  const hitRate = totalIn > 0 ? Math.round(((job?.cacheHitTokens ?? 0) / totalIn) * 100) : 0;
  const isFinished = job && ['COMPLETED', 'FAILED', 'PAUSED'].includes(job.stage);
  const hasProblems = job && (job.fail > 0 || job.conflictCount > 0);
  const barColor = !isFinished ? 'var(--accent)' : hasProblems ? 'var(--warn)' : 'var(--ok)';
  const minimal = scope === 'MINIMAL';
  const failedCount = job?.failedIds?.length ?? 0;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-8 py-6 space-y-6">
      <button
        type="button"
        onClick={() => navigate(`/banks/${bankId}`)}
        className="inline-flex items-center gap-1.5 text-sm text-[var(--text-soft)] hover:text-[var(--text-ink)]"
      >
        <ArrowLeft className="h-4 w-4" /> 返回「{detail.bank.name}」
      </button>

      <div>
        <h1 className="tiyan-heading text-2xl sm:text-3xl font-bold">AI 批量生成答案与解析</h1>
        <p className="text-xs text-[var(--text-soft)] mt-1">
          每批 4 题处理，单次模型请求最多等待 120 秒；点击开始前会先展示处理题数与参考费用，确认后才会调用模型。
        </p>
      </div>

      {/* Scope Selection */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {SCOPES.map((s) => (
          <button
            key={s.value}
            type="button"
            onClick={() => setScope(s.value)}
            className={`tiyan-card p-4 text-left transition cursor-pointer ${
              scope === s.value ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50' : ''
            }`}
          >
            <div className="font-bold text-sm flex items-center gap-2">
              {s.label}
              {s.value === 'ALL' && (
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--warn-soft)] text-[var(--warn)] font-semibold">
                  覆盖范围大
                </span>
              )}
            </div>
            <div className="text-xs text-[var(--text-soft)] mt-0.5">{s.desc}</div>
          </button>
        ))}
      </div>

      {/* Controls */}
      <section className="tiyan-card p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
          <div>
            <label className="block text-xs text-[var(--text-faint)] mb-1">并发批次数</label>
            <select
              value={concurrency}
              onChange={(e) => setConcurrency(Number(e.target.value))}
              className="tiyan-input w-full text-sm"
            >
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n} 批并发
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-[var(--text-faint)] mb-1">思考强度</label>
            <select
              disabled={minimal}
              value={minimal ? 'off' : reasoningEffort}
              onChange={(e) => setReasoningEffort(e.target.value as ReasoningEffort)}
              className="tiyan-input w-full text-sm"
            >
              {(['off', 'low', 'high', 'max'] as const).map((v) => (
                <option key={v} value={v}>
                  {EFFORT_LABELS[v]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end pb-1.5">
            <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                disabled={minimal}
                checked={minimal ? false : useThreeMinistries}
                onChange={(e) => setUseThreeMinistries(e.target.checked)}
              />
              开启「三省六部」多模型交叉验证
            </label>
          </div>
        </div>

        {detail.chapters.length > 0 && (
          <div>
            <div className="text-xs text-[var(--text-faint)] mb-1.5">章节范围（不选 = 全部）</div>
            <div className="flex flex-wrap gap-1.5">
              {detail.chapters.map((ch) => {
                const active = selectedChapters.includes(ch.chapter);
                return (
                  <button
                    key={ch.chapter}
                    type="button"
                    onClick={() =>
                      setSelectedChapters((prev) =>
                        active ? prev.filter((x) => x !== ch.chapter) : [...prev, ch.chapter],
                      )
                    }
                    className={`px-2.5 py-1 rounded-full text-xs border cursor-pointer ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold'
                        : 'border-[var(--line-strong)] text-[var(--text-soft)]'
                    }`}
                  >
                    {ch.chapter} ({ch.count})
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-2">
          {job?.stage === 'RUNNING' ? (
            <button
              type="button"
              onClick={() => void handleStartClick()}
              className="tiyan-btn tiyan-btn-ghost px-5 py-2.5 text-sm"
            >
              <Pause className="h-4 w-4" /> 暂停任务
            </button>
          ) : (
            <button
              type="button"
              disabled={previewLoading || starting}
              onClick={() => void handleStartClick()}
              className="tiyan-btn tiyan-btn-primary px-6 py-2.5 text-sm"
            >
              {job?.stage === 'PAUSED' ? (
                <>
                  <Play className="h-4 w-4" /> {starting ? '继续中…' : '从断点继续生成'}
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  {previewLoading ? '正在核对题量与费用…' : starting ? '启动中…' : '开始批量生成'}
                </>
              )}
            </button>
          )}
          <span className="text-[11px] text-[var(--text-faint)]">
            点击后先看预检（题数 / Token / 参考费用），确认才会真正发起调用
          </span>
        </div>

        {startError && (
          <div className="rounded-lg bg-[var(--err-soft)] text-[var(--err)] px-3.5 py-2 text-xs">
            {startError}
          </div>
        )}
      </section>

      {/* Live Telemetry */}
      {job && (
        <section className="tiyan-card p-5 space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold">{job.message || job.stage}</span>
            <span className="font-mono text-xs">
              已处理 {job.done}/{job.total}（{pct}%）
            </span>
          </div>
          <div className="h-2 rounded-full bg-[var(--bg-sunken)] overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{ width: `${pct}%`, backgroundColor: barColor }}
            />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="rounded-lg bg-[var(--ok-soft)] px-3 py-2">
              <div className="text-[var(--text-faint)]">成功生成</div>
              <div className="text-base font-bold text-[var(--ok)]">{job.ok}</div>
            </div>
            <div className="rounded-lg bg-[var(--warn-soft)] px-3 py-2">
              <div className="text-[var(--text-faint)]">答案待复核</div>
              <div className="text-base font-bold text-[var(--warn)]">{job.conflictCount}</div>
            </div>
            <div className="rounded-lg bg-[var(--err-soft)] px-3 py-2">
              <div className="text-[var(--text-faint)]">失败</div>
              <div className="text-base font-bold text-[var(--err)]">{failedCount}</div>
            </div>
            <div className="rounded-lg bg-[var(--bg-sunken)] px-3 py-2">
              <div className="text-[var(--text-faint)]">缓存命中率</div>
              <div className="text-base font-bold">{hitRate}%</div>
            </div>
          </div>
          <p className="text-[11px] text-[var(--text-faint)] leading-relaxed">
            进度条仅表示处理进度，不代表成功率。「答案待复核」指 AI 答案与题库原答案不一致——系统已保留原答案，需你人工确认；「失败」为模型超时或返回异常，失败清单已保留，可只重跑失败题。
          </p>

          {detail.conflictCount > 0 ? (
            <button
              type="button"
              onClick={() => navigate(`/banks/${bankId}/review`)}
              className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-xs border-[var(--warn)] text-[var(--warn)] font-semibold"
            >
              <ShieldAlert className="h-3.5 w-3.5" /> 进入冲突复核台（待复核 {detail.conflictCount} 题）→
            </button>
          ) : (
            job.conflictCount > 0 && (
              <div className="text-xs text-[var(--ok)]">历史冲突题已全部复核完毕。</div>
            )
          )}

          {failedCount > 0 && (
            <div className="rounded-xl border border-[var(--err)] bg-[var(--err-soft)]/60 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-[var(--err)] inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" /> 失败清单 · {failedCount} 题
                </div>
                <button
                  type="button"
                  disabled={starting}
                  onClick={() => void handleRetryFailed()}
                  className="tiyan-btn tiyan-btn-primary px-3.5 py-1.5 text-xs"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> 只重跑失败题（{failedCount}）
                </button>
              </div>
              {failedItems.length > 0 && (
                <ul className="space-y-1 text-xs text-[var(--text-soft)]">
                  {failedItems.slice(0, 6).map((it) => (
                    <li key={it.id} className="truncate">
                      <span className="font-mono text-[var(--err)]">#{it.orderInBank}</span>{' '}
                      {it.stem.replace(/[#*`$]/g, '').slice(0, 60)}
                    </li>
                  ))}
                  {failedItems.length > 6 && (
                    <li className="text-[var(--text-faint)]">…以及其余 {failedItems.length - 6} 题</li>
                  )}
                </ul>
              )}
              <p className="text-[11px] text-[var(--text-faint)]">
                重跑只针对失败清单中的题目；已成功的题不会重复计费，也不会覆盖其解析。
              </p>
            </div>
          )}

          <div className="text-[11px] text-[var(--text-faint)]">
            Token（命中/未命中/输出）：{job.cacheHitTokens} / {job.cacheMissTokens} /{' '}
            {job.outputTokens}
          </div>
          {job.errorMessage && (
            <div className="text-xs text-[var(--err)] bg-[var(--err-soft)] px-3 py-2 rounded-lg">
              {job.errorMessage}
            </div>
          )}
        </section>
      )}

      {/* Preflight Confirm Modal */}
      {confirmOpen && preview && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => {
            if (!starting) setConfirmOpen(false);
          }}
        >
          <div
            className="tiyan-card w-full max-w-lg max-h-[88vh] overflow-y-auto p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="批量生成预检确认"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-[11px] uppercase tracking-[0.18em] text-[var(--text-faint)]">
                  Preflight Check · 生成前预检
                </div>
                <h3 className="tiyan-heading text-lg font-bold mt-0.5">
                  {preview.ready ? `确认处理 ${preview.targetCount} 道题？` : '暂时无法开始生成'}
                </h3>
              </div>
              <button
                type="button"
                disabled={starting}
                onClick={() => setConfirmOpen(false)}
                className="p-1 text-[var(--text-faint)] hover:text-[var(--text-ink)]"
                aria-label="关闭预检"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {!preview.ready ? (
              <>
                <div className="rounded-xl bg-[var(--err-soft)] text-[var(--err)] px-3.5 py-3 text-sm space-y-1">
                  <div className="font-semibold inline-flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4" /> {preview.reason || '尚未配置可用的 AI 模型'}
                  </div>
                  <p className="text-xs opacity-90">本次尚未发起任何模型调用，不会产生费用。</p>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmOpen(false)}
                    className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-sm"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/settings#sec-models')}
                    className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm"
                  >
                    去配置模型
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-xl bg-[var(--accent-soft)] px-3 py-2.5">
                    <div className="text-[var(--text-faint)]">本次处理</div>
                    <div className="tiyan-heading text-xl font-bold text-[var(--accent-deep)]">
                      {preview.targetCount} <span className="text-xs font-normal">题</span>
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-sunken)] px-3 py-2.5">
                    <div className="text-[var(--text-faint)]">范围内总题数</div>
                    <div className="tiyan-heading text-xl font-bold">{preview.totalInScope}</div>
                  </div>
                  <div className="rounded-xl bg-[var(--bg-sunken)] px-3 py-2.5">
                    <div className="text-[var(--text-faint)]">将跳过</div>
                    <div className="tiyan-heading text-xl font-bold">{preview.skipCount}</div>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--line)] bg-[var(--bg-surface)] p-3.5 text-xs space-y-1.5">
                  <div className="flex justify-between gap-3">
                    <span className="text-[var(--text-faint)]">范围</span>
                    <span className="text-right font-medium">
                      {SCOPES.find((s) => s.value === preview.scope)?.label}
                      {preview.chapters.length > 0
                        ? ` · ${preview.chapters.length} 个章节`
                        : ' · 全部章节'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[var(--text-faint)]">模型</span>
                    <span className="text-right font-medium inline-flex items-center gap-1">
                      <Cpu className="h-3 w-3 text-[var(--accent)]" />
                      {preview.providerName} · {preview.model}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[var(--text-faint)]">并发 / 思考强度</span>
                    <span className="text-right font-medium">
                      {concurrency} 批并发 · {EFFORT_LABELS[preview.effectiveReasoningEffort]}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[var(--text-faint)]">三省六部</span>
                    <span className="text-right font-medium">
                      {preview.threeMinistriesActive
                        ? `开启 · 另 ${preview.secondaryCount} 个辅模型并行`
                        : useThreeMinistries && !minimal
                          ? preview.secondaryCount === 0
                            ? '仅配置 1 个模型，按单模型运行'
                            : '未开启'
                          : minimal
                            ? '极简模式强制关闭'
                            : '未开启'}
                    </span>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--line)] bg-[var(--bg-sunken)] p-3.5 text-xs space-y-1.5">
                  <div className="font-semibold inline-flex items-center gap-1.5">
                    <Coins className="h-3.5 w-3.5 text-[var(--warn)]" /> 用量与费用估算
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[var(--text-faint)]">预计输入 / 输出 Token</span>
                    <span className="font-mono">
                      ≈ {preview.tokensIn.toLocaleString()} / {preview.tokensOut.toLocaleString()}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[var(--text-faint)]">参考费用</span>
                    <span className="font-semibold text-[var(--accent-deep)]">
                      {preview.estimatedCny != null
                        ? `约 ¥${preview.estimatedCny.toFixed(2)}`
                        : '未配置单价，无法估算金额'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-faint)] leading-relaxed pt-1">
                    {preview.estimatedCny != null
                      ? `按${preview.priceBasis === 'custom' ? '你在设置中填写的自定义单价' : 'DeepSeek 官方参考峰谷价'}与题面字符数粗算，已假设约 35% 输入命中缓存；实际以服务商账单为准。`
                      : '当前模型未填写自定义单价且非 DeepSeek 官方端点，系统不猜测价格；Token 估算仍可供参考。'}
                  </p>
                </div>

                {preview.targetCount === 0 ? (
                  <div className="rounded-xl bg-[var(--ok-soft)] text-[var(--ok)] px-3.5 py-2.5 text-xs">
                    当前范围内没有需要处理的题目（可能已全部生成），不会发起模型调用。
                    {preview.byScope.MISSING > 0 && preview.scope !== 'MISSING' && (
                      <span className="block mt-1">
                        另有 {preview.byScope.MISSING} 题缺失答案，可切换到「仅补缺失答案」。
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="space-y-1.5 text-xs text-[var(--text-soft)]">
                    {preview.scope === 'ALL' && (
                      <p className="flex gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warn)] mt-0.5" />
                        将重新生成所选范围全部题目的答案与解析；原答案冲突时仍受保护不覆写，旧解析会存档为「上一版解析」。
                      </p>
                    )}
                    {preview.effectiveReasoningEffort === 'high' ||
                    preview.effectiveReasoningEffort === 'max' ? (
                      <p className="flex gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warn)] mt-0.5" />
                        高思考强度会显著增加输出 Token 与总耗时，费用可能明显高于估算。
                      </p>
                    ) : null}
                    {preview.threeMinistriesActive && (
                      <p className="flex gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warn)] mt-0.5" />
                        三省六部会为每批题目并行调用全部 {preview.secondaryCount + 1} 个模型，费用约按模型数倍增。
                      </p>
                    )}
                    {preview.targetCount > 100 && (
                      <p className="flex gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warn)] mt-0.5" />
                        本次题量较大（{preview.targetCount} 题），任务中可随时暂停，已完成题不会重复计费。
                      </p>
                    )}
                    <p>生成过程中可随时暂停；已成功的题会记录断点，继续时自动跳过。</p>
                  </div>
                )}

                {highRisk && preview.targetCount > 0 && (
                  <label className="flex items-start gap-2 rounded-xl border border-[var(--warn)] bg-[var(--warn-soft)] p-3 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ackChecked}
                      onChange={(e) => setAckChecked(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      我已知晓：本次将按实际 Token 计费
                      {preview.estimatedCny != null ? `（参考 ¥${preview.estimatedCny.toFixed(2)}）` : ''}
                      ，并覆盖所选范围的解析（原答案冲突受保护，旧解析存档）。
                    </span>
                  </label>
                )}

                {startError && (
                  <div className="rounded-lg bg-[var(--err-soft)] text-[var(--err)] px-3 py-2 text-xs">
                    {startError}
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={starting}
                    onClick={() => setConfirmOpen(false)}
                    className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-sm"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={
                      starting || preview.targetCount === 0 || (highRisk && !ackChecked)
                    }
                    onClick={() => void confirmStart()}
                    className="tiyan-btn tiyan-btn-primary px-5 py-2 text-sm"
                  >
                    <Sparkles className="h-4 w-4" />
                    {starting
                      ? '正在启动…'
                      : preview.targetCount > 0
                        ? `确认开始生成（${preview.targetCount} 题）`
                        : '无需生成'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
