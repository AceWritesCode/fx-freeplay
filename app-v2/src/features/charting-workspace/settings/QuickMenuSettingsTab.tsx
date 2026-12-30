import React, { useState } from 'react';
import { ArrowDown, ArrowUp, Compass, RotateCcw } from 'lucide-react';
import { Select } from '@v2/features/common/Select';
import { VelaCheckbox } from '../components/VelaCheckbox';
import {
  RADIAL_CATEGORY_META,
  computeRing1Slices,
  describeAnnularWedge,
  getDefaultRadialMenuConfig,
  loadRadialMenuConfig,
  polarToCartesian,
  saveRadialMenuConfig,
  type RadialKeyTrigger,
  type RadialMenuConfig,
  type RadialMenuTrigger,
} from '../quick-menu/radialMenuConfig';

export const QuickMenuSettingsTab: React.FC = () => {
  const [cfg, setCfg] = useState<RadialMenuConfig>(() => loadRadialMenuConfig());

  const update = (next: RadialMenuConfig) => {
    setCfg(next);
    saveRadialMenuConfig(next);
  };

  const moveCategory = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= cfg.categories.length) return;
    const nextCats = [...cfg.categories];
    const [moved] = nextCats.splice(index, 1);
    nextCats.splice(target, 0, moved);
    update({ ...cfg, categories: nextCats });
  };

  const toggleCategory = (index: number) => {
    const enabledCount = cfg.categories.filter((c) => c.enabled).length;
    const item = cfg.categories[index];
    // Keep at least 2 slices visible so the wheel stays meaningful
    if (item.enabled && enabledCount <= 2) return;
    const nextCats = cfg.categories.map((c, i) =>
      i === index ? { ...c, enabled: !c.enabled } : c
    );
    update({ ...cfg, categories: nextCats });
  };

  const enabledCats = cfg.categories.filter((c) => c.enabled);
  const previewSlices = computeRing1Slices(enabledCats.length);

  return (
    <div className="flex flex-col gap-5 select-none">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-txt-primary flex items-center gap-2">
            <Compass className="w-4 h-4 text-accent" />
            Quick Navigation Menu
          </h3>
          <p className="text-[11px] text-txt-muted mt-0.5">
            Hold on the chart canvas to open the radial multi-layer wheel for timeframes, favorite tools, symbols, and actions.
          </p>
        </div>
        <button
          type="button"
          onClick={() => update(getDefaultRadialMenuConfig())}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-border-def bg-surface text-[11px] font-semibold text-txt-secondary hover:text-txt-primary hover:bg-surface-hover cursor-pointer shrink-0 transition-colors"
        >
          <RotateCcw className="w-3 h-3" />
          Reset
        </button>
      </div>

      {/* Toggles at top */}
      <div className="flex flex-col gap-3">
        <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider">
          Behavior
        </div>

        <VelaCheckbox
          checked={cfg.enabled}
          onChange={(e) => update({ ...cfg, enabled: e.target.checked })}
          label="Enable Radial Quick Menu"
        />

        <VelaCheckbox
          checked={cfg.showLabelsOnRing1}
          disabled={!cfg.enabled}
          onChange={(e) => update({ ...cfg, showLabelsOnRing1: e.target.checked })}
          label="Show Category Labels on Inner Ring"
        />

        <div className="flex items-center justify-between pt-1">
          <span className="text-xs text-txt-secondary">Hold Key Shortcut</span>
          <Select
            value={cfg.keyTrigger}
            disabled={!cfg.enabled}
            onChange={(val) => update({ ...cfg, keyTrigger: val as RadialKeyTrigger })}
            options={[
              { value: 'Space', label: 'Hold Space' },
              { value: 'Backquote', label: 'Hold ` (~)' },
              { value: 'Tab', label: 'Hold Tab' },
              { value: 'none', label: 'Disabled' },
            ]}
            className="w-44"
          />
        </div>

        <div className="flex items-center justify-between">
          <span className="text-xs text-txt-secondary">Mouse Hold Trigger</span>
          <Select
            value={cfg.trigger}
            disabled={!cfg.enabled}
            onChange={(val) => update({ ...cfg, trigger: val as RadialMenuTrigger })}
            options={[
              { value: 'left_hold', label: 'Left-click Hold' },
              { value: 'middle_hold', label: 'Middle-click Hold' },
              { value: 'right_hold', label: 'Right-click Hold' },
              { value: 'none', label: 'Disabled' },
            ]}
            className="w-44"
          />
        </div>

        <div className="flex items-center justify-between gap-4">
          <span className="text-xs text-txt-secondary">Hold Delay</span>
          <div className="flex items-center gap-2.5 w-44">
            <input
              type="range"
              min={200}
              max={1000}
              step={25}
              disabled={!cfg.enabled}
              value={cfg.holdDelayMs}
              onChange={(e) => update({ ...cfg, holdDelayMs: Number(e.target.value) })}
              className="flex-1 accent-accent cursor-pointer disabled:opacity-40"
            />
            <span className="text-[11px] font-mono text-txt-primary w-11 text-right">
              {cfg.holdDelayMs}ms
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between gap-4">
          <span className="text-xs text-txt-secondary">Menu Size</span>
          <div className="flex items-center gap-2.5 w-44">
            <input
              type="range"
              min={85}
              max={125}
              step={5}
              disabled={!cfg.enabled}
              value={Math.round(cfg.radiusScale * 100)}
              onChange={(e) => update({ ...cfg, radiusScale: Number(e.target.value) / 100 })}
              className="flex-1 accent-accent cursor-pointer disabled:opacity-40"
            />
            <span className="text-[11px] font-mono text-txt-primary w-11 text-right">
              {Math.round(cfg.radiusScale * 100)}%
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between gap-4">
          <span className="text-xs text-txt-secondary">Background Opacity</span>
          <div className="flex items-center gap-2.5 w-44">
            <input
              type="range"
              min={72}
              max={98}
              step={2}
              disabled={!cfg.enabled}
              value={Math.round(cfg.opacity * 100)}
              onChange={(e) => update({ ...cfg, opacity: Number(e.target.value) / 100 })}
              className="flex-1 accent-accent cursor-pointer disabled:opacity-40"
            />
            <span className="text-[11px] font-mono text-txt-primary w-11 text-right">
              {Math.round(cfg.opacity * 100)}%
            </span>
          </div>
        </div>
      </div>

      {/* Ring 1 Layout Customization + Live Mini Preview */}
      <div className="border-t border-border-sub pt-4 flex flex-col gap-3">
        <div className="text-[10px] font-bold text-txt-muted uppercase tracking-wider">
          Inner Ring Categories
        </div>

        <div className="flex gap-4 items-start">
          <div className="flex-1 rounded-xl border border-border-def bg-surface divide-y divide-border-sub overflow-hidden">
            {cfg.categories.map((cat, idx) => {
              const meta = RADIAL_CATEGORY_META[cat.id];
              return (
                <div
                  key={cat.id}
                  className="flex items-center justify-between gap-2 px-3 py-2"
                >
                  <VelaCheckbox
                    checked={cat.enabled}
                    disabled={!cfg.enabled}
                    onChange={() => toggleCategory(idx)}
                    label={
                      <span className="flex flex-col">
                        <span className="text-xs font-semibold text-txt-primary leading-tight">
                          {meta.label}
                        </span>
                        <span className="text-[10px] text-txt-muted leading-tight">
                          {meta.description}
                        </span>
                      </span>
                    }
                  />
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={!cfg.enabled || idx === 0}
                      onClick={() => moveCategory(idx, -1)}
                      className="p-1 rounded text-txt-muted hover:text-txt-primary hover:bg-surface-hover disabled:opacity-25 cursor-pointer"
                      title="Move up"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={!cfg.enabled || idx === cfg.categories.length - 1}
                      onClick={() => moveCategory(idx, 1)}
                      className="p-1 rounded text-txt-muted hover:text-txt-primary hover:bg-surface-hover disabled:opacity-25 cursor-pointer"
                      title="Move down"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Mini SVG Preview */}
          <div className="w-36 shrink-0 flex flex-col items-center gap-1.5 pt-1">
            <svg width={136} height={136} viewBox="0 0 136 136">
              {enabledCats.map((cat, idx) => {
                const slice = previewSlices[idx];
                if (!slice) return null;
                const pt = polarToCartesian(68, 68, 44, slice.midDeg);
                return (
                  <g key={cat.id}>
                    <path
                      d={describeAnnularWedge(68, 68, 25, 63, slice.startDeg, slice.endDeg)}
                      fill={idx === 0 ? 'color-mix(in srgb, var(--accent-primary) 24%, var(--bg-surface))' : 'var(--bg-surface)'}
                      stroke="var(--border-default)"
                      strokeWidth={1}
                    />
                    <text
                      x={pt.x}
                      y={pt.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="var(--text-secondary)"
                      fontSize={6.8}
                      fontWeight={600}
                    >
                      {cat.label.slice(0, 6)}
                    </text>
                  </g>
                );
              })}
              <circle cx={68} cy={68} r={24} fill="var(--bg-modal)" stroke="var(--border-default)" />
              <text
                x={68}
                y={68}
                textAnchor="middle"
                dominantBaseline="central"
                fill="var(--text-primary)"
                fontSize={7}
                fontWeight={700}
              >
                MENU
              </text>
            </svg>
            <span className="text-[10px] text-txt-muted text-center">
              Ring 1 Preview
            </span>
          </div>
        </div>
      </div>

      <div className="text-[10.5px] text-txt-muted bg-surface/60 border border-border-sub rounded-lg px-3 py-2">
        Moving the pointer while holding cancels opening so normal chart panning and dragging always work smoothly.
      </div>
    </div>
  );
};
