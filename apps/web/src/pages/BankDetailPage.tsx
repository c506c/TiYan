import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  BookOpen,
  ClipboardCheck,
  Download,
  Edit3,
  FilePlus2,
  Filter,
  Flame,
  History,
  ShieldAlert,
  Shuffle,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { StudyFilter, StudyMode } from '@tiyan/shared';
import { FilterMatrix } from '../components/FilterMatrix';
import { api, type BankDetailDto } from '../lib/api';

const EMPTY_FILTER: StudyFilter = {
  bankIds: [],
  chapters: [],
  types: [],
  subtypes: [],
  status: 'ALL',
  questionIds: [],
};

const MODES: Array<{
  mode: StudyMode;
  title: string;
  desc: string;
  icon: typeof BookOpen;
}> = [
  { mode: 'SEQUENTIAL', title: '标准做题', desc: '即作即判 · 吃透精解', icon: BookOpen },
  { mode: 'SPEED', title: '速刷模式', desc: '自动倒计时翻页 · 考前疾走', icon: Zap },
  { mode: 'RECITE', title: '背题模式', desc: '直接摊开答案与解析', icon: Flame },
  { mode: 'RANDOM', title: '随机巩固', desc: 'A3/B 整组保序乱序抽题', icon: Shuffle },
  { mode: 'EXAM', title: '模拟测试', desc: '整卷计时 · 交卷出手术台报告', icon: ClipboardCheck },
];

export function BankDetailPage() {
  const { id } = useParams();
  const bankId = Number(id);
  const navigate = useNavigate();
  const [detail, setDetail] = useState<BankDetailDto | null>(null);
  const [filter, setFilter] = useState<StudyFilter>(EMPTY_FILTER);
  const [showFilter, setShowFilter] = useState(false);
  const [exportModal, setExportModal] = useState(false);
  const [includeAi, setIncludeAi] = useState(true);
  const [examCount, setExamCount] = useState('');
  const [exams, setExams] = useState<Awaited<ReturnType<typeof api.listExams>>>([]);

  useEffect(() => {
    api.getBankDetail(bankId).then(setDetail).catch(() => setDetail(null));
    api
      .listExams()
      .then((list) => setExams(list.filter((e) => e.bankId === bankId)))
      .catch(() => {});
  }, [bankId]);

  if (!detail) {
    return (
      <div className="max-w-5xl mx-auto p-6 text-sm text-[var(--text-faint)]">
        正在展开题册…
      </div>
    );
  }

  const { bank } = detail;
  const ansPct =
    bank.questionCount > 0 ? Math.round((detail.answerCoverageCount / bank.questionCount) * 100) : 0;
  const aiPct =
    bank.questionCount > 0 ? Math.round((detail.aiCoverageCount / bank.questionCount) * 100) : 0;

  const launchMode = async (mode: StudyMode) => {
    if (mode === 'EXAM') {
      const countNum = examCount.trim() ? Number(examCount.trim()) : undefined;
      if (!countNum && bank.questionCount > 100 && !window.confirm(
        `当前题库共 ${bank.questionCount} 题，未设置抽题数将生成全量试卷。建议先选择抽题数（如 50 题）。仍要继续吗？`,
      )) {
        return;
      }
      const created = await api.createExam({
        bankId,
        filter,
        count: countNum && countNum > 0 ? countNum : undefined,
      });
      navigate(`/exam/${created.id}`);
      return;
    }
    navigate(`/study/${bankId}/${mode}`, { state: { filter } });
  };

  const activeFilterCount =
    filter.bankIds.length +
    filter.chapters.length +
    filter.types.length +
    filter.subtypes.length +
    (filter.status !== 'ALL' ? 1 : 0);

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-8 py-6 space-y-6">
      <button
        type="button"
        onClick={() => navigate('/')}
        className="inline-flex items-center gap-1.5 text-sm text-[var(--text-soft)] hover:text-[var(--text-ink)]"
      >
        <ArrowLeft className="h-4 w-4" /> 返回题匣书架
      </button>

      {/* Bank Header Banner */}
      <div className="tiyan-card p-6 relative overflow-hidden">
        <div
          className="absolute left-0 top-0 bottom-0 w-2"
          style={{ backgroundColor: bank.accentColor || 'var(--accent)' }}
        />
        <div className="pl-2 flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0 flex-1">
            <h1 className="tiyan-heading text-2xl sm:text-3xl font-bold break-words">{bank.name}</h1>
            {bank.note && <p className="text-sm text-[var(--text-soft)]">{bank.note}</p>}
            <div className="flex flex-wrap gap-3 pt-2 text-xs text-[var(--text-soft)]">
              <span>总题数 <strong>{bank.questionCount}</strong></span>
              <span>答案覆盖 <strong>{detail.answerCoverageCount}</strong> ({ansPct}%)</span>
              <span>AI 精解 <strong>{detail.aiCoverageCount}</strong> ({aiPct}%)</span>
              <span>错题 <strong>{detail.wrongCount}</strong></span>
              <span>收藏 <strong>{detail.favoriteCount}</strong></span>
              <span>已斩 <strong>{detail.killedCount}</strong></span>
              {detail.conflictCount > 0 && (
                <span className="text-[var(--warn)] font-semibold">
                  待复核冲突 <strong>{detail.conflictCount}</strong>
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {detail.conflictCount > 0 && (
              <button
                type="button"
                onClick={() => navigate(`/banks/${bankId}/review`)}
                className="tiyan-btn px-3.5 py-2 text-xs border border-[var(--warn)] bg-[var(--warn-soft)] text-[var(--warn)] font-semibold"
              >
                <ShieldAlert className="h-3.5 w-3.5" /> 复核冲突（{detail.conflictCount}）
              </button>
            )}
            {!bank.isGroup && (
              <>
                <button
                  type="button"
                  onClick={() => navigate(`/banks/${bankId}/generate`)}
                  className="tiyan-btn tiyan-btn-primary px-3.5 py-2 text-xs"
                >
                  <Sparkles className="h-3.5 w-3.5" /> AI 批量生成答案
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`/banks/${bankId}/editor`)}
                  className="tiyan-btn tiyan-btn-ghost px-3.5 py-2 text-xs"
                >
                  <Edit3 className="h-3.5 w-3.5" /> 编辑 / 分章
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/import', { state: { targetBankId: bankId, targetBankName: bank.name } })}
                  className="tiyan-btn tiyan-btn-ghost px-3.5 py-2 text-xs"
                >
                  <FilePlus2 className="h-3.5 w-3.5" /> 追加题目
                </button>
                <button
                  type="button"
                  onClick={() => setExportModal(true)}
                  className="tiyan-btn tiyan-btn-ghost px-3.5 py-2 text-xs"
                >
                  <Download className="h-3.5 w-3.5" /> 导出题库
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Multi-Dimensional Filter Toggle & Matrix */}
      <div className="tiyan-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setShowFilter((v) => !v)}
            className="inline-flex items-center gap-2 text-sm font-semibold"
          >
            <Filter className="h-4 w-4 text-[var(--accent)]" />
            多维范围筛选
            {activeFilterCount > 0 && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-deep)]">
                已选 {activeFilterCount} 项
              </span>
            )}
          </button>
          <div className="flex items-center gap-3">
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={() => setFilter(EMPTY_FILTER)}
                className="text-xs text-[var(--text-faint)] hover:text-[var(--err)]"
              >
                重置筛选
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowFilter((v) => !v)}
              className="text-xs text-[var(--accent-deep)] hover:underline"
            >
              {showFilter ? '收起' : '展开配置'}
            </button>
          </div>
        </div>

        {showFilter && (
          <div className="pt-2 border-t border-[var(--line)] space-y-4">
            <FilterMatrix
              childBanks={detail.childBanks}
              chapters={detail.chapters}
              types={detail.types}
              subtypes={detail.subtypes}
              value={filter}
              onChange={setFilter}
            />
          </div>
        )}
      </div>

      {/* 模拟测试抽题配置（常驻，避免默认全量 500+ 题） */}
      <div className="tiyan-card p-4 flex flex-wrap items-center gap-3 text-sm">
        <ClipboardCheck className="h-4 w-4 text-[var(--accent)] shrink-0" />
        <span className="text-[var(--text-soft)]">模拟测试抽题数：</span>
        <div className="flex items-center gap-1.5 flex-wrap">
          {[10, 20, 30, 50, 100].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setExamCount(String(n))}
              className={`px-2.5 py-1 rounded-full text-xs border transition cursor-pointer ${
                examCount === String(n)
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-deep)] font-semibold'
                  : 'border-[var(--line-strong)] text-[var(--text-soft)] hover:border-[var(--accent)]'
              }`}
            >
              {n} 题
            </button>
          ))}
        </div>
        <input
          type="number"
          min={1}
          value={examCount}
          onChange={(e) => setExamCount(e.target.value)}
          placeholder="自定义"
          className="tiyan-input w-20 py-1 text-xs"
          aria-label="自定义抽题数"
        />
        <span className="text-xs text-[var(--text-faint)]">
          {examCount.trim() ? `将抽 ${examCount.trim()} 题` : '留空 = 筛选范围内全量（可能数百题）'}
        </span>
      </div>

      {/* 5 Study & Exam Mode Launchers */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {MODES.map(({ mode, title, desc, icon: Icon }) => (
          <button
            key={mode}
            type="button"
            onClick={() => launchMode(mode)}
            className="tiyan-card p-4 text-left hover:border-[var(--accent)] transition group flex flex-col justify-between gap-3 cursor-pointer"
          >
            <div className="h-9 w-9 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-deep)] flex items-center justify-center group-hover:scale-105 transition">
              <Icon className="h-4 w-4" />
            </div>
            <div>
              <div className="tiyan-heading font-bold text-base">{title}</div>
              <div className="text-xs text-[var(--text-soft)] mt-0.5">{desc}</div>
            </div>
          </button>
        ))}
      </div>

      {/* Mock Exam History & Resumable Drafts */}
      {exams.length > 0 && (
        <section className="tiyan-card p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="tiyan-heading text-lg font-bold inline-flex items-center gap-2">
              <History className="h-4 w-4 text-[var(--accent)]" /> 模拟考试记录
            </h2>
            <span className="text-xs text-[var(--text-faint)]">
              共 {exams.length} 次{exams.length > 8 ? ' · 显示最近 8 次' : ''}
            </span>
          </div>
          <div className="divide-y divide-[var(--line)]">
            {exams.slice(0, 8).map((ex) => {
              const inProgress = ex.status === 'IN_PROGRESS';
              return (
                <div
                  key={ex.id}
                  className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm"
                >
                  <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span
                      className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${
                        inProgress
                          ? 'bg-[var(--warn-soft)] text-[var(--warn)]'
                          : 'bg-[var(--ok-soft)] text-[var(--ok)]'
                      }`}
                    >
                      {inProgress ? '进行中 · 草稿已保存' : '已交卷'}
                    </span>
                    {!inProgress && (
                      <span className="font-bold text-[var(--ok)]">{ex.score} 分</span>
                    )}
                    <span className="text-xs text-[var(--text-faint)]">
                      {new Date(ex.createdAt).toLocaleString('zh-CN', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                        hour12: false,
                      })}
                      {' · '}共 {ex.totalCount} 题 · 已答 {ex.answeredCount} 题 · 用时{' '}
                      {Math.max(1, Math.round(ex.durationMs / 60000))} 分钟
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      navigate(inProgress ? `/exam/${ex.id}` : `/exam-report/${ex.id}`)
                    }
                    className={`tiyan-btn px-3.5 py-1.5 text-xs shrink-0 ${
                      inProgress ? 'tiyan-btn-primary' : 'tiyan-btn-ghost'
                    }`}
                  >
                    {inProgress ? '继续作答' : '查看报告'}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Chapter Directory */}
      {detail.chapters.length > 0 && (
        <section className="tiyan-card p-5 space-y-3">
          <h2 className="tiyan-heading text-lg font-bold">章节目录（点击单章直刷）</h2>
          <div className="divide-y divide-[var(--line)]">
            {detail.chapters.map((ch) => (
              <div
                key={ch.chapter}
                className="py-2.5 flex items-center justify-between gap-3 hover:bg-[var(--bg-sunken)] px-2 rounded-lg transition"
              >
                <div>
                  <div className="text-sm font-medium">{ch.chapter}</div>
                  <div className="text-xs text-[var(--text-faint)]">
                    {ch.count} 题
                    {ch.pageFrom != null ? ` · 原文第 ${ch.pageFrom}–${ch.pageTo} 页` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    navigate(`/study/${bankId}/SEQUENTIAL`, {
                      state: { filter: { ...EMPTY_FILTER, chapters: [ch.chapter] } },
                    })
                  }
                  className="tiyan-btn tiyan-btn-ghost px-3 py-1.5 text-xs"
                >
                  刷本章
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Export Dialog */}
      {exportModal && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setExportModal(false)}
        >
          <div className="tiyan-card w-full max-w-sm p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="tiyan-heading text-lg font-bold">导出标准题库</h3>
            <p className="text-xs text-[var(--text-soft)]">
              双向兼容原版 <code>ShuaBankFile v3</code>：无配图自动导出 <code>.json</code>，含配图自动打包{' '}
              <code>.qbk</code>。
            </p>
            <label className="flex items-start gap-2.5 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={includeAi}
                onChange={(e) => setIncludeAi(e.target.checked)}
                className="mt-1"
              />
              <span>
                包含 AI 生成的答案、解析与三省六部元数据
                <span className="block text-xs text-[var(--text-faint)]">
                  取消勾选时自动剥离 AI 字段，若存在答案冲突将自动还原为原题库答案
                </span>
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setExportModal(false)}
                className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-sm"
              >
                取消
              </button>
              <a
                href={`/api/banks/${bankId}/export?includeAiGenerated=${includeAi}`}
                download
                onClick={() => setExportModal(false)}
                className="tiyan-btn tiyan-btn-primary px-4 py-2 text-sm"
              >
                立即下载
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
