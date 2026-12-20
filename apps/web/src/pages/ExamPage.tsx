import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, Clock, Save, Send } from 'lucide-react';
import type { QuestionDto } from '@tiyan/shared';
import { ImageLightbox } from '../components/ImageLightbox';
import { RichText } from '../components/RichText';
import { useStudyHeartbeat } from '../hooks/useStudyHeartbeat';
import { api } from '../lib/api';

const TYPE_ZH: Record<string, string> = {
  SINGLE: '单选题',
  MULTIPLE: '多选题',
  JUDGE: '判断题',
  FILL: '填空题',
  SHORT_ANSWER: '简答题',
  TERM: '名词解释',
};
const SUBJECTIVE_TYPES = ['FILL', 'SHORT_ANSWER', 'TERM'];

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function ExamPage() {
  const { runId } = useParams();
  const navigate = useNavigate();
  const [bankName, setBankName] = useState('');
  const [questions, setQuestions] = useState<QuestionDto[]>([]);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [itemDurations, setItemDurations] = useState<Record<number, number>>({});
  const [elapsedSec, setElapsedSec] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [draftAt, setDraftAt] = useState<number | null>(null);
  const enterTimeRef = useRef(Date.now());
  const submittedRef = useRef(false);

  const ready = !loading && !loadError && questions.length > 0;

  useStudyHeartbeat(ready && !submitting);

  // Hydrate exam paper AND restore saved draft (answers / per-question durations / position / elapsed time)
  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    api
      .getExam(runId)
      .then((ex) => {
        if (cancelled) return;
        if (ex.status === 'SUBMITTED') {
          navigate(`/exam-report/${runId}`, { replace: true });
          return;
        }
        setBankName(ex.bankName);
        setQuestions(ex.questions);
        const restoredAnswers: Record<number, string> = {};
        const restoredDurations: Record<number, number> = {};
        const validIds = new Set(ex.questions.map((q) => q.id));
        for (const [k, v] of Object.entries(ex.answers ?? {})) {
          const qid = Number(k);
          if (!validIds.has(qid) || !v || typeof v !== 'object') continue;
          if (typeof v.userAnswer === 'string' && v.userAnswer.trim()) {
            restoredAnswers[qid] = v.userAnswer;
            if (typeof v.durationMs === 'number' && v.durationMs > 0) {
              restoredDurations[qid] = Math.round(v.durationMs);
            }
          }
        }
        setAnswers(restoredAnswers);
        setItemDurations(restoredDurations);
        const safeIndex = Math.max(0, Math.min(ex.currentIndex ?? 0, Math.max(0, ex.questions.length - 1)));
        setIndex(safeIndex);
        setElapsedSec(Math.floor(Math.max(0, ex.durationMs ?? 0) / 1000));
        enterTimeRef.current = Date.now();
        if (Object.keys(restoredAnswers).length > 0) setDraftAt(Date.now());
      })
      .catch((err) => {
        if (!cancelled) setLoadError((err as Error).message || '无法加载试卷');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [runId, navigate]);

  useEffect(() => {
    if (!ready) return;
    const t = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [ready]);

  // Latest values for debounced / pagehide draft flushing
  const draftRef = useRef({ answers, itemDurations, index, elapsedSec });
  draftRef.current = { answers, itemDurations, index, elapsedSec };

  const flushDraft = useCallback(
    async (keepalive = false) => {
      if (!runId || !ready || submittedRef.current) return;
      const s = draftRef.current;
      const payloadAnswers: Record<string, { userAnswer: string; durationMs: number }> = {};
      for (const [k, v] of Object.entries(s.answers)) {
        payloadAnswers[k] = { userAnswer: v, durationMs: s.itemDurations[Number(k)] ?? 0 };
      }
      const payload = {
        durationMs: s.elapsedSec * 1000,
        currentIndex: s.index,
        answers: payloadAnswers,
      };
      try {
        if (keepalive) {
          await fetch(`/api/exams/${runId}/draft`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            keepalive: true,
          });
          return;
        }
        await api.saveExamDraft(runId, payload);
        if (!submittedRef.current) setDraftAt(Date.now());
      } catch {
        // 草稿保存失败不打断答题（下次变更或定时器会重试）
      }
    },
    [runId, ready],
  );

  // Debounced save whenever answers / index changes
  useEffect(() => {
    if (!ready || submitting) return;
    const t = setTimeout(() => {
      void flushDraft();
    }, 450);
    return () => clearTimeout(t);
  }, [answers, index, ready, submitting, flushDraft]);

  // Periodic save keeps elapsed time fresh while reading a long question
  useEffect(() => {
    if (!ready || submitting) return;
    const t = setInterval(() => {
      void flushDraft();
    }, 8000);
    return () => clearInterval(t);
  }, [ready, submitting, flushDraft]);

  // Last-chance save on tab hide / page close / leaving the exam route
  useEffect(() => {
    if (!ready) return;
    const onVis = () => {
      if (document.visibilityState === 'hidden') void flushDraft(true);
    };
    const onPageHide = () => void flushDraft(true);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onPageHide);
      void flushDraft(true);
    };
  }, [ready, flushDraft]);

  const recordTimeForCurrent = (): Record<number, number> => {
    const q = questions[index];
    if (!q) return itemDurations;
    const delta = Date.now() - enterTimeRef.current;
    enterTimeRef.current = Date.now();
    const nextDurations = { ...itemDurations, [q.id]: (itemDurations[q.id] ?? 0) + delta };
    setItemDurations(nextDurations);
    return nextDurations;
  };

  const switchTo = (nextIdx: number) => {
    recordTimeForCurrent();
    setIndex(Math.max(0, Math.min(questions.length - 1, nextIdx)));
  };

  const current = questions[index];
  const effectiveOptions = current ? (current.options.length > 0 ? current.options : current.sharedOptions) : [];
  const isSubjective = current ? SUBJECTIVE_TYPES.includes(current.type) : false;

  const toggleSelect = (optKey: string) => {
    if (!current) return;
    if (current.type === 'MULTIPLE') {
      setAnswers((prev) => {
        const cur = prev[current.id] ?? '';
        const set = new Set(cur.split('').filter(Boolean));
        if (set.has(optKey)) set.delete(optKey);
        else set.add(optKey);
        return { ...prev, [current.id]: [...set].sort().join('') };
      });
    } else {
      setAnswers((prev) => ({ ...prev, [current.id]: optKey }));
    }
  };

  // Exam-room keyboard shortcuts (matches ? help panel): 1–6 / A–F 选答，←/→ 翻题
  useEffect(() => {
    if (!ready || submitting) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;
      const cur = questions[index];
      if (!cur) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        switchTo(index - 1);
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        switchTo(index + 1);
        return;
      }
      const opts = cur.options.length > 0 ? cur.options : cur.sharedOptions;
      if (SUBJECTIVE_TYPES.includes(cur.type) || opts.length === 0) return;
      let optIdx = -1;
      if (/^[1-6]$/.test(e.key)) optIdx = Number(e.key) - 1;
      else if (/^[a-fA-F]$/.test(e.key)) optIdx = e.key.toUpperCase().charCodeAt(0) - 65;
      if (optIdx >= 0 && optIdx < opts.length) {
        e.preventDefault();
        toggleSelect(opts[optIdx].key);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleSubmit = async () => {
    if (!runId || submitting || submittedRef.current) return;
    const finalDurations = recordTimeForCurrent();
    const unanswered = questions.filter((q) => !(answers[q.id] ?? '').trim()).length;
    const message =
      unanswered > 0
        ? `还有 ${unanswered} 题未作答，确定现在交卷吗？交卷后不可修改。`
        : '确定交卷吗？交卷后答案不可修改。';
    if (!window.confirm(message)) return;

    setSubmitting(true);
    setSubmitError(null);
    submittedRef.current = true;
    try {
      const payload: Record<string, { userAnswer: string; durationMs: number }> = {};
      for (const q of questions) {
        payload[String(q.id)] = {
          userAnswer: answers[q.id] ?? '',
          durationMs: finalDurations[q.id] ?? 0,
        };
      }
      await api.submitExam(runId, { durationMs: elapsedSec * 1000, answers: payload });
      navigate(`/exam-report/${runId}`, { replace: true });
    } catch (err) {
      submittedRef.current = false;
      setSubmitError((err as Error).message || '交卷失败，请重试');
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className="p-8 text-center text-sm text-[var(--text-faint)]">正在分发模拟考卷…</div>;
  }

  if (loadError) {
    return (
      <div className="max-w-lg mx-auto my-16 tiyan-card p-8 text-center space-y-4">
        <h2 className="tiyan-heading text-xl font-bold">无法打开这张试卷</h2>
        <p className="text-sm text-[var(--text-soft)]">{loadError}</p>
        <div className="flex justify-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm"
          >
            返回题匣书架
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-sm"
          >
            重试
          </button>
        </div>
      </div>
    );
  }

  if (!current) {
    return (
      <div className="max-w-lg mx-auto my-16 tiyan-card p-8 text-center space-y-4">
        <h2 className="tiyan-heading text-xl font-bold">该测试卷不含题目</h2>
        <p className="text-sm text-[var(--text-soft)]">可能是原题库的题目已被删除，请返回重新组卷。</p>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm"
        >
          返回题匣书架
        </button>
      </div>
    );
  }

  const currentVal = answers[current.id] ?? '';
  const answeredCount = questions.filter((q) => (answers[q.id] ?? '').trim().length > 0).length;

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Exam Bar */}
      <div className="sticky top-0 z-10 flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1 min-h-14 px-4 sm:px-6 py-2 border-b border-[var(--line)] bg-[var(--bg-glass)] backdrop-blur-md">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-bold truncate">模拟考场 · {bankName}</div>
          <div className="text-xs text-[var(--text-faint)] flex flex-wrap items-center gap-x-2">
            <span>
              已答 {answeredCount} / {questions.length} 题
            </span>
            <span className="hidden sm:inline text-[var(--text-faint)]">· 1–6 选答 · ←/→ 翻题</span>
            {draftAt && (
              <span className="inline-flex items-center gap-1 text-[var(--ok)]">
                <Save className="h-3 w-3" /> 草稿已保存 {new Date(draftAt).toLocaleTimeString('zh-CN', { hour12: false })}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <div className="inline-flex items-center gap-1.5 font-mono text-sm px-3 py-1 rounded-full bg-[var(--bg-sunken)]">
            <Clock className="h-3.5 w-3.5 text-[var(--accent)]" />
            {formatClock(elapsedSec)}
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSubmit}
            className="tiyan-btn tiyan-btn-primary px-4 py-1.5 text-sm"
          >
            <Send className="h-3.5 w-3.5" /> {submitting ? '交卷中…' : '交卷'}
          </button>
        </div>
      </div>

      {submitError && (
        <div className="mx-4 sm:mx-6 mt-3 rounded-lg bg-[var(--err-soft)] text-[var(--err)] px-4 py-2 text-xs">
          交卷失败：{submitError}
        </div>
      )}

      <div className="flex-1 flex flex-col lg:flex-row">
        {/* Main Paper */}
        <div className="flex-1 p-4 sm:p-8">
          <div className="max-w-[68ch] mx-auto tiyan-card p-6 sm:p-8 space-y-5">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-mono font-bold px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-deep)]">
                第 {index + 1} / {questions.length} 题
              </span>
              <span className="px-2 py-0.5 rounded bg-[var(--bg-sunken)] text-[var(--text-soft)]">
                {TYPE_ZH[current.type] ?? current.type}
                {current.subtype ? ` · ${current.subtype}型` : ''}
              </span>
              {current.chapter && <span className="text-[var(--text-faint)]">{current.chapter}</span>}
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

            {!isSubjective && effectiveOptions.length > 0 ? (
              <div className="space-y-2.5">
                {effectiveOptions.map((opt) => {
                  const selected =
                    current.type === 'MULTIPLE'
                      ? currentVal.includes(opt.key)
                      : currentVal === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => toggleSelect(opt.key)}
                      className={`w-full text-left px-4 py-3.5 rounded-xl border transition flex items-start gap-3 cursor-pointer ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--line-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-sunken)]'
                      }`}
                    >
                      <span className="h-6 w-6 rounded-md border border-current/25 flex items-center justify-center font-mono text-xs font-bold shrink-0">
                        {opt.key}
                      </span>
                      <div className="flex-1 text-sm">
                        <RichText content={opt.text} allowDisplay={false} />
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <textarea
                rows={4}
                value={currentVal}
                onChange={(e) =>
                  setAnswers((prev) => ({ ...prev, [current.id]: e.target.value }))
                }
                placeholder="在此输入主观题作答内容（交卷后可在报告页对照标准答案一键自评得分）…"
                className="tiyan-input w-full text-sm"
              />
            )}

            <div className="pt-4 border-t border-[var(--line)] flex justify-between">
              <button
                type="button"
                disabled={index === 0}
                onClick={() => switchTo(index - 1)}
                className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-sm"
              >
                <ArrowLeft className="h-4 w-4" /> 上一题
              </button>
              {index < questions.length - 1 ? (
                <button
                  type="button"
                  onClick={() => switchTo(index + 1)}
                  className="tiyan-btn tiyan-btn-primary px-5 py-2 text-sm"
                >
                  下一题 <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSubmit}
                  className="tiyan-btn tiyan-btn-primary px-5 py-2 text-sm"
                >
                  <CheckCircle2 className="h-4 w-4" /> 确认交卷
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right Answer Sheet */}
        <aside className="lg:w-72 shrink-0 border-t lg:border-t-0 lg:border-l border-[var(--line)] bg-[var(--bg-surface)] p-4">
          <div className="text-xs font-semibold text-[var(--text-faint)] mb-3">答题卡（点击跳题）</div>
          <div className="grid grid-cols-6 gap-1.5">
            {questions.map((q, idx) => {
              const done = Boolean((answers[q.id] ?? '').trim());
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => switchTo(idx)}
                  className={`h-9 rounded-lg border text-xs font-mono font-semibold transition ${
                    done
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)]'
                      : 'border-[var(--line-strong)] bg-[var(--bg-surface)] text-[var(--text-soft)]'
                  } ${idx === index ? 'ring-2 ring-[var(--accent)]' : ''}`}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-[var(--text-faint)] mt-3 leading-relaxed">
            作答与计时会自动保存为草稿；刷新、关闭页面或换设备回来，可从原题号继续作答。
          </p>
        </aside>
      </div>
    </div>
  );
}
