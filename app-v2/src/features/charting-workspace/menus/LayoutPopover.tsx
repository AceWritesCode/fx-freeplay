import React, { useMemo } from 'react';
import { Tooltip } from '@v2/features/common/Tooltip';
import {
  TRADING_VIEW_ROWS,
  resolveLayoutDefinition,
} from '../layout/tradingViewLayouts';
import type { LayoutType, SyncOptions } from '../types/workspace';

export const LayoutIcon: React.FC<{ svg: string; className?: string }> = React.memo(
  ({ svg, className }) => {
    const html = useMemo(() => ({ __html: svg }), [svg]);
    return (
      <span
        className={
          className ??
          'pointer-events-none inline-flex items-center justify-center shrink-0 [&>svg]:w-[21px] [&>svg]:h-[19px] [&>svg]:shrink-0 [&>svg]:pointer-events-none'
        }
        dangerouslySetInnerHTML={html}
      />
    );
  }
);

function InfoIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 18 18"
      width="14"
      height="14"
      fill="currentColor"
      className={`pointer-events-none ${className ?? ''}`}
    >
      <path d="M9 17A8 8 0 1 0 9 1a8 8 0 0 0 0 16Zm1-12a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM8.5 9.5H7V8h3v6H8.5V9.5Z" />
    </svg>
  );
}

interface LayoutPopoverProps {
  layoutType: LayoutType;
  sync: SyncOptions;
  isLayoutUnlocked?: boolean;
  onSelectLayout: (layout: LayoutType) => void;
  onToggleSync?: (key: keyof SyncOptions) => void;
  onToggleUnlockLayout?: () => void;
  onClose: () => void;
}

interface SyncItemConfig {
  key: keyof SyncOptions;
  label: string;
  supported: boolean;
  tooltip: string;
}

const SYNC_ITEMS: SyncItemConfig[] = [
  {
    key: 'symbol',
    label: 'Symbol',
    supported: true,
    tooltip: 'Symbol changes on all charts within the layout',
  },
  {
    key: 'interval',
    label: 'Interval',
    supported: true,
    tooltip: 'Interval changes on all charts within the layout',
  },
  {
    key: 'crosshair',
    label: 'Crosshair',
    supported: true,
    tooltip: 'Crosshair is synced across all charts within the layout',
  },
  {
    key: 'drawings',
    label: 'Drawings',
    supported: true,
    tooltip: 'Drawings are synced across all charts within the layout',
  },
  {
    key: 'time',
    label: 'Time',
    supported: true,
    tooltip: 'When a chart is clicked, all charts within the layout display the same point of time',
  },
  {
    key: 'dateRange',
    label: 'Date range',
    supported: true,
    tooltip: 'Date range changes on all charts within the layout',
  },
];

export const LayoutPopover: React.FC<LayoutPopoverProps> = React.memo(({
  layoutType,
  sync,
  isLayoutUnlocked,
  onSelectLayout,
  onToggleSync,
  onToggleUnlockLayout,
  onClose,
}) => {
  const currentDef = resolveLayoutDefinition(layoutType);

  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} />
      <div className="absolute right-0 top-full mt-1.5 z-40 w-[334px] bg-surface border border-border-def rounded-xl shadow-2xl p-2.5 flex flex-col text-txt-primary select-none">
        {/* Layout Rows */}
        <div className="flex flex-col gap-0.5">
          {TRADING_VIEW_ROWS.map((row) => (
            <div key={row.chartCount} className="flex items-center h-[25px]">
              <span className="w-5 text-[11px] font-medium text-txt-muted/70 text-right pr-2 select-none shrink-0 leading-none">
                {row.chartCount}
              </span>
              <div className="flex items-center gap-[3px] flex-nowrap">
                {row.items.map((lay) => {
                  const isSelected = currentDef.id === lay.id;
                  return (
                    <button
                      key={lay.id}
                      type="button"
                      data-qa-id={`layouts-list-item-${lay.qaId}`}
                      title={`${lay.chartCount} charts (${lay.id})`}
                      onClick={() => {
                        onSelectLayout(lay.id);
                        onClose();
                      }}
                      className={`w-[26px] h-[23px] rounded flex items-center justify-center transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-accent/20 border border-accent text-accent shadow-sm'
                          : 'border border-transparent hover:border-border-def/60 hover:bg-surface-elevated text-txt-muted hover:text-txt-primary'
                      }`}
                    >
                      <LayoutIcon svg={lay.svg} />
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Separator */}
        <div className="my-2 h-px bg-border-sub/60" />

        {/* Unlock Layout Setting */}
        <div className="pb-1">
          <div
            className="flex items-center justify-between py-1 px-1 rounded hover:bg-surface-elevated/40 transition-colors cursor-pointer"
            onClick={onToggleUnlockLayout}
          >
            <div className="flex items-center gap-1.5 select-none">
              <span className="text-[12px] font-medium text-txt-secondary">
                Unlock layout
              </span>
              <span
                title="Allows dragging borders between charts to resize width and height with weak snapping"
                className="cursor-help text-txt-muted/60 hover:text-txt-muted transition-colors"
              >
                <InfoIcon className="w-3.5 h-3.5" />
              </span>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={Boolean(isLayoutUnlocked)}
              onClick={(e) => {
                e.stopPropagation();
                onToggleUnlockLayout?.();
              }}
              className={`w-7 h-4 rounded-full relative transition-colors border ${
                isLayoutUnlocked
                  ? 'bg-accent border-accent cursor-pointer'
                  : 'bg-surface-elevated border-border-def hover:border-border-sub cursor-pointer'
              }`}
            >
              <span
                className={`block w-2.5 h-2.5 rounded-full transition-transform ${
                  isLayoutUnlocked ? 'bg-white translate-x-3.5' : 'bg-txt-muted translate-x-0.5'
                }`}
              />
            </button>
          </div>
        </div>

        {/* Separator */}
        <div className="mb-2 h-px bg-border-sub/60" />

        {/* Sync Controls */}
        <div>
          <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider px-1 pb-1">
            Sync in Layout
          </div>
          <div className="flex flex-col gap-0.5 text-xs">
            {SYNC_ITEMS.map(({ key, label, supported, tooltip }) => {
              const enabled = Boolean(sync[key]);
              return (
                <div
                  key={key}
                  className={`flex items-center justify-between py-1 px-1 rounded transition-colors ${
                    supported ? 'hover:bg-surface-elevated/40 cursor-pointer' : 'opacity-40 cursor-not-allowed'
                  }`}
                  onClick={() => {
                    if (supported) onToggleSync?.(key);
                  }}
                >
                  <div className="flex items-center gap-1.5 select-none">
                    <span className={`text-[12px] font-medium ${supported ? 'text-txt-secondary' : 'text-txt-muted'}`}>
                      {label}
                    </span>
                    <Tooltip text={tooltip}>
                      <span className="cursor-help text-txt-muted/60 hover:text-txt-muted transition-colors">
                        <InfoIcon className="w-3.5 h-3.5" />
                      </span>
                    </Tooltip>
                    {!supported && (
                      <span className="text-[9px] uppercase px-1 py-0.2 rounded bg-surface-elevated border border-border-sub/50 text-txt-muted/70">
                        Soon
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    role="switch"
                    disabled={!supported}
                    aria-checked={enabled}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (supported) onToggleSync?.(key);
                    }}
                    className={`w-7 h-4 rounded-full relative transition-colors border ${
                      !supported
                        ? 'bg-surface-elevated border-border-def cursor-not-allowed'
                        : enabled
                        ? 'bg-accent border-accent cursor-pointer'
                        : 'bg-surface-elevated border-border-def hover:border-border-sub cursor-pointer'
                    }`}
                  >
                    <span
                      className={`block w-2.5 h-2.5 rounded-full transition-transform ${
                        enabled ? 'bg-white translate-x-3.5' : 'bg-txt-muted translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
});
