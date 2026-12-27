import React from 'react';
import GridLayout, { useContainerWidth } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import {
  GripHorizontal,
  Minus,
  Plus,
  Trash2,
  Check
} from 'lucide-react';
import { WIDGET_REGISTRY } from '../../config/widgetRegistry';
import WidgetCatalogueDrawer from './WidgetCatalogueDrawer';
import BoardSelectorDropdown from './BoardSelectorDropdown';
import { useDashboardLayout } from '../../context/DashboardLayoutContext';

export default function CustomizableGridLayout({
  renderWidget,
  extraTopControls = null
}) {
  const {
    isEditMode,
    setIsEditMode,
    isCatalogueOpen,
    setIsCatalogueOpen,
    boards,
    activeBoardId,
    currentLayout,
    handleSelectBoard,
    handleCreateBoard,
    handleRenameBoard,
    handleDeleteBoard,
    handleTogglePinBoard,
    handleLayoutChange,
    handleCommitLayout,
    handleSave,
    handleCancel,
    handleResetToDefault,
    handleRemoveWidget,
    handleAddWidget
  } = useDashboardLayout();

  const { width, containerRef } = useContainerWidth({ initialWidth: 1200 });
  const activeWidgetIds = (currentLayout || []).map((item) => item.i);

  const gridConfig = React.useMemo(() => ({
    cols: 12,
    rowHeight: 5,
    margin: [16, 0],
    containerPadding: [0, 0],
    maxRows: Infinity
  }), []);

  const dragConfig = React.useMemo(() => ({
    enabled: isEditMode,
    handle: '.grid-drag-handle'
  }), [isEditMode]);

  const resizeConfig = React.useMemo(() => ({
    enabled: isEditMode,
    handles: ['s', 'e', 'se']
  }), [isEditMode]);

  const handleDragOrResizeStart = () => {
    document.body.style.userSelect = 'none';
    document.body.style.webkitUserSelect = 'none';
  };

  const handleDragOrResizeStop = (layout) => {
    document.body.style.userSelect = '';
    document.body.style.webkitUserSelect = '';
    handleCommitLayout(layout);
    window.dispatchEvent(new Event('resize'));
  };

  return (
    <div className={`w-full relative select-none ${isEditMode ? 'pb-24' : 'pb-0'}`}>
      {/* Scoped styles to eliminate resize lag and prevent text selection */}
      <style>{`
        .layout.select-none,
        .react-grid-layout,
        .react-grid-item,
        .react-resizable-handle {
          user-select: none !important;
          -webkit-user-select: none !important;
          -moz-user-select: none !important;
        }
        .react-grid-item.resizing,
        .react-grid-item.react-draggable-dragging {
          transition: none !important;
          z-index: 100 !important;
        }
        .react-resizable-handle {
          touch-action: none !important;
          z-index: 50 !important;
        }
        .react-resizable-handle.react-resizable-handle-se {
          bottom: 16px !important;
          right: 0px !important;
        }
        .react-resizable-handle.react-resizable-handle-s {
          bottom: 16px !important;
          left: 50% !important;
          cursor: ns-resize !important;
        }
        .react-resizable-handle.react-resizable-handle-e {
          right: 0px !important;
          top: 50% !important;
          cursor: ew-resize !important;
        }
      `}</style>

      {/* Extra Top Controls if provided */}
      {extraTopControls && (
        <div className="mb-4">
          {extraTopControls}
        </div>
      )}

      {/* Grid Canvas */}
      <div ref={containerRef} className="w-full">
        {/* Empty Canvas Placeholder */}
        {(!currentLayout || currentLayout.length === 0) && (
          <div className="w-full py-20 my-4 rounded-2xl border-2 border-dashed border-border/70 bg-surface-inset/20 flex flex-col items-center justify-center text-center p-8 space-y-4 animate-in fade-in duration-200">
            <div className="w-14 h-14 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 shadow-inner">
              <Plus size={26} strokeWidth={2} />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-primary">This board is empty</h3>
              <p className="text-xs text-muted max-w-sm">
                Add widgets from the catalogue to build your custom workspace one by one.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setIsEditMode(true);
                setIsCatalogueOpen(true);
              }}
              className="px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-mono font-medium flex items-center gap-2 shadow-sm transition-all hover:scale-105 active:scale-95 cursor-pointer"
            >
              <Plus size={15} strokeWidth={2.5} />
              <span>Add Widget</span>
            </button>
          </div>
        )}

        <GridLayout
          className="layout select-none"
          layout={currentLayout}
          width={width}
          gridConfig={gridConfig}
          dragConfig={dragConfig}
          resizeConfig={resizeConfig}
          cols={12}
          rowHeight={5}
          margin={[16, 0]}
          containerPadding={[0, 0]}
          isDraggable={isEditMode}
          isResizable={isEditMode}
          draggableHandle=".grid-drag-handle"
          onLayoutChange={handleLayoutChange}
          onDragStart={handleDragOrResizeStart}
          onResizeStart={handleDragOrResizeStart}
          onDragStop={handleDragOrResizeStop}
          onResizeStop={handleDragOrResizeStop}
        >
          {(currentLayout || []).map((item) => {
            const reg = WIDGET_REGISTRY[item.i];
            return (
              <div
                key={item.i}
                className="pb-4 select-none"
              >
                <div
                  className={`relative flex flex-col h-full rounded-xl overflow-hidden ${
                    isEditMode
                      ? 'border border-indigo-500/40 shadow-lg shadow-indigo-500/5 bg-surface-inset/60 ring-1 ring-indigo-500/20'
                      : ''
                  }`}
                >
                {/* Edit Mode Top Header: Delete button + Drag Bar Handle */}
                {isEditMode && (
                  <div className="absolute top-2 left-2 right-2 z-30 flex items-center justify-between pointer-events-auto">
                    {/* Delete / Remove Button */}
                    <button
                      type="button"
                      onClick={() => handleRemoveWidget(item.i)}
                      className="w-6 h-6 rounded-full bg-surface-elevated text-rose-400 hover:text-white hover:bg-rose-600 border border-border/80 hover:border-rose-500 flex items-center justify-center transition-all shadow-md active:scale-90 cursor-pointer"
                      title="Remove widget from dashboard"
                    >
                      <Minus size={13} strokeWidth={2.5} />
                    </button>

                    {/* Drag to Move Grabber Pill */}
                    <div
                      className="grid-drag-handle cursor-grab active:cursor-grabbing px-3 py-1 rounded-full bg-surface-elevated/90 backdrop-blur-xs border border-border/80 text-[10.5px] font-mono text-muted hover:text-primary flex items-center gap-1.5 shadow-md transition-colors"
                      title="Click and drag to reposition widget"
                    >
                      <GripHorizontal size={13} className="text-indigo-400" />
                      <span>Drag to move</span>
                    </div>

                    {/* Spacer to balance delete button */}
                    <div className="w-6" />
                  </div>
                )}

                {/* Content Container */}
                <div
                  className={`flex-1 w-full h-full min-h-0 overflow-hidden ${
                    isEditMode ? 'pt-8 pointer-events-none opacity-85 select-none' : ''
                  }`}
                >
                  {renderWidget ? (
                    renderWidget(item.i)
                  ) : (
                    <div className="bento-card p-4 h-full flex items-center justify-center text-xs text-muted font-mono">
                      {reg?.title || item.i}
                    </div>
                  )}
                </div>

                {/* Bottom-right diagonal resize handle indicator in Edit Mode */}
                {isEditMode && (
                  <div className="absolute bottom-1.5 right-1.5 pointer-events-none text-indigo-400/80">
                    <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor">
                      <circle cx="10" cy="10" r="1.2" />
                      <circle cx="10" cy="6" r="1.2" />
                      <circle cx="6" cy="10" r="1.2" />
                      <circle cx="2" cy="10" r="1.2" />
                      <circle cx="10" cy="2" r="1.2" />
                      <circle cx="6" cy="6" r="1.2" />
                    </svg>
                  </div>
                )}
              </div>
            </div>
          );
        })}
        </GridLayout>
      </div>

      {/* Floating Bottom Dock Toolbar (Visible during Edit Mode) */}
      {isEditMode && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 p-1.5 rounded-2xl bg-surface border border-border shadow-xl animate-in slide-in-from-bottom-4 duration-200">
          {/* Active Board Selector Dropdown */}
          <BoardSelectorDropdown
            boards={boards}
            activeBoardId={activeBoardId}
            isEditMode={isEditMode}
            onSelectBoard={handleSelectBoard}
            onCreateBoard={handleCreateBoard}
            onRenameBoard={handleRenameBoard}
            onDeleteBoard={handleDeleteBoard}
            onTogglePinBoard={handleTogglePinBoard}
            onToggleEditMode={() => setIsEditMode(!isEditMode)}
          />

          {/* Reset / Trash Button */}
          <button
            type="button"
            onClick={handleResetToDefault}
            className="p-2 rounded-xl text-muted hover:text-loss hover:bg-loss-muted border border-transparent hover:border-loss-border transition-all cursor-pointer"
            title="Reset to default institutional layout"
          >
            <Trash2 size={16} />
          </button>

          {/* Add Widget Button */}
          <button
            type="button"
            onClick={() => setIsCatalogueOpen(true)}
            className="w-9 h-9 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse flex items-center justify-center shadow-sm transition-all hover:scale-105 active:scale-95 cursor-pointer"
            title="Open Widget Catalogue"
          >
            <Plus size={18} strokeWidth={2.5} />
          </button>

          {/* Cancel Button */}
          <button
            type="button"
            onClick={handleCancel}
            className="px-3 py-1.5 rounded-xl text-xs font-mono font-medium text-muted hover:text-primary hover:bg-surface-hover transition-colors cursor-pointer"
          >
            Cancel
          </button>

          {/* Save Button */}
          <button
            type="button"
            onClick={handleSave}
            className="px-4 py-1.5 rounded-xl text-xs font-mono font-bold bg-accent hover:bg-accent-hover text-txt-inverse shadow-sm transition-all hover:scale-105 active:scale-95 flex items-center gap-1.5 cursor-pointer"
          >
            <Check size={14} strokeWidth={2.5} />
            <span>Save</span>
          </button>
        </div>
      )}

      {/* Widget Catalogue Drawer */}
      <WidgetCatalogueDrawer
        isOpen={isCatalogueOpen}
        onClose={() => setIsCatalogueOpen(false)}
        activeWidgetIds={activeWidgetIds}
        onAddWidget={handleAddWidget}
      />
    </div>
  );
}
