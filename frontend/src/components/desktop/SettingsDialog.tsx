import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  Eye,
  EyeOff,
  Keyboard,
  Palette,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Sparkles,
  Star,
  Trash2,
  UserCheck,
  Users,
  X,
  Zap,
} from 'lucide-react';
import {
  ApiError,
  createModelConfig,
  deleteModelConfig,
  discoverModelsDraft,
  fetchModelConfigModels,
  setDefaultModelConfig,
  testModelConfig,
  updateModelConfig,
} from '../../api';
import type {
  AgentModels,
  AgentRole,
  Capabilities,
  ModelConfigInput,
  ModelConfigPublic,
  ModelProviderInfo,
  ModelTestResult,
  ReviewLevel,
} from '../../types';
import {
  cancelBatchProbe,
  evictBatchProbe,
  getBatchProbeState,
  startBackgroundBatchProbe,
  subscribeBatchProbe,
  type BatchProbeState,
} from '../../utils/backgroundProbes';
import {
  formatHealthOptionTag,
  formatProbeFailureReason,
  getModelHealthSnapshot,
  isAnthropicProtocolMismatchError,
  isNotInPlanError,
  recordModelHealth,
  subscribeModelHealth,
  type ModelHealthMap,
} from '../../utils/modelHealth';
import { AgentRoleModelSection } from '../AgentRoleModelSection';
import { PrinciplesSection } from '../PrinciplesSection';
import { SettingsAppearanceTab } from './SettingsAppearanceTab';
import { SettingsEngineTab } from './SettingsEngineTab';

export type DesktopSettingsTab =
  | 'general'
  | 'appearance'
  | 'shortcuts'
  | 'providers'
  | 'agents'
  | 'principles'
  | 'engine';

const DEFAULT_MODEL_BY_PROVIDER: Record<string, string> = {
  openai: 'gpt-4o',
  anthropic: 'claude-3-5-sonnet-latest',
  gemini: 'gemini-2.5-flash',
  qwen: 'qwen-plus',
  deepseek: 'deepseek-chat',
  moonshot: 'moonshot-v1-8k',
  glm: 'glm-4-plus',
  doubao: 'doubao-pro-32k',
  siliconflow: 'deepseek-ai/DeepSeek-V3',
  openrouter: 'openai/gpt-4o-mini',
  opencode_go: 'deepseek-chat',
  ollama: 'qwen2.5:14b',
};

const FALLBACK_PROVIDERS: ModelProviderInfo[] = [
  { id: 'openai', name: 'OpenAI', protocol: 'openai', base_url: 'https://api.openai.com/v1' },
  { id: 'anthropic', name: 'Anthropic Claude', protocol: 'anthropic', base_url: 'https://api.anthropic.com' },
  { id: 'gemini', name: 'Google Gemini', protocol: 'openai', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { id: 'qwen', name: '通义千问 / 百炼', protocol: 'openai', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', base_url: 'https://api.deepseek.com' },
  { id: 'opencode_go', name: 'OpenCode Go', protocol: 'openai', base_url: 'https://opencode.ai/inference/go/openai/v1' },
  { id: 'openrouter', name: 'OpenRouter', protocol: 'openai', base_url: 'https://openrouter.ai/api/v1' },
  { id: 'ollama', name: 'Ollama', protocol: 'openai', base_url: 'http://localhost:11434/v1' },
  { id: 'custom', name: '自定义 OpenAI 兼容', protocol: 'openai', base_url: null },
];

export interface SettingsDialogProps {
  isOpen: boolean;
  suppressEscape?: boolean;
  needsApiSetup?: boolean;
  activeTab: DesktopSettingsTab;
  onChangeTab: (tab: DesktopSettingsTab) => void;
  onClose: () => void;
  theme: 'dark' | 'light';
  onChangeTheme: (theme: 'dark' | 'light') => void;
  providers: ModelProviderInfo[];
  modelConfigs: ModelConfigPublic[];
  modelConfigsLoading: boolean;
  onRefreshModels: () => Promise<void>;
  capabilities: Capabilities | null;
  reviewLevel: ReviewLevel;
  onSelectReviewLevel: (level: ReviewLevel) => void;
  agentModels: AgentModels;
  invalidAgentRoles: AgentRole[];
  onChangeRoleModel: (role: AgentRole, configId: string | null) => void;
  onResetAllRoleModels: () => void;
  apiHealthy: boolean | null;
  localMode: boolean;
  apiBaseUrl: string;
  authToken: string;
  onConnectServer: (url: string, token: string) => Promise<void>;
  onLogout: () => Promise<void>;
  onToast: (msg: string) => void;
}

export const SettingsDialog: React.FC<SettingsDialogProps> = ({
  isOpen,
  suppressEscape = false,
  needsApiSetup = false,
  activeTab,
  onChangeTab,
  onClose,
  theme,
  onChangeTheme,
  providers,
  modelConfigs,
  modelConfigsLoading,
  onRefreshModels,
  capabilities,
  reviewLevel,
  onSelectReviewLevel,
  agentModels,
  invalidAgentRoles,
  onChangeRoleModel,
  onResetAllRoleModels,
  apiHealthy,
  localMode,
  apiBaseUrl,
  authToken,
  onConnectServer,
  onLogout,
  onToast,
}) => {
  const providerList = providers.length > 0 ? providers : FALLBACK_PROVIDERS;
  const hasVisionConfigured = Boolean(agentModels.cad_vision || agentModels.comsol_vision);
  const [editingId, setEditingId] = useState<string | null>(() => modelConfigs[0]?.id || null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [name, setName] = useState('');
  const [provider, setProvider] = useState('custom');
  const [model, setModel] = useState('');
  const [maxTokens, setMaxTokens] = useState('16384');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [draftModels, setDraftModels] = useState<string[]>([]);
  const [testResult, setTestResult] = useState<ModelTestResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [healthMap, setHealthMap] = useState<ModelHealthMap>(() => getModelHealthSnapshot());
  const [batchTick, setBatchTick] = useState(0);
  const [pruning, setPruning] = useState(false);

  useEffect(() => {
    const unsubHealth = subscribeModelHealth(() => setHealthMap(getModelHealthSnapshot()));
    const unsubBatch = subscribeBatchProbe(() => setBatchTick((t) => t + 1));
    return () => {
      unsubHealth();
      unsubBatch();
    };
  }, []);

  const editingConfig = useMemo(
    () => modelConfigs.find((c) => c.id === editingId) || null,
    [modelConfigs, editingId]
  );

  useEffect(() => {
    if (modelConfigs.length > 0 && editingId && !modelConfigs.some((c) => c.id === editingId)) {
      setIsCreatingNew(false);
      setEditingId(modelConfigs[0].id);
    } else if (modelConfigs.length > 0 && editingId === null && !isCreatingNew && isOpen) {
      setEditingId(modelConfigs[0].id);
    }
  }, [modelConfigs, editingId, isCreatingNew, isOpen]);

  const editingConfigId = editingConfig?.id ?? null;
  const batchState: BatchProbeState = useMemo(
    () => getBatchProbeState(editingConfigId),
    [editingConfigId, batchTick]
  );
  const batchProbing = batchState.running;
  const batchProgress = batchState.progress;
  const batchSummary = batchState.summary;

  useEffect(() => {
    if (!editingConfig) return;
    setName(editingConfig.name);
    setProvider(editingConfig.provider);
    setModel(editingConfig.model);
    setMaxTokens(String(editingConfig.max_tokens ?? 16384));
    setBaseUrl(editingConfig.base_url || '');
    setApiKey('');
    setDraftModels(editingConfig.available_models || []);
    setFormError(null);
    setTestResult(null);
  }, [editingConfigId]);

  // Auto-discover available models after user fills a valid Base URL + API Key (or Ollama)
  useEffect(() => {
    if (!isOpen || activeTab !== 'providers') return;
    const cleanUrl = baseUrl.trim();
    const cleanKey = apiKey.trim();
    if (!/^https?:\/\/[^/\s]+/i.test(cleanUrl)) return;
    if (provider !== 'ollama' && cleanKey.length < 8) return;
    let cancelled = false;
    let started = false;
    const timer = window.setTimeout(() => {
      started = true;
      setDiscovering(true);
      discoverModelsDraft({
        provider,
        base_url: cleanUrl,
        api_key: cleanKey || null,
        config_id: editingId,
      })
        .then((res) => {
          if (cancelled) return;
          const ids = res.models.map((m) => m.id).filter(Boolean);
          if (ids.length > 0) {
            setDraftModels(ids);
            setModel((prev) => (prev.trim() ? prev : ids[0]));
          }
        })
        .catch(() => {
          // Silent on auto-discover; manual button still reports detailed errors
        })
        .finally(() => {
          started = false;
          if (!cancelled) setDiscovering(false);
        });
    }, 650);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (started) setDiscovering(false);
    };
  }, [isOpen, activeTab, provider, baseUrl, apiKey, editingId]);

  useEffect(() => {
    if (!isOpen || suppressEscape) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, suppressEscape, onClose]);

  if (!isOpen) return null;

  const startNewConfig = () => {
    setIsCreatingNew(true);
    setEditingId(null);
    setProvider('custom');
    setName('');
    setBaseUrl('');
    setModel('');
    setMaxTokens('16384');
    setApiKey('');
    setDraftModels([]);
    setFormError(null);
    setTestResult(null);
  };

  const handleDiscover = async () => {
    const cleanUrl = baseUrl.trim();
    const cleanKey = apiKey.trim();
    if (!cleanUrl) {
      onToast('请先填写 API Base URL');
      return;
    }
    if (!cleanKey && !editingConfig?.has_api_key && provider !== 'ollama') {
      onToast('请先填写 API Key 再拉取可用模型');
      return;
    }
    setDiscovering(true);
    try {
      const res = editingConfig && !cleanKey && cleanUrl === (editingConfig.base_url || '')
        ? await fetchModelConfigModels(editingConfig.id)
        : await discoverModelsDraft({
            provider,
            base_url: cleanUrl,
            api_key: cleanKey || null,
            config_id: editingConfig?.id || null,
          });
      const ids = res.models.map((m) => m.id).filter(Boolean);
      setDraftModels(ids);
      if (ids.length > 0 && !model.trim()) {
        setModel(ids[0]);
      }
      if (editingConfig && !cleanKey) {
        await onRefreshModels();
      }
      onToast(ids.length > 0 ? `已拉取 ${ids.length} 个可用模型，点击下方标签即可选用` : '该接口未返回模型列表，可手动输入模型 ID');
    } catch (err) {
      onToast(err instanceof ApiError ? `拉取失败：${err.detail}` : '拉取模型列表失败');
    } finally {
      setDiscovering(false);
    }
  };

  const handleSave = async (andTest: boolean) => {
    setFormError(null);
    const syncedModels = draftModels.length > 0 ? draftModels : editingConfig?.available_models || [];
    const cleanBaseUrl = baseUrl.trim();
    if (!cleanBaseUrl) {
      setFormError('请填写 API Base URL');
      return;
    }
    let resolvedName = name.trim();
    if (!resolvedName) {
      try {
        resolvedName = new URL(cleanBaseUrl).hostname || '';
      } catch {
        resolvedName = '';
      }
      if (!resolvedName) {
        resolvedName = providerList.find((p) => p.id === provider)?.name || '自定义接口';
      }
      setName(resolvedName);
    }
    if (!model.trim() && syncedModels.length === 0) {
      setFormError('请先点击「拉取可用模型」或手动填写至少一个模型 ID');
      return;
    }
    if (!editingId && !apiKey.trim() && provider !== 'ollama') {
      setFormError('请填写 API Key（Ollama 本地服务可留空）');
      return;
    }
    const limit = Number(maxTokens);
    if (!Number.isInteger(limit) || limit < 1 || limit > 131072) {
      setFormError('最大输出量必须是 1 到 131072 之间的整数');
      return;
    }
    const payload: ModelConfigInput = {
      name: resolvedName,
      provider,
      model: model.trim(),
      base_url: cleanBaseUrl,
      api_key: apiKey.trim() || null,
      available_models: syncedModels,
      max_tokens: limit,
      timeout: 60,
      max_retries: 1,
    };
    setSaving(true);
    try {
      const saved = editingId
        ? await updateModelConfig(editingId, payload)
        : await createModelConfig(payload);
      setIsCreatingNew(false);
      setEditingId(saved.id);
      setApiKey('');
      await onRefreshModels();
      void fetchModelConfigModels(saved.id).then(() => onRefreshModels()).catch(() => {});
      onToast(`已保存模型连接「${saved.name}」`);
      if (andTest) {
        setTesting(true);
        try {
          const res = await testModelConfig(saved.id);
          const healthKey = (saved.model || '').trim()
            ? saved.id
            : saved.available_models?.[0]
            ? `${saved.id}::${saved.available_models[0]}`
            : saved.id;
          recordModelHealth(healthKey, res, false);
          setTestResult(res);
        } finally {
          setTesting(false);
        }
      }
    } catch (err) {
      setFormError(err instanceof ApiError ? err.detail : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (cfg: ModelConfigPublic) => {
    try {
      evictBatchProbe(cfg.id);
      await deleteModelConfig(cfg.id);
      if (editingId === cfg.id) startNewConfig();
      await onRefreshModels();
      onToast(`已删除「${cfg.name}」`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleCancelBatchProbe = () => {
    if (editingConfig) cancelBatchProbe(editingConfig.id);
  };

  const handleBatchProbe = () => {
    if (!editingConfig || batchProbing) return;
    const models = draftModels.length > 0 ? draftModels : editingConfig.available_models || [];
    if (models.length === 0) return;
    void startBackgroundBatchProbe({
      configId: editingConfig.id,
      configName: editingConfig.name,
      models,
      onToast,
    });
  };

  const handlePruneUnusable = async (unusableIds: string[]) => {
    if (!editingConfig || unusableIds.length === 0 || pruning) return;
    const dropSet = new Set(unusableIds);
    const currentList = draftModels.length > 0 ? draftModels : editingConfig.available_models || [];
    const kept = currentList.filter((m) => !dropSet.has(m));
    setPruning(true);
    try {
      await updateModelConfig(editingConfig.id, {
        name: editingConfig.name,
        provider: editingConfig.provider,
        model: editingConfig.model && dropSet.has(editingConfig.model) ? '' : editingConfig.model,
        base_url: editingConfig.base_url || '',
        max_tokens: editingConfig.max_tokens || 16384,
        available_models: kept,
      });
      setDraftModels(kept);
      if (model && dropSet.has(model)) setModel('');
      await onRefreshModels();
      onToast(`已从列表清理 ${unusableIds.length} 个无权限或协议不匹配模型`);
    } catch (err) {
      onToast(err instanceof ApiError ? err.detail : '清理不可用模型失败');
    } finally {
      setPruning(false);
    }
  };

  const handleSetDefault = async (cfg: ModelConfigPublic) => {
    try {
      await setDefaultModelConfig(cfg.id);
      await onRefreshModels();
      onToast(`已将「${cfg.name}」设为默认`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '设置失败');
    }
  };

  const overrideCount = Object.values(agentModels).filter((v) => Boolean(v && v.trim())).length;

  const navGroups: Array<{
    title: string;
    items: Array<{
      id: DesktopSettingsTab;
      label: string;
      icon: React.ReactNode;
      badge?: string | number;
      warn?: boolean;
    }>;
  }> = [
    {
      title: '偏好设置',
      items: [
        {
          id: 'general',
          label: '常规',
          icon: <Settings className="h-3.5 w-3.5" />,
        },
        {
          id: 'appearance',
          label: '外观',
          icon: <Palette className="h-3.5 w-3.5" />,
        },
        {
          id: 'shortcuts',
          label: '键盘快捷键',
          icon: <Keyboard className="h-3.5 w-3.5" />,
        },
      ],
    },
    {
      title: '智能体',
      items: [
        {
          id: 'providers',
          label: '模型',
          icon: <Sparkles className="h-3.5 w-3.5" />,
          badge: modelConfigs.length || undefined,
          warn: Boolean(capabilities && !capabilities.model_configured),
        },
        {
          id: 'agents',
          label: '智能体配置',
          icon: <Users className="h-3.5 w-3.5" />,
          badge: overrideCount || undefined,
          warn: invalidAgentRoles.length > 0,
        },
        {
          id: 'principles',
          label: '经验原理库',
          icon: <BookOpen className="h-3.5 w-3.5" />,
        },
      ],
    },
    {
      title: '系统',
      items: [
        {
          id: 'engine',
          label: '运行环境',
          icon: <Server className="h-3.5 w-3.5" />,
          warn: apiHealthy === false,
        },
      ],
    },
  ];

  const headerTitle: Record<DesktopSettingsTab, { title: string; desc: string }> = {
    general: { title: '常规', desc: '配置工作台默认偏好、快捷入口与应用版本信息' },
    appearance: { title: '外观', desc: '切换桌面界面主题配色方案' },
    shortcuts: { title: '键盘快捷键', desc: '查看桌面工作台与画布常用键盘快捷键' },
    providers: { title: '模型', desc: '管理大模型 API 凭证、端点地址与默认模型' },
    agents: { title: '智能体配置', desc: '设置图纸与仿真把关强度，并为各专业助手指定最擅长的 AI 模型' },
    principles: { title: '经验原理库', desc: '管理从图纸复核与工程纠错中自动沉淀的微流控第一性原理' },
    engine: { title: '运行环境', desc: '查看本地 CAD / COMSOL 引擎状态、数据存储目录或切换远程后端服务' },
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="桌面设置"
      className="fixed inset-x-0 bottom-0 z-40 flex overflow-hidden bg-[var(--bg)]"
      style={{ top: 'var(--titlebar-h)' }}
    >
      {/* Left Spacious Grouped Navigation Sidebar (Antigravity / Linear style) */}
      <aside className="flex w-[240px] shrink-0 flex-col justify-between border-r border-[var(--border)] bg-[var(--bg-sidebar)] p-3.5">
        <div className="flex flex-col gap-5">
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-full cursor-pointer items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[12px] font-medium text-[var(--text-2)] shadow-xs transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text)]"
          >
            <span className="flex items-center gap-1.5">
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>返回工作台</span>
            </span>
            <kbd className="mono rounded border border-[var(--border)] bg-[var(--surface-2)] px-1 text-[10px] text-[var(--text-3)]">
              Esc
            </kbd>
          </button>

          {navGroups.map((group) => (
            <div key={group.title} className="flex flex-col gap-1">
              <div className="px-2.5 pb-1 text-[10.5px] font-semibold tracking-wider text-[var(--text-3)] uppercase">
                {group.title}
              </div>
              {group.items.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onChangeTab(item.id)}
                    className={`relative flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border-0 px-2.5 py-2 text-left text-[12.5px] font-medium transition-all ${
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                    }`}
                  >
                    {active && (
                      <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r bg-[var(--accent)]" />
                    )}
                    <span className="flex items-center gap-2.5">
                      {item.icon}
                      <span>{item.label}</span>
                    </span>
                    <span className="flex items-center gap-1.5">
                      {item.warn && <span className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]" />}
                      {item.badge !== undefined && (
                        <span className="mono rounded-full bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--text-2)]">
                          {item.badge}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </aside>

      {/* Right Spacious Full-Height Settings Canvas */}
      <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg)]">
        <header className="flex shrink-0 items-center justify-between border-b border-[var(--border)] px-7 py-4">
          <div className="mx-auto flex w-full max-w-[920px] items-center justify-between gap-4">
            <div>
              <h1 className="m-0 text-[16px] font-semibold tracking-tight text-[var(--text)]">
                {headerTitle[activeTab].title}
              </h1>
              <p className="mt-0.5 mb-0 text-[12px] text-[var(--text-3)]">
                {headerTitle[activeTab].desc}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭设置"
              title="返回工作台 (Esc)"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text-2)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="mx-auto flex min-h-0 w-full max-w-[920px] flex-1 flex-col overflow-hidden">

          {needsApiSetup && activeTab === 'providers' && (
            <div className="shrink-0 border-b border-[var(--accent)]/30 bg-[var(--accent-soft)] px-5 py-2.5 text-[12px] text-[var(--accent-text)]">
              <div>
                <span className="font-semibold">首次使用引导：</span>
                当前尚未配置 AI 模型 API。请在下方选择供应商（如 DeepSeek、通义千问、OpenAI 或本地 Ollama），填写 API Key 并点击保存，即可开始 AI 微流控设计与仿真。
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] opacity-90">
                <span>
                  CAD 引擎：
                  {capabilities?.cad_formats?.includes('step')
                    ? '支持导出标准 DXF / 3D STEP（可直接导入 AutoCAD / SolidWorks）'
                    : '支持导出标准 DXF（可导入 AutoCAD / SolidWorks；导出 3D STEP 需本机装 FreeCAD）'}
                </span>
                <span>
                  COMSOL 求解器：
                  {capabilities?.solver_configured
                    ? `已就绪 (${capabilities.solver_mode || 'local'})`
                    : '未检测到（仅 CAD 设计可用）'}
                </span>
                <span>
                  图纸复核模型：
                  {hasVisionConfigured
                    ? '已配置（图纸复核 + 仿真云图诊断已启用）'
                    : '未配置（保存主模型后，建议在「Agent 与角色」中为图纸复核与仿真云图诊断指定多模态模型，如 Gemini / GPT-4o / Claude / Qwen-VL）'}
                </span>
              </div>
            </div>
          )}

          {!needsApiSetup && !hasVisionConfigured && (activeTab === 'providers' || activeTab === 'agents') && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--warning)]/35 bg-[var(--warning-soft)] px-5 py-2 text-[11.5px] text-[var(--warning)]">
              <span>
                <span className="font-semibold">建议配置图纸复核模型：</span>
                尚未为「图纸复核」与「仿真云图诊断」指定多模态模型（若主模型为纯文本如 DeepSeek，图纸复核与云图诊断将自动跳过）。
              </span>
              {activeTab === 'providers' && (
                <button
                  type="button"
                  onClick={() => onChangeTab('agents')}
                  className="fc-btn h-6 shrink-0 border border-[var(--warning)]/50 bg-[var(--surface)] px-2.5 text-[11px] font-medium text-[var(--warning)] hover:bg-[var(--surface-hover)]"
                >
                  前往配置多模态模型 →
                </button>
              )}
            </div>
          )}

          {/* 1. Model Connections (Master-Detail Split) */}
          {activeTab === 'providers' && (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              {/* Saved Connections List */}
              <div className="flex w-[210px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-sidebar)]/50 p-2.5">
                <div className="mb-2 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={startNewConfig}
                    className="fc-btn fc-btn-primary h-7 flex-1 text-[11.5px]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>添加连接</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void onRefreshModels()}
                    title="刷新列表"
                    className="fc-btn fc-btn-secondary h-7 px-2"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${modelConfigsLoading ? 'fc-spin' : ''}`} />
                  </button>
                </div>

                <div className="fc-scroll flex flex-1 flex-col gap-1">
                  {modelConfigs.length === 0 ? (
                    <div className="px-2 py-6 text-center text-[11.5px] text-[var(--text-3)]">
                      暂无已保存连接
                    </div>
                  ) : (
                    modelConfigs.map((cfg) => {
                      const active = editingId === cfg.id;
                      return (
                        <button
                          key={cfg.id}
                          type="button"
                          onClick={() => {
                            setIsCreatingNew(false);
                            setEditingId(cfg.id);
                          }}
                          className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-md border px-2.5 py-2 text-left transition-colors ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                              : 'border-transparent bg-transparent hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-[12px] font-medium text-[var(--text)]">
                              {cfg.name}
                            </span>
                            {cfg.is_default && (
                              <Star className="h-3 w-3 shrink-0 fill-current text-[var(--accent)]" />
                            )}
                          </div>
                          <span className="mono truncate text-[10.5px] text-[var(--text-3)]">
                            {cfg.model ||
                              (cfg.available_models?.length
                                ? `已同步 ${cfg.available_models.length} 个模型`
                                : cfg.provider)}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Connection Form */}
              <div className="fc-scroll flex flex-1 flex-col gap-3.5 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[var(--text)]">
                    {editingConfig ? editingConfig.name : '新建模型连接'}
                  </span>
                  {editingConfig && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onChangeTab('agents')}
                        title="所有已保存连接同时生效，可前往「Agent 与角色」为不同 Agent 分配不同接口"
                        className="fc-btn fc-btn-secondary h-6 px-2 text-[11px]"
                      >
                        <Users className="h-3 w-3" />
                        <span>分配给各 Agent →</span>
                      </button>
                      {!editingConfig.is_default && (
                        <button
                          type="button"
                          onClick={() => void handleSetDefault(editingConfig)}
                          className="fc-btn fc-btn-secondary h-6 px-2 text-[11px]"
                        >
                          <Star className="h-3 w-3" />
                          <span>设为默认</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDelete(editingConfig)}
                        className="fc-btn fc-btn-danger h-6 px-2 text-[11px]"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>删除</span>
                      </button>
                    </div>
                  )}
                </div>

                {modelConfigs.length >= 2 && (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11px] text-[var(--text-2)]">
                    <span>
                      已保存 <strong>{modelConfigs.length}</strong> 个接口连接，<strong>全部同时生效</strong>（带 ★ 为默认连接），可在「Agent 与角色」中按角色跨接口分配。
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-2)]">供应商</span>
                    <select
                      value={provider}
                      onChange={(e) => {
                        const prevPid = provider;
                        const pid = e.target.value;
                        setProvider(pid);
                        const prevInfo = providerList.find((p) => p.id === prevPid);
                        const info = providerList.find((p) => p.id === pid);
                        if (info) {
                          setBaseUrl(info.base_url || '');
                          if (pid === 'custom') {
                            if (!editingId && name === prevInfo?.name) {
                              setName('');
                            }
                            if (!editingId && model === DEFAULT_MODEL_BY_PROVIDER[prevPid]) {
                              setModel('');
                            }
                          } else {
                            if (!editingId || !name.trim() || name === prevInfo?.name) {
                              setName(info.name);
                            }
                            if (
                              DEFAULT_MODEL_BY_PROVIDER[pid] &&
                              (!editingId || !model.trim() || model === DEFAULT_MODEL_BY_PROVIDER[prevPid])
                            ) {
                              setModel(DEFAULT_MODEL_BY_PROVIDER[pid]);
                            }
                          }
                        }
                      }}
                      className="fc-select w-full"
                    >
                      {providerList.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-2)]">连接名称（自定义备注）</span>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="留空将自动按域名命名，如 llm.aiionly.com"
                      className="fc-input w-full"
                    />
                  </label>
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-[var(--text-2)]">API Base URL（兼容网关通常以 /v1 结尾）</span>
                  <input
                    type="text"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.deepseek.com 或 https://api.example.com/v1"
                    className="fc-input mono w-full"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="flex items-center justify-between text-[11px] text-[var(--text-2)]">
                    <span>API Key</span>
                    {editingConfig?.has_api_key && (
                      <span className="text-[var(--success)]">● 已加密存储（留空不变）</span>
                    )}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type={showKey ? 'text' : 'password'}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={editingConfig ? '留空保持原密钥不变' : 'sk-...'}
                      className="fc-input mono flex-1"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((s) => !s)}
                      className="fc-btn fc-btn-secondary h-[30px] px-2"
                    >
                      {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </label>

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-[var(--text-2)]">
                      可用模型（聚合网关拉取后可留空，私有单模型接口可手填）
                    </span>
                    <div className="flex items-center gap-1.5">
                      {editingConfig &&
                        (draftModels.length > 0 ? draftModels : editingConfig.available_models || []).length > 0 &&
                        (batchProbing ? (
                          <button
                            type="button"
                            onClick={handleCancelBatchProbe}
                            className="fc-btn fc-btn-danger h-6 px-2 text-[11px]"
                          >
                            <X className="h-3 w-3" />
                            <span>停止检测</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={discovering}
                            onClick={() => void handleBatchProbe()}
                            title="按防限流策略批量检测该接口已拉取的全部模型（额度耗尽自动跳过、协议不匹配自动处理）"
                            className="fc-btn fc-btn-secondary h-6 px-2 text-[11px]"
                          >
                            <Zap className="h-3 w-3" />
                            <span>批量检测</span>
                          </button>
                        ))}
                      <button
                        type="button"
                        disabled={discovering || batchProbing}
                        onClick={() => void handleDiscover()}
                        className="fc-btn fc-btn-ghost h-6 px-2 text-[11px]"
                      >
                        <RefreshCw className={`h-3 w-3 ${discovering ? 'fc-spin' : ''}`} />
                        <span>{discovering ? '拉取中…' : '拉取可用模型'}</span>
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="可选：留空则默认使用下方已拉取模型；不支持自动拉取时可手动输入模型 ID"
                    className="fc-input mono w-full"
                  />
                  {(() => {
                    const modelsToShow =
                      draftModels.length > 0 ? draftModels : editingConfig?.available_models || [];
                    if (modelsToShow.length === 0) return null;
                    const unusableIds = editingConfig
                      ? modelsToShow.filter((mid) => {
                          const h = healthMap[`${editingConfig.id}::${mid}`];
                          return (
                            h &&
                            h.status === 'error' &&
                            (isNotInPlanError(h.error, h.detail) ||
                              isAnthropicProtocolMismatchError(h.error, h.detail))
                          );
                        })
                      : [];
                    return (
                      <>
                        <div className="fc-scroll mt-1 flex max-h-[112px] flex-wrap gap-1">
                          {modelsToShow.slice(0, 80).map((mid) => {
                            const h = editingConfig ? healthMap[`${editingConfig.id}::${mid}`] : undefined;
                            const tag = formatHealthOptionTag(h);
                            return (
                              <button
                                key={mid}
                                type="button"
                                onClick={() => setModel(mid)}
                                title={
                                  h && h.status !== 'ok'
                                    ? formatProbeFailureReason(h.error, h.detail)
                                    : mid
                                }
                                className={`mono cursor-pointer rounded border px-1.5 py-0.5 text-[10.5px] ${
                                  model === mid
                                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                    : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-2)] hover:text-[var(--text)]'
                                }`}
                              >
                                {mid}
                                {tag}
                              </button>
                            );
                          })}
                        </div>
                        {batchProgress && (
                          <div className="mt-1 text-[11px] text-[var(--accent-text)]">
                            {batchProgress}
                          </div>
                        )}
                        {batchSummary && (
                          <div
                            className="mt-1 rounded-md border px-2 py-1 text-[11px]"
                            style={{
                              borderColor: batchSummary.ok ? 'var(--success)' : 'var(--warning, #d97706)',
                              background: batchSummary.ok ? 'var(--success-soft)' : 'rgba(217, 119, 6, 0.1)',
                            }}
                          >
                            {batchSummary.text}
                          </div>
                        )}
                        {unusableIds.length > 0 && !batchProbing && (
                          <div className="mt-1 flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[11px] text-[var(--text-2)]">
                            <span>检测到 {unusableIds.length} 个无套餐权限或协议不匹配的模型</span>
                            <button
                              type="button"
                              disabled={pruning}
                              onClick={() => void handlePruneUnusable(unusableIds)}
                              className="fc-btn fc-btn-danger h-5 px-2 text-[10.5px]"
                            >
                              {pruning ? '清理中…' : '清理不可用模型'}
                            </button>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>

                <label className="flex flex-col gap-1 text-xs">
                  单次最大输出量（max_tokens）
                  <input
                    type="number" min={1} max={131072} step={1} required
                    className="fc-input mono w-full"
                    value={maxTokens}
                    onChange={(e) => setMaxTokens(e.target.value)}
                  />
                  <span className="text-[11px] text-[var(--text-2)]">
                    默认 16384，范围 1–131072。实际输出受模型上限和剩余上下文限制。
                  </span>
                </label>

                {formError && (
                  <div className="rounded-md border border-[var(--danger)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[11.5px]">
                    {formError}
                  </div>
                )}

                {testResult && (
                  <div
                    className="rounded-md border px-2.5 py-1.5 text-[11.5px]"
                    style={{
                      borderColor: testResult.ok ? 'var(--success)' : 'var(--danger)',
                      background: testResult.ok ? 'var(--success-soft)' : 'var(--danger-soft)',
                    }}
                  >
                    {testResult.ok
                      ? `连通测试通过 (${testResult.model} · ${testResult.latency_ms}ms)`
                      : `测试失败：${formatProbeFailureReason(testResult.error, testResult.detail)}`}
                  </div>
                )}

                <div className="mt-auto flex justify-end gap-2 border-t border-[var(--border)] pt-3">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave(false)}
                    className="fc-btn fc-btn-secondary"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>{saving ? '保存中…' : '保存'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={saving || testing}
                    onClick={() => void handleSave(true)}
                    className="fc-btn fc-btn-primary"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    <span>{testing ? '测试中…' : '保存并测试'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 2. Agent & Role Routing */}
          {activeTab === 'agents' && (
            <div className="fc-scroll flex flex-1 flex-col gap-4 p-5">
              <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <div className="mb-1 text-[12.5px] font-semibold text-[var(--text)]">
                  审查强度
                </div>
                <div className="mb-2.5 text-[11px] text-[var(--text-3)]">
                  控制多 Agent 协作把关层级，与对话栏底部的「模型思考深度」相互独立
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      {
                        id: 'fast' as const,
                        label: '极速草图',
                        desc: '仅内核几何与物理硬校验，跳过视觉与文字审查，最快最省额度',
                      },
                      {
                        id: 'standard' as const,
                        label: '标准工程（推荐）',
                        desc: '内核硬校验 + 多模态图纸复核，带 COMSOL 仿真时自动加仿真审查',
                      },
                      {
                        id: 'strict' as const,
                        label: '严格深审',
                        desc: '内核硬校验 + 图纸复核 + 工程审查员独立把关，适合终稿验证',
                      },
                    ]
                  ).map((opt) => {
                    const active = reviewLevel === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onSelectReviewLevel(opt.id)}
                        className={`flex cursor-pointer flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[12px] font-semibold text-[var(--text)]">
                            {opt.label}
                          </span>
                          {active && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                        </div>
                        <div className="text-[11px] leading-relaxed text-[var(--text-2)]">
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {capabilities?.agent_roles && capabilities.agent_roles.length > 0 ? (
                <AgentRoleModelSection
                  agentRoles={capabilities.agent_roles}
                  modelConfigs={modelConfigs}
                  agentModels={agentModels}
                  invalidRoles={invalidAgentRoles}
                  onChangeRoleModel={onChangeRoleModel}
                  onResetAllRoles={onResetAllRoleModels}
                  onToast={onToast}
                />
              ) : (
                <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 text-[12px] text-[var(--text-2)]">
                  当前后端未返回多 Agent 角色列表，将使用普通单通道对话模式。
                </div>
              )}
            </div>
          )}

          {/* 2.5 Engineering Principles Library */}
          {activeTab === 'principles' && <PrinciplesSection onToast={onToast} />}

          {/* 3. Engine & Simulation */}
          {activeTab === 'engine' && (
            <SettingsEngineTab
              isOpen={isOpen}
              apiHealthy={apiHealthy}
              localMode={localMode}
              capabilities={capabilities}
              apiBaseUrl={apiBaseUrl}
              authToken={authToken}
              onConnectServer={onConnectServer}
              onLogout={onLogout}
              onToast={onToast}
            />
          )}

          {/* 0. General & Version */}
          {activeTab === 'general' && (
            <div className="fc-scroll flex flex-1 flex-col gap-5 p-6">
              <section className="flex flex-col gap-2">
                <div className="text-[12.5px] font-semibold text-[var(--text)]">工作台状态</div>
                <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <div>
                      <div className="text-[13px] font-medium text-[var(--text)]">AI 模型连接</div>
                      <div className="text-[11.5px] text-[var(--text-3)]">
                        {modelConfigs.length > 0
                          ? `已配置 ${modelConfigs.length} 个模型连接，重启后自动保留各助手模型配置`
                          : '尚未配置大模型 API Key'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onChangeTab('providers')}
                      className="fc-btn h-7 border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 text-[11.5px] text-[var(--text)] hover:bg-[var(--surface-hover)]"
                    >
                      管理模型
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <div>
                      <div className="text-[13px] font-medium text-[var(--text)]">CAD 与仿真引擎</div>
                      <div className="text-[11.5px] text-[var(--text-3)]">
                        {capabilities?.solver_configured
                          ? `本地 CAD 与 COMSOL (${capabilities.solver_mode || 'local'}) 已就绪`
                          : '本地 CAD 几何引擎已就绪（未检测到 COMSOL）'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onChangeTab('engine')}
                      className="fc-btn h-7 border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 text-[11.5px] text-[var(--text)] hover:bg-[var(--surface-hover)]"
                    >
                      运行环境
                    </button>
                  </div>
                </div>
              </section>

              <section className="flex flex-col gap-2">
                <div className="text-[12.5px] font-semibold text-[var(--text)]">版本</div>
                <div className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
                  <span className="text-[13px] font-medium text-[var(--text)]">应用版本</span>
                  <span className="mono text-[13px] text-[var(--text-2)]">
                    {typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '2.6.7'}
                  </span>
                </div>
              </section>
            </div>
          )}

          {/* 4. Appearance */}
          {activeTab === 'appearance' && (
            <SettingsAppearanceTab theme={theme} onChangeTheme={onChangeTheme} />
          )}

          {/* 5. Keyboard Shortcuts */}
          {activeTab === 'shortcuts' && (
            <div className="fc-scroll flex flex-1 flex-col gap-4 p-6">
              <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[12.5px]">
                {[
                  ['打开命令面板', 'Ctrl + K'],
                  ['新建芯片设计', 'Ctrl + N'],
                  ['发送对话消息', 'Enter'],
                  ['输入框换行', 'Shift + Enter'],
                  ['2D 画布无级缩放（最高 20000%）', '滚轮'],
                  ['退出测距尺 / 关闭弹窗', 'Esc'],
                ].map(([label, keyText]) => (
                  <div key={label} className="flex items-center justify-between px-4 py-3">
                    <span className="text-[var(--text)]">{label}</span>
                    <kbd className="mono rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[11.5px] text-[var(--text-2)]">
                      {keyText}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          )}
          </div>
        </div>
      </div>
    </div>
  );
};
