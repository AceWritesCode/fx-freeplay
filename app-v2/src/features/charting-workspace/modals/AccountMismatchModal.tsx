import React, { useState } from 'react';
import { ArrowRightLeft, X } from 'lucide-react';
import { VelaCheckbox } from '../components/VelaCheckbox';

export interface AccountMismatchPromptState {
  activeLogin?: number | null;
  activeServer?: string | null;
  detectedLogin?: number | null;
  detectedServer?: string | null;
  detectedBroker?: string | null;
}

interface AccountMismatchModalProps {
  isOpen: boolean;
  info: AccountMismatchPromptState | null;
  isSwitching: boolean;
  onConfirmSwitch: (dontShowAgain: boolean) => Promise<void> | void;
  onCancel: () => void;
}

export const AccountMismatchModal: React.FC<AccountMismatchModalProps> = ({
  isOpen,
  info,
  isSwitching,
  onConfirmSwitch,
  onCancel,
}) => {
  const [dontShowAgain, setDontShowAgain] = useState(false);

  if (!isOpen || !info) return null;

  return (
    <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="MT5 Account Changed"
        className="w-full max-w-md bg-modal-bg border border-border-def rounded-xl shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border-sub">
          <div className="flex items-center gap-2 text-sm font-semibold text-txt-primary">
            <ArrowRightLeft className="w-4 h-4 text-accent" />
            <span>MT5 Account Changed</span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isSwitching}
            className="text-txt-muted hover:text-txt-primary p-1 rounded-lg hover:bg-surface-hover cursor-pointer"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 flex flex-col gap-4 text-xs text-txt-secondary">
          <p className="leading-relaxed">
            The active MetaTrader 5 terminal is logged into a different account. Do you want to switch FX Freeplay to the new account?
          </p>

          <div className="rounded-lg bg-surface border border-border-sub p-3 flex flex-col gap-2">
            {info.activeLogin != null && (
              <div className="flex items-center justify-between">
                <span className="text-txt-muted">Current Workspace:</span>
                <span className="font-semibold text-txt-primary">
                  {info.activeServer || 'MT5'} · {info.activeLogin}
                </span>
              </div>
            )}
            {info.detectedLogin != null && (
              <div className="flex items-center justify-between">
                <span className="text-txt-muted">Detected in MT5:</span>
                <span className="font-semibold text-accent">
                  {info.detectedBroker || info.detectedServer || 'MT5'} · {info.detectedLogin}
                </span>
              </div>
            )}
          </div>

          <VelaCheckbox
            checked={dontShowAgain}
            onChange={(e) => setDontShowAgain(e.target.checked)}
            label="Don't show again (always switch automatically)"
          />
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-border-sub bg-surface">
          <button
            type="button"
            onClick={onCancel}
            disabled={isSwitching}
            className="px-3.5 py-1.5 rounded-lg border border-border-def bg-modal-bg hover:bg-surface-hover text-txt-secondary text-xs font-medium cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void onConfirmSwitch(dontShowAgain)}
            disabled={isSwitching}
            className="px-4 py-1.5 rounded-lg bg-accent hover:bg-accent/90 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
          >
            {isSwitching ? 'Switching...' : 'Switch to New Account'}
          </button>
        </div>
      </div>
    </div>
  );
};
