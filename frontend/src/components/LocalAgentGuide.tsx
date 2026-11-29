import React, { useState } from 'react';
import {
  Check,
  Copy,
  HardDrive,
  KeyRound,
  Layers,
  PenTool,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { DEFAULT_LOCAL_AGENT_URL, getApiBase } from '../api';

interface LocalAgentGuideProps {
  probing: boolean;
  onRetryConnect: (customUrl: string) => void;
  onGoCases: () => void;
  onGoCad: () => void;
}

const WIN_CMD = `git clone https://github.com/JChieve/FlowChip-Studio.git
cd FlowChip-Studio
.\\deploy\\start-local.bat`;

const UNIX_CMD = `git clone https://github.com/JChieve/FlowChip-Studio.git
cd FlowChip-Studio
bash deploy/start-local.sh`;

const PYINSTALLER_CMD = `powershell -ExecutionPolicy Bypass -File .\\deploy\\build-local-exe.ps1`;

export const LocalAgentGuide: React.FC<LocalAgentGuideProps> = ({
  probing,
  onRetryConnect,
  onGoCases,
  onGoCad,
}) => {
  const [osTab, setOsTab] = useState<'win' | 'unix' | 'exe'>('win');
  const [agentUrl, setAgentUrl] = useState<string>(() => getApiBase() || DEFAULT_LOCAL_AGENT_URL);
  const [copied, setCopied] = useState(false);

  const cmdText = osTab === 'win' ? WIN_CMD : osTab === 'unix' ? UNIX_CMD : PYINSTALLER_CMD;

  const handleCopy = () => {
    navigator.clipboard?.writeText(cmdText).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }).catch(() => {});
  };

  return (
    <div className="local-guide-wrap fade-in">
      <div className="local-guide-card">
        <div className="local-guide-pill">
          <HardDrive className="h-3.5 w-3.5" />
          <span>本地 Agent 模式 · 数据与 Key 100% 留在你的电脑</span>
        </div>

        <h1 className="local-guide-title">启动本地 FlowChip Agent</h1>
        <p className="local-guide-desc">
          当前站点为纯静态托管，未检测到运行中的本地后端。在你的电脑上一键启动本地 Agent
          后，所有项目记录、CAD 图纸、COMSOL 仿真与你自己的大模型 API Key
          均保存在本机，无需任何云端账号。
        </p>

        <div className="local-guide-highlights">
          <div className="local-guide-hl">
            <ShieldCheck className="h-4 w-4" />
            <span>仅监听本机 127.0.0.1，零公网暴露风险</span>
          </div>
          <div className="local-guide-hl">
            <KeyRound className="h-4 w-4" />
            <span>自带 API Key（OpenAI / Claude / Gemini / DeepSeek / 通义 / Ollama）</span>
          </div>
          <div className="local-guide-hl">
            <Terminal className="h-4 w-4" />
            <span>自动识别本机 COMSOL，免配远程中继</span>
          </div>
        </div>

        <div className="local-guide-cmd-box">
          <div className="local-guide-cmd-head">
            <div className="portal-seg-tabs">
              <button
                type="button"
                className={`portal-seg-tab ${osTab === 'win' ? 'active' : ''}`}
                onClick={() => setOsTab('win')}
              >
                Windows
              </button>
              <button
                type="button"
                className={`portal-seg-tab ${osTab === 'unix' ? 'active' : ''}`}
                onClick={() => setOsTab('unix')}
              >
                macOS / Linux
              </button>
              <button
                type="button"
                className={`portal-seg-tab ${osTab === 'exe' ? 'active' : ''}`}
                onClick={() => setOsTab('exe')}
              >
                PyInstaller 打包 .exe
              </button>
            </div>
            <button type="button" className="local-guide-copy" onClick={handleCopy}>
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? '已复制' : '复制命令'}</span>
            </button>
          </div>
          <pre className="local-guide-pre mono">{cmdText}</pre>
        </div>

        <div className="local-guide-connect">
          <label htmlFor="local-agent-url" className="local-guide-label">
            本地 Agent 地址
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
              className="portal-btn portal-btn-dark"
              disabled={probing}
              onClick={() => onRetryConnect(agentUrl)}
            >
              <RefreshCw className={`h-4 w-4 ${probing ? 'animate-spin' : ''}`} />
              <span>{probing ? '正在检测…' : '检测并连接'}</span>
            </button>
          </div>
        </div>

        <div className="local-guide-foot">
          <span>暂时不想启动本地后端？你也可以直接在浏览器中使用：</span>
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
