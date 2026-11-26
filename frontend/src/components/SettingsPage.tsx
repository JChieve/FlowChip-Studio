import React from 'react';
import {
  Check,
  Cpu,
  KeyRound,
  LogOut,
  Moon,
  Palette,
  Sun,
} from 'lucide-react';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { ModelSettingsPage } from './ModelSettingsPage';
import type { Capabilities, ModelConfigPublic, ModelProviderInfo } from '../types';

export type ColorSchemePref = 'system' | 'light' | 'dark';
export type ColorThemeId = 'default' | 'ocean' | 'grove' | 'ember' | 'iris' | 'rose';
export type SettingsTab = 'appearance' | 'models' | 'connection';

interface ThemeCardDef {
  id: ColorThemeId;
  name: string;
  lightOrb: string;
  darkOrb: string;
}

const THEME_CARDS: ThemeCardDef[] = [
  {
    id: 'default',
    name: 'FlowChip 默认',
    lightOrb: 'radial-gradient(circle at 30% 30%, #ffffff 0%, #dbeafe 48%, #2f6bff 100%)',
    darkOrb: 'radial-gradient(circle at 30% 30%, #3b4b75 0%, #161d2e 55%, #090b12 100%)',
  },
  {
    id: 'ocean',
    name: 'Ocean',
    lightOrb: 'radial-gradient(circle at 30% 30%, #e0f2fe 0%, #7dd3fc 45%, #0284c7 100%)',
    darkOrb: 'radial-gradient(circle at 30% 30%, #38bdf8 0%, #0e4a63 52%, #071924 100%)',
  },
  {
    id: 'grove',
    name: 'Grove',
    lightOrb: 'radial-gradient(circle at 30% 30%, #ecfdf5 0%, #86efac 45%, #15803d 100%)',
    darkOrb: 'radial-gradient(circle at 30% 30%, #4ade80 0%, #14532d 55%, #081910 100%)',
  },
  {
    id: 'ember',
    name: 'Ember',
    lightOrb: 'radial-gradient(circle at 30% 30%, #fff7ed 0%, #fdba74 45%, #c2410c 100%)',
    darkOrb: 'radial-gradient(circle at 30% 30%, #fb923c 0%, #7c2d12 55%, #1c0c06 100%)',
  },
  {
    id: 'iris',
    name: 'Iris',
    lightOrb: 'radial-gradient(circle at 30% 30%, #f5f3ff 0%, #c4b5fd 45%, #7c3aed 100%)',
    darkOrb: 'radial-gradient(circle at 30% 30%, #a78bfa 0%, #4c1d95 55%, #130922 100%)',
  },
  {
    id: 'rose',
    name: 'Rose',
    lightOrb: 'radial-gradient(circle at 30% 30%, #fdf2f8 0%, #f9a8d4 45%, #be185d 100%)',
    darkOrb: 'radial-gradient(circle at 30% 30%, #f472b6 0%, #831843 55%, #1f0812 100%)',
  },
];

export interface SettingsPageProps {
  activeTab: SettingsTab;
  onChangeTab: (tab: SettingsTab) => void;
  colorScheme: ColorSchemePref;
  resolvedTheme: 'light' | 'dark';
  onChangeColorScheme: (scheme: ColorSchemePref) => void;
  colorTheme: ColorThemeId;
  onChangeColorTheme: (theme: ColorThemeId) => void;
  // Models
  modelProviders: ModelProviderInfo[];
  modelConfigs: ModelConfigPublic[];
  modelConfigsLoading: boolean;
  onRefreshModels: () => Promise<void>;
  onShowToast: (msg: string) => void;
  // Auth / Connection
  authModeTab: 'code' | 'token';
  onChangeAuthModeTab: (tab: 'code' | 'token') => void;
  loginCodeEnabled: boolean | null;
  loginCodeInput: string;
  onChangeLoginCodeInput: (v: string) => void;
  tokenInput: string;
  onChangeTokenInput: (v: string) => void;
  authBusy: boolean;
  authError: string | null;
  apiHealthy: boolean | null;
  hasAuthToken: boolean;
  capabilities: Capabilities | null;
  onLoginWithCode: () => void;
  onSaveToken: () => void;
  onLogout: () => void;
}

const SchemeWireframe: React.FC<{ variant: 'system' | 'light' | 'dark' }> = ({ variant }) => {
  const renderPane = (mode: 'light' | 'dark') => {
    const isDark = mode === 'dark';
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          background: isDark ? '#18181f' : '#f8fafc',
          height: '100%',
        }}
      >
        <div
          style={{
            width: '28%',
            background: isDark ? '#111118' : '#eef2f7',
            borderRight: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)'}`,
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
          }}
        >
          <div style={{ height: 8, borderRadius: 4, background: isDark ? '#262632' : '#ffffff' }} />
          <div style={{ height: 5, width: '75%', borderRadius: 3, background: isDark ? '#2f2f3d' : '#dbe3ee' }} />
          <div style={{ height: 5, width: '60%', borderRadius: 3, background: isDark ? '#252532' : '#e2e8f0' }} />
        </div>
        <div
          style={{
            flex: 1,
            padding: 10,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 6 }}>
              <div style={{ height: 6, width: '70%', borderRadius: 3, background: isDark ? '#2e2e3b' : '#cbd5e1' }} />
              <div style={{ height: 5, width: '52%', borderRadius: 3, background: isDark ? '#242430' : '#e2e8f0' }} />
            </div>
            <div
              style={{
                width: 34,
                height: 44,
                borderRadius: 6,
                background: isDark ? '#22222c' : '#ffffff',
                border: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)'}`,
                padding: 5,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ height: 3, borderRadius: 2, background: '#14b8a6' }} />
              <div style={{ height: 3, borderRadius: 2, background: '#f43f5e' }} />
              <div style={{ height: 3, borderRadius: 2, background: '#eab308' }} />
            </div>
          </div>
          <div
            style={{
              height: 16,
              borderRadius: 6,
              background: isDark ? '#22222c' : '#ffffff',
              border: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.1)'}`,
              padding: '0 6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ height: 4, width: '40%', borderRadius: 2, background: isDark ? '#3a3a4a' : '#cbd5e1' }} />
            <div style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--accent)' }} />
          </div>
        </div>
      </div>
    );
  };

  if (variant === 'system') {
    return (
      <div style={{ position: 'relative', height: 96, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)' }}>
        <div style={{ position: 'absolute', inset: 0, display: 'flex' }}>{renderPane('light')}</div>
        <div style={{ position: 'absolute', inset: 0, clipPath: 'inset(0 0 0 50%)', display: 'flex' }}>
          {renderPane('dark')}
        </div>
      </div>
    );
  }

  return (
    <div style={{ height: 96, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)', display: 'flex' }}>
      {renderPane(variant)}
    </div>
  );
};

export const SettingsPage: React.FC<SettingsPageProps> = ({
  activeTab,
  onChangeTab,
  colorScheme,
  resolvedTheme,
  onChangeColorScheme,
  colorTheme,
  onChangeColorTheme,
  modelProviders,
  modelConfigs,
  modelConfigsLoading,
  onRefreshModels,
  onShowToast,
  authModeTab,
  onChangeAuthModeTab,
  loginCodeEnabled,
  loginCodeInput,
  onChangeLoginCodeInput,
  tokenInput,
  onChangeTokenInput,
  authBusy,
  authError,
  apiHealthy,
  hasAuthToken,
  capabilities,
  onLoginWithCode,
  onSaveToken,
  onLogout,
}) => {
  return (
    <div className="scroll" style={{ flex: 1, minHeight: 0, padding: '20px 28px 36px' }}>
      <div style={{ maxWidth: 1080, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
        {/* Settings Header & Tab Bar */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>设置</h1>
          <div style={{ display: 'inline-flex', gap: 6, padding: 4, borderRadius: 10, background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
            {(
              [
                { id: 'appearance', label: '外观', icon: Palette },
                { id: 'models', label: '模型服务与 API 接入', icon: Cpu },
                { id: 'connection', label: '连接后端与登录', icon: KeyRound },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onChangeTab(item.id)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    height: 32,
                    padding: '0 14px',
                    borderRadius: 7,
                    border: 0,
                    cursor: 'pointer',
                    fontSize: 13,
                    fontWeight: isActive ? 600 : 500,
                    background: isActive ? 'var(--surface)' : 'transparent',
                    color: isActive ? 'var(--text)' : 'var(--text-2)',
                    boxShadow: isActive ? 'var(--shadow-sm)' : 'none',
                  }}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Appearance Tab */}
        {activeTab === 'appearance' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 28, maxWidth: 820 }}>
            <div>
              <h2 style={{ margin: '0 0 12px', fontSize: 15, fontWeight: 600 }}>外观模式</h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 14 }}>
                {(
                  [
                    { id: 'system', label: '跟随系统' },
                    { id: 'light', label: '浅色' },
                    { id: 'dark', label: '深色' },
                  ] as const
                ).map((opt) => {
                  const selected = colorScheme === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeColorScheme(opt.id)}
                      style={{
                        padding: 10,
                        borderRadius: 12,
                        border: selected ? '2px solid var(--accent)' : '1px solid var(--border-strong)',
                        background: 'var(--surface)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        textAlign: 'center',
                      }}
                    >
                      <SchemeWireframe variant={opt.id} />
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: selected ? 600 : 500,
                          color: selected ? 'var(--text)' : 'var(--text-2)',
                        }}
                      >
                        {opt.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <h2 style={{ margin: '0 0 12px', fontSize: 15, fontWeight: 600 }}>主题配色</h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
                {THEME_CARDS.map((t) => {
                  const isSelected = colorTheme === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onChangeColorTheme(t.id)}
                      style={{
                        padding: '18px 16px 14px',
                        borderRadius: 12,
                        border: isSelected ? '2px solid var(--accent)' : '1px solid var(--border-strong)',
                        background: 'var(--surface)',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 14,
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 18 }}>
                        <span
                          style={{
                            position: 'relative',
                            width: 48,
                            height: 48,
                            borderRadius: '50%',
                            background: t.lightOrb,
                            boxShadow:
                              isSelected && resolvedTheme === 'light'
                                ? '0 0 0 3px var(--surface), 0 0 0 5px var(--accent)'
                                : 'inset 0 0 0 1px rgba(0,0,0,0.08)',
                          }}
                        >
                          {isSelected && resolvedTheme === 'light' && (
                            <span
                              style={{
                                position: 'absolute',
                                right: -3,
                                bottom: -3,
                                width: 18,
                                height: 18,
                                borderRadius: '50%',
                                background: 'var(--surface)',
                                border: '1px solid var(--border-strong)',
                                display: 'grid',
                                placeItems: 'center',
                                color: 'var(--accent)',
                              }}
                            >
                              <Sun className="h-3 w-3" />
                            </span>
                          )}
                        </span>
                        <span
                          style={{
                            position: 'relative',
                            width: 48,
                            height: 48,
                            borderRadius: '50%',
                            background: t.darkOrb,
                            boxShadow:
                              isSelected && resolvedTheme === 'dark'
                                ? '0 0 0 3px var(--surface), 0 0 0 5px var(--accent)'
                                : 'inset 0 0 0 1px rgba(255,255,255,0.12)',
                          }}
                        >
                          {isSelected && resolvedTheme === 'dark' && (
                            <span
                              style={{
                                position: 'absolute',
                                right: -3,
                                bottom: -3,
                                width: 18,
                                height: 18,
                                borderRadius: '50%',
                                background: 'var(--surface)',
                                border: '1px solid var(--border-strong)',
                                display: 'grid',
                                placeItems: 'center',
                                color: 'var(--accent)',
                              }}
                            >
                              <Moon className="h-3 w-3" />
                            </span>
                          )}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span style={{ fontSize: 13.5, fontWeight: isSelected ? 600 : 500, color: 'var(--text)' }}>
                          {t.name}
                        </span>
                        {isSelected && <Check className="h-4 w-4 text-[var(--accent)]" />}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Models Tab */}
        {activeTab === 'models' && (
          <div style={{ margin: '-12px -28px 0' }}>
            <ModelSettingsPage
              providers={modelProviders}
              configs={modelConfigs}
              loading={modelConfigsLoading}
              apiHealthy={apiHealthy}
              hasAuthToken={hasAuthToken}
              onRefresh={onRefreshModels}
              onOpenAuthModal={() => onChangeTab('connection')}
              onShowToast={onShowToast}
            />
          </div>
        )}

        {/* Connection & Auth Tab */}
        {activeTab === 'connection' && (
          <div style={{ maxWidth: 560, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <Card padding={5} elevation="low" className="rounded-xl">
              <div className="flex flex-col gap-4">
                <SegmentedControl
                  value={authModeTab}
                  onChange={(v) => onChangeAuthModeTab(v as 'code' | 'token')}
                  label="认证方式"
                  size="sm"
                  layout="fill"
                >
                  <SegmentedControlItem value="code" label="登录码快速登录" />
                  <SegmentedControlItem value="token" label="Bearer Token（高级）" />
                </SegmentedControl>

                {authModeTab === 'code' ? (
                  <div className="flex flex-col gap-3">
                    {loginCodeEnabled === false && (
                      <Banner
                        status="warning"
                        container="card"
                        title="未检测到登录码配置"
                        description="当前后端未启用 FLOWCHIP_LOGIN_CODE，请切换到 Bearer Token。"
                      />
                    )}
                    <div>
                      <div className="form-group-title">后端登录码</div>
                      <label className="input" style={{ height: 38 }}>
                        <input
                          type="password"
                          value={loginCodeInput}
                          onChange={(e) => onChangeLoginCodeInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !authBusy) {
                              e.preventDefault();
                              onLoginWithCode();
                            }
                          }}
                          placeholder="输入后端设置的登录码…"
                        />
                      </label>
                    </div>
                    {authError && (
                      <Banner status="error" container="card" title="登录失败" description={authError} />
                    )}
                    <div style={{ display: 'flex', gap: 8 }}>
                      <Button
                        variant="primary"
                        size="md"
                        isLoading={authBusy}
                        icon={<Check className="h-4 w-4" />}
                        label="登录并连接"
                        onClick={onLoginWithCode}
                      />
                      {hasAuthToken && (
                        <Button
                          variant="secondary"
                          size="md"
                          icon={<LogOut className="h-4 w-4" />}
                          label="退出登录"
                          onClick={onLogout}
                        />
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    <div>
                      <div className="form-group-title">服务访问令牌 (Bearer Token)</div>
                      <label className="input" style={{ height: 38 }}>
                        <input
                          type="password"
                          value={tokenInput}
                          onChange={(e) => onChangeTokenInput(e.target.value)}
                          placeholder="输入至少 24 字符的 FLOWCHIP_TOKENS 访问令牌…"
                        />
                      </label>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <Button
                        variant="primary"
                        size="md"
                        icon={<Check className="h-4 w-4" />}
                        label="保存令牌"
                        onClick={onSaveToken}
                      />
                      {hasAuthToken && (
                        <Button
                          variant="secondary"
                          size="md"
                          icon={<LogOut className="h-4 w-4" />}
                          label="退出登录"
                          onClick={onLogout}
                        />
                      )}
                    </div>
                  </div>
                )}
              </div>
            </Card>

            <Card variant="muted" padding={4} className="rounded-xl">
              <div className="form-group-title mb-2">服务状态</div>
              <div className="flex flex-wrap gap-2">
                <Badge
                  variant={apiHealthy ? 'success' : 'warning'}
                  label={`后端: ${apiHealthy ? '在线' : '未连接'}`}
                />
                <Badge
                  variant={capabilities?.model_configured ? 'success' : 'warning'}
                  label={`模型: ${
                    capabilities?.active_model
                      ? capabilities.active_model.model
                      : capabilities?.model_configured
                      ? '已配置'
                      : '未配置'
                  }`}
                />
                <Badge
                  variant={
                    capabilities?.solver_configured
                      ? capabilities.solver_mode === 'relay' &&
                        (capabilities.compute_nodes_online ?? 0) === 0
                        ? 'warning'
                        : 'success'
                      : 'neutral'
                  }
                  label={`COMSOL: ${
                    !capabilities?.solver_configured
                      ? '未配置'
                      : capabilities.solver_mode === 'relay'
                      ? (capabilities.compute_nodes_online ?? 0) > 0
                        ? `在线 (${capabilities.compute_nodes_online} 节点)`
                        : '等待节点上线'
                      : capabilities.solver_mode || '已就绪'
                  }`}
                />
              </div>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
};
