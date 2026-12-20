import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Calendar, Clock, Flame, Play, Target } from 'lucide-react';
import { api, type StatsOverviewDto } from '../lib/api';

export function StatsPage() {
  const navigate = useNavigate();
  const [weeks, setWeeks] = useState<8 | 16 | 32>(16);
  const [stats, setStats] = useState<StatsOverviewDto | null>(null);
  const [selectedDay, setSelectedDay] = useState<StatsOverviewDto['heatmap'][number] | null>(null);
  const [milestoneDismissed, setMilestoneDismissed] = useState(false);

  useEffect(() => {
    api.getStatsOverview(weeks).then((s) => {
      setStats(s);
      setSelectedDay(s.heatmap[s.heatmap.length - 1] ?? null);
    });
  }, [weeks]);

  const handleRebrushDay = async (dayKey: string) => {
    const { questionIds } = await api.getDayWrongIds(dayKey);
    if (questionIds.length === 0) return;
    let targetBankId = stats?.bankStats[0]?.bankId ?? null;
    try {
      const firstQ = await api.getQuestion(questionIds[0]);
      if (firstQ?.bankId) targetBankId = firstQ.bankId;
    } catch {
      // Fallback to first valid bank in stats
    }
    if (!targetBankId) return;
    navigate(`/study/${targetBankId}/SEQUENTIAL`, {
      state: { filter: { questionIds }, isRebrush: true },
    });
  };

  if (!stats) {
    return <div className="p-8 text-center text-sm text-[var(--text-faint)]">统计研习轨迹中…</div>;
  }

  const maxAttempts = Math.max(1, ...stats.heatmap.map((d) => d.attempts));

  // 连续打卡：从今天（或昨天，给今天留一次机会）往前数连续有答题的天数
  const active = stats.heatmap.map((d) => d.attempts > 0);
  let currentStreak = 0;
  let startIdx = active.length - 1;
  if (!active[startIdx] && active.length > 1 && active[active.length - 2]) startIdx -= 1;
  if (active[startIdx]) {
    for (let i = startIdx; i >= 0 && active[i]; i--) currentStreak++;
  }
  let bestStreak = 0;
  let run = 0;
  for (const a of active) {
    run = a ? run + 1 : 0;
    if (run > bestStreak) bestStreak = run;
  }
  const activeDays = active.filter(Boolean).length;

  // 轻量里程碑：只给一条不打断的提示，不做勋章墙
  const MILESTONES = [
    { id: 'first', label: '开篇落墨 · 完成第一道题', hit: stats.totalAttempts >= 1 },
    { id: 'q10', label: '渐入佳境 · 累计 10 题', hit: stats.totalAttempts >= 10 },
    { id: 'q100', label: '百题砚耕 · 累计 100 题', hit: stats.totalAttempts >= 100 },
    { id: 'q500', label: '卷帙浩繁 · 累计 500 题', hit: stats.totalAttempts >= 500 },
    { id: 's3', label: '三日不辍 · 连续打卡 3 天', hit: bestStreak >= 3 },
    { id: 's7', label: '七日成习 · 连续打卡 7 天', hit: bestStreak >= 7 },
    { id: 'acc80', label: '运笔有度 · 正确率达 80%', hit: stats.totalAttempts >= 10 && stats.overallAccuracy >= 80 },
  ];
  let seen: string[] = [];
  try {
    seen = JSON.parse(localStorage.getItem('tiyan.achievements.seen') ?? '[]') as string[];
  } catch {
    seen = [];
  }
  const newlyEarned = MILESTONES.filter((m) => m.hit && !seen.includes(m.id));

  // Arrange heatmap into week columns (7 rows per column)
  const columns: StatsOverviewDto['heatmap'][] = [];
  for (let i = 0; i < stats.heatmap.length; i += 7) {
    columns.push(stats.heatmap.slice(i, i + 7));
  }

  const cellOpacity = (cnt: number) => {
    if (cnt === 0) return 0;
    const ratio = cnt / maxAttempts;
    if (ratio < 0.25) return 0.3;
    if (ratio < 0.55) return 0.55;
    if (ratio < 0.8) return 0.78;
    return 1;
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-8 py-6 space-y-6">
      <div>
        <p className="text-xs uppercase tracking-[0.2em] text-[var(--text-faint)] mb-1">
          Study Chronicle · 研习轨迹
        </p>
        <h1 className="tiyan-heading text-3xl font-bold">研习统计与热力图</h1>
      </div>

      {!milestoneDismissed && newlyEarned.length > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--warn)] bg-[var(--warn-soft)] px-4 py-2.5 text-xs">
          <span className="text-[var(--text-soft)]">
            <span className="font-semibold">新的研习印记：</span>
            {newlyEarned.map((m) => m.label).join(' · ')}
          </span>
          <button
            type="button"
            onClick={() => {
              const all = [...new Set([...seen, ...newlyEarned.map((m) => m.id)])];
              try {
                localStorage.setItem('tiyan.achievements.seen', JSON.stringify(all));
              } catch {
                // ignore storage errors
              }
              setMilestoneDismissed(true);
            }}
            className="shrink-0 font-semibold text-[var(--warn)] hover:underline"
          >
            知道了
          </button>
        </div>
      )}

      {/* Hero Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="tiyan-card p-5 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-[var(--text-faint)]">
            <Flame className="h-3.5 w-3.5 text-[var(--accent)]" /> 今日刷题
          </div>
          <div className="tiyan-heading text-3xl font-bold">{stats.todayAttempts}</div>
          <div className="text-xs text-[var(--text-soft)]">累计 {stats.totalAttempts} 题</div>
        </div>
        <div className="tiyan-card p-5 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-[var(--text-faint)]">
            <Clock className="h-3.5 w-3.5 text-[var(--ok)]" /> 今日时长
          </div>
          <div className="tiyan-heading text-3xl font-bold">
            {Math.round(stats.todayDurationMs / 60000)}
            <span className="text-sm font-normal ml-1">分</span>
          </div>
          <div className="text-xs text-[var(--text-soft)]">
            累计 {Math.round(stats.totalDurationMs / 60000)} 分钟
          </div>
        </div>
        <div className="tiyan-card p-5 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-[var(--text-faint)]">
            <Target className="h-3.5 w-3.5 text-[var(--ok)]" /> 综合正确率
          </div>
          <div className="tiyan-heading text-3xl font-bold text-[var(--ok)]">
            {stats.overallAccuracy}%
          </div>
          <div className="text-xs text-[var(--text-soft)]">仅计有参考答案题目</div>
        </div>
        <div className="tiyan-card p-5 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-[var(--text-faint)]">
            <Calendar className="h-3.5 w-3.5 text-[var(--accent)]" /> 活跃天数
          </div>
          <div className="tiyan-heading text-3xl font-bold">{activeDays}</div>
          <div className="text-xs text-[var(--text-soft)]">
            近 {weeks} 周内 · 连续 {currentStreak} 天（最长 {bestStreak} 天）
          </div>
        </div>
      </div>

      {/* Interactive 8/16/32-Week Contribution Heatmap */}
      <section className="tiyan-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="tiyan-heading text-lg font-bold">墨迹热力图（悬停或点击日期查看详情）</h2>
          <div className="flex gap-1.5">
            {([8, 16, 32] as const).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setWeeks(w)}
                className={`px-3 py-1 rounded-lg text-xs border transition cursor-pointer ${
                  weeks === w
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold'
                    : 'border-[var(--line-strong)] text-[var(--text-soft)]'
                }`}
              >
                {w} 周
              </button>
            ))}
          </div>
        </div>

        {activeDays <= 1 && stats.bankStats[0]?.bankId && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[var(--bg-sunken)] px-4 py-3">
            <p className="text-xs text-[var(--text-soft)]">
              {activeDays === 0
                ? '墨迹尚未落下：今天刷 1 题，就能点亮第一格。'
                : '已点亮第一格，再刷一天就能连成一条墨线。'}
            </p>
            <button
              type="button"
              onClick={() => navigate(`/study/${stats.bankStats[0].bankId}/SEQUENTIAL`)}
              className="tiyan-btn tiyan-btn-primary px-4 py-1.5 text-xs"
            >
              <Play className="h-3.5 w-3.5" /> 去刷一题
            </button>
          </div>
        )}

        <div className="overflow-x-auto pb-2">
          <div className="inline-flex gap-1">
            {columns.map((col, cIdx) => (
              <div key={cIdx} className="flex flex-col gap-1">
                {col.map((day) => {
                  const op = cellOpacity(day.attempts);
                  const isSel = selectedDay?.dayKey === day.dayKey;
                  return (
                    <button
                      key={day.dayKey}
                      type="button"
                      onMouseEnter={() => setSelectedDay(day)}
                      onClick={() => setSelectedDay(day)}
                      title={`${day.dayKey}：${day.attempts} 题`}
                      className={`h-3.5 w-3.5 rounded-[3px] relative overflow-hidden border transition cursor-pointer ${
                        isSel ? 'border-[var(--text-ink)] scale-125 z-10' : 'border-transparent'
                      }`}
                      style={{ backgroundColor: 'var(--bg-sunken)' }}
                    >
                      {op > 0 && (
                        <span
                          className="absolute inset-0"
                          style={{ backgroundColor: 'var(--accent)', opacity: op }}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>

        {/* Selected Day Inspector */}
        {selectedDay && (
          <div className="rounded-xl bg-[var(--bg-sunken)] p-4 flex flex-wrap items-center justify-between gap-3 text-sm">
            <div className="space-y-0.5">
              <div className="font-mono font-semibold">{selectedDay.dayKey}</div>
              <div className="text-xs text-[var(--text-soft)]">
                作答 {selectedDay.attempts} 题 · 正确 {selectedDay.correct} · 错题 {selectedDay.wrong} · 正确率{' '}
                {selectedDay.accuracy}% · 用时 {Math.round(selectedDay.durationMs / 60000)} 分钟
              </div>
            </div>
            {selectedDay.wrong > 0 && (
              <button
                type="button"
                onClick={() => handleRebrushDay(selectedDay.dayKey)}
                className="tiyan-btn tiyan-btn-primary px-3.5 py-1.5 text-xs"
              >
                <Play className="h-3.5 w-3.5" /> 一键重刷当日错题（{selectedDay.wrong}）
              </button>
            )}
          </div>
        )}
      </section>

      {/* Per-Bank Breakdown */}
      <section className="tiyan-card p-5 space-y-3">
        <h2 className="tiyan-heading text-lg font-bold">分题库研习明细</h2>
        {stats.bankStats.length === 0 ? (
          <p className="text-sm text-[var(--text-faint)]">暂无题库数据。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-[var(--text-faint)] border-b border-[var(--line)]">
                  <th className="py-2 pr-4">题册名称</th>
                  <th className="py-2 pr-4">覆盖进度</th>
                  <th className="py-2 pr-4">总作答</th>
                  <th className="py-2 pr-4">正确率</th>
                  <th className="py-2">单题均时</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {stats.bankStats.map((b) => (
                  <tr
                    key={b.bankId}
                    onClick={() => navigate(`/banks/${b.bankId}`)}
                    className="hover:bg-[var(--bg-sunken)] cursor-pointer"
                  >
                    <td className="py-2.5 pr-4 font-medium">{b.bankName}</td>
                    <td className="py-2.5 pr-4 text-xs text-[var(--text-soft)]">
                      {b.uniqueDone} / {b.questionCount}
                    </td>
                    <td className="py-2.5 pr-4 font-mono">{b.attempts}</td>
                    <td className="py-2.5 pr-4 font-mono text-[var(--ok)]">{b.accuracy}%</td>
                    <td className="py-2.5 font-mono text-xs text-[var(--text-soft)]">
                      {b.avgDurationMs > 0 ? `${(b.avgDurationMs / 1000).toFixed(1)}s` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
