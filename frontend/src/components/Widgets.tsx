import React, { useRef, useEffect } from 'react';
import {
  Check,
  CheckCircle2,
  ArrowUp,
  Box,
  Waves,
  Sliders,
  ShieldCheck,
  AlertCircle,
  Download,
  Cpu,
} from 'lucide-react';
import {
  ArtifactItem,
  ModelConfigPublic,
  ParamRow,
  ToolProgressItem,
} from '../types';

/* ---------- Logo Mark ---------- */
export const LogoMark: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} width="15" height="15">
    <path
      d="M3 10h7V3h4v7h7v4h-7v7h-4v-7H3z"
      fill="currentColor"
      stroke="none"
    />
  </svg>
);

/* ---------- PipelineStepper ---------- */
const STAGES = ['需求解析', '参数确认', 'CAD 绘图', 'COMSOL 仿真', '分析优化'];

export const PipelineStepper: React.FC<{
  activeStageIndex: number; // 0..4
  hasError?: boolean;
}> = ({ activeStageIndex, hasError = false }) => {
  return (
    <div className="pipeline" role="status" aria-label="设计流程进度">
      {STAGES.map((label, idx) => {
        const isDone = idx < activeStageIndex;
        const isActive = idx === activeStageIndex;
        const cls = isDone
          ? 'stage done'
          : isActive
          ? hasError
            ? 'stage error'
            : 'stage active'
          : 'stage';
        return (
          <div key={label} className={cls}>
            {isDone ? (
              <Check className="icon" />
            ) : isActive ? (
              hasError ? (
                <AlertCircle className="icon" />
              ) : (
                <span className="dot dot-pulse"></span>
              )
            ) : (
              <span className="dot" style={{ opacity: 0.4 }}></span>
            )}
            <span>{label}</span>
          </div>
        );
      })}
    </div>
  );
};

/* ---------- Composer ---------- */
export const Composer: React.FC<{
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  placeholder?: string;
  rows?: number;
  disabled?: boolean;
  onOpenManualDesign?: () => void;
  modelConfigs?: ModelConfigPublic[];
  selectedModelConfigId?: string | null;
  onSelectModelConfig?: (id: string | null) => void;
  onOpenModelSettings?: () => void;
  autoFocus?: boolean;
}> = ({
  value,
  onChange,
  onSend,
  placeholder = '继续描述修改需求，或输入 @ 引用参数…',
  rows = 1,
  disabled = false,
  onOpenManualDesign,
  modelConfigs = [],
  selectedModelConfigId = null,
  onSelectModelConfig,
  onOpenModelSettings,
  autoFocus = false,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 240) + 'px';
  }, [value]);

  useEffect(() => {
    if (autoFocus) {
      textareaRef.current?.focus();
    }
  }, [autoFocus]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (value.trim() && !disabled) {
        onSend();
      }
    }
  };

  return (
    <div className="composer">
      <textarea
        ref={textareaRef}
        rows={rows}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
      />
      <div className="composer-bar">
        {onOpenManualDesign && (
          <button
            type="button"
            className="chip"
            onClick={onOpenManualDesign}
            title="使用结构化参数直接发起设计运行 (/design-runs)"
          >
            <Sliders className="icon" />
            参数化建模
          </button>
        )}
        {modelConfigs.length > 0 && onSelectModelConfig ? (
          <label className="chip composer-model-select" title="选择本次对话使用的 LLM 模型">
            <Cpu className="icon" />
            <select
              value={selectedModelConfigId || ''}
              onChange={(e) => onSelectModelConfig(e.target.value || null)}
            >
              <option value="">
                默认 ({modelConfigs.find((c) => c.is_default)?.model || modelConfigs[0].model})
              </option>
              {modelConfigs.map((cfg) => (
                <option key={cfg.id} value={cfg.id}>
                  {cfg.name} ({cfg.model})
                </option>
              ))}
            </select>
          </label>
        ) : onOpenModelSettings ? (
          <button
            type="button"
            className="chip"
            onClick={onOpenModelSettings}
            title="配置通用大模型 API 接入"
          >
            <Cpu className="icon" />
            配置模型 API
          </button>
        ) : null}
        <button
          type="button"
          className="send"
          disabled={!value.trim() || disabled}
          onClick={onSend}
          title="发送 (Enter)"
        >
          <ArrowUp className="icon" />
        </button>
      </div>
    </div>
  );
};

/* ---------- ToolCall ---------- */
export const ToolCallList: React.FC<{ items: ToolProgressItem[] }> = ({ items }) => {
  if (!items.length) return null;
  return (
    <div className="tool-list">
      {items.map((item) => {
        const isSim = item.tool === 'submit_simulation' || item.title.includes('COMSOL');
        const isRunning = item.state === 'running' || item.state === 'queued';
        const isOk = item.state === 'completed';
        const isFail = item.state === 'failed';
        return (
          <div key={item.id} className="tool fade-in">
            <div className="tool-head">
              <span className="tool-icon">
                {isSim ? <Waves className="icon icon-sm" /> : <Box className="icon icon-sm" />}
              </span>
              <div>
                <div className="tool-title">{item.title}</div>
                <div className="tool-meta mono">{item.meta}</div>
              </div>
              {isOk && (
                <span className="tool-status ok">
                  <CheckCircle2 className="icon icon-sm" />
                  {item.durationText || '已完成'}
                </span>
              )}
              {isRunning && (
                <span className="tool-status run">
                  <span className="spinner"></span>
                  <span>
                    {typeof item.progressPct === 'number'
                      ? `${item.progressPct}%`
                      : item.state === 'queued'
                      ? '排队中'
                      : '运行中'}
                  </span>
                </span>
              )}
              {isFail && (
                <span className="tool-status fail">
                  <AlertCircle className="icon icon-sm" />
                  {item.error || '失败'}
                </span>
              )}
            </div>
            {isRunning && (
              <div className="tool-progress">
                <i
                  className={typeof item.progressPct === 'number' ? '' : 'indeterminate'}
                  style={
                    typeof item.progressPct === 'number' ? { width: `${item.progressPct}%` } : undefined
                  }
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

/* ---------- ParamTable ---------- */
export const ParamTableCard: React.FC<{
  title?: string;
  versionBadge?: string;
  status: 'awaiting' | 'confirmed' | 'rejected';
  rows: ParamRow[];
  decidedText?: string;
  onApprove?: () => void;
  onReject?: () => void;
  onEditParams?: () => void;
  busy?: boolean;
}> = ({
  title = '结构参数表',
  versionBadge = 'v1',
  status,
  rows,
  decidedText,
  onApprove,
  onReject,
  onEditParams,
  busy = false,
}) => {
  return (
    <div className="card">
      <div className="card-head">
        <Sliders className="icon" style={{ color: 'var(--text-2)' }} />
        <span className="card-title">{title}</span>
        {status === 'confirmed' && (
          <span className="badge badge-success">
            <Check className="icon icon-sm" />
            已确认 · {versionBadge}
          </span>
        )}
        {status === 'awaiting' && (
          <span className="badge badge-warning">待确认 · {versionBadge}</span>
        )}
        {status === 'rejected' && <span className="badge">已拒绝</span>}
      </div>
      <table className="ptable">
        <tbody>
          {rows.map((row, idx) => (
            <tr key={idx} className={row.isMissingOrDefault ? 'missing' : ''}>
              <td>{row.label}</td>
              <td className="val">{row.value}</td>
              <td className="src">
                <span className={`src-tag ${row.isAi ? 'ai' : ''}`}>{row.source}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="card-foot">
        <span className="hint">
          <ShieldCheck className="icon icon-sm" />
          参数与 CAD / COMSOL 单位一致性已校验
        </span>
        {status === 'awaiting' ? (
          <>
            {onReject && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={onReject}
              >
                拒绝
              </button>
            )}
            {onEditParams && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={onEditParams}
              >
                修改参数
              </button>
            )}
            {onApprove && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={onApprove}
              >
                确认并生成
              </button>
            )}
          </>
        ) : (
          <span className="decided">
            <Check className="icon icon-sm" />
            {decidedText || '已确认'}
          </span>
        )}
      </div>
    </div>
  );
};

/* ---------- FileRow ---------- */
export const FileRow: React.FC<{
  artifact: ArtifactItem & { desc?: string; extLabel?: string; category?: 'cad' | 'sim' | 'doc' };
  onDownload: (artifact: ArtifactItem) => void;
}> = ({ artifact, onDownload }) => {
  const ext =
    artifact.extLabel ||
    (artifact.name.split('.').pop() || 'FILE').toUpperCase().slice(0, 4);
  const category =
    artifact.category ||
    (ext === 'DXF' || ext === 'DWG' || ext === 'STEP'
      ? 'cad'
      : ext === 'MPH' || ext === 'CSV' || ext === 'PNG'
      ? 'sim'
      : 'doc');
  const sizeStr = artifact.size
    ? artifact.size > 1024 * 1024
      ? `${(artifact.size / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(artifact.size / 1024))} KB`
    : '';

  return (
    <div className="file">
      <span className={`file-ext ${category}`}>{ext}</span>
      <div>
        <div className="file-name">{artifact.name}</div>
        <div className="file-meta">
          {artifact.desc || artifact.media_type}
          {sizeStr ? ` · ${sizeStr}` : ''}
        </div>
      </div>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        onClick={() => onDownload(artifact)}
      >
        <Download className="icon icon-sm" />
        下载
      </button>
    </div>
  );
};
