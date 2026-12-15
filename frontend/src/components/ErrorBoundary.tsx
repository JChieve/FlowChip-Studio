import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  title?: string;
  description?: string;
  actionLabel?: string;
  onFallbackAction?: () => void;
  resetKey?: string | number | null;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const msg = error instanceof Error ? error.message : String(error || '未知渲染错误');
    return { hasError: true, errorMessage: msg };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const {
      title = '视图渲染出现异常',
      description = '组件渲染或 WebGL 上下文发生意外错误，可尝试重试恢复。',
      actionLabel,
      onFallbackAction,
    } = this.props;

    return (
      <div
        role="alert"
        className="flex h-full min-h-[200px] w-full flex-col items-center justify-center gap-3 bg-[var(--bg)] p-6 text-center text-[var(--text)]"
      >
        <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]">
          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="text-[14px] font-semibold">{title}</div>
        <p className="m-0 max-w-[380px] text-[12px] leading-relaxed text-[var(--text-2)]">
          {description}
        </p>
        {this.state.errorMessage && (
          <pre className="mono m-0 max-w-[420px] overflow-x-auto rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[11px] text-[var(--text-3)]">
            {this.state.errorMessage}
          </pre>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={this.handleRetry}
            className="fc-btn fc-btn-primary"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>重试渲染</span>
          </button>
          {actionLabel && onFallbackAction && (
            <button
              type="button"
              onClick={() => {
                this.handleRetry();
                onFallbackAction();
              }}
              className="fc-btn fc-btn-secondary"
            >
              <span>{actionLabel}</span>
            </button>
          )}
        </div>
      </div>
    );
  }
}
