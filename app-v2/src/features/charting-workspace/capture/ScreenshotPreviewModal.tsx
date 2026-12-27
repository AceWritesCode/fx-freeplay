import React, { useEffect, useState } from 'react';
import { Camera, Check, Copy, Download, Maximize2, X } from 'lucide-react';
import {
  copyBlobToClipboard,
  type ScreenshotEngineResult,
} from './engine/screenshotEngine';

interface ScreenshotPreviewModalProps {
  result: ScreenshotEngineResult | null;
  symbol?: string | null;
  timeframe?: string | null;
  onDownload: () => Promise<boolean>;
  onClose: () => void;
}

export const ScreenshotPreviewModal: React.FC<ScreenshotPreviewModalProps> = ({
  result,
  symbol,
  timeframe,
  onDownload,
  onClose,
}) => {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    if (!result) return;
    setCopied(false);
    setSaved(false);
    setIsSaving(false);
    setIsFullscreen(false);
  }, [result]);

  useEffect(() => {
    if (!result) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (isFullscreen) {
          setIsFullscreen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [result, isFullscreen, onClose]);

  if (!result) return null;

  const handleCopy = async () => {
    const res = await copyBlobToClipboard(result.blob, result.canvas);
    if (res.copied) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleDownload = async () => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      const ok = await onDownload();
      if (ok) {
        setSaved(true);
        setTimeout(() => setSaved(false), 2500);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const targetLabel = symbol
    ? `${symbol}${timeframe ? ` • ${timeframe.toUpperCase()}` : ''}`
    : 'Entire Workspace';

  return (
    <>
      <div
        className="fixed top-8 inset-x-0 bottom-0 z-50 flex items-center justify-center backdrop-blur-xs p-4 sm:p-6 select-none"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Screenshot Preview"
          className="bg-modal-bg border border-border-def rounded-2xl max-w-4xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[90vh] text-txt-secondary"
        >
          {/* Header */}
          <div className="px-5 py-3.5 bg-surface border-b border-border-sub flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="p-1.5 rounded-lg bg-accent-muted text-accent border border-accent/20 shrink-0">
                <Camera className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-xs font-bold text-txt-primary">Screenshot Captured</h2>
                  <span className="text-[10px] px-2 py-0.5 rounded-full font-mono bg-surface-elevated text-accent font-semibold border border-border-sub">
                    {result.format.toUpperCase()} • {result.width}×{result.height}
                  </span>
                </div>
                <p className="text-[11px] text-txt-muted mt-0.5 truncate">{targetLabel}</p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close preview"
              title="Close (Esc)"
              className="text-txt-muted hover:text-txt-primary hover:bg-surface-hover p-1.5 rounded-lg transition-colors cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Image Preview Container */}
          <div className="flex-1 min-h-[220px] max-h-[62vh] overflow-auto p-4 sm:p-6 bg-app-bg/90 flex items-center justify-center">
            <div
              className="relative group rounded-xl overflow-hidden border border-border-sub shadow-xl max-h-full flex items-center justify-center cursor-zoom-in"
              onClick={() => setIsFullscreen(true)}
              title="Click to view fullscreen"
            >
              <img
                src={result.dataUrl}
                alt="Chart Screenshot Preview"
                className="max-h-[56vh] w-auto object-contain rounded-lg transition-transform duration-200"
              />
              <div className="absolute top-2.5 right-2.5 opacity-0 group-hover:opacity-100 transition-opacity bg-surface/90 border border-border-def rounded-lg p-1.5 text-txt-primary shadow-md pointer-events-none">
                <Maximize2 className="w-3.5 h-3.5" />
              </div>
            </div>
          </div>

          {/* Footer & Actions */}
          <div className="px-5 py-3 border-t border-border-sub bg-surface flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="text-[11px] text-txt-muted truncate max-w-sm hidden sm:block font-mono">
              {result.filename}
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={() => void handleCopy()}
                className={`h-8 px-3.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                  copied
                    ? 'bg-status-success/15 border-status-success/30 text-status-success'
                    : 'border-border-def bg-surface-elevated hover:bg-surface-hover text-txt-primary'
                }`}
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy to Clipboard'}</span>
              </button>

              <button
                type="button"
                disabled={isSaving}
                onClick={() => void handleDownload()}
                className={`h-8 px-4 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors border ${
                  saved
                    ? 'bg-status-success/15 border-status-success/30 text-status-success'
                    : 'bg-accent hover:bg-accent-hover text-txt-inverse border-transparent shadow-xs'
                } disabled:opacity-60`}
              >
                {saved ? <Check className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />}
                <span>{isSaving ? 'Saving...' : saved ? 'Saved' : 'Download'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Dedicated Fullscreen Image Viewer */}
      {isFullscreen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Fullscreen Screenshot Viewer"
          className="fixed inset-0 z-[60] flex items-center justify-center backdrop-blur-md p-4 sm:p-8 select-none"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsFullscreen(false);
          }}
        >
          <button
            type="button"
            onClick={() => setIsFullscreen(false)}
            aria-label="Close fullscreen viewer"
            title="Close fullscreen (Esc)"
            className="fixed top-10 right-6 z-[61] p-2 rounded-full bg-surface/90 border border-border-def text-txt-primary hover:bg-surface-hover shadow-xl cursor-pointer transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={result.dataUrl}
            alt="Fullscreen Chart Screenshot"
            className="max-w-full max-h-full object-contain rounded-lg shadow-2xl border border-border-sub"
          />
        </div>
      )}
    </>
  );
};
