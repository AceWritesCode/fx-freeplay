import React, { useEffect, useMemo, useState } from 'react';
import { nativeIndicatorDescriptors, type IndicatorHandle } from '@luxalgo/vela';
import {
  Activity,
  AlertCircle,
  BookOpen,
  Code2,
  FolderOpen,
  Plus,
  Save,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { pineScriptsRepository } from '@v2/persistence/pineScriptsRepository';
import type { PersistedChartIndicator, PersistedPineScript } from '@v2/persistence/schema';
import {
  associateIndicatorScriptId,
  persistChartIndicators,
  snapshotChartIndicators,
  type IndicatorChartLike,
} from './indicatorBridge';

type ModalTab = 'favorites' | 'builtin' | 'my_scripts' | 'templates';

const FAVORITES_STORAGE_KEY = 'fx_v2_favorite_indicators_v1';
const TEMPLATES_STORAGE_KEY = 'fx_v2_indicator_templates_v1';

interface FavoriteIndicatorStore {
  builtin: string[];
  templates: string[];
}

export interface IndicatorTemplate {
  id: string;
  name: string;
  createdAt: number;
  indicators: PersistedChartIndicator[];
}

function loadFavoriteStore(): FavoriteIndicatorStore {
  try {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return { builtin: [], templates: [] };
    const parsed = JSON.parse(raw) as Partial<FavoriteIndicatorStore>;
    return {
      builtin: Array.isArray(parsed.builtin) ? parsed.builtin.filter((x) => typeof x === 'string') : [],
      templates: Array.isArray(parsed.templates) ? parsed.templates.filter((x) => typeof x === 'string') : [],
    };
  } catch {
    return { builtin: [], templates: [] };
  }
}

function saveFavoriteStore(store: FavoriteIndicatorStore): void {
  try {
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(store));
  } catch {
    /* ignore storage quota/privacy errors */
  }
}

function loadTemplates(): IndicatorTemplate[] {
  try {
    const raw = localStorage.getItem(TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (t): t is IndicatorTemplate =>
        Boolean(t) &&
        typeof t.id === 'string' &&
        typeof t.name === 'string' &&
        Array.isArray(t.indicators)
    );
  } catch {
    return [];
  }
}

function saveTemplates(list: IndicatorTemplate[]): void {
  try {
    localStorage.setItem(TEMPLATES_STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* ignore storage quota/privacy errors */
  }
}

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
  const [favorites, setFavorites] = useState<FavoriteIndicatorStore>(() => loadFavoriteStore());
  const [templates, setTemplates] = useState<IndicatorTemplate[]>(() => loadTemplates());
  const [templateName, setTemplateName] = useState('');
  const [activeChartCount, setActiveChartCount] = useState(0);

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
    setFavorites(loadFavoriteStore());
    setTemplates(loadTemplates());
    setActiveChartCount(snapshotChartIndicators(chart).length);
    setTemplateName('');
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

  const builtinFavSet = useMemo(() => new Set(favorites.builtin), [favorites.builtin]);
  const templateFavSet = useMemo(() => new Set(favorites.templates), [favorites.templates]);

  const favoriteBuiltIn = useMemo(
    () => builtInStudies.filter((s) => builtinFavSet.has(s.type)),
    [builtInStudies, builtinFavSet]
  );
  const favoriteScripts = useMemo(
    () => myScripts.filter((s) => s.isFavorite),
    [myScripts]
  );
  const favoriteTemplates = useMemo(
    () => templates.filter((t) => templateFavSet.has(t.id)),
    [templates, templateFavSet]
  );
  const totalFavoritesCount =
    favoriteBuiltIn.length + favoriteScripts.length + favoriteTemplates.length;

  if (!isOpen) return null;

  const q = query.trim().toLowerCase();

  const matchBuiltIn = (s: (typeof builtInStudies)[number]) =>
    !q ||
    s.title.toLowerCase().includes(q) ||
    s.type.toLowerCase().includes(q) ||
    (s.shortTitle?.toLowerCase().includes(q) ?? false);

  const matchScript = (s: PersistedPineScript) =>
    !q || s.name.toLowerCase().includes(q) || s.kind.toLowerCase().includes(q);

  const matchTemplate = (tpl: IndicatorTemplate) =>
    !q ||
    tpl.name.toLowerCase().includes(q) ||
    tpl.indicators.some((i) => i.title.toLowerCase().includes(q));

  const filteredBuiltIn = builtInStudies.filter(matchBuiltIn);
  const filteredScripts = myScripts.filter(matchScript);
  const filteredTemplates = templates.filter(matchTemplate);

  const filteredFavBuiltIn = favoriteBuiltIn.filter(matchBuiltIn);
  const filteredFavScripts = favoriteScripts.filter(matchScript);
  const filteredFavTemplates = favoriteTemplates.filter(matchTemplate);
  const hasAnyFavMatch =
    filteredFavBuiltIn.length > 0 ||
    filteredFavScripts.length > 0 ||
    filteredFavTemplates.length > 0;

  const toggleBuiltInFavorite = (type: string) => {
    setFavorites((prev) => {
      const next = prev.builtin.includes(type)
        ? { ...prev, builtin: prev.builtin.filter((id) => id !== type) }
        : { ...prev, builtin: [...prev.builtin, type] };
      saveFavoriteStore(next);
      return next;
    });
  };

  const toggleTemplateFavorite = (id: string) => {
    setFavorites((prev) => {
      const next = prev.templates.includes(id)
        ? { ...prev, templates: prev.templates.filter((x) => x !== id) }
        : { ...prev, templates: [...prev.templates, id] };
      saveFavoriteStore(next);
      return next;
    });
  };

  const handleSaveTemplate = () => {
    setErrorMsg(null);
    const trimmed = templateName.trim();
    const currentIndicators = snapshotChartIndicators(chart);
    if (currentIndicators.length === 0) {
      setErrorMsg('Attach at least one indicator to the chart before saving a template.');
      return;
    }
    if (!trimmed) {
      setErrorMsg('Enter a name for the indicator template.');
      return;
    }

    const existingIdx = templates.findIndex(
      (t) => t.name.toLowerCase() === trimmed.toLowerCase()
    );
    const nextItem: IndicatorTemplate = {
      id: existingIdx >= 0 ? templates[existingIdx].id : `ind_tpl_${Date.now()}`,
      name: trimmed,
      createdAt: Date.now(),
      indicators: currentIndicators,
    };
    const nextList =
      existingIdx >= 0
        ? templates.map((t, i) => (i === existingIdx ? nextItem : t))
        : [nextItem, ...templates];
    setTemplates(nextList);
    saveTemplates(nextList);
    setTemplateName('');
    setActiveChartCount(currentIndicators.length);
  };

  const handleDeleteTemplate = (id: string) => {
    const nextList = templates.filter((t) => t.id !== id);
    setTemplates(nextList);
    saveTemplates(nextList);
    if (templateFavSet.has(id)) {
      const nextFavs = {
        ...favorites,
        templates: favorites.templates.filter((x) => x !== id),
      };
      setFavorites(nextFavs);
      saveFavoriteStore(nextFavs);
    }
  };

  const applyTemplate = async (tpl: IndicatorTemplate) => {
    setErrorMsg(null);
    const c = chart as IndicatorChartLike | null;
    if (!c) {
      setErrorMsg('Active chart is not ready to apply templates yet.');
      return;
    }
    setRunningId(tpl.id);
    const sorted = [...tpl.indicators].sort((a, b) => a.order - b.order);
    let addedCount = 0;
    const failures: string[] = [];

    try {
      for (const item of sorted) {
        try {
          if (item.nativeType && typeof c.addNativeIndicator === 'function') {
            const created = c.addNativeIndicator(item.nativeType, {
              inputs: item.inputs,
            });
            if (created) {
              if (item.props && Object.keys(item.props).length > 0) {
                created.setProps?.(item.props);
              }
              if (item.visible === false) {
                created.setVisible?.(false);
              }
              addedCount += 1;
            }
            continue;
          }

          let source = item.sourceSnapshot || '';
          if (item.scriptId) {
            const libScript = await pineScriptsRepository.getScript(item.scriptId);
            if (libScript?.source) {
              source = libScript.source;
            }
          }
          if (!source.trim()) {
            failures.push(item.title);
            continue;
          }

          if (typeof c.runIndicator === 'function') {
            const res = await c.runIndicator(source, {
              inputs: item.inputs,
              props: item.props,
              visible: item.visible,
            });
            if (res.ok) {
              if (res.handle && item.scriptId) {
                associateIndicatorScriptId(c, res.handle.id, item.scriptId);
              }
              addedCount += 1;
            } else {
              failures.push(item.title);
            }
          } else if (typeof c.addIndicator === 'function') {
            const created = c.addIndicator(source, {
              inputs: item.inputs,
              props: item.props,
              visible: item.visible,
            });
            if (created) {
              if (item.scriptId) {
                associateIndicatorScriptId(c, created.id, item.scriptId);
              }
              addedCount += 1;
            } else {
              failures.push(item.title);
            }
          }
        } catch {
          failures.push(item.title);
        }
      }

      persistChartIndicators(chartKey, c);
      if (failures.length > 0) {
        setErrorMsg(`Applied ${addedCount} indicator(s), failed: ${failures.join(', ')}.`);
      } else {
        onAdded?.(`${tpl.name} (${addedCount})`);
        onClose();
      }
    } finally {
      setRunningId(null);
    }
  };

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

  const handleToggleFavScript = async (id: string) => {
    const updated = await pineScriptsRepository.toggleFavorite(id);
    if (!updated) return;
    await loadScripts();
  };

  const handleDeleteScript = async (id: string) => {
    await pineScriptsRepository.deleteScript(id);
    setMyScripts((prev) => prev.filter((s) => s.id !== id));
  };

  const categories: Array<{
    id: ModalTab;
    label: string;
    count: number;
    Icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'favorites', label: 'Favorites', count: totalFavoritesCount, Icon: Star },
    { id: 'builtin', label: 'Built-in', count: builtInStudies.length, Icon: Activity },
    { id: 'my_scripts', label: 'My Scripts', count: myScripts.length, Icon: Code2 },
    { id: 'templates', label: 'Templates', count: templates.length, Icon: FolderOpen },
  ];

  const starClass = (isFav: boolean) =>
    `p-1.5 rounded-md cursor-pointer transition-colors shrink-0 ${
      isFav
        ? 'text-amber-400 hover:text-amber-500'
        : 'text-txt-muted/45 hover:text-amber-400'
    }`;

  const renderBuiltInRow = (study: (typeof builtInStudies)[number]) => {
    const isFav = builtinFavSet.has(study.type);
    return (
      <div
        key={`builtin-${study.type}`}
        className="group px-3 py-2 rounded-lg hover:bg-surface-hover flex items-center gap-2 transition-colors"
      >
        <button
          type="button"
          onClick={() => toggleBuiltInFavorite(study.type)}
          title={isFav ? 'Remove from Favorites' : 'Add to Favorites'}
          aria-label={isFav ? `Remove ${study.title} from favorites` : `Add ${study.title} to favorites`}
          className={starClass(isFav)}
        >
          <Star className="w-3.5 h-3.5" fill={isFav ? 'currentColor' : 'none'} />
        </button>

        <button
          type="button"
          onClick={() => addBuiltIn(study.type, study.title)}
          className="flex-1 min-w-0 flex items-center justify-between gap-3 text-left cursor-pointer"
        >
          <div className="min-w-0">
            <div className="text-xs font-semibold text-txt-primary truncate">{study.title}</div>
            <div className="text-[10px] text-txt-muted">
              {study.overlay ? 'Overlay on price' : 'Separate pane'} · Native
            </div>
          </div>
          <span
            className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-md border shrink-0 transition-colors ${
              study.present && study.type === 'volume'
                ? 'bg-accent/15 border-accent/40 text-accent'
                : 'bg-surface border-border-def text-txt-secondary group-hover:border-accent/50 group-hover:text-accent'
            }`}
          >
            {study.present && study.type === 'volume' ? 'Added' : 'Add'}
          </span>
        </button>
      </div>
    );
  };

  const renderScriptRow = (script: PersistedPineScript) => (
    <div
      key={`script-${script.id}`}
      className="group px-3 py-2 rounded-lg hover:bg-surface-hover flex items-center gap-2 transition-colors"
    >
      <button
        type="button"
        onClick={() => void handleToggleFavScript(script.id)}
        title={script.isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}
        aria-label={
          script.isFavorite
            ? `Remove ${script.name} from favorites`
            : `Add ${script.name} to favorites`
        }
        className={starClass(Boolean(script.isFavorite))}
      >
        <Star className="w-3.5 h-3.5" fill={script.isFavorite ? 'currentColor' : 'none'} />
      </button>

      <button
        type="button"
        disabled={runningId !== null}
        onClick={() => void runPineSource(script.id, script.name, script.source, script.id)}
        className="flex-1 min-w-0 text-left cursor-pointer disabled:opacity-50"
      >
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-txt-primary truncate">{script.name}</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/10 text-accent font-medium shrink-0">
            v{script.pineVersion}
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface border border-border-sub text-txt-muted shrink-0">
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
          onClick={() => void handleDeleteScript(script.id)}
          title="Delete script"
          className="p-1.5 rounded-md text-txt-muted hover:text-status-error opacity-0 group-hover:opacity-100 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );

  const renderTemplateRow = (tpl: IndicatorTemplate) => {
    const isFav = templateFavSet.has(tpl.id);
    const previewNames = tpl.indicators.map((i) => i.title).join(', ');
    return (
      <div
        key={`tpl-${tpl.id}`}
        className="group px-3 py-2.5 rounded-lg border border-border-sub hover:border-border-def bg-surface/60 hover:bg-surface-hover flex items-center gap-2 transition-colors"
      >
        <button
          type="button"
          onClick={() => toggleTemplateFavorite(tpl.id)}
          title={isFav ? 'Remove from Favorites' : 'Add to Favorites'}
          aria-label={isFav ? `Remove ${tpl.name} from favorites` : `Add ${tpl.name} to favorites`}
          className={starClass(isFav)}
        >
          <Star className="w-3.5 h-3.5" fill={isFav ? 'currentColor' : 'none'} />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <FolderOpen className="w-3.5 h-3.5 text-accent shrink-0" />
            <span className="text-xs font-semibold text-txt-primary truncate">{tpl.name}</span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface border border-border-sub text-txt-muted shrink-0">
              {tpl.indicators.length} indicator{tpl.indicators.length === 1 ? '' : 's'}
            </span>
          </div>
          <p className="text-[10.5px] text-txt-muted mt-0.5 truncate" title={previewNames}>
            {previewNames || 'No indicators'}
          </p>
        </div>

        <button
          type="button"
          disabled={runningId !== null}
          onClick={() => void applyTemplate(tpl)}
          className="px-2.5 py-1 rounded-md bg-surface border border-border-def hover:border-accent hover:text-accent text-txt-primary text-xs font-semibold shrink-0 disabled:opacity-50 cursor-pointer transition-colors"
        >
          {runningId === tpl.id ? 'Applying...' : 'Apply'}
        </button>

        <button
          type="button"
          onClick={() => handleDeleteTemplate(tpl.id)}
          title="Delete template"
          className="p-1.5 rounded-md text-txt-muted hover:text-status-error opacity-0 group-hover:opacity-100 cursor-pointer shrink-0"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    );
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
        className="w-[720px] max-w-[92vw] h-[560px] max-h-[88vh] bg-modal-bg border border-border-def rounded-xl shadow-2xl overflow-hidden flex flex-col"
      >
        {/* Header matching ChartSettingsModal uppercase style */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border-sub shrink-0">
          <h2 className="text-sm font-semibold text-txt-primary tracking-wide uppercase">
            Indicators
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-txt-muted hover:text-txt-primary transition-colors duration-150 p-1 hover:bg-surface-hover rounded-lg cursor-pointer"
            aria-label="Close Indicators dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body: Categories on the left, Indicators on the right */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* Left Categories Sidebar */}
          <div className="w-44 bg-surface border-r border-border-sub py-3 flex flex-col gap-1 select-none shrink-0">
            {categories.map(({ id, label, count, Icon }) => {
              const isSelected = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`flex items-center justify-between px-4 py-2.5 text-xs font-semibold text-left transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-modal-bg text-txt-primary border-l-2 border-accent'
                      : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover border-l-2 border-transparent'
                  }`}
                >
                  <span className="flex items-center min-w-0">
                    <Icon
                      className={`w-4 h-4 mr-2.5 shrink-0 ${
                        id === 'favorites' && isSelected ? 'text-amber-400' : ''
                      }`}
                    />
                    <span className="truncate">{label}</span>
                  </span>
                  <span className="text-[10px] font-mono text-txt-muted ml-2 shrink-0">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Right Content Pane */}
          <div className="flex-1 min-w-0 flex flex-col bg-modal-bg overflow-hidden">
            {/* Search Bar */}
            <div className="px-5 pt-4 pb-3 border-b border-border-sub flex items-center gap-2 shrink-0">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-txt-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    tab === 'templates'
                      ? 'Search saved indicator templates...'
                      : 'Search indicators or Pine scripts...'
                  }
                  className="w-full h-8 pl-8 pr-3 rounded-lg bg-surface border border-border-def text-xs text-txt-primary placeholder:text-txt-muted outline-none focus:border-accent"
                />
              </div>

              {tab === 'my_scripts' && onOpenPineEditor && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenPineEditor({ mode: 'new' });
                  }}
                  className="h-8 px-3 rounded-lg bg-accent hover:bg-accent/90 text-white text-xs font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New Script</span>
                </button>
              )}
            </div>

            {/* Error Banner */}
            {errorMsg && (
              <div className="mx-5 mt-3 px-3 py-2 rounded-lg bg-status-error/10 border border-status-error/30 text-status-error text-xs flex items-start gap-2 shrink-0">
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span className="break-words">{errorMsg}</span>
              </div>
            )}

            {/* Content List */}
            <div className="flex-1 overflow-y-auto px-5 py-3">
              {tab === 'favorites' && (
                <div className="space-y-4">
                  {!hasAnyFavMatch ? (
                    <div className="py-16 text-center text-xs text-txt-muted space-y-2">
                      <Star className="w-7 h-7 mx-auto opacity-35" />
                      <p>
                        {totalFavoritesCount === 0
                          ? 'No favorite indicators yet. Click the star icon next to any indicator or template to pin it here.'
                          : `No favorites match "${query}".`}
                      </p>
                    </div>
                  ) : (
                    <>
                      {filteredFavBuiltIn.length > 0 && (
                        <div className="space-y-1">
                          <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-txt-muted">
                            Built-in
                          </div>
                          {filteredFavBuiltIn.map(renderBuiltInRow)}
                        </div>
                      )}
                      {filteredFavScripts.length > 0 && (
                        <div className="space-y-1">
                          <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-txt-muted">
                            My Scripts
                          </div>
                          {filteredFavScripts.map(renderScriptRow)}
                        </div>
                      )}
                      {filteredFavTemplates.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-txt-muted">
                            Templates
                          </div>
                          {filteredFavTemplates.map(renderTemplateRow)}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {tab === 'builtin' && (
                <div className="space-y-1">
                  {filteredBuiltIn.length === 0 ? (
                    <div className="py-16 text-center text-xs text-txt-muted">
                      No built-in indicators match "{query}".
                    </div>
                  ) : (
                    filteredBuiltIn.map(renderBuiltInRow)
                  )}
                </div>
              )}

              {tab === 'my_scripts' && (
                <div className="space-y-1">
                  {loadingScripts ? (
                    <div className="py-16 text-center text-xs text-txt-muted">Loading scripts...</div>
                  ) : filteredScripts.length === 0 ? (
                    <div className="py-16 text-center text-xs text-txt-muted space-y-2">
                      <BookOpen className="w-7 h-7 mx-auto opacity-35" />
                      <p>
                        {myScripts.length === 0
                          ? 'No saved Pine scripts yet. Click "New Script" to create one.'
                          : `No scripts match "${query}".`}
                      </p>
                    </div>
                  ) : (
                    filteredScripts.map(renderScriptRow)
                  )}
                </div>
              )}

              {tab === 'templates' && (
                <div className="space-y-4">
                  {/* Save current chart indicators as a template */}
                  <div className="p-3.5 rounded-lg border border-border-def bg-surface flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-txt-primary">
                        Save indicator template
                      </span>
                      <span className="text-[10px] font-mono text-txt-muted">
                        {activeChartCount} active on chart
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={templateName}
                        onChange={(e) => setTemplateName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleSaveTemplate();
                        }}
                        placeholder="Template name (e.g. Scalping Setup)..."
                        className="flex-1 min-w-0 h-8 px-3 rounded-lg bg-modal-bg border border-border-def text-xs text-txt-primary placeholder:text-txt-muted outline-none focus:border-accent"
                      />
                      <button
                        type="button"
                        onClick={handleSaveTemplate}
                        className="h-8 px-3 rounded-lg bg-accent hover:bg-accent/90 text-white text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>Save</span>
                      </button>
                    </div>
                  </div>

                  {/* Saved Templates List */}
                  {filteredTemplates.length === 0 ? (
                    <div className="py-12 text-center text-xs text-txt-muted space-y-2">
                      <FolderOpen className="w-7 h-7 mx-auto opacity-35" />
                      <p>
                        {templates.length === 0
                          ? 'No indicator templates saved yet. Attach indicators to the chart and save them as a group above.'
                          : `No templates match "${query}".`}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {filteredTemplates.map(renderTemplateRow)}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
