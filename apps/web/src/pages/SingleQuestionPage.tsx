import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Bookmark, Scissors } from 'lucide-react';
import type { QuestionDto } from '@tiyan/shared';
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

export function SingleQuestionPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [q, setQ] = useState<QuestionDto | null>(null);

  useEffect(() => {
    api.getQuestion(Number(id)).then(setQ).catch(() => setQ(null));
  }, [id]);

  if (!q) {
    return <div className="max-w-3xl mx-auto p-6 text-sm text-[var(--text-faint)]">加载题目中…</div>;
  }

  const effectiveOptions = q.options.length > 0 ? q.options : q.sharedOptions;

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-8 py-6 space-y-5">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="inline-flex items-center gap-1.5 text-sm text-[var(--text-soft)] hover:text-[var(--text-ink)]"
        >
          <ArrowLeft className="h-4 w-4" /> 返回
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={async () => {
              const r = await api.toggleFavorite(q.id);
              setQ({ ...q, favorite: r.favorite });
            }}
            className={`tiyan-btn tiyan-btn-ghost px-3 py-1.5 text-xs ${
              q.favorite ? 'border-[var(--warn)] text-[var(--warn)]' : ''
            }`}
          >
            <Bookmark className="h-3.5 w-3.5" /> {q.favorite ? '已收藏' : '收藏'}
          </button>
          <button
            type="button"
            onClick={async () => {
              const r = await api.toggleKill(q.id);
              setQ({ ...q, killed: r.killed });
            }}
            className={`tiyan-btn tiyan-btn-ghost px-3 py-1.5 text-xs ${
              q.killed ? 'border-[var(--err)] text-[var(--err)]' : ''
            }`}
          >
            <Scissors className="h-3.5 w-3.5" /> {q.killed ? '已斩（恢复）' : '斩题'}
          </button>
        </div>
      </div>

      <article className="tiyan-card p-6 sm:p-8 space-y-5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-faint)]">
          <span className="px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold">
            {TYPE_ZH[q.type] ?? q.type}
            {q.subtype ? ` · ${q.subtype}型` : ''}
          </span>
          {q.chapter && <span>{q.chapter}</span>}
          {q.sourcePage != null && <span>原文第 {q.sourcePage} 页</span>}
        </div>

        {q.sharedStem && (
          <div className="p-4 rounded-xl bg-[var(--bg-sunken)] border-l-3 border-[var(--accent)] text-sm">
            <RichText content={q.sharedStem} />
          </div>
        )}

        <div className="text-base sm:text-lg leading-relaxed">
          <RichText content={q.stem} />
        </div>

        <ImageLightbox images={q.images} />

        {effectiveOptions.length > 0 && (
          <div className="space-y-2">
            {effectiveOptions.map((opt) => {
              const isAnswer = q.answer?.toUpperCase().includes(opt.key.toUpperCase());
              return (
                <div
                  key={opt.key}
                  className={`p-3.5 rounded-xl border flex items-start gap-3 text-sm ${
                    isAnswer
                      ? 'border-[var(--ok)] bg-[var(--ok-soft)]'
                      : 'border-[var(--line)] bg-[var(--bg-surface)]'
                  }`}
                >
                  <span className="font-mono font-bold shrink-0">{opt.key}.</span>
                  <RichText content={opt.text} allowDisplay={false} />
                </div>
              );
            })}
          </div>
        )}

        <div className="pt-4 border-t border-[var(--line)] space-y-3">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="font-semibold text-[var(--ok)]">
              参考答案：{q.answer ?? '（暂无）'}
            </span>
            {q.originalAnswer && q.aiAnswer && q.originalAnswer !== q.aiAnswer && (
              <span className="text-xs px-2 py-0.5 rounded bg-[var(--warn-soft)] text-[var(--warn)]">
                AI 建议：{q.aiAnswer}
              </span>
            )}
          </div>
          {q.analysis && (
            <div className="p-4 rounded-xl bg-[var(--bg-sunken)] text-sm">
              <RichText content={q.analysis} />
            </div>
          )}
        </div>
      </article>
    </div>
  );
}
