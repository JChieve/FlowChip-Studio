import React, { useState } from 'react';
import { Check, ChevronDown, ChevronRight, Code2, Copy } from 'lucide-react';
import type { Design } from '../types';

interface ScriptCodeInspectorProps {
  design: Design | null | undefined;
}

export const ScriptCodeInspector: React.FC<ScriptCodeInspectorProps> = ({ design }) => {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!design || design.chip_type !== 'script' || !design.geometry.script_code) {
    return null;
  }

  const code = design.geometry.script_code;
  const summary = design.geometry.script_summary;
  const lineCount = code.split('\n').length;

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface-2)]">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
        className="flex cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-[11.5px] transition-colors hover:bg-[var(--surface-hover)]"
      >
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--text-2)]">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-3)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-3)]" />
          )}
          <Code2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
          <span className="truncate">底层建模脚本</span>
          <span className="mono shrink-0 rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--text-3)]">
            Python · {lineCount} 行
          </span>
        </div>

        <button
          type="button"
          onClick={(e) => void handleCopy(e)}
          className="fc-btn fc-btn-ghost h-6 shrink-0 whitespace-nowrap px-2 text-[11px]"
          title="复制 Python 建模源码"
        >
          {copied ? <Check className="h-3 w-3 text-[var(--success)]" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>

      {expanded && (
        <div className="border-t border-[var(--border)] bg-[var(--surface)]">
          {summary && (
            <div className="border-b border-[var(--border)] px-3 py-1.5 text-[11px] leading-relaxed text-[var(--text-3)]">
              {summary}
            </div>
          )}
          <pre className="fc-scroll mono selectable m-0 max-h-[260px] overflow-auto px-3 py-2.5 text-[11px] leading-relaxed text-[var(--text)]">
            {code}
          </pre>
        </div>
      )}
    </div>
  );
};
