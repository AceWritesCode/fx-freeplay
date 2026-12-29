import React from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import AccountSelector from './AccountSelector';
import DateRangeFilter from './DateRangeFilter';
import { BarChart3, Calendar, ListFilter, RefreshCw, CheckCircle2, AlertCircle, Info } from 'lucide-react';
import { useDashboardLayout } from '../../context/DashboardLayoutContext';
import BoardSelectorDropdown from '../metrics/BoardSelectorDropdown';

export default function TopNavbar() {
  const {
    currentTab,
    setCurrentTab,
    activeAccount,
    syncAccountFromMT5,
    isSyncing,
    syncFeedback,
    setSyncFeedback
  } = useTradeData();

  const {
    boards,
    activeBoardId,
    isEditMode,
    setIsEditMode,
    handleToggleEditMode,
    handleSelectBoard,
    handleCreateBoard,
    handleRenameBoard,
    handleDeleteBoard,
    handleTogglePinBoard
  } = useDashboardLayout();

  const tabs = [
    { id: 'metrics', label: 'Metrics', icon: BarChart3 },
    { id: 'calendar', label: 'Calendar', icon: Calendar },
    { id: 'trades', label: 'Trade Log', icon: ListFilter },
  ];

  const handleQuickSync = async () => {
    if (isSyncing) return;
    await syncAccountFromMT5({ isFullSync: false });
  };

  const lastSyncedTime = activeAccount?.lastSyncedAt
    ? new Date(activeAccount.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;

  return (
    <>
      <header className="sticky top-0 z-40 bg-surface border-b border-border px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2 min-w-0">
        {/* Left Section: View Tabs + Board Settings + Account Switcher */}
        <div className="flex items-center gap-2 min-w-0 shrink-0">
          {/* Navigation Tabs Pill Group */}
          <nav className="flex items-center bg-surface-inset p-1 rounded-md border border-border shrink-0">
            {tabs.map(tab => {
              const Icon = tab.icon;
              const isActive = currentTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setCurrentTab(tab.id)}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium whitespace-nowrap shrink-0 transition cursor-pointer ${
                    isActive
                      ? 'bg-surface text-primary shadow-sm border border-border-light'
                      : 'text-muted hover:text-secondary'
                  }`}
                >
                  <Icon size={13} className={isActive ? 'text-accent shrink-0' : 'shrink-0'} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Board Settings next to tabs (Visible on Metrics view) */}
          {currentTab === 'metrics' && (
            <BoardSelectorDropdown
              boards={boards}
              activeBoardId={activeBoardId}
              isEditMode={isEditMode}
              onSelectBoard={handleSelectBoard}
              onCreateBoard={handleCreateBoard}
              onRenameBoard={handleRenameBoard}
              onDeleteBoard={handleDeleteBoard}
              onTogglePinBoard={handleTogglePinBoard}
              onToggleEditMode={handleToggleEditMode}
            />
          )}

          {/* Divider */}
          <div className="h-5 w-px bg-border shrink-0"></div>

          {/* Multi-Account Selector */}
          <AccountSelector />
        </div>

        {/* Right Section: Sync Trades + Date Range */}
        <div className="flex items-center gap-2 justify-end shrink-0">
          {/* Refresh Trades from Connected MT5 */}
          <button
            onClick={handleQuickSync}
            disabled={isSyncing}
            title={lastSyncedTime ? `Last synced at ${lastSyncedTime}. Click to refresh trades from MT5.` : 'Refresh trades from connected MT5'}
            className="flex items-center gap-1.5 px-2.5 py-1.5 bg-accent hover:bg-accent-hover active:scale-95 text-txt-inverse font-medium rounded-lg text-xs whitespace-nowrap shrink-0 shadow-sm transition disabled:opacity-60 disabled:cursor-not-allowed select-none cursor-pointer"
          >
            <RefreshCw size={13} className={isSyncing ? 'animate-spin shrink-0' : 'shrink-0'} />
            <span>{isSyncing ? 'Syncing...' : 'Refresh Trades'}</span>
            {lastSyncedTime && !isSyncing && (
              <span className="hidden xl:inline opacity-75 text-[10px] pl-1 border-l border-current/25 whitespace-nowrap">
                {lastSyncedTime}
              </span>
            )}
          </button>

          {/* Date Range Filter */}
          <DateRangeFilter />
        </div>
      </header>

      {/* Floating Sync Notification Toast */}
      {syncFeedback && (
        <div className="fixed bottom-6 right-6 z-50 max-w-md w-full animate-in fade-in slide-in-from-bottom-4 duration-300">
          <div
            className={`p-4 rounded-xl shadow-2xl border flex items-start gap-3 backdrop-blur-md ${
              syncFeedback.type === 'success'
                ? 'bg-surface/95 border-emerald-500/30 text-emerald-300'
                : syncFeedback.type === 'error'
                ? 'bg-surface/95 border-rose-500/30 text-rose-300'
                : 'bg-surface/95 border-sky-500/30 text-sky-300'
            }`}
          >
            {syncFeedback.type === 'success' && <CheckCircle2 size={18} className="text-emerald-400 mt-0.5 shrink-0" />}
            {syncFeedback.type === 'error' && <AlertCircle size={18} className="text-rose-400 mt-0.5 shrink-0" />}
            {syncFeedback.type === 'info' && <Info size={18} className="text-sky-400 mt-0.5 shrink-0" />}

            <div className="flex-1 text-xs">
              <p className="font-semibold text-primary">{syncFeedback.message}</p>
              {syncFeedback.type === 'error' && (
                <div className="mt-2 flex items-center gap-2">
                  <button
                    onClick={handleQuickSync}
                    className="px-2 py-1 bg-rose-500 hover:bg-rose-600 text-white rounded text-[11px] font-medium transition"
                  >
                    Retry Sync
                  </button>
                </div>
              )}
            </div>

            <button
              onClick={() => setSyncFeedback(null)}
              className="text-muted hover:text-primary text-xs font-bold leading-none p-1"
            >
              ✕
            </button>
          </div>
        </div>
      )}
    </>
  );
}
