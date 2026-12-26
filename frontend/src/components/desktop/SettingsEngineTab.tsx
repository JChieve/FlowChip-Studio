import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { DEFAULT_LOCAL_AGENT_URL } from '../../api';
import type { Capabilities } from '../../types';
import { StorageCacheSection } from '../StorageCacheSection';

export interface SettingsEngineTabProps {
  isOpen: boolean;
  apiHealthy: boolean | null;
  localMode: boolean;
  capabilities: Capabilities | null;
  apiBaseUrl: string;
  authToken: string;
  onConnectServer: (url: string, token: string) => Promise<void>;
  onLogout: () => Promise<void>;
  onToast: (msg: string) => void;
}

export const SettingsEngineTab: React.FC<SettingsEngineTabProps> = ({
  isOpen,
  apiHealthy,
  localMode,
  capabilities,
  apiBaseUrl,
  authToken,
  onConnectServer,
  onLogout,
  onToast,
}) => {
  const [serverInput, setServerInput] = useState(apiBaseUrl || DEFAULT_LOCAL_AGENT_URL);
  const [tokenInput, setTokenInput] = useState(authToken);
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    setServerInput(apiBaseUrl || DEFAULT_LOCAL_AGENT_URL);
    setTokenInput(authToken);
  }, [apiBaseUrl, authToken, isOpen]);

  return (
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
        <div className="mb-2.5 text-[12.5px] font-semibold text-[var(--text)]">服务地址与凭证</div>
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
  );
};
