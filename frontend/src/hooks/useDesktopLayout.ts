import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopNav } from '../components/desktop/ActivityRail';
import type { DesktopSettingsTab } from '../components/desktop/SettingsDialog';
import type { ViewportTab } from '../components/desktop/ViewportPanel';

const THEME_KEY = 'flowchip_desktop_theme';
const LEGACY_THEME_KEY = 'fc-desktop-theme';

export function useDesktopLayout() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = localStorage.getItem(THEME_KEY) ?? localStorage.getItem(LEGACY_THEME_KEY);
    return saved === 'light' ? 'light' : 'dark';
  });
  const [activeNav, setActiveNav] = useState<DesktopNav>('workbench');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [viewportOpen, setViewportOpen] = useState(true);
  const [viewportPct, setViewportPct] = useState(48);
  const [resizing, setResizing] = useState(false);
  const [viewportTab, setViewportTab] = useState<ViewportTab>('preview');
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<DesktopSettingsTab>('providers');
  const [toast, setToast] = useState<string | null>(null);

  const workbenchRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      resizeCleanupRef.current?.();
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  return {
    theme,
    setTheme,
    activeNav,
    setActiveNav,
    sidebarOpen,
    setSidebarOpen,
    viewportOpen,
    setViewportOpen,
    viewportPct,
    setViewportPct,
    resizing,
    setResizing,
    viewportTab,
    setViewportTab,
    commandOpen,
    setCommandOpen,
    settingsOpen,
    setSettingsOpen,
    settingsTab,
    setSettingsTab,
    toast,
    showToast,
    workbenchRef,
    resizeCleanupRef,
  };
}
