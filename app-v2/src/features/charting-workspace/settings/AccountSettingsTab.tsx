import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Plus, RefreshCw, Trash2, UserCheck } from 'lucide-react';
import { VelaCheckbox } from '../components/VelaCheckbox';
import type { DataManagementInspectionResult } from '../../../types/electron.d.ts';

interface AccountSettingsTabProps {
  autoSwitchMt5Account: boolean;
  onChangeAutoSwitch: (enabled: boolean) => void;
  cleanCandles: boolean;
  onChangeCleanCandles: (enabled: boolean) => void;
  onSwitchAccount: (accountId: string) => Promise<void>;
  onAccountDeleted?: (accountId: string) => void | Promise<void>;
  onOpenConnectWizard: () => void;
}

export const AccountSettingsTab: React.FC<AccountSettingsTabProps> = ({
  autoSwitchMt5Account,
  onChangeAutoSwitch,
  cleanCandles,
  onChangeCleanCandles,
  onSwitchAccount,
  onAccountDeleted,
  onOpenConnectWizard,
}) => {
  const [inspection, setInspection] = useState<DataManagementInspectionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadAccounts = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
    if (!api?.inspectDataManagement) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.inspectDataManagement();
      if (res?.ok) {
        setInspection(res);
      } else {
        setErrorMsg(res?.error_message || 'Failed to load MT5 accounts.');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load MT5 accounts.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const activeAccountId = inspection?.environment?.state?.active_account_id ?? null;
  const accounts = inspection?.accounts ?? [];

  const handleSwitch = async (accountId: string) => {
    setSwitchingId(accountId);
    setErrorMsg(null);
    try {
      await onSwitchAccount(accountId);
      await loadAccounts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to switch account.');
    } finally {
      setSwitchingId(null);
    }
  };

  const handleDelete = async (accountId: string) => {
    const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
    if (!api?.deleteAccount) return;
    setErrorMsg(null);
    try {
      const res = await api.deleteAccount({ accountId });
      if (!res?.ok) {
        setErrorMsg(res?.error_message || 'Failed to remove account.');
      }
      setConfirmDeleteId(null);
      await onAccountDeleted?.(accountId);
      await loadAccounts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove account.');
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-txt-primary">MT5 Account Management</h3>
          <p className="text-[11px] text-txt-muted mt-0.5">
            Switch between linked MetaTrader 5 accounts, link a new account, or configure automatic switching.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadAccounts()}
            disabled={loading}
            className="p-2 rounded-lg border border-border-def bg-surface hover:bg-surface-hover text-txt-secondary flex items-center justify-center cursor-pointer disabled:opacity-50"
            title="Refresh account list"
            aria-label="Refresh account list"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onOpenConnectWizard}
            className="p-2 rounded-lg bg-accent hover:bg-accent/90 text-white flex items-center justify-center cursor-pointer"
            title="Link new MT5 account"
            aria-label="Link new MT5 account"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="px-3 py-2 rounded-lg bg-status-error/10 border border-status-error/30 text-status-error text-xs">
          {errorMsg}
        </div>
      )}

      {/* Auto-switch behavior */}
      <div className="p-3.5 rounded-xl bg-surface border border-border-sub flex items-start justify-between gap-4">
        <div>
          <VelaCheckbox
            checked={autoSwitchMt5Account}
            onChange={(e) => onChangeAutoSwitch(e.target.checked)}
            label="Automatically switch when MT5 account changes"
          />
          <p className="text-[11px] text-txt-muted mt-1 pl-6">
            When enabled, switching accounts inside MetaTrader 5 will automatically switch FX Freeplay to that account without prompting.
          </p>
        </div>
      </div>

      {/* Clean candles layer */}
      <div className="p-3.5 rounded-xl bg-surface border border-border-sub flex items-start justify-between gap-4">
        <div>
          <VelaCheckbox
            checked={cleanCandles}
            onChange={(e) => onChangeCleanCandles(e.target.checked)}
            label="Clean candles (align open to previous close)"
          />
          <p className="text-[11px] text-txt-muted mt-1 pl-6">
            Replaces each candle&apos;s open price with the previous candle&apos;s close price on the chart without modifying stored database data.
          </p>
        </div>
      </div>

      {/* Linked Accounts */}
      <div className="flex flex-col gap-2">
        <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider">
          Linked Accounts ({accounts.length})
        </div>

        {accounts.length === 0 && !loading ? (
          <div className="p-6 rounded-xl bg-surface border border-border-sub text-center text-xs text-txt-muted">
            No MT5 accounts linked yet. Click <strong>Link New Account</strong> to connect one.
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {accounts.map((acc) => {
              const isActive = acc.account_id === activeAccountId || Boolean((acc as { is_active?: boolean }).is_active);
              const isBusy = switchingId === acc.account_id;
              const symbolCount = Array.isArray((acc as { symbols?: unknown[] }).symbols)
                ? ((acc as { symbols?: unknown[] }).symbols?.length ?? 0)
                : 0;
              return (
                <div
                  key={acc.account_id}
                  className={`p-3.5 rounded-xl border transition-colors flex items-center justify-between gap-3 ${
                    isActive
                      ? 'bg-accent/5 border-accent/40'
                      : 'bg-surface border-border-sub hover:border-border-def'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-txt-primary truncate">
                        {acc.company || acc.account_name || acc.server} — {acc.login}
                      </span>
                      {isActive && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-accent/15 text-accent">
                          <CheckCircle2 className="w-3 h-3" />
                          Active
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-txt-muted mt-0.5 truncate">
                      Server: {acc.server}
                      {acc.currency ? ` · ${acc.currency}` : ''}
                      {symbolCount > 0 ? ` · ${symbolCount} symbol${symbolCount === 1 ? '' : 's'}` : ''}
                      {` · ${acc.total_candles.toLocaleString()} candles`}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!isActive && (
                      <button
                        type="button"
                        onClick={() => void handleSwitch(acc.account_id)}
                        disabled={Boolean(switchingId)}
                        className="px-3 py-1.5 rounded-lg bg-surface-elevated hover:bg-surface-active border border-border-def text-txt-primary text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>{isBusy ? 'Switching...' : 'Switch'}</span>
                      </button>
                    )}

                    {confirmDeleteId === acc.account_id ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDelete(acc.account_id)}
                          className="px-2.5 py-1 rounded-lg bg-status-error text-white text-[11px] font-semibold cursor-pointer"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-1 rounded-lg border border-border-def text-txt-muted text-[11px] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(acc.account_id)}
                        className="p-1.5 rounded-lg text-txt-muted hover:text-status-error hover:bg-status-error/10 transition-colors cursor-pointer"
                        title="Remove account data"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
