import { useCallback, useEffect, useState } from 'react';
import { getThemes, type Theme } from './themes';

const LS_THEME = 'rc.theme';

/** Resolve the default theme id when nothing is stored yet: follow prefers-color-scheme. */
function systemDefaultId(): string {
  const prefersLight = window.matchMedia?.('(prefers-color-scheme: light)').matches;
  return prefersLight ? 'claude-light' : 'claude-dark';
}

function resolveInitialId(): string {
  const stored = localStorage.getItem(LS_THEME);
  if (stored && getThemes().some((t) => t.id === stored)) return stored;
  return systemDefaultId();
}

/** Apply a theme's vars as inline styles on <html> — inline wins over stylesheet + media queries. */
function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  for (const [key, value] of Object.entries(theme.vars)) {
    root.style.setProperty(key, value);
  }
}

export function useTheme() {
  const [themeId, setThemeId] = useState<string>(resolveInitialId);

  useEffect(() => {
    const theme = getThemes().find((t) => t.id === themeId) ?? getThemes()[0];
    applyTheme(theme);
  }, [themeId]);

  const setTheme = useCallback((id: string) => {
    if (!getThemes().some((t) => t.id === id)) return;
    localStorage.setItem(LS_THEME, id);
    setThemeId(id);
  }, []);

  return { themeId, setTheme, themes: getThemes() };
}
