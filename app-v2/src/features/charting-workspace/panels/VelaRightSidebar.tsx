import React, { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { IndicatorHandle } from '@luxalgo/vela';
import type { VelaChartInstanceLike } from '../vela/velaChartController.ts';
import type {
  ObjectTreeSubTab,
  RightSidebarTab,
  WatchlistItem,
} from '../types/workspace';
import { VelaObjectTreePanel } from './VelaObjectTreePanel';
import { PanelsLayersIcon, PineEditorTvIcon, WatchlistTvIcon } from '../components/ToolIcons';

interface VelaRightSidebarProps {
  activeTab: RightSidebarTab | null;
  panelWidth: number;
  objectTreeSubTab: ObjectTreeSubTab;
  watchlistSymbols: WatchlistItem[];
  activeSymbol: string | null;
  activeTimeframe: string;
  timezone: string;
  chart?: VelaChartInstanceLike | null;
  digits?: number;
  totalBars?: number;
  rangeStartMs?: number;
  rangeEndMs?: number;
  onToggleTab: (tab: RightSidebarTab) => void;
  onResizeWidth: (width: number) => void;
  onSelectObjectSubTab: (sub: ObjectTreeSubTab) => void;
  onOpenSymbolSearch: () => void;
  onSelectWatchlistSymbol?: (symbol: string) => void;
  onRequestDeleteWatchlist: (symbol: string) => void;
  chartKey?: string;
  onOpenIndicatorSettings?: (handle: IndicatorHandle) => void;
  onEditIndicatorCode?: (handle: IndicatorHandle) => void;
  isPineEditorOpen?: boolean;
  onTogglePineEditor?: () => void;
}

export const VelaRightSidebar: React.FC<VelaRightSidebarProps> = ({
  activeTab,
  panelWidth,
  objectTreeSubTab,
  watchlistSymbols,
  activeSymbol,
  activeTimeframe,
  timezone,
  chart = null,
  digits,
  totalBars,
  rangeStartMs,
  rangeEndMs,
  onToggleTab,
  onResizeWidth,
  onSelectObjectSubTab,
  onOpenSymbolSearch,
  onSelectWatchlistSymbol,
  onRequestDeleteWatchlist,
  chartKey,
  onOpenIndicatorSettings,
  onEditIndicatorCode,
  isPineEditorOpen = false,
  onTogglePineEditor,
}) => {
  const [isResizingRightPanel, setIsResizingRightPanel] = useState(false);

  useEffect(() => {
    if (!isResizingRightPanel) return;

    const handleMouseMove = (e: MouseEvent) => {
      const rawWidth = window.innerWidth - e.clientX;
      if (rawWidth < 140) {
        if (activeTab) onToggleTab(activeTab);
        setIsResizingRightPanel(false);
        return;
      }
      const clampedWidth = Math.max(140, Math.min(600, rawWidth));
      onResizeWidth(clampedWidth);
    };

    const handleMouseUp = () => {
      setIsResizingRightPanel(false);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizingRightPanel, activeTab, onToggleTab, onResizeWidth]);

  const isSidebarVisible = activeTab !== null;
  const currentEffectiveWidth = isSidebarVisible ? panelWidth : 44;
  const showBidAsk = currentEffectiveWidth >= 260;
  const showSpread = currentEffectiveWidth >= 180;
  const gridColumnsClass = showBidAsk
    ? 'grid-cols-[1fr_64px_64px_36px_20px]'
    : showSpread
      ? 'grid-cols-[1fr_36px_20px]'
      : 'grid-cols-[1fr_20px]';

  return (
    <div
      data-workspace-sidebar="true"
      style={{ width: isSidebarVisible ? `${panelWidth}px` : '44px' }}
      className={`h-full border-l border-border-def bg-surface flex relative z-10 flex-shrink-0 select-none ${
        isResizingRightPanel ? '' : 'transition-[width] duration-150'
      }`}
    >
      {/* Resizer bar */}
      {isSidebarVisible && (
        <div
          onMouseDown={(e) => {
            e.preventDefault();
            setIsResizingRightPanel(true);
          }}
          className={`absolute left-0 top-0 bottom-0 w-1 cursor-col-resize z-50 hover:bg-accent/50 transition-all ${
            isResizingRightPanel ? 'bg-accent' : 'bg-transparent'
          }`}
        />
      )}

      {/* Main Tab content container (opens to the left of the tab button column) */}
      {isSidebarVisible && (
        <div className="flex-1 h-full flex flex-col min-w-0 bg-surface overflow-hidden">
          {activeTab === 'watchlist' ? (
            <div className="flex-1 h-full flex flex-col min-w-0">
              {/* Panel header */}
              <div className="flex items-center justify-between px-3 py-2.5 border-b border-border-sub">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-widest text-txt-primary">
                    Watchlist
                  </span>
                  {watchlistSymbols.length > 0 && (
                    <span className="px-1.5 py-0.5 text-[10px] font-bold bg-accent-muted text-accent border border-accent/30 rounded-full">
                      {watchlistSymbols.length}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={onOpenSymbolSearch}
                    title="Search & Add Symbol (MT5)"
                    className="p-1 rounded-md text-txt-muted hover:text-accent hover:bg-accent-muted transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Watchlist Table Header */}
              <div
                className={`grid ${gridColumnsClass} items-center px-3 py-1.5 border-b border-border-sub text-[10px] font-bold text-txt-muted uppercase tracking-wider select-none`}
              >
                <span className="truncate">Symbol</span>
                {showBidAsk && <span className="text-right">Bid</span>}
                {showBidAsk && <span className="text-right">Ask</span>}
                {showSpread && <span className="text-right">Spr</span>}
                <span />
              </div>

              {/* Watchlist items list */}
              <div className="flex-1 overflow-y-auto py-1 px-1 flex flex-col gap-0.5 select-none">
                {watchlistSymbols.map((item) => {
                  const isSelected = item.symbol === activeSymbol;
                  return (
                    <div
                      key={item.symbol}
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectWatchlistSymbol?.(item.symbol)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectWatchlistSymbol?.(item.symbol);
                        }
                      }}
                      className={`w-full grid ${gridColumnsClass} items-center px-2 py-1.5 rounded-lg text-left cursor-pointer transition-all duration-150 group/item text-xs ${
                        isSelected
                          ? 'bg-accent-muted text-txt-primary font-semibold'
                          : 'bg-transparent text-txt-muted hover:bg-surface-hover hover:text-txt-primary'
                      }`}
                    >
                      <div className="flex items-center min-w-0 pr-1">
                        <span
                          className="truncate font-semibold text-txt-primary text-[11px]"
                          title={item.description || item.symbol}
                        >
                          {item.symbol}
                        </span>
                      </div>

                      {showBidAsk && (
                        <div className="text-right font-mono text-[11px] font-medium text-txt-primary tabular-nums">
                          {item.bid || '—'}
                        </div>
                      )}

                      {showBidAsk && (
                        <div className="text-right font-mono text-[11px] font-medium text-txt-primary tabular-nums">
                          {item.ask || '—'}
                        </div>
                      )}

                      {showSpread && (
                        <div className="text-right font-mono text-[11px] text-txt-muted font-semibold tabular-nums">
                          {item.spread !== undefined ? item.spread : '—'}
                        </div>
                      )}

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRequestDeleteWatchlist(item.symbol);
                          }}
                          className="p-0.5 rounded opacity-0 group-hover/item:opacity-100 focus:opacity-100 text-txt-muted hover:text-status-error hover:bg-status-error/10 transition-all cursor-pointer"
                          title={`Remove ${item.symbol}`}
                          aria-label={`Remove ${item.symbol} from watchlist`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : activeTab === 'objectTree' ? (
            <VelaObjectTreePanel
              activeSubTab={objectTreeSubTab}
              onSelectSubTab={onSelectObjectSubTab}
              activeSymbol={activeSymbol}
              activeTimeframe={activeTimeframe}
              timezone={timezone}
              chart={chart}
              digits={digits}
              totalBars={totalBars}
              rangeStartMs={rangeStartMs}
              rangeEndMs={rangeEndMs}
              chartKey={chartKey}
              onOpenIndicatorSettings={onOpenIndicatorSettings}
              onEditIndicatorCode={onEditIndicatorCode}
            />
          ) : null}
        </div>
      )}

      {/* Tabs list permanently docked to the right edge */}
      <div className="w-11 border-l border-border-def flex flex-col items-center py-2 gap-1 flex-shrink-0 bg-surface">
        <button
          type="button"
          onClick={() => onToggleTab('watchlist')}
          className={`w-[33px] h-[33px] rounded-md transition-all flex items-center justify-center outline-none cursor-pointer ${
            activeTab === 'watchlist'
              ? 'bg-accent-muted text-accent'
              : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
          }`}
          title="Watchlist Panel"
          aria-label="Watchlist Panel"
        >
          <WatchlistTvIcon className="w-[22px] h-[22px]" />
        </button>
        <button
          type="button"
          onClick={() => onToggleTab('objectTree')}
          className={`w-[33px] h-[33px] rounded-md transition-all flex items-center justify-center outline-none cursor-pointer ${
            activeTab === 'objectTree'
              ? 'bg-accent-muted text-accent'
              : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
          }`}
          title="Object Tree Panel"
          aria-label="Object Tree Panel"
        >
          <PanelsLayersIcon className="w-[22px] h-[22px]" />
        </button>

        {onTogglePineEditor && (
          <button
            type="button"
            onClick={onTogglePineEditor}
            data-testid="pine-editor-toggle"
            aria-pressed={isPineEditorOpen}
            className={`w-[33px] h-[33px] rounded-md transition-all flex items-center justify-center outline-none cursor-pointer ${
              isPineEditorOpen
                ? 'bg-accent-muted text-accent'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            title="Pine Editor"
            aria-label="Toggle Pine Editor"
          >
            <PineEditorTvIcon className="w-[22px] h-[22px]" />
          </button>
        )}
      </div>
    </div>
  );
};
