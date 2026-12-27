import React, { useEffect, useRef, useState } from 'react';
import type { IndicatorHandle, InputSchema, InputValue } from '@luxalgo/vela';
import { RotateCcw, Sliders, X } from 'lucide-react';
import { Select } from '@v2/features/common/Select';
import { NumberInput } from '@v2/features/common/NumberInput';
import { VelaCheckbox } from '../charting-workspace/components/VelaCheckbox';
import { persistChartIndicators } from './indicatorBridge';

interface IndicatorSettingsModalProps {
  handle: IndicatorHandle | null;
  chart: unknown;
  chartKey: string;
  onClose: () => void;
}

type SettingsTab = 'inputs' | 'props';

export const IndicatorSettingsModal: React.FC<IndicatorSettingsModalProps> = ({
  handle,
  chart,
  chartKey,
  onClose,
}) => {
  const [tab, setTab] = useState<SettingsTab>('inputs');
  const [inputDraft, setInputDraft] = useState<Record<string, InputValue>>({});
  const [propDraft, setPropDraft] = useState<Record<string, InputValue>>({});
  const initialInputsRef = useRef<Record<string, InputValue>>({});
  const initialPropsRef = useRef<Record<string, InputValue>>({});

  useEffect(() => {
    if (!handle) return;
    const initIn = { ...(handle.inputValues?.() ?? {}) };
    const initPr = { ...(handle.propValues?.() ?? {}) };
    initialInputsRef.current = initIn;
    initialPropsRef.current = initPr;
    setInputDraft(initIn);
    setPropDraft(initPr);
    setTab(handle.inputs.length > 0 ? 'inputs' : 'props');
  }, [handle]);

  if (!handle) return null;

  const inputsSchema = handle.inputs ?? [];
  const propsSchema = handle.props ?? [];

  const updateInput = (key: string, val: InputValue) => {
    setInputDraft((prev) => {
      const next = { ...prev, [key]: val };
      try {
        handle.setInputs?.(next);
      } catch {
        /* ignore live update error */
      }
      return next;
    });
  };

  const updateProp = (key: string, val: InputValue) => {
    setPropDraft((prev) => {
      const next = { ...prev, [key]: val };
      try {
        handle.setProps?.(next);
      } catch {
        /* ignore live update error */
      }
      return next;
    });
  };

  const handleReset = () => {
    const resetIn: Record<string, InputValue> = {};
    for (const s of inputsSchema) resetIn[s.key] = s.defval;
    const resetPr: Record<string, InputValue> = {};
    for (const s of propsSchema) resetPr[s.key] = s.defval;
    setInputDraft(resetIn);
    setPropDraft(resetPr);
    try {
      if (Object.keys(resetIn).length > 0) handle.setInputs?.(resetIn);
      if (Object.keys(resetPr).length > 0) handle.setProps?.(resetPr);
    } catch {
      /* ignore */
    }
  };

  const handleCancel = () => {
    try {
      if (Object.keys(initialInputsRef.current).length > 0) {
        handle.setInputs?.(initialInputsRef.current);
      }
      if (Object.keys(initialPropsRef.current).length > 0) {
        handle.setProps?.(initialPropsRef.current);
      }
    } catch {
      /* ignore */
    }
    onClose();
  };

  const handleOk = () => {
    persistChartIndicators(chartKey, chart);
    onClose();
  };

  const renderField = (
    schema: InputSchema,
    value: InputValue,
    onChange: (next: InputValue) => void
  ) => {
    if (schema.type === 'bool') {
      return (
        <div key={schema.key} className="flex items-center justify-between py-1">
          <VelaCheckbox
            checked={Boolean(value)}
            onChange={(e) => onChange(e.target.checked)}
            label={schema.title}
          />
        </div>
      );
    }

    if (Array.isArray(schema.options) && schema.options.length > 0) {
      return (
        <div key={schema.key} className="flex items-center justify-between gap-3 py-1">
          <span className="text-xs text-txt-secondary truncate">{schema.title}</span>
          <Select
            value={String(value ?? schema.defval ?? '')}
            options={schema.options.map((o) => String(o))}
            onChange={(v) => onChange(v)}
            className="w-40"
          />
        </div>
      );
    }

    if (schema.type === 'int' || schema.type === 'float' || schema.type === 'price') {
      const numericVal = Number(value ?? schema.defval ?? 0);
      return (
        <div key={schema.key} className="flex items-center justify-between gap-3 py-1">
          <span className="text-xs text-txt-secondary truncate">{schema.title}</span>
          <NumberInput
            value={Number.isFinite(numericVal) ? numericVal : 0}
            min={schema.min}
            max={schema.max}
            step={schema.step ?? (schema.type === 'int' ? 1 : 0.1)}
            onChange={(v) => onChange(schema.type === 'int' ? Math.round(v) : v)}
            className="w-28"
          />
        </div>
      );
    }

    if (schema.type === 'color') {
      const colorVal = typeof value === 'string' && value.startsWith('#') ? value : '#2962ff';
      return (
        <div key={schema.key} className="flex items-center justify-between gap-3 py-1">
          <span className="text-xs text-txt-secondary truncate">{schema.title}</span>
          <div className="flex items-center gap-2">
            <input
              type="color"
              value={colorVal.slice(0, 7)}
              onChange={(e) => onChange(e.target.value)}
              className="w-7 h-7 rounded border border-border-def bg-transparent cursor-pointer"
            />
            <span className="text-[11px] font-mono text-txt-muted w-16">{colorVal}</span>
          </div>
        </div>
      );
    }

    if (schema.type === 'text_area') {
      return (
        <div key={schema.key} className="flex flex-col gap-1.5 py-1">
          <span className="text-xs text-txt-secondary">{schema.title}</span>
          <textarea
            rows={3}
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
            className="w-full p-2 rounded-lg bg-app-bg border border-border-def text-xs text-txt-primary outline-none focus:border-accent"
          />
        </div>
      );
    }

    return (
      <div key={schema.key} className="flex items-center justify-between gap-3 py-1">
        <span className="text-xs text-txt-secondary truncate">{schema.title}</span>
        <input
          type="text"
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
          className="w-40 h-7 px-2 rounded-lg bg-app-bg border border-border-def text-xs text-txt-primary outline-none focus:border-accent"
        />
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[125] flex items-center justify-center bg-black/45 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${handle.title} Settings`}
        className="w-full max-w-md max-h-[75vh] rounded-xl bg-surface border border-border-def flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-sub shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Sliders className="w-4 h-4 text-accent shrink-0" />
            <h2 className="text-sm font-bold text-txt-primary truncate">{handle.title}</h2>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            className="p-1.5 rounded-lg text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer"
            aria-label="Close indicator settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {(inputsSchema.length > 0 && propsSchema.length > 0) && (
          <div className="px-4 pt-2.5 flex gap-1 border-b border-border-sub shrink-0">
            <button
              type="button"
              onClick={() => setTab('inputs')}
              className={`px-3 py-1.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                tab === 'inputs'
                  ? 'border-accent text-accent'
                  : 'border-transparent text-txt-muted hover:text-txt-primary'
              }`}
            >
              Inputs
            </button>
            <button
              type="button"
              onClick={() => setTab('props')}
              className={`px-3 py-1.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                tab === 'props'
                  ? 'border-accent text-accent'
                  : 'border-transparent text-txt-muted hover:text-txt-primary'
              }`}
            >
              Properties
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2">
          {tab === 'inputs' &&
            (inputsSchema.length > 0 ? (
              inputsSchema.map((s) =>
                renderField(s, inputDraft[s.key] ?? s.defval, (v) => updateInput(s.key, v))
              )
            ) : (
              <div className="py-8 text-center text-xs text-txt-muted">
                No configurable inputs for this indicator.
              </div>
            ))}
          {tab === 'props' &&
            (propsSchema.length > 0 ? (
              propsSchema.map((s) =>
                renderField(s, propDraft[s.key] ?? s.defval, (v) => updateProp(s.key, v))
              )
            ) : (
              <div className="py-8 text-center text-xs text-txt-muted">
                No configurable properties for this indicator.
              </div>
            ))}
        </div>

        <div className="px-4 py-3 border-t border-border-sub flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={handleReset}
            className="px-2.5 py-1.5 rounded-lg border border-border-def bg-surface hover:bg-surface-hover text-xs text-txt-secondary flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Defaults
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCancel}
              className="px-3 py-1.5 rounded-lg border border-border-def bg-surface hover:bg-surface-hover text-xs font-semibold text-txt-secondary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleOk}
              className="px-3.5 py-1.5 rounded-lg bg-accent hover:bg-accent/90 text-xs font-semibold text-white cursor-pointer"
            >
              OK
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
