import React, { useMemo, useState } from 'react';
import { Plus, Star, Trash2 } from 'lucide-react';
import { Select } from '@v2/features/common/Select';
import type { TimeframePreset } from '../types/workspace';
import { HEADER_TIMEFRAMES, PRESET_TIMEFRAMES } from '../state/workspaceDefaults';
import {
  formatCustomTimeframeUnit,
  loadCustomTimeframes,
  resolveCustomTimeframeInfo,
  saveCustomTimeframes,
} from '../state/customTimeframes';
import type { TimeframeUnit } from '../../../shared/timeframes';

export const FAVORITE_TIMEFRAMES_KEY = 'fx_v2_favorite_timeframes';

const NATIVE_TIMEFRAMES = new Set<string>(PRESET_TIMEFRAMES.map((t) => t.value));

export function loadFavoriteTimeframes(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return [...HEADER_TIMEFRAMES];
    }
    const raw = window.localStorage.getItem(FAVORITE_TIMEFRAMES_KEY);
    if (raw === null) {
      return [...HEADER_TIMEFRAMES].filter((tf) => NATIVE_TIMEFRAMES.has(tf));
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...HEADER_TIMEFRAMES];
    const customSet = new Set(loadCustomTimeframes());
    return Array.from(
      new Set(
        parsed.filter(
          (v): v is string =>
            typeof v === 'string' && (NATIVE_TIMEFRAMES.has(v) || customSet.has(v))
        )
      )
    );
  } catch {
    return [...HEADER_TIMEFRAMES];
  }
}

export function saveFavoriteTimeframes(timeframes: string[]): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(FAVORITE_TIMEFRAMES_KEY, JSON.stringify(timeframes));
    }
  } catch {
    // Ignore localStorage write failures
  }
}

interface TimeframePopoverProps {
  activeTimeframe: string;
  favoriteTimeframes: string[];
  customTimeframes: string[];
  onSelectTimeframe: (tf: string) => void;
  onToggleFavorite: (tf: string) => void;
  onAddCustomTimeframe: (tf: string) => void;
  onRemoveCustomTimeframe: (tf: string) => void;
  onClose: () => void;
}

const CUSTOM_UNIT_OPTIONS: ReadonlyArray<{ value: TimeframeUnit; label: string }> = [
  { value: 'm', label: 'min' },
  { value: 'h', label: 'hr' },
  { value: 'D', label: 'day' },
  { value: 'W', label: 'wk' },
];

export const TimeframePopover: React.FC<TimeframePopoverProps> = ({
  activeTimeframe,
  favoriteTimeframes,
  customTimeframes,
  onSelectTimeframe,
  onToggleFavorite,
  onAddCustomTimeframe,
  onRemoveCustomTimeframe,
  onClose,
}) => {
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [customValue, setCustomValue] = useState('5');
  const [customUnit, setCustomUnit] = useState<TimeframeUnit>('h');

  const favoriteSet = new Set(favoriteTimeframes);
  const minutes = PRESET_TIMEFRAMES.filter((t) => t.group === 'minutes');
  const hours = PRESET_TIMEFRAMES.filter((t) => t.group === 'hours');
  const days = PRESET_TIMEFRAMES.filter((t) => t.group === 'days');

  const customPreview = useMemo(() => {
    const parsedNum = Number.parseInt(customValue.trim(), 10);
    if (!Number.isFinite(parsedNum) || parsedNum < 1) {
      return { valid: false, label: '', source: null, error: 'Enter a number ≥ 1' };
    }
    const raw = formatCustomTimeframeUnit(customUnit, parsedNum);
    const info = resolveCustomTimeframeInfo(raw);
    if (!info.valid || !info.canonicalId) {
      return { valid: false, label: raw, source: null, error: info.errorMessage || 'Invalid interval' };
    }
    return {
      valid: true,
      canonicalId: info.canonicalId,
      isCustom: info.isCustom,
      label: info.canonicalId,
      source: info.sourceTimeframe,
      error: null,
    };
  }, [customValue, customUnit]);

  const handleCreateCustom = () => {
    if (!customPreview.valid || !customPreview.canonicalId) return;
    if (customPreview.isCustom) {
      const next = customTimeframes.includes(customPreview.canonicalId)
        ? customTimeframes
        : [...customTimeframes, customPreview.canonicalId];
      saveCustomTimeframes(next);
      onAddCustomTimeframe(customPreview.canonicalId);
    }
    onSelectTimeframe(customPreview.canonicalId);
    onClose();
  };

  const renderList = (items: TimeframePreset[], removable = false) => (
    <div className="flex flex-col gap-0.5">
      {items.map((tf) => {
        const isActive = activeTimeframe === tf.value;
        const isFav = favoriteSet.has(tf.value);
        const info = removable ? resolveCustomTimeframeInfo(tf.value) : null;
        return (
          <div
            key={tf.value}
            className={`group/tf w-full rounded-lg flex items-center transition-all ${
              isActive
                ? 'bg-accent text-txt-inverse shadow-sm'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
          >
            <button
              type="button"
              data-testid={`timeframe-option-${tf.value}`}
              onClick={() => {
                onSelectTimeframe(tf.value);
                onClose();
              }}
              title={
                info?.sourceTimeframe
                  ? `${tf.label} (built from ${info.sourceTimeframe} data)`
                  : tf.label
              }
              className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-semibold text-left cursor-pointer truncate flex items-center gap-1.5"
            >
              <span>{tf.label}</span>
              {info?.sourceTimeframe && (
                <span
                  className={`text-[10px] font-normal ${
                    isActive ? 'text-txt-inverse/75' : 'text-txt-muted/70'
                  }`}
                >
                  ({info.sourceTimeframe})
                </span>
              )}
            </button>
            {removable && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemoveCustomTimeframe(tf.value);
                }}
                title={`Remove ${tf.label}`}
                aria-label={`Remove custom timeframe ${tf.label}`}
                className={`p-1 rounded-md opacity-0 group-hover/tf:opacity-100 transition-opacity cursor-pointer shrink-0 ${
                  isActive
                    ? 'text-txt-inverse/70 hover:text-txt-inverse'
                    : 'text-txt-muted/60 hover:text-status-error'
                }`}
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleFavorite(tf.value);
              }}
              title={isFav ? `Remove ${tf.label} from favorites` : `Add ${tf.label} to favorites`}
              aria-label={isFav ? `Remove ${tf.label} from favorites` : `Add ${tf.label} to favorites`}
              aria-pressed={isFav}
              className={`p-1.5 mr-1 rounded-md transition-colors cursor-pointer shrink-0 ${
                isFav
                  ? isActive
                    ? 'text-amber-300 hover:text-amber-200'
                    : 'text-amber-500 hover:text-amber-600'
                  : isActive
                  ? 'text-txt-inverse/70 hover:text-txt-inverse'
                  : 'text-txt-muted/60 hover:text-txt-primary'
              }`}
            >
              <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`} />
            </button>
          </div>
        );
      })}
    </div>
  );

  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div
        data-testid="timeframe-popover"
        className="fx-thin-scrollbar absolute top-full right-0 mt-1.5 z-40 w-56 max-h-[75vh] overflow-y-auto bg-surface border border-border-def rounded-xl shadow-2xl p-1.5 flex flex-col gap-2 text-left"
      >
        {/* Saved Custom Timeframes */}
        {customTimeframes.length > 0 && (
          <div>
            <div className="text-txt-muted text-[10px] font-bold uppercase tracking-wider px-2 py-1">
              Custom
            </div>
            {renderList(
              customTimeframes.map((tf) => ({ label: tf, value: tf, group: 'custom' })),
              true
            )}
          </div>
        )}

        <div>
          <div className="text-txt-muted text-[10px] font-bold uppercase tracking-wider px-2 py-1">
            Minutes
          </div>
          {renderList(minutes)}
        </div>

        <div>
          <div className="text-txt-muted text-[10px] font-bold uppercase tracking-wider px-2 py-1">
            Hours
          </div>
          {renderList(hours)}
        </div>

        <div>
          <div className="text-txt-muted text-[10px] font-bold uppercase tracking-wider px-2 py-1">
            Days &amp; Above
          </div>
          {renderList(days)}
        </div>

        {/* Custom Interval Creator (bottom of dropdown, custom themed Select) */}
        <div className="border-t border-border-sub pt-1.5 mt-0.5 sticky bottom-0 bg-surface">
          {!showCustomForm ? (
            <button
              type="button"
              data-testid="add-custom-timeframe-btn"
              onClick={() => setShowCustomForm(true)}
              className="w-full px-2.5 py-1.5 rounded-lg flex items-center gap-1.5 text-xs font-semibold text-accent hover:bg-surface-hover transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add custom interval…</span>
            </button>
          ) : (
            <div className="p-1.5 flex flex-col gap-1.5 bg-surface-elevated/60 rounded-lg border border-border-sub">
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={customValue}
                  onChange={(e) => setCustomValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleCreateCustom();
                    }
                  }}
                  aria-label="Custom interval value"
                  className="w-14 h-7 px-2 rounded-md bg-surface border border-border-def focus:border-accent text-xs font-semibold text-txt-primary outline-none"
                />
                <div className="flex-1 min-w-0">
                  <Select<TimeframeUnit>
                    value={customUnit}
                    onChange={(val) => setCustomUnit(val)}
                    options={CUSTOM_UNIT_OPTIONS.map((opt) => ({
                      value: opt.value,
                      label: opt.label,
                    }))}
                    placement="top"
                    className="!h-7 w-full px-2 text-xs font-semibold"
                    menuClassName="min-w-[84px]"
                  />
                </div>
                <button
                  type="button"
                  disabled={!customPreview.valid}
                  onClick={handleCreateCustom}
                  className="h-7 px-2.5 rounded-md bg-accent hover:bg-accent-hover disabled:opacity-45 text-txt-inverse text-[11px] font-semibold cursor-pointer disabled:cursor-not-allowed shrink-0"
                >
                  Add
                </button>
              </div>
              <div className="text-[10px] px-0.5 leading-tight">
                {customPreview.valid ? (
                  <span className="text-txt-muted">
                    <span className="font-semibold text-txt-primary">{customPreview.label}</span>{' '}
                    {customPreview.isCustom && customPreview.source
                      ? `→ built from ${customPreview.source} data`
                      : '→ native MT5 interval'}
                  </span>
                ) : (
                  <span className="text-status-error">{customPreview.error}</span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
};
