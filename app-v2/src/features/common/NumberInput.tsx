import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

export interface NumberInputProps {
  value: number;
  onChange: (val: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  className?: string;
  inputClassName?: string;
  id?: string;
  title?: string;
  ariaLabel?: string;
}

/**
 * Custom dark-themed numeric stepper input matching FX Freeplay's UI.
 * Features:
 * - Hides native ugly OS spinner controls.
 * - Custom styled stacked chevron stepper buttons (Up/Down) with hover, pressed, and disabled states.
 * - Direct text typing with auto-clamp on commit/blur.
 * - Keyboard Up / Down arrow key navigation.
 * - Optional unit suffix display (e.g., px, %, bars).
 */
export const NumberInput: React.FC<NumberInputProps> = ({
  value,
  onChange,
  min = -Infinity,
  max = Infinity,
  step = 1,
  unit,
  disabled = false,
  className = '',
  inputClassName = '',
  id,
  title,
  ariaLabel,
}) => {
  const [textValue, setTextValue] = useState<string>(() => String(value ?? 0));
  const isFocusedRef = useRef(false);

  // Sync external value updates when not actively typing
  useEffect(() => {
    if (!isFocusedRef.current) {
      setTextValue(String(value ?? 0));
    }
  }, [value]);

  const clampAndRound = (val: number): number => {
    let clamped = Math.max(min, Math.min(max, val));
    // Determine precision based on step
    const stepDecimals = step.toString().split('.')[1]?.length ?? 0;
    if (stepDecimals > 0) {
      clamped = Number(clamped.toFixed(stepDecimals));
    } else {
      clamped = Math.round(clamped);
    }
    return clamped;
  };

  const handleCommit = (raw: string) => {
    let parsed = parseFloat(raw);
    if (isNaN(parsed)) {
      parsed = value ?? min ?? 0;
    }
    const clamped = clampAndRound(parsed);
    setTextValue(String(clamped));
    if (clamped !== value) {
      onChange(clamped);
    }
  };

  const stepBy = (multiplier: number) => {
    if (disabled) return;
    const current = isNaN(parseFloat(textValue)) ? (value ?? 0) : parseFloat(textValue);
    const next = clampAndRound(current + step * multiplier);
    setTextValue(String(next));
    onChange(next);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      stepBy(1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      stepBy(-1);
    } else if (e.key === 'Enter') {
      e.currentTarget.blur();
    }
  };

  const isMin = value <= min;
  const isMax = value >= max;

  const inputEl = (
    <div
      className={`group relative inline-flex items-center rounded border border-border-def bg-surface transition-colors focus-within:border-accent hover:border-txt-muted/50 ${
        disabled ? 'opacity-40 cursor-not-allowed' : ''
      } ${className}`}
      title={title}
    >
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        aria-label={ariaLabel || title}
        value={textValue}
        onFocus={() => {
          isFocusedRef.current = true;
        }}
        onChange={(e) => {
          setTextValue(e.target.value);
        }}
        onBlur={(e) => {
          isFocusedRef.current = false;
          handleCommit(e.target.value);
        }}
        onKeyDown={handleKeyDown}
        className={`w-full bg-transparent px-2.5 py-1 text-xs text-txt-primary outline-none text-right pr-6 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none disabled:cursor-not-allowed ${inputClassName}`}
      />

      {/* Stepper buttons container */}
      <div className="absolute right-0 top-0 bottom-0 flex flex-col justify-center w-5 border-l border-border-sub/60 bg-surface-elevated/40 rounded-r overflow-hidden select-none">
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled || isMax}
          onClick={(e) => {
            e.preventDefault();
            stepBy(1);
          }}
          className="flex h-1/2 w-full items-center justify-center text-txt-muted hover:text-txt-primary hover:bg-surface-hover active:bg-accent/20 active:scale-95 disabled:opacity-20 disabled:pointer-events-none transition-all cursor-pointer"
          title="Increment"
          aria-label="Increment"
        >
          <ChevronUp className="w-3 h-3 stroke-[2.5]" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          disabled={disabled || isMin}
          onClick={(e) => {
            e.preventDefault();
            stepBy(-1);
          }}
          className="flex h-1/2 w-full items-center justify-center border-t border-border-sub/40 text-txt-muted hover:text-txt-primary hover:bg-surface-hover active:bg-accent/20 active:scale-95 disabled:opacity-20 disabled:pointer-events-none transition-all cursor-pointer"
          title="Decrement"
          aria-label="Decrement"
        >
          <ChevronDown className="w-3 h-3 stroke-[2.5]" />
        </button>
      </div>
    </div>
  );

  if (unit) {
    return (
      <div className="inline-flex items-center gap-1.5">
        {inputEl}
        <span className="text-xs text-txt-muted select-none">{unit}</span>
      </div>
    );
  }

  return inputEl;
};
