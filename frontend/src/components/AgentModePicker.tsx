import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  SlidersHorizontal,
  Users,
  UserCheck,
} from 'lucide-react';
import type { AgentMode, AgentModels, AgentRole } from '../types';
import { AGENT_MODE_OPTIONS } from '../utils/agentBoardState';

export interface AgentModePickerProps {
  availableModes: AgentMode[];
  value: AgentMode;
  onChange: (mode: AgentMode) => void;
  disabled?: boolean;
  agentModels?: AgentModels;
  invalidRoles?: AgentRole[];
  onOpenRoleSettings?: () => void;
  placement?: 'up' | 'down';
}

export const AgentModePicker: React.FC<AgentModePickerProps> = ({
  availableModes,
  value,
  onChange,
  disabled = false,
  agentModels,
  invalidRoles = [],
  onOpenRoleSettings,
  placement = 'up',
}) => {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const modes = availableModes.filter(
    (m): m is AgentMode => m === 'subagents' || m === 'team'
  );

  const selectedMode: AgentMode = modes.includes(value) ? value : modes[0] || 'subagents';
  const selectedMeta = AGENT_MODE_OPTIONS[selectedMode];
  const overrideCount = agentModels
    ? Object.values(agentModels).filter((v) => typeof v === 'string' && v.trim().length > 0).length
    : 0;
  const hasInvalidRole = invalidRoles.length > 0;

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
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  const modesKey = modes.join(',');
  useEffect(() => {
    if (open) {
      const idx = Math.max(0, modes.indexOf(selectedMode));
      setActiveIndex(idx);
      requestAnimationFrame(() => {
        optionRefs.current[idx]?.focus();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, modesKey, selectedMode]);

  if (modes.length === 0) return null;

  const handleSelect = (mode: AgentMode) => {
    onChange(mode);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setOpen((prev) => !prev);
    }
  };

  const handleOptionKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = (idx + 1) % modes.length;
      setActiveIndex(next);
      optionRefs.current[next]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (idx - 1 + modes.length) % modes.length;
      setActiveIndex(next);
      optionRefs.current[next]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActiveIndex(0);
      optionRefs.current[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      const last = modes.length - 1;
      setActiveIndex(last);
      optionRefs.current[last]?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div className="agent-mode-picker" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`agent-mode-trigger ${selectedMode === 'team' ? 'is-team' : ''}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`协作模式：${selectedMeta.label}`}
        title={
          disabled
            ? '当前轮次运行中，模式已锁定'
            : hasInvalidRole
            ? '存在已失效的角色模型连接，展开菜单可前往修复'
            : `${selectedMeta.label}：${selectedMeta.description}`
        }
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        {selectedMode === 'team' ? (
          <Users className="icon" aria-hidden="true" />
        ) : (
          <UserCheck className="icon" aria-hidden="true" />
        )}
        <span>{selectedMeta.label}</span>
        {hasInvalidRole ? (
          <AlertTriangle className="h-3 w-3 text-[var(--warning)]" aria-hidden="true" />
        ) : overrideCount > 0 ? (
          <span className="agent-role-count" title={`已自定义 ${overrideCount} 个角色模型`}>
            {overrideCount}
          </span>
        ) : null}
        <ChevronDown className="agent-mode-caret" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="选择协作模式"
          className={`agent-mode-menu ${placement === 'down' ? 'placement-down' : 'placement-up'}`}
        >
          {modes.map((mode, idx) => {
            const meta = AGENT_MODE_OPTIONS[mode];
            const isSelected = mode === selectedMode;
            return (
              <button
                key={mode}
                ref={(el) => {
                  optionRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                aria-selected={isSelected}
                tabIndex={activeIndex === idx ? 0 : -1}
                className={`agent-mode-option ${isSelected ? 'selected' : ''}`}
                onClick={() => handleSelect(mode)}
                onKeyDown={(e) => handleOptionKeyDown(e, idx)}
              >
                <div className="agent-mode-option-head">
                  <span className="agent-mode-option-title">
                    {mode === 'team' ? (
                      <Users className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{meta.label}</span>
                    {mode === 'subagents' && (
                      <span className="agent-mode-default-tag">默认</span>
                    )}
                  </span>
                  {isSelected && <Check className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />}
                </div>
                <div className="agent-mode-option-desc">{meta.description}</div>
              </button>
            );
          })}

          {onOpenRoleSettings && (
            <div className="mt-1 border-t border-[var(--border)] pt-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenRoleSettings();
                }}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border-0 bg-transparent px-2.5 py-1.5 text-left text-[11.5px] text-[var(--text-2)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
              >
                <span className="flex items-center gap-1.5">
                  {hasInvalidRole ? (
                    <AlertTriangle className="h-3.5 w-3.5 text-[var(--warning)]" />
                  ) : (
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                  )}
                  <span>配置各角色模型…</span>
                </span>
                {overrideCount > 0 && (
                  <span className="mono text-[10.5px] text-[var(--accent-text)]">
                    已覆写 {overrideCount}
                  </span>
                )}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
