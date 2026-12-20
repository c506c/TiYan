import { useNavigate } from 'react-router-dom';
import { Check, FileUp, Play, Settings, X } from 'lucide-react';
import { api } from '../lib/api';

interface OnboardingCardProps {
  bankCount: number;
  providerCount: number;
  totalAttempts: number;
  dismissed: boolean;
  bankId: number | null;
  onDismissed: () => void;
}

export function OnboardingCard({
  bankCount,
  providerCount,
  totalAttempts,
  dismissed,
  bankId,
  onDismissed,
}: OnboardingCardProps) {
  const navigate = useNavigate();

  // 进度完全由真实数据推断，不依赖用户点击过哪些引导项
  const steps = [
    {
      title: '放入第一册题库',
      desc: '导入 Word / PDF / 文本，或载入内置示范题册',
      done: bankCount > 0,
      action: () => navigate('/import'),
      actionLabel: '去导入',
      icon: FileUp,
    },
    {
      title: '配置一个 AI 模型',
      desc: '用于生成答案与精解；也可跳过，先离线刷题',
      done: providerCount > 0,
      action: () => navigate('/settings#sec-models'),
      actionLabel: '去配置',
      icon: Settings,
    },
    {
      title: '刷完第一道题',
      desc: '试试全键盘操作，按 ? 查看快捷键',
      done: totalAttempts > 0,
      action: () => navigate(bankId ? `/banks/${bankId}` : '/'),
      actionLabel: '去刷题',
      icon: Play,
    },
  ];

  const allDone = steps.every((s) => s.done);
  if (dismissed || allDone) return null;

  const doneCount = steps.filter((s) => s.done).length;

  const dismiss = () => {
    void api.updateSettings({ onboardingDismissed: true }).catch(() => {});
    onDismissed();
  };

  return (
    <section className="tiyan-card p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-[var(--text-faint)] mb-1">
            Getting started · 入门三事
          </p>
          <h2 className="tiyan-heading text-lg font-bold">三步开卷，先把书案用起来</h2>
          <p className="text-xs text-[var(--text-soft)] mt-1">
            已完成 {doneCount} / 3 步 · 进度根据你的题库、模型与答题记录自动更新
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="p-1.5 rounded-lg text-[var(--text-faint)] hover:bg-[var(--bg-sunken)]"
          title="不再显示"
          aria-label="关闭入门引导"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        {steps.map((s, idx) => {
          const Icon = s.icon;
          return (
            <div
              key={s.title}
              className={`rounded-xl border p-3.5 flex flex-col gap-2.5 ${
                s.done ? 'border-[var(--ok)] bg-[var(--ok-soft)]/30' : 'border-[var(--line)]'
              }`}
            >
              <div className="flex items-center gap-2">
                <span
                  className={`h-6 w-6 shrink-0 rounded-full flex items-center justify-center text-xs font-bold ${
                    s.done
                      ? 'bg-[var(--ok)] text-[var(--bg-surface)]'
                      : 'bg-[var(--accent-soft)] text-[var(--accent-deep)]'
                  }`}
                >
                  {s.done ? <Check className="h-3.5 w-3.5" /> : idx + 1}
                </span>
                <span className="text-sm font-semibold">{s.title}</span>
              </div>
              <p className="text-[11px] text-[var(--text-soft)] leading-relaxed flex-1">{s.desc}</p>
              {!s.done && (
                <button
                  type="button"
                  onClick={s.action}
                  className="tiyan-btn tiyan-btn-ghost py-1.5 text-xs inline-flex items-center justify-center gap-1.5"
                >
                  <Icon className="h-3 w-3" /> {s.actionLabel}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
