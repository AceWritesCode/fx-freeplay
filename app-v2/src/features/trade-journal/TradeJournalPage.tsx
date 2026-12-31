import React from 'react';
import { useAppContext } from '@v2/shell/useAppContext';
import { Sidebar } from '@v2/shell/components/Sidebar';
import { TradeDataProvider, useTradeData } from './context/TradeDataContext';
import { DashboardLayoutProvider } from './context/DashboardLayoutContext';
import TopNavbar from './components/layout/TopNavbar';
import MetricsView from './components/metrics/MetricsView';
import CalendarView from './components/calendar/CalendarView';
import TradeLogView from './components/trades/TradeLogView';
import { RefreshCw, Link2Off, ArrowRight } from 'lucide-react';
import './journal.css';

const Mt5RequiredView: React.FC = () => {
  const { navigate } = useAppContext();

  return (
    <div className="flex-1 flex items-center justify-center p-6">
      <div className="max-w-md w-full bento-card p-6 text-center space-y-4">
        <div className="w-12 h-12 mx-auto rounded-full bg-surface-subtle border border-border flex items-center justify-center text-muted">
          <Link2Off size={22} />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-primary">MT5 Connection Required</h2>
          <p className="text-xs text-muted leading-relaxed">
            Connect your MetaTrader 5 terminal in FX Freeplay Charts to unlock Trade Journal analytics, calendar, and trade history.
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('charts')}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-medium transition cursor-pointer"
        >
          <span>Go to Charts to Connect MT5</span>
          <ArrowRight size={14} />
        </button>
      </div>
    </div>
  );
};

const EmptySyncedTradesView: React.FC = () => {
  const { syncAccountFromMT5, isSyncing, activeAccount } = useTradeData() as {
    syncAccountFromMT5: (opts?: { targetAccountId?: string | null; isFullSync?: boolean }) => Promise<unknown>;
    isSyncing: boolean;
    activeAccount?: { name?: string };
  };

  return (
    <div className="flex-1 flex items-center justify-center p-6">
      <div className="max-w-md w-full bento-card p-6 text-center space-y-4">
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-primary">No Closed Trades Found</h2>
          <p className="text-xs text-muted leading-relaxed">
            {activeAccount?.name
              ? `No closed trades have been synced yet for ${activeAccount.name}.`
              : 'No closed trades have been synced yet for the connected MT5 account.'}
          </p>
        </div>
        <button
          type="button"
          disabled={isSyncing}
          onClick={() => {
            void syncAccountFromMT5({ isFullSync: true });
          }}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-medium transition disabled:opacity-60 cursor-pointer"
        >
          <RefreshCw size={14} className={isSyncing ? 'animate-spin' : ''} />
          <span>{isSyncing ? 'Syncing MT5 History...' : 'Refresh Trades from MT5'}</span>
        </button>
      </div>
    </div>
  );
};

const JournalDashboardContent: React.FC = () => {
  const { currentTab, hasTrades } = useTradeData() as {
    currentTab: string;
    hasTrades: boolean;
  };

  return (
    <div className="fx-journal-root flex-1 h-full min-w-0 flex flex-col overflow-y-auto overflow-x-hidden font-sans selection:bg-accent selection:text-white">
      <TopNavbar />

      <main className="flex-1 w-full min-w-0 p-3 sm:p-4 lg:p-5 flex flex-col">
        {!hasTrades ? (
          <EmptySyncedTradesView />
        ) : (
          <>
            {currentTab === 'metrics' && <MetricsView />}
            {currentTab === 'calendar' && <CalendarView />}
            {currentTab === 'trades' && <TradeLogView />}
          </>
        )}
      </main>
    </div>
  );
};

export const TradeJournalPage: React.FC = () => {
  const { mt5Connection } = useAppContext();

  return (
    <div className="h-full w-full flex overflow-hidden bg-app-bg">
      <Sidebar />
      {!mt5Connection.connected ? (
        <Mt5RequiredView />
      ) : (
        <TradeDataProvider>
          <DashboardLayoutProvider>
            <JournalDashboardContent />
          </DashboardLayoutProvider>
        </TradeDataProvider>
      )}
    </div>
  );
};
