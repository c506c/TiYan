import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart3,
  BookOpen,
  FileUp,
  Moon,
  Palette,
  Search,
  Settings,
  Sun,
  X,
  AlertTriangle,
} from 'lucide-react';
import type { BankDto, QuestionDto } from '@tiyan/shared';
import { api } from '../lib/api';
import { useTheme } from '../hooks/useTheme';
import { UI_THEMES } from '../theme/themes';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
}

export function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const navigate = useNavigate();
  const { uiStyle, effectiveMode, setTheme, toggleDark } = useTheme();
  const [query, setQuery] = useState('');
  const [banks, setBanks] = useState<BankDto[]>([]);
  const [hits, setHits] = useState<(QuestionDto & { bankName: string })[]>([]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setHits([]);
    api.listBanks().then(setBanks).catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      return;
    }
    const timer = setTimeout(() => {
      api.search(trimmed, 8).then(setHits).catch(() => {});
    }, 180);
    return () => clearTimeout(timer);
  }, [query, open]);

  if (!open) return null;

  const go = (to: string) => {
    onClose();
    navigate(to);
  };

  const filteredBanks = banks.filter(
    (b) => !b.archived && (!query.trim() || b.name.toLowerCase().includes(query.trim().toLowerCase())),
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 backdrop-blur-[2px] pt-[10vh] px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl tiyan-card overflow-hidden"
        style={{ boxShadow: 'var(--shadow-float)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--line)]">
          <Search className="h-4 w-4 text-[var(--accent)] shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && query.trim() && hits.length === 0) {
                go(`/search?q=${encodeURIComponent(query.trim())}`);
              }
            }}
            placeholder="搜题干、找题库、切书案主题，或输入关键词回车全库检索…"
            className="w-full bg-transparent text-sm outline-none text-[var(--text-ink)] placeholder:text-[var(--text-faint)]"
          />
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[var(--text-faint)] hover:text-[var(--text-ink)]"
            aria-label="关闭命令台"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto p-3 space-y-4">
          {hits.length > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
                命中题目（直达单题精览）
              </div>
              <div className="space-y-1">
                {hits.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => go(`/questions/${h.id}`)}
                    className="w-full text-left px-3 py-2 rounded-lg hover:bg-[var(--bg-sunken)] transition flex items-start justify-between gap-3"
                  >
                    <span className="text-sm line-clamp-1 text-[var(--text-ink)]">{h.stem}</span>
                    <span className="text-xs shrink-0 text-[var(--text-faint)]">{h.bankName}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredBanks.length > 0 && (
            <div>
              <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
                题匣直达
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {filteredBanks.slice(0, 6).map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => go(`/banks/${b.id}`)}
                    className="flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-[var(--bg-sunken)] transition text-left"
                  >
                    <span
                      className="h-5 w-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: b.accentColor || 'var(--accent)' }}
                    />
                    <span className="text-sm truncate flex-1">{b.name}</span>
                    <span className="text-xs text-[var(--text-faint)]">{b.questionCount}题</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
              快捷跳转
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-sm">
              <button type="button" onClick={() => go('/')} className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-[var(--bg-sunken)]">
                <BookOpen className="h-4 w-4 text-[var(--accent)]" /> 题匣书架
              </button>
              <button type="button" onClick={() => go('/import')} className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-[var(--bg-sunken)]">
                <FileUp className="h-4 w-4 text-[var(--accent)]" /> 压印导入
              </button>
              <button type="button" onClick={() => go('/wrongbook')} className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-[var(--bg-sunken)]">
                <AlertTriangle className="h-4 w-4 text-[var(--err)]" /> 错题手札
              </button>
              <button type="button" onClick={() => go('/stats')} className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-[var(--bg-sunken)]">
                <BarChart3 className="h-4 w-4 text-[var(--ok)]" /> 研习统计
              </button>
              <button type="button" onClick={() => go('/settings')} className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-[var(--bg-sunken)]">
                <Settings className="h-4 w-4 text-[var(--text-soft)]" /> 书案设置
              </button>
              <button
                type="button"
                onClick={toggleDark}
                className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-[var(--bg-sunken)]"
              >
                {effectiveMode === 'dark' ? (
                  <Sun className="h-4 w-4 text-[var(--warn)]" />
                ) : (
                  <Moon className="h-4 w-4 text-[var(--accent)]" />
                )}
                切换{effectiveMode === 'dark' ? '日间' : '夜间'}
              </button>
            </div>
          </div>

          <div>
            <div className="px-2 pb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
              <Palette className="h-3.5 w-3.5" /> 瞬切书案 6 境
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {UI_THEMES.map((t) => {
                const active = uiStyle === t.id;
                const sw = effectiveMode === 'dark' ? t.swatchesDark : t.swatchesLight;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTheme(t.id)}
                    className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border text-xs transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold'
                        : 'border-[var(--line)] hover:bg-[var(--bg-sunken)]'
                    }`}
                  >
                    <span className="flex -space-x-1 shrink-0">
                      <span className="h-3.5 w-3.5 rounded-full border border-black/15" style={{ background: sw[0] }} />
                      <span className="h-3.5 w-3.5 rounded-full border border-black/15" style={{ background: sw[2] }} />
                    </span>
                    <span className="truncate">{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
