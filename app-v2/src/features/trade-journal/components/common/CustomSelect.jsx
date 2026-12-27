import React, { useState, useRef, useEffect, useMemo } from 'react';
import { ChevronDown, Check, Search } from 'lucide-react';

/**
 * CustomSelect - Institutional dark-themed dropdown replacing native browser <select>
 *
 * @param {Object} props
 * @param {any} props.value - Selected value
 * @param {Function} props.onChange - Event handler ({ target: { value } })
 * @param {Array<string|number|{value: any, label: string, sublabel?: string, disabled?: boolean}>} props.options
 * @param {string} [props.placeholder='Select option...']
 * @param {boolean} [props.disabled=false]
 * @param {string} [props.className] - Tailwind classes for trigger button
 * @param {string} [props.dropdownClassName] - Tailwind classes for popover
 * @param {boolean} [props.searchable] - Force enable/disable search input (auto-enables if > 8 items)
 * @param {'sm'|'md'} [props.size='md']
 */
export default function CustomSelect({
  value,
  onChange,
  options = [],
  placeholder = 'Select option...',
  disabled = false,
  className = '',
  dropdownClassName = '',
  searchable,
  size = 'md'
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const containerRef = useRef(null);
  const searchInputRef = useRef(null);

  // Normalize options array
  const normalizedOptions = useMemo(() => {
    return options.map(opt => {
      if (typeof opt === 'object' && opt !== null) {
        return {
          value: opt.value,
          label: opt.label !== undefined ? opt.label : String(opt.value),
          sublabel: opt.sublabel,
          disabled: !!opt.disabled
        };
      }
      return {
        value: opt,
        label: String(opt),
        sublabel: undefined,
        disabled: false
      };
    });
  }, [options]);

  // Selected option
  const selectedOption = useMemo(() => {
    return normalizedOptions.find(opt => String(opt.value) === String(value));
  }, [normalizedOptions, value]);

  // Determine if search should be visible
  const isSearchEnabled = searchable !== undefined ? searchable : normalizedOptions.length > 8;

  // Filtered options based on search query
  const filteredOptions = useMemo(() => {
    if (!isSearchEnabled || !searchQuery.trim()) {
      return normalizedOptions;
    }
    const q = searchQuery.toLowerCase().trim();
    return normalizedOptions.filter(opt =>
      String(opt.label).toLowerCase().includes(q) ||
      (opt.sublabel && String(opt.sublabel).toLowerCase().includes(q)) ||
      String(opt.value).toLowerCase().includes(q)
    );
  }, [normalizedOptions, searchQuery, isSearchEnabled]);

  // Focus search input when popover opens
  useEffect(() => {
    if (isOpen && isSearchEnabled && searchInputRef.current) {
      setTimeout(() => {
        searchInputRef.current?.focus();
      }, 50);
    }
    if (!isOpen) {
      setSearchQuery('');
    }
  }, [isOpen, isSearchEnabled]);

  // Close on outside click
  useEffect(() => {
    function handleClickOutside(event) {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape' && isOpen) {
        setIsOpen(false);
      }
    }

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleSelect = (option) => {
    if (option.disabled || disabled) return;
    if (onChange) {
      // Emulate standard event structure for maximum compatibility
      const eventLike = {
        target: { value: option.value },
        currentTarget: { value: option.value },
        value: option.value
      };
      onChange(eventLike);
    }
    setIsOpen(false);
    setSearchQuery('');
  };

  // Size styling variants
  const sizeClasses = size === 'sm'
    ? 'px-2.5 py-1 text-xs'
    : 'px-3 py-2 text-xs';

  return (
    <div className={`relative inline-block w-full text-left font-sans ${disabled ? 'opacity-60 cursor-not-allowed' : ''}`} ref={containerRef}>
      {/* Trigger Button */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setIsOpen(prev => !prev)}
        className={`w-full flex items-center justify-between gap-2 rounded-md bg-surface-inset border border-border hover:border-border-light text-primary transition focus:outline-none focus:border-accent select-none ${sizeClasses} ${className}`}
      >
        <span className="truncate text-left font-medium">
          {selectedOption ? selectedOption.label : <span className="text-muted">{placeholder}</span>}
        </span>
        <ChevronDown
          size={13}
          className={`text-muted flex-shrink-0 transition-transform duration-200 ${isOpen ? 'rotate-180 text-primary' : ''}`}
        />
      </button>

      {/* Floating Dropdown Menu */}
      {isOpen && (
        <div
          className={`absolute left-0 top-full mt-1.5 w-full min-w-[180px] max-w-[420px] z-50 bg-surface border border-border rounded-xl shadow-2xl backdrop-blur-md p-1.5 overflow-hidden animate-in fade-in zoom-in-95 duration-100 ${dropdownClassName}`}
          style={{ maxHeight: '280px', display: 'flex', flexDirection: 'column' }}
        >
          {/* Optional Search Bar */}
          {isSearchEnabled && (
            <div className="relative mb-1 px-1 pt-0.5 pb-1 border-b border-border/80">
              <Search size={12} className="absolute left-3 top-2.5 text-muted pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                placeholder="Search..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-surface-inset text-primary placeholder:text-muted rounded-lg pl-7 pr-2.5 py-1 text-xs border border-transparent focus:border-accent/60 focus:outline-none"
              />
            </div>
          )}

          {/* Options List */}
          <div className="overflow-y-auto max-h-52 space-y-0.5 custom-scrollbar pr-0.5">
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-2 text-xs text-muted text-center italic">
                No matching options
              </div>
            ) : (
              filteredOptions.map((opt) => {
                const isSelected = String(opt.value) === String(value);
                return (
                  <button
                    key={String(opt.value)}
                    type="button"
                    disabled={opt.disabled}
                    onClick={() => handleSelect(opt)}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition text-left cursor-pointer select-none ${
                      isSelected
                        ? 'bg-accent/15 text-accent font-semibold'
                        : opt.disabled
                        ? 'opacity-40 cursor-not-allowed text-muted'
                        : 'text-secondary hover:text-primary hover:bg-surface-hover'
                    }`}
                  >
                    <div className="flex flex-col truncate pr-2">
                      <span className="truncate">{opt.label}</span>
                      {opt.sublabel && (
                        <span className="text-[10px] text-muted font-normal truncate">
                          {opt.sublabel}
                        </span>
                      )}
                    </div>
                    {isSelected && (
                      <Check size={13} className="text-[#818CF8] flex-shrink-0" />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
