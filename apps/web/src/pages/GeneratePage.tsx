import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Pause, Play, Sparkles } from 'lucide-react';
import type { GenerateScope, ReasoningEffort } from '@tiyan/shared';
import { api, type BankDetailDto, type GenerateJobDto } from '../lib/api';

const SCOPES: Array<{ value: GenerateScope; label: string; desc: string }> = [
  { value: 'MISSING', label: '仅补缺失答案', desc: '跳过已有答案题，避免重复计费' },
  { value: 'MINIMAL', label: '极简省钱生成', desc: '仅补缺失，强制关思考与三省六部，解析≤30字' },
  { value: 'BROKEN', label: '补漏/升级解析', desc: '已有答案但缺解析或仅为极简解析的题目' },
  { value: 'ALL', label: '全部重生成', desc: '覆盖所选章节全部题目（冲突原答案受保护）' },
];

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

  useEffect(() => {
    Promise.all([api.getBankDetail(bankId), api.getGenerateJob(bankId)]).then(([d, j]) => {
      setDetail(d);
      setJob(j);
      if (j) {
        setScope(j.scope);
        setSelectedChapters(j.chapters ?? []);
        setConcurrency(j.concurrency ?? 3);
        setReasoningEffort(j.reasoningEffort ?? 'low');
        setUseThreeMinistries(Boolean(j.useThreeMinistries));
      }
    });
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

  const handleStart = async () => {
    const res = await api.startGenerateJob(bankId, {
      scope,
      chapters: selectedChapters,
      concurrency,
      reasoningEffort,
      useThreeMinistries,
    });
    if (res.job) setJob(res.job);
  };

  if (!detail) return <div className="p-8 text-sm text-[var(--text-faint)]">加载中…</div>;

  const pct = job && job.total > 0 ? Math.round((job.done / job.total) * 100) : 0;
  const totalIn = (job?.cacheHitTokens ?? 0) + (job?.cacheMissTokens ?? 0);
  const hitRate = totalIn > 0 ? Math.round(((job?.cacheHitTokens ?? 0) / totalIn) * 100) : 0;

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
          每批 12 题并发处理，固定系统提示词前缀提升缓存命中，已生成题重跑自动跳过。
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
            <div className="font-bold text-sm">{s.label}</div>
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
              disabled={scope === 'MINIMAL'}
              value={scope === 'MINIMAL' ? 'off' : reasoningEffort}
              onChange={(e) => setReasoningEffort(e.target.value as ReasoningEffort)}
              className="tiyan-input w-full text-sm"
            >
              <option value="off">Off（关闭思考，最快最省）</option>
              <option value="low">Low（推荐，均衡）</option>
              <option value="high">High（深度推演）</option>
              <option value="max">Max（最高推理）</option>
            </select>
          </div>
          <div className="flex items-end pb-1.5">
            <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                disabled={scope === 'MINIMAL'}
                checked={scope === 'MINIMAL' ? false : useThreeMinistries}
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

        <div className="flex gap-3 pt-2">
          {job?.stage === 'RUNNING' ? (
            <button
              type="button"
              onClick={() => void api.pauseGenerateJob(bankId)}
              className="tiyan-btn tiyan-btn-ghost px-5 py-2.5 text-sm"
            >
              <Pause className="h-4 w-4" /> 暂停任务
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStart}
              className="tiyan-btn tiyan-btn-primary px-6 py-2.5 text-sm"
            >
              {job?.stage === 'PAUSED' ? (
                <>
                  <Play className="h-4 w-4" /> 从断点继续生成
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" /> 开始批量生成
                </>
              )}
            </button>
          )}
        </div>
      </section>

      {/* Live Telemetry */}
      {job && (
        <section className="tiyan-card p-5 space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="font-semibold">{job.message || job.stage}</span>
            <span className="font-mono text-xs">{pct}%</span>
          </div>
          <div className="h-2 rounded-full bg-[var(--bg-sunken)] overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{ width: `${pct}%`, backgroundColor: 'var(--accent)' }}
            />
          </div>
          <div className="flex flex-wrap gap-5 text-xs text-[var(--text-soft)]">
            <span>成功 {job.ok}</span>
            <span>失败 {job.fail}</span>
            <span>缓存命中率 {hitRate}%</span>
            <span>
              Token（命中/未命中/输出）：{job.cacheHitTokens} / {job.cacheMissTokens} /{' '}
              {job.outputTokens}
            </span>
          </div>
          {job.errorMessage && (
            <div className="text-xs text-[var(--err)] bg-[var(--err-soft)] px-3 py-2 rounded-lg">
              {job.errorMessage}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
