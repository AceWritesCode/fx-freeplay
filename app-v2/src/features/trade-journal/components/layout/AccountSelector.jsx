import React, { useState, useRef, useEffect } from 'react';
import { useTradeData } from '../../context/TradeDataContext';
import { ChevronDown, Check } from 'lucide-react';

export default function AccountSelector() {
  const {
    accounts,
    activeAccountId,
    setActiveAccountId,
    activeAccount,
  } = useTradeData();

  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClickOutside(event) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <div className="relative flex items-center gap-1.5 shrink-0" ref={dropdownRef}>
      {/* Account Selector Pill Button */}
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-1.5 px-2.5 py-1.5 bg-accent hover:bg-accent-hover text-txt-inverse rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition shadow-sm cursor-pointer"
      >
        <span>{activeAccount?.name || 'MT5 Account'}</span>
        <ChevronDown size={13} className={`shrink-0 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {/* Dropdown Menu */}
      {isOpen && (
        <div className="absolute left-0 top-full mt-2 w-72 bg-surface border border-border rounded-lg shadow-2xl z-50 py-1 text-xs">
          <div className="px-3 py-2 border-b border-border text-[11px] font-semibold text-muted uppercase tracking-wider flex items-center justify-between">
            <span>Connected MT5 Accounts ({accounts.length})</span>
          </div>

          <div className="max-h-60 overflow-y-auto py-1">
            {accounts.map(acc => {
              const isSelected = acc.id === activeAccountId;
              return (
                <div
                  key={acc.id}
                  onClick={() => {
                    setActiveAccountId(acc.id);
                    setIsOpen(false);
                  }}
                  className={`px-3 py-2.5 flex items-center justify-between cursor-pointer transition ${
                    isSelected ? 'bg-surface-subtle text-primary font-medium' : 'text-secondary hover:bg-surface-hover hover:text-primary'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className={`w-6 h-6 rounded flex items-center justify-center text-[10px] font-mono ${
                      isSelected ? 'bg-accent/20 text-accent border border-accent/40' : 'bg-surface-inset text-muted border border-border'
                    }`}>
                      {acc.currency}
                    </div>
                    <div className="truncate">
                      <div className="truncate text-xs">{acc.name}</div>
                      <div className="text-[10px] text-muted font-mono">
                        {acc.trades?.length || 0} trades • Start: {Number(acc.startingBalance || 0).toLocaleString()} {acc.currency}
                      </div>
                    </div>
                  </div>

                  {isSelected && <Check size={14} className="text-accent flex-shrink-0" />}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
