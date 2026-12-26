import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Cpu,
  Eye,
  EyeOff,
  Moon,
  Palette,
  Plus,
  RefreshCw,
  Server,
  Star,
  Sun,
  Trash2,
  UserCheck,
  Users,
  X,
  Zap,
} from 'lucide-react';
import {
  ApiError,
  DEFAULT_LOCAL_AGENT_URL,
  createModelConfig,
  deleteModelConfig,
  discoverModelsDraft,
  fetchModelConfigModels,
  setDefaultModelConfig,
  testModelConfig,
  updateModelConfig,
} from '../../api';
import type {
  AgentMode,
  AgentModels,
  AgentRole,
  Capabilities,
  ModelConfigInput,
  ModelConfigPublic,
  ModelProviderInfo,
  ModelTestResult,
} from '../../types';
import { AGENT_MODE_OPTIONS } from '../../utils/agentBoardState';
import {
  formatHealthOptionTag,
  formatProbeFailureReason,
  formatQuotaExhaustedHint,
  getModelHealthSnapshot,
  isAnthropicProtocolMismatchError,
  isNotInPlanError,
  PerConfigProbeScheduler,
  recordModelHealth,
  subscribeModelHealth,
  type ModelHealthMap,
} from '../../utils/modelHealth';
import { AgentRoleModelSection } from '../AgentRoleModelSection';
import { PrinciplesSection } from '../PrinciplesSection';
import { StorageCacheSection } from '../StorageCacheSection';

export type DesktopSettingsTab = 'providers' | 'agents' | 'principles' | 'engine' | 'appearance';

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
  availableAgentModes: AgentMode[];
  agentMode: AgentMode;
  onSelectAgentMode: (mode: AgentMode) => void;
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
  availableAgentModes,
  agentMode,
  onSelectAgentMode,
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
  const [name, setName] = useState('DeepSeek');
  const [provider, setProvider] = useState('deepseek');
  const [model, setModel] = useState('deepseek-chat');
  const [maxTokens, setMaxTokens] = useState('16384');
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [draftModels, setDraftModels] = useState<string[]>([]);
  const [testResult, setTestResult] = useState<ModelTestResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [healthMap, setHealthMap] = useState<ModelHealthMap>(() => getModelHealthSnapshot());
  const [batchProbing, setBatchProbing] = useState(false);
  const [batchProgress, setBatchProgress] = useState('');
  const [batchSummary, setBatchSummary] = useState<{ ok: boolean; text: string } | null>(null);
  const [pruning, setPruning] = useState(false);
  const batchAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const unsub = subscribeModelHealth(() => setHealthMap(getModelHealthSnapshot()));
    return () => {
      unsub();
      batchAbortRef.current?.abort();
    };
  }, []);

  const [serverInput, setServerInput] = useState(apiBaseUrl || DEFAULT_LOCAL_AGENT_URL);
  const [tokenInput, setTokenInput] = useState(authToken);
  const [connecting, setConnecting] = useState(false);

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

  useEffect(() => {
    setServerInput(apiBaseUrl || DEFAULT_LOCAL_AGENT_URL);
    setTokenInput(authToken);
  }, [apiBaseUrl, authToken, isOpen]);

  const editingConfigId = editingConfig?.id ?? null;

  useEffect(() => {
    if (!isOpen && batchAbortRef.current) {
      batchAbortRef.current.abort();
      batchAbortRef.current = null;
      setBatchProbing(false);
      setBatchProgress('');
    }
  }, [isOpen]);

  useEffect(() => {
    if (batchAbortRef.current) {
      batchAbortRef.current.abort();
      batchAbortRef.current = null;
      setBatchProbing(false);
      setBatchProgress('');
    }
    setBatchSummary(null);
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
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const startNewConfig = () => {
    setIsCreatingNew(true);
    setEditingId(null);
    setProvider('deepseek');
    setName('DeepSeek');
    setBaseUrl('https://api.deepseek.com');
    setModel('deepseek-chat');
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
    if (!name.trim() || !baseUrl.trim()) {
      setFormError('请完整填写接口名称和 Base URL');
      return;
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
      name: name.trim(),
      provider,
      model: model.trim(),
      base_url: baseUrl.trim(),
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
      await deleteModelConfig(cfg.id);
      if (editingId === cfg.id) startNewConfig();
      await onRefreshModels();
      onToast(`已删除「${cfg.name}」`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleCancelBatchProbe = () => {
    batchAbortRef.current?.abort();
    batchAbortRef.current = null;
    setBatchProbing(false);
    setBatchProgress('');
    setBatchSummary({ ok: false, text: '已停止批量体检。' });
  };

  const handleBatchProbe = async () => {
    if (!editingConfig || batchProbing) return;
    const models = draftModels.length > 0 ? draftModels : editingConfig.available_models || [];
    if (models.length === 0) return;
    batchAbortRef.current?.abort();
    const controller = new AbortController();
    batchAbortRef.current = controller;
    setBatchProbing(true);
    setBatchSummary(null);
    const scheduler = new PerConfigProbeScheduler({ defaultSpacingMs: 250, retryBackoffMs: 1200 });
    let done = 0;
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    try {
      for (const mid of models) {
        if (controller.signal.aborted) break;
        if (scheduler.getExhaustedDetail(editingConfig.id) !== undefined) {
          skipped += 1;
          continue;
        }
        setBatchProgress(`正在体检 ${mid} (${done + 1}/${models.length} · 可用 ${passed})…`);
        const selKey = `${editingConfig.id}::${mid}`;
        const res = await scheduler.run(
          editingConfig.id,
          async () => {
            try {
              return await testModelConfig(editingConfig.id, {
                model: mid,
                vision: false,
                timeout: 12,
                signal: controller.signal,
              });
            } catch (err) {
              return {
                ok: false,
                error: err instanceof Error ? err.message : 'MODEL_TIMEOUT',
              };
            }
          },
          controller.signal,
          mid
        );
        if (controller.signal.aborted) break;
        recordModelHealth(selKey, res, false);
        done += 1;
        if (res.ok) passed += 1;
        else failed += 1;
      }
      if (!controller.signal.aborted) {
        const exhausted = scheduler.getExhaustedDetail(editingConfig.id);
        const parts = [`体检完成：已测 ${done}/${models.length} 项，${passed} 个可用，${failed} 个不可用`];
        if (skipped > 0) parts.push(`已熔断跳过剩余 ${skipped} 项`);
        if (exhausted) parts.push(formatQuotaExhaustedHint(exhausted));
        else if (scheduler.hasAnthropicMismatch(editingConfig.id)) {
          parts.push('已自动跳过同接口不兼容 OpenAI 协议的 Claude 模型');
        }
        const cleaned = parts.map((p) => p.replace(/[。]+$/g, '').trim()).filter(Boolean);
        setBatchSummary({ ok: passed > 0 && !exhausted, text: `${cleaned.join('。')}。` });
      }
    } finally {
      if (batchAbortRef.current === controller) batchAbortRef.current = null;
      setBatchProbing(false);
      setBatchProgress('');
    }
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
      onToast(`已从列表剔除 ${unusableIds.length} 个无权限/协议不匹配模型`);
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
      title: 'AI 与模型',
      items: [
        {
          id: 'providers',
          label: '模型连接',
          icon: <Cpu className="h-3.5 w-3.5" />,
          badge: modelConfigs.length || undefined,
          warn: Boolean(capabilities && !capabilities.model_configured),
        },
        {
          id: 'agents',
          label: 'Agent 与角色',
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
      title: '工程与系统',
      items: [
        {
          id: 'engine',
          label: '引擎与仿真',
          icon: <Server className="h-3.5 w-3.5" />,
          warn: apiHealthy === false,
        },
        {
          id: 'appearance',
          label: '外观与快捷键',
          icon: <Palette className="h-3.5 w-3.5" />,
        },
      ],
    },
  ];

  const headerTitle: Record<DesktopSettingsTab, { title: string; desc: string }> = {
    providers: { title: '模型连接', desc: '管理大模型 API 凭证、端点地址与默认模型' },
    agents: { title: 'Agent 与角色', desc: '配置默认协作模式，并为各专业角色分配独立模型连接' },
    principles: { title: '经验原理库', desc: '管理从视觉监督与纠错中自动沉淀的微流控第一性原理' },
    engine: { title: '引擎与仿真', desc: '查看本地 Pi / COMSOL 状态，或切换远程后端服务' },
    appearance: { title: '外观与快捷键', desc: '切换桌面界面主题与查看常用键盘快捷键' },
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="桌面设置"
        className="flex h-[min(660px,86vh)] w-[min(880px,94vw)] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg)] shadow-[var(--shadow-lg)]"
      >
        {/* Left Grouped Sidebar */}
        <aside className="flex w-[196px] shrink-0 flex-col justify-between border-r border-[var(--border)] bg-[var(--bg-sidebar)] p-3">
          <div className="flex flex-col gap-4">
            {navGroups.map((group) => (
              <div key={group.title} className="flex flex-col gap-1">
                <div className="px-2 pb-1 text-[10.5px] font-semibold tracking-wider text-[var(--text-3)] uppercase">
                  {group.title}
                </div>
                {group.items.map((item) => {
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onChangeTab(item.id)}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border-0 px-2.5 py-2 text-left text-[12.5px] font-medium transition-colors ${
                        active
                          ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        {item.icon}
                        <span>{item.label}</span>
                      </span>
                      <span className="flex items-center gap-1.5">
                        {item.warn && <span className="h-1.5 w-1.5 rounded-full bg-[var(--warning)]" />}
                        {item.badge !== undefined && (
                          <span className="mono rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--text-2)]">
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

          <div className="mono border-t border-[var(--border)] pt-2.5 text-[10.5px] text-[var(--text-3)]">
            FlowChip Studio v{typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '2.3.5'}
          </div>
        </aside>

        {/* Right Content Area */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex shrink-0 items-center justify-between border-b border-[var(--border)] px-5 py-3">
            <div>
              <div className="text-[13.5px] font-semibold text-[var(--text)]">
                {headerTitle[activeTab].title}
              </div>
              <div className="mt-0.5 text-[11.5px] text-[var(--text-3)]">
                {headerTitle[activeTab].desc}
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭设置"
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
            >
              <X className="h-4 w-4" />
            </button>
          </header>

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
                    ? '内置 DXF + 3D STEP 已就绪（兼容 AutoCAD / SolidWorks）'
                    : '内置 DXF 已就绪（兼容 AutoCAD / SolidWorks；可选 3D STEP 导出需装 FreeCAD）'}
                </span>
                <span>
                  COMSOL 求解器：
                  {capabilities?.solver_configured
                    ? `已就绪 (${capabilities.solver_mode || 'local'})`
                    : '未检测到（仅 CAD 设计可用）'}
                </span>
                <span>
                  视觉监督模型：
                  {hasVisionConfigured
                    ? '已配置（CAD 视觉质检 + 流场视觉诊断已启用）'
                    : '未配置（保存主模型后，建议在「Agent 与角色」中为视觉质检/诊断指定多模态模型，如 Gemini / GPT-4o / Claude / Qwen-VL）'}
                </span>
              </div>
            </div>
          )}

          {!needsApiSetup && !hasVisionConfigured && (activeTab === 'providers' || activeTab === 'agents') && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--warning)]/35 bg-[var(--warning-soft)] px-5 py-2 text-[11.5px] text-[var(--warning)]">
              <span>
                <span className="font-semibold">建议配置视觉监督模型：</span>
                尚未为「CAD 视觉质检」与「流场视觉诊断」指定多模态模型（若主模型为纯文本如 DeepSeek，看图纠偏与云图诊断将自动跳过）。
              </span>
              {activeTab === 'providers' && (
                <button
                  type="button"
                  onClick={() => onChangeTab('agents')}
                  className="fc-btn h-6 shrink-0 border border-[var(--warning)]/50 bg-[var(--surface)] px-2.5 text-[11px] font-medium text-[var(--warning)] hover:bg-[var(--surface-hover)]"
                >
                  去配置视觉模型 →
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
                      已保存 <strong>{modelConfigs.length}</strong> 个接口连接，<strong>全部同时生效</strong>（带 ★ 仅作兜底默认），可在「Agent 与角色」中按角色跨接口混搭。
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
                      placeholder="例如：DeepSeek 官方 / 我的中转站"
                      className="fc-input w-full"
                    />
                  </label>
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-[var(--text-2)]">API Base URL（中转站一般以 /v1 结尾）</span>
                  <input
                    type="text"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.deepseek.com 或 https://中转站域名/v1"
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
                            <span>停止体检</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={discovering}
                            onClick={() => void handleBatchProbe()}
                            title="按防限流策略批量测试该接口已拉取的全部模型（额度耗尽自动熔断、Claude 协议不匹配自动跳过）"
                            className="fc-btn fc-btn-secondary h-6 px-2 text-[11px]"
                          >
                            <Zap className="h-3 w-3" />
                            <span>批量体检</span>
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
                    placeholder="可选：留空则平权使用下方已拉取模型；不支持拉取时可手动输入模型 ID"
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
                              {pruning ? '清理中…' : '一键剔除不可用'}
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
              {availableAgentModes.length > 0 && (
                <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                  <div className="mb-2 text-[12.5px] font-semibold text-[var(--text)]">
                    当前会话协作模式
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {availableAgentModes.map((mode) => {
                      const meta = AGENT_MODE_OPTIONS[mode];
                      const active = agentMode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => onSelectAgentMode(mode)}
                          className={`flex cursor-pointer flex-col gap-1 rounded-lg border p-3 text-left transition-colors ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                              : 'border-[var(--border)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text)]">
                              {mode === 'team' ? (
                                <Users className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                              ) : (
                                <UserCheck className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                              )}
                              <span>{meta.label}</span>
                            </span>
                            {active && <Check className="h-3.5 w-3.5 text-[var(--accent)]" />}
                          </div>
                          <div className="text-[11.5px] leading-relaxed text-[var(--text-2)]">
                            {meta.description}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {capabilities?.agent_roles && capabilities.agent_roles.length > 0 ? (
                <AgentRoleModelSection
                  agentRoles={capabilities.agent_roles}
                  modelConfigs={modelConfigs}
                  agentModels={agentModels}
                  invalidRoles={invalidAgentRoles}
                  onChangeRoleModel={onChangeRoleModel}
                  onResetAllRoles={onResetAllRoleModels}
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
            <div className="fc-scroll flex flex-1 flex-col gap-4 p-5">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <div className="mb-2.5 text-[12.5px] font-semibold text-[var(--text)]">运行状态</div>
                <div className="grid grid-cols-2 gap-2.5 text-[12px]">
                  <span className="text-[var(--text-2)]">后端连接</span>
                  <span
                    className="text-right font-medium"
                    style={{ color: apiHealthy ? 'var(--success)' : 'var(--danger)' }}
                  >
                    {apiHealthy ? (localMode ? '本机私有引擎在线' : '远程服务在线') : '未连接'}
                  </span>
                  <span className="text-[var(--text-2)]">多 Agent 内核</span>
                  <span className="mono text-right text-[var(--text)]">
                    {capabilities?.agent_runtime || '—'}
                  </span>
                  <span className="text-[var(--text-2)]">CAD 几何引擎</span>
                  <span className="text-right text-[var(--text)]">
                    {capabilities?.cad_formats?.includes('step')
                      ? '内置 DXF + 3D STEP 已就绪（兼容 AutoCAD / SolidWorks）'
                      : '内置 DXF 已就绪（兼容 AutoCAD / SolidWorks；可选 3D STEP 需 FreeCAD）'}
                  </span>
                  <span className="text-[var(--text-2)]">COMSOL 求解器</span>
                  <span className="text-right text-[var(--text)]">
                    {capabilities?.solver_configured
                      ? `已就绪 (${capabilities.solver_mode || 'local'})`
                      : '未检测到（CAD 生成正常可用）'}
                  </span>
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <div className="mb-2.5 text-[12.5px] font-semibold text-[var(--text)]">
                  服务地址与凭证
                </div>
                <div className="flex flex-col gap-2.5">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-2)]">后端 API 地址</span>
                    <input
                      type="text"
                      value={serverInput}
                      onChange={(e) => setServerInput(e.target.value)}
                      placeholder={DEFAULT_LOCAL_AGENT_URL}
                      className="fc-input mono w-full"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-2)]">
                      Bearer Token（本机私有模式留空即可）
                    </span>
                    <input
                      type="password"
                      value={tokenInput}
                      onChange={(e) => setTokenInput(e.target.value)}
                      placeholder="连接远程服务时填写…"
                      className="fc-input mono w-full"
                    />
                  </label>
                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="button"
                      onClick={() => void onLogout()}
                      className="fc-btn fc-btn-ghost text-[var(--danger)]"
                    >
                      清除本地凭证与协作缓存
                    </button>
                    <button
                      type="button"
                      disabled={connecting}
                      onClick={async () => {
                        setConnecting(true);
                        try {
                          await onConnectServer(serverInput, tokenInput);
                        } finally {
                          setConnecting(false);
                        }
                      }}
                      className="fc-btn fc-btn-primary"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${connecting ? 'fc-spin' : ''}`} />
                      <span>连接并刷新</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <StorageCacheSection onShowToast={onToast} />
              </div>
            </div>
          )}

          {/* 4. Appearance & Shortcuts */}
          {activeTab === 'appearance' && (
            <div className="fc-scroll flex flex-1 flex-col gap-4 p-5">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <div className="mb-2.5 text-[12.5px] font-semibold text-[var(--text)]">界面主题</div>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => onChangeTheme('dark')}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-lg border p-3 text-left ${
                      theme === 'dark'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <Moon className="h-4 w-4 text-[var(--accent-text)]" />
                    <div>
                      <div className="text-[12.5px] font-medium text-[var(--text)]">石墨深色（默认）</div>
                      <div className="text-[11px] text-[var(--text-3)]">低眩光工程暗色，适合长时间画图</div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeTheme('light')}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-lg border p-3 text-left ${
                      theme === 'light'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <Sun className="h-4 w-4 text-[var(--warning)]" />
                    <div>
                      <div className="text-[12.5px] font-medium text-[var(--text)]">图纸浅色</div>
                      <div className="text-[11px] text-[var(--text-3)]">明亮制图纸风格，适合汇报演示</div>
                    </div>
                  </button>
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[12px] text-[var(--text-2)]">
                <div className="mb-2 font-semibold text-[var(--text)]">快捷键</div>
                <div className="grid grid-cols-2 gap-y-2">
                  <span>打开命令面板</span>
                  <span className="mono text-right text-[var(--text)]">Ctrl + K</span>
                  <span>新建芯片设计</span>
                  <span className="mono text-right text-[var(--text)]">Ctrl + N</span>
                  <span>发送对话消息</span>
                  <span className="mono text-right text-[var(--text)]">Enter</span>
                  <span>输入框换行</span>
                  <span className="mono text-right text-[var(--text)]">Shift + Enter</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
