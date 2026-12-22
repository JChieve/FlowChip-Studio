import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const SUPERSCRIPT_MAP: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '(': '⁽',
  ')': '⁾',
};

const SUBSCRIPT_MAP: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
};

function toMappedScript(raw: string, map: Record<string, string>, fallbackPrefix: string): string {
  const chars = Array.from(raw);
  if (chars.every((c) => c in map)) {
    return chars.map((c) => map[c]).join('');
  }
  return `${fallbackPrefix}${raw}`;
}

function formatMathFragment(expr: string): string {
  let out = expr.trim();
  // Unwrap \mathrm{...}, \text{...}, \mathbf{...}, \operatorname{...} (nested safe for 2 passes)
  for (let i = 0; i < 2; i += 1) {
    out = out.replace(/\\(?:mathrm|text|textbf|textit|mathbf|operatorname|unit)\{([^{}]*)\}/g, '$1');
  }
  out = out
    .replace(/\\times/g, ' × ')
    .replace(/\\cdot/g, ' · ')
    .replace(/\\pm/g, ' ± ')
    .replace(/\\approx/g, ' ≈ ')
    .replace(/\\leq?/g, ' ≤ ')
    .replace(/\\geq?/g, ' ≥ ')
    .replace(/\\neq/g, ' ≠ ')
    .replace(/\\mu\b/g, 'μ')
    .replace(/\\Delta\b/g, 'Δ')
    .replace(/\\rho\b/g, 'ρ')
    .replace(/\\eta\b/g, 'η')
    .replace(/\\pi\b/g, 'π')
    .replace(/\\circ\b/g, '°')
    .replace(/\\[%]/g, '%')
    .replace(/\\[ ,;:!]/g, ' ')
    .replace(/\^\{([^{}]+)\}/g, (_, g: string) => toMappedScript(g.trim(), SUPERSCRIPT_MAP, '^'))
    .replace(/\^([+-]?\d)/g, (_, g: string) => toMappedScript(g, SUPERSCRIPT_MAP, '^'))
    .replace(/_\{([^{}]+)\}/g, (_, g: string) => toMappedScript(g.trim(), SUBSCRIPT_MAP, '_'))
    .replace(/_(\d)/g, (_, g: string) => toMappedScript(g, SUBSCRIPT_MAP, '_'))
    .replace(/[{}]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return out;
}

function normalizeLatexInMarkdown(input: string): string {
  if (!input || (!input.includes('\\') && !input.includes('$'))) return input;
  // Preserve fenced code blocks and inline code spans
  const parts = input.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part
        .replace(/\\\[([\s\S]*?)\\\]/g, (_, expr: string) => formatMathFragment(expr))
        .replace(/\\\(([\s\S]*?)\\\)/g, (_, expr: string) => formatMathFragment(expr))
        .replace(/\$\$([\s\S]*?)\$\$/g, (_, expr: string) => formatMathFragment(expr))
        .replace(/\$([^$\n]+?)\$/g, (_, expr: string) => formatMathFragment(expr))
        // Also catch stray raw LaTeX commands if delimiters were omitted
        .replace(/\\(?:times|cdot|mathrm\{[^{}]*\}|text\{[^{}]*\})/g, (m) => formatMathFragment(m));
    })
    .join('');
}

export interface MarkdownMessageProps {
  content: string;
  className?: string;
}

export const MarkdownMessage: React.FC<MarkdownMessageProps> = ({ content, className }) => {
  const normalized = normalizeLatexInMarkdown(content);
  return (
    <div className={className ? `md-body ${className}` : 'md-body'}>
      <ReactMarkdown
        remarkPlugins={[[remarkGfm, { singleTilde: false }]]}
        components={{
          a: ({ ...props }) => (
            <a {...props} target="_blank" rel="noopener noreferrer" />
          ),
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
};
