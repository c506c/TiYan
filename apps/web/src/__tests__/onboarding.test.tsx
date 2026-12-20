import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OnboardingCard } from '../components/OnboardingCard';
import { api } from '../lib/api';
import { SHORTCUT_GROUPS, KEYS } from '../lib/shortcuts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderCard(over: Partial<React.ComponentProps<typeof OnboardingCard>> = {}) {
  const onDismissed = vi.fn();
  render(
    <MemoryRouter>
      <OnboardingCard
        bankCount={0}
        providerCount={0}
        totalAttempts={0}
        dismissed={false}
        bankId={null}
        onDismissed={onDismissed}
        {...over}
      />
    </MemoryRouter>,
  );
  return onDismissed;
}

describe('OnboardingCard', () => {
  it('shows all three steps for a brand new user and derives progress from real data', () => {
    renderCard();
    expect(screen.getByText('三步开卷，先把书案用起来')).toBeInTheDocument();
    expect(screen.getByText('已完成 0 / 3 步 · 进度根据你的题库、模型与答题记录自动更新')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /去(导入|配置|刷题)/ })).toHaveLength(3);
  });

  it('auto-checks completed steps without any onboarding clicks', () => {
    renderCard({ bankCount: 1, providerCount: 1, totalAttempts: 0, bankId: 1 });
    expect(screen.getByText('已完成 2 / 3 步 · 进度根据你的题库、模型与答题记录自动更新')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /去(导入|配置|刷题)/ })).toHaveLength(1);
  });

  it('hides itself when all steps are done or user dismissed it', () => {
    const { container, rerender } = (() => {
      const r = render(
        <MemoryRouter>
          <OnboardingCard bankCount={1} providerCount={1} totalAttempts={5} dismissed={false} bankId={1} onDismissed={() => {}} />
        </MemoryRouter>,
      );
      return r;
    })();
    expect(container).toBeEmptyDOMElement();
    rerender(
      <MemoryRouter>
        <OnboardingCard bankCount={0} providerCount={0} totalAttempts={0} dismissed bankId={null} onDismissed={() => {}} />
      </MemoryRouter>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('persists dismissal through settings', () => {
    const spy = vi.spyOn(api, 'updateSettings').mockResolvedValue({} as never);
    const onDismissed = renderCard();
    fireEvent.click(screen.getByRole('button', { name: '关闭入门引导' }));
    expect(spy).toHaveBeenCalledWith({ onboardingDismissed: true });
    expect(onDismissed).toHaveBeenCalled();
  });
});

describe('shortcuts single source of truth', () => {
  it('documents all key groups actually used by the study keydown handler', () => {
    const labels = SHORTCUT_GROUPS.flatMap((g) => g.items.map((i) => i.keys)).join(' ');
    expect(labels).toContain('Ctrl / ⌘ + K');
    expect(labels).toContain('?');
    expect(labels).toContain('1–6 或 A–F');
    expect(KEYS.next).toContain('ArrowRight');
    expect(KEYS.favorite).toContain('f');
    expect(KEYS.kill).toContain('x');
    expect(KEYS.askAi).toContain('i');
  });
});
