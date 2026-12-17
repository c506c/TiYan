import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bookmark,
  CheckCircle2,
  Flag,
  Play,
  RotateCcw,
  Scissors,
  Shuffle,
  Trash2,
} from 'lucide-react';
import type { QuestionDto } from '@tiyan/shared';
import { RichText } from '../components/RichText';
import { api } from '../lib/api';

type TabKey = 'unmastered' | 'mastered' | 'flagged' | 'favorites' | 'killed';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'unmastered', label: '未掌握错题' },
  { key: 'flagged', label: '重点标红' },
  { key: 'mastered', label: '已掌握' },
  { key: 'favorites', label: '收藏夹' },
  { key: 'killed', label: '斩题墙' },
];

export function WrongbookPage() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<TabKey>('unmastered');
  const [counts, setCounts] = useState<Record<TabKey, number>>({
    unmastered: 0,
    mastered: 0,
    flagged: 0,
    favorites: 0,
    killed: 0,
  });
  const [items, setItems] = useState<(QuestionDto & { bankName: string })[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async (t: TabKey) => {
    setLoading(true);
    try {
      const res = await api.getWrongbook(t);
      setCounts(res.counts);
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(tab);
  }, [tab]);

  // Group items by bankId
  const grouped = new Map<number, { bankName: string; items: (QuestionDto & { bankName: string })[] }>();
  for (const it of items) {
    const g = grouped.get(it.bankId) ?? { bankName: it.bankName, items: [] };
    g.items.push(it);
    grouped.set(it.bankId, g);
  }

  const launchGroup = (bankId: number, qs: QuestionDto[], mode: 'SEQUENTIAL' | 'RANDOM') => {
    navigate(`/study/${bankId}/${mode}`, {
      state: {
        filter: { questionIds: qs.map((q) => q.id) },
        isRebrush: tab === 'unmastered' || tab === 'flagged',
      },
    });
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-8 py-6 space-y-6">
      <div>
        <p className="text-xs uppercase tracking-[0.2em] text-[var(--text-faint)] mb-1">
          Mistake Ledger · 错题手札
        </p>
        <h1 className="tiyan-heading text-3xl font-bold">错题本与斩题墙</h1>
      </div>

      {/* 5 Views Switcher */}
      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`px-3.5 py-2 rounded-[var(--radius-pill)] text-sm font-medium border transition cursor-pointer ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold'
                  : 'border-[var(--line-strong)] bg-[var(--bg-surface)] text-[var(--text-soft)] hover:bg-[var(--bg-sunken)]'
              }`}
            >
              {t.label}{' '}
              <span className="font-mono text-xs opacity-75">({counts[t.key]})</span>
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="text-sm text-[var(--text-faint)]">整理手札中…</div>
      ) : items.length === 0 ? (
        <div className="tiyan-card p-10 text-center text-sm text-[var(--text-faint)]">
          当前分组空空如也。
        </div>
      ) : (
        <div className="space-y-6">
          {[...grouped.entries()].map(([bankId, grp]) => (
            <section key={bankId} className="tiyan-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--line)]">
                <div>
                  <h2 className="tiyan-heading text-lg font-bold">{grp.bankName}</h2>
                  <span className="text-xs text-[var(--text-faint)]">{grp.items.length} 题</span>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => launchGroup(bankId, grp.items, 'SEQUENTIAL')}
                    className="tiyan-btn tiyan-btn-primary px-3.5 py-1.5 text-xs"
                  >
                    <Play className="h-3.5 w-3.5" /> 全部重刷
                  </button>
                  <button
                    type="button"
                    onClick={() => launchGroup(bankId, grp.items, 'RANDOM')}
                    className="tiyan-btn tiyan-btn-ghost px-3.5 py-1.5 text-xs"
                  >
                    <Shuffle className="h-3.5 w-3.5" /> 随机抽检
                  </button>
                </div>
              </div>

              <div className="space-y-2.5">
                {grp.items.map((q) => (
                  <div
                    key={q.id}
                    className="p-3.5 rounded-xl border border-[var(--line)] hover:border-[var(--line-strong)] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div
                      onClick={() => navigate(`/questions/${q.id}`)}
                      className="min-w-0 flex-1 cursor-pointer space-y-1"
                    >
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {q.rebrushFailed && (
                          <span className="px-2 py-0.5 rounded-full bg-[var(--err-soft)] text-[var(--err)] font-semibold">
                            重刷又错 · 优先攻克
                          </span>
                        )}
                        {q.wrongFlagged && (
                          <span className="px-2 py-0.5 rounded-full bg-[var(--warn-soft)] text-[var(--warn)] font-semibold">
                            重点
                          </span>
                        )}
                        {q.killed && tab === 'favorites' && (
                          <span className="px-2 py-0.5 rounded-full bg-[var(--bg-sunken)] text-[var(--text-faint)]">
                            已斩
                          </span>
                        )}
                        {q.wrongCount ? (
                          <span className="text-[var(--text-faint)]">错 {q.wrongCount} 次</span>
                        ) : null}
                        {q.chapter && <span className="text-[var(--text-faint)]">{q.chapter}</span>}
                      </div>
                      <div className="text-sm line-clamp-2">
                        <RichText content={q.stem} allowDisplay={false} />
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {tab === 'killed' ? (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.toggleKill(q.id);
                            await load(tab);
                          }}
                          className="tiyan-btn tiyan-btn-ghost px-3 py-1.5 text-xs"
                        >
                          <RotateCcw className="h-3.5 w-3.5" /> 恢复出墙
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            title={q.wrongFlagged ? '取消重点' : '标记重点'}
                            onClick={async () => {
                              await api.updateWrongRecord(q.id, { flagged: !q.wrongFlagged });
                              await load(tab);
                            }}
                            className={`p-1.5 rounded-lg hover:bg-[var(--bg-sunken)] ${
                              q.wrongFlagged ? 'text-[var(--warn)]' : 'text-[var(--text-faint)]'
                            }`}
                          >
                            <Flag className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            title={q.favorite ? '取消收藏' : '收藏'}
                            onClick={async () => {
                              await api.toggleFavorite(q.id);
                              await load(tab);
                            }}
                            className={`p-1.5 rounded-lg hover:bg-[var(--bg-sunken)] ${
                              q.favorite ? 'text-[var(--warn)]' : 'text-[var(--text-faint)]'
                            }`}
                          >
                            <Bookmark className="h-4 w-4" />
                          </button>
                          {tab !== 'favorites' && (
                            <button
                              type="button"
                              title={q.wrongMastered ? '标为未掌握' : '标为已掌握'}
                              onClick={async () => {
                                await api.updateWrongRecord(q.id, { mastered: !q.wrongMastered });
                                await load(tab);
                              }}
                              className={`p-1.5 rounded-lg hover:bg-[var(--bg-sunken)] ${
                                q.wrongMastered ? 'text-[var(--ok)]' : 'text-[var(--text-faint)]'
                              }`}
                            >
                              <CheckCircle2 className="h-4 w-4" />
                            </button>
                          )}
                          <button
                            type="button"
                            title="斩题"
                            onClick={async () => {
                              await api.toggleKill(q.id);
                              await load(tab);
                            }}
                            className="p-1.5 rounded-lg text-[var(--text-faint)] hover:text-[var(--err)] hover:bg-[var(--err-soft)]"
                          >
                            <Scissors className="h-4 w-4" />
                          </button>
                          {tab !== 'favorites' && (
                            <button
                              type="button"
                              title="从错题本移除"
                              onClick={async () => {
                                await api.updateWrongRecord(q.id, { remove: true });
                                await load(tab);
                              }}
                              className="p-1.5 rounded-lg text-[var(--text-faint)] hover:text-[var(--err)]"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
