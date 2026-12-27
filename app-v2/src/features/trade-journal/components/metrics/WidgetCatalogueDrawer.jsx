import React, { useState, useMemo } from 'react';
import { X, Search, Check, Plus, Eye, Sparkles } from 'lucide-react';
import { WIDGET_REGISTRY, WIDGET_CATEGORIES } from '../../config/widgetRegistry';

// Mini Schematic SVG Thumbnail Generator based on widget category / type
function WidgetThumbnail({ category, id }) {
  if (id.includes('curve') || id.includes('profit')) {
    return (
      <div className="w-16 h-12 rounded bg-surface border border-border/70 flex items-center justify-center p-1.5 shrink-0">
        <svg viewBox="0 0 40 24" className="w-full h-full stroke-emerald-400 fill-none" strokeWidth="2">
          <path d="M 2 18 L 10 16 L 16 19 L 24 10 L 32 12 L 38 4" />
        </svg>
      </div>
    );
  }
  if (id.includes('bar') || id.includes('count')) {
    return (
      <div className="w-16 h-12 rounded bg-surface border border-border/70 flex items-end justify-between p-2 shrink-0 gap-1">
        <div className="w-2 h-4 bg-indigo-500 rounded-t-xs" />
        <div className="w-2 h-7 bg-indigo-500 rounded-t-xs" />
        <div className="w-2 h-5 bg-indigo-500 rounded-t-xs" />
        <div className="w-2 h-8 bg-indigo-500 rounded-t-xs" />
      </div>
    );
  }
  if (id.includes('winrate') || id.includes('donut')) {
    return (
      <div className="w-16 h-12 rounded bg-surface border border-border/70 flex items-center justify-center p-1 shrink-0">
        <div className="w-8 h-8 rounded-full border-3 border-emerald-500 border-t-transparent border-r-indigo-500 -rotate-45" />
      </div>
    );
  }
  if (id.includes('calendar')) {
    return (
      <div className="w-16 h-12 rounded bg-surface border border-border/70 grid grid-cols-4 gap-0.5 p-1.5 shrink-0">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className={`rounded-xs ${i % 3 === 0 ? 'bg-emerald-500/80' : (i % 2 === 0 ? 'bg-rose-500/80' : 'bg-surface-hover')}`} />
        ))}
      </div>
    );
  }
  // Default table / metrics schematic
  return (
    <div className="w-16 h-12 rounded bg-surface border border-border/70 flex flex-col justify-between p-1.5 shrink-0">
      <div className="h-1.5 w-full bg-border/80 rounded" />
      <div className="h-1.5 w-3/4 bg-border/50 rounded" />
      <div className="h-1.5 w-5/6 bg-border/50 rounded" />
    </div>
  );
}

export default function WidgetCatalogueDrawer({
  isOpen,
  onClose,
  activeWidgetIds = [],
  onAddWidget,
  onPreviewWidget
}) {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');

  const allWidgets = useMemo(() => Object.values(WIDGET_REGISTRY), []);

  // Filter widgets by category and search term
  const filteredWidgets = useMemo(() => {
    return allWidgets.filter(w => {
      const matchesCategory =
        selectedCategory === 'All'
          ? true
          : selectedCategory === 'Recommended'
            ? w.recommended
            : w.category === selectedCategory;

      if (!matchesCategory) return false;

      if (!searchTerm.trim()) return true;

      const q = searchTerm.toLowerCase();
      return (
        w.title.toLowerCase().includes(q) ||
        w.question.toLowerCase().includes(q) ||
        w.description.toLowerCase().includes(q) ||
        w.tags.some(t => t.toLowerCase().includes(q))
      );
    });
  }, [allWidgets, selectedCategory, searchTerm]);

  // Group filtered widgets by category for rich section display
  const groupedSections = useMemo(() => {
    const groups = {};
    filteredWidgets.forEach(w => {
      if (!groups[w.category]) {
        groups[w.category] = [];
      }
      groups[w.category].push(w);
    });
    return groups;
  }, [filteredWidgets]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end animate-in fade-in duration-200">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/70 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />

      {/* Drawer Container */}
      <div className="relative w-full max-w-lg bg-surface border-l border-border shadow-2xl flex flex-col h-full z-10 animate-in slide-in-from-right duration-300">
        {/* Header */}
        <div className="p-5 border-b border-border/80 shrink-0">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[11px] font-mono uppercase tracking-widest text-indigo-400 font-semibold flex items-center gap-1.5">
              <Sparkles size={13} />
              <span>Widget Catalogue</span>
            </span>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-muted hover:text-primary rounded-lg hover:bg-surface transition-colors"
              title="Close Catalogue"
            >
              <X size={18} />
            </button>
          </div>
          <h2 className="text-xl font-bold text-white tracking-tight">Add dashboard intelligence</h2>
          <p className="text-xs text-muted mt-1 leading-relaxed">
            Find the right answer for your trading questions, then add widgets to your live custom layout.
          </p>

          {/* Search Input */}
          <div className="relative mt-4">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search widgets, metrics, or questions..."
              className="w-full bg-surface-inset border border-border rounded-lg pl-9 pr-9 py-2 text-xs text-primary placeholder:text-muted focus:outline-none focus:border-indigo-500 transition-colors"
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-primary p-0.5"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Category Filter Pills */}
          <div className="flex items-center gap-1.5 mt-3 overflow-x-auto pb-1 scrollbar-none text-[11px] font-mono">
            {WIDGET_CATEGORIES.map(cat => {
              const isSelected = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-2.5 py-1 rounded-full whitespace-nowrap transition-colors ${
                    isSelected
                      ? 'bg-accent text-txt-inverse font-semibold shadow-xs'
                      : 'bg-surface-inset text-muted hover:text-primary border border-border/80'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Widget Cards List */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {Object.keys(groupedSections).length === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center text-center p-6 text-muted">
              <Search size={32} className="mb-2 opacity-40" />
              <p className="text-sm font-medium text-secondary">No widgets found</p>
              <p className="text-xs text-muted mt-1">Try another search term or select a different category filter.</p>
            </div>
          ) : (
            Object.entries(groupedSections).map(([cat, widgets]) => (
              <div key={cat} className="space-y-3">
                <div className="flex items-center justify-between pb-1 border-b border-border/40">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-muted font-bold">
                    {cat}
                  </span>
                  <span className="text-[10px] font-mono text-muted">
                    {widgets.length} widget{widgets.length > 1 ? 's' : ''}
                  </span>
                </div>

                <div className="space-y-2.5">
                  {widgets.map(w => {
                    const isAdded = activeWidgetIds.includes(w.id);
                    return (
                      <div
                        key={w.id}
                        className={`p-3.5 rounded-xl border transition-all ${
                          isAdded
                            ? 'bg-surface-inset/40 border-border/60 opacity-80'
                            : 'bg-surface-inset hover:bg-surface border-border hover:border-border/90'
                        }`}
                      >
                        <div className="flex items-start gap-3.5">
                          <WidgetThumbnail category={w.category} id={w.id} />

                          <div className="flex-1 min-w-0">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <h3 className="text-sm font-bold text-white tracking-tight">{w.title}</h3>
                                <p className="text-xs font-medium text-indigo-300/90 mt-0.5">{w.question}</p>
                              </div>

                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface border border-border/60 text-muted shrink-0">
                                {w.defaultLayout.w} × {w.defaultLayout.h}
                              </span>
                            </div>

                            <p className="text-[11.5px] text-muted mt-1 leading-snug line-clamp-2">
                              {w.description}
                            </p>

                            <div className="flex items-center justify-between mt-3 pt-2 border-t border-border/50">
                              <div className="flex items-center gap-1.5 overflow-hidden">
                                {w.tags.slice(0, 3).map(t => (
                                  <span key={t} className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-surface text-muted">
                                    {t}
                                  </span>
                                ))}
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                {onPreviewWidget && (
                                  <button
                                    type="button"
                                    onClick={() => onPreviewWidget(w)}
                                    className="px-2.5 py-1 text-[11px] font-medium text-muted hover:text-primary rounded-md hover:bg-surface-hover transition-colors flex items-center gap-1"
                                  >
                                    <Eye size={12} />
                                    <span>Preview</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  disabled={isAdded}
                                  onClick={() => onAddWidget(w)}
                                  className={`px-3 py-1 rounded-md text-[11px] font-mono font-semibold transition-all flex items-center gap-1.5 ${
                                    isAdded
                                      ? 'bg-surface text-emerald-400 border border-emerald-500/30 cursor-default'
                                      : 'bg-accent hover:bg-accent-hover text-txt-inverse shadow-xs active:scale-95'
                                  }`}
                                >
                                  {isAdded ? (
                                    <>
                                      <Check size={12} />
                                      <span>Added</span>
                                    </>
                                  ) : (
                                    <>
                                      <Plus size={12} />
                                      <span>Add</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
