import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Edit3,
  RefreshCw,
  ShieldAlert,
  SkipForward,
  Sparkles,
} from 'lucide-react';
import { normalizeText, resolveToLetters, type QuestionDto } from '@tiyan/shared';
import { ImageLightbox } from '../components/ImageLightbox';
import { RichText } from '../components/RichText';
import { api } from '../lib/api';

const TYPE_ZH: Record<string, string> = {
  SINGLE: '单选题',
  MULTIPLE: '多选题',
  JUDGE: '判断题',
  FILL: '填空题',
  SHORT_ANSWER: '简答题',
  TERM: '名词解释',
};
const OBJECTIVE_TYPES = ['SINGLE', 'MULTIPLE', 'JUDGE'];

function optionKeys(raw: string | null | undefined, options: { key: string; text: string }[]): string[] {
  if (!raw?.trim() || options.length === 0) return [];
  const resolved = resolveToLetters(raw, options);
  return resolved ? [...resolved] : [];
}

function duplicateGroups(options: { key: string; text: string }[]) {
  const map = new Map<string, { keys: string[]; text: string }>();
  for (const o of options) {
    const k = normalizeText(o.text);
    if (!k) continue;
    const g = map.get(k) ?? { keys: [], text: o.text };
    g.keys.push(o.key);
    map.set(k, g);
  }
  return [...map.values()].filter((g) => g.keys.length > 1);
}

export function ConflictReviewPage() {
  const { id } = useParams();
  const bankId = Number(id);
  const navigate = useNavigate();

  const [bankName, setBankName] = useState('');
  const [questions, setQuestions] = useState<QuestionDto[]>([]);
  const [initialTotal, setInitialTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [resolving, setResolving] = useState(false);
  const [stats, setStats] = useState({ ai: 0, original: 0 });
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setStats({ ai: 0, original: 0 });
    setIndex(0);
    try {
      const [res, detail] = await Promise.all([
        api.getBankConflicts(bankId),
        api.getBankDetail(bankId).catch(() => null),
      ]);
      setQuestions(res.questions);
      setInitialTotal(res.questions.length);
      setBankName(detail?.bank.name ?? `题库 #${bankId}`);
    } catch (err) {
      setError((err as Error).message || '加载冲突题失败');
    } finally {
      setLoading(false);
    }
  }, [bankId]);

  useEffect(() => {
    void load();
  }, [load]);

  const current = questions[index] ?? questions[0] ?? null;

  const effectiveOptions = useMemo(
    () => (current ? (current.options.length > 0 ? current.options : current.sharedOptions) : []),
    [current],
  );
  const isObjective = Boolean(current && OBJECTIVE_TYPES.includes(current.type) && effectiveOptions.length > 0);
  const answerRaw = current ? (current.answer ?? current.originalAnswer ?? '') : '';
  const aiRaw = current?.aiAnswer ?? '';
  const originalKeys = useMemo(
    () => (current ? optionKeys(answerRaw, effectiveOptions) : []),
    [current, answerRaw, effectiveOptions],
  );
  const aiKeys = useMemo(
    () => (current ? optionKeys(aiRaw, effectiveOptions) : []),
    [current, aiRaw, effectiveOptions],
  );
  const dupGroups = useMemo(() => duplicateGroups(effectiveOptions), [effectiveOptions]);
  const originalSet = new Set(originalKeys);
  const aiSet = new Set(aiKeys);
  const aiAlignedSame =
    isObjective &&
    aiKeys.length > 0 &&
    [...aiKeys].sort().join('') === [...originalKeys].sort().join('');

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 1800);
  };

  const skip = () => {
    if (questions.length <= 1) return;
    setIndex((i) => (i + 1) % questions.length);
  };

  const move = (delta: number) => {
    if (questions.length <= 1) return;
    setIndex((i) => (i + delta + questions.length) % questions.length);
  };

  const handleResolve = async (choice: 'ai' | 'original') => {
    if (!current || resolving) return;
    setResolving(true);
    try {
      await api.resolveConflict(current.id, choice);
      const left = questions.length - 1;
      setQuestions((prev) => prev.filter((q) => q.id !== current.id));
      setStats((prev) => ({ ...prev, [choice]: prev[choice] + 1 }));
      setIndex((i) => (left <= 0 ? 0 : Math.min(i, left - 1)));
      showNotice(
        choice === 'ai'
          ? `已采纳 AI 答案（第 #${current.orderInBank} 题）`
          : `已维持原答案（第 #${current.orderInBank} 题）`,
      );
    } catch (err) {
      setError((err as Error).message || '保存复核结果失败');
    } finally {
      setResolving(false);
    }
  };

  // Keyboard-first review: 1 采纳 AI / 2 维持原答案 / S 跳过 / ←→ 切换 / Esc 返回
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!current || resolving) return;
      if (e.key === '1') {
        e.preventDefault();
        void handleResolve('ai');
      } else if (e.key === '2') {
        e.preventDefault();
        void handleResolve('original');
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        skip();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        move(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        move(1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        navigate(`/banks/${bankId}`);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (loading) {
    return <div className="max-w-4xl mx-auto p-8 text-sm text-[var(--text-faint)]">正在整理待复核冲突题…</div>;
  }

  if (error && questions.length === 0) {
    return (
      <div className="max-w-lg mx-auto my-16 tiyan-card p-8 text-center space-y-4">
        <h2 className="tiyan-heading text-xl font-bold">复核台加载失败</h2>
        <p className="text-sm text-[var(--text-soft)]">{error}</p>
        <div className="flex justify-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm"
          >
            <RefreshCw className="h-4 w-4" /> 重试
          </button>
          <button
            type="button"
            onClick={() => navigate(`/banks/${bankId}`)}
            className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-sm"
          >
            返回题库
          </button>
        </div>
      </div>
    );
  }

  // All conflicts resolved (this session) or none at all
  if (!current) {
    const handled = stats.ai + stats.original;
    return (
      <div className="max-w-xl mx-auto my-14 px-4">
        <div className="tiyan-card p-8 text-center space-y-5">
          <div
            className="mx-auto h-14 w-14 rounded-2xl flex items-center justify-center border-2"
            style={{
              borderColor: 'var(--ok)',
              backgroundColor: 'var(--ok-soft)',
              color: 'var(--ok)',
            }}
          >
            {initialTotal === 0 ? <ShieldAlert className="h-6 w-6" /> : <CheckCircle2 className="h-6 w-6" />}
          </div>
          <div className="space-y-1.5">
            <h1 className="tiyan-heading text-2xl font-bold">
              {initialTotal === 0 ? '当前没有待复核的答案冲突' : '本轮冲突复核完成'}
            </h1>
            <p className="text-sm text-[var(--text-soft)]">
              {initialTotal === 0
                ? 'AI 生成的答案与题库原答案一致，或所有冲突都已处理完毕。'
                : `共复核 ${handled} 题：采纳 AI 答案 ${stats.ai} 题 · 维持原答案 ${stats.original} 题。`}
            </p>
            {initialTotal > 0 && (
              <p className="text-xs text-[var(--text-faint)]">
                复核过程不会产生作答记录，也不会改动正确率与错题本。
              </p>
            )}
          </div>
          <div className="flex flex-wrap justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => navigate(`/banks/${bankId}`)}
              className="tiyan-btn tiyan-btn-primary px-5 py-2.5 text-sm"
            >
              返回题库
            </button>
            <button
              type="button"
              onClick={() => navigate(`/banks/${bankId}/generate`)}
              className="tiyan-btn tiyan-btn-ghost px-4 py-2.5 text-sm"
            >
              <Sparkles className="h-4 w-4" /> AI 批量生成
            </button>
            <button
              type="button"
              onClick={() => void load()}
              className="tiyan-btn tiyan-btn-ghost px-4 py-2.5 text-sm"
            >
              <RefreshCw className="h-4 w-4" /> 刷新
            </button>
          </div>
        </div>
      </div>
    );
  }

  const remaining = questions.length;
  const reviewed = Math.max(0, initialTotal - remaining);
  const progressPct = initialTotal > 0 ? Math.round((reviewed / initialTotal) * 100) : 0;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-8 py-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <button
            type="button"
            onClick={() => navigate(`/banks/${bankId}`)}
            className="inline-flex items-center gap-1.5 text-sm text-[var(--text-soft)] hover:text-[var(--text-ink)] mb-1"
          >
            <ArrowLeft className="h-4 w-4" /> 返回「{bankName}」
          </button>
          <p className="text-xs uppercase tracking-[0.2em] text-[var(--text-faint)]">
            Conflict Review Desk · 双卷批定
          </p>
          <h1 className="tiyan-heading text-2xl sm:text-3xl font-bold inline-flex items-center gap-2">
            <ShieldAlert className="h-6 w-6 text-[var(--warn)]" /> 冲突复核台
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="px-2.5 py-1.5 rounded-full bg-[var(--warn-soft)] text-[var(--warn)] font-semibold">
            待复核 {remaining} / {initialTotal}
          </span>
          <span className="px-2.5 py-1.5 rounded-full bg-[var(--bg-sunken)] text-[var(--text-soft)]">
            已采纳 AI {stats.ai} · 维持原 {stats.original}
          </span>
          <button
            type="button"
            onClick={() => void load()}
            className="p-1.5 rounded-lg text-[var(--text-faint)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-sunken)]"
            title="刷新冲突列表"
            aria-label="刷新冲突列表"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Progress */}
      <div className="tiyan-card px-4 py-3 space-y-2">
        <div className="flex items-center justify-between text-xs text-[var(--text-soft)]">
          <span>只核对答案，不产生作答记录 · 不影响正确率与错题本</span>
          <span className="font-mono">
            {reviewed}/{initialTotal}（{progressPct}%）
          </span>
        </div>
        <div className="h-1.5 rounded-full bg-[var(--bg-sunken)] overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{ width: `${progressPct}%`, backgroundColor: 'var(--warn)' }}
          />
        </div>
      </div>

      {notice && (
        <div className="rounded-xl bg-[var(--ok-soft)] text-[var(--ok)] px-4 py-2.5 text-xs font-semibold inline-flex items-center gap-1.5">
          <CheckCircle2 className="h-3.5 w-3.5" /> {notice}
        </div>
      )}
      {error && questions.length > 0 && (
        <div className="rounded-xl bg-[var(--err-soft)] text-[var(--err)] px-4 py-2.5 text-xs">
          {error}
        </div>
      )}

      {/* Current conflict card */}
      <article className="tiyan-card p-5 sm:p-7 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono font-bold px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-deep)]">
              #{current.orderInBank}
            </span>
            <span className="px-2 py-0.5 rounded bg-[var(--bg-sunken)] text-[var(--text-soft)]">
              {TYPE_ZH[current.type] ?? current.type}
              {current.subtype ? ` · ${current.subtype}型` : ''}
            </span>
            {current.chapter && <span className="text-[var(--text-faint)]">{current.chapter}</span>}
            {current.confidence != null && (
              <span className="tiyan-seal text-[11px] px-2 py-0.5">置信 {current.confidence}%</span>
            )}
            {current.agreement && (
              <span className="text-[var(--text-faint)]">合议一致率 {current.agreement}</span>
            )}
          </div>
          <span className="text-xs text-[var(--text-faint)] font-mono">
            第 {index + 1} / {remaining} 张
          </span>
        </div>

        {current.sharedStem && (
          <div className="rounded-xl bg-[var(--bg-sunken)] border-l-[3px] border-[var(--accent)] p-4 text-sm">
            <RichText content={current.sharedStem} />
          </div>
        )}
        <div className="text-base sm:text-[17px] leading-relaxed font-medium">
          <RichText content={current.stem} />
        </div>
        <ImageLightbox images={current.images} />

        {/* Options with original / AI highlights */}
        {isObjective ? (
          <div className="space-y-2.5">
            {effectiveOptions.map((opt) => {
              const isOrig = originalSet.has(opt.key);
              const isAi = aiSet.has(opt.key);
              let cls = 'border-[var(--line)] bg-[var(--bg-surface)]';
              if (isOrig && isAi) cls = 'border-[var(--warn)] bg-[var(--warn-soft)]';
              else if (isOrig) cls = 'border-[var(--ok)] bg-[var(--ok-soft)]';
              else if (isAi) cls = 'border-[var(--warn)] bg-[var(--warn-soft)]';
              return (
                <div key={opt.key} className={`rounded-xl border px-4 py-3 flex items-start gap-3 ${cls}`}>
                  <span className="h-6 w-6 rounded-md border border-current/25 flex items-center justify-center font-mono text-xs font-bold shrink-0">
                    {opt.key}
                  </span>
                  <div className="flex-1 text-sm leading-relaxed">
                    <RichText content={opt.text} allowDisplay={false} />
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    {isOrig && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--ok)] text-white font-semibold whitespace-nowrap">
                        原答案
                      </span>
                    )}
                    {isAi && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--warn)] text-white font-semibold whitespace-nowrap">
                        AI 建议
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl border border-[var(--ok)] bg-[var(--ok-soft)] p-3.5 space-y-1.5">
              <div className="text-xs font-semibold text-[var(--ok)]">原答案（题库）</div>
              <div className="text-sm leading-relaxed">
                <RichText content={answerRaw || '（空）'} />
              </div>
            </div>
            <div className="rounded-xl border border-[var(--warn)] bg-[var(--warn-soft)] p-3.5 space-y-1.5">
              <div className="text-xs font-semibold text-[var(--warn)]">AI 建议答案</div>
              <div className="text-sm leading-relaxed">
                <RichText content={aiRaw || '（空）'} />
              </div>
            </div>
          </div>
        )}

        {/* Objective summary comparison */}
        {isObjective && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            <div className="rounded-xl border border-[var(--ok)] bg-[var(--ok-soft)] p-3.5">
              <div className="text-xs font-semibold text-[var(--ok)]">题库原答案</div>
              <div className="font-mono text-lg font-bold mt-0.5">
                {originalKeys.length > 0 ? originalKeys.join('') : answerRaw || '（空）'}
              </div>
              {originalKeys.length === 0 && answerRaw && (
                <div className="text-[11px] text-[var(--text-soft)] mt-1 break-words">{answerRaw}</div>
              )}
            </div>
            <div className="rounded-xl border border-[var(--warn)] bg-[var(--warn-soft)] p-3.5">
              <div className="text-xs font-semibold text-[var(--warn)]">AI 建议答案</div>
              <div className="font-mono text-lg font-bold mt-0.5">
                {aiKeys.length > 0 ? aiKeys.join('') : aiRaw || '（空）'}
              </div>
              {aiKeys.length === 0 && aiRaw && (
                <div className="text-[11px] text-[var(--text-soft)] mt-1 break-words">
                  未匹配到选项字母，按 AI 原文呈现：{aiRaw}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Warnings: duplicate options / aligned same */}
        {dupGroups.length > 0 && (
          <div className="rounded-xl border border-[var(--err)] bg-[var(--err-soft)] px-4 py-3 text-xs space-y-1.5">
            <div className="font-bold text-[var(--err)] inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5" /> 检测到重复选项文字，仅凭字母无法判断
            </div>
            {dupGroups.map((g) => (
              <div key={g.keys.join('-')} className="text-[var(--text-soft)]">
                选项 <span className="font-mono font-bold">{g.keys.join(' / ')}</span> 文字相同：「
                {g.text.replace(/[#*`$]/g, '').slice(0, 80)}」
              </div>
            ))}
            <button
              type="button"
              onClick={() => navigate(`/banks/${bankId}/editor`)}
              className="tiyan-btn tiyan-btn-ghost px-3 py-1.5 text-xs border-[var(--err)] text-[var(--err)]"
            >
              <Edit3 className="h-3.5 w-3.5" /> 去题库编辑器修正选项
            </button>
          </div>
        )}
        {!dupGroups.length && aiAlignedSame && (
          <div className="rounded-xl border border-[var(--ok)] bg-[var(--ok-soft)] px-4 py-2.5 text-xs text-[var(--ok)]">
            AI 返回的是文字答案，对齐选项后与题库原答案一致（{originalKeys.join('')}）。可直接点「维持原答案」完成复核。
          </div>
        )}

        {/* Analysis comparison */}
        <div className="space-y-2.5">
          <div className="text-xs font-semibold text-[var(--text-faint)]">解析对照</div>
          <div className="rounded-xl bg-[var(--bg-sunken)] p-4 text-sm space-y-1.5">
            <div className="text-[11px] font-semibold text-[var(--accent-deep)]">
              当前解析（最近一次 AI 生成，可能倾向 AI 建议）
            </div>
            {current.analysis ? (
              <div className="leading-relaxed">
                <RichText content={current.analysis} />
              </div>
            ) : (
              <span className="text-xs text-[var(--text-faint)]">（无）</span>
            )}
          </div>
          {current.previousAnalysis && (
            <details className="rounded-xl border border-[var(--line)] bg-[var(--bg-surface)] px-4 py-3 text-sm">
              <summary className="cursor-pointer text-xs font-semibold text-[var(--text-soft)] select-none">
                上一版解析（覆盖前自动存档）
              </summary>
              <div className="mt-2.5 pt-2.5 border-t border-[var(--line)] leading-relaxed">
                <RichText content={current.previousAnalysis} />
              </div>
            </details>
          )}
          {current.dissent.length > 0 && (
            <details className="rounded-xl border border-[var(--line)] bg-[var(--bg-surface)] px-4 py-3 text-xs">
              <summary className="cursor-pointer font-semibold text-[var(--text-soft)] select-none">
                辅部异议票签（{current.dissent.length} 份）
              </summary>
              <div className="mt-2.5 space-y-2">
                {current.dissent.map((d, i) => (
                  <div key={i} className="rounded-lg bg-[var(--bg-sunken)] p-2.5 space-y-1">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-semibold">
                        {d.providerName}
                        {d.model ? ` (${d.model})` : ''}
                      </span>
                      <span className="font-mono font-bold text-[var(--warn)]">主张：{d.answer}</span>
                    </div>
                    {d.reason && <p className="text-[var(--text-soft)] leading-relaxed">{d.reason}</p>}
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>

        {/* Action Bar */}
        <div className="pt-4 border-t border-[var(--line)] space-y-2.5">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              disabled={resolving}
              onClick={() => void handleResolve('ai')}
              className="tiyan-btn tiyan-btn-primary px-4 py-2.5 text-sm flex-1"
            >
              <Sparkles className="h-4 w-4" /> 采纳 AI 答案{aiKeys.length > 0 ? `（${aiKeys.join('')}）` : ''}
              <kbd className="hidden sm:inline font-mono text-[10px] opacity-75 ml-1">1</kbd>
            </button>
            <button
              type="button"
              disabled={resolving}
              onClick={() => void handleResolve('original')}
              className="tiyan-btn tiyan-btn-ghost px-4 py-2.5 text-sm flex-1 border-[var(--ok)] text-[var(--ok)] font-semibold"
            >
              <Check className="h-4 w-4" /> 维持原答案{originalKeys.length > 0 ? `（${originalKeys.join('')}）` : ''}
              <kbd className="hidden sm:inline font-mono text-[10px] opacity-75 ml-1">2</kbd>
            </button>
            <button
              type="button"
              disabled={resolving || remaining <= 1}
              onClick={skip}
              className="tiyan-btn tiyan-btn-ghost px-4 py-2.5 text-sm"
            >
              <SkipForward className="h-4 w-4" /> 跳过
              <kbd className="hidden sm:inline font-mono text-[10px] opacity-75 ml-1">S</kbd>
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-faint)]">
            <span>快捷键：1 采纳 AI · 2 维持原答案 · S 跳过 · ←/→ 切换 · Esc 返回</span>
            <span className="inline-flex items-center gap-1">
              <ChevronLeft className="h-3 w-3" />
              <button
                type="button"
                onClick={() => move(-1)}
                disabled={remaining <= 1}
                className="hover:text-[var(--text-ink)] disabled:opacity-40"
              >
                上一张
              </button>
              <span>·</span>
              <button
                type="button"
                onClick={() => move(1)}
                disabled={remaining <= 1}
                className="hover:text-[var(--text-ink)] disabled:opacity-40"
              >
                下一张
              </button>
              <ChevronRight className="h-3 w-3" />
            </span>
          </div>
          <p className="text-[11px] text-[var(--text-faint)] leading-relaxed">
            采纳/维持只会更新答案与验证状态并移出冲突队列；维持原答案时若旧解析已存档会自动恢复，避免答案与解析矛盾。
          </p>
        </div>
      </article>
    </div>
  );
}
