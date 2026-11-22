import React, { useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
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
      const cleanText = text.replace(match[0], '').trim();
      return { cleanText, questions: parsed.questions };
    }
  } catch {
    // JSON 解析失败时降级显示原文本
  }
  return { cleanText: text, questions: null };
}

interface Props {
  questions: ClarificationItem[];
  disabled?: boolean;
  onSubmit: (formattedText: string) => void;
}

export const ClarificationCard: React.FC<Props> = ({ questions, disabled, onSubmit }) => {
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [extraNote, setExtraNote] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const handleConfirm = () => {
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
    if (parts.length === 0) return;
    setSubmitted(true);
    onSubmit(`补充参数：${parts.join('；')}`);
  };

  const isLocked = disabled || submitted;
  const hasAnySelection =
    questions.some((q) => Boolean((custom[q.id] || '').trim() || selected[q.id])) ||
    Boolean(extraNote.trim());

  return (
    <Card
      elevation="low"
      padding={4}
      className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)]"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text)]">
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>补充设计参数</span>
        </div>
        <Badge
          variant={submitted ? 'success' : 'info'}
          label={submitted ? '已提交' : `${questions.length} 项待确认`}
        />
      </div>

      <div className="space-y-3.5">
        {questions.map((q) => (
          <div key={q.id}>
            <div className="mb-1.5 text-[12.5px] font-medium text-[var(--text-2)]">
              {q.label}
            </div>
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
                    className={`inline-flex h-7 items-center rounded-lg border px-2.5 text-[12px] transition-all ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent-text)] shadow-xs'
                        : 'border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-2)] hover:border-[var(--text-3)] hover:text-[var(--text)]'
                    } ${isLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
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
                  q.unit ? `${q.placeholder || '自定义'} (${q.unit})` : q.placeholder || '自定义输入'
                }
                onChange={(e) => {
                  const val = e.target.value;
                  setCustom((prev) => ({ ...prev, [q.id]: val }));
                  if (val.trim()) {
                    setSelected((prev) => ({ ...prev, [q.id]: '' }));
                  }
                }}
                className="h-7 w-36 rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] px-2.5 text-[12px] text-[var(--text)] outline-none transition-colors placeholder:text-[var(--text-3)] focus:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
              />
            </div>
          </div>
        ))}
      </div>

      <div className="mt-3.5">
        <input
          type="text"
          disabled={isLocked}
          value={extraNote}
          placeholder="可选：补充其他自然语言要求（或直接在底部自由输入）"
          onChange={(e) => setExtraNote(e.target.value)}
          className="h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[12.5px] text-[var(--text)] outline-none transition-colors placeholder:text-[var(--text-3)] focus:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
        />
      </div>

      <div className="mt-3.5 flex items-center justify-end gap-2">
        <Button
          variant={submitted ? 'secondary' : 'primary'}
          size="sm"
          isDisabled={isLocked || !hasAnySelection}
          icon={submitted ? <Check className="h-3.5 w-3.5" /> : undefined}
          label={submitted ? '已提交补充参数' : '确认补充参数'}
          onClick={handleConfirm}
        />
      </div>
    </Card>
  );
};
