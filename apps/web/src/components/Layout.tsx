import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Command,
  FileUp,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { useTheme } from '../hooks/useTheme';
import { CommandPalette } from './CommandPalette';
import { ShortcutsHelp } from './ShortcutsHelp';

const NAV_ITEMS = [
  { to: '/', label: '题匣书架', icon: BookOpen, exact: true },
  { to: '/search', label: '全库检索', icon: Search, exact: false },
  { to: '/wrongbook', label: '错题手札', icon: AlertTriangle, exact: false },
  { to: '/stats', label: '研习统计', icon: BarChart3, exact: false },
  { to: '/settings', label: '书案设置', icon: Settings, exact: false },
];

export function TiYanSealLogo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5 select-none">
      <div
        className="h-9 w-9 shrink-0 rounded-lg flex items-center justify-center border-[1.5px] font-serif font-bold text-base"
        style={{
          borderColor: 'var(--accent)',
          backgroundColor: 'var(--accent-soft)',
          color: 'var(--accent-deep)',
        }}
      >
        砚
      </div>
      {!compact && (
        <div className="leading-tight">
          <div className="tiyan-heading font-bold text-base tracking-wide">题砚</div>
          <div className="text-[10px] tracking-[0.18em] uppercase text-[var(--text-faint)]">
            TiYan Desk
          </div>
        </div>
      )}
    </div>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const { effectiveMode, toggleDark } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();

  // Global Ctrl+K / Cmd+K command palette + "?" shortcuts help
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        setHelpOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // Study and Exam rooms use full-focus mode on desktop (auto-narrow rail)
  const isImmersive =
    location.pathname.startsWith('/study/') || location.pathname.startsWith('/exam/');
  const railCompact = collapsed || isImmersive;

  return (
    <div className="min-h-screen flex flex-col md:flex-row">
      {/* Desktop Editorial Sidebar Rail */}
      <aside
        className={`hidden md:flex flex-col shrink-0 sticky top-0 h-screen border-r border-[var(--line)] bg-[var(--bg-surface)] transition-all duration-200 z-20 ${
          railCompact ? 'w-[70px]' : 'w-[228px]'
        }`}
      >
        <div className="h-16 px-4 flex items-center justify-between border-b border-[var(--line)]">
          <button type="button" onClick={() => navigate('/')} className="text-left">
            <TiYanSealLogo compact={railCompact} />
          </button>
          {!isImmersive && (
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="p-1.5 rounded-lg text-[var(--text-faint)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-sunken)]"
              title={collapsed ? '展开书案侧栏' : '收起书案侧栏'}
            >
              {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
            </button>
          )}
        </div>

        <div className="p-3 space-y-1.5 flex-1">
          <button
            type="button"
            onClick={() => navigate('/import')}
            className={`w-full tiyan-btn tiyan-btn-primary py-2.5 text-sm mb-3 ${
              railCompact ? 'px-0' : 'px-3.5'
            }`}
            title="导入题库"
          >
            <FileUp className="h-4 w-4 shrink-0" />
            {!railCompact && <span>压印导入题库</span>}
          </button>

          {NAV_ITEMS.filter((n) => n.to !== '/search').map(({ to, label, icon: Icon, exact }) => (
            <NavLink
              key={to}
              to={to}
              end={exact}
              title={label}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-[var(--radius-btn)] py-2.5 text-sm font-medium transition ${
                  railCompact ? 'justify-center px-0' : 'px-3.5'
                } ${
                  isActive
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-deep)]'
                    : 'text-[var(--text-soft)] hover:bg-[var(--bg-sunken)] hover:text-[var(--text-ink)]'
                }`
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!railCompact && <span>{label}</span>}
            </NavLink>
          ))}
        </div>

        <div className="p-3 border-t border-[var(--line)] space-y-2">
          <button
            type="button"
            onClick={() => setCmdOpen(true)}
            className={`w-full flex items-center gap-2 rounded-[var(--radius-btn)] border border-[var(--line-strong)] bg-[var(--bg-sunken)] py-2 text-xs text-[var(--text-soft)] hover:text-[var(--text-ink)] transition ${
              railCompact ? 'justify-center px-0' : 'px-3 justify-between'
            }`}
            title="打开全站命令台 (Ctrl+K)"
          >
            <span className="flex items-center gap-2">
              <Search className="h-3.5 w-3.5" />
              {!railCompact && <span>搜题 / 命令</span>}
            </span>
            {!railCompact && (
              <kbd className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] bg-[var(--bg-surface)] border border-[var(--line)]">
                <Command className="h-2.5 w-2.5" />K
              </kbd>
            )}
          </button>

          <button
            type="button"
            onClick={toggleDark}
            className={`w-full flex items-center gap-2.5 rounded-[var(--radius-btn)] py-2 text-xs text-[var(--text-soft)] hover:bg-[var(--bg-sunken)] hover:text-[var(--text-ink)] transition ${
              railCompact ? 'justify-center px-0' : 'px-3'
            }`}
            title="切换日/夜模式"
          >
            {effectiveMode === 'dark' ? (
              <Sun className="h-4 w-4 text-[var(--warn)]" />
            ) : (
              <Moon className="h-4 w-4 text-[var(--accent)]" />
            )}
            {!railCompact && <span>{effectiveMode === 'dark' ? '切回日间纸卷' : '切换夜间柔光'}</span>}
          </button>

          <button
            type="button"
            onClick={() => setHelpOpen(true)}
            className={`w-full flex items-center gap-2.5 rounded-[var(--radius-btn)] py-2 text-xs text-[var(--text-soft)] hover:bg-[var(--bg-sunken)] hover:text-[var(--text-ink)] transition ${
              railCompact ? 'justify-center px-0' : 'px-3 justify-between'
            }`}
            title="键盘快捷键帮助 (?)"
          >
            <span className="flex items-center gap-2">
              <Command className="h-3.5 w-3.5" />
              {!railCompact && <span>快捷键帮助</span>}
            </span>
            {!railCompact && (
              <kbd className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] bg-[var(--bg-surface)] border border-[var(--line)]">
                ?
              </kbd>
            )}
          </button>
        </div>
      </aside>

      {/* Mobile Compact Header */}
      <header className="md:hidden sticky top-0 z-20 h-14 px-4 flex items-center justify-between border-b border-[var(--line)] bg-[var(--bg-glass)] backdrop-blur-md">
        <button type="button" onClick={() => navigate('/')}>
          <TiYanSealLogo />
        </button>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCmdOpen(true)}
            className="p-2 rounded-lg text-[var(--text-soft)] hover:bg-[var(--bg-sunken)]"
            aria-label="全库搜索"
          >
            <Search className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => navigate('/import')}
            className="p-2 rounded-lg text-[var(--accent)] hover:bg-[var(--accent-soft)]"
            aria-label="导入题库"
          >
            <FileUp className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={toggleDark}
            className="p-2 rounded-lg text-[var(--text-soft)] hover:bg-[var(--bg-sunken)]"
            aria-label="切换明暗"
          >
            {effectiveMode === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Main Editorial Workspace */}
      <main className="flex-1 min-w-0 pb-20 md:pb-8">{children}</main>

      {/* Mobile Bottom 5-Tab Dock */}
      {!isImmersive && (
        <nav className="md:hidden fixed bottom-0 inset-x-0 z-20 h-16 border-t border-[var(--line)] bg-[var(--bg-glass)] backdrop-blur-md grid grid-cols-5">
          {NAV_ITEMS.map(({ to, label, icon: Icon, exact }) => (
            <NavLink
              key={to}
              to={to}
              end={exact}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center gap-1 text-[11px] font-medium ${
                  isActive ? 'text-[var(--accent)]' : 'text-[var(--text-faint)]'
                }`
              }
            >
              <Icon className="h-4 w-4" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
      )}

      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} />
      <ShortcutsHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}
