import React, { useState } from 'react';
import { Check, Sparkles } from 'lucide-react';

export interface ClarificationItem {
  id: string;
  label: string;
  options?: string[];
  unit?: string;
  placeholder?: string;
}

export function parseClarification(text: string): {
  cleanText: string;
  questions: ClarificationItem[] | null;
} {
  const match = text.match(/```flowchip-options\s*([\s\S]*?)```/);
  if (!match) return { cleanText: text, questions: null };
  try {
    const parsed = JSON.parse(match[1]);
    if (Array.isArray(parsed?.questions) && parsed.questions.length > 0) {
      const validQuestions: ClarificationItem[] = parsed.questions
        .filter(
          (q: unknown): q is Record<string, unknown> =>
            Boolean(q) &&
            typeof q === 'object' &&
            !Array.isArray(q) &&
            typeof (q as Record<string, unknown>).id === 'string' &&
            typeof (q as Record<string, unknown>).label === 'string' &&
            Boolean((q as Record<string, unknown>).id) &&
            Boolean((q as Record<string, unknown>).label)
        )
        .map((q: Record<string, unknown>) => ({
          id: q.id as string,
          label: q.label as string,
          options: Array.isArray(q.options)
            ? q.options.filter((opt): opt is string => typeof opt === 'string')
            : undefined,
          unit: typeof q.unit === 'string' ? q.unit : undefined,
          placeholder: typeof q.placeholder === 'string' ? q.placeholder : undefined,
        }));
      if (validQuestions.length > 0) {
        const cleanText = text.replace(match[0], '').trim();
        return { cleanText, questions: validQuestions };
      }
    }
    return { cleanText: text.replace(match[0], '').trim(), questions: null };
  } catch {
    // fallback to plain text
  }
  return { cleanText: text.replace(match[0], '').trim(), questions: null };
}

interface Props {
  questions: ClarificationItem[];
  disabled?: boolean;
  onSubmit: (formattedText: string) => Promise<boolean | void> | boolean | void;
}

export const ClarificationCard: React.FC<Props> = ({ questions, disabled, onSubmit }) => {
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [extraNote, setExtraNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const handleConfirm = async () => {
    const parts: string[] = [];
    for (const q of questions) {
      const customVal = (custom[q.id] || '').trim();
      const chosen = customVal
        ? q.unit && !customVal.includes(q.unit)
          ? `${customVal} ${q.unit}`
          : customVal
        : selected[q.id];
      if (chosen) {
        parts.push(`${q.label}：${chosen}`);
      }
    }
    if (extraNote.trim()) {
      parts.push(`其他说明：${extraNote.trim()}`);
    }
    if (parts.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      const res = await onSubmit(`补充参数：${parts.join('；')}`);
      if (res !== false) {
        setSubmitted(true);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const isLocked = Boolean(disabled || submitting || submitted);
  const hasAnySelection =
    questions.some((q) => Boolean((custom[q.id] || '').trim() || selected[q.id])) ||
    Boolean(extraNote.trim());

  return (
    <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-3">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text)]">
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent-text)]" />
          <span>补充设计参数</span>
        </div>
        <span
          className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
          style={{
            color: submitted ? 'var(--success)' : 'var(--accent-text)',
            background: submitted ? 'var(--success-soft)' : 'var(--accent-soft)',
          }}
        >
          {submitted ? '已提交' : `${questions.length} 项待确认`}
        </span>
      </div>

      <div className="space-y-2.5">
        {questions.map((q) => (
          <div key={q.id}>
            <div className="mb-1 text-[12px] font-medium text-[var(--text-2)]">{q.label}</div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(q.options || []).map((opt) => {
                const active = selected[q.id] === opt && !(custom[q.id] || '').trim();
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={isLocked}
                    onClick={() => {
                      setSelected((prev) => ({ ...prev, [q.id]: opt }));
                      setCustom((prev) => ({ ...prev, [q.id]: '' }));
                    }}
                    className={`inline-flex min-h-[26px] max-w-full items-center rounded-md border px-2 py-1 text-left text-[11.5px] leading-snug whitespace-normal break-words transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent-text)]'
                        : 'border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-2)] hover:text-[var(--text)]'
                    } ${isLocked ? 'cursor-not-allowed opacity-55' : 'cursor-pointer'}`}
                  >
                    {opt}
                  </button>
                );
              })}
              <input
                type="text"
                disabled={isLocked}
                value={custom[q.id] || ''}
                placeholder={
                  q.unit ? `${q.placeholder || '自定义'} (${q.unit})` : q.placeholder || '自定义'
                }
                onChange={(e) => {
                  const val = e.target.value;
                  setCustom((prev) => ({ ...prev, [q.id]: val }));
                  if (val.trim()) setSelected((prev) => ({ ...prev, [q.id]: '' }));
                }}
                className="fc-input h-6 w-32 px-2 text-[11.5px]"
              />
            </div>
          </div>
        ))}
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <input
          type="text"
          disabled={isLocked}
          value={extraNote}
          placeholder="可选：补充其他要求"
          onChange={(e) => setExtraNote(e.target.value)}
          className="fc-input flex-1 text-[12px]"
        />
        <button
          type="button"
          disabled={isLocked || !hasAnySelection}
          onClick={() => void handleConfirm()}
          className={`fc-btn ${submitted ? 'fc-btn-secondary' : 'fc-btn-primary'}`}
        >
          {submitted && <Check className="h-3.5 w-3.5" />}
          <span>{submitted ? '已提交' : submitting ? '提交中…' : '确认补充'}</span>
        </button>
      </div>
    </div>
  );
};
