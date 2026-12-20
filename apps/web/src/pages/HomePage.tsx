import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Archive,
  BookOpen,
  ClipboardCheck,
  FileUp,
  FolderPlus,
  Layers,
  Pin,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import type { BankDto } from '@tiyan/shared';
import { api, type StatsOverviewDto } from '../lib/api';
import { OnboardingCard } from '../components/OnboardingCard';

const SPINE_COLORS = ['#D97757', '#3F6B4A', '#2C5E8A', '#8E5A3C', '#6B4C8C', '#B37E20'];

export function HomePage() {
  const navigate = useNavigate();
  const [banks, setBanks] = useState<BankDto[]>([]);
  const [stats, setStats] = useState<StatsOverviewDto | null>(null);
  const [latest, setLatest] = useState<Awaited<ReturnType<typeof api.getLatestProgress>>>(null);
  const [unfinishedExam, setUnfinishedExam] = useState<
    Awaited<ReturnType<typeof api.listExams>>[number] | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [providerCount, setProviderCount] = useState(0);
  const [onboardingDismissed, setOnboardingDismissed] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  // Create Group modal
  const [groupModal, setGroupModal] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [groupColor, setGroupColor] = useState(SPINE_COLORS[1]);
  const [selectedChildIds, setSelectedChildIds] = useState<number[]>([]);

  // Quick create empty bank modal
  const [newBankModal, setNewBankModal] = useState(false);
  const [newBankName, setNewBankName] = useState('');
  const [newBankColor, setNewBankColor] = useState(SPINE_COLORS[0]);

  const reload = async () => {
    setLoading(true);
    try {
      const [b, s, l, providers, settings, exams] = await Promise.all([
        api.listBanks(),
        api.getStatsOverview(8).catch(() => null),
        api.getLatestProgress().catch(() => null),
        api.listProviders().catch(() => []),
        api.getSettings().catch(() => null),
        api.listExams().catch(() => []),
      ]);
      setBanks(b);
      setStats(s);
      setLatest(l);
      setProviderCount(providers.length);
      setOnboardingDismissed(settings?.onboardingDismissed ?? true);
      setUnfinishedExam(exams.find((e) => e.status === 'IN_PROGRESS') ?? null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  // Global clipboard paste shortcut on Home -> jump directly to Import with pasted text
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const text = e.clipboardData?.getData('text/plain')?.trim();
      if (text && text.length >= 20) {
        navigate('/import', { state: { pastedText: text } });
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [navigate]);

  const handleSeedSample = async () => {
    setSeeding(true);
    try {
      await api.seedSampleBank();
      await reload();
    } finally {
      setSeeding(false);
    }
  };

  const handleCreateGroup = async () => {
    if (!groupName.trim() || selectedChildIds.length === 0) return;
    await api.createGroup({
      name: groupName.trim(),
      accentColor: groupColor,
      childIds: selectedChildIds,
    });
    setGroupModal(false);
    setGroupName('');
    setSelectedChildIds([]);
    await reload();
  };

  const handleCreateEmptyBank = async () => {
    if (!newBankName.trim()) return;
    const created = await api.createBank({ name: newBankName.trim(), accentColor: newBankColor });
    setNewBankModal(false);
    setNewBankName('');
    navigate(`/banks/${created.id}/editor`);
  };

  const activeBanks = banks.filter((b) => !b.archived);
  const archivedBanks = banks.filter((b) => b.archived);
  const standaloneBanks = activeBanks.filter((b) => !b.isGroup);
  const pinnedBanks = activeBanks.filter((b) => b.pinned);
  const regularBanks = activeBanks.filter((b) => !b.pinned);

  const renderBookCard = (b: BankDto) => {
    const pct = b.questionCount > 0 ? Math.round(((b.answeredCount ?? 0) / b.questionCount) * 100) : 0;
    const ansCov =
      b.questionCount > 0 ? Math.round(((b.answerCoverageCount ?? 0) / b.questionCount) * 100) : 0;
    const spineColor = b.accentColor || 'var(--accent)';

    return (
      <div
        key={b.id}
        onClick={() => navigate(`/banks/${b.id}`)}
        className="tiyan-card tiyan-book-card cursor-pointer flex flex-col justify-between p-5 pl-6 group"
      >
        {/* Left Tactile Book Spine Stripe */}
        <div
          className="absolute left-0 top-0 bottom-0 w-2"
          style={{ backgroundColor: spineColor }}
        />

        <div>
          <div className="flex items-start justify-between gap-2 mb-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              {b.isGroup && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--ok-soft)] text-[var(--ok)]">
                  <Layers className="h-3 w-3" /> 题库组 · {b.childIds?.length ?? 0}册
                </span>
              )}
              {b.groupId && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-sunken)] text-[var(--text-faint)]">
                  已入组
                </span>
              )}
              {b.pinned && (
                <span className="inline-flex items-center gap-0.5 text-[11px] text-[var(--accent)]">
                  <Pin className="h-3 w-3" /> 案头
                </span>
              )}
            </div>

            {/* Subtle editorial seal showing mastery progress */}
            <div
              className="text-[11px] font-serif font-bold px-2 py-0.5 rounded border shrink-0"
              style={{
                borderColor: pct >= 80 ? 'var(--ok)' : 'var(--line-strong)',
                color: pct >= 80 ? 'var(--ok)' : 'var(--text-soft)',
              }}
            >
              {pct}%
            </div>
          </div>

          <h3 className="tiyan-heading text-lg font-bold leading-snug mb-1.5 group-hover:text-[var(--accent-deep)] transition">
            {b.name}
          </h3>
          {b.note && (
            <p className="text-xs text-[var(--text-soft)] line-clamp-2 mb-3">{b.note}</p>
          )}
        </div>

        <div className="pt-3 border-t border-[var(--line)] space-y-2.5">
          <div className="flex items-center justify-between text-xs text-[var(--text-faint)]">
            <span>共 {b.questionCount} 题 · 已刷 {b.answeredCount ?? 0}</span>
            <span>答案覆盖 {ansCov}%</span>
          </div>

          <div className="h-1.5 w-full rounded-full bg-[var(--bg-sunken)] overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{ width: `${pct}%`, backgroundColor: spineColor }}
            />
          </div>

          <div
            className="flex items-center justify-between pt-1 opacity-80 group-hover:opacity-100"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => navigate(`/study/${b.id}/SEQUENTIAL`)}
              className="text-xs font-medium text-[var(--accent-deep)] hover:underline inline-flex items-center gap-1"
            >
              <Play className="h-3 w-3" /> 直接开刷
            </button>
            <div className="flex items-center gap-1">
              <button
                type="button"
                title={b.pinned ? '取消置顶' : '置顶到案头'}
                onClick={async () => {
                  await api.updateBank(b.id, { pinned: !b.pinned });
                  await reload();
                }}
                className={`p-1.5 rounded-md hover:bg-[var(--bg-sunken)] ${
                  b.pinned ? 'text-[var(--accent)]' : 'text-[var(--text-faint)]'
                }`}
              >
                <Pin className="h-3.5 w-3.5" />
              </button>
              {b.isGroup ? (
                <button
                  type="button"
                  title="拆分题库组（保留全部子题库）"
                  onClick={async () => {
                    if (!confirm(`确定拆分「${b.name}」吗？子题库与刷题记录均完好保留。`)) return;
                    await api.splitGroup(b.id);
                    await reload();
                  }}
                  className="p-1.5 rounded-md text-[var(--text-faint)] hover:text-[var(--warn)] hover:bg-[var(--bg-sunken)]"
                >
                  <Unlink className="h-3.5 w-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  title={b.archived ? '取消归档' : '收入归档匣'}
                  onClick={async () => {
                    await api.updateBank(b.id, { archived: !b.archived });
                    await reload();
                  }}
                  className="p-1.5 rounded-md text-[var(--text-faint)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-sunken)]"
                >
                  <Archive className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                title="删除"
                onClick={async () => {
                  if (!confirm(`确定删除「${b.name}」吗？${b.isGroup ? '（子题库不会被删除）' : '该操作不可撤销。'}`))
                    return;
                  await api.deleteBank(b.id);
                  await reload();
                }}
                className="p-1.5 rounded-md text-[var(--text-faint)] hover:text-[var(--err)] hover:bg-[var(--err-soft)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-7">
      {/* Editorial Desk Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.22em] text-[var(--text-faint)] mb-1">
            Editorial Study Desk · 书案研题
          </p>
          <h1 className="tiyan-heading text-3xl sm:text-4xl font-bold">题匣书架</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setNewBankModal(true)}
            className="tiyan-btn tiyan-btn-ghost px-3.5 py-2 text-sm"
          >
            <Plus className="h-4 w-4" /> 空白题册
          </button>
          {standaloneBanks.length >= 2 && (
            <button
              type="button"
              onClick={() => setGroupModal(true)}
              className="tiyan-btn tiyan-btn-ghost px-3.5 py-2 text-sm"
            >
              <FolderPlus className="h-4 w-4" /> 组合题库组
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate('/import')}
            className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm"
          >
            <FileUp className="h-4 w-4" /> 导入题库
          </button>
        </div>
      </div>

      {/* Desk Quick-Status & Resume Ribbon */}
      <div className="tiyan-card p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-6">
          <div>
            <div className="text-xs text-[var(--text-faint)]">今日已刷</div>
            <div className="tiyan-heading text-2xl font-bold">
              {stats?.todayAttempts ?? 0}
              <span className="text-xs font-normal text-[var(--text-faint)] ml-1">题</span>
            </div>
          </div>
          <div className="h-8 w-px bg-[var(--line)] hidden sm:block" />
          <div>
            <div className="text-xs text-[var(--text-faint)]">今日研习时长</div>
            <div className="tiyan-heading text-2xl font-bold">
              {Math.round((stats?.todayDurationMs ?? 0) / 60000)}
              <span className="text-xs font-normal text-[var(--text-faint)] ml-1">分钟</span>
            </div>
          </div>
          <div className="h-8 w-px bg-[var(--line)] hidden sm:block" />
          <div>
            <div className="text-xs text-[var(--text-faint)]">累计题数 / 正确率</div>
            <div className="tiyan-heading text-2xl font-bold">
              {stats?.totalAttempts ?? 0}
              <span className="text-sm font-normal text-[var(--ok)] ml-2">
                {stats?.overallAccuracy ?? 0}%
              </span>
            </div>
          </div>
        </div>

        {latest ? (
          <button
            type="button"
            onClick={() =>
              navigate(`/study/${latest.bankId}/${latest.mode}`, {
                state: { filter: latest.filter },
              })
            }
            className="tiyan-btn tiyan-btn-primary px-4 py-2.5 text-sm shrink-0"
          >
            <Play className="h-4 w-4" />
            <span>
              续刷「{latest.bankName}」第 {latest.currentIndex + 1}/{Math.max(1, latest.total)} 题
            </span>
          </button>
        ) : (
          <div className="text-xs text-[var(--text-faint)]">
            小技巧：在此页直接 <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-sunken)]">Ctrl+V</kbd> 粘贴题目即可导入，或按{' '}
            <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-sunken)]">Ctrl+K</kbd> 呼出命令台
          </div>
        )}
      </div>

      {/* Unfinished Exam Draft Prompt */}
      {unfinishedExam && (
        <div
          className="tiyan-card p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          style={{ borderColor: 'var(--warn)', backgroundColor: 'var(--warn-soft)' }}
        >
          <div className="flex items-start gap-3 min-w-0">
            <span
              className="h-9 w-9 rounded-lg flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--warn)' }}
            >
              <ClipboardCheck className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-bold">有一场模拟考尚未交卷</div>
              <div className="text-xs text-[var(--text-soft)] mt-0.5">
                {unfinishedExam.bankName} · 已答 {unfinishedExam.answeredCount}/{unfinishedExam.totalCount} 题
                {unfinishedExam.durationMs > 0
                  ? ` · 已用时 ${Math.max(1, Math.round(unfinishedExam.durationMs / 60000))} 分钟`
                  : ''}
                {' '}· 草稿已自动保存
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate(`/exam/${unfinishedExam.id}`)}
            className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm shrink-0"
          >
            <Play className="h-4 w-4" /> 继续作答
          </button>
        </div>
      )}

      {/* Cold-Start Empty State */}
      {!loading && banks.length === 0 && (
        <div className="tiyan-card p-10 text-center space-y-5 max-w-2xl mx-auto">
          <div
            className="mx-auto h-14 w-14 rounded-2xl flex items-center justify-center font-serif text-2xl font-bold border-2"
            style={{
              borderColor: 'var(--accent)',
              backgroundColor: 'var(--accent-soft)',
              color: 'var(--accent-deep)',
            }}
          >
            砚
          </div>
          <div className="space-y-2">
            <h2 className="tiyan-heading text-2xl font-bold">书案已备好，放入你的第一册题库</h2>
            <p className="text-sm text-[var(--text-soft)] max-w-md mx-auto">
              支持 Word / PDF / Markdown / 扫描图 / 粘贴文本，以及兼容原版 <code>.json</code> 与{' '}
              <code>.qbk</code> 题库包；也可先载入内置示范题册立刻体验全部功能。
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-3 pt-2">
            <button
              type="button"
              disabled={seeding}
              onClick={handleSeedSample}
              className="tiyan-btn tiyan-btn-primary px-5 py-2.5 text-sm"
            >
              <Sparkles className="h-4 w-4" />
              {seeding ? '正在载入…' : '一键载入示范题册（12 题）'}
            </button>
            <button
              type="button"
              onClick={() => navigate('/import')}
              className="tiyan-btn tiyan-btn-ghost px-5 py-2.5 text-sm"
            >
              <FileUp className="h-4 w-4" /> 导入我的题库
            </button>
          </div>
        </div>
      )}

      {!loading && (
        <OnboardingCard
          bankCount={banks.length}
          providerCount={providerCount}
          totalAttempts={stats?.totalAttempts ?? 0}
          dismissed={onboardingDismissed}
          bankId={banks[0]?.id ?? null}
          onDismissed={() => setOnboardingDismissed(true)}
        />
      )}

      {/* Pinned Desk Shelf */}
      {pinnedBanks.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[var(--text-faint)]">
            <Pin className="h-3.5 w-3.5 text-[var(--accent)]" /> 案头常刷
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {pinnedBanks.map(renderBookCard)}
          </div>
        </section>
      )}

      {/* Regular Shelf */}
      {regularBanks.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[var(--text-faint)]">
            <BookOpen className="h-3.5 w-3.5" /> 全部题匣
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {regularBanks.map(renderBookCard)}
          </div>
        </section>
      )}

      {/* Archived Toggle */}
      {archivedBanks.length > 0 && (
        <section className="space-y-3 pt-2">
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            className="text-xs font-medium text-[var(--text-faint)] hover:text-[var(--text-ink)] inline-flex items-center gap-1.5"
          >
            <Archive className="h-3.5 w-3.5" />
            {showArchived ? '收起归档匣' : `查看归档匣（${archivedBanks.length} 册）`}
          </button>
          {showArchived && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 opacity-75">
              {archivedBanks.map(renderBookCard)}
            </div>
          )}
        </section>
      )}

      {/* Create Virtual Group Modal */}
      {groupModal && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setGroupModal(false)}
        >
          <div className="tiyan-card w-full max-w-md p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="tiyan-heading text-lg font-bold">新建虚拟题库组</h3>
              <button type="button" onClick={() => setGroupModal(false)}>
                <X className="h-4 w-4 text-[var(--text-faint)]" />
              </button>
            </div>
            <p className="text-xs text-[var(--text-soft)]">
              题库组不搬移题目，随时可拆分；在组内刷题时，错题与统计仍精准归属各子题库。
            </p>
            <input
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="例如：临床执业医师合集"
              className="tiyan-input w-full text-sm"
            />
            <div>
              <div className="text-xs text-[var(--text-faint)] mb-1.5">书脊色条</div>
              <div className="flex gap-2">
                {SPINE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setGroupColor(c)}
                    className={`h-6 w-6 rounded-full border-2 ${
                      groupColor === c ? 'border-[var(--text-ink)] scale-110' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              <div className="text-xs text-[var(--text-faint)]">选择要聚合的子题库</div>
              {standaloneBanks.map((sb) => {
                const checked = selectedChildIds.includes(sb.id);
                return (
                  <label
                    key={sb.id}
                    className="flex items-center gap-2.5 p-2 rounded-lg hover:bg-[var(--bg-sunken)] cursor-pointer text-sm"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedChildIds((prev) =>
                          checked ? prev.filter((x) => x !== sb.id) : [...prev, sb.id],
                        )
                      }
                    />
                    <span className="flex-1 truncate">{sb.name}</span>
                    <span className="text-xs text-[var(--text-faint)]">{sb.questionCount} 题</span>
                  </label>
                );
              })}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setGroupModal(false)}
                className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-sm"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!groupName.trim() || selectedChildIds.length === 0}
                onClick={handleCreateGroup}
                className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm"
              >
                创建题库组
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Empty Bank Modal */}
      {newBankModal && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setNewBankModal(false)}
        >
          <div className="tiyan-card w-full max-w-sm p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="tiyan-heading text-lg font-bold">新建空白题册</h3>
            <input
              autoFocus
              value={newBankName}
              onChange={(e) => setNewBankName(e.target.value)}
              placeholder="输入题册名称…"
              className="tiyan-input w-full text-sm"
              onKeyDown={(e) => e.key === 'Enter' && handleCreateEmptyBank()}
            />
            <div className="flex gap-2">
              {SPINE_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setNewBankColor(c)}
                  className={`h-6 w-6 rounded-full border-2 ${
                    newBankColor === c ? 'border-[var(--text-ink)] scale-110' : 'border-transparent'
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewBankModal(false)}
                className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-sm"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!newBankName.trim()}
                onClick={handleCreateEmptyBank}
                className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm"
              >
                创建并录入
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
