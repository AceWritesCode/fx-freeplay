import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Loader2, Plug, RefreshCw, Search, X } from 'lucide-react';
import type { Mt5SymbolMetadata } from '../types/workspace';

export type SymbolSearchMode = 'chart' | 'watchlist';

interface SymbolSearchModalProps {
  isOpen: boolean;
  mode?: SymbolSearchMode;
  initialQuery?: string;
  symbols?: Mt5SymbolMetadata[];
  watchlistSymbols?: string[];
  isLoadingCatalog?: boolean;
  catalogError?: string | null;
  onEnsureCatalogLoaded?: (forceRefresh?: boolean) => void;
  onSearchCatalog?: (query: string, category: string) => Promise<Mt5SymbolMetadata[] | null>;
  onSelectSymbol?: (symbol: Mt5SymbolMetadata, mode: SymbolSearchMode) => void;
  onClose: () => void;
  onOpenBridgeWizard: () => void;
}

/**
 * Derives filter categories strictly from connected MT5 symbol metadata.
 */
function deriveCategories(symbols: Mt5SymbolMetadata[]): string[] {
  const unique = new Set<string>();
  for (const sym of symbols) {
    if (sym.category && sym.category.trim()) {
      unique.add(sym.category.trim());
    }
  }
  return Array.from(unique).sort((a, b) => a.localeCompare(b));
}

function deduplicateSymbols(items: Mt5SymbolMetadata[]): Mt5SymbolMetadata[] {
  const seen = new Set<string>();
  const out: Mt5SymbolMetadata[] = [];
  for (const sym of items) {
    const clean = sym?.name?.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(sym);
  }
  return out;
}

export const SymbolSearchModal: React.FC<SymbolSearchModalProps> = (props) => {
  if (!props.isOpen) return null;
  return <SymbolSearchDialog {...props} />;
};

const SymbolSearchDialog: React.FC<SymbolSearchModalProps> = ({
  mode = 'chart',
  initialQuery = '',
  symbols = [],
  watchlistSymbols = [],
  isLoadingCatalog = false,
  catalogError = null,
  onEnsureCatalogLoaded,
  onSearchCatalog,
  onSelectSymbol,
  onClose,
  onOpenBridgeWizard,
}) => {
  const [query, setQuery] = useState(initialQuery || '');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [sqliteResults, setSqliteResults] = useState<Mt5SymbolMetadata[] | null>(null);
  const searchSeqRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const uniqueSymbols = useMemo(() => deduplicateSymbols(symbols), [symbols]);
  const categories = useMemo(() => deriveCategories(uniqueSymbols), [uniqueSymbols]);

  useEffect(() => {
    onEnsureCatalogLoaded?.(false);
    const t = setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
    return () => {
      clearTimeout(t);
    };
    // Run once when dialog mounts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  useEffect(() => {
    if (!onSearchCatalog || uniqueSymbols.length === 0) return;
    const seq = (searchSeqRef.current += 1);
    const timer = setTimeout(() => {
      void onSearchCatalog(query, selectedCategory).then((res) => {
        if (searchSeqRef.current !== seq) return;
        if (Array.isArray(res)) {
          setSqliteResults(deduplicateSymbols(res));
        }
      });
    }, 80);
    return () => {
      clearTimeout(timer);
    };
  }, [onSearchCatalog, query, selectedCategory, uniqueSymbols.length]);

  const filteredSymbols = useMemo(() => {
    if (sqliteResults !== null) {
      return sqliteResults;
    }
    const q = query.trim().toUpperCase();
    return uniqueSymbols.filter((s) => {
      if (selectedCategory !== 'All' && s.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        s.name.toUpperCase().includes(q) || s.description.toUpperCase().includes(q)
      );
    });
  }, [sqliteResults, uniqueSymbols, selectedCategory, query]);

  return (
    <div
      className="fixed top-8 inset-x-0 bottom-0 z-50 bg-transparent flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Symbol Search"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl h-[480px] bg-modal-bg border border-border-def rounded-2xl shadow-2xl overflow-hidden flex flex-col"
      >
        {/* Header & Search Input */}
        <div className="px-5 pt-4 pb-3 border-b border-border-sub bg-surface flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-txt-primary">Symbol Search</h3>
              <span className="text-[11px] text-txt-muted">
                {mode === 'watchlist' ? 'Add to Watchlist' : 'Switch Chart Symbol'}
              </span>
            </div>
            <div className="flex items-center gap-1">
              {onEnsureCatalogLoaded && (
                <button
                  type="button"
                  onClick={() => onEnsureCatalogLoaded(true)}
                  disabled={isLoadingCatalog}
                  title="Refresh MT5 Symbol Catalog"
                  className="p-1.5 rounded-lg text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingCatalog ? 'animate-spin' : ''}`} />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-txt-muted absolute left-3.5 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                setSqliteResults(null);
                setQuery(e.target.value);
              }}
              placeholder="Search symbol, currency, or market..."
              autoFocus
              className="w-full bg-surface-elevated/70 border border-border-def focus:border-accent text-txt-primary placeholder-txt-muted rounded-xl pl-10 pr-9 py-2.5 text-sm font-medium outline-none transition-all"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-3 p-1 rounded-full text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Dynamic MT5 Categories Bar — Only rendered when MT5 provides categories */}
        {categories.length > 0 && (
          <div className="px-5 py-2 flex items-center gap-1.5 flex-wrap border-b border-border-sub bg-surface/40">
            <button
              type="button"
              onClick={() => setSelectedCategory('All')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                selectedCategory === 'All'
                  ? 'bg-accent text-txt-inverse shadow-xs'
                  : 'bg-surface-elevated text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
              }`}
            >
              All
            </button>
            {categories.map((cat) => {
              const isSelected = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-accent text-txt-inverse shadow-xs'
                      : 'bg-surface-elevated text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        )}

        {/* Content Body — Loading, empty catalog, no match, or SQLite symbol list */}
        {isLoadingCatalog && uniqueSymbols.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3 text-xs">
            <Loader2 className="w-6 h-6 text-accent animate-spin" />
            <p className="text-sm font-semibold text-txt-primary">Loading MT5 Symbol Catalog...</p>
            <p className="text-[11.5px] text-txt-muted max-w-md">
              Syncing available broker symbols into local SQLite storage.
            </p>
          </div>
        ) : uniqueSymbols.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3 text-xs">
            <div className="w-11 h-11 rounded-2xl bg-surface-elevated border border-border-def flex items-center justify-center text-txt-muted">
              <Search className="w-5 h-5 opacity-60" />
            </div>

            <div>
              <p className="text-sm font-bold text-txt-primary">
                No Market Data Source Connected
              </p>
              <p className="text-[11.5px] text-txt-muted mt-1 max-w-md leading-relaxed">
                {catalogError
                  ? catalogError
                  : 'Connect your MetaTrader 5 terminal via the setup wizard to populate dynamic symbol categories and tradable broker instruments.'}
              </p>
            </div>

            <div className="pt-2 flex items-center gap-2">
              {onEnsureCatalogLoaded && (
                <button
                  type="button"
                  onClick={() => onEnsureCatalogLoaded(true)}
                  className="px-3.5 py-2 rounded-xl bg-surface-elevated hover:bg-surface-hover border border-border-def text-txt-primary text-xs font-semibold cursor-pointer"
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenBridgeWizard();
                }}
                className="px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-sm"
              >
                <Plug className="w-3.5 h-3.5" />
                <span>Connect MT5</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : filteredSymbols.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3 text-xs">
            <div className="w-11 h-11 rounded-2xl bg-surface-elevated border border-border-def flex items-center justify-center text-txt-muted">
              <Search className="w-5 h-5 opacity-60" />
            </div>
            <div>
              <p className="text-sm font-bold text-txt-primary">No Matching Symbols</p>
              <p className="text-[11.5px] text-txt-muted mt-1 max-w-md leading-relaxed">
                {query.trim()
                  ? `No broker symbols in your catalog match "${query.trim()}".`
                  : 'No symbols match the selected category.'}
              </p>
            </div>
            {(query.trim() || selectedCategory !== 'All') && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setSelectedCategory('All');
                  setSqliteResults(null);
                }}
                className="px-3.5 py-1.5 rounded-lg bg-surface-elevated hover:bg-surface-hover border border-border-def text-txt-primary text-xs font-semibold cursor-pointer"
              >
                Clear Search
              </button>
            )}
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto px-3 py-2 divide-y divide-border-sub/40">
            {filteredSymbols.map((sym) => {
              const inWatchlist = watchlistSymbols.includes(sym.name);
              return (
                <button
                  key={sym.name}
                  type="button"
                  onClick={() => {
                    onSelectSymbol?.(sym, mode);
                    onClose();
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-lg hover:bg-surface-hover text-xs text-left cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-bold text-accent shrink-0">{sym.name}</span>
                    <span className="text-txt-muted truncate">{sym.description}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 ml-2">
                    {inWatchlist && (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-accent/15 text-accent">
                        In Watchlist
                      </span>
                    )}
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-surface-elevated text-txt-muted">
                      {sym.category}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
