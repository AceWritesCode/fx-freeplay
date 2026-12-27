import React from 'react';
import type { TimeframePreset } from '../types/workspace';
import { PRESET_TIMEFRAMES } from '../state/workspaceDefaults';

interface TimeframePopoverProps {
  activeTimeframe: string;
  onSelectTimeframe: (tf: string) => void;
  onClose: () => void;
}

export const TimeframePopover: React.FC<TimeframePopoverProps> = ({
  activeTimeframe,
  onSelectTimeframe,
  onClose,
}) => {
  const minutes = PRESET_TIMEFRAMES.filter((t) => t.group === 'minutes');
  const hours = PRESET_TIMEFRAMES.filter((t) => t.group === 'hours');
  const days = PRESET_TIMEFRAMES.filter((t) => t.group === 'days');

  const renderGrid = (items: TimeframePreset[]) => (
    <div className="grid grid-cols-4 gap-1">
      {items.map((tf) => {
        const isActive = activeTimeframe === tf.value;
        return (
          <button
            key={tf.value}
            type="button"
            data-testid={`timeframe-option-${tf.value}`}
            onClick={() => {
              onSelectTimeframe(tf.value);
              onClose();
            }}
            className={`px-2 py-1 rounded text-xs font-semibold text-center transition-all cursor-pointer ${
              isActive
                ? 'bg-accent text-txt-inverse shadow-sm'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
          >
            {tf.label}
          </button>
        );
      })}
    </div>
  );

  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div
        data-testid="timeframe-popover"
        className="absolute top-full right-0 mt-1.5 z-40 w-64 bg-surface border border-border-def rounded-xl shadow-2xl p-3 flex flex-col gap-3 text-left"
      >
        <div>
          <div className="text-txt-muted text-[10px] font-bold uppercase tracking-wider mb-1.5">
            Minutes
          </div>
          {renderGrid(minutes)}
        </div>

        <div>
          <div className="text-txt-muted text-[10px] font-bold uppercase tracking-wider mb-1.5">
            Hours
          </div>
          {renderGrid(hours)}
        </div>

        <div>
          <div className="text-txt-muted text-[10px] font-bold uppercase tracking-wider mb-1.5">
            Days &amp; Above
          </div>
          {renderGrid(days)}
        </div>
      </div>
    </>
  );
};
