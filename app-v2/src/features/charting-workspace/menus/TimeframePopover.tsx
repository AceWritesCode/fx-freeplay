import React from 'react';
import { Star } from 'lucide-react';
import type { TimeframePreset } from '../types/workspace';
import { HEADER_TIMEFRAMES, PRESET_TIMEFRAMES } from '../state/workspaceDefaults';

export const FAVORITE_TIMEFRAMES_KEY = 'fx_v2_favorite_timeframes';

const VALID_TIMEFRAMES = new Set<string>(PRESET_TIMEFRAMES.map((t) => t.value));

export function loadFavoriteTimeframes(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return [...HEADER_TIMEFRAMES];
    }
    const raw = window.localStorage.getItem(FAVORITE_TIMEFRAMES_KEY);
    if (raw === null) {
      return [...HEADER_TIMEFRAMES].filter((tf) => VALID_TIMEFRAMES.has(tf));
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...HEADER_TIMEFRAMES];
    return Array.from(
      new Set(parsed.filter((v): v is string => typeof v === 'string' && VALID_TIMEFRAMES.has(v)))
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
  onSelectTimeframe: (tf: string) => void;
  onToggleFavorite: (tf: string) => void;
  onClose: () => void;
}

export const TimeframePopover: React.FC<TimeframePopoverProps> = ({
  activeTimeframe,
  favoriteTimeframes,
  onSelectTimeframe,
  onToggleFavorite,
  onClose,
}) => {
  const favoriteSet = new Set(favoriteTimeframes);
  const minutes = PRESET_TIMEFRAMES.filter((t) => t.group === 'minutes');
  const hours = PRESET_TIMEFRAMES.filter((t) => t.group === 'hours');
  const days = PRESET_TIMEFRAMES.filter((t) => t.group === 'days');

  const renderList = (items: TimeframePreset[]) => (
    <div className="flex flex-col gap-0.5">
      {items.map((tf) => {
        const isActive = activeTimeframe === tf.value;
        const isFav = favoriteSet.has(tf.value);
        return (
          <div
            key={tf.value}
            className={`w-full rounded-lg flex items-center transition-all ${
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
              className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-semibold text-left cursor-pointer truncate"
            >
              {tf.label}
            </button>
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
        className="absolute top-full right-0 mt-1.5 z-40 w-48 max-h-[70vh] overflow-y-auto bg-surface border border-border-def rounded-xl shadow-2xl p-1.5 flex flex-col gap-2 text-left"
      >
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
      </div>
    </>
  );
};
