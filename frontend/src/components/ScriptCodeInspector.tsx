import React, { useState } from 'react';
import { Check, Code2, Copy } from 'lucide-react';
import type { Design } from '../types';

interface ScriptCodeInspectorProps {
  design: Design | null | undefined;
}

export const ScriptCodeInspector: React.FC<ScriptCodeInspectorProps> = ({ design }) => {
  const [copied, setCopied] = useState(false);

  if (!design || design.chip_type !== 'script' || !design.geometry.script_code) {
    return null;
  }

  const code = design.geometry.script_code;
  const summary = design.geometry.script_summary;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      style={{
        border: '1px solid var(--border-base)',
        borderRadius: 10,
        background: 'var(--surface-2)',
        overflow: 'hidden',
        marginTop: 10,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 12px',
          borderBottom: '1px solid var(--border-base)',
          fontSize: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
          <Code2 className="h-3.5 w-3.5" />
          <span>MicrofluidicsKernel 参数化脚本</span>
          {summary && <span style={{ color: 'var(--text-3)', fontWeight: 400 }}>· {summary}</span>}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={handleCopy}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5 }}
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? '已复制' : '复制代码'}</span>
        </button>
      </div>
      <pre
        className="mono scroll"
        style={{
          margin: 0,
          padding: '10px 12px',
          fontSize: 11.5,
          lineHeight: 1.55,
          maxHeight: 280,
          overflow: 'auto',
          whiteSpace: 'pre',
        }}
      >
        {code}
      </pre>
    </div>
  );
};
