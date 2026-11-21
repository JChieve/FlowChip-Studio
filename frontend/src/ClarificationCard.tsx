import React, { useState } from 'react';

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

  return (
    <div
      style={{
        marginTop: 12,
        padding: 14,
        borderRadius: 10,
        border: '1px solid #d0d7de',
        background: '#f8fafc',
      }}
    >
      {questions.map((q) => (
        <div key={q.id} style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: '#1f2328' }}>
            {q.label}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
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
                  style={{
                    padding: '4px 10px',
                    fontSize: 12,
                    borderRadius: 6,
                    cursor: isLocked ? 'not-allowed' : 'pointer',
                    border: active ? '1px solid #2563eb' : '1px solid #cbd5e1',
                    background: active ? '#eff6ff' : '#ffffff',
                    color: active ? '#1d4ed8' : '#334155',
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  {opt}
                </button>
              );
            })}
            <input
              type="text"
              disabled={isLocked}
              value={custom[q.id] || ''}
              placeholder={q.unit ? `${q.placeholder || '自定义'} (${q.unit})` : q.placeholder || '自定义输入'}
              onChange={(e) => {
                const val = e.target.value;
                setCustom((prev) => ({ ...prev, [q.id]: val }));
                if (val.trim()) {
                  setSelected((prev) => ({ ...prev, [q.id]: '' }));
                }
              }}
              style={{
                width: 130,
                padding: '4px 8px',
                fontSize: 12,
                borderRadius: 6,
                border: '1px solid #cbd5e1',
                background: '#ffffff',
              }}
            />
          </div>
        </div>
      ))}

      <div style={{ marginTop: 8, marginBottom: 10 }}>
        <input
          type="text"
          disabled={isLocked}
          value={extraNote}
          placeholder="可选：补充其他自然语言要求（或直接在页面底部自由打字回复）"
          onChange={(e) => setExtraNote(e.target.value)}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: '6px 10px',
            fontSize: 12,
            borderRadius: 6,
            border: '1px solid #cbd5e1',
            background: '#ffffff',
          }}
        />
      </div>

      <button
        type="button"
        disabled={isLocked}
        onClick={handleConfirm}
        style={{
          padding: '6px 14px',
          fontSize: 13,
          fontWeight: 600,
          borderRadius: 6,
          border: 'none',
          background: isLocked ? '#94a3b8' : '#2563eb',
          color: '#ffffff',
          cursor: isLocked ? 'not-allowed' : 'pointer',
        }}
      >
        {submitted ? '已提交补充参数' : '确认补充参数'}
      </button>
    </div>
  );
};