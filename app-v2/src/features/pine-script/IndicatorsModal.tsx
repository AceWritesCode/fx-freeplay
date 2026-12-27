import React, { useEffect, useState } from 'react';
import { nativeIndicatorDescriptors, type IndicatorHandle } from '@luxalgo/vela';
import {
  AlertCircle,
  BookOpen,
  Code2,
  FlaskConical,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  pineScriptsRepository,
} from '@v2/persistence/pineScriptsRepository';
import type { PersistedPineScript } from '@v2/persistence/schema';
import { PINE_EXAMPLE_SCRIPTS } from './pineExamples';
import {
  associateIndicatorScriptId,
  persistChartIndicators,
  type IndicatorChartLike,
} from './indicatorBridge';

type ModalTab = 'builtin' | 'my_scripts' | 'examples';

interface IndicatorsModalProps {
  isOpen: boolean;
  chart: unknown;
  chartKey: string;
  onClose: () => void;
  onAdded?: (title: string) => void;
  onOpenPineEditor?: (req: { mode: 'new' } | { mode: 'script'; script: PersistedPineScript }) => void;
}

function resolveDescriptorText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'default' in value) {
    return String((value as { default?: unknown }).default ?? '');
  }
  return String(value ?? '');
}

export const IndicatorsModal: React.FC<IndicatorsModalProps> = ({
  isOpen,
  chart,
  chartKey,
  onClose,
  onAdded,
  onOpenPineEditor,
}) => {
  const [tab, setTab] = useState<ModalTab>('builtin');
  const [query, setQuery] = useState('');
  const [myScripts, setMyScripts] = useState<PersistedPineScript[]>([]);
  const [loadingScripts, setLoadingScripts] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);

  const [builtInStudies, setBuiltInStudies] = useState<
    Array<{
      type: string;
      title: string;
      shortTitle?: string;
      overlay: boolean;
      present?: boolean;
      supported?: boolean;
    }>
  >([]);

  const loadBuiltInStudies = async () => {
    const readFromRegistry = () => {
      try {
        return nativeIndicatorDescriptors()
          .map((d) => ({
            type: d.type,
            title: resolveDescriptorText(d.title),
            shortTitle: d.shortTitle ? resolveDescriptorText(d.shortTitle) : undefined,
            overlay: Boolean(d.overlay),
            supported: true,
            present: false,
          }))
          .sort((a, b) => a.title.localeCompare(b.title));
      } catch {
        return [];
      }
    };

    const registryList = readFromRegistry();
    const chartAny = chart as {
      availableNativeIndicators?: () => Promise<
        Array<{ type: string; title: string; supported: boolean; present: boolean }>
      >;
    } | null;

    if (typeof chartAny?.availableNativeIndicators === 'function') {
      try {
        const liveList = await chartAny.availableNativeIndicators();
        if (Array.isArray(liveList) && liveList.length > 0) {
          const metaByType = new Map(registryList.map((r) => [r.type, r]));
          const merged = liveList
            .filter((item) => item.supported !== false)
            .map((item) => {
              const meta = metaByType.get(item.type);
              return {
                type: item.type,
                title: item.title || meta?.title || item.type,
                shortTitle: meta?.shortTitle,
                overlay: meta ? meta.overlay : item.type !== 'volume',
                supported: item.supported,
                present: item.present,
              };
            })
            .sort((a, b) => {
              // Pin Volume right at the top of basic built-ins if query is empty
              if (a.type === 'volume') return -1;
              if (b.type === 'volume') return 1;
              return a.title.localeCompare(b.title);
            });
          setBuiltInStudies(merged);
          return;
        }
      } catch {
        /* fall back to registryList */
      }
    }

    const sorted = [...registryList].sort((a, b) => {
      if (a.type === 'volume') return -1;
      if (b.type === 'volume') return 1;
      return a.title.localeCompare(b.title);
    });
    setBuiltInStudies(sorted);
  };

  const loadScripts = async () => {
    setLoadingScripts(true);
    try {
      const list = await pineScriptsRepository.listScripts();
      setMyScripts(list);
    } finally {
      setLoadingScripts(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    void loadBuiltInStudies();
    void loadScripts();
  }, [isOpen, chart]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const q = query.trim().toLowerCase();

  const filteredBuiltIn = builtInStudies.filter((s) => {
    if (!q) return true;
    return (
      s.title.toLowerCase().includes(q) ||
      s.type.toLowerCase().includes(q) ||
      (s.shortTitle?.toLowerCase().includes(q) ?? false)
    );
  });

  const filteredScripts = myScripts.filter((s) => {
    if (!q) return true;
    return s.name.toLowerCase().includes(q) || s.kind.toLowerCase().includes(q);
  });

  const filteredExamples = PINE_EXAMPLE_SCRIPTS.filter((ex) => {
    if (!q) return true;
    return (
      ex.name.toLowerCase().includes(q) ||
      ex.description.toLowerCase().includes(q) ||
      ex.kind.toLowerCase().includes(q)
    );
  });

  const addBuiltIn = (type: string, title: string) => {
    setErrorMsg(null);
    const c = chart as IndicatorChartLike | null;
    if (!c?.addNativeIndicator) {
      setErrorMsg('Active chart is not ready to add indicators yet.');
      return;
    }
    try {
      const handle: IndicatorHandle | null = c.addNativeIndicator(type);
      if (handle) {
        persistChartIndicators(chartKey, c);
        onAdded?.(title);
        onClose();
      } else {
        setErrorMsg(`Could not add "${title}" to the chart.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const runPineSource = async (
    idKey: string,
    title: string,
    source: string,
    scriptId?: string
  ) => {
    setErrorMsg(null);
    const c = chart as IndicatorChartLike | null;
    if (!c || (typeof c.runIndicator !== 'function' && typeof c.addIndicator !== 'function')) {
      setErrorMsg('Active chart does not expose Pine Script execution yet.');
      return;
    }
    setRunningId(idKey);
    try {
      if (typeof c.runIndicator === 'function') {
        const res = await c.runIndicator(source);
        if (!res.ok) {
          setErrorMsg(res.error?.message || `Failed to compile or run "${title}".`);
          return;
        }
        if (res.handle && scriptId) {
          associateIndicatorScriptId(c, res.handle.id, scriptId);
        }
      } else if (typeof c.addIndicator === 'function') {
        const handle = c.addIndicator(source);
        if (handle && scriptId) {
          associateIndicatorScriptId(c, handle.id, scriptId);
        }
      }
      persistChartIndicators(chartKey, c);
      onAdded?.(title);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningId(null);
    }
  };

  const handleToggleFav = async (id: string) => {
    const updated = await pineScriptsRepository.toggleFavorite(id);
    if (!updated) return;
    await loadScripts();
  };

  const handleDeleteScript = async (id: string) => {
    await pineScriptsRepository.deleteScript(id);
    setMyScripts((prev) => prev.filter((s) => s.id !== id));
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Indicators and Pine Scripts"
        className="w-full max-w-2xl h-[70vh] max-h-[620px] rounded-xl bg-surface border border-border-def flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-sub shrink-0">
          <div className="flex items-center gap-2">
            <Code2 className="w-4 h-4 text-accent" />
            <h2 className="text-sm font-bold text-txt-primary">Indicators & Pine Scripts</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer"
            aria-label="Close Indicators dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search + Tabs */}
        <div className="px-4 pt-3 pb-2 border-b border-border-sub flex flex-col gap-2.5 shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-txt-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search indicators or Pine scripts..."
              className="w-full h-8 pl-8 pr-3 rounded-lg bg-app-bg border border-border-def text-xs text-txt-primary placeholder:text-txt-muted outline-none focus:border-accent"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 bg-surface-elevated p-0.5 rounded-lg border border-border-sub">
              <button
                type="button"
                onClick={() => setTab('builtin')}
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  tab === 'builtin'
                    ? 'bg-surface text-txt-primary'
                    : 'text-txt-muted hover:text-txt-primary'
                }`}
              >
                Built-in ({builtInStudies.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('my_scripts')}
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  tab === 'my_scripts'
                    ? 'bg-surface text-txt-primary'
                    : 'text-txt-muted hover:text-txt-primary'
                }`}
              >
                My Scripts ({myScripts.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('examples')}
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  tab === 'examples'
                    ? 'bg-surface text-txt-primary'
                    : 'text-txt-muted hover:text-txt-primary'
                }`}
              >
                Examples ({PINE_EXAMPLE_SCRIPTS.length})
              </button>
            </div>

            {tab === 'my_scripts' && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPineEditor?.({ mode: 'new' });
                }}
                className="h-7 px-2.5 rounded-lg bg-accent hover:bg-accent/90 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Open Pine Editor
              </button>
            )}
          </div>
        </div>

        {/* Error banner */}
        {errorMsg && (
          <div className="mx-4 mt-2.5 px-3 py-2 rounded-lg bg-status-error/10 border border-status-error/30 text-status-error text-xs flex items-start gap-2 shrink-0">
            <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span className="break-words">{errorMsg}</span>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3">
          {tab === 'builtin' && (
            <div className="space-y-1">
              {filteredBuiltIn.length === 0 ? (
                <div className="py-12 text-center text-xs text-txt-muted">
                  No built-in indicators match "{query}".
                </div>
              ) : (
                filteredBuiltIn.map((study) => (
                  <button
                    key={study.type}
                    type="button"
                    onClick={() => addBuiltIn(study.type, study.title)}
                    className="w-full px-3 py-2 rounded-lg hover:bg-surface-hover flex items-center justify-between text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-txt-primary truncate">
                        {study.title}
                      </div>
                      <div className="text-[10px] text-txt-muted">
                        {study.overlay ? 'Overlay on price' : 'Separate pane'} · Native
                      </div>
                    </div>
                    <span
                      className={`text-[10px] font-semibold px-2 py-0.5 rounded shrink-0 ${
                        study.present && study.type === 'volume'
                          ? 'bg-accent/15 text-accent'
                          : 'bg-surface-elevated text-txt-secondary'
                      }`}
                    >
                      {study.present && study.type === 'volume' ? 'Added' : 'Add'}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}

          {tab === 'my_scripts' && (
            <div className="space-y-3">
              {loadingScripts ? (
                <div className="py-12 text-center text-xs text-txt-muted">Loading scripts...</div>
              ) : filteredScripts.length === 0 ? (
                <div className="py-12 text-center text-xs text-txt-muted space-y-2">
                  <BookOpen className="w-7 h-7 mx-auto opacity-40" />
                  <p>No saved Pine scripts yet. Click "New Script" or try an Example.</p>
                </div>
              ) : (
                <div className="space-y-1">
                  {filteredScripts.map((script) => (
                    <div
                      key={script.id}
                      className="group px-3 py-2 rounded-lg hover:bg-surface-hover flex items-center justify-between gap-2 transition-colors"
                    >
                      <button
                        type="button"
                        disabled={runningId !== null}
                        onClick={() =>
                          void runPineSource(script.id, script.name, script.source, script.id)
                        }
                        className="flex-1 min-w-0 text-left cursor-pointer disabled:opacity-50"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-txt-primary truncate">
                            {script.name}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/10 text-accent font-medium shrink-0">
                            v{script.pineVersion}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-elevated text-txt-muted shrink-0">
                            {script.kind === 'strategy' ? 'Strategy' : 'Indicator'}
                          </span>
                        </div>
                        <div className="text-[10px] text-txt-muted mt-0.5">
                          {script.overlay ? 'Overlay on price' : 'Separate pane'} ·{' '}
                          {runningId === script.id ? 'Running...' : 'Click to add to chart'}
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        {onOpenPineEditor && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenPineEditor({ mode: 'script', script });
                            }}
                            title="Edit in Pine Editor"
                            className="p-1.5 rounded-md text-txt-muted hover:text-accent opacity-0 group-hover:opacity-100 cursor-pointer"
                          >
                            <Code2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleToggleFav(script.id)}
                          title={script.isFavorite ? 'Unfavorite' : 'Favorite'}
                          className={`p-1.5 rounded-md cursor-pointer ${
                            script.isFavorite
                              ? 'text-amber-400'
                              : 'text-txt-muted hover:text-txt-primary opacity-0 group-hover:opacity-100'
                          }`}
                        >
                          <Star
                            className="w-3.5 h-3.5"
                            fill={script.isFavorite ? 'currentColor' : 'none'}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteScript(script.id)}
                          title="Delete script"
                          className="p-1.5 rounded-md text-txt-muted hover:text-status-error opacity-0 group-hover:opacity-100 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'examples' && (
            <div className="space-y-1.5">
              {filteredExamples.map((ex) => (
                <div
                  key={ex.id}
                  className="px-3 py-2.5 rounded-lg border border-border-sub hover:border-border-def bg-surface-elevated/40 hover:bg-surface-hover flex items-center justify-between gap-3 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <FlaskConical className="w-3.5 h-3.5 text-accent shrink-0" />
                      <span className="text-xs font-semibold text-txt-primary truncate">
                        {ex.name}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-elevated text-txt-muted shrink-0">
                        {ex.kind === 'strategy' ? 'Strategy' : 'Indicator'} · v{ex.pineVersion}
                      </span>
                    </div>
                    <p className="text-[11px] text-txt-muted mt-0.5">{ex.description}</p>
                  </div>

                  <button
                    type="button"
                    disabled={runningId !== null}
                    onClick={() => void runPineSource(ex.id, ex.name, ex.source)}
                    className="px-3 py-1.5 rounded-lg bg-accent hover:bg-accent/90 text-white text-xs font-semibold shrink-0 disabled:opacity-50 cursor-pointer"
                  >
                    {runningId === ex.id ? 'Running...' : 'Add'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
