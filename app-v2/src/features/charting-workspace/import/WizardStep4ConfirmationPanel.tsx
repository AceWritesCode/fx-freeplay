import React from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Database,
  RefreshCw,
} from 'lucide-react';
import type {
  Mt5AccountRecord,
  Mt5ActiveChartDetectionResult,
  Mt5TerminalInstance,
} from '../../mt5-discovery/types.ts';
import { evaluateImportReadiness } from './importWizardLogic.ts';

export interface WizardStep4ConfirmationPanelProps {
  selectedTerminal: Mt5TerminalInstance | null;
  terminalVerified: boolean;
  brokerConnected: boolean;
  selectedAccount: Mt5AccountRecord | null;
  chartResult: Mt5ActiveChartDetectionResult | null;
  detectingChart: boolean;
  isAccountBusy: boolean;
  isImporting: boolean;
  onRefreshDetection: () => void;
  onStepBack: () => void;
  onStartImport: () => void;
}

export const WizardStep4ConfirmationPanel: React.FC<
  WizardStep4ConfirmationPanelProps
> = ({
  selectedTerminal,
  terminalVerified,
  brokerConnected,
  selectedAccount,
  chartResult,
  detectingChart,
  isAccountBusy,
  isImporting,
  onRefreshDetection,
  onStepBack,
  onStartImport,
}) => {
  const readiness = evaluateImportReadiness({
    selectedTerminal,
    terminalVerified,
    brokerConnected,
    selectedAccount,
    chartResult,
    isBusy: isAccountBusy || detectingChart,
    isImporting,
    hasCompletedImport: false,
  });

  const isDisconnected = Boolean(
    chartResult?.account_disconnected || chartResult?.status === 'disconnected'
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-sm font-bold text-txt-primary">
            Connection &amp; Active Chart Confirmation
          </h4>
          <p className="text-xs text-txt-muted mt-0.5">
            Review verified MT5 installation, terminal, account, and active chart details.
          </p>
        </div>

        {selectedTerminal && (
          <button
            type="button"
            disabled={detectingChart || isImporting}
            onClick={onRefreshDetection}
            className="text-xs text-accent hover:text-accent font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed bg-accent/10 hover:bg-accent/20 border border-accent/30 px-3 py-1.5 rounded-lg shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${detectingChart ? 'animate-spin' : ''}`}
            />
            <span>Refresh Detection</span>
          </button>
        )}
      </div>

      {/* Verified Discovery Summary Card */}
      <div className="bg-surface-elevated border border-border-sub rounded-xl p-4 flex flex-col gap-2.5">
        <div className="flex items-center justify-between text-xs pb-2 border-b border-border-sub">
          <span className="text-txt-muted font-medium">MT5 Installation</span>
          <span className="text-txt-primary font-semibold">
            {selectedTerminal?.installation_name || 'Unknown'}
          </span>
        </div>

        <div className="flex items-center justify-between text-xs">
          <span className="text-txt-muted font-medium">Terminal</span>
          <span className="text-txt-primary font-mono text-[11px] truncate max-w-[360px]">
            {selectedTerminal?.exe_path || 'None'}
          </span>
        </div>

        <div className="flex items-center justify-between text-xs">
          <span className="text-txt-muted font-medium">Account Login</span>
          <span className="text-txt-primary font-mono font-bold flex items-center gap-1.5">
            <span>{selectedAccount?.login ?? 'Unavailable'}</span>
            {selectedAccount?.is_authenticated && selectedAccount?.is_connected && (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
            )}
          </span>
        </div>

        <div className="flex items-center justify-between text-xs">
          <span className="text-txt-muted font-medium">Broker / Server</span>
          <span className="text-txt-primary font-medium">
            {selectedAccount?.server || 'Unavailable'}
            {selectedAccount?.company ? ` (${selectedAccount.company})` : ''}
          </span>
        </div>

        <div className="flex items-center justify-between text-xs pt-2 border-t border-border-sub">
          <span className="text-txt-muted font-medium">Active Symbol</span>
          {detectingChart ? (
            <span className="text-accent flex items-center gap-1.5">
              <RefreshCw className="w-3 h-3 animate-spin" />
              <span>Inspecting window...</span>
            </span>
          ) : chartResult?.detected && chartResult.chart ? (
            <span className="text-emerald-400 font-mono font-bold">
              {chartResult.chart.symbol}
            </span>
          ) : (
            <span className="text-amber-400 font-semibold">Unavailable</span>
          )}
        </div>

        <div className="flex items-center justify-between text-xs">
          <span className="text-txt-muted font-medium">Active Timeframe</span>
          {detectingChart ? (
            <span className="text-accent">Detecting...</span>
          ) : chartResult?.detected && chartResult.chart ? (
            <span className="text-emerald-400 font-mono font-bold">
              {readiness.canonicalTimeframe || chartResult.chart.timeframe}
            </span>
          ) : (
            <span className="text-amber-400 font-semibold">Unavailable</span>
          )}
        </div>

        <div className="flex items-center justify-between text-xs pt-2 border-t border-border-sub">
          <span className="text-txt-muted font-medium">Discovery Status</span>
          {detectingChart ? (
            <span className="text-accent font-medium">
              Detecting Active Chart
            </span>
          ) : isDisconnected ? (
            <span className="text-rose-400 font-semibold">
              Account Disconnected (Re-authentication Required)
            </span>
          ) : chartResult?.detected ? (
            <span className="text-emerald-400 font-semibold flex items-center gap-1">
              <Activity className="w-3.5 h-3.5" />
              <span>All Stages Verified</span>
            </span>
          ) : (
            <span className="text-amber-300 font-semibold">
              Terminal &amp; Account Verified (Active Chart Unavailable)
            </span>
          )}
        </div>
      </div>

      {/* Disconnected Account Warning */}
      {!detectingChart && isDisconnected && (
        <div className="border border-rose-500/30 bg-rose-500/10 rounded-xl p-3.5 flex items-start gap-3">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          <div className="text-xs">
            <h4 className="font-semibold text-rose-300">Account Disconnected</h4>
            <p className="text-[#d7b6bd] mt-0.5 leading-relaxed">
              {chartResult?.reason ||
                'The selected MT5 account disconnected before chart detection. Go Back and re-authenticate your account.'}
            </p>
          </div>
        </div>
      )}

      {/* Strict Active Chart Rule Banner */}
      {!detectingChart && chartResult && !chartResult.detected && !isDisconnected && (
        <div className="border border-amber-500/25 bg-amber-500/10 rounded-xl p-3.5 flex items-start gap-3">
          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="text-xs">
            <h4 className="font-semibold text-amber-300">
              Active Chart Not Detected
            </h4>
            <p className="text-txt-primary mt-0.5 leading-relaxed">
              {chartResult.reason ||
                'Open a chart window in MT5 and click Refresh Detection to continue.'}
            </p>
          </div>
        </div>
      )}

      {/* Invalid Non-Native Timeframe Warning when chart is detected */}
      {!detectingChart &&
        chartResult?.detected &&
        !readiness.canImport &&
        readiness.reason && (
          <div className="border border-amber-500/25 bg-amber-500/10 rounded-xl p-3.5 flex items-start gap-3">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs">
              <h4 className="font-semibold text-amber-300">
                Import Prerequisites Not Met
              </h4>
              <p className="text-txt-primary mt-0.5 leading-relaxed">
                {readiness.reason}
              </p>
            </div>
          </div>
        )}

      {/* Navigation & Import Action Footer */}
      <div className="flex items-center justify-between pt-2">
        <button
          type="button"
          disabled={isImporting}
          onClick={onStepBack}
          className="px-4 py-2.5 rounded-xl border border-border-def text-txt-muted hover:text-txt-primary hover:bg-surface-active disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back</span>
        </button>

        <button
          type="button"
          disabled={!readiness.canImport}
          aria-disabled={!readiness.canImport}
          title={
            readiness.reason ||
            `Import verified historical data for ${readiness.exactSymbol} (${readiness.canonicalTimeframe})`
          }
          onClick={onStartImport}
          className={`px-5 py-2.5 rounded-xl font-semibold text-xs flex items-center gap-2 transition-all ${
            readiness.canImport
              ? 'bg-accent hover:bg-accent/90 text-white shadow-lg shadow-accent/20 cursor-pointer'
              : 'bg-surface-elevated border border-border-def text-txt-muted cursor-not-allowed opacity-60'
          }`}
        >
          <Database className="w-3.5 h-3.5" />
          <span>Import Chart Data</span>
        </button>
      </div>
    </div>
  );
};
