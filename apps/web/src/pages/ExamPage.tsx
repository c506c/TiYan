import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, Clock, Send } from 'lucide-react';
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
  const enterTimeRef = useRef(Date.now());

  useStudyHeartbeat(!loading && !submitting);

  useEffect(() => {
    if (!runId) return;
    api
      .getExam(runId)
      .then((ex) => {
        if (ex.status === 'SUBMITTED') {
          navigate(`/exam-report/${runId}`, { replace: true });
          return;
        }
        setBankName(ex.bankName);
        setQuestions(ex.questions);
      })
      .finally(() => setLoading(false));
  }, [runId, navigate]);

  useEffect(() => {
    if (loading) return;
    const t = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [loading]);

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

  const handleSubmit = async () => {
    if (!runId || submitting) return;
    const finalDurations = recordTimeForCurrent();
    const unanswered = questions.filter((q) => !(answers[q.id] ?? '').trim()).length;
    if (unanswered > 0 && !confirm(`还有 ${unanswered} 题未作答，确定现在交卷吗？`)) return;

    setSubmitting(true);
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
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className="p-8 text-center text-sm text-[var(--text-faint)]">正在分发模拟考卷…</div>;
  }

  const current = questions[index];
  if (!current) {
    return <div className="p-8 text-center text-sm text-[var(--text-faint)]">该测试卷不含题目。</div>;
  }

  const effectiveOptions = current.options.length > 0 ? current.options : current.sharedOptions;
  const isSubjective = ['FILL', 'SHORT_ANSWER', 'TERM'].includes(current.type);
  const currentVal = answers[current.id] ?? '';
  const answeredCount = questions.filter((q) => (answers[q.id] ?? '').trim().length > 0).length;

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Exam Bar */}
      <div className="sticky top-0 z-10 h-14 px-4 sm:px-6 flex items-center justify-between border-b border-[var(--line)] bg-[var(--bg-glass)] backdrop-blur-md">
        <div className="min-w-0">
          <div className="text-sm font-bold truncate">模拟考场 · {bankName}</div>
          <div className="text-xs text-[var(--text-faint)]">
            已答 {answeredCount} / {questions.length} 题
          </div>
        </div>
        <div className="flex items-center gap-3">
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
                      onClick={() => {
                        if (current.type === 'MULTIPLE') {
                          const set = new Set(currentVal.split('').filter(Boolean));
                          if (set.has(opt.key)) set.delete(opt.key);
                          else set.add(opt.key);
                          setAnswers((prev) => ({
                            ...prev,
                            [current.id]: [...set].sort().join(''),
                          }));
                        } else {
                          setAnswers((prev) => ({ ...prev, [current.id]: opt.key }));
                        }
                      }}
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
        </aside>
      </div>
    </div>
  );
}
