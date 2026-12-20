import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Check,
  Grid3X3,
  MessageSquareText,
  NotebookPen,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Sparkles,
  X,
} from 'lucide-react';
import {
  normalizeText,
  type QuestionDto,
  type StudyFilter,
  type StudyMode,
} from '@tiyan/shared';
import { AskAiDrawer } from '../components/AskAiDrawer';
import { ImageLightbox } from '../components/ImageLightbox';
import { RichText } from '../components/RichText';
import { ThreeMinistriesPanel } from '../components/ThreeMinistriesPanel';
import { useStudyHeartbeat } from '../hooks/useStudyHeartbeat';
import { api, streamSse } from '../lib/api';
import { KEYS } from '../lib/shortcuts';

const MODE_LABELS: Record<StudyMode, string> = {
  SEQUENTIAL: '标准做题',
  SPEED: '速刷模式',
  RECITE: '背题模式',
  RANDOM: '随机巩固',
  EXAM: '测试模式',
};

const TYPE_LABELS: Record<string, string> = {
  SINGLE: '单选题',
  MULTIPLE: '多选题',
  JUDGE: '判断题',
  FILL: '填空题',
  SHORT_ANSWER: '简答题',
  TERM: '名词解释',
};

type DrawerTab = 'analysis' | 'ask' | 'notes' | 'sheet';

export function StudyPage() {
  const { bankId: rawBankId, mode: rawMode } = useParams();
  const bankId = Number(rawBankId);
  const mode = (rawMode as StudyMode) || 'SEQUENTIAL';
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state as { filter?: Partial<StudyFilter>; isRebrush?: boolean } | null) ?? {};
  const [filter, setFilter] = useState<Partial<StudyFilter>>(state.filter ?? {});
  const isRebrush = Boolean(state.isRebrush);

  const [loading, setLoading] = useState(true);
  const [roundId, setRoundId] = useState('');
  const [questions, setQuestions] = useState<QuestionDto[]>([]);
  const [index, setIndex] = useState(0);
  const [finished, setFinished] = useState(false);
  const [roundAnswers, setRoundAnswers] = useState<
    Record<number, { userAnswer: string; correct: boolean | null; assisted?: boolean }>
  >({});

  // 首次进入刷题页的一次性快捷键提示
  const [showShortcutHint, setShowShortcutHint] = useState(false);
  useEffect(() => {
    api
      .getSettings()
      .then((s) => setShowShortcutHint(s?.shortcutHintSeen === false))
      .catch(() => {});
  }, []);
  const dismissShortcutHint = () => {
    setShowShortcutHint(false);
    void api.updateSettings({ shortcutHintSeen: true }).catch(() => {});
  };

  // Per-question interactive state
  const [multiSelected, setMultiSelected] = useState<string[]>([]);
  const [subjectiveInput, setSubjectiveInput] = useState('');
  const [revealed, setRevealed] = useState(false);
  // 本题是否手动点过「提前偷看答案」（与 revealed 分离，避免切题瞬间的旧状态串题）
  const [peeked, setPeeked] = useState(false);
  const [cutting, setCutting] = useState(false);
  const [streak, setStreak] = useState(0);

  // Speed mode auto-advance countdown
  const [speedSeconds, setSpeedSeconds] = useState(2);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [countdownPaused, setCountdownPaused] = useState(false);

  // Split-desk Right "研墨侧牍" drawer
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('analysis');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [noteInput, setNoteInput] = useState('');

  // Deep Solve streaming state
  const [deepSolving, setDeepSolving] = useState(false);
  const [deepReasoning, setDeepReasoning] = useState('');
  const [deepContent, setDeepContent] = useState('');
  const [deepError, setDeepError] = useState<string | null>(null);
  const [useThreeMinistries, setUseThreeMinistries] = useState(false);
  const [reasoningEffort, setReasoningEffort] = useState<'off' | 'low' | 'high' | 'max'>('low');
  const deepAbortRef = useRef<AbortController | null>(null);
  const deepTargetIdRef = useRef<number | null>(null);
  const questionStartRef = useRef<number>(Date.now());
  const touchStartXRef = useRef<number | null>(null);

  useStudyHeartbeat(!loading && !finished && questions.length > 0);

  const loadSession = useCallback(
    async (overrideFilter: Partial<StudyFilter>, reset = false) => {
      setLoading(true);
      try {
        const [session, settings] = await Promise.all([
          api.startStudySession({ bankId, mode, filter: overrideFilter, reset }),
          api.getSettings().catch(() => null),
        ]);
        setRoundId(session.roundId);
        setQuestions(session.questions);
        setIndex(session.currentIndex);
        setRoundAnswers(session.roundAnswers);
        setFinished(false);
        if (settings) {
          setSpeedSeconds(settings.speedSeconds ?? 2);
          setUseThreeMinistries(Boolean(settings.useThreeMinistries));
          setReasoningEffort(settings.defaultReasoningEffort ?? 'low');
        }
      } finally {
        setLoading(false);
      }
    },
    [bankId, mode],
  );

  useEffect(() => {
    void loadSession(filter, false);
  }, [loadSession, filter]);

  const current = questions[index] ?? null;
  const currentRecord = current ? roundAnswers[current.id] : undefined;
  const isAnswered = Boolean(currentRecord);
  const isSubjective = current ? ['FILL', 'SHORT_ANSWER', 'TERM'].includes(current.type) : false;
  const effectiveOptions = current
    ? current.options.length > 0
      ? current.options
      : current.sharedOptions
    : [];

  // Reset transient per-question UI state when switching index
  useEffect(() => {
    questionStartRef.current = Date.now();
    setMultiSelected([]);
    setSubjectiveInput(currentRecord?.userAnswer ?? '');
    setRevealed(mode === 'RECITE' || Boolean(currentRecord));
    setPeeked(false);
    setCountdown(null);
    setCountdownPaused(false);
    setDeepError(null);
    if (deepTargetIdRef.current !== current?.id) {
      deepAbortRef.current?.abort();
      setDeepSolving(false);
      setDeepReasoning('');
      setDeepContent('');
    }
  }, [index, current?.id, mode]);

  const goToIndex = useCallback(
    (nextIdx: number) => {
      setCountdown(null);
      if (nextIdx >= questions.length) {
        setFinished(true);
        return;
      }
      const bounded = Math.max(0, Math.min(questions.length - 1, nextIdx));
      setIndex(bounded);
      void api
        .updateStudyCursor({ bankId, mode, filter, currentIndex: bounded })
        .catch(() => {});
    },
    [bankId, filter, mode, questions.length],
  );

  // Speed-mode countdown timer
  useEffect(() => {
    if (countdown === null || countdownPaused) return;
    if (countdown <= 0) {
      goToIndex(index + 1);
      return;
    }
    const t = setTimeout(() => setCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => clearTimeout(t);
  }, [countdown, countdownPaused, goToIndex, index]);

  const handleSubmitChoice = useCallback(
    async (answerStr: string) => {
      if (!current || isAnswered) return;
      const durationMs = Date.now() - questionStartRef.current;
      // 背题模式默认展开答案；标准模式提前查看答案后再作答——只记为开卷练习，不计入正确率/错题本/掌握度。
      const assisted = mode === 'RECITE' || (!isSubjective && peeked);
      const res = await api.submitAnswer({
        questionId: current.id,
        mode,
        userAnswer: answerStr,
        runId: roundId,
        durationMs,
        isRebrush,
        deferMastered: false,
        assisted,
      });
      setRoundAnswers((prev) => ({
        ...prev,
        [current.id]: {
          userAnswer: answerStr,
          correct: res.correctKnown ? res.correct : null,
          assisted,
        },
      }));
      setRevealed(true);
      if (!assisted && res.correctKnown) {
        setStreak((s) => (res.correct ? s + 1 : 0));
      }
      if (mode === 'SPEED') {
        setCountdown(speedSeconds);
        setCountdownPaused(false);
      }
    },
    [current, isAnswered, isRebrush, isSubjective, mode, peeked, roundId, speedSeconds],
  );

  const handleSelfRate = useCallback(
    async (selfCorrect: boolean) => {
      if (!current || isAnswered) return;
      const durationMs = Date.now() - questionStartRef.current;
      const assisted = mode === 'RECITE';
      await api.submitAnswer({
        questionId: current.id,
        mode,
        userAnswer: subjectiveInput.trim(),
        selfRated: true,
        selfCorrect,
        runId: roundId,
        durationMs,
        isRebrush,
        deferMastered: false,
        assisted,
      });
      setRoundAnswers((prev) => ({
        ...prev,
        [current.id]: { userAnswer: subjectiveInput.trim(), correct: selfCorrect, assisted },
      }));
      setRevealed(true);
      if (!assisted) setStreak((s) => (selfCorrect ? s + 1 : 0));
      if (mode === 'SPEED') {
        setCountdown(speedSeconds);
        setCountdownPaused(false);
      }
    },
    [current, isAnswered, isRebrush, mode, roundId, speedSeconds, subjectiveInput],
  );

  const updateCurrentQuestion = useCallback((updated: QuestionDto) => {
    setQuestions((prev) => prev.map((q) => (q.id === updated.id ? updated : q)));
  }, []);

  const handleToggleFavorite = useCallback(async () => {
    if (!current) return;
    const res = await api.toggleFavorite(current.id);
    updateCurrentQuestion({ ...current, favorite: res.favorite });
  }, [current, updateCurrentQuestion]);

  const handleToggleKill = useCallback(async () => {
    if (!current) return;
    const res = await api.toggleKill(current.id);
    updateCurrentQuestion({ ...current, killed: res.killed });
    if (res.killed) {
      setCutting(true);
      setTimeout(() => {
        setCutting(false);
        goToIndex(index + 1);
      }, 220);
    }
  }, [current, goToIndex, index, updateCurrentQuestion]);

  const handleDeepSolve = async () => {
    if (!current || deepSolving) return;
    if (
      current.deepSolved &&
      !window.confirm(
        '重新深度精讲将再次调用模型并可能产生费用，并覆盖当前解析（旧解析会自动存档到「上一版解析」）。确定继续吗？',
      )
    ) {
      return;
    }
    const targetId = current.id;
    deepTargetIdRef.current = targetId;
    setDeepSolving(true);
    setDeepReasoning('');
    setDeepContent('');
    setDeepError(null);
    setDrawerTab('analysis');
    const controller = new AbortController();
    deepAbortRef.current = controller;

    try {
      await streamSse(
        `/api/ai/deep-solve/${targetId}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ reasoningEffort, useThreeMinistries }),
          signal: controller.signal,
        },
        (evt, data) => {
          if (deepTargetIdRef.current !== targetId) return;
          const d = data as { text?: string; question?: QuestionDto; error?: string };
          if (evt === 'retry') {
            setDeepReasoning('');
            setDeepContent('');
            setDeepError(null);
          } else if (evt === 'reasoning' && d.text) setDeepReasoning((p) => p + d.text);
          else if (evt === 'content' && d.text) setDeepContent((p) => p + d.text);
          else if (evt === 'done' && d.question) {
            updateCurrentQuestion(d.question);
            setDeepContent('');
            setDeepReasoning('');
          } else if (evt === 'error' && d.error) {
            setDeepError(d.error);
          }
        },
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setDeepError((err as Error).message);
      }
    } finally {
      if (deepTargetIdRef.current === targetId) {
        setDeepSolving(false);
      }
    }
  };

  const handleAddNote = async () => {
    if (!current || !noteInput.trim()) return;
    const nextNotes = [
      ...current.notes,
      { id: crypto.randomUUID(), content: noteInput.trim(), createdAt: Date.now() },
    ];
    const updated = await api.updateNotes(current.id, nextNotes);
    updateCurrentQuestion(updated);
    setNoteInput('');
  };

  // Full Desktop Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (finished || !current) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;

      const key = e.key;
      const matches = (list: readonly string[], k: string) =>
        list.some((x) => x === k || x.toLowerCase() === k.toLowerCase());
      if (matches(KEYS.next, key)) {
        e.preventDefault();
        goToIndex(index + 1);
        return;
      }
      if (matches(KEYS.prev, key)) {
        e.preventDefault();
        if (index > 0) goToIndex(index - 1);
        return;
      }
      if (matches(KEYS.favorite, key)) {
        e.preventDefault();
        void handleToggleFavorite();
        return;
      }
      if (matches(KEYS.kill, key)) {
        e.preventDefault();
        void handleToggleKill();
        return;
      }
      if (matches(KEYS.askAi, key)) {
        e.preventDefault();
        setDrawerTab('ask');
        setMobileDrawerOpen(true);
        return;
      }
      if (matches(KEYS.submitOrReveal, key)) {
        e.preventDefault();
        if (current.type === 'MULTIPLE' && !isAnswered && multiSelected.length > 0) {
          void handleSubmitChoice([...multiSelected].sort().join(''));
        } else if (isSubjective && !revealed) {
          setRevealed(true);
        } else if (revealed || isAnswered) {
          goToIndex(index + 1);
        }
        return;
      }

      // 1-6 or A-F option selection
      if (!isAnswered && !isSubjective && effectiveOptions.length > 0) {
        let optIdx = -1;
        if (/^[1-6]$/.test(key)) optIdx = Number(key) - 1;
        else if (/^[a-fA-F]$/.test(key)) optIdx = key.toUpperCase().charCodeAt(0) - 65;

        if (optIdx >= 0 && optIdx < effectiveOptions.length) {
          e.preventDefault();
          const chosenKey = effectiveOptions[optIdx].key;
          if (current.type === 'MULTIPLE') {
            setMultiSelected((prev) =>
              prev.includes(chosenKey) ? prev.filter((x) => x !== chosenKey) : [...prev, chosenKey],
            );
          } else {
            void handleSubmitChoice(chosenKey);
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    current,
    effectiveOptions,
    finished,
    goToIndex,
    handleSubmitChoice,
    handleToggleFavorite,
    handleToggleKill,
    index,
    isAnswered,
    isSubjective,
    multiSelected,
    revealed,
  ]);

  if (loading) {
    return <div className="p-8 text-center text-sm text-[var(--text-faint)]">正在展开书案卷面…</div>;
  }

  if (questions.length === 0) {
    return (
      <div className="max-w-lg mx-auto my-14 tiyan-card p-8 text-center space-y-4">
        <h2 className="tiyan-heading text-xl font-bold">当前筛选范围内没有题目</h2>
        <p className="text-sm text-[var(--text-soft)]">你可以返回题库页放宽筛选条件，或到斩题墙恢复题目。</p>
        <button
          type="button"
          onClick={() => navigate(`/banks/${bankId}`)}
          className="tiyan-btn tiyan-btn-primary px-5 py-2 text-sm"
        >
          返回题库详情
        </button>
      </div>
    );
  }

  // Round Finished View ("本轮完卷")
  if (finished) {
    const entries = Object.entries(roundAnswers);
    const assistedCnt = entries.filter(([, v]) => v.assisted).length;
    const known = entries.filter(([, v]) => !v.assisted && v.correct !== null);
    const okCnt = known.filter(([, v]) => v.correct === true).length;
    const wrongIds = known.filter(([, v]) => v.correct === false).map(([id]) => Number(id));
    const acc = known.length > 0 ? Math.round((okCnt / known.length) * 100) : 0;

    return (
      <div className="max-w-xl mx-auto my-12 px-4">
        <div className="tiyan-card p-8 text-center space-y-6">
          <div
            className="tiyan-seal mx-auto text-lg px-4 py-1.5"
            style={{ borderColor: 'var(--ok)', color: 'var(--ok)' }}
          >
            本轮完卷
          </div>
          <div>
            <h2 className="tiyan-heading text-2xl font-bold">研习小结 · {MODE_LABELS[mode]}</h2>
            <p className="text-sm text-[var(--text-soft)] mt-1">
              共 {questions.length} 题 · 已判分 {known.length} 题 · 正确 {okCnt} 题 · 正确率{' '}
              <strong className="text-[var(--ok)]">{acc}%</strong>
              {assistedCnt > 0 && (
                <span className="block text-xs text-[var(--text-faint)] mt-1">
                  其中 {assistedCnt} 题为背题/查看答案后的开卷练习，不计入正确率与错题本
                </span>
              )}
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => navigate(`/banks/${bankId}`)}
              className="tiyan-btn tiyan-btn-primary px-5 py-2.5 text-sm"
            >
              返回题库
            </button>
            {wrongIds.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const subFilter: Partial<StudyFilter> = { questionIds: wrongIds };
                  setFilter(subFilter);
                  void loadSession(subFilter, true);
                }}
                className="tiyan-btn tiyan-btn-ghost px-5 py-2.5 text-sm border-[var(--err)] text-[var(--err)]"
              >
                刷本轮错题（{wrongIds.length}）
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadSession(filter, true)}
              className="tiyan-btn tiyan-btn-ghost px-4 py-2.5 text-sm"
            >
              <RotateCcw className="h-4 w-4" /> 再刷一轮
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isAssisted = Boolean(currentRecord?.assisted);
  const progressPct = Math.round(((index + 1) / questions.length) * 100);
  const fillHintMatch =
    current.type === 'FILL' && current.answer && subjectiveInput.trim()
      ? normalizeText(current.answer) === normalizeText(subjectiveInput)
      : null;

  const drawerContent = (
    <div className="flex flex-col h-full">
      {/* Drawer Tabs */}
      <div className="grid grid-cols-4 border-b border-[var(--line)] text-xs font-medium shrink-0">
        {(
          [
            { id: 'analysis', label: '精解', icon: Sparkles },
            { id: 'ask', label: '问 AI', icon: MessageSquareText },
            { id: 'notes', label: `手记(${current.notes.length})`, icon: NotebookPen },
            { id: 'sheet', label: '答题卡', icon: Grid3X3 },
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setDrawerTab(id)}
            className={`py-3 flex items-center justify-center gap-1 border-b-2 transition cursor-pointer ${
              drawerTab === id
                ? 'border-[var(--accent)] text-[var(--accent-deep)] font-semibold'
                : 'border-transparent text-[var(--text-faint)] hover:text-[var(--text-ink)]'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Tab Bodies */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {drawerTab === 'analysis' && (
          <>
            {!revealed && !isAnswered ? (
              <div className="text-center py-10 space-y-3">
                <p className="text-xs text-[var(--text-faint)]">作答后自动展开答案与深度解析</p>
                <button
                  type="button"
                  onClick={() => {
                    setPeeked(true);
                    setRevealed(true);
                  }}
                  className="tiyan-btn tiyan-btn-ghost px-3.5 py-1.5 text-xs"
                >
                  提前偷看答案
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Reference Answer Row */}
                <div className="rounded-xl bg-[var(--bg-sunken)] p-3.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] text-[var(--text-faint)]">参考答案</div>
                    <div className="font-mono text-base font-bold text-[var(--ok)]">
                      {current.answer ?? '（暂无参考答案）'}
                    </div>
                  </div>
                  {currentRecord && currentRecord.correct === null && !isAssisted && (
                    <span className="text-[11px] px-2 py-0.5 rounded bg-[var(--warn-soft)] text-[var(--warn)]">
                      无答案 · 不计入错题
                    </span>
                  )}
                </div>

                {revealed && !isAnswered && !isSubjective && (
                  <div className="rounded-lg border border-[var(--warn)] bg-[var(--warn-soft)] px-3 py-2 text-[11px] leading-relaxed text-[var(--warn)]">
                    {mode === 'RECITE'
                      ? '背题模式已展开答案：本题作答仅记为开卷练习，不计入正确率、错题本与掌握度。'
                      : '已提前查看答案：现在作答仅记为开卷练习，不计入正确率、错题本与掌握度。'}
                  </div>
                )}

                {/* Three-Ministries Pavilion & Conflict Resolution */}
                <ThreeMinistriesPanel question={current} onUpdated={updateCurrentQuestion} />

                {/* Deep Solve Live Stream or Saved Analysis */}
                {deepSolving ? (
                  <div className="rounded-xl border border-[var(--accent)] bg-[var(--bg-sunken)] p-3.5 space-y-2 text-sm">
                    <div className="text-xs font-semibold text-[var(--accent-deep)] animate-pulse">
                      AI 正在深度精讲{useThreeMinistries ? '（三省六部并行合议中）' : ''}…
                    </div>
                    {deepReasoning && (
                      <details open className="text-xs text-[var(--text-faint)]">
                        <summary className="cursor-pointer">推理思考过程</summary>
                        <div className="mt-1 whitespace-pre-wrap pl-2 border-l-2 border-[var(--line-strong)]">
                          {deepReasoning}
                        </div>
                      </details>
                    )}
                    {deepContent && <RichText content={deepContent} />}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-[var(--text-faint)]">答案精解</div>
                    {current.analysis ? (
                      <div className="text-sm leading-relaxed">
                        <RichText content={current.analysis} />
                      </div>
                    ) : (
                      <p className="text-xs text-[var(--text-faint)]">暂无解析，可点击下方「AI 深度解题」实时推演。</p>
                    )}
                    {current.previousAnalysis && (
                      <details className="rounded-lg bg-[var(--bg-sunken)] px-3 py-2 text-xs text-[var(--text-soft)]">
                        <summary className="cursor-pointer select-none font-medium">
                          查看上一版解析（覆盖前自动存档）
                        </summary>
                        <div className="mt-2 pt-2 border-t border-[var(--line)] leading-relaxed">
                          <RichText content={current.previousAnalysis} />
                        </div>
                      </details>
                    )}
                  </div>
                )}

                {deepError && (
                  <div className="rounded-lg bg-[var(--err-soft)] text-[var(--err)] px-3 py-2 text-xs">
                    {deepError}
                  </div>
                )}

                {/* Deep Solve + Follow-up CTA Bar */}
                <div className="pt-3 border-t border-[var(--line)] flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={deepSolving}
                    onClick={handleDeepSolve}
                    className="tiyan-btn tiyan-btn-primary px-3.5 py-2 text-xs flex-1"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {current.deepSolved ? '重新深度精讲' : 'AI 深度解题'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerTab('ask')}
                    className="tiyan-btn tiyan-btn-ghost px-3.5 py-2 text-xs"
                  >
                    <MessageSquareText className="h-3.5 w-3.5" /> 追问 AI
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {drawerTab === 'ask' && (
          <AskAiDrawer
            question={current}
            userAnswer={currentRecord?.userAnswer}
            onUpdated={updateCurrentQuestion}
          />
        )}

        {drawerTab === 'notes' && (
          <div className="space-y-3">
            <div className="space-y-2">
              <textarea
                rows={3}
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder="记下口诀、易混点或自己的理解…"
                className="tiyan-input w-full text-sm"
              />
              <button
                type="button"
                disabled={!noteInput.trim()}
                onClick={handleAddNote}
                className="tiyan-btn tiyan-btn-primary px-4 py-1.5 text-xs"
              >
                添加手记
              </button>
            </div>
            <div className="space-y-2">
              {current.notes.map((n) => (
                <div key={n.id} className="rounded-xl bg-[var(--bg-sunken)] p-3 text-sm space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-[var(--text-faint)]">
                    <span>{new Date(n.createdAt).toLocaleString()}</span>
                    <button
                      type="button"
                      onClick={async () => {
                        const updated = await api.updateNotes(
                          current.id,
                          current.notes.filter((x) => x.id !== n.id),
                        );
                        updateCurrentQuestion(updated);
                      }}
                      className="hover:text-[var(--err)]"
                    >
                      删除
                    </button>
                  </div>
                  <RichText content={n.content} />
                </div>
              ))}
            </div>
          </div>
        )}

        {drawerTab === 'sheet' && (
          <div className="space-y-3">
            <div className="text-xs text-[var(--text-faint)]">
              已作答 {Object.keys(roundAnswers).length} / {questions.length} 题（点击题号直跳）
              {Object.values(roundAnswers).some((r) => r.assisted) && (
                <span className="block text-[11px] mt-0.5">
                  其中 {Object.values(roundAnswers).filter((r) => r.assisted).length} 题为开卷练习，不计分
                </span>
              )}
            </div>
            <div className="grid grid-cols-6 gap-1.5">
              {questions.map((q, idx) => {
                const rec = roundAnswers[q.id];
                let style = 'border-[var(--line-strong)] bg-[var(--bg-surface)] text-[var(--text-soft)]';
                if (rec?.assisted) style = 'border-[var(--line-strong)] bg-[var(--bg-sunken)] text-[var(--text-faint)]';
                else if (rec?.correct === true) style = 'border-[var(--ok)] bg-[var(--ok-soft)] text-[var(--ok)]';
                else if (rec?.correct === false) style = 'border-[var(--err)] bg-[var(--err-soft)] text-[var(--err)]';
                else if (rec) style = 'border-[var(--warn)] bg-[var(--warn-soft)] text-[var(--warn)]';
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      goToIndex(idx);
                      setMobileDrawerOpen(false);
                    }}
                    className={`h-9 rounded-lg border text-xs font-mono font-semibold transition ${style} ${
                      idx === index ? 'ring-2 ring-[var(--accent)]' : ''
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col">
      {/* Compact Top Ribbon with Ink-Flow Progress Bar */}
      <div className="sticky top-0 z-10 bg-[var(--bg-glass)] backdrop-blur-md border-b border-[var(--line)]">
        <div className="h-13 px-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => navigate(`/banks/${bankId}`)}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-sunken)] text-[var(--text-soft)]"
              title="返回题库"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <div className="text-xs font-semibold truncate flex items-center gap-1.5">
                <span className="truncate">
                  {MODE_LABELS[mode]} · {index + 1} / {questions.length}
                </span>
                {mode === 'RECITE' && (
                  <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-[var(--warn-soft)] text-[var(--warn)]">
                    开卷练习 · 不计分
                  </span>
                )}
              </div>
              {current.chapter && (
                <div className="text-[11px] text-[var(--text-faint)] truncate">{current.chapter}</div>
              )}
            </div>
            {streak >= 3 && (
              <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--ok-soft)] text-[var(--ok)]">
                墨韵 {streak} 连中
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleFavorite}
              title="收藏 (F)"
              className={`p-2 rounded-lg hover:bg-[var(--bg-sunken)] ${
                current.favorite ? 'text-[var(--warn)]' : 'text-[var(--text-faint)]'
              }`}
            >
              <Bookmark className="h-4 w-4" fill={current.favorite ? 'currentColor' : 'none'} />
            </button>
            <button
              type="button"
              onClick={handleToggleKill}
              title="斩题 (X)"
              className={`p-2 rounded-lg hover:bg-[var(--err-soft)] ${
                current.killed ? 'text-[var(--err)]' : 'text-[var(--text-faint)] hover:text-[var(--err)]'
              }`}
            >
              <Scissors className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setDrawerTab('ask');
                setMobileDrawerOpen(true);
              }}
              className="tiyan-btn tiyan-btn-ghost px-2.5 py-1.5 text-xs"
              title="随题问 AI (I)"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span className="hidden sm:inline">问 AI</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setDrawerTab('sheet');
                setMobileDrawerOpen(true);
              }}
              className="lg:hidden p-2 rounded-lg hover:bg-[var(--bg-sunken)] text-[var(--text-soft)]"
              aria-label="打开研墨侧牍"
            >
              <Grid3X3 className="h-4 w-4" />
            </button>
          </div>
        </div>
        {/* Ink-flow thin progress line */}
        <div className="h-0.5 w-full bg-[var(--bg-sunken)]">
          <div
            className="h-full transition-all duration-300"
            style={{
              width: `${progressPct}%`,
              backgroundColor: streak >= 3 ? 'var(--ok)' : 'var(--accent)',
            }}
          />
        </div>
      </div>

      {showShortcutHint && (
        <div className="px-4 sm:px-8 pt-3">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--accent-soft)] px-4 py-2.5 text-xs">
            <span className="text-[var(--text-soft)]">
              本页支持全键盘操作：数字/字母选选项、方向键翻题、F 收藏、X 斩题、I 问 AI；按
              <kbd className="mx-1 font-mono px-1.5 py-0.5 rounded border border-[var(--line-strong)] bg-[var(--bg-surface)]">?</kbd>
              查看全部快捷键。
            </span>
            <button
              type="button"
              onClick={dismissShortcutHint}
              className="shrink-0 font-semibold text-[var(--accent-deep)] hover:underline"
            >
              知道了
            </button>
          </div>
        </div>
      )}

      {/* Main Split-Desk Grid: Left 68ch Exam Sheet + Right "研墨侧牍" */}
      <div className="flex-1 flex min-h-0">
        {/* Left Exam Paper Column */}
        <div
          className="flex-1 min-w-0 overflow-y-auto px-4 sm:px-8 py-6 pb-24"
          onTouchStart={(e) => {
            touchStartXRef.current = e.touches[0].clientX;
          }}
          onTouchEnd={(e) => {
            if (touchStartXRef.current === null) return;
            const dx = e.changedTouches[0].clientX - touchStartXRef.current;
            touchStartXRef.current = null;
            if (dx < -65) goToIndex(index + 1);
            else if (dx > 65 && index > 0) goToIndex(index - 1);
          }}
        >
          <div
            className={`max-w-[68ch] mx-auto tiyan-card p-6 sm:p-8 space-y-5 ${
              cutting ? 'tiyan-slice-out' : ''
            }`}
          >
            {/* Question Meta Header + Verdict Seal */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-mono font-bold px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent-deep)]">
                  第 {index + 1} 题
                </span>
                <span className="px-2 py-0.5 rounded bg-[var(--bg-sunken)] text-[var(--text-soft)] font-medium">
                  {TYPE_LABELS[current.type] ?? current.type}
                  {current.subtype ? ` · ${current.subtype}型` : ''}
                </span>
                {current.sourcePage != null && (
                  <span className="text-[var(--text-faint)]">P.{current.sourcePage}</span>
                )}
              </div>

              {currentRecord && (isAssisted || currentRecord.correct !== null) && (
                <span
                  className="tiyan-seal text-xs"
                  style={
                    isAssisted
                      ? { borderColor: 'var(--line-strong)', color: 'var(--text-soft)' }
                      : {
                          borderColor: currentRecord.correct ? 'var(--ok)' : 'var(--err)',
                          color: currentRecord.correct ? 'var(--ok)' : 'var(--err)',
                        }
                  }
                >
                  {isAssisted
                    ? '阅 · 已看答案'
                    : currentRecord.correct
                      ? '中 · 答对'
                      : '误 · 记错'}
                </span>
              )}
            </div>

            {/* A3 Shared Clinical / Case Stem */}
            {current.sharedStem && (
              <div className="rounded-xl bg-[var(--bg-sunken)] border-l-[3px] border-[var(--accent)] px-4 py-3 text-sm leading-relaxed">
                <RichText content={current.sharedStem} />
              </div>
            )}

            {/* Main Stem */}
            <div className="text-base sm:text-[17px] leading-relaxed font-medium">
              <RichText content={current.stem} />
            </div>

            {/* Question Images */}
            <ImageLightbox images={current.images} />

            {/* Objective Options (SINGLE / MULTIPLE / JUDGE) */}
            {!isSubjective && effectiveOptions.length > 0 && (
              <div className="space-y-2.5 pt-1">
                {effectiveOptions.map((opt, oIdx) => {
                  const isCorrectOpt =
                    revealed &&
                    Boolean(
                      current.answer &&
                        current.answer.toUpperCase().includes(opt.key.toUpperCase()),
                    );
                  const isChosen =
                    (isAnswered &&
                      currentRecord?.userAnswer.toUpperCase().includes(opt.key.toUpperCase())) ||
                    (!isAnswered && multiSelected.includes(opt.key));
                  const isWrongChosen =
                    isAnswered && !isAssisted && isChosen && !isCorrectOpt && currentRecord?.correct !== null;

                  let cls =
                    'border-[var(--line-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent)] hover:bg-[var(--bg-sunken)]';
                  if (isCorrectOpt) {
                    cls = 'border-[var(--ok)] bg-[var(--ok-soft)] text-[var(--text-ink)]';
                  } else if (isWrongChosen) {
                    cls = 'border-[var(--err)] bg-[var(--err-soft)] text-[var(--text-ink)]';
                  } else if (isChosen) {
                    cls = 'border-[var(--accent)] bg-[var(--accent-soft)]';
                  }

                  return (
                    <button
                      key={opt.key}
                      type="button"
                      disabled={isAnswered}
                      onClick={() => {
                        if (current.type === 'MULTIPLE') {
                          setMultiSelected((prev) =>
                            prev.includes(opt.key)
                              ? prev.filter((x) => x !== opt.key)
                              : [...prev, opt.key],
                          );
                        } else {
                          void handleSubmitChoice(opt.key);
                        }
                      }}
                      className={`w-full text-left px-4 py-3.5 rounded-xl border transition flex items-start gap-3 cursor-pointer disabled:cursor-default ${cls}`}
                    >
                      <span className="h-6 w-6 rounded-md border border-current/25 flex items-center justify-center font-mono text-xs font-bold shrink-0 mt-0.5">
                        {opt.key}
                      </span>
                      <div className="flex-1 text-sm sm:text-[15px] leading-snug">
                        <RichText content={opt.text} allowDisplay={false} />
                      </div>
                      <span className="hidden sm:inline text-[10px] font-mono text-[var(--text-faint)] self-center">
                        {oIdx + 1}
                      </span>
                    </button>
                  );
                })}

                {current.type === 'MULTIPLE' && !isAnswered && (
                  <button
                    type="button"
                    disabled={multiSelected.length === 0}
                    onClick={() => void handleSubmitChoice([...multiSelected].sort().join(''))}
                    className="tiyan-btn tiyan-btn-primary w-full py-2.5 text-sm mt-2"
                  >
                    <Check className="h-4 w-4" /> 提交多选（已选 {[...multiSelected].sort().join('')}）
                  </button>
                )}
              </div>
            )}

            {/* Subjective Input & Self-Grading (FILL / SHORT_ANSWER / TERM) */}
            {isSubjective && (
              <div className="space-y-3 pt-1">
                <textarea
                  rows={current.type === 'FILL' ? 2 : 4}
                  readOnly={isAnswered}
                  value={subjectiveInput}
                  onChange={(e) => setSubjectiveInput(e.target.value)}
                  placeholder={
                    current.type === 'FILL'
                      ? '输入你的填空答案（支持核对后自评）…'
                      : '先构思或输入作答要点，再核对参考答案自评…'
                  }
                  className="tiyan-input w-full text-sm"
                />
                {!revealed ? (
                  <button
                    type="button"
                    onClick={() => setRevealed(true)}
                    className="tiyan-btn tiyan-btn-primary w-full py-2.5 text-sm"
                  >
                    显示参考答案并自评
                  </button>
                ) : (
                  <div className="space-y-3">
                    <div className="rounded-xl bg-[var(--bg-sunken)] p-4 space-y-1.5">
                      <div className="flex items-center justify-between text-xs text-[var(--text-faint)]">
                        <span>参考答案</span>
                        {fillHintMatch !== null && (
                          <span className={fillHintMatch ? 'text-[var(--ok)]' : 'text-[var(--warn)]'}>
                            {fillHintMatch ? '文本规范比对：完全一致' : '文本比对有差异，请自行核对'}
                          </span>
                        )}
                      </div>
                      <div className="text-sm font-medium">
                        <RichText content={current.answer ?? '（暂无参考答案）'} />
                      </div>
                    </div>

                    {!isAnswered && (
                      <div className="grid grid-cols-2 gap-3">
                        <button
                          type="button"
                          onClick={() => void handleSelfRate(true)}
                          className="tiyan-btn py-2.5 text-sm border border-[var(--ok)] bg-[var(--ok-soft)] text-[var(--ok)] font-semibold"
                        >
                          <Check className="h-4 w-4" /> 自评答对
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSelfRate(false)}
                          className="tiyan-btn py-2.5 text-sm border border-[var(--err)] bg-[var(--err-soft)] text-[var(--err)] font-semibold"
                        >
                          <X className="h-4 w-4" /> 自评答错（入错题）
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Mobile Inline Summary of Analysis/Conflict */}
            {(revealed || isAnswered) && (
              <div className="lg:hidden pt-4 border-t border-[var(--line)] space-y-3">
                <ThreeMinistriesPanel question={current} onUpdated={updateCurrentQuestion} />
                {current.analysis && (
                  <div className="rounded-xl bg-[var(--bg-sunken)] p-3.5 text-sm">
                    <RichText content={current.analysis} />
                  </div>
                )}
              </div>
            )}

            {/* Speed Mode Auto-Advance Bar */}
            {countdown !== null && (
              <div className="flex items-center justify-between rounded-xl bg-[var(--accent-soft)] px-4 py-2 text-xs text-[var(--accent-deep)]">
                <span>
                  {countdownPaused
                    ? `已暂停 · 剩余 ${countdown} 秒后自动进入下一题`
                    : `速刷倒计时：${countdown} 秒后自动进入下一题`}
                </span>
                <button
                  type="button"
                  onClick={() => setCountdownPaused((p) => !p)}
                  className="inline-flex items-center gap-1 font-semibold hover:underline"
                >
                  {countdownPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                  {countdownPaused ? '继续' : '暂停'}
                </button>
              </div>
            )}

            {/* Compact Footer Controls */}
            <div className="pt-4 border-t border-[var(--line)] flex items-center justify-between gap-3">
              <button
                type="button"
                disabled={index === 0}
                onClick={() => goToIndex(index - 1)}
                className="tiyan-btn tiyan-btn-ghost px-4 py-2 text-sm shrink-0 whitespace-nowrap"
              >
                <ArrowLeft className="h-4 w-4" /> 上一题
              </button>
              <span className="hidden xl:inline text-[10px] text-[var(--text-faint)] text-center whitespace-nowrap">
                快捷键 1–6 选答 · ←/→ 切题 · F 收藏 · X 斩题 · I 问 AI
              </span>
              <button
                type="button"
                onClick={() => goToIndex(index + 1)}
                className="tiyan-btn tiyan-btn-primary px-5 py-2 text-sm shrink-0 whitespace-nowrap"
              >
                {index === questions.length - 1 ? '完成本轮' : '下一题'} <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Desktop Right Split-Desk "研墨侧牍" Drawer */}
        <aside className="hidden lg:flex w-[390px] xl:w-[430px] shrink-0 border-l border-[var(--line)] bg-[var(--bg-surface)] h-[calc(100vh-54px)] sticky top-[54px] flex-col">
          {drawerContent}
        </aside>
      </div>

      {/* Mobile Bottom Sheet Drawer */}
      {mobileDrawerOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-black/50 flex items-end"
          onClick={() => setMobileDrawerOpen(false)}
        >
          <div
            className="w-full h-[78vh] rounded-t-2xl bg-[var(--bg-surface)] border-t border-[var(--line)] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--line)]">
              <span className="tiyan-heading text-sm font-bold">研墨侧牍</span>
              <button type="button" onClick={() => setMobileDrawerOpen(false)}>
                <X className="h-4 w-4 text-[var(--text-faint)]" />
              </button>
            </div>
            <div className="flex-1 min-h-0">{drawerContent}</div>
          </div>
        </div>
      )}
    </div>
  );
}
