import React, { useState } from 'react';
import {
  Download,
  ExternalLink,
  HardDrive,
  KeyRound,
  Layers,
  PenTool,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  DEFAULT_LOCAL_AGENT_URL,
  LOCAL_EXE_DOWNLOAD_URL,
  LOCAL_EXE_RELEASES_URL,
  getApiBase,
} from '../api';

interface LocalAgentGuideProps {
  probing: boolean;
  onRetryConnect: (customUrl: string) => void;
  onGoCases: () => void;
  onGoCad: () => void;
}

export const LocalAgentGuide: React.FC<LocalAgentGuideProps> = ({
  probing,
  onRetryConnect,
  onGoCases,
  onGoCad,
}) => {
  const [agentUrl, setAgentUrl] = useState<string>(() => getApiBase() || DEFAULT_LOCAL_AGENT_URL);

  return (
    <div className="local-guide-wrap fade-in">
      <div className="local-guide-card">
        <div className="local-guide-pill">
          <HardDrive className="h-3.5 w-3.5" />
          <span>本地 Agent 模式 · 免装 Python · 数据与 Key 100% 留在你的电脑</span>
        </div>

        <h1 className="local-guide-title">一键启动本地 FlowChip Agent</h1>
        <p className="local-guide-desc">
          下载并双击 <code className="mono">FlowChipStudio.exe</code>，即可在你自己的电脑上启动完整 AI
          微流控设计与仿真服务。无需配置 Python 环境，也无需云端账号，网页会自动检测并连入工作台。
        </p>

        {/* Primary Download CTA */}
        <div className="local-guide-download-box">
          <div className="local-guide-download-actions">
            <a
              href={LOCAL_EXE_DOWNLOAD_URL}
              target="_blank"
              rel="noreferrer"
              className="portal-btn portal-btn-dark"
            >
              <Download className="h-4 w-4" />
              <span>下载 FlowChipStudio.exe（Windows 免安装）</span>
            </a>
            <a
              href={LOCAL_EXE_RELEASES_URL}
              target="_blank"
              rel="noreferrer"
              className="portal-btn portal-btn-outline"
            >
              <ExternalLink className="h-4 w-4" />
              <span>查看全部发布版本</span>
            </a>
          </div>
          <div className="local-guide-autodetect">
            <span className="dot dot-pulse" style={{ color: '#2563eb' }} />
            <span>正在自动监听本机 <code className="mono">{agentUrl}</code>，双击 exe 启动后本页将自动进入工作台…</span>
          </div>
        </div>

        {/* 3-Step Guide */}
        <div className="local-guide-steps">
          <div className="local-guide-step">
            <span className="local-guide-step-num">1</span>
            <div>
              <strong>下载独立客户端</strong>
              <p>点击上方按钮下载单文件 <code className="mono">FlowChipStudio.exe</code>（由 PyInstaller 打包，内置全部运行环境）。</p>
            </div>
          </div>
          <div className="local-guide-step">
            <span className="local-guide-step-num">2</span>
            <div>
              <strong>双击一键启动本地服务</strong>
              <p>程序自动在 <code className="mono">127.0.0.1:18765</code> 启动后端引擎，并自动检测本机 COMSOL。</p>
            </div>
          </div>
          <div className="local-guide-step">
            <span className="local-guide-step-num">3</span>
            <div>
              <strong>填入你自己的 API Key 开始设计</strong>
              <p>连入工作台后，在「设置 → 模型与 API」填写你的 OpenAI / DeepSeek / Claude / 通义 / Ollama Key 即可对话建模。</p>
            </div>
          </div>
        </div>

        <div className="local-guide-highlights">
          <div className="local-guide-hl">
            <ShieldCheck className="h-4 w-4" />
            <span>仅监听本机 127.0.0.1，零公网暴露风险，所有项目保存在 ~/.flowchip-studio</span>
          </div>
          <div className="local-guide-hl">
            <KeyRound className="h-4 w-4" />
            <span>API Key 本地 Fernet 加密存储，不上传任何第三方服务器</span>
          </div>
          <div className="local-guide-hl">
            <Sparkles className="h-4 w-4" />
            <span>自带本机 CAD 几何引擎与 2D/3D 预览，安装 COMSOL 后自动直连仿真</span>
          </div>
        </div>

        <div className="local-guide-connect">
          <label htmlFor="local-agent-url" className="local-guide-label">
            本地 Agent 地址（如修改了默认端口可在此指定）
          </label>
          <div className="local-guide-connect-row">
            <input
              id="local-agent-url"
              type="text"
              className="local-guide-input mono"
              value={agentUrl}
              onChange={(e) => setAgentUrl(e.target.value)}
              placeholder={DEFAULT_LOCAL_AGENT_URL}
            />
            <button
              type="button"
              className="portal-btn portal-btn-outline"
              disabled={probing}
              onClick={() => onRetryConnect(agentUrl)}
            >
              <RefreshCw className={`h-4 w-4 ${probing ? 'animate-spin' : ''}`} />
              <span>{probing ? '正在检测…' : '立即检测'}</span>
            </button>
          </div>
        </div>

        <div className="local-guide-foot">
          <span>暂不下载客户端？以下功能可在浏览器直接使用：</span>
          <div className="local-guide-foot-btns">
            <button type="button" className="portal-btn portal-btn-outline portal-btn-sm" onClick={onGoCad}>
              <PenTool className="h-3.5 w-3.5" />
              <span>浏览器 CAD 生成</span>
            </button>
            <button type="button" className="portal-btn portal-btn-outline portal-btn-sm" onClick={onGoCases}>
              <Layers className="h-3.5 w-3.5" />
              <span>浏览复杂案例库</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
