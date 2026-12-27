import React from 'react';
import { X } from 'lucide-react';
import { MarkdownContent } from '@v2/features/common/MarkdownContent';
import { useAppContext } from '@v2/shell/useAppContext';

export const WhatsNewModal: React.FC = () => {
  const { appVersion, releaseMetadata, acknowledgeWhatsNew } = useAppContext();

  const notes =
    releaseMetadata.pendingReleaseNotes || 'Performance improvements and bug fixes.';

  return (
    <div className="fixed top-8 inset-x-0 bottom-0 z-50 flex items-center justify-center p-4 backdrop-blur-xs">
      <div className="relative w-full max-w-lg rounded-2xl bg-surface-elevated border border-border-def p-6 shadow-2xl space-y-5 select-none">
        <div className="flex items-start justify-between border-b border-border-def/60 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-accent/20 text-accent border border-accent/30">
                UPDATE COMPLETED
              </span>
              <span className="text-xs font-mono text-txt-muted">v{appVersion}</span>
            </div>
            <h2 className="text-lg font-bold text-txt-primary mt-1.5">
              What&apos;s New in v{appVersion}
            </h2>
          </div>

          <button
            type="button"
            onClick={() => void acknowledgeWhatsNew()}
            className="text-txt-muted hover:text-txt-primary p-1 rounded-lg hover:bg-surface transition-colors cursor-pointer"
            title="Close"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
          <MarkdownContent markdown={notes} />
        </div>

        <div className="flex items-center justify-end pt-3 border-t border-border-def/60">
          <button
            type="button"
            onClick={() => void acknowledgeWhatsNew()}
            className="px-5 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold cursor-pointer transition-all shadow-md"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
