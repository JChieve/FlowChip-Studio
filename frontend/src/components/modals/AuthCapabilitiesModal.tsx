import React from 'react';
import { Check, Cpu } from 'lucide-react';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import type { Capabilities } from '../../types';

export interface AuthCapabilitiesModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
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
  capabilities: Capabilities | null;
  onLoginWithCode: () => void;
  onSaveToken: () => void;
  onLogout: () => void;
  onOpenModels: () => void;
}

export const AuthCapabilitiesModal: React.FC<AuthCapabilitiesModalProps> = ({
  isOpen,
  onOpenChange,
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
  capabilities,
  onLoginWithCode,
  onSaveToken,
  onLogout,
  onOpenModels,
}) => {
  return (
    <Dialog isOpen={isOpen} onOpenChange={onOpenChange} width={500} purpose="form">
      <Layout
        header={
          <DialogHeader
            title="连接后端与登录"
            subtitle="配置访问凭证并查看当前后端能力状态"
            onOpenChange={onOpenChange}
            hasDivider
          />
        }
        content={
          <LayoutContent>
            <div className="flex flex-col gap-4 py-1">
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
                  <div className="text-[13px] leading-relaxed text-[var(--text-2)]">
                    输入后端环境变量 <span className="mono">FLOWCHIP_LOGIN_CODE</span>{' '}
                    设置的登录码即可一键连接后端；若后端同时配置了默认大模型，登录后将直接可用。
                  </div>

                  {loginCodeEnabled === false && (
                    <Banner
                      status="warning"
                      container="card"
                      title="未检测到登录码配置"
                      description="当前后端未启用 FLOWCHIP_LOGIN_CODE，请在启动环境中设置后重启，或切换到 Bearer Token。"
                    />
                  )}

                  <div>
                    <div className="form-group-title">后端登录码</div>
                    <label className="input" style={{ height: 38 }}>
                      <input
                        type="password"
                        autoFocus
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
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="text-[13px] leading-relaxed text-[var(--text-2)]">
                    按照《前后端联调契约》，所有 <span className="mono">/api/*</span> 接口均需携带{' '}
                    <span className="mono">Authorization: Bearer &lt;Token&gt;</span>
                    。令牌仅保存在当前浏览器本地存储中，不会写入代码或构建产物。
                  </div>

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
                </div>
              )}

              <Card variant="muted" padding={3} className="rounded-xl">
                <div className="form-group-title mb-2">
                  当前服务状态 (/healthz &amp; /api/capabilities)
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge
                    variant={apiHealthy ? 'success' : 'warning'}
                    label={`Healthz: ${apiHealthy ? 'OK' : '未连接'}`}
                  />
                  <Badge
                    variant={capabilities?.model_configured ? 'success' : 'warning'}
                    label={`LLM 模型: ${
                      capabilities?.active_model
                        ? `已直连 (${capabilities.active_model.model})`
                        : capabilities?.model_configured
                        ? '已配置'
                        : '未配置 (手动参数可用)'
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
                    label={`COMSOL 求解器: ${
                      !capabilities?.solver_configured
                        ? '未配置 (仅出 CAD)'
                        : capabilities.solver_mode === 'relay'
                        ? (capabilities.compute_nodes_online ?? 0) > 0
                          ? `算力中继在线 (${capabilities.compute_nodes_online} 节点)`
                          : '算力中继已启用 (等待节点上线)'
                        : `已配置 (${capabilities.solver_mode || 'local'})`
                    }`}
                  />
                </div>
                <div className="mt-3">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Cpu className="h-3.5 w-3.5" />}
                    label="前往配置通用大模型 API →"
                    onClick={onOpenModels}
                  />
                </div>
              </Card>
            </div>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider>
            <div className="flex w-full items-center justify-between gap-2">
              <Button variant="ghost" size="md" label="退出登录" onClick={onLogout} />
              {authModeTab === 'code' ? (
                <Button
                  variant="primary"
                  size="md"
                  isLoading={authBusy}
                  icon={<Check className="h-4 w-4" />}
                  label={authBusy ? '登录中…' : '登录并连接'}
                  onClick={onLoginWithCode}
                />
              ) : (
                <Button
                  variant="primary"
                  size="md"
                  icon={<Check className="h-4 w-4" />}
                  label="保存并检测连接"
                  onClick={onSaveToken}
                />
              )}
            </div>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
};
