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
  Square,
} from 'lucide-react';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { Spinner } from '@astryxdesign/core/Spinner';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import {
  ArtifactItem,
  ModelConfigPublic,
  ParamRow,
  ToolProgressItem,
} from '../types';

/* ---------- Logo Mark ---------- */
export const LogoMark: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 24 24"
    className={className}
    width="15"
    height="15"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M4.6 6.9c3.5 1.3 4.9 3.4 6.9 4.8"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
    <path
      d="M4.6 17.1c3.5-1.3 4.9-3.4 6.9-4.8"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
    <path
      d="M12.1 12h7.3"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
    <circle cx="11.9" cy="12" r="1.05" fill="currentColor" />
    <circle cx="19.6" cy="12" r="0.85" fill="currentColor" opacity="0.85" />
  </svg>
);

/* ---------- PipelineStepper ---------- */
const STAGES = ['需求解析', '参数确认', 'CAD 绘图', 'COMSOL 仿真', '分析优化'];

export const PipelineStepper: React.FC<{
  activeStageIndex: number; // 0..4, 5 means all stages completed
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
                <StatusDot variant="accent" label={label} isPulsing />
              )
            ) : (
              <StatusDot variant="neutral" label={`${label} 待执行`} />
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
          <Button
            variant="ghost"
            size="sm"
            icon={<Sliders className="h-3.5 w-3.5" />}
            label="参数化建模"
            onClick={onOpenManualDesign}
            tooltip="使用结构化参数直接发起设计运行 (/design-runs)"
          />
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
              {modelConfigs.map((cfg) => {
                const models = Array.from(
                  new Set([cfg.model, ...(cfg.available_models || [])].filter(Boolean))
                );
                if (models.length <= 1) {
                  return (
                    <option key={cfg.id} value={`${cfg.id}::${cfg.model}`}>
                      {cfg.name} ({cfg.model})
                    </option>
                  );
                }
                return (
                  <optgroup key={cfg.id} label={`${cfg.name} (${models.length})`}>
                    {models.map((modelId) => (
                      <option key={`${cfg.id}::${modelId}`} value={`${cfg.id}::${modelId}`}>
                        {modelId}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
          </label>
        ) : onOpenModelSettings ? (
          <Button
            variant="ghost"
            size="sm"
            icon={<Cpu className="h-3.5 w-3.5" />}
            label="配置模型 API"
            onClick={onOpenModelSettings}
            tooltip="配置通用大模型 API 接入"
          />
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
        const isCancelled = item.state === 'cancelled';
        return (
          <Card key={item.id} padding={0} className="tool fade-in overflow-hidden">
            <div className="tool-head">
              <span className="tool-icon">
                {isSim ? <Waves className="icon icon-sm" /> : <Box className="icon icon-sm" />}
              </span>
              <div className="min-w-0">
                <div className="tool-title">{item.title}</div>
                <div className="tool-meta mono truncate">{item.meta}</div>
              </div>
              {isOk && (
                <Badge
                  variant="success"
                  icon={<CheckCircle2 className="h-3 w-3" />}
                  label={item.durationText || '已完成'}
                />
              )}
              {isRunning && (
                <span className="tool-status run">
                  <Spinner size="sm" />
                  <span>
                    {typeof item.progressPct === 'number'
                      ? `${item.progressPct}%`
                      : item.state === 'queued'
                      ? '排队中'
                      : '运行中'}
                  </span>
                </span>
              )}
              {isCancelled && (
                <Badge
                  variant="neutral"
                  icon={<Square className="h-2.5 w-2.5 fill-current" />}
                  label="已停止"
                />
              )}
              {isFail && (
                <Badge
                  variant="error"
                  icon={<AlertCircle className="h-3 w-3" />}
                  label={item.error || '失败'}
                />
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
          </Card>
        );
      })}
    </div>
  );
};

/* ---------- ParamTable ---------- */
export const ParamTableCard: React.FC<{
  title?: string;
  versionBadge?: string;
  status: 'awaiting' | 'confirmed' | 'rejected' | 'cancelled';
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
  const isStopped =
    status === 'cancelled' || (status === 'rejected' && Boolean(decidedText?.includes('停止')));

  return (
    <Card padding={0} elevation="low" className="card overflow-hidden">
      <div className="card-head">
        <Sliders className="icon" style={{ color: 'var(--text-2)' }} />
        <span className="card-title">{title}</span>
        {status === 'confirmed' && (
          <Badge
            variant="success"
            icon={<Check className="h-3 w-3" />}
            label={`已确认 · ${versionBadge}`}
          />
        )}
        {status === 'awaiting' && (
          <Badge variant="warning" label={`待确认 · ${versionBadge}`} />
        )}
        {isStopped ? (
          <Badge variant="neutral" label="已停止" />
        ) : (
          status === 'rejected' && <Badge variant="neutral" label="已拒绝" />
        )}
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
          <div className="flex items-center gap-2">
            {onReject && (
              <Button
                variant="ghost"
                size="sm"
                isDisabled={busy}
                label="拒绝"
                onClick={onReject}
              />
            )}
            {onEditParams && (
              <Button
                variant="secondary"
                size="sm"
                isDisabled={busy}
                label="修改参数"
                onClick={onEditParams}
              />
            )}
            {onApprove && (
              <Button
                variant="primary"
                size="sm"
                isLoading={busy}
                isDisabled={busy}
                label="确认并生成"
                onClick={onApprove}
              />
            )}
          </div>
        ) : (
          <span className="decided">
            {isStopped ? <Square className="icon icon-sm" /> : <Check className="icon icon-sm" />}
            {decidedText || '已确认'}
          </span>
        )}
      </div>
    </Card>
  );
};

/* ---------- FileRow ---------- */
export const FileRow: React.FC<{
  artifact: ArtifactItem & { desc?: string; extLabel?: string; category?: 'cad' | 'sim' | 'doc' };
  onDownload: (artifact: ArtifactItem) => void;
}> = ({ artifact, onDownload }) => {
  const rawExt = (artifact.name.split('.').pop() || 'FILE').toUpperCase();
  const ext = artifact.extLabel || rawExt.slice(0, 4);
  const category =
    artifact.category ||
    (rawExt === 'DXF' ||
    rawExt === 'DWG' ||
    rawExt === 'STEP' ||
    rawExt === 'STP' ||
    rawExt === 'FCSTD'
      ? 'cad'
      : rawExt === 'MPH' || rawExt === 'CSV' || rawExt === 'PNG'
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
      <div className="min-w-0">
        <div className="file-name truncate">{artifact.name}</div>
        <div className="file-meta">
          {artifact.desc || artifact.media_type}
          {sizeStr ? ` · ${sizeStr}` : ''}
        </div>
      </div>
      <Button
        variant="secondary"
        size="sm"
        icon={<Download className="h-3.5 w-3.5" />}
        label="下载"
        onClick={() => onDownload(artifact)}
      />
    </div>
  );
};