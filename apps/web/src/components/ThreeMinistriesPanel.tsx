import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Scale, ShieldAlert } from 'lucide-react';
import type { QuestionDto } from '@tiyan/shared';
import { api } from '../lib/api';

interface ThreeMinistriesPanelProps {
  question: QuestionDto;
  onUpdated: (q: QuestionDto) => void;
}

export function ThreeMinistriesPanel({ question, onUpdated }: ThreeMinistriesPanelProps) {
  const [showDissents, setShowDissents] = useState(false);
  const [resolving, setResolving] = useState(false);

  const hasConflict = Boolean(
    question.originalAnswer &&
      question.aiAnswer &&
      question.originalAnswer.trim().toUpperCase() !== question.aiAnswer.trim().toUpperCase(),
  );
  const hasCouncil = question.confidence !== null || question.agreement !== null || question.dissent.length > 0;

  if (!hasConflict && !hasCouncil) return null;

  const handleResolve = async (choice: 'original' | 'ai') => {
    setResolving(true);
    try {
      const updated = await api.resolveConflict(question.id, choice);
      onUpdated(updated);
    } finally {
      setResolving(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* Dual-Answer Conflict Comparison Banner ("双卷对照 · 朱笔批定") */}
      {hasConflict && (
        <div className="rounded-xl border-[1.5px] border-[var(--warn)] bg-[var(--warn-soft)] p-3.5 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-bold text-[var(--warn)]">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>双卷对照：AI 合议答案与原题库答案存在分歧（原答案已受保护未覆写）</span>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--line)] p-2.5">
              <div className="text-[var(--text-faint)] mb-0.5">题库原答案</div>
              <div className="font-mono text-base font-bold text-[var(--text-ink)]">
                {question.originalAnswer}
              </div>
            </div>
            <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--accent)] p-2.5">
              <div className="text-[var(--accent-deep)] mb-0.5">AI 建议答案</div>
              <div className="font-mono text-base font-bold text-[var(--accent-deep)]">
                {question.aiAnswer}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={resolving}
              onClick={() => handleResolve('ai')}
              className="tiyan-btn tiyan-btn-primary px-3 py-1.5 text-xs flex-1"
            >
              朱笔采纳 AI 答案 ({question.aiAnswer})
            </button>
            <button
              type="button"
              disabled={resolving}
              onClick={() => handleResolve('original')}
              className="tiyan-btn tiyan-btn-ghost px-3 py-1.5 text-xs flex-1 bg-[var(--bg-surface)]"
            >
              维持原答案 ({question.originalAnswer})
            </button>
          </div>
        </div>
      )}

      {/* Three-Ministries Deliberation Ticket Pavilion ("三省六部 · 会审票亭") */}
      {hasCouncil && (
        <div className="rounded-xl border border-[var(--line-strong)] bg-[var(--bg-sunken)] p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-semibold">
              <Scale className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>三省六部会审票亭</span>
              {question.agreement && (
                <span className="px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--line)] font-mono">
                  一致率 {question.agreement}
                </span>
              )}
            </div>
            {question.confidence !== null && (
              <span
                className="tiyan-seal text-[11px]"
                style={{
                  borderColor: question.confidence >= 85 ? 'var(--ok)' : 'var(--warn)',
                  color: question.confidence >= 85 ? 'var(--ok)' : 'var(--warn)',
                }}
              >
                置信 {question.confidence}%
              </span>
            )}
          </div>

          {question.dissent.length > 0 ? (
            <div>
              <button
                type="button"
                onClick={() => setShowDissents((v) => !v)}
                className="inline-flex items-center gap-1 text-xs text-[var(--accent-deep)] hover:underline"
              >
                {showDissents ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                查看 {question.dissent.length} 份辅部异议票签
              </button>
              {showDissents && (
                <div className="mt-2 space-y-1.5">
                  {question.dissent.map((d, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg bg-[var(--bg-surface)] border border-[var(--line)] p-2.5 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold">
                          {d.providerName}
                          {d.model ? ` (${d.model})` : ''}
                        </span>
                        <span className="font-mono font-bold text-[var(--warn)]">
                          主张：{d.answer}
                        </span>
                      </div>
                      {d.reason && <p className="text-[var(--text-soft)]">{d.reason}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            question.agreement && (
              <div className="flex items-center gap-1.5 text-xs text-[var(--ok)]">
                <CheckCircle2 className="h-3.5 w-3.5" /> 各部合议一致，无异议票签
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}
