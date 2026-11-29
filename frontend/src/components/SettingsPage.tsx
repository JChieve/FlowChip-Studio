import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  HardDrive,
  Moon,
  Package,
  Paintbrush,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  Sparkles,
  Star,
  Sun,
  Terminal,
  Trash2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import {
  ApiError,
  DEFAULT_LOCAL_AGENT_URL,
  createModelConfig,
  deleteModelConfig,
  fetchLocalExeBuildStatus,
  fetchModelConfigModels,
  getApiBase,
  getLocalExeDownloadUrl,
  setDefaultModelConfig,
  startLocalExeBuild,
  testModelConfig,
  updateModelConfig,
  type LocalExeBuildStatus,
} from '../api';
import {
  DEFAULT_APPEARANCE,
  buildCustomTheme,
  type AppearancePrefs,
  type ChatWidthPref,
  type ColorSchemePref,
  type FontSizePref,
  type ThemePreset,
} from '../themes';
import type {
  Capabilities,
  ModelConfigInput,
  ModelConfigPublic,
  ModelProviderInfo,
  ModelTestResult,
} from '../types';

export type SettingsTab = 'appearance' | 'models' | 'local';

const FALLBACK_PROVIDERS: ModelProviderInfo[] = [
  { id: 'openai', name: 'OpenAI', protocol: 'openai', base_url: 'https://api.openai.com/v1' },
  { id: 'anthropic', name: 'Anthropic Claude', protocol: 'anthropic', base_url: 'https://api.anthropic.com' },
  { id: 'gemini', name: 'Google Gemini', protocol: 'openai', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { id: 'qwen', name: '通义千问 / 百炼', protocol: 'openai', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', base_url: 'https://api.deepseek.com' },
  { id: 'moonshot', name: 'Moonshot / Kimi', protocol: 'openai', base_url: 'https://api.moonshot.cn/v1' },
  { id: 'glm', name: '智谱 GLM', protocol: 'openai', base_url: 'https://open.bigmodel.cn/api/paas/v4' },
  { id: 'doubao', name: '豆包 / 火山方舟', protocol: 'openai', base_url: 'https://ark.cn-beijing.volces.com/api/v3' },
  { id: 'siliconflow', name: '硅基流动', protocol: 'openai', base_url: 'https://api.siliconflow.cn/v1' },
  { id: 'openrouter', name: 'OpenRouter', protocol: 'openai', base_url: 'https://openrouter.ai/api/v1' },
  { id: 'opencode_go', name: 'OpenCode Go', protocol: 'openai', base_url: 'https://opencode.ai/inference/go/openai/v1' },
  { id: 'azure', name: 'Azure OpenAI v1', protocol: 'openai', base_url: null },
  { id: 'ollama', name: 'Ollama', protocol: 'openai', base_url: 'http://localhost:11434/v1' },
  { id: 'custom', name: '自定义 OpenAI 兼容', protocol: 'openai', base_url: null },
];

const SUGGESTED_MODELS: Record<string, string[]> = {
  openai: ['gpt-4o', 'gpt-4.1', 'o4-mini'],
  anthropic: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest'],
  gemini: ['gemini-2.5-pro', 'gemini-2.5-flash'],
  qwen: ['qwen-plus', 'qwen-max', 'qwen3-235b-a22b'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  moonshot: ['kimi-k2-0711-preview', 'moonshot-v1-8k'],
  glm: ['glm-4-plus', 'glm-4-air'],
  doubao: ['doubao-1-5-pro-32k-250115'],
  siliconflow: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3'],
  openrouter: ['openai/gpt-4o', 'anthropic/claude-sonnet-4'],
  opencode_go: ['deepseek-v4-pro', 'glm-5.3', 'kimi-k3', 'qwen4-max'],
  azure: ['gpt-4o'],
  ollama: ['qwen2.5:14b', 'llama3.3'],
  custom: ['gpt-4o'],
};

function formatBackendError(codeOrDetail: string): string {
  const map: Record<string, string> = {
    MODEL_AUTH_FAILED: '鉴权失败 (401/403)，请检查 API Key',
    MODEL_RATE_LIMITED: '触发限流 (429)，请稍后重试',
    MODEL_OR_ENDPOINT_NOT_FOUND: '模型或接口地址不存在 (404)',
    MODEL_TIMEOUT: '请求超时，请检查网络或增大 Timeout',
    MODEL_TOOL_CALLING_UNSUPPORTED: '模型未通过 Tool Calling 检查',
    MODEL_REQUEST_FAILED: '模型请求失败，请检查地址与网络',
    MODEL_LIST_UNAVAILABLE: '该接口未提供 /models 列表，请手动填写模型 ID',
    API_KEY_REQUIRED: '当前供应商需要填写 API Key',
    API_KEY_REQUIRED_FOR_NEW_ENDPOINT: '修改供应商或地址后需重新填写 API Key',
    MODEL_CONFIG_LIMIT_REACHED: '最多保存 50 个模型配置',
    MODEL_CONFIG_NOT_FOUND: '配置不存在或已被删除',
  };
  return map[codeOrDetail] || codeOrDetail;
}

interface ModelFormState {
  name: string;
  provider: string;
  model: string;
  base_url: string;
  api_key: string;
  temperature: string;
  max_tokens: string;
  timeout: string;
  max_retries: string;
}

function makeEmptyForm(providerList: ModelProviderInfo[], providerId = 'deepseek'): ModelFormState {
  const p = providerList.find((item) => item.id === providerId) || providerList[0];
  return {
    name: p.id === 'custom' ? '自定义网关' : p.name,
    provider: p.id,
    model: SUGGESTED_MODELS[p.id]?.[0] || '',
    base_url: p.base_url || '',
    api_key: '',
    temperature: '',
    max_tokens: '4096',
    timeout: '60',
    max_retries: '1',
  };
}

export interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeTab: SettingsTab;
  onChangeTab: (tab: SettingsTab) => void;
  appearance: AppearancePrefs;
  resolvedTheme: 'light' | 'dark';
  allThemes: ThemePreset[];
  onUpdateAppearance: (patch: Partial<AppearancePrefs>) => void;
  onAddCustomTheme: (theme: ThemePreset) => void;
  onDeleteCustomTheme: (themeId: string) => void;
  // Models
  modelProviders: ModelProviderInfo[];
  modelConfigs: ModelConfigPublic[];
  modelConfigsLoading: boolean;
  onRefreshModels: () => Promise<void>;
  onShowToast: (msg: string) => void;
  // Local Agent & Capabilities
  apiHealthy: boolean | null;
  hasAuthToken: boolean;
  localMode: boolean;
  probingLocalAgent: boolean;
  capabilities: Capabilities | null;
  onConnectLocalAgent: (url: string) => void;
}

const SchemeWireframe: React.FC<{
  variant: 'system' | 'light' | 'dark';
  themePreset: ThemePreset;
}> = ({ variant, themePreset }) => {
  const renderPane = (mode: 'light' | 'dark') => {
    const pal = mode === 'dark' ? themePreset.dark : themePreset.light;
    const isDark = mode === 'dark';
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          background: pal.bg,
          height: '100%',
        }}
      >
        <div
          style={{
            width: '28%',
            background: pal.bgSidebar,
            borderRight: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)'}`,
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
          }}
        >
          <div style={{ height: 8, borderRadius: 4, background: pal.surface }} />
          <div style={{ height: 5, width: '75%', borderRadius: 3, background: pal.surfaceActive }} />
          <div style={{ height: 5, width: '60%', borderRadius: 3, background: pal.surfaceHover }} />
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
              <div style={{ height: 6, width: '70%', borderRadius: 3, background: pal.surfaceActive }} />
              <div style={{ height: 5, width: '52%', borderRadius: 3, background: pal.surface2 }} />
            </div>
            <div
              style={{
                width: 34,
                height: 44,
                borderRadius: 6,
                background: pal.surface,
                border: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)'}`,
                padding: 5,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ height: 3, borderRadius: 2, background: '#14b8a6' }} />
              <div style={{ height: 3, borderRadius: 2, background: pal.accent }} />
              <div style={{ height: 3, borderRadius: 2, background: '#eab308' }} />
            </div>
          </div>
          <div
            style={{
              height: 16,
              borderRadius: 6,
              background: pal.surface,
              border: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.1)'}`,
              padding: '0 6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ height: 4, width: '40%', borderRadius: 2, background: pal.surfaceActive }} />
            <div style={{ width: 8, height: 8, borderRadius: '50%', background: pal.accent }} />
          </div>
        </div>
      </div>
    );
  };

  if (variant === 'system') {
    return (
      <div style={{ position: 'relative', height: 92, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)' }}>
        <div style={{ position: 'absolute', inset: 0, display: 'flex' }}>{renderPane('light')}</div>
        <div style={{ position: 'absolute', inset: 0, clipPath: 'inset(0 0 0 50%)', display: 'flex' }}>
          {renderPane('dark')}
        </div>
      </div>
    );
  }

  return (
    <div style={{ height: 92, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)', display: 'flex' }}>
      {renderPane(variant)}
    </div>
  );
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  activeTab,
  onChangeTab,
  appearance,
  resolvedTheme,
  allThemes,
  onUpdateAppearance,
  onAddCustomTheme,
  onDeleteCustomTheme,
  modelProviders,
  modelConfigs,
  modelConfigsLoading,
  onRefreshModels,
  onShowToast,
  apiHealthy,
  hasAuthToken,
  localMode,
  probingLocalAgent,
  capabilities,
  onConnectLocalAgent,
}) => {
  const providerList = modelProviders.length > 0 ? modelProviders : FALLBACK_PROVIDERS;
  const activeThemePreset = useMemo(
    () => allThemes.find((c) => c.id === appearance.themeId) || allThemes[0],
    [allThemes, appearance.themeId]
  );
  const [creatingTheme, setCreatingTheme] = useState(false);
  const [customThemeName, setCustomThemeName] = useState('');
  const [customThemeColor, setCustomThemeColor] = useState('#0d9488');

  // Model editor state
  const [editingId, setEditingId] = useState<string | null>(() => modelConfigs[0]?.id || null);
  const [form, setForm] = useState<ModelFormState>(() => makeEmptyForm(providerList, 'deepseek'));
  const [showKey, setShowKey] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ModelTestResult>>({});
  const [discoveringId, setDiscoveringId] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [discoverError, setDiscoverError] = useState<string | null>(null);

  // Local Agent & PyInstaller packaging state
  const [localAgentUrl, setLocalAgentUrl] = useState<string>(
    () => getApiBase() || DEFAULT_LOCAL_AGENT_URL
  );
  const [localOsTab, setLocalOsTab] = useState<'win' | 'unix'>('win');
  const [exeStatus, setExeStatus] = useState<LocalExeBuildStatus | null>(null);
  const [exeLoading, setExeLoading] = useState(false);
  const [exeTriggering, setExeTriggering] = useState(false);

  const editingConfig = useMemo(
    () => modelConfigs.find((c) => c.id === editingId) || null,
    [modelConfigs, editingId]
  );

  const refreshExeBuildStatus = useCallback(async () => {
    if (!apiHealthy || !localMode) {
      setExeStatus(null);
      return;
    }
    setExeLoading(true);
    try {
      const st = await fetchLocalExeBuildStatus();
      setExeStatus(st);
    } catch {
      setExeStatus(null);
    } finally {
      setExeLoading(false);
    }
  }, [apiHealthy, localMode]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (isOpen && activeTab === 'local' && apiHealthy && localMode) {
      void refreshExeBuildStatus();
    }
  }, [isOpen, activeTab, apiHealthy, localMode, refreshExeBuildStatus]);

  useEffect(() => {
    if (!isOpen || activeTab !== 'local' || exeStatus?.state !== 'running') return;
    const timer = window.setInterval(() => {
      void refreshExeBuildStatus();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [isOpen, activeTab, exeStatus?.state, refreshExeBuildStatus]);

  useEffect(() => {
    if (modelConfigs.length > 0 && editingId && !modelConfigs.some((c) => c.id === editingId)) {
      setEditingId(modelConfigs[0].id);
    }
  }, [modelConfigs, editingId]);

  useEffect(() => {
    setFormError(null);
    setDiscoverError(null);
    setShowKey(false);
    if (!editingConfig) {
      setDiscoveredModels([]);
      return;
    }
    setDiscoveredModels(editingConfig.available_models || []);
    setForm({
      name: editingConfig.name,
      provider: editingConfig.provider,
      model: editingConfig.model,
      base_url: editingConfig.base_url || '',
      api_key: '',
      temperature: editingConfig.temperature !== null ? String(editingConfig.temperature) : '',
      max_tokens: String(editingConfig.max_tokens ?? 4096),
      timeout: String(editingConfig.timeout ?? 60),
      max_retries: String(editingConfig.max_retries ?? 1),
    });
  }, [editingConfig]);

  if (!isOpen) return null;

  const needsAuth = !apiHealthy || !hasAuthToken;
  const activeTest = editingId ? testResults[editingId] : undefined;
  const localWinStartCmd = `git clone https://github.com/JChieve/FlowChip-Studio.git\ncd FlowChip-Studio\n.\\deploy\\start-local.bat`;
  const localUnixStartCmd = `git clone https://github.com/JChieve/FlowChip-Studio.git\ncd FlowChip-Studio\nbash deploy/start-local.sh`;
  const pyInstallerCmd = `powershell -ExecutionPolicy Bypass -File .\\deploy\\build-local-exe.ps1`;

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onShowToast(`已复制${label}`);
    } catch {
      onShowToast('复制失败，请手动选中复制');
    }
  };

  const handleStartExeBuild = async () => {
    setExeTriggering(true);
    try {
      const st = await startLocalExeBuild(false);
      setExeStatus(st);
      onShowToast('已启动 PyInstaller 打包任务，请稍候查看实时日志');
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : String(err);
      onShowToast(`启动打包失败: ${msg}`);
    } finally {
      setExeTriggering(false);
    }
  };

  const startCreateModel = (providerId = 'deepseek') => {
    setEditingId(null);
    setDiscoveredModels([]);
    setDiscoverError(null);
    setFormError(null);
    setShowKey(false);
    setForm(makeEmptyForm(providerList, providerId));
  };

  const handleSelectProvider = (providerId: string) => {
    const target = providerList.find((p) => p.id === providerId);
    if (!target) return;
    const prevProvider = providerList.find((p) => p.id === form.provider);
    const shouldReplaceName =
      !editingId && (!form.name.trim() || form.name === prevProvider?.name || form.name === '自定义网关');
    const suggested = SUGGESTED_MODELS[providerId]?.[0] || '';
    const prevSuggested = SUGGESTED_MODELS[form.provider] || [];
    const shouldReplaceModel = !editingId && (!form.model.trim() || prevSuggested.includes(form.model));
    setForm((prev) => ({
      ...prev,
      provider: providerId,
      name: shouldReplaceName ? (providerId === 'custom' ? '自定义网关' : target.name) : prev.name,
      base_url: target.base_url || '',
      model: shouldReplaceModel ? suggested : prev.model,
    }));
    setFormError(null);
  };

  const handleDiscoverModels = async (configId: string, silentError = false) => {
    setDiscoveringId(configId);
    setDiscoverError(null);
    try {
      const res = await fetchModelConfigModels(configId);
      const ids = res.models.map((m) => m.id);
      setDiscoveredModels(ids);
      if (ids.length === 0) {
        if (!silentError) setDiscoverError('接口返回空列表，请手动输入模型 ID');
      } else {
        await onRefreshModels();
        onShowToast(`已拉取 ${ids.length} 个可用模型`);
      }
    } catch (err) {
      const msg = err instanceof ApiError ? formatBackendError(err.detail) : String(err);
      if (!silentError) setDiscoverError(msg);
    } finally {
      setDiscoveringId(null);
    }
  };

  const handleTestModel = async (configId: string) => {
    setTestingId(configId);
    try {
      const res = await testModelConfig(configId);
      setTestResults((prev) => ({ ...prev, [configId]: res }));
      if (res.ok) onShowToast(`连通测试通过 (${res.latency_ms}ms)`);
      else onShowToast(`测试未通过: ${formatBackendError(res.error)}`);
    } catch (err) {
      const msg = err instanceof ApiError ? formatBackendError(err.detail) : String(err);
      setTestResults((prev) => ({ ...prev, [configId]: { ok: false, error: msg } }));
      onShowToast(`测试失败: ${msg}`);
    } finally {
      setTestingId(null);
    }
  };

  const handleSaveModel = async (andTest = false) => {
    setFormError(null);
    const name = form.name.trim();
    const model = form.model.trim();
    const baseUrl = form.base_url.trim();
    const apiKey = form.api_key.trim();

    if (!name) return setFormError('请填写配置名称');
    if (!model) return setFormError('请填写默认模型 ID');
    if (!baseUrl) return setFormError('请填写 API Base URL');
    if (!editingId && !apiKey && form.provider !== 'ollama') return setFormError('请填写 API Key');

    const tempVal = form.temperature.trim() === '' ? null : Number(form.temperature);
    const payload: ModelConfigInput = {
      name,
      provider: form.provider,
      model,
      base_url: baseUrl,
      api_key: apiKey ? apiKey : null,
      temperature: tempVal,
      max_tokens: Number(form.max_tokens || 4096),
      timeout: Number(form.timeout || 60),
      max_retries: Number(form.max_retries || 1),
    };

    setSaving(true);
    try {
      let saved: ModelConfigPublic;
      if (editingId) {
        saved = await updateModelConfig(editingId, payload);
        onShowToast(`已更新「${saved.name}」`);
      } else {
        saved = await createModelConfig(payload);
        setEditingId(saved.id);
        onShowToast(`已添加「${saved.name}」`);
      }
      await onRefreshModels();
      await handleDiscoverModels(saved.id, true);
      if (andTest) await handleTestModel(saved.id);
    } catch (err) {
      setFormError(err instanceof ApiError ? formatBackendError(err.detail) : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteModel = async (cfg: ModelConfigPublic) => {
    try {
      await deleteModelConfig(cfg.id);
      if (editingId === cfg.id) startCreateModel(cfg.provider);
      await onRefreshModels();
      onShowToast(`已删除「${cfg.name}」`);
    } catch (err) {
      onShowToast(err instanceof ApiError ? formatBackendError(err.detail) : '删除失败');
    }
  };

  const handleSetDefaultModel = async (configId: string) => {
    try {
      const updated = await setDefaultModelConfig(configId);
      await onRefreshModels();
      onShowToast(`已将「${updated.name}」设为默认`);
    } catch (err) {
      onShowToast(err instanceof ApiError ? formatBackendError(err.detail) : '设置失败');
    }
  };

  const tabTitle =
    activeTab === 'appearance'
      ? '外观'
      : activeTab === 'models'
      ? '模型服务与 API 接入'
      : '本地 Agent 与打包';

  return (
    <div
      className="settings-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="settings-modal-shell" role="dialog" aria-modal="true" aria-label="设置">
        {/* Left Navigation Sidebar */}
        <aside className="settings-modal-sidebar">
          <div className="settings-nav-group">常规</div>
          <button
            type="button"
            className={`settings-nav-item ${activeTab === 'appearance' ? 'active' : ''}`}
            onClick={() => onChangeTab('appearance')}
          >
            <Palette className="h-4 w-4" />
            <span>外观</span>
          </button>

          <div className="settings-nav-group">本地与模型</div>
          <button
            type="button"
            className={`settings-nav-item ${activeTab === 'models' ? 'active' : ''}`}
            onClick={() => {
              onChangeTab('models');
              void onRefreshModels();
            }}
          >
            <Cpu className="h-4 w-4" />
            <span>模型与 API</span>
            {modelConfigs.length > 0 && (
              <span className="settings-nav-badge">{modelConfigs.length}</span>
            )}
          </button>
          <button
            type="button"
            className={`settings-nav-item ${activeTab === 'local' ? 'active' : ''}`}
            onClick={() => onChangeTab('local')}
          >
            <HardDrive className="h-4 w-4" />
            <span>本地 Agent</span>
            <span
              className="settings-status-dot"
              style={{
                background: apiHealthy ? 'var(--success)' : 'var(--warning)',
              }}
            />
          </button>
        </aside>

        {/* Right Content Pane */}
        <div className="settings-modal-main">
          <header className="settings-modal-header">
            <div className="settings-breadcrumb">
              <span style={{ color: 'var(--text-3)' }}>设置</span>
              <span style={{ color: 'var(--text-3)' }}>/</span>
              <strong>{tabTitle}</strong>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={onClose}
              aria-label="关闭设置"
            >
              <X className="h-4 w-4" />
            </button>
          </header>

          <div className="settings-modal-body scroll">
            {/* 1. Appearance */}
            {activeTab === 'appearance' && (
              <div className="settings-section-stack">
                <section>
                  <h3 className="settings-section-title">外观模式</h3>
                  <div className="settings-scheme-grid">
                    {(
                      [
                        { id: 'system', label: '跟随系统' },
                        { id: 'light', label: '浅色' },
                        { id: 'dark', label: '深色' },
                      ] as const
                    ).map((opt) => {
                      const selected = appearance.colorScheme === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onUpdateAppearance({ colorScheme: opt.id as ColorSchemePref })}
                          className={`settings-scheme-card ${selected ? 'active' : ''}`}
                        >
                          <SchemeWireframe variant={opt.id} themePreset={activeThemePreset} />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <h3 className="settings-section-title" style={{ margin: 0 }}>主题配色</h3>
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Paintbrush className="h-3.5 w-3.5" />}
                        label={creatingTheme ? '取消创建' : '自定义主题'}
                        onClick={() => setCreatingTheme((v) => !v)}
                      />
                    </div>
                  </div>

                  {creatingTheme && (
                    <div className="settings-custom-bar">
                      <input
                        type="color"
                        value={customThemeColor}
                        onChange={(e) => setCustomThemeColor(e.target.value)}
                        title="选择主题主色调"
                        style={{ width: 34, height: 34, border: 0, borderRadius: 8, cursor: 'pointer', background: 'transparent' }}
                      />
                      <div className="input" style={{ flex: 1, minWidth: 160, height: 34 }}>
                        <input
                          type="text"
                          value={customThemeName}
                          onChange={(e) => setCustomThemeName(e.target.value)}
                          placeholder="输入自定义主题名称（自动搭配浅/深与侧边栏色）"
                        />
                      </div>
                      <Button
                        variant="primary"
                        size="sm"
                        icon={<Check className="h-3.5 w-3.5" />}
                        label="生成并应用"
                        onClick={() => {
                          const id = `custom-${Date.now().toString(36)}`;
                          const created = buildCustomTheme(id, customThemeName || '自定义主题', customThemeColor);
                          onAddCustomTheme(created);
                          onUpdateAppearance({ themeId: created.id });
                          setCustomThemeName('');
                          setCreatingTheme(false);
                          onShowToast(`已创建并应用主题「${created.name}」`);
                        }}
                      />
                    </div>
                  )}

                  <div className="settings-theme-grid">
                    {allThemes.map((t) => {
                      const isSelected = appearance.themeId === t.id;
                      return (
                        <div
                          key={t.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => onUpdateAppearance({ themeId: t.id })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onUpdateAppearance({ themeId: t.id });
                            }
                          }}
                          className={`settings-theme-card ${isSelected ? 'active' : ''}`}
                        >
                          <div className="settings-theme-orbs">
                            <button
                              type="button"
                              className="settings-theme-orb-btn"
                              title={`使用 ${t.name}（浅色）`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateAppearance({ themeId: t.id, colorScheme: 'light' });
                              }}
                            >
                              <span
                                className={`settings-theme-orb ${isSelected && resolvedTheme === 'light' ? 'ring' : ''}`}
                                style={{ background: t.lightOrb, display: 'block' }}
                              >
                                {isSelected && resolvedTheme === 'light' && (
                                  <span className="settings-orb-badge">
                                    <Sun className="h-3 w-3" />
                                  </span>
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="settings-theme-orb-btn"
                              title={`使用 ${t.name}（深色）`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateAppearance({ themeId: t.id, colorScheme: 'dark' });
                              }}
                            >
                              <span
                                className={`settings-theme-orb ${isSelected && resolvedTheme === 'dark' ? 'ring' : ''}`}
                                style={{ background: t.darkOrb, display: 'block' }}
                              >
                                {isSelected && resolvedTheme === 'dark' && (
                                  <span className="settings-orb-badge">
                                    <Moon className="h-3 w-3" />
                                  </span>
                                )}
                              </span>
                            </button>
                          </div>
                          <div className="settings-theme-label">
                            <span>{t.name}</span>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              {t.isCustom && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon btn-sm"
                                  title="删除自定义主题"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onDeleteCustomTheme(t.id);
                                  }}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                              {isSelected && <Check className="h-3.5 w-3.5 text-[var(--accent)]" />}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <h3 className="settings-section-title" style={{ margin: 0 }}>界面微调</h3>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<RotateCcw className="h-3.5 w-3.5" />}
                      label="恢复默认"
                      onClick={() => onUpdateAppearance({ ...DEFAULT_APPEARANCE })}
                    />
                  </div>
                  <div className="settings-rows-card">
                    <div className="settings-row">
                      <div>
                        <div className="settings-row-info">对比度</div>
                        <div className="settings-row-sub">调节界面边框与分割线的清晰度</div>
                      </div>
                      <div className="settings-row-control">
                        <span className="settings-slider-pill">{appearance.contrast}%</span>
                        <input
                          type="range"
                          className="settings-range"
                          min={80}
                          max={130}
                          step={5}
                          value={appearance.contrast}
                          onChange={(e) => onUpdateAppearance({ contrast: Number(e.target.value) })}
                        />
                      </div>
                    </div>

                    <div className="settings-row">
                      <div>
                        <div className="settings-row-info">玻璃透明度</div>
                        <div className="settings-row-sub">调节弹窗与浮层背景的通透程度</div>
                      </div>
                      <div className="settings-row-control">
                        <span className="settings-slider-pill">{appearance.glassOpacity}%</span>
                        <input
                          type="range"
                          className="settings-range"
                          min={60}
                          max={100}
                          step={2}
                          value={appearance.glassOpacity}
                          onChange={(e) => onUpdateAppearance({ glassOpacity: Number(e.target.value) })}
                        />
                      </div>
                    </div>

                    <div className="settings-row">
                      <div>
                        <div className="settings-row-info">对话宽度</div>
                        <div className="settings-row-sub">设置消息内容与输入框在大屏下的最大宽度</div>
                      </div>
                      <select
                        className="settings-select"
                        value={appearance.chatWidth}
                        onChange={(e) => onUpdateAppearance({ chatWidth: e.target.value as ChatWidthPref })}
                      >
                        <option value="compact">紧凑 (620px)</option>
                        <option value="comfortable">舒适 (740px)</option>
                        <option value="wide">宽屏 (900px)</option>
                        <option value="full">全宽 (100%)</option>
                      </select>
                    </div>

                    <div className="settings-row">
                      <div>
                        <div className="settings-row-info">正文字号</div>
                        <div className="settings-row-sub">调节全局界面与对话阅读字号</div>
                      </div>
                      <select
                        className="settings-select"
                        value={appearance.fontSize}
                        onChange={(e) => onUpdateAppearance({ fontSize: e.target.value as FontSizePref })}
                      >
                        <option value="sm">紧凑 (13px)</option>
                        <option value="md">标准 (14px)</option>
                        <option value="lg">大号 (15px)</option>
                      </select>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {/* 2. Models & API */}
            {activeTab === 'models' && (
              <div className="settings-section-stack">
                {needsAuth && (
                  <Banner
                    status="warning"
                    container="card"
                    icon={<HardDrive className="h-4 w-4" />}
                    title="本地 Agent 未连接"
                    description="请先启动本机 FlowChip Agent，再管理你自己的模型 API Key。"
                    endContent={
                      <Button variant="primary" size="sm" label="去启动本地 Agent" onClick={() => onChangeTab('local')} />
                    }
                  />
                )}

                {/* Configured Key Pills */}
                <div className="settings-card">
                  <div className="settings-card-head">
                    <span>已接入配置 ({modelConfigs.length})</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <Button
                        variant="ghost"
                        size="sm"
                        isLoading={modelConfigsLoading}
                        icon={<RefreshCw className="h-3.5 w-3.5" />}
                        label="刷新"
                        onClick={() => void onRefreshModels()}
                      />
                      <Button
                        variant="primary"
                        size="sm"
                        icon={<Plus className="h-3.5 w-3.5" />}
                        label="添加配置"
                        onClick={() => startCreateModel('deepseek')}
                      />
                    </div>
                  </div>
                  {modelConfigs.length === 0 ? (
                    <div style={{ fontSize: 13, color: 'var(--text-3)', padding: '6px 0' }}>
                      暂无模型配置，在下方选择供应商并填写 API Key 保存后会自动拉取可用模型。
                    </div>
                  ) : (
                    <div className="settings-config-chips">
                      {modelConfigs.map((cfg) => (
                        <button
                          key={cfg.id}
                          type="button"
                          className={`settings-config-chip ${editingId === cfg.id ? 'active' : ''}`}
                          onClick={() => setEditingId(cfg.id)}
                        >
                          <span style={{ fontWeight: 500 }}>{cfg.name}</span>
                          <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                            {cfg.available_models && cfg.available_models.length > 0
                              ? `${cfg.available_models.length} 模型`
                              : cfg.model}
                          </span>
                          {cfg.is_default && <Star className="h-3 w-3 text-[var(--accent)] fill-current" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Editor Card */}
                <div className="settings-card">
                  <div className="settings-card-head">
                    <span>{editingConfig ? `编辑配置 · ${editingConfig.name}` : '新建模型配置'}</span>
                    {editingConfig && (
                      <div style={{ display: 'flex', gap: 6 }}>
                        {!editingConfig.is_default && (
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Star className="h-3.5 w-3.5" />}
                            label="设为默认"
                            onClick={() => void handleSetDefaultModel(editingConfig.id)}
                          />
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Trash2 className="h-3.5 w-3.5" />}
                          label="删除"
                          onClick={() => void handleDeleteModel(editingConfig)}
                        />
                      </div>
                    )}
                  </div>

                  <div className="provider-pills" style={{ marginBottom: 14 }}>
                    {providerList.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`provider-pill ${form.provider === p.id ? 'active' : ''}`}
                        onClick={() => handleSelectProvider(p.id)}
                      >
                        {p.name}
                      </button>
                    ))}
                  </div>

                  <div className="form-row-2">
                    <div className="form-field">
                      <label>配置名称</label>
                      <div className="input">
                        <input
                          type="text"
                          value={form.name}
                          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                          placeholder="例如：DeepSeek / OpenAI"
                        />
                      </div>
                    </div>

                    <div className="form-field">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <label>API Key</label>
                        {editingConfig?.has_api_key && (
                          <span style={{ fontSize: 11, color: 'var(--success)' }}>● 已加密保存</span>
                        )}
                      </div>
                      <div className="input">
                        <input
                          type={showKey ? 'text' : 'password'}
                          className="mono"
                          value={form.api_key}
                          onChange={(e) => setForm((f) => ({ ...f, api_key: e.target.value }))}
                          placeholder={editingConfig ? '留空保持原密钥不变' : 'sk-...'}
                        />
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon btn-sm"
                          onClick={() => setShowKey((s) => !s)}
                        >
                          {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="form-row-2" style={{ marginTop: 10 }}>
                    <div className="form-field">
                      <label>Base URL</label>
                      <div className="input">
                        <input
                          type="text"
                          className="mono"
                          value={form.base_url}
                          onChange={(e) => setForm((f) => ({ ...f, base_url: e.target.value }))}
                          placeholder="https://api.example.com/v1"
                        />
                      </div>
                    </div>

                    <div className="form-field">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <label>默认模型 ID</label>
                        {editingConfig && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                            disabled={discoveringId === editingConfig.id}
                            onClick={() => void handleDiscoverModels(editingConfig.id, false)}
                          >
                            <RefreshCw className={`h-3 w-3 ${discoveringId === editingConfig.id ? 'spin' : ''}`} />
                            刷新列表
                          </button>
                        )}
                      </div>
                      <div className="input">
                        <Sparkles className="icon icon-sm" style={{ color: 'var(--accent)' }} />
                        <input
                          type="text"
                          className="mono"
                          value={form.model}
                          onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
                          placeholder="输入或点击下方模型"
                        />
                      </div>
                    </div>
                  </div>

                  {discoveredModels.length > 0 && (
                    <div className="discovered-models" style={{ marginTop: 10 }}>
                      <div style={{ fontSize: 11.5, color: 'var(--text-2)', marginBottom: 6 }}>
                        可用模型 ({discoveredModels.length})：
                      </div>
                      <div className="discovered-models-list scroll" style={{ maxHeight: 110 }}>
                        {discoveredModels.slice(0, 80).map((id) => (
                          <button
                            key={id}
                            type="button"
                            className={`model-tag ${form.model === id ? 'active' : ''}`}
                            onClick={() => setForm((f) => ({ ...f, model: id }))}
                          >
                            {id}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {discoverError && (
                    <div className="form-hint" style={{ color: 'var(--warning)', marginTop: 6 }}>
                      {discoverError}
                    </div>
                  )}

                  {/* Collapsible Advanced */}
                  <div style={{ marginTop: 12 }}>
                    <button
                      type="button"
                      className="inspector-collapse-btn"
                      onClick={() => setShowAdvanced((v) => !v)}
                    >
                      {showAdvanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                      <Wrench className="h-3.5 w-3.5" />
                      <span>高级参数</span>
                    </button>
                    {showAdvanced && (
                      <div className="form-row-4" style={{ marginTop: 8 }}>
                        <div className="form-field">
                          <label>Temperature</label>
                          <div className="input">
                            <input
                              type="number"
                              step="0.1"
                              min="0"
                              max="2"
                              value={form.temperature}
                              onChange={(e) => setForm((f) => ({ ...f, temperature: e.target.value }))}
                              placeholder="默认"
                            />
                          </div>
                        </div>
                        <div className="form-field">
                          <label>Max Tokens</label>
                          <div className="input">
                            <input
                              type="number"
                              value={form.max_tokens}
                              onChange={(e) => setForm((f) => ({ ...f, max_tokens: e.target.value }))}
                            />
                          </div>
                        </div>
                        <div className="form-field">
                          <label>Timeout (s)</label>
                          <div className="input">
                            <input
                              type="number"
                              value={form.timeout}
                              onChange={(e) => setForm((f) => ({ ...f, timeout: e.target.value }))}
                            />
                          </div>
                        </div>
                        <div className="form-field">
                          <label>重试次数</label>
                          <div className="input">
                            <input
                              type="number"
                              value={form.max_retries}
                              onChange={(e) => setForm((f) => ({ ...f, max_retries: e.target.value }))}
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {formError && (
                    <div style={{ marginTop: 10 }}>
                      <Banner status="error" container="card" title="校验未通过" description={formError} />
                    </div>
                  )}

                  {activeTest && (
                    <div style={{ marginTop: 10 }}>
                      <Banner
                        status={activeTest.ok ? 'success' : 'error'}
                        container="card"
                        title={activeTest.ok ? `连通通过 (${activeTest.latency_ms}ms)` : '连通测试未通过'}
                        description={activeTest.ok ? activeTest.model : formatBackendError(activeTest.error)}
                      />
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
                    <Button
                      variant="secondary"
                      size="sm"
                      isDisabled={saving || needsAuth}
                      icon={<Check className="h-3.5 w-3.5" />}
                      label={saving ? '保存中…' : editingConfig ? '保存修改' : '保存配置'}
                      onClick={() => void handleSaveModel(false)}
                    />
                    <Button
                      variant="primary"
                      size="sm"
                      isLoading={saving || testingId !== null}
                      isDisabled={needsAuth}
                      icon={<Zap className="h-3.5 w-3.5" />}
                      label="保存并测试"
                      onClick={() => void handleSaveModel(true)}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* 3. Local Agent & PyInstaller Packaging */}
            {activeTab === 'local' && (
              <div className="settings-section-stack">
                <section>
                  <h3 className="settings-section-title">本地 Agent 运行状态</h3>
                  <div className="settings-rows-card">
                    <div className="settings-row">
                      <div className="settings-row-info">
                        <Server className="h-4 w-4 text-[var(--text-2)]" />
                        <span>本地 Agent 服务</span>
                      </div>
                      <Badge
                        variant={apiHealthy ? 'success' : 'warning'}
                        label={apiHealthy ? (localMode ? '本机在线' : '已连接') : '未连接'}
                      />
                    </div>
                    <div className="settings-row">
                      <div className="settings-row-info">
                        <Cpu className="h-4 w-4 text-[var(--text-2)]" />
                        <span>默认大模型</span>
                      </div>
                      <Badge
                        variant={capabilities?.model_configured ? 'success' : 'warning'}
                        label={
                          capabilities?.active_model
                            ? capabilities.active_model.model
                            : capabilities?.model_configured
                            ? '已配置'
                            : '未配置（去模型与 API 填写）'
                        }
                      />
                    </div>
                    <div className="settings-row">
                      <div className="settings-row-info">
                        <Zap className="h-4 w-4 text-[var(--text-2)]" />
                        <span>本机 COMSOL 仿真</span>
                      </div>
                      <Badge
                        variant={capabilities?.solver_configured ? 'success' : 'neutral'}
                        label={
                          capabilities?.solver_configured
                            ? capabilities.solver_mode || '已就绪'
                            : '未检测到（CAD 正常可用）'
                        }
                      />
                    </div>
                  </div>
                </section>

                <section>
                  <h3 className="settings-section-title">启动与连接本地 FlowChip Agent</h3>
                  <div className="settings-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-2)' }}>
                      <ShieldCheck className="h-4 w-4 text-[var(--success)]" />
                      <span>所有项目记录、CAD 文件与你自己的 API Key 均 100% 保存在本机（~/.flowchip-studio），仅监听 127.0.0.1。</span>
                    </div>

                    <div className="local-guide-cmd-box">
                      <div className="local-guide-cmd-head">
                        <div className="portal-seg-tabs">
                          <button
                            type="button"
                            className={`portal-seg-tab ${localOsTab === 'win' ? 'active' : ''}`}
                            onClick={() => setLocalOsTab('win')}
                          >
                            Windows
                          </button>
                          <button
                            type="button"
                            className={`portal-seg-tab ${localOsTab === 'unix' ? 'active' : ''}`}
                            onClick={() => setLocalOsTab('unix')}
                          >
                            macOS / Linux
                          </button>
                        </div>
                        <button
                          type="button"
                          className="local-guide-copy"
                          onClick={() =>
                            void copyText(
                              localOsTab === 'win' ? localWinStartCmd : localUnixStartCmd,
                              '一键启动命令'
                            )
                          }
                        >
                          <Copy className="h-3.5 w-3.5" />
                          <span>复制命令</span>
                        </button>
                      </div>
                      <pre className="local-guide-pre mono">
                        {localOsTab === 'win' ? localWinStartCmd : localUnixStartCmd}
                      </pre>
                    </div>

                    <div className="form-field">
                      <label>本地 Agent 地址</label>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <div className="input" style={{ height: 38, flex: 1 }}>
                          <input
                            type="text"
                            className="mono"
                            value={localAgentUrl}
                            onChange={(e) => setLocalAgentUrl(e.target.value)}
                            placeholder={DEFAULT_LOCAL_AGENT_URL}
                          />
                        </div>
                        <Button
                          variant="primary"
                          size="sm"
                          isLoading={probingLocalAgent}
                          icon={<RefreshCw className="h-3.5 w-3.5" />}
                          label="检测并连接"
                          onClick={() => onConnectLocalAgent(localAgentUrl)}
                        />
                      </div>
                    </div>
                  </div>
                </section>

                <section>
                  <h3 className="settings-section-title">PyInstaller 打包独立 .exe（免安装 Python）</h3>
                  <div className="settings-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13.5, fontWeight: 600 }}>
                        <Package className="h-4 w-4 text-[var(--text-2)]" />
                        <span>生成单文件 FlowChipStudio.exe</span>
                      </span>
                      {exeStatus && (
                        <Badge
                          variant={
                            exeStatus.state === 'running'
                              ? 'info'
                              : exeStatus.state === 'failed'
                              ? 'error'
                              : exeStatus.exe_exists
                              ? 'success'
                              : 'neutral'
                          }
                          label={
                            exeStatus.state === 'running'
                              ? '正在打包…'
                              : exeStatus.state === 'failed'
                              ? '打包失败'
                              : exeStatus.exe_exists
                              ? `已就绪 (${exeStatus.exe_size_mb ?? '?'} MB)`
                              : '尚未打包'
                          }
                        />
                      )}
                    </div>

                    <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-2)', lineHeight: 1.65 }}>
                      将后端引擎与内置前端（首页、案例库、浏览器 CAD 与工作台）通过 PyInstaller 打包为单个
                      Windows 可执行文件 <code className="mono">dist\FlowChipStudio.exe</code>，分发给其他用户时无需安装 Python，双击即可启动。
                    </p>

                    <div className="local-guide-cmd-box">
                      <div className="local-guide-cmd-head">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-2)' }}>
                          <Terminal className="h-3.5 w-3.5" />
                          <span>PowerShell 打包命令（自动安装 PyInstaller）</span>
                        </span>
                        <button
                          type="button"
                          className="local-guide-copy"
                          onClick={() => void copyText(pyInstallerCmd, 'PyInstaller 打包命令')}
                        >
                          <Copy className="h-3.5 w-3.5" />
                          <span>复制命令</span>
                        </button>
                      </div>
                      <pre className="local-guide-pre mono">{pyInstallerCmd}</pre>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                      <Button
                        variant="primary"
                        size="sm"
                        isLoading={exeTriggering || exeStatus?.state === 'running'}
                        isDisabled={!apiHealthy || !localMode || !exeStatus?.supported}
                        icon={<Package className="h-3.5 w-3.5" />}
                        label={exeStatus?.state === 'running' ? '正在打包…' : '一键打包 FlowChipStudio.exe'}
                        onClick={() => void handleStartExeBuild()}
                      />
                      {apiHealthy && localMode && exeStatus?.exe_exists && (
                        <a
                          href={getLocalExeDownloadUrl()}
                          download="FlowChipStudio.exe"
                          className="portal-btn portal-btn-outline portal-btn-sm"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>下载 FlowChipStudio.exe ({exeStatus.exe_size_mb} MB)</span>
                        </a>
                      )}
                      {apiHealthy && localMode && (
                        <Button
                          variant="ghost"
                          size="sm"
                          isLoading={exeLoading}
                          icon={<RefreshCw className="h-3.5 w-3.5" />}
                          label="刷新状态"
                          onClick={() => void refreshExeBuildStatus()}
                        />
                      )}
                    </div>

                    {(!apiHealthy || !localMode) && (
                      <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                        提示：连接本机源码运行的 Local Agent 后，可直接在上方点击「一键打包」并查看实时进度；未连接时可复制上方命令在本地终端执行。
                      </div>
                    )}

                    {exeStatus?.error && (
                      <Banner status="error" container="card" title="打包失败" description={exeStatus.error} />
                    )}

                    {exeStatus?.log_tail && (
                      <pre
                        className="local-guide-pre mono"
                        style={{
                          maxHeight: 180,
                          overflowY: 'auto',
                          borderRadius: 10,
                          border: '1px solid var(--border)',
                          background: 'var(--surface-2)',
                          fontSize: 11.5,
                        }}
                      >
                        {exeStatus.log_tail}
                      </pre>
                    )}
                  </div>
                </section>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
