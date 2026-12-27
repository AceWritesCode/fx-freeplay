import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
} from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  FolderOpen,
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelRight,
  Play,
  Plus,
  RefreshCw,
  Save,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import {
  createPineScriptId,
  pineScriptsRepository,
} from '@v2/persistence/pineScriptsRepository';
import type { PersistedPineScript } from '@v2/persistence/schema';
import { extractPineDeclarationMeta } from './pineEngineFactory';
import { PINE_EXAMPLE_SCRIPTS } from './pineExamples';
import {
  associateIndicatorScriptId,
  getAssociatedScriptId,
  persistChartIndicators,
  type IndicatorChartLike,
} from './indicatorBridge';
import {
  createPineEditorTheme,
  createPineHighlightExtension,
  errorLineField,
  parsePineErrorLine,
  pineCompletionSource,
  pineStreamLanguage,
  setErrorLineEffect,
} from './pineLanguage';

export type PineEditorDock = 'bottom' | 'right';

export interface PineEditorOpenRequest {
  requestId: number;
  mode: 'new' | 'script' | 'source';
  script?: PersistedPineScript;
  title?: string;
  source?: string;
}

interface EditorTab {
  tabId: string;
  scriptId: string | null;
  name: string;
  source: string;
  savedSource: string;
  kind: 'indicator' | 'strategy';
  pineVersion: 5 | 6;
}

interface ConsoleEntry {
  id: string;
  level: 'error' | 'warn' | 'info' | 'success';
  message: string;
  line: number | null;
  timestamp: string;
}

interface PineEditorPaneProps {
  isOpen: boolean;
  isDark: boolean;
  dock: PineEditorDock;
  size: number;
  chart: unknown;
  chartKey: string;
  openRequest: PineEditorOpenRequest | null;
  onChangeDock: (dock: PineEditorDock) => void;
  onChangeSize: (size: number) => void;
  onClose: () => void;
}

const DEFAULT_TEMPLATE = [
  '//@version=6',
  'indicator("My Indicator", overlay=true)',
  'len = input.int(14, "Length", minval=1)',
  'plot(ta.ema(close, len), "EMA", color=color.new(#2962FF, 0), linewidth=2)',
].join('\n');

function nowTimeLabel(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

function makeNewTab(initial?: {
  scriptId?: string | null;
  name?: string;
  source?: string;
}): EditorTab {
  const source = initial?.source ?? DEFAULT_TEMPLATE;
  const meta = extractPineDeclarationMeta(source);
  return {
    tabId: `tab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    scriptId: initial?.scriptId ?? null,
    name: initial?.name || meta.title || 'Untitled Indicator',
    source,
    savedSource: initial?.scriptId ? source : '',
    kind: meta.kind,
    pineVersion: meta.pineVersion,
  };
}

export const PineEditorPane: React.FC<PineEditorPaneProps> = ({
  isOpen,
  isDark,
  dock,
  size,
  chart,
  chartKey,
  openRequest,
  onChangeDock,
  onChangeSize,
  onClose,
}) => {
  const [tabs, setTabs] = useState<EditorTab[]>(() => [makeNewTab()]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0]?.tabId ?? '');
  const [libraryScripts, setLibraryScripts] = useState<PersistedPineScript[]>([]);
  const [isLibraryOpen, setIsLibraryOpen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isConsoleOpen, setIsConsoleOpen] = useState(true);
  const [consoleLogs, setConsoleLogs] = useState<ConsoleEntry[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
  const [attachedInstanceId, setAttachedInstanceId] = useState<string | null>(null);
  const attachedByTabRef = useRef<Map<string, string>>(new Map());

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartmentRef = useRef(new Compartment());
  const highlightCompartmentRef = useRef(new Compartment());
  const libraryRef = useRef<HTMLDivElement | null>(null);
  const lastHandledReqRef = useRef<number>(0);

  const activeTab = tabs.find((t) => t.tabId === activeTabId) ?? tabs[0] ?? null;
  const activeTabRef = useRef<EditorTab | null>(activeTab);
  activeTabRef.current = activeTab;
  const latestRunFnRef = useRef<() => void>(() => {});
  const latestSaveFnRef = useRef<() => void>(() => {});

  const appendLog = useCallback(
    (level: ConsoleEntry['level'], message: string, line: number | null = null) => {
      setConsoleLogs((prev) => [
        ...prev.slice(-99),
        {
          id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          level,
          message,
          line,
          timestamp: nowTimeLabel(),
        },
      ]);
    },
    []
  );

  const loadLibrary = useCallback(async () => {
    try {
      const list = await pineScriptsRepository.listScripts();
      setLibraryScripts(list);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      void loadLibrary();
    }
  }, [isOpen, loadLibrary]);

  // Close library menu on outside click
  useEffect(() => {
    if (!isLibraryOpen) return;
    const onDown = (e: MouseEvent) => {
      if (libraryRef.current && !libraryRef.current.contains(e.target as Node)) {
        setIsLibraryOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [isLibraryOpen]);

  // Keep attachedInstanceId in sync with live indicators on the active chart
  useEffect(() => {
    const c = chart as IndicatorChartLike | null;
    if (!c?.indicators || !activeTab) {
      setAttachedInstanceId(null);
      return;
    }

    const syncAttached = () => {
      const tabNow = activeTabRef.current;
      if (!tabNow) {
        setAttachedInstanceId(null);
        return;
      }
      const list = c.indicators?.() ?? [];
      const trackedId = attachedByTabRef.current.get(tabNow.tabId);
      const byTracked = trackedId ? list.find((h) => h.id === trackedId) : undefined;
      if (trackedId && !byTracked) {
        attachedByTabRef.current.delete(tabNow.tabId);
      }
      const match =
        byTracked ??
        (tabNow.scriptId
          ? list.find((h) => getAssociatedScriptId(c, h.id) === tabNow.scriptId)
          : list.find((h) => h.source && h.source === tabNow.source));
      if (match) {
        attachedByTabRef.current.set(tabNow.tabId, match.id);
        setAttachedInstanceId(match.id);
      } else {
        setAttachedInstanceId(null);
      }
    };

    syncAttached();
    const unsubs: Array<(() => void) | undefined> = [];
    if (c.on) {
      for (const evt of ['indicator:added', 'indicator:removed']) {
        try {
          const u = c.on(evt, syncAttached);
          if (typeof u === 'function') unsubs.push(u);
        } catch {
          /* ignore */
        }
      }
    }
    return () => {
      for (const u of unsubs) {
        try {
          u?.();
        } catch {
          /* ignore */
        }
      }
    };
  }, [chart, activeTab?.tabId, activeTab?.scriptId]);

  // Handle external open requests (e.g. "+ New Script" from Indicators modal or Edit button in Object Tree)
  useEffect(() => {
    if (!openRequest || openRequest.requestId === lastHandledReqRef.current) return;
    lastHandledReqRef.current = openRequest.requestId;

    if (openRequest.mode === 'script' && openRequest.script) {
      const s = openRequest.script;
      const existing = tabs.find((t) => t.scriptId === s.id);
      if (existing) {
        setActiveTabId(existing.tabId);
        return;
      }
      const next = makeNewTab({ scriptId: s.id, name: s.name, source: s.source });
      setTabs((prev) => [...prev, next]);
      setActiveTabId(next.tabId);
      return;
    }

    if (openRequest.mode === 'source' && openRequest.source) {
      const existing = tabs.find((t) => t.source === openRequest.source);
      if (existing) {
        setActiveTabId(existing.tabId);
        return;
      }
      const next = makeNewTab({
        scriptId: null,
        name: openRequest.title,
        source: openRequest.source,
      });
      setTabs((prev) => [...prev, next]);
      setActiveTabId(next.tabId);
      return;
    }

    const next = makeNewTab();
    setTabs((prev) => [...prev, next]);
    setActiveTabId(next.tabId);
  }, [openRequest, tabs]);

  const handleSaveActive = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab) return;
    const meta = extractPineDeclarationMeta(tab.source);
    const id = tab.scriptId ?? createPineScriptId();
    const existing = tab.scriptId ? await pineScriptsRepository.getScript(tab.scriptId) : null;
    const saved = await pineScriptsRepository.saveScript({
      id,
      name: meta.title || tab.name,
      source: tab.source,
      pineVersion: meta.pineVersion,
      kind: meta.kind,
      overlay: meta.overlay,
      isFavorite: existing?.isFavorite,
      createdAt: existing?.createdAt ?? Date.now(),
      updatedAt: Date.now(),
    });
    setTabs((prev) =>
      prev.map((t) =>
        t.tabId === tab.tabId
          ? {
              ...t,
              scriptId: saved.id,
              name: saved.name,
              savedSource: saved.source,
              kind: saved.kind,
              pineVersion: saved.pineVersion,
            }
          : t
      )
    );
    await loadLibrary();
    appendLog('success', `Saved "${saved.name}" (v${saved.pineVersion}).`);
  }, [appendLog, loadLibrary]);

  const handleRunActive = useCallback(async () => {
    const tab = activeTabRef.current;
    if (!tab) return;
    const c = chart as IndicatorChartLike | null;
    if (!c) {
      appendLog('error', 'No active chart available. Load a symbol first.');
      setIsConsoleOpen(true);
      return;
    }
    setIsRunning(true);
    viewRef.current?.dispatch({ effects: setErrorLineEffect.of(null) });

    try {
      const liveHandles = c.indicators?.() ?? [];
      const existing = tab.scriptId
        ? liveHandles.find((h) => getAssociatedScriptId(c, h.id) === tab.scriptId)
        : liveHandles.find((h) => h.id === attachedInstanceId);

      // Live in-place update if already running on chart
      if (existing && typeof existing.updateCode === 'function') {
        const updateRes = await existing.updateCode(tab.source);
        if (!updateRes.ok) {
          const msg = updateRes.error?.message || 'Compilation failed.';
          const line = parsePineErrorLine(msg);
          appendLog('error', msg, line);
          setIsConsoleOpen(true);
          if (line) {
            viewRef.current?.dispatch({ effects: setErrorLineEffect.of(line) });
          }
          return;
        }
        persistChartIndicators(chartKey, c);
        attachedByTabRef.current.set(tab.tabId, existing.id);
        setAttachedInstanceId(existing.id);
        appendLog('success', `Updated "${existing.title || tab.name}" on chart.`);
        return;
      }

      if (typeof c.runIndicator === 'function') {
        const res = await c.runIndicator(tab.source);
        if (!res.ok) {
          const msg = res.error?.message || 'Compilation failed.';
          const line = parsePineErrorLine(msg);
          appendLog('error', msg, line);
          setIsConsoleOpen(true);
          if (line) {
            viewRef.current?.dispatch({ effects: setErrorLineEffect.of(line) });
          }
          return;
        }
        if (res.handle) {
          if (tab.scriptId) {
            associateIndicatorScriptId(c, res.handle.id, tab.scriptId);
          }
          attachedByTabRef.current.set(tab.tabId, res.handle.id);
          setAttachedInstanceId(res.handle.id);
          appendLog('success', `Added "${res.handle.title || tab.name}" to chart.`);
        }
        persistChartIndicators(chartKey, c);
      } else if (typeof c.addIndicator === 'function') {
        const handle = c.addIndicator(tab.source);
        if (handle) {
          if (tab.scriptId) associateIndicatorScriptId(c, handle.id, tab.scriptId);
          attachedByTabRef.current.set(tab.tabId, handle.id);
          setAttachedInstanceId(handle.id);
          appendLog('success', `Added "${handle.title || tab.name}" to chart.`);
        }
        persistChartIndicators(chartKey, c);
      } else {
        appendLog('error', 'Active chart does not support Pine Script execution.');
        setIsConsoleOpen(true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const line = parsePineErrorLine(msg);
      appendLog('error', msg, line);
      setIsConsoleOpen(true);
      if (line) {
        viewRef.current?.dispatch({ effects: setErrorLineEffect.of(line) });
      }
    } finally {
      setIsRunning(false);
    }
  }, [appendLog, attachedInstanceId, chart, chartKey]);

  latestSaveFnRef.current = () => {
    void handleSaveActive();
  };
  latestRunFnRef.current = () => {
    void handleRunActive();
  };

  // Mount CodeMirror 6 instance once when pane opens
  useEffect(() => {
    if (!isOpen || !editorHostRef.current) return;
    if (viewRef.current) return;

    const initialDoc = activeTabRef.current?.source ?? DEFAULT_TEMPLATE;
    const state = EditorState.create({
      doc: initialDoc,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        foldGutter(),
        history(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ override: [pineCompletionSource] }),
        highlightSelectionMatches(),
        highlightActiveLine(),
        pineStreamLanguage,
        errorLineField,
        themeCompartmentRef.current.of(createPineEditorTheme(isDark)),
        highlightCompartmentRef.current.of(createPineHighlightExtension(isDark)),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              latestSaveFnRef.current();
              return true;
            },
          },
          {
            key: 'Mod-Enter',
            run: () => {
              latestRunFnRef.current();
              return true;
            },
          },
          indentWithTab,
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          ...completionKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            setCursorPos({ line: line.number, col: head - line.from + 1 });
          }
          if (update.docChanged) {
            const nextDoc = update.state.doc.toString();
            const curTab = activeTabRef.current;
            if (!curTab) return;
            const meta = extractPineDeclarationMeta(nextDoc);
            setTabs((prev) =>
              prev.map((t) =>
                t.tabId === curTab.tabId
                  ? {
                      ...t,
                      source: nextDoc,
                      name: t.scriptId ? t.name : meta.title || t.name,
                      kind: meta.kind,
                      pineVersion: meta.pineVersion,
                    }
                  : t
              )
            );
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: editorHostRef.current,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [isOpen]);

  // Sync theme changes dynamically without losing cursor/undo history
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        themeCompartmentRef.current.reconfigure(createPineEditorTheme(isDark)),
        highlightCompartmentRef.current.reconfigure(createPineHighlightExtension(isDark)),
      ],
    });
  }, [isDark]);

  // Sync CodeMirror document when switching tabs
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !activeTab) return;
    const current = view.state.doc.toString();
    if (current !== activeTab.source) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: activeTab.source },
        effects: setErrorLineEffect.of(null),
      });
    }
  }, [activeTab?.tabId]);

  const jumpToLine = (lineNumber: number) => {
    const view = viewRef.current;
    if (!view) return;
    const clamped = Math.max(1, Math.min(view.state.doc.lines, lineNumber));
    const line = view.state.doc.line(clamped);
    view.dispatch({
      selection: { anchor: line.from },
      effects: [
        setErrorLineEffect.of(clamped),
        EditorView.scrollIntoView(line.from, { y: 'center' }),
      ],
    });
    view.focus();
  };

  const handleCloseTab = (tabId: string) => {
    setTabs((prev) => {
      if (prev.length === 1) {
        const fresh = makeNewTab();
        setActiveTabId(fresh.tabId);
        return [fresh];
      }
      const next = prev.filter((t) => t.tabId !== tabId);
      if (activeTabId === tabId) {
        setActiveTabId(next[Math.max(0, next.length - 1)].tabId);
      }
      return next;
    });
  };

  const handleOpenLibraryScript = (script: PersistedPineScript) => {
    setIsLibraryOpen(false);
    const existing = tabs.find((t) => t.scriptId === script.id);
    if (existing) {
      setActiveTabId(existing.tabId);
      return;
    }
    const next = makeNewTab({ scriptId: script.id, name: script.name, source: script.source });
    setTabs((prev) => [...prev, next]);
    setActiveTabId(next.tabId);
  };

  const handleOpenExample = (ex: (typeof PINE_EXAMPLE_SCRIPTS)[number]) => {
    setIsLibraryOpen(false);
    const next = makeNewTab({ scriptId: null, name: ex.name, source: ex.source });
    setTabs((prev) => [...prev, next]);
    setActiveTabId(next.tabId);
  };

  // Drag-resize handler
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const startSize = size;

    const onMove = (ev: MouseEvent) => {
      if (dock === 'bottom') {
        const delta = startY - ev.clientY;
        const maxH = Math.max(220, Math.round(window.innerHeight * 0.78));
        onChangeSize(Math.max(180, Math.min(maxH, startSize + delta)));
      } else {
        const delta = startX - ev.clientX;
        const maxW = Math.max(360, Math.round(window.innerWidth * 0.7));
        onChangeSize(Math.max(320, Math.min(maxW, startSize + delta)));
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
    };

    document.body.style.cursor = dock === 'bottom' ? 'row-resize' : 'col-resize';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  if (!isOpen) return null;

  const isBottom = dock === 'bottom';
  const paneStyle: React.CSSProperties = isMaximized
    ? isBottom
      ? { height: '72%', width: '100%' }
      : { width: '65%', height: '100%' }
    : isBottom
      ? { height: `${size}px`, width: '100%' }
      : { width: `${size}px`, height: '100%' };

  const errorCount = consoleLogs.filter((l) => l.level === 'error').length;

  return (
    <section
      data-testid="pine-editor-pane"
      style={paneStyle}
      // Isolate editor shortcuts (Ctrl+Z / Ctrl+Y / Ctrl+S / Ctrl+F) from chart history listeners
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && ['z', 'y', 's', 'f'].includes(e.key.toLowerCase())) {
          e.stopPropagation();
        }
      }}
      className={`relative flex flex-col bg-surface flex-shrink-0 select-none ${
        isBottom ? 'border-t border-border-def' : 'border-l border-border-def'
      }`}
    >
      {/* Resize Handle */}
      <div
        onMouseDown={startResize}
        title="Drag to resize Pine Editor"
        className={`absolute z-20 transition-colors hover:bg-accent/50 ${
          isBottom
            ? 'top-0 left-0 right-0 h-1 cursor-row-resize'
            : 'top-0 bottom-0 left-0 w-1 cursor-col-resize'
        }`}
      />

      {/* Top Toolbar */}
      <div className="h-9 px-2.5 border-b border-border-sub bg-surface flex items-center justify-between gap-2 flex-shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Code2 className="w-4 h-4 text-accent shrink-0" />
          <span className="text-xs font-bold text-txt-primary whitespace-nowrap">Pine Editor</span>

          {/* Open / Library dropdown */}
          <div className="relative" ref={libraryRef}>
            <button
              type="button"
              onClick={() => {
                setIsLibraryOpen((v) => !v);
                void loadLibrary();
              }}
              className="h-6 px-2 rounded border border-border-sub bg-surface-elevated hover:bg-surface-hover text-[11px] text-txt-secondary hover:text-txt-primary flex items-center gap-1 cursor-pointer"
              title="Open saved script or example"
            >
              <FolderOpen className="w-3 h-3" />
              <span>Open</span>
              <ChevronDown className="w-3 h-3 opacity-70" />
            </button>

            {isLibraryOpen && (
              <div className="absolute left-0 top-full mt-1 w-64 max-h-72 overflow-y-auto rounded-lg bg-surface border border-border-def z-50 p-1">
                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-txt-muted">
                  My Scripts ({libraryScripts.length})
                </div>
                {libraryScripts.length === 0 ? (
                  <div className="px-2 py-1.5 text-[11px] text-txt-muted">No saved scripts yet.</div>
                ) : (
                  libraryScripts.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => handleOpenLibraryScript(s)}
                      className="w-full px-2 py-1.5 rounded text-left hover:bg-surface-hover flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="text-[11px] text-txt-primary truncate">{s.name}</span>
                      <span className="text-[10px] text-txt-muted shrink-0">v{s.pineVersion}</span>
                    </button>
                  ))
                )}
                <div className="my-1 border-t border-border-sub" />
                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-txt-muted">
                  Starter Examples
                </div>
                {PINE_EXAMPLE_SCRIPTS.map((ex) => (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => handleOpenExample(ex)}
                    className="w-full px-2 py-1.5 rounded text-left hover:bg-surface-hover flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="text-[11px] text-txt-secondary truncate">{ex.name}</span>
                    <span className="text-[10px] text-txt-muted shrink-0">
                      {ex.kind === 'strategy' ? 'strat' : 'ind'}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void handleSaveActive()}
            title="Save script (Ctrl+S)"
            className="h-6 px-2 rounded border border-border-sub bg-surface-elevated hover:bg-surface-hover text-[11px] font-semibold text-txt-secondary hover:text-txt-primary flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3 h-3" />
            <span className="hidden sm:inline">Save</span>
          </button>

          <button
            type="button"
            disabled={isRunning}
            onClick={() => void handleRunActive()}
            title={
              attachedInstanceId
                ? 'Update running indicator on chart (Ctrl+Enter)'
                : 'Add script to active chart (Ctrl+Enter)'
            }
            className="h-6 px-2.5 rounded bg-accent hover:bg-accent/90 text-[11px] font-semibold text-white flex items-center gap-1 disabled:opacity-50 cursor-pointer"
          >
            {attachedInstanceId ? (
              <>
                <RefreshCw className={`w-3 h-3 ${isRunning ? 'animate-spin' : ''}`} />
                <span>Update on chart</span>
              </>
            ) : (
              <>
                <Play className="w-3 h-3" />
                <span>Add to chart</span>
              </>
            )}
          </button>

          <div className="h-4 w-px bg-border-sub mx-0.5" />

          <button
            type="button"
            onClick={() => onChangeDock(isBottom ? 'right' : 'bottom')}
            title={isBottom ? 'Dock editor to right side (vertical)' : 'Dock editor below chart (horizontal)'}
            className="p-1 rounded text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer"
          >
            {isBottom ? <PanelRight className="w-3.5 h-3.5" /> : <PanelBottom className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => setIsMaximized((v) => !v)}
            title={isMaximized ? 'Restore size' : 'Maximize editor'}
            className="p-1 rounded text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer"
          >
            {isMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={onClose}
            title="Close Pine Editor"
            className="p-1 rounded text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* VS Code-style Tabs Bar */}
      <div className="h-7 bg-app-bg border-b border-border-sub flex items-center overflow-x-auto flex-shrink-0">
        {tabs.map((tab) => {
          const isActive = tab.tabId === activeTab?.tabId;
          const isDirty = tab.source !== tab.savedSource;
          return (
            <div
              key={tab.tabId}
              onClick={() => setActiveTabId(tab.tabId)}
              className={`group h-full px-2.5 flex items-center gap-1.5 text-[11px] border-r border-border-sub cursor-pointer shrink-0 max-w-[180px] ${
                isActive
                  ? 'bg-surface text-txt-primary border-t-2 border-t-accent'
                  : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover/50'
              }`}
            >
              <span className="truncate font-medium">{tab.name}</span>
              {isDirty && <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseTab(tab.tabId);
                }}
                className="p-0.5 rounded opacity-60 hover:opacity-100 hover:bg-surface-hover cursor-pointer"
                title="Close tab"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => {
            const fresh = makeNewTab();
            setTabs((prev) => [...prev, fresh]);
            setActiveTabId(fresh.tabId);
          }}
          title="New Pine script tab"
          className="h-full px-2 text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* CodeMirror 6 Editor Surface */}
      <div
        ref={editorHostRef}
        className="flex-1 min-h-0 min-w-0 overflow-hidden select-text"
      />

      {/* Collapsible Console / Problems */}
      {isConsoleOpen && (
        <div className="h-24 border-t border-border-sub bg-app-bg flex flex-col flex-shrink-0">
          <div className="h-6 px-2.5 border-b border-border-sub/60 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-txt-muted">
            <div className="flex items-center gap-1.5">
              <Terminal className="w-3 h-3" />
              <span>Console</span>
              {errorCount > 0 && (
                <span className="px-1.5 py-0.2 rounded bg-status-error/15 text-status-error">
                  {errorCount} error{errorCount === 1 ? '' : 's'}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setConsoleLogs([])}
              title="Clear console"
              className="p-0.5 rounded hover:text-txt-primary cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-2.5 py-1 space-y-0.5 font-mono text-[11px] select-text">
            {consoleLogs.length === 0 ? (
              <div className="text-txt-muted/70 text-[10px]">
                Ready. Press Ctrl+Enter to run on chart, Ctrl+S to save, Ctrl+F to find.
              </div>
            ) : (
              consoleLogs.map((entry) => (
                <div
                  key={entry.id}
                  onClick={() => {
                    if (entry.line) jumpToLine(entry.line);
                  }}
                  className={`flex items-start gap-1.5 ${
                    entry.line ? 'cursor-pointer hover:underline' : ''
                  } ${
                    entry.level === 'error'
                      ? 'text-status-error'
                      : entry.level === 'success'
                        ? 'text-emerald-500'
                        : entry.level === 'warn'
                          ? 'text-amber-400'
                          : 'text-txt-secondary'
                  }`}
                >
                  <span className="text-txt-muted shrink-0">[{entry.timestamp}]</span>
                  {entry.level === 'error' && <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />}
                  {entry.level === 'success' && <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0" />}
                  <span className="break-words">{entry.message}</span>
                  {entry.line && (
                    <span className="text-txt-muted shrink-0">(line {entry.line})</span>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* VS Code-style Status Bar */}
      <div className="h-5 px-2.5 border-t border-border-sub bg-surface flex items-center justify-between text-[10px] text-txt-muted flex-shrink-0">
        <div className="flex items-center gap-3">
          <span>
            Ln {cursorPos.line}, Col {cursorPos.col}
          </span>
          <span>Pine Script v{activeTab?.pineVersion ?? 6}</span>
          <span className="capitalize">{activeTab?.kind ?? 'indicator'}</span>
        </div>
        <button
          type="button"
          onClick={() => setIsConsoleOpen((v) => !v)}
          className="flex items-center gap-1 hover:text-txt-primary cursor-pointer"
        >
          <span>Console</span>
          {errorCount > 0 && <span className="text-status-error font-semibold">({errorCount})</span>}
          {isConsoleOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
        </button>
      </div>
    </section>
  );
};
