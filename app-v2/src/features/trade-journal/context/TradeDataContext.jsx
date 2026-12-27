import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useAppContext } from '@v2/shell/useAppContext';
import { calculateAccountMetrics, groupTradesIntoPositions, parseDateSafe } from '../utils/tradeCalculations';
import { mergeDeduplicateTrades } from '../utils/csvParser';

const CACHE_KEY = 'fx_journal_accounts_cache_v1';
const ACTIVE_ACC_KEY = 'fx_journal_active_acc_id_v1';

const TradeDataContext = createContext(null);

function loadAccountCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (e) {
    console.error('Failed to load journal account cache', e);
  }
  return {};
}

function saveAccountCache(cache) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch (e) {
    console.error('Failed to persist journal account cache', e);
  }
}

export function TradeDataProvider({ children }) {
  const { mt5Connection } = useAppContext();

  const [accountCache, setAccountCache] = useState(() => loadAccountCache());
  const [activeAccountId, setActiveAccountId] = useState(() => {
    try {
      return localStorage.getItem(ACTIVE_ACC_KEY) || null;
    } catch {
      return null;
    }
  });

  const [isSyncing, setIsSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState(null);

  // Current view tab: 'metrics' | 'calendar' | 'trades'
  const [currentTab, setCurrentTab] = useState('metrics');

  // Global filters
  const [dateRangePreset, setDateRangePreset] = useState('ALL');
  const [customDateRange, setCustomDateRange] = useState({
    startDate: '2026-06-01',
    endDate: '2026-10-15',
  });
  const [selectedSymbol, setSelectedSymbol] = useState('ALL');
  const [selectedDirection, setSelectedDirection] = useState('ALL');
  const [calendarDate, setCalendarDate] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });

  const autoSyncedAccountsRef = useRef(new Set());

  // Persist cache
  useEffect(() => {
    saveAccountCache(accountCache);
  }, [accountCache]);

  // Build journal accounts strictly from FX Freeplay's unified MT5 connection
  const accounts = useMemo(() => {
    if (!mt5Connection?.connected || !Array.isArray(mt5Connection.accounts)) {
      return [];
    }
    return mt5Connection.accounts.map((acc) => {
      const cached = accountCache[acc.accountId] || {};
      const trades = Array.isArray(cached.trades) ? cached.trades : [];
      const firstDep = trades.find(
        (t) => (t.isBalanceOperation || (t.Symbol || '').toUpperCase() === 'BALANCE') && parseFloat(t.Profit) > 0
      );
      const initialFund = firstDep ? parseFloat(firstDep.Profit) : null;

      let resolvedStartingBalance = cached.startingBalance;
      if (!resolvedStartingBalance || resolvedStartingBalance < 100) {
        resolvedStartingBalance = initialFund || acc.balance || 10000;
      }

      return {
        id: acc.accountId,
        mt5Login: String(acc.login),
        company: acc.brokerName || '',
        name: acc.brokerName ? `${acc.brokerName} - ${acc.login}` : `MT5 - ${acc.login}`,
        server: acc.server || '',
        currency: acc.currency || 'USD',
        startingBalance: resolvedStartingBalance,
        balance: cached.balance !== undefined ? cached.balance : acc.balance,
        equity: cached.equity !== undefined ? cached.equity : acc.equity,
        timezoneOffset: cached.timezoneOffset ?? 3,
        terminalPath: acc.exePath || mt5Connection.activeExePath || '',
        lastSyncedAt: cached.lastSyncedAt || null,
        trades,
      };
    });
  }, [mt5Connection, accountCache]);

  // Keep activeAccountId valid against connected accounts
  useEffect(() => {
    if (accounts.length === 0) {
      setActiveAccountId(null);
      return;
    }
    if (!activeAccountId || !accounts.some((a) => a.id === activeAccountId)) {
      const preferred =
        (mt5Connection.activeAccountId && accounts.some((a) => a.id === mt5Connection.activeAccountId)
          ? mt5Connection.activeAccountId
          : accounts[0].id);
      setActiveAccountId(preferred);
    }
  }, [accounts, activeAccountId, mt5Connection.activeAccountId]);

  useEffect(() => {
    if (!activeAccountId) return;
    try {
      localStorage.setItem(ACTIVE_ACC_KEY, activeAccountId);
    } catch {
      // ignore
    }
  }, [activeAccountId]);

  // Active account with grouped positions
  const activeAccount = useMemo(() => {
    const rawAcc = accounts.find((a) => a.id === activeAccountId) || accounts[0] || {
      id: 'none',
      name: 'MT5 Account',
      currency: 'USD',
      startingBalance: 10000,
      timezoneOffset: 3,
      trades: [],
    };

    if (!rawAcc.trades || rawAcc.trades.length === 0) {
      return {
        ...rawAcc,
        trades: [],
        rawDeals: [],
      };
    }

    const positions = groupTradesIntoPositions(rawAcc.trades);
    return {
      ...rawAcc,
      trades: positions,
      rawDeals: rawAcc.trades,
    };
  }, [accounts, activeAccountId]);

  // Filtered trades based on top navigation filters
  const filteredTrades = useMemo(() => {
    if (!activeAccount?.trades) return [];

    let list = [...activeAccount.trades];

    if (selectedSymbol !== 'ALL') {
      list = list.filter((t) => t.Symbol === selectedSymbol);
    }

    if (selectedDirection !== 'ALL') {
      list = list.filter((t) => (t.Type || '').toUpperCase() === selectedDirection);
    }

    if (dateRangePreset === 'CUSTOM' && customDateRange?.startDate && customDateRange?.endDate) {
      const start = new Date(customDateRange.startDate + 'T00:00:00');
      const end = new Date(customDateRange.endDate + 'T23:59:59');
      list = list.filter((t) => {
        const d = parseDateSafe(t.CloseTime || t.OpenTime);
        return d >= start && d <= end;
      });
    } else if (dateRangePreset !== 'ALL') {
      const now = new Date();
      if (dateRangePreset === 'TODAY') {
        list = list.filter((t) => {
          const d = parseDateSafe(t.CloseTime || t.OpenTime);
          return (
            d.getFullYear() === now.getFullYear() &&
            d.getMonth() === now.getMonth() &&
            d.getDate() === now.getDate()
          );
        });
      } else if (dateRangePreset === '1_WEEK') {
        const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        list = list.filter((t) => parseDateSafe(t.CloseTime || t.OpenTime) >= oneWeekAgo);
      } else if (dateRangePreset === '1_MONTH' || dateRangePreset === 'THIS_MONTH' || dateRangePreset === 'LAST_30_DAYS') {
        const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        list = list.filter((t) => parseDateSafe(t.CloseTime || t.OpenTime) >= oneMonthAgo);
      } else if (dateRangePreset === '1_YEAR' || dateRangePreset === 'YTD') {
        const oneYearAgo = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
        list = list.filter((t) => parseDateSafe(t.CloseTime || t.OpenTime) >= oneYearAgo);
      }
    }

    return list;
  }, [activeAccount, selectedSymbol, selectedDirection, dateRangePreset, customDateRange]);

  const metrics = useMemo(() => {
    return calculateAccountMetrics(filteredTrades, activeAccount.startingBalance || 10000);
  }, [filteredTrades, activeAccount.startingBalance]);

  const allMetrics = useMemo(() => {
    return calculateAccountMetrics(activeAccount?.trades || [], activeAccount?.startingBalance || 10000);
  }, [activeAccount?.trades, activeAccount?.startingBalance]);

  const availableSymbols = useMemo(() => {
    if (!activeAccount?.trades) return [];
    return [...new Set(activeAccount.trades.map((t) => t.Symbol).filter(Boolean))].sort();
  }, [activeAccount]);

  const updateAccount = useCallback((id, updates) => {
    setAccountCache((prev) => {
      const existing = prev[id] || {};
      return {
        ...prev,
        [id]: {
          ...existing,
          ...updates,
          startingBalance:
            updates.startingBalance !== undefined ? parseFloat(updates.startingBalance) : existing.startingBalance,
          timezoneOffset:
            updates.timezoneOffset !== undefined ? parseFloat(updates.timezoneOffset) : existing.timezoneOffset,
        },
      };
    });
  }, []);

  const clearActiveAccountTrades = useCallback(() => {
    if (!activeAccountId) return;
    setAccountCache((prev) => ({
      ...prev,
      [activeAccountId]: {
        ...(prev[activeAccountId] || {}),
        trades: [],
        lastSyncedAt: null,
      },
    }));
  }, [activeAccountId]);

  const resetApp = useCallback(() => {
    try {
      localStorage.removeItem(CACHE_KEY);
      localStorage.removeItem(ACTIVE_ACC_KEY);
      localStorage.removeItem('trade_journal_filters');
    } catch {
      // ignore
    }
    setAccountCache({});
    setSelectedSymbol('ALL');
    setSelectedDirection('ALL');
    setDateRangePreset('ALL');
    setSyncFeedback({
      type: 'info',
      message: 'Journal cache cleared.',
    });
    setTimeout(() => setSyncFeedback(null), 4000);
  }, []);

  // Sync closed trades & balance operations through FX Freeplay's unified MT5 IPC
  const syncAccountFromMT5 = useCallback(
    async ({ targetAccountId = null, isFullSync = false } = {}) => {
      const target =
        (targetAccountId ? accounts.find((a) => a.id === targetAccountId) : null) || activeAccount;
      const exePath = target?.terminalPath || mt5Connection.activeExePath;

      if (!mt5Connection.connected || !exePath) {
        const errRes = {
          type: 'error',
          message: 'No active MT5 connection found. Connect MT5 in Charts first.',
        };
        setSyncFeedback(errRes);
        return { success: false, ...errRes };
      }

      const api = typeof window !== 'undefined' ? window.mt5DataAPI : undefined;
      if (!api || typeof api.syncJournalHistory !== 'function') {
        const errRes = {
          type: 'error',
          message: 'MT5 journal sync bridge is unavailable.',
        };
        setSyncFeedback(errRes);
        return { success: false, ...errRes };
      }

      setIsSyncing(true);
      setSyncFeedback(null);

      try {
        const existingRawDeals = Array.isArray(target?.rawDeals) ? target.rawDeals : [];
        let latestCloseTime = '';
        if (!isFullSync && existingRawDeals.length > 0) {
          const sorted = [...existingRawDeals].sort((a, b) => (b.CloseTime || '').localeCompare(a.CloseTime || ''));
          latestCloseTime = sorted[0]?.CloseTime || '';
        }

        const data = await api.syncJournalHistory({
          exePath,
          since: latestCloseTime,
          full: isFullSync || existingRawDeals.length === 0,
        });

        setIsSyncing(false);

        if (!data?.success) {
          const errFeedback = {
            type: 'error',
            message: data?.error || 'Failed to sync trade history from MetaTrader 5.',
          };
          setSyncFeedback(errFeedback);
          return { success: false, ...errFeedback };
        }

        const incomingTrades = Array.isArray(data.trades) ? data.trades : [];
        const incomingBalanceOps = Array.isArray(data.balance_operations)
          ? data.balance_operations
          : Array.isArray(data.balanceOperations)
          ? data.balanceOperations
          : [];
        const incomingRecords = [...incomingTrades, ...incomingBalanceOps];
        const mt5Acc = data.account || {};
        const login = String(mt5Acc.login || target?.mt5Login || '');

        // Match target FX Freeplay account by id or login
        const matchedAccount =
          accounts.find((a) => a.id === target?.id) ||
          accounts.find((a) => a.mt5Login && String(a.mt5Login) === login) ||
          target;

        const cacheId = matchedAccount?.id || activeAccountId;
        if (!cacheId) {
          return { success: false, type: 'error', message: 'No matching connected MT5 account.' };
        }

        const prevCached = accountCache[cacheId] || {};
        const mergeResult = mergeDeduplicateTrades(prevCached.trades || [], incomingRecords);
        const addedCount = mergeResult.addedCount;
        const totalTrades = mergeResult.merged.length;

        const resolvedStartingBalance =
          mt5Acc.startingBalance !== undefined && mt5Acc.startingBalance > 0
            ? mt5Acc.startingBalance
            : matchedAccount?.startingBalance || 10000;

        setAccountCache((prev) => ({
          ...prev,
          [cacheId]: {
            ...(prev[cacheId] || {}),
            startingBalance: resolvedStartingBalance,
            balance: mt5Acc.balance !== undefined ? mt5Acc.balance : prev[cacheId]?.balance,
            equity: mt5Acc.equity !== undefined ? mt5Acc.equity : prev[cacheId]?.equity,
            lastSyncedAt: new Date().toISOString(),
            trades: mergeResult.merged,
          },
        }));

        const feedback =
          addedCount > 0
            ? {
                type: 'success',
                message: `Sync Complete: ${addedCount} new closed trades added.`,
                details: { addedCount, totalTrades },
              }
            : {
                type: 'info',
                message: `Up to Date: 0 new trades found${latestCloseTime ? ` since ${latestCloseTime}` : ''}.`,
                details: { addedCount: 0, totalTrades },
              };

        setSyncFeedback(feedback);
        return { success: true, ...feedback, account: mt5Acc, addedCount, totalTrades };
      } catch (e) {
        setIsSyncing(false);
        const errFeedback = {
          type: 'error',
          message: e?.message || 'Error communicating with MT5 journal bridge.',
        };
        setSyncFeedback(errFeedback);
        return { success: false, ...errFeedback };
      }
    },
    [accounts, activeAccount, activeAccountId, accountCache, mt5Connection]
  );

  // Auto-sync once per session when connected and active account has not yet synced
  useEffect(() => {
    if (!mt5Connection.connected || !activeAccount?.id || activeAccount.id === 'none') return;
    if (autoSyncedAccountsRef.current.has(activeAccount.id)) return;
    if (activeAccount.lastSyncedAt || (activeAccount.rawDeals && activeAccount.rawDeals.length > 0)) {
      autoSyncedAccountsRef.current.add(activeAccount.id);
      return;
    }
    autoSyncedAccountsRef.current.add(activeAccount.id);
    void syncAccountFromMT5({ targetAccountId: activeAccount.id, isFullSync: true });
  }, [mt5Connection.connected, activeAccount?.id, activeAccount?.lastSyncedAt, activeAccount?.rawDeals, syncAccountFromMT5]);

  const hasTrades = Boolean(activeAccount && Array.isArray(activeAccount.trades) && activeAccount.trades.length > 0);

  return (
    <TradeDataContext.Provider
      value={{
        accounts,
        activeAccountId,
        setActiveAccountId,
        activeAccount,
        hasTrades,
        currentTab,
        setCurrentTab,
        dateRangePreset,
        setDateRangePreset,
        customDateRange,
        setCustomDateRange,
        selectedSymbol,
        setSelectedSymbol,
        selectedDirection,
        setSelectedDirection,
        calendarDate,
        setCalendarDate,
        availableSymbols,
        filteredTrades,
        metrics,
        allMetrics,
        updateAccount,
        clearActiveAccountTrades,
        resetApp,
        syncAccountFromMT5,
        isSyncing,
        syncFeedback,
        setSyncFeedback,
      }}
    >
      {children}
    </TradeDataContext.Provider>
  );
}

export function useTradeData() {
  const context = useContext(TradeDataContext);
  if (!context) {
    throw new Error('useTradeData must be used within a TradeDataProvider');
  }
  return context;
}
