import React, { useEffect } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  WorkspaceToast,
  WorkspaceToastActionKind,
  WorkspaceToastSeverity,
} from '../state/toastTypes.ts';

interface WorkspaceToastContainerProps {
  toasts: WorkspaceToast[];
  onDismiss: (toastId: string) => void;
  onAction: (kind: WorkspaceToastActionKind, toast: WorkspaceToast) => void;
}

const SEVERITY_STYLES: Record<
  WorkspaceToastSeverity,
  { border: string; iconWrap: string; badge: string }
> = {
  info: {
    border: 'border-accent/40 bg-surface-card/95',
    iconWrap: 'text-accent',
    badge: 'bg-accent/15 text-accent',
  },
  success: {
    border: 'border-emerald-500/40 bg-surface-card/95',
    iconWrap: 'text-emerald-400',
    badge: 'bg-emerald-500/15 text-emerald-300',
  },
  warning: {
    border: 'border-amber-500/45 bg-surface-card/95',
    iconWrap: 'text-amber-400',
    badge: 'bg-amber-500/15 text-amber-300',
  },
  error: {
    border: 'border-red-500/45 bg-surface-card/95',
    iconWrap: 'text-red-400',
    badge: 'bg-red-500/15 text-red-300',
  },
};

function SeverityIcon({ severity }: { severity: WorkspaceToastSeverity }) {
  if (severity === 'success') return <CheckCircle2 className="w-4 h-4 shrink-0" />;
  if (severity === 'warning') return <AlertTriangle className="w-4 h-4 shrink-0" />;
  if (severity === 'error') return <AlertCircle className="w-4 h-4 shrink-0" />;
  return <Info className="w-4 h-4 shrink-0" />;
}

function ToastItem({
  toast,
  onDismiss,
  onAction,
}: {
  toast: WorkspaceToast;
  onDismiss: (toastId: string) => void;
  onAction: (kind: WorkspaceToastActionKind, toast: WorkspaceToast) => void;
}) {
  useEffect(() => {
    if (toast.autoDismissMs == null || toast.autoDismissMs <= 0) {
      return;
    }
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, toast.autoDismissMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [toast.id, toast.createdAt, toast.autoDismissMs, onDismiss]);

  const style = SEVERITY_STYLES[toast.severity];

  return (
    <div
      role={toast.severity === 'error' ? 'alert' : 'status'}
      data-toast-key={toast.dedupeKey}
      className={`pointer-events-auto w-80 max-w-[calc(100vw-2rem)] rounded-xl border ${style.border} backdrop-blur-md shadow-xl px-3.5 py-2.5 text-left transition-all`}
    >
      <div className="flex items-start gap-2.5">
        <div className={`mt-0.5 ${style.iconWrap}`}>
          <SeverityIcon severity={toast.severity} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-txt-primary truncate">
              {toast.title}
            </span>
            {toast.count > 1 && (
              <span
                className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full ${style.badge}`}
              >
                ×{toast.count}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[11px] leading-snug text-txt-secondary">
            {toast.message}
          </p>
          {toast.action && (
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                onClick={() => onAction(toast.action!.kind, toast)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-surface-hover hover:bg-border-def text-txt-primary border border-border-def transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                {toast.action.label}
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => onDismiss(toast.id)}
          className="text-txt-muted hover:text-txt-primary p-0.5 rounded transition-colors cursor-pointer shrink-0"
          aria-label="Dismiss notification"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

export const WorkspaceToastContainer: React.FC<WorkspaceToastContainerProps> = ({
  toasts,
  onDismiss,
  onAction,
}) => {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 pointer-events-none"
    >
      {toasts.map((toast) => (
        <ToastItem
          key={toast.id}
          toast={toast}
          onDismiss={onDismiss}
          onAction={onAction}
        />
      ))}
    </div>
  );
};
