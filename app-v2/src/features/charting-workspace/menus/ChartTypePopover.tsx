import React from 'react';
import { Star } from 'lucide-react';
import { ChartStyleIcon } from '../components/ToolIcons';
import { CHART_STYLES } from '../state/workspaceDefaults';
import type { ChartStyle } from '../types/workspace';

export const FAVORITE_CHART_STYLES_KEY = 'fx_v2_favorite_chart_styles';

const VALID_STYLES = new Set<ChartStyle>(CHART_STYLES.map((opt) => opt.value));

export function loadFavoriteChartStyles(): ChartStyle[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(FAVORITE_CHART_STYLES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(parsed.filter((v): v is ChartStyle => typeof v === 'string' && VALID_STYLES.has(v as ChartStyle)))
    );
  } catch {
    return [];
  }
}

export function saveFavoriteChartStyles(styles: ChartStyle[]): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(FAVORITE_CHART_STYLES_KEY, JSON.stringify(styles));
    }
  } catch {
    // Ignore localStorage write failures
  }
}

interface ChartTypePopoverProps {
  activeStyle: ChartStyle;
  favoriteStyles: ChartStyle[];
  onSelectStyle: (style: ChartStyle) => void;
  onToggleFavorite: (style: ChartStyle) => void;
  onClose: () => void;
}

export const ChartTypePopover: React.FC<ChartTypePopoverProps> = ({
  activeStyle,
  favoriteStyles,
  onSelectStyle,
  onToggleFavorite,
  onClose,
}) => {
  const favoriteSet = new Set(favoriteStyles);

  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div className="absolute top-full left-0 mt-1.5 z-40 w-48 bg-surface border border-border-def rounded-xl shadow-2xl p-1.5 flex flex-col gap-0.5 text-left">
        <div className="text-txt-muted text-[10px] font-bold uppercase tracking-wider px-2 py-1">
          Chart Style
        </div>
        {CHART_STYLES.map((opt) => {
          const isSelected = activeStyle === opt.value;
          const isFav = favoriteSet.has(opt.value);
          return (
            <div
              key={opt.value}
              className={`w-full rounded-lg flex items-center transition-all ${
                isSelected
                  ? 'bg-accent text-txt-inverse shadow-sm'
                  : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  onSelectStyle(opt.value);
                  onClose();
                }}
                className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-semibold flex items-center gap-2.5 cursor-pointer"
              >
                <ChartStyleIcon styleType={opt.value} className="w-[18px] h-[18px] shrink-0" />
                <span className="flex-1 text-left truncate">{opt.label}</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFavorite(opt.value);
                }}
                title={isFav ? `Remove ${opt.label} from favorites` : `Add ${opt.label} to favorites`}
                aria-label={isFav ? `Remove ${opt.label} from favorites` : `Add ${opt.label} to favorites`}
                aria-pressed={isFav}
                className={`p-1.5 mr-1 rounded-md transition-colors cursor-pointer shrink-0 ${
                  isFav
                    ? isSelected
                      ? 'text-amber-300 hover:text-amber-200'
                      : 'text-amber-500 hover:text-amber-600'
                    : isSelected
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
    </>
  );
};
