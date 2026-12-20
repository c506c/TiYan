import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Check, Clock, RotateCcw, X } from 'lucide-react';
import { RichText } from '../components/RichText';
import { api, type ExamReportDto } from '../lib/api';

export function ExamReportPage() {
  const { runId } = useParams();
  const navigate = useNavigate();
  const [report, setReport] = useState<ExamReportDto | null>(null);

  useEffect(() => {
    if (!runId) return;
    api.getExamReport(runId).then(setReport).catch(() => setReport(null));
  }, [runId]);

  if (!report) {
    return <div className="p-8 text-center text-sm text-[var(--text-faint)]">加载测试报告中…</div>;
  }

  const wrongItems = report.items.filter((i) => i.correctKnown && !i.correct);
  const pendingSubjective = report.items.filter((i) => i.needsSelfGrade);
  const unansweredCount = report.unansweredCount ?? report.items.filter((i) => i.unanswered).length;
  const slowSet = new Set(report.slowWrongIds);

  const handleSelfGrade = async (questionId: number, correct: boolean) => {
    if (!runId) return;
    const next = await api.selfGradeExamItem(runId, { questionId, correct });
    setReport(next);
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-8 py-6 space-y-6">
      <button
        type="button"
        onClick={() => navigate(`/banks/${report.bankId}`)}
        className="inline-flex items-center gap-1.5 text-sm text-[var(--text-soft)] hover:text-[var(--text-ink)]"
      >
        <ArrowLeft className="h-4 w-4" /> 返回「{report.bankName}」
      </button>

      {/* Surgical Score Banner */}
      <div className="tiyan-card p-6 sm:p-8 flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div className="flex items-center gap-5">
          <div
            className="h-24 w-24 rounded-full border-4 flex flex-col items-center justify-center shrink-0"
            style={{
              borderColor: report.score >= 80 ? 'var(--ok)' : report.score >= 60 ? 'var(--warn)' : 'var(--err)',
            }}
          >
            <div className="tiyan-heading text-2xl font-bold">{report.score}</div>
            <div className="text-[11px] text-[var(--text-faint)]">百分制</div>
          </div>
          <div className="space-y-1">
            <p className="text-xs uppercase tracking-[0.18em] text-[var(--text-faint)]">
              Post-Exam Surgical Review · 考卷错题手术台
            </p>
            <h1 className="tiyan-heading text-2xl font-bold">{report.bankName}</h1>
            <div className="flex flex-wrap gap-4 text-xs text-[var(--text-soft)] pt-1">
              <span>总题 {report.totalCount}</span>
              <span>已判 {report.gradedCount}</span>
              <span className="text-[var(--ok)] font-semibold">答对 {report.correctCount}</span>
              <span className="text-[var(--err)] font-semibold">答错 {report.wrongCount ?? wrongItems.length}</span>
              {unansweredCount > 0 && (
                <span className="text-[var(--text-faint)]">未作答 {unansweredCount}</span>
              )}
              <span>用时 {Math.max(1, Math.round(report.durationMs / 60000))} 分钟</span>
            </div>
            {unansweredCount > 0 && (
              <p className="text-[11px] text-[var(--text-faint)]">
                提示：未作答的 {unansweredCount} 题按 0 分计入总分，但不计入正确率、不进错题本。
              </p>
            )}
          </div>
        </div>

        {wrongItems.length > 0 && (
          <button
            type="button"
            onClick={() =>
              navigate(`/study/${report.bankId}/SEQUENTIAL`, {
                state: {
                  filter: { questionIds: wrongItems.map((w) => w.question.id) },
                  isRebrush: true,
                },
              })
            }
            className="tiyan-btn tiyan-btn-primary px-5 py-2.5 text-sm shrink-0"
          >
            <RotateCcw className="h-4 w-4" /> 一键重刷本卷错题（{wrongItems.length}）
          </button>
        )}
      </div>

      {/* In-Place Subjective Self-Grading Section */}
      {pendingSubjective.length > 0 && (
        <section className="tiyan-card p-5 border-[var(--warn)] space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-[var(--warn)]">
            <AlertTriangle className="h-4 w-4" />
            尚有 {pendingSubjective.length} 道主观题待朱笔自评（自评后自动更新总分与错题本）
          </div>
          <div className="space-y-3">
            {pendingSubjective.map((it) => (
              <div key={it.question.id} className="rounded-xl bg-[var(--bg-sunken)] p-4 space-y-2.5 text-sm">
                <div className="font-medium">
                  <RichText content={it.question.stem} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-lg bg-[var(--bg-surface)] p-3 border border-[var(--line)]">
                    <div className="text-[var(--text-faint)] mb-1">你的作答</div>
                    <div>{it.userAnswer || '（未作答）'}</div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-surface)] p-3 border border-[var(--ok)]">
                    <div className="text-[var(--ok)] mb-1">参考答案</div>
                    <RichText content={it.question.answer ?? '（无参考答案）'} />
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleSelfGrade(it.question.id, true)}
                    className="tiyan-btn px-3.5 py-1.5 text-xs border border-[var(--ok)] bg-[var(--ok-soft)] text-[var(--ok)] font-semibold"
                  >
                    <Check className="h-3.5 w-3.5" /> 判为答对
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelfGrade(it.question.id, false)}
                    className="tiyan-btn px-3.5 py-1.5 text-xs border border-[var(--err)] bg-[var(--err-soft)] text-[var(--err)] font-semibold"
                  >
                    <X className="h-3.5 w-3.5" /> 判为答错
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Chapter Accuracy Breakdown */}
      <section className="tiyan-card p-5 space-y-3">
        <h2 className="tiyan-heading text-lg font-bold">分章节正确率诊断</h2>
        <div className="space-y-2.5">
          {report.chapters.map((ch) => (
            <div key={ch.chapter} className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="font-medium">{ch.chapter}</span>
                <span className="text-[var(--text-soft)]">
                  {ch.correct}/{ch.graded} 正确（{ch.accuracy}%）
                </span>
              </div>
              <div className="h-2 rounded-full bg-[var(--bg-sunken)] overflow-hidden">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${ch.accuracy}%`,
                    backgroundColor:
                      ch.accuracy >= 80 ? 'var(--ok)' : ch.accuracy >= 60 ? 'var(--warn)' : 'var(--err)',
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Wrong Items List + Slow-Wrong Highlights */}
      <section className="tiyan-card p-5 space-y-3">
        <h2 className="tiyan-heading text-lg font-bold">
          答错清单（{wrongItems.length} 题 · 点击直达单题精览）
        </h2>
        {wrongItems.length === 0 ? (
          <p className="text-sm text-[var(--ok)]">
            {unansweredCount > 0
              ? '本卷没有答错的题；未作答的题不计入错题，可稍后单独练习。'
              : '本卷暂无错题，稳如磐石！'}
          </p>
        ) : (
          <div className="space-y-2.5">
            {wrongItems.map((it) => (
              <div
                key={it.question.id}
                onClick={() => navigate(`/questions/${it.question.id}`)}
                className="p-4 rounded-xl border border-[var(--line)] hover:border-[var(--accent)] cursor-pointer transition space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-[var(--err)]">
                      你选：{it.userAnswer || '未答'}
                    </span>
                    <span className="font-mono font-bold text-[var(--ok)]">
                      正解：{it.question.answer}
                    </span>
                    {slowSet.has(it.question.id) && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--warn-soft)] text-[var(--warn)] font-semibold">
                        <Clock className="h-3 w-3" /> 耗时异常 ({Math.round(it.durationMs / 1000)}s)
                      </span>
                    )}
                  </div>
                  <span className="text-[var(--text-faint)]">{it.question.chapter}</span>
                </div>
                <div className="text-sm line-clamp-2">
                  <RichText content={it.question.stem} allowDisplay={false} />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
