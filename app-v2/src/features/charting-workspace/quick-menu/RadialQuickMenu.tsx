import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  clampRadialCenter,
  computeChildArcSlices,
  computeRing1Slices,
  describeRoundedAnnularWedge,
  isAngleInArc,
  loadRadialMenuConfig,
  pointerToPolar,
  polarToCartesian,
  subscribeRadialMenuConfig,
  type RadialCategoryId,
  type RadialMenuConfig,
} from './radialMenuConfig';
import { isEditableEventTarget } from '../state/chartHistoryController';
import {
  ActionsBoltIcon,
  CameraTvIcon,
  ChevronRightTvIcon,
  CursorToolIcon,
  DrawingGroupIcon,
  DrawingPenIcon,
  FavoritesToolbarIcon,
  HideAllDrawingsIcon,
  LockAllDrawingsIcon,
  NormalMagnetIcon,
  PanelsLayersIcon,
  RedoTvIcon,
  RefreshTvIcon,
  ReplayCutIcon,
  ReplayGoEndIcon,
  ReplayGoStartIcon,
  ReplayPauseIcon,
  ReplayPlayIcon,
  ReplayStepBackIcon,
  ReplayStepForwardIcon,
  ReplayStopIcon,
  ResetViewTvIcon,
  SearchTvIcon,
  SettingsTvIcon,
  StayInDrawingModeIcon,
  StrongMagnetIcon,
  SymbolsChartIcon,
  TimeframeClockIcon,
  UndoTvIcon,
  WatchlistTvIcon,
} from '../components/ToolIcons';

export interface RadialQuickMenuProps {
  disabled?: boolean;
  activeSymbol: string | null;
  activeTimeframe: string | null;
  favoriteTools: readonly string[];
  allTools: readonly { readonly id: string; readonly name: string; readonly group: string }[];
  watchlistSymbols: readonly { readonly symbol: string }[];
  isReplayMode: boolean;
  isReplayPlaying: boolean;
  drawingsLocked: boolean;
  drawingsHidden: boolean;
  stayInDrawingMode: boolean;
  magnetMode: 'normal' | 'weak' | 'strong';
  showFavoritesBar: boolean;
  onSelectTimeframe: (tf: string) => void;
  onSelectTool: (group: string, toolId: string) => void;
  onSelectCursor: () => void;
  onSelectSymbol: (symbol: string) => void;
  onOpenSymbolSearch: () => void;
  onToggleWatchlist: () => void;
  onToggleObjectTree: () => void;
  onToggleFavoritesBar: () => void;
  onOpenIndicators: () => void;
  onOpenSettings: () => void;
  onToggleReplayMode: () => void;
  onToggleReplayPlayPause: () => void;
  onReplayStepForward: () => void;
  onReplayStepBackward: () => void;
  onReplayGoToStart: () => void;
  onReplayGoToEnd: () => void;
  onReplaySelectCutPoint: () => void;
  onToggleMagnet: () => void;
  onToggleStayInDrawingMode: () => void;
  onToggleLockDrawings: () => void;
  onToggleHideDrawings: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onResetView: () => void;
  onRefreshChart: () => void;
  onTakeScreenshot: () => void;
}

interface RadialActionItem {
  readonly id: string;
  readonly label: string;
  readonly subLabel?: string;
  readonly isActive?: boolean;
  readonly Icon?: React.FC<{ className?: string }>;
  readonly children?: readonly RadialActionItem[];
  readonly onSelect?: () => void;
}

const STANDARD_TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '4h', 'D', 'W', 'M'] as const;
const MAX_RING2_SYMBOLS = 8;
const MAX_RING3_SYMBOLS = 12;
const MOVE_CANCEL_PX = 8;

const CATEGORY_ICONS: Record<RadialCategoryId, React.FC<{ className?: string }>> = {
  timeframes: TimeframeClockIcon,
  favTools: DrawingPenIcon,
  symbols: SymbolsChartIcon,
  panels: PanelsLayersIcon,
  replay: ReplayPlayIcon,
  drawings: NormalMagnetIcon,
  actions: ActionsBoltIcon,
};

const CrossCursorTvIcon: React.FC<{ className?: string }> = ({ className }) => (
  <CursorToolIcon cursorId="cross" className={className} />
);
const LockTvIcon: React.FC<{ className?: string }> = ({ className }) => (
  <LockAllDrawingsIcon locked className={className} />
);
const UnlockTvIcon: React.FC<{ className?: string }> = ({ className }) => (
  <LockAllDrawingsIcon locked={false} className={className} />
);
const EyeHiddenTvIcon: React.FC<{ className?: string }> = ({ className }) => (
  <HideAllDrawingsIcon hidden className={className} />
);
const EyeVisibleTvIcon: React.FC<{ className?: string }> = ({ className }) => (
  <HideAllDrawingsIcon hidden={false} className={className} />
);
const FavStarTvIcon: React.FC<{ className?: string }> = ({ className }) => (
  <FavoritesToolbarIcon filled={false} className={className} />
);

function shortToolLabel(name: string): string {
  const map: Record<string, string> = {
    'Horizontal Line': 'H-Line',
    'Horizontal Ray': 'H-Ray',
    'Vertical Line': 'V-Line',
    'Trend Line': 'Trend',
    'Fib Retracement': 'Fib',
    'Parallel Channel': 'Channel',
    'Long Position': 'Long',
    'Short Position': 'Short',
    'Rectangle': 'Box',
  };
  return map[name] ?? (name.length > 9 ? `${name.slice(0, 8)}…` : name);
}

function isChartCanvasTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof Element)) return false;
  if (target.closest('button, input, textarea, select, [role="dialog"], [role="menu"], .vela-floating-toolbar__widget-wrapper')) {
    return false;
  }
  return Boolean(
    target.closest(
      '[data-testid="vela-chart-container"], [data-testid="vela-native-multichart-viewport"], [data-chart-slot], .vela-cell'
    )
  );
}

export const RadialQuickMenu: React.FC<RadialQuickMenuProps> = (props) => {
  const [config, setConfig] = useState<RadialMenuConfig>(() => loadRadialMenuConfig());
  const [openState, setOpenState] = useState<{
    cx: number;
    cy: number;
  } | null>(null);
  const [hoveredRing1, setHoveredRing1] = useState<number | null>(null);
  const [hoveredRing2, setHoveredRing2] = useState<number | null>(null);
  const [hoveredRing3, setHoveredRing3] = useState<number | null>(null);

  const propsRef = useRef(props);
  propsRef.current = props;
  const configRef = useRef(config);
  configRef.current = config;

  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyHeldRef = useRef<string | null>(null);
  const openedByKeyRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number }>({
    x: typeof window !== 'undefined' ? window.innerWidth / 2 : 640,
    y: typeof window !== 'undefined' ? window.innerHeight / 2 : 360,
  });
  const pressOriginRef = useRef<{ x: number; y: number; button: number } | null>(null);
  const suppressContextMenuRef = useRef(false);
  const openStateRef = useRef<{ cx: number; cy: number } | null>(null);
  openStateRef.current = openState;

  const activeHoverRef = useRef<{
    ring1: number | null;
    ring2: number | null;
    ring3: number | null;
  }>({ ring1: null, ring2: null, ring3: null });

  useEffect(() => {
    return subscribeRadialMenuConfig(() => {
      setConfig(loadRadialMenuConfig());
    });
  }, []);

  const scale = config.radiusScale;
  const R_CENTER = Math.round(54 * scale);
  const R1_INNER = Math.round(62 * scale);
  const R1_OUTER = Math.round(130 * scale);
  const R2_INNER = Math.round(138 * scale);
  const R2_OUTER = Math.round(204 * scale);
  const R3_INNER = Math.round(212 * scale);
  const R3_OUTER = Math.round(274 * scale);
  const SVG_SIZE = (R3_OUTER + 20) * 2;
  const SVG_MID = SVG_SIZE / 2;

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (keyHoldTimerRef.current !== null) {
      clearTimeout(keyHoldTimerRef.current);
      keyHoldTimerRef.current = null;
    }
  }, []);

  const closeMenu = useCallback(() => {
    clearHoldTimer();
    pressOriginRef.current = null;
    keyHeldRef.current = null;
    openedByKeyRef.current = false;
    setOpenState(null);
    setHoveredRing1(null);
    setHoveredRing2(null);
    setHoveredRing3(null);
    activeHoverRef.current = { ring1: null, ring2: null, ring3: null };
  }, [clearHoldTimer]);

  // Build dynamic Ring 1 categories & Ring 2 / Ring 3 items from current workspace state.
  const menuItems = useMemo(() => {
    const enabledCats = config.categories.filter((c) => c.enabled);
    const toolById = new Map(props.allTools.map((t) => [t.id, t]));

    return enabledCats.map((cat): RadialActionItem => {
      switch (cat.id) {
        case 'timeframes':
          return {
            id: cat.id,
            label: 'Timeframes',
            Icon: CATEGORY_ICONS.timeframes,
            children: STANDARD_TIMEFRAMES.map((tf) => ({
              id: `tf_${tf}`,
              label: tf,
              subLabel: `Switch to ${tf}`,
              isActive: props.activeTimeframe === tf,
              onSelect: () => propsRef.current.onSelectTimeframe(tf),
            })),
          };

        case 'favTools': {
          const validFavMetas = props.favoriteTools
            .map((id) => toolById.get(id))
            .filter((m): m is { readonly id: string; readonly name: string; readonly group: string } => Boolean(m));

          const makeToolItem = (meta: { readonly id: string; readonly name: string; readonly group: string }): RadialActionItem => ({
            id: `tool_${meta.id}`,
            label: shortToolLabel(meta.name),
            subLabel: meta.name,
            Icon: ({ className }) => (
              <DrawingGroupIcon
                group={meta.group as any}
                toolId={meta.id}
                size={22}
                className={className}
              />
            ),
            onSelect: () => propsRef.current.onSelectTool(meta.group, meta.id),
          });

          const primaryFavs = validFavMetas.slice(0, 8);
          const overflowFavs = validFavMetas.slice(8, 20);

          const favItems: RadialActionItem[] = [
            {
              id: 'tool_cursor',
              label: 'Cursor',
              subLabel: 'Crosshair / Select',
              Icon: CrossCursorTvIcon,
              onSelect: () => propsRef.current.onSelectCursor(),
            },
            ...primaryFavs.map(makeToolItem),
          ];

          if (overflowFavs.length > 0) {
            favItems.push({
              id: 'tool_more',
              label: 'More',
              subLabel: `${overflowFavs.length} more favorites`,
              Icon: ChevronRightTvIcon,
              children: overflowFavs.map(makeToolItem),
            });
          }

          return {
            id: cat.id,
            label: 'Fav Tools',
            Icon: CATEGORY_ICONS.favTools,
            children: favItems,
          };
        }

        case 'symbols': {
          const wl = props.watchlistSymbols.map((w) => w.symbol).filter(Boolean);
          const primary = wl.slice(0, MAX_RING2_SYMBOLS);
          const overflow = wl.slice(MAX_RING2_SYMBOLS, MAX_RING2_SYMBOLS + MAX_RING3_SYMBOLS);

          const symItems: RadialActionItem[] = primary.map((sym) => ({
            id: `sym_${sym}`,
            label: sym.length > 8 ? sym.slice(0, 7) + '…' : sym,
            subLabel: sym,
            isActive: props.activeSymbol === sym,
            onSelect: () => propsRef.current.onSelectSymbol(sym),
          }));

          if (overflow.length > 0) {
            symItems.push({
              id: 'sym_more',
              label: 'More',
              subLabel: `${overflow.length} more symbols`,
              Icon: ChevronRightTvIcon,
              children: [
                ...overflow.map((sym) => ({
                  id: `sym_${sym}`,
                  label: sym.length > 8 ? sym.slice(0, 7) + '…' : sym,
                  subLabel: sym,
                  isActive: props.activeSymbol === sym,
                  onSelect: () => propsRef.current.onSelectSymbol(sym),
                })),
                {
                  id: 'sym_search',
                  label: 'Search',
                  subLabel: 'Open Symbol Search',
                  Icon: SearchTvIcon,
                  onSelect: () => propsRef.current.onOpenSymbolSearch(),
                },
              ],
            });
          } else {
            symItems.push({
              id: 'sym_search',
              label: 'Search',
              subLabel: 'Open Symbol Search',
              Icon: SearchTvIcon,
              onSelect: () => propsRef.current.onOpenSymbolSearch(),
            });
          }

          return {
            id: cat.id,
            label: 'Symbols',
            Icon: CATEGORY_ICONS.symbols,
            children: symItems,
          };
        }

        case 'panels':
          return {
            id: cat.id,
            label: 'Panels',
            Icon: CATEGORY_ICONS.panels,
            children: [
              { id: 'panel_watchlist', label: 'Watch', subLabel: 'Toggle Watchlist', Icon: WatchlistTvIcon, onSelect: () => propsRef.current.onToggleWatchlist() },
              { id: 'panel_objects', label: 'Objects', subLabel: 'Toggle Object Tree', Icon: PanelsLayersIcon, onSelect: () => propsRef.current.onToggleObjectTree() },
              { id: 'panel_favbar', label: 'Fav Bar', subLabel: 'Toggle Favorites Bar', Icon: FavStarTvIcon, isActive: props.showFavoritesBar, onSelect: () => propsRef.current.onToggleFavoritesBar() },
              { id: 'panel_ind', label: 'Indicators', subLabel: 'Open Indicators', Icon: SymbolsChartIcon, onSelect: () => propsRef.current.onOpenIndicators() },
              { id: 'panel_settings', label: 'Settings', subLabel: 'Open Chart Settings', Icon: SettingsTvIcon, onSelect: () => propsRef.current.onOpenSettings() },
            ],
          };

        case 'replay':
          if (!props.isReplayMode) {
            return {
              id: cat.id,
              label: 'Replay',
              subLabel: 'Start Bar Replay',
              Icon: ReplayPlayIcon,
              onSelect: () => propsRef.current.onToggleReplayMode(),
            };
          }
          return {
            id: cat.id,
            label: 'Replay',
            Icon: props.isReplayPlaying ? ReplayPauseIcon : ReplayPlayIcon,
            children: [
              { id: 'rep_start', label: 'Start', subLabel: 'Go to Start', Icon: ReplayGoStartIcon, onSelect: () => propsRef.current.onReplayGoToStart() },
              { id: 'rep_back', label: 'Back', subLabel: 'Step Backward', Icon: ReplayStepBackIcon, onSelect: () => propsRef.current.onReplayStepBackward() },
              { id: 'rep_play', label: props.isReplayPlaying ? 'Pause' : 'Play', subLabel: props.isReplayPlaying ? 'Pause Replay' : 'Play Replay', Icon: props.isReplayPlaying ? ReplayPauseIcon : ReplayPlayIcon, isActive: props.isReplayPlaying, onSelect: () => propsRef.current.onToggleReplayPlayPause() },
              { id: 'rep_fwd', label: 'Next', subLabel: 'Step Forward', Icon: ReplayStepForwardIcon, onSelect: () => propsRef.current.onReplayStepForward() },
              { id: 'rep_end', label: 'End', subLabel: 'Go to End (Live)', Icon: ReplayGoEndIcon, onSelect: () => propsRef.current.onReplayGoToEnd() },
              { id: 'rep_cut', label: 'Cut', subLabel: 'Select Cut Point', Icon: ReplayCutIcon, onSelect: () => propsRef.current.onReplaySelectCutPoint() },
              { id: 'rep_exit', label: 'Exit', subLabel: 'Exit Replay Mode', Icon: ReplayStopIcon, onSelect: () => propsRef.current.onToggleReplayMode() },
            ],
          };

        case 'drawings':
          return {
            id: cat.id,
            label: 'Drawings',
            Icon: CATEGORY_ICONS.drawings,
            children: [
              { id: 'drw_magnet', label: 'Magnet', subLabel: `Magnet: ${props.magnetMode}`, Icon: props.magnetMode === 'strong' ? StrongMagnetIcon : NormalMagnetIcon, isActive: props.magnetMode !== 'normal', onSelect: () => propsRef.current.onToggleMagnet() },
              { id: 'drw_stay', label: 'Stay', subLabel: 'Stay in Drawing Mode', Icon: StayInDrawingModeIcon, isActive: props.stayInDrawingMode, onSelect: () => propsRef.current.onToggleStayInDrawingMode() },
              { id: 'drw_lock', label: props.drawingsLocked ? 'Unlock' : 'Lock', subLabel: props.drawingsLocked ? 'Unlock All Drawings' : 'Lock All Drawings', Icon: props.drawingsLocked ? UnlockTvIcon : LockTvIcon, isActive: props.drawingsLocked, onSelect: () => propsRef.current.onToggleLockDrawings() },
              { id: 'drw_hide', label: props.drawingsHidden ? 'Show' : 'Hide', subLabel: props.drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings', Icon: props.drawingsHidden ? EyeVisibleTvIcon : EyeHiddenTvIcon, isActive: props.drawingsHidden, onSelect: () => propsRef.current.onToggleHideDrawings() },
              { id: 'drw_undo', label: 'Undo', subLabel: 'Undo Action', Icon: UndoTvIcon, onSelect: () => propsRef.current.onUndo() },
              { id: 'drw_redo', label: 'Redo', subLabel: 'Redo Action', Icon: RedoTvIcon, onSelect: () => propsRef.current.onRedo() },
            ],
          };

        case 'actions':
        default:
          return {
            id: cat.id,
            label: 'Actions',
            Icon: CATEGORY_ICONS.actions,
            children: [
              { id: 'act_reset', label: 'Reset', subLabel: 'Reset Chart View', Icon: ResetViewTvIcon, onSelect: () => propsRef.current.onResetView() },
              { id: 'act_refresh', label: 'Refresh', subLabel: 'Refresh MT5 Data', Icon: RefreshTvIcon, onSelect: () => propsRef.current.onRefreshChart() },
              { id: 'act_shot', label: 'Capture', subLabel: 'Take Screenshot', Icon: CameraTvIcon, onSelect: () => propsRef.current.onTakeScreenshot() },
            ],
          };
      }
    });
  }, [
    config.categories,
    props.activeSymbol,
    props.activeTimeframe,
    props.allTools,
    props.drawingsHidden,
    props.drawingsLocked,
    props.favoriteTools,
    props.isReplayMode,
    props.isReplayPlaying,
    props.magnetMode,
    props.showFavoritesBar,
    props.stayInDrawingMode,
    props.watchlistSymbols,
  ]);

  const menuItemsRef = useRef(menuItems);
  menuItemsRef.current = menuItems;

  const ring1Slices = useMemo(() => computeRing1Slices(menuItems.length), [menuItems.length]);
  const ring1SlicesRef = useRef(ring1Slices);
  ring1SlicesRef.current = ring1Slices;

  const activeParent = hoveredRing1 !== null ? menuItems[hoveredRing1] ?? null : null;
  const activeParentSlice = hoveredRing1 !== null ? ring1Slices[hoveredRing1] ?? null : null;
  const ring2Items = activeParent?.children ?? [];
  const ring2Slices = useMemo(
    () =>
      activeParentSlice && ring2Items.length > 0
        ? computeChildArcSlices(ring2Items.length, activeParentSlice.midDeg, 26, 210)
        : [],
    [activeParentSlice, ring2Items.length]
  );

  const activeRing2Parent = hoveredRing2 !== null ? ring2Items[hoveredRing2] ?? null : null;
  const activeRing2Slice = hoveredRing2 !== null ? ring2Slices[hoveredRing2] ?? null : null;
  const ring3Items = activeRing2Parent?.children ?? [];
  const ring3Slices = useMemo(
    () =>
      activeRing2Slice && ring3Items.length > 0
        ? computeChildArcSlices(ring3Items.length, activeRing2Slice.midDeg, 22, 180)
        : [],
    [activeRing2Slice, ring3Items.length]
  );

  // Keep refs updated for pointer move/up hit-testing inside global listener.
  const hitStateRef = useRef({
    ring2Items,
    ring2Slices,
    ring3Items,
    ring3Slices,
  });
  hitStateRef.current = { ring2Items, ring2Slices, ring3Items, ring3Slices };

  const radiiRef = useRef({ R_CENTER, R1_INNER, R1_OUTER, R2_INNER, R2_OUTER, R3_INNER, R3_OUTER });
  radiiRef.current = { R_CENTER, R1_INNER, R1_OUTER, R2_INNER, R2_OUTER, R3_INNER, R3_OUTER };

  // Global stationary-hold (mouse) + hold-key (Space/etc.) gesture detection and hit-testing.
  useEffect(() => {
    const getTargetButton = (trigger: RadialMenuConfig['trigger']) =>
      trigger === 'middle_hold' ? 1 : trigger === 'right_hold' ? 2 : trigger === 'left_hold' ? 0 : -1;

    const openAt = (x: number, y: number, viaKey: boolean) => {
      const clamped = clampRadialCenter(
        x,
        y,
        radiiRef.current.R2_OUTER + 24,
        window.innerWidth,
        window.innerHeight
      );
      openedByKeyRef.current = viaKey;
      setOpenState({ cx: clamped.x, cy: clamped.y });
      setHoveredRing1(null);
      setHoveredRing2(null);
      setHoveredRing3(null);
      activeHoverRef.current = { ring1: null, ring2: null, ring3: null };
    };

    const executeHoveredAndClose = () => {
      const open = openStateRef.current;
      clearHoldTimer();
      pressOriginRef.current = null;
      if (!open) return;

      const cur = activeHoverRef.current;
      const { ring2Items: r2Items, ring3Items: r3Items } = hitStateRef.current;
      let actionToRun: (() => void) | undefined;

      if (cur.ring3 !== null && r3Items[cur.ring3]?.onSelect) {
        actionToRun = r3Items[cur.ring3].onSelect;
      } else if (cur.ring2 !== null && r2Items[cur.ring2]?.onSelect) {
        actionToRun = r2Items[cur.ring2].onSelect;
      } else if (cur.ring1 !== null && menuItemsRef.current[cur.ring1]?.onSelect) {
        actionToRun = menuItemsRef.current[cur.ring1].onSelect;
      }

      closeMenu();
      actionToRun?.();
    };

    const handlePointerDown = (e: PointerEvent) => {
      const cfg = configRef.current;
      if (!cfg.enabled || propsRef.current.disabled) return;
      if (openStateRef.current) return;
      const targetBtn = getTargetButton(cfg.trigger);
      if (targetBtn < 0 || e.button !== targetBtn) return;
      if (!isChartCanvasTarget(e.target)) return;

      clearHoldTimer();
      const startX = e.clientX;
      const startY = e.clientY;
      lastPointerRef.current = { x: startX, y: startY };
      pressOriginRef.current = { x: startX, y: startY, button: e.button };

      holdTimerRef.current = setTimeout(() => {
        holdTimerRef.current = null;
        if (!pressOriginRef.current) return;
        if (e.button === 2) {
          suppressContextMenuRef.current = true;
        }
        openAt(startX, startY, false);
      }, cfg.holdDelayMs);
    };

    const handlePointerMove = (e: PointerEvent) => {
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      const origin = pressOriginRef.current;
      const open = openStateRef.current;

      if (!open && origin) {
        if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > MOVE_CANCEL_PX) {
          clearHoldTimer();
          pressOriginRef.current = null;
        }
        return;
      }

      if (!open) return;

      const { distance, angleDeg } = pointerToPolar(e.clientX, e.clientY, open.cx, open.cy);
      const r = radiiRef.current;
      const cur = activeHoverRef.current;

      if (distance < r.R_CENTER) {
        if (cur.ring1 !== null || cur.ring2 !== null || cur.ring3 !== null) {
          activeHoverRef.current = { ring1: null, ring2: null, ring3: null };
          setHoveredRing1(null);
          setHoveredRing2(null);
          setHoveredRing3(null);
        }
        return;
      }

      if (distance <= r.R1_OUTER) {
        const slices = ring1SlicesRef.current;
        const idx = slices.findIndex((s) => isAngleInArc(angleDeg, s.startDeg, s.endDeg));
        const nextR1 = idx >= 0 ? idx : null;
        if (nextR1 !== cur.ring1 || cur.ring2 !== null || cur.ring3 !== null) {
          activeHoverRef.current = { ring1: nextR1, ring2: null, ring3: null };
          setHoveredRing1(nextR1);
          setHoveredRing2(null);
          setHoveredRing3(null);
        }
        return;
      }

      if (distance <= r.R2_OUTER && cur.ring1 !== null) {
        const { ring2Slices: r2Slices } = hitStateRef.current;
        const idx = r2Slices.findIndex((s) => isAngleInArc(angleDeg, s.startDeg, s.endDeg));
        if (idx >= 0) {
          if (idx !== cur.ring2 || cur.ring3 !== null) {
            activeHoverRef.current = { ring1: cur.ring1, ring2: idx, ring3: null };
            setHoveredRing2(idx);
            setHoveredRing3(null);
          }
          return;
        }
      }

      if (distance <= r.R3_OUTER && cur.ring1 !== null && cur.ring2 !== null) {
        const { ring3Slices: r3Slices } = hitStateRef.current;
        const idx = r3Slices.findIndex((s) => isAngleInArc(angleDeg, s.startDeg, s.endDeg));
        if (idx >= 0) {
          if (idx !== cur.ring3) {
            activeHoverRef.current = { ring1: cur.ring1, ring2: cur.ring2, ring3: idx };
            setHoveredRing3(idx);
          }
          return;
        }
      }
    };

    const handlePointerUp = () => {
      if (openStateRef.current && openedByKeyRef.current) {
        // Clicking while holding the shortcut key also confirms cleanly
        executeHoveredAndClose();
        return;
      }
      executeHoveredAndClose();
    };

    const handleContextMenu = (e: MouseEvent) => {
      if (suppressContextMenuRef.current) {
        suppressContextMenuRef.current = false;
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openStateRef.current) {
        e.preventDefault();
        closeMenu();
        return;
      }

      const cfg = configRef.current;
      if (!cfg.enabled || cfg.keyTrigger === 'none' || propsRef.current.disabled) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (isEditableEventTarget(e.target) || e.isComposing) return;
      if (e.code !== cfg.keyTrigger) return;
      if (e.repeat || keyHeldRef.current === e.code) {
        e.preventDefault();
        return;
      }

      e.preventDefault();
      keyHeldRef.current = e.code;
      const delay = Math.min(cfg.holdDelayMs, 160);
      keyHoldTimerRef.current = setTimeout(() => {
        keyHoldTimerRef.current = null;
        if (keyHeldRef.current !== cfg.keyTrigger) return;
        const pt = lastPointerRef.current;
        openAt(pt.x, pt.y, true);
      }, delay);
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (keyHeldRef.current && e.code === keyHeldRef.current) {
        e.preventDefault();
        if (keyHoldTimerRef.current !== null) {
          clearTimeout(keyHoldTimerRef.current);
          keyHoldTimerRef.current = null;
        }
        keyHeldRef.current = null;
        if (openStateRef.current && openedByKeyRef.current) {
          executeHoveredAndClose();
        }
      }
    };

    const handleBlur = () => {
      closeMenu();
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('pointermove', handlePointerMove, true);
    window.addEventListener('pointerup', handlePointerUp, true);
    window.addEventListener('pointercancel', handlePointerUp, true);
    window.addEventListener('contextmenu', handleContextMenu, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('blur', handleBlur);

    return () => {
      clearHoldTimer();
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('pointermove', handlePointerMove, true);
      window.removeEventListener('pointerup', handlePointerUp, true);
      window.removeEventListener('pointercancel', handlePointerUp, true);
      window.removeEventListener('contextmenu', handleContextMenu, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('blur', handleBlur);
    };
  }, [clearHoldTimer, closeMenu]);

  if (!openState || menuItems.length === 0 || typeof document === 'undefined') {
    return null;
  }

  // Center readout reflects deepest hovered item
  const hoveredR3 = hoveredRing3 !== null ? ring3Items[hoveredRing3] : null;
  const hoveredR2 = hoveredRing2 !== null ? ring2Items[hoveredRing2] : null;
  const centerTitle = hoveredR3
    ? hoveredR3.label
    : hoveredR2
    ? hoveredR2.label
    : activeParent
    ? activeParent.label
    : 'NAVIGATOR';
  const centerSub = hoveredR3
    ? hoveredR3.subLabel || 'Release'
    : hoveredR2
    ? hoveredR2.children
      ? 'Slide out →'
      : hoveredR2.subLabel || 'Release'
    : activeParent
    ? activeParent.children
      ? 'Slide out →'
      : activeParent.subLabel || 'Release'
    : 'Release to cancel';

  const shellPct = Math.max(70, Math.min(98, Math.round(config.opacity * 100)));
  const shellFill = `color-mix(in srgb, var(--bg-surface) ${shellPct}%, transparent)`;
  const wedgeFill = `color-mix(in srgb, var(--bg-modal) ${Math.min(100, shellPct + 4)}%, transparent)`;
  const wedgeActiveFill = `var(--accent-primary)`;
  const wedgeSelectedSoft = `color-mix(in srgb, var(--accent-primary) 16%, var(--bg-modal))`;
  const r2FanStart = ring2Slices.length > 0 ? ring2Slices[0].startDeg - 2 : 0;
  const r2FanEnd = ring2Slices.length > 0 ? ring2Slices[ring2Slices.length - 1].endDeg + 2 : 0;
  const r3FanStart = ring3Slices.length > 0 ? ring3Slices[0].startDeg - 2 : 0;
  const r3FanEnd = ring3Slices.length > 0 ? ring3Slices[ring3Slices.length - 1].endDeg + 2 : 0;

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] pointer-events-none select-none"
      style={{ animation: 'fx-tooltip-fade 90ms ease-out forwards' }}
    >
      <div
        className="absolute"
        style={{
          left: `${openState.cx - SVG_MID}px`,
          top: `${openState.cy - SVG_MID}px`,
          width: `${SVG_SIZE}px`,
          height: `${SVG_SIZE}px`,
        }}
      >
        <svg
          width={SVG_SIZE}
          height={SVG_SIZE}
          viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
          className="overflow-visible"
          style={{ filter: 'drop-shadow(0 8px 22px rgba(0, 0, 0, 0.14))' }}
        >
          {/* Soft backing shells (like reference floating dark/light disc) */}
          <circle
            cx={SVG_MID}
            cy={SVG_MID}
            r={R1_OUTER + 6}
            fill={shellFill}
            stroke="var(--border-default)"
            strokeWidth={1}
          />
          {ring2Items.length > 0 && (
            <path
              d={describeRoundedAnnularWedge(SVG_MID, SVG_MID, R2_INNER - 4, R2_OUTER + 5, r2FanStart, r2FanEnd, 0, 14)}
              fill={shellFill}
              stroke="var(--border-default)"
              strokeWidth={1}
            />
          )}
          {ring3Items.length > 0 && (
            <path
              d={describeRoundedAnnularWedge(SVG_MID, SVG_MID, R3_INNER - 4, R3_OUTER + 5, r3FanStart, r3FanEnd, 0, 14)}
              fill={shellFill}
              stroke="var(--border-default)"
              strokeWidth={1}
            />
          )}

          {/* Ring 3 (Overflow symbols / favorite tools) */}
          {ring3Items.map((item, idx) => {
            const slice = ring3Slices[idx];
            if (!slice) return null;
            const isHov = hoveredRing3 === idx;
            const midPt = polarToCartesian(SVG_MID, SVG_MID, (R3_INNER + R3_OUTER) / 2, slice.midDeg);
            const Icon = item.Icon;
            return (
              <g key={`r3-${item.id}`}>
                <path
                  d={describeRoundedAnnularWedge(SVG_MID, SVG_MID, R3_INNER, R3_OUTER, slice.startDeg, slice.endDeg, 5, 9)}
                  fill={isHov ? wedgeActiveFill : item.isActive ? wedgeSelectedSoft : wedgeFill}
                  stroke={isHov ? 'transparent' : item.isActive ? 'var(--accent-primary)' : 'var(--border-subdued)'}
                  strokeWidth={1}
                />
                {Icon ? (
                  <foreignObject x={midPt.x - 13} y={midPt.y - 20} width={26} height={26}>
                    <div className="w-full h-full flex items-center justify-center">
                      <Icon
                        className={`w-[22px] h-[22px] ${
                          isHov
                            ? 'text-txt-inverse'
                            : item.isActive
                            ? 'text-accent'
                            : 'text-txt-secondary'
                        }`}
                      />
                    </div>
                  </foreignObject>
                ) : null}
                <text
                  x={midPt.x}
                  y={Icon ? midPt.y + 12 : midPt.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={isHov ? 'var(--text-inverse)' : item.isActive ? 'var(--accent-primary)' : 'var(--text-primary)'}
                  fontSize={Math.max(9.5, Math.round(10.5 * scale))}
                  fontWeight={isHov || item.isActive ? 700 : 600}
                >
                  {item.label}
                </text>
              </g>
            );
          })}

          {/* Ring 2 (Contextual sub-menu fan) */}
          {ring2Items.map((item, idx) => {
            const slice = ring2Slices[idx];
            if (!slice) return null;
            const isHov = hoveredRing2 === idx;
            const midPt = polarToCartesian(SVG_MID, SVG_MID, (R2_INNER + R2_OUTER) / 2, slice.midDeg);
            const Icon = item.Icon;
            return (
              <g key={`r2-${item.id}`}>
                <path
                  d={describeRoundedAnnularWedge(SVG_MID, SVG_MID, R2_INNER, R2_OUTER, slice.startDeg, slice.endDeg, 5, 10)}
                  fill={isHov ? wedgeActiveFill : item.isActive ? wedgeSelectedSoft : wedgeFill}
                  stroke={isHov ? 'transparent' : item.isActive ? 'var(--accent-primary)' : 'var(--border-subdued)'}
                  strokeWidth={1}
                />
                {Icon ? (
                  <foreignObject x={midPt.x - 13} y={midPt.y - 20} width={26} height={26}>
                    <div className="w-full h-full flex items-center justify-center">
                      <Icon
                        className={`w-[22px] h-[22px] ${
                          isHov
                            ? 'text-txt-inverse'
                            : item.isActive
                            ? 'text-accent'
                            : 'text-txt-secondary'
                        }`}
                      />
                    </div>
                  </foreignObject>
                ) : null}
                <text
                  x={midPt.x}
                  y={Icon ? midPt.y + 12 : midPt.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={isHov ? 'var(--text-inverse)' : item.isActive ? 'var(--accent-primary)' : 'var(--text-primary)'}
                  fontSize={Math.max(9.5, Math.round(10.5 * scale))}
                  fontWeight={isHov || item.isActive ? 700 : 600}
                >
                  {item.label}
                </text>
              </g>
            );
          })}

          {/* Ring 1 (Main Hub) */}
          {menuItems.map((item, idx) => {
            const slice = ring1Slices[idx];
            if (!slice) return null;
            const isHov = hoveredRing1 === idx;
            const Icon = item.Icon;
            const midPt = polarToCartesian(SVG_MID, SVG_MID, (R1_INNER + R1_OUTER) / 2, slice.midDeg);

            return (
              <g key={`r1-${item.id}`}>
                <path
                  d={describeRoundedAnnularWedge(SVG_MID, SVG_MID, R1_INNER, R1_OUTER, slice.startDeg, slice.endDeg, 6, 11)}
                  fill={isHov ? wedgeActiveFill : wedgeFill}
                  stroke={isHov ? 'transparent' : 'var(--border-subdued)'}
                  strokeWidth={1}
                />
                {Icon && (
                  <foreignObject
                    x={midPt.x - 14}
                    y={config.showLabelsOnRing1 ? midPt.y - 19 : midPt.y - 14}
                    width={28}
                    height={28}
                  >
                    <div className="w-full h-full flex items-center justify-center">
                      <Icon
                        className={`${
                          config.showLabelsOnRing1 ? 'w-[22px] h-[22px]' : 'w-[24px] h-[24px]'
                        } transition-colors ${
                          isHov ? 'text-txt-inverse' : 'text-txt-secondary'
                        }`}
                      />
                    </div>
                  </foreignObject>
                )}
                {config.showLabelsOnRing1 && (
                  <text
                    x={midPt.x}
                    y={midPt.y + 13}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={isHov ? 'var(--text-inverse)' : 'var(--text-secondary)'}
                    fontSize={9.5}
                    fontWeight={isHov ? 700 : 600}
                  >
                    {item.label}
                  </text>
                )}
              </g>
            );
          })}

          {/* Crisp center pill readout (no heavy double-ring shadow bleed) */}
          <rect
            x={SVG_MID - Math.round(48 * scale)}
            y={SVG_MID - Math.round(18 * scale)}
            width={Math.round(96 * scale)}
            height={Math.round(36 * scale)}
            rx={Math.round(18 * scale)}
            fill="var(--bg-modal)"
            stroke="var(--border-default)"
            strokeWidth={1}
          />
          <text
            x={SVG_MID}
            y={SVG_MID - 4}
            textAnchor="middle"
            dominantBaseline="central"
            fill="var(--text-primary)"
            fontSize={Math.max(10, Math.round(10.5 * scale))}
            fontWeight={700}
            letterSpacing="0.04em"
          >
            {centerTitle.length > 10 ? `${centerTitle.slice(0, 9)}…` : centerTitle.toUpperCase()}
          </text>
          <text
            x={SVG_MID}
            y={SVG_MID + 9}
            textAnchor="middle"
            dominantBaseline="central"
            fill="var(--text-muted)"
            fontSize={Math.max(8, Math.round(8.5 * scale))}
            fontWeight={500}
          >
            {centerSub.length > 15 ? `${centerSub.slice(0, 14)}…` : centerSub}
          </text>
        </svg>
      </div>
    </div>,
    document.body
  );
};
