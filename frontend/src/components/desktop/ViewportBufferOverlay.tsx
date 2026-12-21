import React, { useEffect, useState } from 'react';
import { Check, Layers, Loader2, Waves } from 'lucide-react';
import type { ViewportBufferState } from '../../utils/viewportBuffer';

export interface ViewportBufferOverlayProps {
  buffer: ViewportBufferState;
}

function formatElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const ViewportBufferOverlay: React.FC<ViewportBufferOverlayProps> = ({ buffer }) => {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const parsedStart = buffer.startedAt ? Date.parse(buffer.startedAt) : NaN;
    const originMs = Number.isFinite(parsedStart) ? parsedStart : Date.now();

    const sync = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - originMs) / 1000)));
    };
    sync();
    const timer = window.setInterval(sync, 1000);
    return () => window.clearInterval(timer);
  }, [buffer.kind, buffer.startedAt]);

  const Icon = buffer.kind === 'cad' ? Layers : Waves;

  return (
    <div
      className="fc-buffer-overlay absolute inset-0 z-20 flex items-center justify-center p-5"
      role="status"
      aria-live="polite"
      aria-label={buffer.title}
    >
      <div className="fc-buffer-card flex w-full max-w-[380px] flex-col items-center gap-4 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)]/95 px-6 py-6 text-center shadow-[var(--shadow-lg)]">
        {/* Animated engineering emblem */}
        <div className="relative flex h-14 w-14 items-center justify-center">
          <span className="fc-buffer-ring absolute inset-0 rounded-2xl border border-[var(--accent)]/40" />
          <div className="relative flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] text-[var(--accent-text)]">
            <Icon className="h-5 w-5" />
          </div>
        </div>

        {/* Badge + elapsed clock */}
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent-text)]">
            <Loader2 className="fc-spin h-3 w-3" />
            <span>{buffer.badge}</span>
          </span>
          <span className="mono rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[10.5px] text-[var(--text-3)]">
            {formatElapsed(elapsedSec)}
          </span>
        </div>

        {/* Title + live detail */}
        <div className="space-y-1.5">
          <h3 className="m-0 text-[14px] font-semibold tracking-tight text-[var(--text)]">
            {buffer.title}
          </h3>
          <p className="m-0 text-[12px] leading-relaxed text-[var(--text-2)]">
            {buffer.detail}
          </p>
        </div>

        {/* Indeterminate shimmer bar */}
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
          <div className="fc-buffer-bar h-full w-2/5 rounded-full bg-[var(--accent)]" />
        </div>

        {/* Step checklist */}
        {buffer.steps.length > 0 && (
          <div className="flex w-full flex-col gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)]/80 p-2.5 text-left">
            {buffer.steps.map((step) => {
              const isDone = step.status === 'done';
              const isActive = step.status === 'active';
              return (
                <div
                  key={step.id}
                  className="flex items-center justify-between gap-2 px-1 py-0.5 text-[11.5px]"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                        isDone
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : isActive
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'bg-[var(--surface-2)] text-[var(--text-3)]'
                      }`}
                    >
                      {isDone ? (
                        <Check className="h-2.5 w-2.5" />
                      ) : isActive ? (
                        <Loader2 className="fc-spin h-2.5 w-2.5" />
                      ) : (
                        <span className="h-1.5 w-1.5 rounded-full bg-current opacity-50" />
                      )}
                    </span>
                    <span
                      className={
                        isDone
                          ? 'text-[var(--text-2)]'
                          : isActive
                            ? 'font-medium text-[var(--text)]'
                            : 'text-[var(--text-3)]'
                      }
                    >
                      {step.label}
                    </span>
                  </div>
                  <span
                    className={`text-[10.5px] ${
                      isDone
                        ? 'text-[var(--success)]'
                        : isActive
                          ? 'text-[var(--accent-text)]'
                          : 'text-[var(--text-3)]'
                    }`}
                  >
                    {isDone ? '已完成' : isActive ? '进行中' : '等待中'}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
