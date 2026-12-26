import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Cpu, Settings2 } from 'lucide-react';
import { parseModelSelection } from '../../utils/modelSelection';
import type { ModelConfigPublic } from '../../types';

export interface ModelPickerProps {
  modelConfigs: ModelConfigPublic[];
  value: string | null;
  onChange: (value: string | null) => void;
  disabled?: boolean;
  onOpenModelSettings: () => void;
}

interface ModelGroup {
  configId: string;
  configName: string;
  isDefault: boolean;
  models: string[];
}

export const ModelPicker: React.FC<ModelPickerProps> = ({
  modelConfigs,
  value,
  onChange,
  disabled = false,
  onOpenModelSettings,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const defaultConfig = useMemo(
    () => modelConfigs.find((c) => c.is_default) || modelConfigs[0] || null,
    [modelConfigs]
  );

  const groups = useMemo<ModelGroup[]>(() => {
    return modelConfigs.map((cfg) => ({
      configId: cfg.id,
      configName: cfg.name,
      isDefault: cfg.is_default,
      models: Array.from(new Set([cfg.model, ...(cfg.available_models || [])].filter(Boolean))),
    }));
  }, [modelConfigs]);

  const activeLabel = useMemo(() => {
    const fallbackLabel =
      defaultConfig?.model ||
      defaultConfig?.available_models?.[0] ||
      defaultConfig?.name ||
      '未配置模型';
    if (!value) {
      return fallbackLabel;
    }
    const { configId, modelOverride } = parseModelSelection(value);
    if (modelOverride) {
      return modelOverride;
    }
    const cfg = modelConfigs.find((c) => c.id === configId);
    return cfg ? cfg.model || cfg.available_models?.[0] || cfg.name : fallbackLabel;
  }, [value, defaultConfig, modelConfigs]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  if (modelConfigs.length === 0) {
    return (
      <button
        type="button"
        onClick={onOpenModelSettings}
        className="agent-role-config-btn has-warning"
        title="尚未配置模型 API，点击前往设置"
      >
        <Cpu className="icon" aria-hidden="true" />
        <span>配置模型</span>
      </button>
    );
  }

  return (
    <div className="agent-mode-picker" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`当前模型：${activeLabel}`}
        title={disabled ? '当前轮次运行中，模型已锁定' : `当前模型：${activeLabel}`}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        className="agent-mode-trigger"
      >
        <Cpu className="icon" aria-hidden="true" />
        <span className="mono max-w-[160px] truncate">{activeLabel}</span>
        <ChevronDown className="agent-mode-caret" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="选择本轮模型"
          className="agent-mode-menu placement-up"
          style={{ width: 268 }}
        >
          <div className="fc-scroll flex max-h-[260px] flex-col gap-1">
            {/* Follow Default Option */}
            <button
              type="button"
              role="option"
              aria-selected={!value}
              onClick={() => {
                onChange(null);
                setOpen(false);
                triggerRef.current?.focus();
              }}
              className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-[12px] transition-colors ${
                !value
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                  : 'border-transparent bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
              }`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="font-medium">默认</span>
                <span className="mono truncate text-[11px] text-[var(--text-3)]">
                  ({defaultConfig?.model || defaultConfig?.available_models?.[0] || defaultConfig?.name || '自动'})
                </span>
              </span>
              {!value && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
            </button>

            <div className="my-0.5 h-[1px] bg-[var(--border)]" />

            {/* Grouped Model Options */}
            {groups.map((grp) => (
              <div key={grp.configId} className="flex flex-col gap-0.5">
                <div className="flex items-center justify-between px-2 pt-1 pb-0.5 text-[10.5px] font-semibold text-[var(--text-3)]">
                  <span className="truncate">{grp.configName}</span>
                  <span className="mono">{grp.models.length}</span>
                </div>
                {grp.models.map((modelId) => {
                  const optVal = `${grp.configId}::${modelId}`;
                  const parsedVal = value ? parseModelSelection(value) : null;
                  const cfgPrimary = modelConfigs.find((c) => c.id === grp.configId)?.model;
                  const selected =
                    value === optVal ||
                    Boolean(
                      parsedVal &&
                        parsedVal.configId === grp.configId &&
                        !parsedVal.modelOverride &&
                        modelId === cfgPrimary
                    );
                  return (
                    <button
                      key={optVal}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onChange(optVal);
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-[12px] transition-colors ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                          : 'border-transparent bg-transparent text-[var(--text)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <span className="mono truncate">{modelId}</span>
                      {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          <div className="mt-1 border-t border-[var(--border)] pt-1">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenModelSettings();
              }}
              className="flex w-full cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-2.5 py-1.5 text-left text-[11.5px] text-[var(--text-2)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>管理模型连接…</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
