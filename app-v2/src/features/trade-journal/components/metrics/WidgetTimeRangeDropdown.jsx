import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown } from 'lucide-react';

export const TIME_RANGE_OPTIONS = [
  { id: '1D', label: '1D' },
  { id: '1W', label: '1W' },
  { id: '1M', label: '1M' },
  { id: '1Y', label: '1Y' },
  { id: 'ALL', label: 'All' },
  { id: 'CUSTOM', label: 'Custom' }
];

export default function WidgetTimeRangeDropdown({
  selectedRange = 'ALL',
  onChangeRange
}) {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  const activeOption = TIME_RANGE_OPTIONS.find(o => o.id === selectedRange) || TIME_RANGE_OPTIONS[4];

  const handleSelect = (optionId) => {
    if (onChangeRange) {
      onChangeRange(optionId);
    }
    setIsOpen(false);
  };

  return (
    <div className="relative inline-block text-left" ref={dropdownRef}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-surface-inset text-primary border border-border/80 hover:bg-surface-hover hover:border-border transition cursor-pointer select-none"
        title={selectedRange === 'CUSTOM' ? 'Displaying data according to global navbar date range' : 'Select time range for this widget'}
      >
        <span>{activeOption.label}</span>
        <ChevronDown size={11} className={`text-muted transition-transform duration-150 ${isOpen ? 'rotate-180 text-primary' : ''}`} />
      </button>

      {isOpen && (
        <div className="absolute right-0 top-full mt-1 w-28 rounded-xl bg-surface border border-border shadow-xl py-1 z-50 animate-in fade-in zoom-in-95 duration-150">
          <div className="flex flex-col py-0.5">
            {TIME_RANGE_OPTIONS.map((opt) => {
              const isSelected = selectedRange === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleSelect(opt.id)}
                  className={`w-full flex items-center justify-between px-3 py-1.5 text-[11px] font-mono transition-colors text-left cursor-pointer ${
                    isSelected
                      ? 'bg-accent/15 text-accent font-bold'
                      : 'text-secondary hover:text-primary hover:bg-surface-hover'
                  }`}
                >
                  <span>{opt.label}</span>
                  {opt.id === 'CUSTOM' && (
                    <span className="text-[9px] text-muted font-normal">Global</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
