import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';
import { SHORTCUT_GROUPS } from '../lib/shortcuts';

interface ShortcutsHelpProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsHelp({ open, onClose }: ShortcutsHelpProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 backdrop-blur-[2px] pt-[10vh] px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-[var(--radius-lg,12px)] border border-[var(--line)] bg-[var(--bg-surface)] shadow-xl max-h-[75vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="快捷键帮助"
      >
        <div className="sticky top-0 flex items-center justify-between gap-3 px-5 py-4 border-b border-[var(--line)] bg-[var(--bg-surface)]">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="tiyan-heading text-lg font-bold">键盘快捷键</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-faint)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-sunken)]"
            aria-label="关闭帮助"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-5 space-y-5">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.scope} className="space-y-2">
              <h3 className="text-xs uppercase tracking-[0.18em] text-[var(--text-faint)]">
                {group.scope}
              </h3>
              <div className="divide-y divide-[var(--line)]">
                {group.items.map((it) => (
                  <div key={it.keys + it.label} className="flex items-center justify-between gap-4 py-2 text-sm">
                    <span className="text-[var(--text-soft)]">{it.label}</span>
                    <kbd className="shrink-0 font-mono text-xs px-2 py-1 rounded-md border border-[var(--line-strong)] bg-[var(--bg-sunken)] text-[var(--text-ink)]">
                      {it.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </section>
          ))}
          <p className="text-[11px] text-[var(--text-faint)] leading-relaxed">
            输入框聚焦时快捷键不生效，避免影响文字输入。随时按 <kbd className="font-mono">?</kbd> 再次打开本帮助。
          </p>
        </div>
      </div>
    </div>
  );
}
