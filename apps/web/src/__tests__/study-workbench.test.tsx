import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QuestionDto } from '@tiyan/shared';
import { AskAiDrawer } from '../components/AskAiDrawer';
import { StudyPage } from '../pages/StudyPage';
import * as apiMod from '../lib/api';
import { api } from '../lib/api';

function makeQuestion(over: Partial<QuestionDto>): QuestionDto {
  return {
    id: 1,
    bankId: 10,
    orderInBank: 1,
    chapter: '第一章',
    type: 'SINGLE',
    subtype: 'A1',
    caseGroupId: null,
    stem: '第一题题干内容',
    sharedStem: null,
    sharedOptions: [],
    options: [
      { key: 'A', text: '选项甲' },
      { key: 'B', text: '选项乙' },
    ],
    sourcePage: 1,
    answer: 'A',
    originalAnswer: null,
    aiAnswer: null,
    answerVerified: true,
    deepSolved: false,
    minimalSolved: false,
    analysis: '标准解析文字',
    aiGenerated: false,
    confidence: null,
    agreement: null,
    dissent: [],
    askChat: [],
    notes: [],
    images: [],
    createdAt: Date.now(),
    ...over,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Split-desk Study Workbench interactions', () => {
  it('handles keyboard shortcut 1 to select option A and ArrowRight to advance to subjective self-grade + conflict adopt', async () => {
    const q1 = makeQuestion({
      id: 1,
      stem: '键盘快捷键测试题',
      answer: 'A',
      originalAnswer: 'A',
      aiAnswer: 'B',
      answerVerified: false,
      agreement: '2/3',
      confidence: 88,
      dissent: [{ providerName: '辅部', answer: 'A', reason: '旧版教材' }],
    });
    const q2 = makeQuestion({
      id: 2,
      orderInBank: 2,
      type: 'FILL',
      stem: '填空主观自评测试题',
      options: [],
      answer: '5.25',
    });

    vi.spyOn(api, 'startStudySession').mockResolvedValue({
      roundId: 'r-1',
      mode: 'SEQUENTIAL',
      currentIndex: 0,
      questions: [q1, q2],
      roundAnswers: {},
    });
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      uiStyle: 'warm_paper',
      darkMode: 'light',
      speedSeconds: 2,
      defaultConcurrency: 3,
      defaultReasoningEffort: 'low',
      useThreeMinistries: false,
      reducedMotion: false,
      customPrompts: {},
      defaultPrompts: {},
    });
    const submitSpy = vi.spyOn(api, 'submitAnswer').mockResolvedValue({
      correct: true,
      correctKnown: true,
      selfRated: false,
      attemptId: 100,
    });
    vi.spyOn(api, 'updateStudyCursor').mockResolvedValue({ ok: true });
    vi.spyOn(api, 'recordHeartbeat').mockResolvedValue({ ok: true });
    const resolveSpy = vi.spyOn(api, 'resolveConflict').mockResolvedValue({
      ...q1,
      answer: 'B',
      originalAnswer: null,
      answerVerified: true,
    });

    render(
      <MemoryRouter initialEntries={['/study/10/SEQUENTIAL']}>
        <Routes>
          <Route path="/study/:bankId/:mode" element={<StudyPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByText('键盘快捷键测试题');

    // Press "1" -> submits option A with deferMastered=false so wrongbook rebrush marks mastered!
    // 放进 waitFor 内重试，避免键盘 effect 注册与事件派发之间的时序竞态
    await waitFor(() => {
      fireEvent.keyDown(window, { key: '1' });
      expect(submitSpy).toHaveBeenCalledWith(
        expect.objectContaining({ questionId: 1, userAnswer: 'A', deferMastered: false }),
      );
    });

    // Conflict banner shows dual answers + adopt AI button
    const adoptBtns = await screen.findAllByRole('button', { name: /采纳 AI 答案/ });
    fireEvent.click(adoptBtns[0]);
    await waitFor(() => expect(resolveSpy).toHaveBeenCalledWith(1, 'ai'));

    // ArrowRight advances to subjective q2
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await screen.findByText('填空主观自评测试题');

    // Reveal answer -> self-grade buttons appear
    fireEvent.click(screen.getByRole('button', { name: /显示参考答案/ }));
    const okBtn = await screen.findByRole('button', { name: /自评答对/ });
    fireEvent.click(okBtn);
    await waitFor(() =>
      expect(submitSpy).toHaveBeenCalledWith(
        expect.objectContaining({ questionId: 2, selfRated: true, selfCorrect: true }),
      ),
    );
  });

  it('guards AskAiDrawer against stale stream chunks bleeding across a question switch', async () => {
    const q1 = makeQuestion({ id: 1, stem: 'Q1' });
    const q2 = makeQuestion({ id: 2, stem: 'Q2' });
    let capturedOnEvent: ((evt: string, data: unknown) => void) | null = null;
    vi.spyOn(apiMod, 'streamSse').mockImplementation(async (_url, _init, onEvent) => {
      capturedOnEvent = onEvent;
      await new Promise(() => {}); // stays pending across question switch
    });
    const onUpdated = vi.fn();

    const { rerender } = render(<AskAiDrawer question={q1} onUpdated={onUpdated} />);
    const input = screen.getByPlaceholderText(/追问本题考点/);
    fireEvent.change(input, { target: { value: '请解释Q1' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => expect(capturedOnEvent).not.toBeNull());
    // Switch to q2 before q1 finishes streaming
    rerender(<AskAiDrawer question={q2} onUpdated={onUpdated} />);
    // Late chunk from q1 arrives -> must NOT bleed into q2
    capturedOnEvent!('content', { text: '来自Q1的串题内容' });
    expect(screen.queryByText(/来自Q1的串题内容/)).toBeNull();
  });

  it('sends deferMastered=false during wrongbook rebrush so correct answers immediately graduate to mastered', async () => {
    const q1 = makeQuestion({ id: 9, stem: '错题重刷测试题', answer: 'A' });
    vi.spyOn(api, 'startStudySession').mockResolvedValue({
      roundId: 'r-rebrush',
      mode: 'SEQUENTIAL',
      currentIndex: 0,
      questions: [q1],
      roundAnswers: {},
    });
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      uiStyle: 'warm_paper',
      darkMode: 'light',
      speedSeconds: 2,
      defaultConcurrency: 3,
      defaultReasoningEffort: 'low',
      useThreeMinistries: false,
      reducedMotion: false,
      customPrompts: {},
      defaultPrompts: {},
    });
    const submitSpy = vi.spyOn(api, 'submitAnswer').mockResolvedValue({
      isCorrect: true,
      correctKnown: true,
      correctAnswer: 'A',
      wrongbookState: { mastered: true, rebrushFailed: false },
    });

    render(
      <MemoryRouter
        initialEntries={[
          { pathname: '/study/10/SEQUENTIAL', state: { filter: { questionIds: [9] }, isRebrush: true } },
        ]}
      >
        <Routes>
          <Route path="/study/:bankId/:mode" element={<StudyPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByText(/错题重刷测试题/);
    await waitFor(() => {
      fireEvent.keyDown(window, { key: '1' });
      expect(submitSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          questionId: 9,
          isRebrush: true,
          deferMastered: false,
        }),
      );
    });
  });
});
