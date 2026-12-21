import { useCallback, useEffect, useState } from 'react';
import {
  PRESET_THEMES,
  applyAppearanceToDOM,
  loadCustomThemes,
  loadSavedAppearance,
  saveCustomThemes,
  type AppearancePrefs,
  type ThemePreset,
} from '../themes';

function resolveColorScheme(scheme: AppearancePrefs['colorScheme']): 'light' | 'dark' {
  if (scheme === 'light' || scheme === 'dark') return scheme;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function useAppearance() {
  const [appearance, setAppearance] = useState<AppearancePrefs>(() => loadSavedAppearance());
  const [customThemes, setCustomThemes] = useState<ThemePreset[]>(() => loadCustomThemes());
  const resolvedTheme = resolveColorScheme(appearance.colorScheme);

  useEffect(() => {
    applyAppearanceToDOM(appearance, resolvedTheme, [...PRESET_THEMES, ...customThemes]);
  }, [appearance, resolvedTheme, customThemes]);

  const toggleDarkMode = useCallback(() => {
    setAppearance((prev) => ({
      ...prev,
      colorScheme: resolveColorScheme(prev.colorScheme) === 'dark' ? 'light' : 'dark',
    }));
  }, []);

  const updateCustomThemes = useCallback((next: ThemePreset[]) => {
    setCustomThemes(next);
    saveCustomThemes(next);
  }, []);

  return {
    appearance,
    setAppearance,
    customThemes,
    updateCustomThemes,
    darkMode: resolvedTheme === 'dark',
    toggleDarkMode,
  };
}
