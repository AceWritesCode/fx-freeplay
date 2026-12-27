import React, { useState } from 'react';
import { RgbaStringColorPicker } from 'react-colorful';
import { ChevronDown, Pipette } from 'lucide-react';

interface VelaColorPickerProps {
  color: string;
  recentColors: string[];
  onSaveRecentColor: (rgbaColor: string) => void;
  onChange: (color: string) => void;
}

const SHADES_OF_GRAY = [
  '#ffffff',
  '#cccccc',
  '#999999',
  '#777777',
  '#555555',
  '#333333',
  '#222222',
  '#000000',
];

const COLOR_GRID = [
  ['#ffebee', '#fce4ec', '#f3e5f5', '#e8eaf6', '#e3f2fd', '#e0f7fa', '#e8f5e9', '#fff3e0'],
  ['#ffcdd2', '#f8bbd0', '#e1bee7', '#c5cae9', '#bbdefb', '#b2ebf2', '#c8e6c9', '#ffe0b2'],
  ['#ef9a9a', '#f48fb1', '#ce93d8', '#9fa8da', '#90caf9', '#80deea', '#a5d6a7', '#ffcc80'],
  ['#e57373', '#f06292', '#ba68c8', '#7986cb', '#64b5f6', '#4dd0e1', '#81c784', '#ffb74d'],
  ['#ef5350', '#ec407a', '#ab47bc', '#5c6bc0', '#42a5f5', '#26c6da', '#66bb6a', '#ffa726'],
  ['#f44336', '#e91e63', '#9c27b0', '#3f51b5', '#2196f3', '#00bcd4', '#4caf50', '#ff9800'],
  ['#e53935', '#d81b60', '#8e24aa', '#3949ab', '#1e88e5', '#00acc1', '#43a047', '#fb8c00'],
  ['#c62828', '#ad1457', '#6a1b9a', '#283593', '#1565c0', '#00838f', '#2e7d32', '#ef6c00'],
];

const MAX_RECENT_COLORS = 8;

function toRgbaString(str: string): string {
  if (str.startsWith('rgba')) return str;
  if (str.startsWith('rgb(')) {
    return str.replace('rgb(', 'rgba(').replace(')', ', 1)');
  }
  if (str.startsWith('#')) {
    const hex = str.replace('#', '');
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 1;
    if (hex.length === 3) {
      r = parseInt(hex[0] + hex[0], 16);
      g = parseInt(hex[1] + hex[1], 16);
      b = parseInt(hex[2] + hex[2], 16);
    } else if (hex.length === 6) {
      r = parseInt(hex.substring(0, 2), 16);
      g = parseInt(hex.substring(2, 4), 16);
      b = parseInt(hex.substring(4, 6), 16);
    } else if (hex.length === 8) {
      r = parseInt(hex.substring(0, 2), 16);
      g = parseInt(hex.substring(2, 4), 16);
      b = parseInt(hex.substring(4, 6), 16);
      a = parseInt(hex.substring(6, 8), 16) / 255;
    }
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }
  return 'rgba(0,0,0,1)';
}

function extractHex(rgbaStr: string): string {
  const match = rgbaStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!match) return '#000000';
  const r = parseInt(match[1], 10).toString(16).padStart(2, '0');
  const g = parseInt(match[2], 10).toString(16).padStart(2, '0');
  const b = parseInt(match[3], 10).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

function hexToRgba(hex: string, alpha: number): string {
  const rgbMatch = hex.trim().match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${alpha})`;
  }
  let clean = hex.replace('#', '');
  if (clean.length === 3) {
    clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
  }
  const r = parseInt(clean.substring(0, 2), 16) || 0;
  const g = parseInt(clean.substring(2, 4), 16) || 0;
  const b = parseInt(clean.substring(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function parseRgba(rgbaStr: string) {
  const match = rgbaStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
  if (!match) return { r: 0, g: 0, b: 0, a: 1 };
  return {
    r: parseInt(match[1], 10),
    g: parseInt(match[2], 10),
    b: parseInt(match[3], 10),
    a: match[4] !== undefined ? parseFloat(match[4]) : 1,
  };
}

function rgbaToHsla(r: number, g: number, b: number, a: number) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      case bn:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
    a: Math.round(a * 100),
  };
}

function hslaToRgba(h: number, s: number, l: number, a: number) {
  const hn = h / 360;
  const sn = s / 100;
  const ln = l / 100;
  let r = ln;
  let g = ln;
  let b = ln;

  if (sn !== 0) {
    const hue2rgb = (p: number, q: number, t: number) => {
      let tn = t;
      if (tn < 0) tn += 1;
      if (tn > 1) tn -= 1;
      if (tn < 1 / 6) return p + (q - p) * 6 * tn;
      if (tn < 1 / 2) return q;
      if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
      return p;
    };

    const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
    const p = 2 * ln - q;
    r = hue2rgb(p, q, hn + 1 / 3);
    g = hue2rgb(p, q, hn);
    b = hue2rgb(p, q, hn - 1 / 3);
  }

  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(b * 255),
    a: a / 100,
  };
}

interface EyeDropperAPI {
  open: () => Promise<{ sRGBHex: string }>;
}

export const VelaColorPicker: React.FC<VelaColorPickerProps> = ({
  color,
  recentColors,
  onSaveRecentColor,
  onChange,
}) => {
  const rgbaColor = toRgbaString(color);
  const { r, g, b, a } = parseRgba(rgbaColor);
  const hsla = rgbaToHsla(r, g, b, a);
  const derivedHex = extractHex(rgbaColor).toUpperCase().replace('#', '');

  const [format, setFormat] = useState<'HEX' | 'RGB' | 'HSL'>('HEX');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState<string | null>(null);

  const hasEyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window;

  const filledRecent = [
    ...recentColors,
    ...Array(MAX_RECENT_COLORS).fill(''),
  ].slice(0, MAX_RECENT_COLORS);

  const handleColorChange = (newColor: string) => {
    setHexDraft(null);
    onChange(toRgbaString(newColor));
  };

  const handleSwatchClick = (swatch: string) => {
    setHexDraft(null);
    onChange(hexToRgba(swatch, a));
  };

  const handleHexInputChange = (val: string) => {
    const clean = val.startsWith('#') ? val.slice(1) : val;
    if (!/^[0-9A-Fa-f]*$/.test(clean) || clean.length > 6) return;
    setHexDraft(clean.toUpperCase());
    if (clean.length === 6) {
      onChange(hexToRgba(`#${clean}`, a));
      setHexDraft(null);
    }
  };

  const handleRgbChange = (key: 'r' | 'g' | 'b' | 'a', val: string) => {
    if (val !== '' && !/^\d+$/.test(val)) return;
    const num = val === '' ? 0 : parseInt(val, 10);
    if (key === 'a' ? num > 100 : num > 255) return;

    const nr = key === 'r' ? num : r;
    const ng = key === 'g' ? num : g;
    const nb = key === 'b' ? num : b;
    const na = key === 'a' ? num / 100 : a;
    onChange(`rgba(${nr}, ${ng}, ${nb}, ${na})`);
  };

  const handleHslChange = (key: 'h' | 's' | 'l' | 'a', val: string) => {
    if (val !== '' && !/^\d+$/.test(val)) return;
    const num = val === '' ? 0 : parseInt(val, 10);
    if (key === 'h' ? num > 360 : num > 100) return;

    const nh = key === 'h' ? num : hsla.h;
    const ns = key === 's' ? num : hsla.s;
    const nl = key === 'l' ? num : hsla.l;
    const na = key === 'a' ? num : hsla.a;
    const nextRgb = hslaToRgba(nh, ns, nl, na);
    onChange(`rgba(${nextRgb.r}, ${nextRgb.g}, ${nextRgb.b}, ${nextRgb.a})`);
  };

  const handleEyedropper = async () => {
    if (!hasEyeDropper) return;
    try {
      const ED = (window as unknown as { EyeDropper?: new () => EyeDropperAPI }).EyeDropper;
      if (!ED) return;
      const eyeDropper = new ED();
      const result = await eyeDropper.open();
      handleColorChange(result.sRGBHex);
    } catch {
      // Cancelled by user
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if ((e.target as HTMLElement)?.tagName !== 'INPUT') {
          e.preventDefault();
        }
        e.stopPropagation();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      className="flex bg-surface rounded-xl shadow-2xl border border-border-def p-4 gap-6 select-none"
      style={{ width: '560px' }}
    >
      <style>{`
        .vela-picker-wrapper .react-colorful {
          width: 100% !important;
          height: auto !important;
          background: none !important;
          box-shadow: none !important;
          border: none !important;
          gap: 8px !important;
        }
        .vela-picker-wrapper .react-colorful__saturation {
          height: 190px !important;
          border-radius: 8px !important;
          border-bottom: none !important;
        }
        .vela-picker-wrapper .react-colorful__hue,
        .vela-picker-wrapper .react-colorful__alpha {
          height: 12px !important;
          border-radius: 6px !important;
          width: calc(100% - 40px) !important;
          margin-left: 40px !important;
        }
        .vela-picker-wrapper .react-colorful__alpha-gradient {
          border-radius: 6px !important;
        }
        .vela-picker-wrapper .react-colorful__hue-pointer,
        .vela-picker-wrapper .react-colorful__alpha-pointer {
          width: 16px !important;
          height: 16px !important;
          border-radius: 50% !important;
        }
      `}</style>

      {/* Left Side: Predefined Grid */}
      <div className="flex flex-col gap-2 border-r border-border-def pr-6">
        <div className="flex gap-1.5">
          {SHADES_OF_GRAY.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => handleSwatchClick(c)}
              className="w-6 h-6 rounded border border-border-def hover:scale-110 transition-transform flex items-center justify-center cursor-pointer"
              style={{ backgroundColor: c }}
            >
              {extractHex(rgbaColor).toLowerCase() === c && (
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke={c === '#ffffff' ? '#000' : '#fff'}
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              )}
            </button>
          ))}
        </div>

        <div className="w-full h-px bg-border-sub my-1" />

        <div className="flex flex-col gap-1.5">
          {COLOR_GRID.map((row, i) => (
            <div key={i} className="flex gap-1.5">
              {row.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => handleSwatchClick(c)}
                  className="w-6 h-6 rounded border border-border-def hover:scale-110 transition-transform flex items-center justify-center cursor-pointer"
                  style={{ backgroundColor: c }}
                >
                  {extractHex(rgbaColor).toLowerCase() === c && (
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke={i < 3 ? '#000' : '#fff'}
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </button>
              ))}
            </div>
          ))}
        </div>

        <div className="w-full h-px bg-border-sub my-1" />

        <div className="flex gap-1.5 min-h-[24px]">
          {filledRecent.map((c, i) => (
            <button
              key={`${c}-${i}`}
              type="button"
              onClick={() => c && handleSwatchClick(c)}
              className={`w-6 h-6 rounded border ${
                c
                  ? 'border-border-def hover:scale-110 cursor-pointer'
                  : 'border-border-sub cursor-default'
              } transition-transform flex items-center justify-center`}
              style={c ? { backgroundColor: c } : undefined}
              title={c ? 'Recent color' : 'Empty slot'}
            />
          ))}
        </div>
      </div>

      {/* Right Side: Custom RgbaStringColorPicker */}
      <div className="flex flex-col flex-1 gap-4 justify-between">
        <div className="relative vela-picker-wrapper">
          <RgbaStringColorPicker color={rgbaColor} onChange={handleColorChange} />

          {hasEyeDropper && (
            <button
              type="button"
              onClick={handleEyedropper}
              className="absolute left-0 bottom-0 w-8 h-8 flex items-center justify-center rounded-full bg-surface-elevated hover:bg-surface-active border border-border-def text-txt-secondary hover:text-accent transition-colors shadow-sm cursor-pointer"
              title="Pick color from screen"
            >
              <Pipette className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Dynamic Format & Segmented Inputs */}
        <div className="flex gap-2 items-stretch text-xs">
          <div className="relative">
            <button
              type="button"
              onClick={() => setIsDropdownOpen((p) => !p)}
              className="flex items-center gap-2 bg-surface-elevated border border-border-def rounded-lg px-2.5 py-1.5 outline-none text-txt-primary font-semibold cursor-pointer select-none min-w-[72px] justify-between h-8 transition-colors hover:bg-surface-active"
            >
              <span>{format}</span>
              <ChevronDown className="w-3.5 h-3.5 text-txt-muted" />
            </button>
            {isDropdownOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setIsDropdownOpen(false)}
                />
                <div className="absolute left-0 bottom-full mb-1.5 w-24 bg-modal-bg border border-border-def rounded-lg shadow-2xl z-50 py-1 font-semibold">
                  {(['HEX', 'RGB', 'HSL'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => {
                        setFormat(fmt);
                        setIsDropdownOpen(false);
                      }}
                      className={`w-full text-left px-3 py-1.5 text-xs hover:bg-surface-hover transition-colors cursor-pointer ${
                        format === fmt ? 'text-accent font-bold' : 'text-txt-secondary'
                      }`}
                    >
                      {fmt}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="flex flex-1 items-stretch bg-surface-elevated border border-border-def rounded-lg overflow-hidden h-8">
            {format === 'HEX' && (
              <>
                <div className="flex-1 min-w-0 flex items-center px-2.5 border-r border-border-def h-full">
                  <span className="text-txt-muted mr-1 select-none font-mono">#</span>
                  <input
                    type="text"
                    value={hexDraft ?? derivedHex}
                    onChange={(e) => handleHexInputChange(e.target.value)}
                    onBlur={() => setHexDraft(null)}
                    className="bg-transparent w-full h-full outline-none text-txt-primary font-mono uppercase text-left text-xs"
                    maxLength={7}
                    placeholder="000000"
                  />
                </div>
                <div className="relative w-20 flex-shrink-0 flex items-center h-full">
                  <input
                    type="text"
                    value={Math.round(a * 100)}
                    onChange={(e) => handleRgbChange('a', e.target.value)}
                    className="bg-transparent text-center w-full h-full pr-5 outline-none text-txt-primary font-mono text-xs"
                    maxLength={3}
                  />
                  <span className="absolute right-2.5 text-[9px] text-txt-muted select-none">
                    %
                  </span>
                </div>
              </>
            )}

            {format === 'RGB' && (
              <>
                {(
                  [
                    ['r', r],
                    ['g', g],
                    ['b', b],
                  ] as const
                ).map(([k, v]) => (
                  <input
                    key={k}
                    type="text"
                    value={v}
                    onChange={(e) => handleRgbChange(k, e.target.value)}
                    className="bg-transparent border-r border-border-def text-center w-full h-full outline-none text-txt-primary font-mono flex-1 min-w-0 text-xs"
                    maxLength={3}
                  />
                ))}
                <div className="relative flex-1 min-w-0 flex items-center h-full">
                  <input
                    type="text"
                    value={Math.round(a * 100)}
                    onChange={(e) => handleRgbChange('a', e.target.value)}
                    className="bg-transparent text-center w-full h-full pr-3.5 outline-none text-txt-primary font-mono text-xs"
                    maxLength={3}
                  />
                  <span className="absolute right-1 text-[9px] text-txt-muted select-none">
                    %
                  </span>
                </div>
              </>
            )}

            {format === 'HSL' && (
              <>
                <input
                  type="text"
                  value={hsla.h}
                  onChange={(e) => handleHslChange('h', e.target.value)}
                  className="bg-transparent border-r border-border-def text-center w-full h-full outline-none text-txt-primary font-mono flex-1 min-w-0 text-xs"
                  maxLength={3}
                />
                {(
                  [
                    ['s', hsla.s],
                    ['l', hsla.l],
                  ] as const
                ).map(([k, v]) => (
                  <div
                    key={k}
                    className="relative flex-1 min-w-0 flex items-center border-r border-border-def h-full"
                  >
                    <input
                      type="text"
                      value={v}
                      onChange={(e) => handleHslChange(k, e.target.value)}
                      className="bg-transparent text-center w-full h-full pr-3.5 outline-none text-txt-primary font-mono text-xs"
                      maxLength={3}
                    />
                    <span className="absolute right-1 text-[9px] text-txt-muted select-none">
                      %
                    </span>
                  </div>
                ))}
                <div className="relative flex-1 min-w-0 flex items-center h-full">
                  <input
                    type="text"
                    value={hsla.a}
                    onChange={(e) => handleHslChange('a', e.target.value)}
                    className="bg-transparent text-center w-full h-full pr-3.5 outline-none text-txt-primary font-mono text-xs"
                    maxLength={3}
                  />
                  <span className="absolute right-1 text-[9px] text-txt-muted select-none">
                    %
                  </span>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => onSaveRecentColor(rgbaColor)}
            className="flex-1 bg-accent hover:bg-accent-hover text-txt-inverse py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer shadow-sm"
          >
            Add to Library
          </button>
        </div>
      </div>
    </div>
  );
};
