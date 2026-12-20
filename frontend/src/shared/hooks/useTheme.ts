import { useState, useEffect, useCallback } from 'react';
import { readMigratedStorage } from '../utils/migratedStorage';

export type Theme = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'iofabrik_theme';

export function useTheme(persist = true) {
  const [theme, setThemeState] = useState<Theme>(() => {
    if (!persist) return 'system';
    const stored = readMigratedStorage(STORAGE_KEY, 'cz_theme');
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
    return 'system';
  });

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    if (persist) localStorage.setItem(STORAGE_KEY, next);
  }, [persist]);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

    const apply = () => {
      const isDark =
        theme === 'dark' || (theme === 'system' && mediaQuery.matches);
      document.documentElement.classList.toggle('dark', isDark);
      document.documentElement.classList.toggle('light', !isDark);
    };

    apply();
    mediaQuery.addEventListener('change', apply);
    return () => mediaQuery.removeEventListener('change', apply);
  }, [theme]);

  return { theme, setTheme };
}
