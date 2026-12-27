import React from 'react';
import { ChartStyleIcon } from '../components/ToolIcons';
import { CHART_STYLES } from '../state/workspaceDefaults';
import type { ChartStyle } from '../types/workspace';

interface ChartTypePopoverProps {
  activeStyle: ChartStyle;
  onSelectStyle: (style: ChartStyle) => void;
  onClose: () => void;
}

export const ChartTypePopover: React.FC<ChartTypePopoverProps> = ({
  activeStyle,
  onSelectStyle,
  onClose,
}) => {
  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div className="absolute top-full left-0 mt-1.5 z-40 w-44 bg-surface border border-border-def rounded-xl shadow-2xl p-1.5 flex flex-col gap-0.5 text-left">
        <div className="text-txt-muted text-[10px] font-bold uppercase tracking-wider px-2 py-1">
          Chart Style
        </div>
        {CHART_STYLES.map((opt) => {
          const isSelected = activeStyle === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => {
                onSelectStyle(opt.value);
                onClose();
              }}
              className={`w-full px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-2.5 transition-all cursor-pointer ${
                isSelected
                  ? 'bg-accent text-txt-inverse shadow-sm'
                  : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
              }`}
            >
              <ChartStyleIcon styleType={opt.value} className="w-4 h-4 shrink-0" />
              <span className="flex-1 text-left">{opt.label}</span>
              {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-txt-inverse shrink-0" />}
            </button>
          );
        })}
      </div>
    </>
  );
};
