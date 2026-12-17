import { createContext, createElement, useContext, useEffect, useState, type ReactNode } from 'react';
import type { UiStyleId } from '@tiyan/shared';
import { api } from '../lib/api';
import { applyThemeToDom, resolveEffectiveMode, type ColorMode } from '../theme/themes';

interface ThemeContextValue {
  uiStyle: UiStyleId;
  darkMode: ColorMode;
  effectiveMode: 'light' | 'dark';
  reducedMotion: boolean;
  setTheme: (style: UiStyleId, persist?: boolean) => void;
  setDarkMode: (mode: ColorMode, persist?: boolean) => void;
  setReducedMotion: (v: boolean, persist?: boolean) => void;
  toggleDark: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [uiStyle, setUiStyleState] = useState<UiStyleId>(() => {
    return (localStorage.getItem('tiyan_ui_style') as UiStyleId) || 'warm_paper';
  });
  const [darkMode, setDarkModeState] = useState<ColorMode>(() => {
    return (localStorage.getItem('tiyan_dark_mode') as ColorMode) || 'light';
  });
  const [reducedMotion, setReducedMotionState] = useState<boolean>(() => {
    return localStorage.getItem('tiyan_reduced_motion') === 'true';
  });

  useEffect(() => {
    applyThemeToDom(uiStyle, darkMode, reducedMotion);
  }, [uiStyle, darkMode, reducedMotion]);

  // Hydrate from server settings once
  useEffect(() => {
    api
      .getSettings()
      .then((s) => {
        if (s.uiStyle) {
          setUiStyleState(s.uiStyle);
          localStorage.setItem('tiyan_ui_style', s.uiStyle);
        }
        if (s.darkMode) {
          setDarkModeState(s.darkMode);
          localStorage.setItem('tiyan_dark_mode', s.darkMode);
        }
        if (typeof s.reducedMotion === 'boolean') {
          setReducedMotionState(s.reducedMotion);
          localStorage.setItem('tiyan_reduced_motion', String(s.reducedMotion));
        }
      })
      .catch(() => {
        // offline/test fallback
      });
  }, []);

  const setTheme = (style: UiStyleId, persist = true) => {
    setUiStyleState(style);
    localStorage.setItem('tiyan_ui_style', style);
    if (persist) void api.updateSettings({ uiStyle: style }).catch(() => {});
  };

  const setDarkMode = (mode: ColorMode, persist = true) => {
    setDarkModeState(mode);
    localStorage.setItem('tiyan_dark_mode', mode);
    if (persist) void api.updateSettings({ darkMode: mode }).catch(() => {});
  };

  const setReducedMotion = (v: boolean, persist = true) => {
    setReducedMotionState(v);
    localStorage.setItem('tiyan_reduced_motion', String(v));
    if (persist) void api.updateSettings({ reducedMotion: v }).catch(() => {});
  };

  const toggleDark = () => {
    const next = resolveEffectiveMode(darkMode) === 'dark' ? 'light' : 'dark';
    setDarkMode(next, true);
  };

  return createElement(
    ThemeContext.Provider,
    {
      value: {
        uiStyle,
        darkMode,
        effectiveMode: resolveEffectiveMode(darkMode),
        reducedMotion,
        setTheme,
        setDarkMode,
        setReducedMotion,
        toggleDark,
      },
    },
    children,
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside ThemeProvider');
  return ctx;
}
