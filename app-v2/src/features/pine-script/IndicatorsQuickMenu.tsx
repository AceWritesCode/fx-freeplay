import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, CloudUpload, FolderOpen } from 'lucide-react';
import { pineScriptsRepository } from '@v2/persistence/pineScriptsRepository';
import type { PersistedPineScript } from '@v2/persistence/schema';
import {
  associateIndicatorScriptId,
  persistChartIndicators,
  type IndicatorChartLike,
} from './indicatorBridge';
import {
  applyIndicatorTemplateToChart,
  getBuiltInTitleMap,
  loadFavoriteIndicators,
  loadIndicatorTemplates,
  type IndicatorTemplate,
} from './indicatorTemplatesStore';

type QuickTab = 'indicators' | 'templates';

export interface IndicatorsOpenOptions {
  tab?: 'favorites' | 'builtin' | 'my_scripts' | 'templates';
  showSaveTemplate?: boolean;
}

interface IndicatorsQuickMenuProps {
  chart: unknown;
  chartKey: string;
  onOpenIndicators: (opts?: IndicatorsOpenOptions) => void;
}

export const IndicatorsQuickMenu: React.FC<IndicatorsQuickMenuProps> = ({
  chart,
  chartKey,
  onOpenIndicators,
}) => {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<QuickTab>('indicators');
  const [favBuiltinIds, setFavBuiltinIds] = useState<string[]>([]);
  const [favScripts, setFavScripts] = useState<PersistedPineScript[]>([]);
  const [templates, setTemplates] = useState<IndicatorTemplate[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const builtInTitles = useMemo(() => getBuiltInTitleMap(), []);

  useEffect(() => {
    if (!open) return;
    setFavBuiltinIds(loadFavoriteIndicators().builtin);
    setTemplates(loadIndicatorTemplates());
    void pineScriptsRepository.listScripts().then((list) => {
      setFavScripts(list.filter((s) => Boolean(s.isFavorite)));
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const favIndicators = favScripts.filter((s) => s.kind !== 'strategy');
  const favStrategies = favScripts.filter((s) => s.kind === 'strategy');
  const hasAnyFav =
    favBuiltinIds.length > 0 || favIndicators.length > 0 || favStrategies.length > 0;

  const handleAddBuiltIn = (type: string) => {
    const c = chart as IndicatorChartLike | null;
    if (!c?.addNativeIndicator) return;
    try {
      const handle = c.addNativeIndicator(type);
      if (handle) persistChartIndicators(chartKey, c);
    } finally {
      setOpen(false);
    }
  };

  const handleRunScript = async (script: PersistedPineScript) => {
    const c = chart as IndicatorChartLike | null;
    if (!c) return;
    setBusyId(script.id);
    try {
      if (typeof c.runIndicator === 'function') {
        const res = await c.runIndicator(script.source);
        if (res.ok && res.handle) {
          associateIndicatorScriptId(c, res.handle.id, script.id);
        }
      } else if (typeof c.addIndicator === 'function') {
        const handle = c.addIndicator(script.source);
        if (handle) {
          associateIndicatorScriptId(c, handle.id, script.id);
        }
      }
      persistChartIndicators(chartKey, c);
    } finally {
      setBusyId(null);
      setOpen(false);
    }
  };

  const handleApplyTemplate = async (tpl: IndicatorTemplate) => {
    setBusyId(tpl.id);
    try {
      await applyIndicatorTemplateToChart(chart, chartKey, tpl);
    } finally {
      setBusyId(null);
      setOpen(false);
    }
  };

  return (
    <div ref={wrapRef} className="relative flex items-center shrink-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`h-8 w-6 rounded-lg border flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
          open
            ? 'bg-surface-hover border-border-def text-txt-primary'
            : 'border-transparent hover:border-border-def text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
        }`}
        title="Favorite indicators & templates"
        aria-label="Favorite indicators and templates"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <ChevronDown
          className={`w-3.5 h-3.5 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute left-0 top-full mt-1.5 w-64 rounded-xl bg-modal-bg border border-border-def shadow-2xl p-2 z-[90] flex flex-col gap-2"
        >
          {/* Segmented Tabs matching reference screenshot */}
          <div className="grid grid-cols-2 p-0.5 rounded-lg bg-surface border border-border-sub gap-0.5">
            <button
              type="button"
              onClick={() => setTab('indicators')}
              className={`h-7 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                tab === 'indicators'
                  ? 'bg-modal-bg text-txt-primary shadow-xs'
                  : 'text-txt-muted hover:text-txt-primary'
              }`}
            >
              Indicators
            </button>
            <button
              type="button"
              onClick={() => setTab('templates')}
              className={`h-7 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                tab === 'templates'
                  ? 'bg-modal-bg text-txt-primary shadow-xs'
                  : 'text-txt-muted hover:text-txt-primary'
              }`}
            >
              Templates
            </button>
          </div>

          {tab === 'indicators' ? (
            <div className="max-h-80 overflow-y-auto flex flex-col gap-1 pr-0.5">
              {!hasAnyFav ? (
                <div className="px-2 py-5 text-center text-[11px] text-txt-muted space-y-2">
                  <p>No favorite indicators yet.</p>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onOpenIndicators({ tab: 'builtin' });
                    }}
                    className="text-accent hover:underline font-semibold cursor-pointer"
                  >
                    Browse indicators
                  </button>
                </div>
              ) : (
                <>
                  {(favBuiltinIds.length > 0 || favIndicators.length > 0) && (
                    <div className="flex flex-col gap-0.5">
                      <div className="px-2 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-txt-muted">
                        Favorite Indicators
                      </div>
                      {favBuiltinIds.map((type) => {
                        const title = builtInTitles.get(type) ?? type;
                        return (
                          <button
                            key={`fav-b-${type}`}
                            type="button"
                            onClick={() => handleAddBuiltIn(type)}
                            className="w-full px-2 py-1.5 rounded-lg text-left text-xs font-medium text-txt-primary hover:bg-surface-hover truncate transition-colors cursor-pointer"
                          >
                            {title}
                          </button>
                        );
                      })}
                      {favIndicators.map((script) => (
                        <button
                          key={`fav-s-${script.id}`}
                          type="button"
                          disabled={busyId !== null}
                          onClick={() => void handleRunScript(script)}
                          className="w-full px-2 py-1.5 rounded-lg text-left text-xs font-medium text-txt-primary hover:bg-surface-hover truncate transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {script.name}
                        </button>
                      ))}
                    </div>
                  )}

                  {favStrategies.length > 0 && (
                    <div className="flex flex-col gap-0.5 border-t border-border-sub mt-1 pt-1">
                      <div className="px-2 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-txt-muted">
                        Favorite Strategies
                      </div>
                      {favStrategies.map((script) => (
                        <button
                          key={`fav-st-${script.id}`}
                          type="button"
                          disabled={busyId !== null}
                          onClick={() => void handleRunScript(script)}
                          className="w-full px-2 py-1.5 rounded-lg text-left text-xs font-medium text-txt-primary hover:bg-surface-hover truncate transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {script.name}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-0.5 max-h-80 overflow-y-auto">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenIndicators({ tab: 'templates', showSaveTemplate: true });
                }}
                className="w-full px-2.5 py-2 rounded-lg text-left text-xs font-medium text-txt-primary hover:bg-surface-hover flex items-center gap-2.5 transition-colors cursor-pointer"
              >
                <CloudUpload className="w-4 h-4 text-txt-muted shrink-0" />
                <span>Save indicator template...</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenIndicators({ tab: 'templates', showSaveTemplate: false });
                }}
                className="w-full px-2.5 py-2 rounded-lg text-left text-xs font-medium text-txt-primary hover:bg-surface-hover flex items-center gap-2.5 transition-colors cursor-pointer"
              >
                <FolderOpen className="w-4 h-4 text-txt-muted shrink-0" />
                <span>Open template...</span>
              </button>

              {templates.length > 0 && (
                <>
                  <div className="h-px bg-border-sub my-1" />
                  <div className="px-2 pt-0.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-txt-muted">
                    Saved Templates
                  </div>
                  {templates.map((tpl) => (
                    <button
                      key={`q-tpl-${tpl.id}`}
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleApplyTemplate(tpl)}
                      className="w-full px-2.5 py-1.5 rounded-lg text-left text-xs font-medium text-txt-primary hover:bg-surface-hover flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <span className="truncate">{tpl.name}</span>
                      <span className="text-[10px] font-mono text-txt-muted shrink-0">
                        {tpl.indicators.length}
                      </span>
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
