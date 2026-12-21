import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Trash2,
  Wrench,
  Zap,
} from 'lucide-react';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import {
  ApiError,
  createModelConfig,
  deleteModelConfig,
  fetchModelConfigModels,
  setDefaultModelConfig,
  testModelConfig,
  toggleFastModelConfig,
  updateModelConfig,
} from '../api';
import {
  ModelConfigInput,
  ModelConfigPublic,
  ModelProviderInfo,
  ModelTestResult,
} from '../types';

const FALLBACK_PROVIDERS: ModelProviderInfo[] = [
  { id: 'openai', name: 'OpenAI', protocol: 'openai', base_url: 'https://api.openai.com/v1' },
  { id: 'anthropic', name: 'Anthropic Claude', protocol: 'anthropic', base_url: 'https://api.anthropic.com' },
  {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'openai',
    base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
  },
  {
    id: 'qwen',
    name: '通义千问 / 百炼',
    protocol: 'openai',
    base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  },
  { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', base_url: 'https://api.deepseek.com' },
  { id: 'moonshot', name: 'Moonshot / Kimi', protocol: 'openai', base_url: 'https://api.moonshot.cn/v1' },
  { id: 'glm', name: '智谱 GLM', protocol: 'openai', base_url: 'https://open.bigmodel.cn/api/paas/v4' },
  { id: 'doubao', name: '豆包 / 火山方舟', protocol: 'openai', base_url: 'https://ark.cn-beijing.volces.com/api/v3' },
  { id: 'siliconflow', name: '硅基流动', protocol: 'openai', base_url: 'https://api.siliconflow.cn/v1' },
  { id: 'openrouter', name: 'OpenRouter', protocol: 'openai', base_url: 'https://openrouter.ai/api/v1' },
  {
    id: 'opencode_go',
    name: 'OpenCode Go',
    protocol: 'openai',
    base_url: 'https://opencode.ai/inference/go/openai/v1',
  },
  { id: 'azure', name: 'Azure OpenAI v1', protocol: 'openai', base_url: null },
  { id: 'ollama', name: 'Ollama', protocol: 'openai', base_url: 'http://localhost:11434/v1' },
  { id: 'custom', name: '自定义 OpenAI 兼容接口', protocol: 'openai', base_url: null },
];

const SUGGESTED_MODELS: Record<string, string[]> = {
  openai: ['gpt-4o', 'gpt-4.1', 'o4-mini'],
  anthropic: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
  gemini: ['gemini-2.5-pro', 'gemini-2.5-flash'],
  qwen: ['qwen-plus', 'qwen-max', 'qwen3-235b-a22b'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  moonshot: ['kimi-k2-0711-preview', 'moonshot-v1-8k'],
  glm: ['glm-4-plus', 'glm-4-air'],
  doubao: ['doubao-1-5-pro-32k-250115'],
  siliconflow: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3'],
  openrouter: ['openai/gpt-4o', 'anthropic/claude-sonnet-4', 'google/gemini-2.5-pro'],
  opencode_go: ['deepseek-v4-pro', 'glm-5.3', 'kimi-k3', 'qwen4-max'],
  azure: ['gpt-4o'],
  ollama: ['qwen2.5:14b', 'llama3.3'],
  custom: ['gpt-4o'],
};

const PROVIDER_BADGE: Record<string, { abbr: string; bg: string; fg: string }> = {
  openai: { abbr: 'OA', bg: 'rgba(16, 163, 127, 0.14)', fg: '#10a37f' },
  anthropic: { abbr: 'CL', bg: 'rgba(217, 119, 87, 0.15)', fg: '#d97757' },
  gemini: { abbr: 'GM', bg: 'rgba(66, 133, 244, 0.14)', fg: '#4285f4' },
  qwen: { abbr: 'QW', bg: 'rgba(99, 102, 241, 0.14)', fg: '#6366f1' },
  deepseek: { abbr: 'DS', bg: 'rgba(59, 130, 246, 0.14)', fg: '#3b82f6' },
  moonshot: { abbr: 'KM', bg: 'rgba(107, 114, 128, 0.16)', fg: '#6b7280' },
  glm: { abbr: 'GL', bg: 'rgba(14, 165, 233, 0.14)', fg: '#0ea5e9' },
  doubao: { abbr: 'DB', bg: 'rgba(236, 72, 153, 0.14)', fg: '#ec4899' },
  siliconflow: { abbr: 'SF', bg: 'rgba(139, 92, 246, 0.14)', fg: '#8b5cf6' },
  openrouter: { abbr: 'OR', bg: 'rgba(168, 85, 247, 0.14)', fg: '#a855f7' },
  opencode_go: { abbr: 'OC', bg: 'rgba(47, 107, 255, 0.16)', fg: '#2f6bff' },
  azure: { abbr: 'AZ', bg: 'rgba(0, 120, 212, 0.14)', fg: '#0078d4' },
  ollama: { abbr: 'OL', bg: 'rgba(245, 158, 11, 0.15)', fg: '#d97706' },
  custom: { abbr: 'GW', bg: 'rgba(100, 116, 139, 0.15)', fg: '#64748b' },
};

function getProviderBadge(providerId: string) {
  return PROVIDER_BADGE[providerId] || { abbr: providerId.slice(0, 2).toUpperCase(), bg: 'var(--accent-soft)', fg: 'var(--accent-text)' };
}

function formatBackendError(codeOrDetail: string): string {
  const map: Record<string, string> = {
    MODEL_AUTH_FAILED: '鉴权失败 (401/403)，请检查 API Key 是否正确或有效',
    MODEL_RATE_LIMITED: '触发限流 (429)，请稍后重试或检查配额',
    MODEL_OR_ENDPOINT_NOT_FOUND: '模型或接口地址不存在 (404)，请核对 Base URL 与 Model ID',
    MODEL_TIMEOUT: '请求超时，请检查网络连接或适当增大 Timeout',
    MODEL_TOOL_CALLING_UNSUPPORTED: '模型连通但未通过 Tool Calling 测试（FlowChip Agent 需要工具调用能力）',
    MODEL_REQUEST_FAILED: '模型请求失败，请检查接口地址、网络或服务商状态',
    MODEL_LIST_UNAVAILABLE: '该接口未提供 /models 模型列表端点，请直接手动输入 Model ID',
    API_KEY_REQUIRED: '当前供应商需要填写 API Key',
    API_KEY_REQUIRED_FOR_NEW_ENDPOINT: '修改了供应商或 Base URL，请重新填写 API Key',
    MODEL_CONFIG_LIMIT_REACHED: '已达到单用户最多 50 个模型配置的上限',
    MODEL_CONFIG_NOT_FOUND: '未找到该模型配置（可能已被删除）',
  };
  return map[codeOrDetail] || codeOrDetail;
}

interface FormState {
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

function makeEmptyForm(providerList: ModelProviderInfo[], providerId = 'openai'): FormState {
  const p = providerList.find((item) => item.id === providerId) || providerList[0];
  const defaultModel = SUGGESTED_MODELS[p.id]?.[0] || '';
  return {
    name: p.id === 'custom' ? '自定义网关' : p.name,
    provider: p.id,
    model: defaultModel,
    base_url: p.base_url || '',
    api_key: '',
    temperature: '',
    max_tokens: '2000',
    timeout: '45',
    max_retries: '1',
  };
}

export interface ModelSettingsPageProps {
  providers: ModelProviderInfo[];
  configs: ModelConfigPublic[];
  loading: boolean;
  apiHealthy: boolean | null;
  hasAuthToken: boolean;
  onRefresh: () => Promise<void>;
  onOpenAuthModal: () => void;
  onShowToast: (msg: string) => void;
}

export const ModelSettingsPage: React.FC<ModelSettingsPageProps> = ({
  providers,
  configs,
  loading,
  apiHealthy,
  hasAuthToken,
  onRefresh,
  onOpenAuthModal,
  onShowToast,
}) => {
  const providerList = providers.length > 0 ? providers : FALLBACK_PROVIDERS;
  const [sidebarTab, setSidebarTab] = useState<'configured' | 'providers'>(() =>
    configs.length > 0 ? 'configured' : 'providers'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(() => configs[0]?.id || null);
  const [form, setForm] = useState<FormState>(() => makeEmptyForm(providerList, 'opencode_go'));
  const [showKey, setShowKey] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ModelTestResult>>({});

  const [discoveringId, setDiscoveringId] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [discoverError, setDiscoverError] = useState<string | null>(null);

  const editingConfig = useMemo(
    () => configs.find((c) => c.id === editingId) || null,
    [configs, editingId]
  );

  const defaultConfig = useMemo(
    () => configs.find((c) => c.is_default) || null,
    [configs]
  );

  const activeProvider = useMemo(
    () => providerList.find((p) => p.id === form.provider) || providerList[0],
    [providerList, form.provider]
  );

  // Auto-select first config when configs arrive and nothing is selected
  useEffect(() => {
    if (configs.length > 0 && editingId === null && sidebarTab === 'configured') {
      setEditingId(configs[0].id);
    }
  }, [configs, editingId, sidebarTab]);

  // Sync editing config into form when editingId changes
  useEffect(() => {
    setDiscoverError(null);
    setFormError(null);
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
      max_tokens: String(editingConfig.max_tokens ?? 2000),
      timeout: String(editingConfig.timeout ?? 45),
      max_retries: String(editingConfig.max_retries ?? 1),
    });
  }, [editingConfig]);

  const startCreateForProvider = (providerId: string) => {
    setEditingId(null);
    setDiscoveredModels([]);
    setDiscoverError(null);
    setFormError(null);
    setShowKey(false);
    setForm(makeEmptyForm(providerList, providerId));
  };

  const handleSelectProviderInForm = (providerId: string) => {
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

  const buildPayload = (): ModelConfigInput | null => {
    const name = form.name.trim();
    const model = form.model.trim();
    const baseUrl = form.base_url.trim();
    const apiKey = form.api_key.trim();

    if (!name) {
      setFormError('请填写配置名称');
      return null;
    }
    if (!model) {
      setFormError('请填写模型 ID（例如 gpt-4o、claude-sonnet-4-20250514、deepseek-chat）');
      return null;
    }
    if (!baseUrl) {
      setFormError('请填写 API Base URL（必须为 http:// 或 https:// 开头）');
      return null;
    }
    if (!editingId && !apiKey && form.provider !== 'ollama') {
      setFormError('请填写 API Key（Ollama 本地服务可留空）');
      return null;
    }
    if (
      editingConfig &&
      !apiKey &&
      (form.provider !== editingConfig.provider ||
        baseUrl.replace(/\/+$/, '') !== (editingConfig.base_url || '').replace(/\/+$/, ''))
    ) {
      setFormError('修改了供应商或 Base URL，请重新填写 API Key');
      return null;
    }

    const tempVal = form.temperature.trim() === '' ? null : Number(form.temperature);
    if (tempVal !== null && (!Number.isFinite(tempVal) || tempVal < 0 || tempVal > 2)) {
      setFormError('Temperature 须在 0 到 2 之间');
      return null;
    }
    const maxTokens = Number(form.max_tokens || 2000);
    if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 131072) {
      setFormError('Max Tokens 须为 1 ~ 131072 的整数');
      return null;
    }
    const timeout = Number(form.timeout || 45);
    if (!Number.isFinite(timeout) || timeout < 1 || timeout > 300) {
      setFormError('Timeout 须在 1 到 300 秒之间');
      return null;
    }
    const maxRetries = Number(form.max_retries || 1);
    if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 3) {
      setFormError('重试次数须为 0 ~ 3 的整数');
      return null;
    }

    return {
      name,
      provider: form.provider,
      model,
      base_url: baseUrl,
      api_key: apiKey ? apiKey : null,
      temperature: tempVal,
      max_tokens: maxTokens,
      timeout,
      max_retries: maxRetries,
    };
  };

  const handleSave = async (andTest = false) => {
    setFormError(null);
    const payload = buildPayload();
    if (!payload) return;

    setSaving(true);
    try {
      let saved: ModelConfigPublic;
      if (editingId) {
        saved = await updateModelConfig(editingId, payload);
        onShowToast(`已更新配置「${saved.name}」`);
      } else {
        saved = await createModelConfig(payload);
        setEditingId(saved.id);
        setSidebarTab('configured');
        onShowToast(`已添加配置「${saved.name}」`);
      }
      await onRefresh();
      await handleDiscoverModels(saved.id, true);
      if (andTest) {
        await handleTest(saved.id);
      }
    } catch (err) {
      const msg = err instanceof ApiError ? formatBackendError(err.detail) : String(err);
      setFormError(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (configId: string) => {
    setTestingId(configId);
    try {
      const res = await testModelConfig(configId);
      setTestResults((prev) => ({ ...prev, [configId]: res }));
      if (res.ok) {
        onShowToast(`连通测试通过 (${res.latency_ms}ms · 支持 Tool Calling)`);
      } else {
        onShowToast(`测试未通过: ${formatBackendError(res.error)}`);
      }
    } catch (err) {
      const msg = err instanceof ApiError ? formatBackendError(err.detail) : String(err);
      setTestResults((prev) => ({ ...prev, [configId]: { ok: false, error: msg } }));
      onShowToast(`测试失败: ${msg}`);
    } finally {
      setTestingId(null);
    }
  };

  const handleSetDefault = async (configId: string) => {
    try {
      const updated = await setDefaultModelConfig(configId);
      await onRefresh();
      onShowToast(`已将「${updated.name}」设为默认模型`);
    } catch (err) {
      const msg = err instanceof ApiError ? formatBackendError(err.detail) : String(err);
      onShowToast(`设置失败: ${msg}`);
    }
  };

  const handleToggleFast = async (configId: string) => {
    try {
      const updated = await toggleFastModelConfig(configId);
      await onRefresh();
      onShowToast(
        updated.tier === 'fast'
          ? `已将「${updated.name}」设为快模型（路由/追问/诊断加速）`
          : `已取消「${updated.name}」的快模型标记`
      );
    } catch (err) {
      const msg = err instanceof ApiError ? formatBackendError(err.detail) : String(err);
      onShowToast(`设置快模型失败: ${msg}`);
    }
  };

  const handleDelete = async (config: ModelConfigPublic) => {
    try {
      await deleteModelConfig(config.id);
      if (editingId === config.id) {
        startCreateForProvider(config.provider);
      }
      await onRefresh();
      onShowToast(`已删除「${config.name}」`);
    } catch (err) {
      const msg = err instanceof ApiError ? formatBackendError(err.detail) : String(err);
      onShowToast(`删除失败: ${msg}`);
    }
  };

  const handleDiscoverModels = async (configId: string, silentError = false) => {
    setDiscoveringId(configId);
    setDiscoverError(null);
    try {
      const res = await fetchModelConfigModels(configId);
      const ids = res.models.map((m) => m.id);
      setDiscoveredModels(ids);
      if (ids.length === 0) {
        if (!silentError) {
          setDiscoverError('接口返回空列表，请手动输入 Model ID');
        }
      } else {
        await onRefresh();
        onShowToast(`已自动拉取 ${ids.length} 个可用模型，可在对话框中切换使用`);
      }
    } catch (err) {
      const msg = err instanceof ApiError ? formatBackendError(err.detail) : String(err);
      setDiscoverError(msg);
    } finally {
      setDiscoveringId(null);
    }
  };

  const filteredConfigs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return configs;
    return configs.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.model.toLowerCase().includes(q) ||
        c.provider.toLowerCase().includes(q)
    );
  }, [configs, searchQuery]);

  const filteredProviders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return providerList;
    return providerList.filter(
      (p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)
    );
  }, [providerList, searchQuery]);

  const needsAuth = !apiHealthy || !hasAuthToken;
  const activeTest = editingId ? testResults[editingId] : undefined;
  const activeBadge = getProviderBadge(form.provider);
  const cleanBaseUrl = form.base_url.trim().replace(/\/+$/, '');
  const endpointSuffix = activeProvider.protocol === 'anthropic' ? '/v1/messages' : '/chat/completions';

  return (
    <div className="models-page scroll">
      <div className="models-shell fade-in">
        {/* Top Bar */}
        <div className="models-topbar">
          <div className="models-topbar-title">
            <h1>模型服务与 API 接入</h1>
            <p>支持 OpenAI 兼容协议与 Anthropic 原生协议，按用户加密隔离存储</p>
          </div>

          <div className="models-topbar-actions">
            {defaultConfig ? (
              <div
                className="models-default-pill"
                onClick={() => {
                  setSidebarTab('configured');
                  setEditingId(defaultConfig.id);
                }}
                title="点击查看当前默认模型配置"
              >
                <span className="dot" style={{ color: 'var(--success)' }} />
                <span>默认:</span>
                <strong>{defaultConfig.name}</strong>
                <span className="mono" style={{ color: 'var(--text-2)', fontSize: 11.5 }}>
                  {defaultConfig.model}
                </span>
              </div>
            ) : (
              <div className="models-default-pill">
                <span className="dot" style={{ color: 'var(--warning)' }} />
                <span>未设置默认模型</span>
              </div>
            )}

            <IconButton
              variant="secondary"
              size="sm"
              label="刷新配置列表"
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'spin' : ''}`} />}
              isDisabled={loading}
              onClick={() => void onRefresh()}
            />
            <Button
              variant="primary"
              size="sm"
              icon={<Plus className="h-3.5 w-3.5" />}
              label="添加模型"
              onClick={() => {
                setSidebarTab('providers');
                startCreateForProvider('openai');
              }}
            />
          </div>
        </div>

        {/* Auth Banner if needed */}
        {needsAuth && (
          <Banner
            status="warning"
            container="card"
            icon={<KeyRound className="h-4 w-4" />}
            title={!apiHealthy ? '后端服务未连接' : '尚未配置服务访问令牌 (Bearer Token)'}
            description="模型密钥加密存储在后端，请先连接后端并配置访问令牌。"
            endContent={
              <Button variant="primary" size="sm" label="配置访问令牌" onClick={onOpenAuthModal} />
            }
          />
        )}

        {/* Main Split Pane (Cherry Studio / Cursor Style) */}
        <Card padding={0} elevation="low" className="models-split overflow-hidden">
          {/* Left Directory Pane */}
          <aside className="models-dir">
            <div className="models-dir-top">
              <SegmentedControl
                value={sidebarTab}
                onChange={(val) => setSidebarTab(val as 'configured' | 'providers')}
                label="模型目录视图"
                size="sm"
                layout="fill"
              >
                <SegmentedControlItem value="configured" label={`已接入 (${configs.length})`} />
                <SegmentedControlItem value="providers" label={`全部供应商 (${providerList.length})`} />
              </SegmentedControl>

              <label className="input models-search">
                <Search className="icon icon-sm" style={{ color: 'var(--text-3)' }} />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={sidebarTab === 'configured' ? '搜索已配置模型…' : '搜索供应商…'}
                />
              </label>
            </div>

            <div className="models-dir-list scroll">
              {sidebarTab === 'configured' ? (
                filteredConfigs.length === 0 ? (
                  <div className="models-dir-empty">
                    <Cpu className="icon" style={{ width: 24, height: 24, color: 'var(--text-3)' }} />
                    <div>{configs.length === 0 ? '暂无已接入模型' : '无匹配配置'}</div>
                    <Button
                      variant="secondary"
                      size="sm"
                      label="去选择供应商 →"
                      onClick={() => setSidebarTab('providers')}
                    />
                  </div>
                ) : (
                  filteredConfigs.map((cfg) => {
                    const badge = getProviderBadge(cfg.provider);
                    const isSelected = editingId === cfg.id;
                    const testRes = testResults[cfg.id];
                    return (
                      <button
                        key={cfg.id}
                        type="button"
                        className={`dir-item ${isSelected ? 'active' : ''}`}
                        onClick={() => setEditingId(cfg.id)}
                      >
                        <span
                          className="provider-avatar"
                          style={{ background: badge.bg, color: badge.fg }}
                        >
                          {badge.abbr}
                        </span>
                        <div className="dir-item-body">
                          <div className="dir-item-title">
                            <span>{cfg.name}</span>
                            {cfg.is_default && <span className="dir-pill-default">默认</span>}
                            {cfg.tier === 'fast' && <span className="dir-pill-default">快模型</span>}
                          </div>
                          <div className="dir-item-sub mono">{cfg.model}</div>
                        </div>
                        <StatusDot
                          variant={
                            testRes
                              ? testRes.ok
                                ? 'success'
                                : 'error'
                              : cfg.has_api_key || cfg.provider === 'ollama'
                              ? 'success'
                              : 'neutral'
                          }
                          label={
                            testRes
                              ? testRes.ok
                                ? `测试通过 (${testRes.latency_ms}ms)`
                                : '测试失败'
                              : '已保存'
                          }
                          tooltip={
                            testRes
                              ? testRes.ok
                                ? `测试通过 (${testRes.latency_ms}ms)`
                                : '测试失败'
                              : '已保存'
                          }
                        />
                      </button>
                    );
                  })
                )
              ) : (
                filteredProviders.map((p) => {
                  const badge = getProviderBadge(p.id);
                  const count = configs.filter((c) => c.provider === p.id).length;
                  const isActive = !editingId && form.provider === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`dir-item ${isActive ? 'active' : ''}`}
                      onClick={() => startCreateForProvider(p.id)}
                    >
                      <span
                        className="provider-avatar"
                        style={{ background: badge.bg, color: badge.fg }}
                      >
                        {badge.abbr}
                      </span>
                      <div className="dir-item-body">
                        <div className="dir-item-title">
                          <span>{p.name}</span>
                        </div>
                        <div className="dir-item-sub">
                          {p.protocol === 'anthropic' ? 'Anthropic 原生' : 'OpenAI 兼容'}
                        </div>
                      </div>
                      {count > 0 && <span className="dir-count">{count}</span>}
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Right Inspector / Editor Pane */}
          <section className="models-inspector scroll">
            {/* Provider Banner */}
            <div className="inspector-banner">
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                <span
                  className="provider-avatar lg"
                  style={{ background: activeBadge.bg, color: activeBadge.fg }}
                >
                  {activeBadge.abbr}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                      {editingConfig ? editingConfig.name : `接入 ${activeProvider.name}`}
                    </h2>
                    <Badge
                      variant="neutral"
                      label={activeProvider.protocol === 'anthropic' ? 'Anthropic Native' : 'OpenAI Compatible'}
                    />
                    {editingConfig?.is_default && (
                      <Badge
                        variant="success"
                        icon={<Star className="h-3 w-3" />}
                        label="当前默认"
                      />
                    )}
                    {editingConfig?.tier === 'fast' && (
                      <Badge
                        variant="info"
                        label="快模型 (Fast)"
                      />
                    )}
                  </div>
                  <div className="inspector-endpoint mono">
                    {cleanBaseUrl ? `POST ${cleanBaseUrl}${endpointSuffix}` : '请填写 API Base URL'}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {editingConfig && !editingConfig.is_default && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Star className="h-3.5 w-3.5" />}
                    label="设为默认"
                    onClick={() => void handleSetDefault(editingConfig.id)}
                  />
                )}
                {editingConfig && (
                  <Button
                    variant={editingConfig.tier === 'fast' ? 'primary' : 'secondary'}
                    size="sm"
                    label={editingConfig.tier === 'fast' ? '取消快模型' : '设为快模型'}
                    onClick={() => void handleToggleFast(editingConfig.id)}
                  />
                )}
                {editingConfig && (
                  <IconButton
                    variant="destructive"
                    size="sm"
                    label="删除此配置"
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    onClick={() => void handleDelete(editingConfig)}
                  />
                )}
              </div>
            </div>

            {/* Provider Switcher (when creating or changing provider) */}
            <div className="inspector-block">
              <div className="inspector-label">供应商与协议</div>
              <div className="provider-pills">
                {providerList.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`provider-pill ${form.provider === p.id ? 'active' : ''}`}
                    onClick={() => handleSelectProviderInForm(p.id)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>

            {/* Credentials & Endpoint */}
            <div className="inspector-block">
              <div className="inspector-label">连接凭证</div>
              <div className="form-row-2">
                <div className="form-field">
                  <label>配置名称</label>
                  <div className="input">
                    <input
                      type="text"
                      value={form.name}
                      onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                      placeholder="例如：OpenCode Go · DeepSeek"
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
                      placeholder={
                        form.provider === 'ollama'
                          ? 'Ollama 本地服务可留空'
                          : editingConfig
                          ? '留空保持原密钥不变'
                          : 'sk-...'
                      }
                    />
                    <IconButton
                      variant="ghost"
                      size="sm"
                      label={showKey ? '隐藏密钥' : '显示密钥'}
                      icon={showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      onClick={() => setShowKey((s) => !s)}
                    />
                  </div>
                </div>
              </div>

              <div className="form-field">
                <label>API 地址 (Base URL)</label>
                <div className="input">
                  <input
                    type="text"
                    className="mono"
                    value={form.base_url}
                    onChange={(e) => setForm((f) => ({ ...f, base_url: e.target.value }))}
                    placeholder={activeProvider.base_url || 'https://api.example.com/v1'}
                  />
                </div>
                {form.provider === 'opencode_go' && (
                  <div className="form-hint">
                    OpenCode Go 默认端点为 <span className="mono">https://opencode.ai/inference/go/openai/v1</span>，如使用 Zen Go 网关可改为 <span className="mono">https://opencode.ai/zen/go/v1</span>。
                  </div>
                )}
              </div>
            </div>

            {/* Model Selection & Discovery */}
            <div className="inspector-block">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div className="inspector-label">模型设置</div>
                {editingConfig && (
                  <Button
                    variant="ghost"
                    size="sm"
                    isLoading={discoveringId === editingConfig.id}
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                    label="拉取可用模型列表"
                    onClick={() => void handleDiscoverModels(editingConfig.id)}
                  />
                )}
              </div>

              <div className="form-field">
                <div className="input">
                  <Sparkles className="icon icon-sm" style={{ color: 'var(--accent)' }} />
                  <input
                    type="text"
                    className="mono"
                    value={form.model}
                    onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
                    placeholder="输入模型 ID，例如 deepseek-v4-pro、gpt-4o、claude-sonnet-4-20250514"
                  />
                </div>
              </div>

              {(SUGGESTED_MODELS[form.provider]?.length ?? 0) > 0 && (
                <div className="model-suggestions">
                  <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>推荐模型：</span>
                  {SUGGESTED_MODELS[form.provider].map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`model-tag ${form.model === m ? 'active' : ''}`}
                      onClick={() => setForm((f) => ({ ...f, model: m }))}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}

              {discoverError && (
                <div className="form-hint" style={{ color: 'var(--warning)' }}>
                  {discoverError}
                </div>
              )}

              {discoveredModels.length > 0 && (
                <div className="discovered-models">
                  <div style={{ fontSize: 11.5, color: 'var(--text-2)', marginBottom: 6 }}>
                    接口返回 {discoveredModels.length} 个模型（点击切换）：
                  </div>
                  <div className="discovered-models-list scroll">
                    {discoveredModels.slice(0, 60).map((id) => (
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
            </div>

            {/* Collapsible Inference Params */}
            <div className="inspector-block">
              <button
                type="button"
                className="inspector-collapse-btn"
                onClick={() => setShowAdvanced((v) => !v)}
              >
                {showAdvanced ? (
                  <ChevronDown className="icon icon-sm" />
                ) : (
                  <ChevronRight className="icon icon-sm" />
                )}
                <Wrench className="icon icon-sm" />
                <span>高级推理参数</span>
                <span className="mono" style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--text-3)' }}>
                  max_tokens={form.max_tokens || 2000} · timeout={form.timeout || 45}s
                </span>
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
                        min="1"
                        max="131072"
                        value={form.max_tokens}
                        onChange={(e) => setForm((f) => ({ ...f, max_tokens: e.target.value }))}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label>Timeout (秒)</label>
                    <div className="input">
                      <input
                        type="number"
                        min="1"
                        max="300"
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
                        min="0"
                        max="3"
                        value={form.max_retries}
                        onChange={(e) => setForm((f) => ({ ...f, max_retries: e.target.value }))}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Alerts */}
            {formError && (
              <Banner status="error" container="card" title="参数校验未通过" description={formError} />
            )}

            {activeTest && (
              <Banner
                status={activeTest.ok ? 'success' : 'error'}
                container="card"
                title={activeTest.ok ? '连通性与 Tool Calling 检查通过' : '连通性检查未通过'}
                description={
                  activeTest.ok ? (
                    <>
                      模型 <span className="mono">{activeTest.model}</span> · 耗时{' '}
                      <strong>{activeTest.latency_ms} ms</strong>
                    </>
                  ) : (
                    formatBackendError(activeTest.error)
                  )
                }
              />
            )}

            {/* Footer Action Bar */}
            <div className="inspector-foot">
              <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                {editingConfig
                  ? '修改后建议运行一次连通性检查，确认 Agent 工具调用正常'
                  : '首个保存的配置将自动设为默认模型'}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button
                  variant="secondary"
                  size="md"
                  isDisabled={saving || needsAuth}
                  icon={<Check className="h-4 w-4" />}
                  label={saving ? '保存中…' : editingConfig ? '保存修改' : '保存配置'}
                  onClick={() => void handleSave(false)}
                />
                <Button
                  variant="primary"
                  size="md"
                  isLoading={saving || testingId !== null}
                  isDisabled={needsAuth}
                  icon={<Zap className="h-4 w-4" />}
                  label="保存并检查连通性"
                  onClick={() => void handleSave(true)}
                />
              </div>
            </div>
          </section>
        </Card>
      </div>
    </div>
  );
};
