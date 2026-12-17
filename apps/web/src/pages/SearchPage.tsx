import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import type { QuestionDto } from '@tiyan/shared';
import { RichText } from '../components/RichText';
import { api } from '../lib/api';

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [hits, setHits] = useState<(QuestionDto & { bankName: string })[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const q = params.get('q')?.trim() ?? '';
    setQuery(q);
    if (!q) {
      setHits([]);
      return;
    }
    setLoading(true);
    api
      .search(q, 100)
      .then(setHits)
      .finally(() => setLoading(false));
  }, [params]);

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-8 py-6 space-y-5">
      <h1 className="tiyan-heading text-2xl font-bold">全库检索</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setParams(query.trim() ? { q: query.trim() } : {});
        }}
        className="flex gap-2"
      >
        <div className="relative flex-1">
          <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-faint)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="跨题库搜索题干、选项、解析或章节…"
            className="tiyan-input w-full pl-9 text-sm"
          />
        </div>
        <button type="submit" className="tiyan-btn tiyan-btn-primary px-5 text-sm">
          搜索
        </button>
      </form>

      {loading && <div className="text-sm text-[var(--text-faint)]">检索中…</div>}
      {!loading && params.get('q') && hits.length === 0 && (
        <div className="tiyan-card p-8 text-center text-sm text-[var(--text-faint)]">
          未找到与「{params.get('q')}」相关的题目
        </div>
      )}

      <div className="space-y-3">
        {hits.map((h) => (
          <div
            key={h.id}
            onClick={() => navigate(`/questions/${h.id}`)}
            className="tiyan-card p-4 cursor-pointer hover:border-[var(--accent)] transition space-y-1.5"
          >
            <div className="flex items-center justify-between text-xs text-[var(--text-faint)]">
              <span>
                {h.bankName} {h.chapter ? `· ${h.chapter}` : ''}
              </span>
              <span>#{h.orderInBank}</span>
            </div>
            <div className="text-sm line-clamp-2">
              <RichText content={h.stem} allowDisplay={false} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
