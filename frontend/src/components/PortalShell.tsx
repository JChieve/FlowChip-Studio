import React, { useEffect, useState } from 'react';
import { ExternalLink, Moon, Sun } from 'lucide-react';
import { Design, PreviewData } from '../types';
import { LogoMark } from './Widgets';
import { OverviewPage } from './OverviewPage';
import { CaseGalleryPage } from './CaseGalleryPage';
import { BrowserCadPage } from './BrowserCadPage';
import { PreviewMap, ShowcaseCaseItem, ShowcaseManifest } from './showcaseTypes';

export type PortalTab = 'overview' | 'cases' | 'cad';

interface PortalShellProps {
  activeTab: PortalTab;
  selectedCaseId: string | null;
  darkMode: boolean;
  onToggleTheme: () => void;
  onChangeTab: (tab: PortalTab) => void;
  onSelectCase: (caseId: string | null) => void;
  onOpenWorkbench: (initialDesign?: { design: Design; name: string }) => void;
}

export const PortalShell: React.FC<PortalShellProps> = ({
  activeTab,
  selectedCaseId,
  darkMode,
  onToggleTheme,
  onChangeTab,
  onSelectCase,
  onOpenWorkbench,
}) => {
  const [cases, setCases] = useState<ShowcaseCaseItem[]>([]);
  const [previews, setPreviews] = useState<PreviewMap>({});

  useEffect(() => {
    let cancelled = false;
    fetch('/showcase/manifest.json')
      .then((res) => (res.ok ? res.json() : null))
      .then((manifest: ShowcaseManifest | null) => {
        if (cancelled || !manifest?.cases) return;
        setCases(manifest.cases);
        // Load all preview JSONs in parallel for crisp CAD card thumbnails
        manifest.cases.forEach((item) => {
          fetch(item.files.preview)
            .then((r) => (r.ok ? r.json() : null))
            .then((preview: PreviewData | null) => {
              if (!cancelled && preview) {
                setPreviews((prev) => ({ ...prev, [item.id]: preview }));
              }
            })
            .catch(() => {});
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleOpenCaseFromOverview = (caseId: string) => {
    onSelectCase(caseId);
    onChangeTab('cases');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleNavClick = (tab: PortalTab) => {
    if (tab !== 'cases') onSelectCase(null);
    onChangeTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="portal-root">
      <header className="portal-navbar">
        <div className="portal-navbar-inner">
          <div className="portal-navbar-left">
            <button
              type="button"
              className="portal-brand"
              onClick={() => handleNavClick('overview')}
            >
              <span className="portal-brand-mark">
                <LogoMark />
              </span>
              <span className="portal-brand-text">
                <strong>FlowChip</strong>
                <span className="portal-brand-sub">Studio</span>
              </span>
            </button>

            <nav className="portal-nav" aria-label="主导航">
              <button
                type="button"
                className={`portal-nav-tab ${activeTab === 'overview' ? 'active' : ''}`}
                onClick={() => handleNavClick('overview')}
              >
                概览
              </button>
              <button
                type="button"
                className={`portal-nav-tab ${activeTab === 'cases' ? 'active' : ''}`}
                onClick={() => {
                  onSelectCase(null);
                  handleNavClick('cases');
                }}
              >
                案例库
              </button>
              <button
                type="button"
                className={`portal-nav-tab ${activeTab === 'cad' ? 'active' : ''}`}
                onClick={() => handleNavClick('cad')}
              >
                CAD 生成
              </button>
            </nav>
          </div>

          <div className="portal-navbar-right">
            <button
              type="button"
              className="portal-icon-btn"
              onClick={onToggleTheme}
              title={darkMode ? '切换浅色模式' : '切换深色模式'}
              aria-label="切换明暗主题"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              className="portal-workbench-btn"
              onClick={() => onOpenWorkbench()}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>工作台</span>
            </button>
          </div>
        </div>
      </header>

      <main className="portal-main">
        {activeTab === 'overview' && (
          <OverviewPage
            cases={cases}
            previews={previews}
            onNavigateCases={() => handleNavClick('cases')}
            onSelectCase={handleOpenCaseFromOverview}
            onNavigateCad={() => handleNavClick('cad')}
            onOpenWorkbench={() => onOpenWorkbench()}
          />
        )}

        {activeTab === 'cases' && (
          <CaseGalleryPage
            cases={cases}
            previews={previews}
            selectedCaseId={selectedCaseId}
            onSelectCase={onSelectCase}
            onOpenInWorkbench={(design, name) => onOpenWorkbench({ design, name })}
          />
        )}

        {activeTab === 'cad' && (
          <BrowserCadPage
            onOpenInWorkbench={(design, name) => onOpenWorkbench({ design, name })}
          />
        )}
      </main>
    </div>
  );
};
