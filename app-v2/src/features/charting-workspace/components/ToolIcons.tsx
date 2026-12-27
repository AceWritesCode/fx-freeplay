import React from 'react';
import {
  Activity,
  BarChart2,
  Brush,
  CandlestickChart,
  Circle,
  GitCommitHorizontal,
  Highlighter,
  Layers,
  LineChart,
  PenLine,
  Ruler,
  Shapes,
  SlidersHorizontal,
  Spline,
  Square,
  TrendingUp,
  Triangle,
  Type,
  Waves,
} from 'lucide-react';
import { getVelaDrawingIconSvg } from '../toolbars/velaDrawingIconMap';
import type { ChartStyle, CursorToolId, DrawingToolItem, LayoutType } from '../types/workspace';

export const ToolIconWrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="w-[28px] h-[28px] flex items-center justify-center flex-shrink-0 text-current pointer-events-none select-none">
    {children}
  </span>
);

export const HomeHubIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 28 28"
    className={className}
    fill="none"
    stroke="currentColor"
    strokeWidth="0.875"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4.5 13.5L14 5.5l9.5 8" />
    <path d="M7 11.5V22a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V11.5" />
    <path d="M11.5 23v-6a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6" />
  </svg>
);

export const DotCursorIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} aria-hidden="true">
    <circle fill="currentColor" cx="14" cy="14" r="3" />
  </svg>
);

export const NormalMagnetIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} aria-hidden="true">
    <g fill="currentColor" fillRule="evenodd">
      <path
        fillRule="nonzero"
        d="M14 10a2 2 0 0 0-2 2v11H6V12c0-4.416 3.584-8 8-8s8 3.584 8 8v11h-6V12a2 2 0 0 0-2-2zm-3 2a3 3 0 0 1 6 0v10h4V12c0-3.864-3.136-7-7-7s-7 3.136-7 7v10h4V12z"
      />
      <path d="M6.5 18h5v1h-5zm10 0h5v1h-5z" />
    </g>
  </svg>
);

export const WeakMagnetIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} aria-hidden="true">
    <g fill="currentColor" fillRule="evenodd">
      <path
        fillRule="nonzero"
        d="M14 10a2 2 0 0 0-2 2v11H6V12c0-4.416 3.584-8 8-8s8 3.584 8 8v11h-6V12a2 2 0 0 0-2-2zm-3 2a3 3 0 0 1 6 0v10h4V12c0-3.864-3.136-7-7-7s-7 3.136-7 7v10h4V12z"
      />
      <path d="M6.5 18h5v1h-5zm10 0h5v1h-5z" />
    </g>
  </svg>
);

export const StrongMagnetIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} aria-hidden="true">
    <path
      fill="currentColor"
      fillRule="nonzero"
      d="M14 5a7 7 0 0 0-7 7v3h4v-3a3 3 0 1 1 6 0v3h4v-3a7 7 0 0 0-7-7zm7 11h-4v3h4v-3zm-10 0H7v3h4v-3zm-5-4a8 8 0 1 1 16 0v8h-6v-8a2 2 0 1 0-4 0v8H6v-8zm3.293 11.294l-1.222-2.037.858-.514 1.777 2.963-2 1 1.223 2.037-.858.514-1.778-2.963 2-1zm9.778-2.551l.858.514-1.223 2.037 2 1-1.777 2.963-.858-.514 1.223-2.037-2-1 1.777-2.963z"
    />
  </svg>
);

export const MeasureIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} aria-hidden="true">
    <path
      fill="currentColor"
      d="M2 9.75a1.5 1.5 0 0 0-1.5 1.5v5.5a1.5 1.5 0 0 0 1.5 1.5h24a1.5 1.5 0 0 0 1.5-1.5v-5.5a1.5 1.5 0 0 0-1.5-1.5zm0 1h3v2.5h1v-2.5h3.25v3.9h1v-3.9h3.25v2.5h1v-2.5h3.25v3.9h1v-3.9H22v2.5h1v-2.5h3a.5.5 0 0 1 .5.5v5.5a.5.5 0 0 1-.5.5H2a.5.5 0 0 1-.5-.5v-5.5a.5.5 0 0 1 .5-.5z"
      transform="rotate(-45 14 14)"
    />
  </svg>
);

export const ZoomInIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 28 28"
    className={className}
    fill="currentColor"
    aria-hidden="true"
  >
    <path d="M17.646 18.354l4 4 .708-.708-4-4z" />
    <path d="M12.5 21a8.5 8.5 0 1 1 0-17 8.5 8.5 0 0 1 0 17zm0-1a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15z" />
    <path d="M9 13h7v-1H9z" />
    <path d="M13 16V9h-1v7z" />
  </svg>
);

export const ZoomOutIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 28 28"
    className={className}
    fill="currentColor"
    aria-hidden="true"
  >
    <path d="M17.646 18.354l4 4 .708-.708-4-4z" />
    <path d="M12.5 21a8.5 8.5 0 1 1 0-17 8.5 8.5 0 0 1 0 17zm0-1a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15z" />
    <path d="M9 13h7v-1H9z" />
  </svg>
);

export const StayInDrawingModeIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} aria-hidden="true">
    <path
      fill="currentColor"
      d="M17.27 4.56a2.5 2.5 0 0 0-3.54 0l-.58.59-9 9-1 1-.15.14V20h4.7l.15-.15 1-1 9-9 .59-.58a2.5 2.5 0 0 0 0-3.54l-1.17-1.17Zm-2.83.7a1.5 1.5 0 0 1 2.12 0l1.17 1.18a1.5 1.5 0 0 1 0 2.12l-.23.23-3.3-3.29.24-.23Zm-.94.95 3.3 3.29-8.3 8.3-3.3-3.3 8.3-8.3Zm-9 9 3.3 3.29-.5.5H4v-3.3l.5-.5Zm16.5.29a1.5 1.5 0 0 0-3 0V18h4.5c.83 0 1.5.67 1.5 1.5v4c0 .83-.67 1.5-1.5 1.5h-6a1.5 1.5 0 0 1-1.5-1.5v-4c0-.83.67-1.5 1.5-1.5h.5v-2.5a2.5 2.5 0 0 1 5 0v.5h-1v-.5ZM16.5 19a.5.5 0 0 0-.5.5v4c0 .28.22.5.5.5h6a.5.5 0 0 0 .5-.5v-4a.5.5 0 0 0-.5-.5h-6Zm2.5 4v-2h1v2h-1Z"
    />
  </svg>
);

export const LockAllDrawingsIcon: React.FC<{ locked: boolean; className?: string }> = ({
  locked,
  className = 'w-full h-full text-current',
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 28 28"
    className={className}
    fill="none"
    aria-hidden="true"
  >
    {locked ? (
      <path
        fill="currentColor"
        d="M14 4a4 4 0 0 1 4 4v3h1.5a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 6 20.5v-7A2.5 2.5 0 0 1 8.5 11H10V8a4 4 0 0 1 4-4m-5.5 8A1.5 1.5 0 0 0 7 13.5v7A1.5 1.5 0 0 0 8.5 22h11a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5zm5.5 3a1 1 0 0 1 1 1v2a1 1 0 1 1-2 0v-2a1 1 0 0 1 1-1m0-10a3 3 0 0 0-3 3v3h6V8a3 3 0 0 0-3-3"
      />
    ) : (
      <path
        fill="currentColor"
        d="M9.877 3.607a3.997 3.997 0 0 1 5.508 1.27l.026.043-.848.53-.01-.017-.005.004a2.998 2.998 0 0 0-5.474 2.226 3 3 0 0 0 .302.79l.08.133L10.964 11H19.5l.256.012A2.5 2.5 0 0 1 22 13.5v7a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 6 20.5v-7a2.5 2.5 0 0 1 2.244-2.488L8.5 11h1.27L8.612 9.15a4 4 0 0 1-.58-1.645 4 4 0 0 1 1.845-3.898M8.5 12A1.5 1.5 0 0 0 7 13.5v7A1.5 1.5 0 0 0 8.5 22h11a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5zm5.5 3a1 1 0 0 1 1 1v2a1 1 0 1 1-2 0v-2a1 1 0 0 1 1-1"
      />
    )}
  </svg>
);

export const HideAllDrawingsIcon: React.FC<{ hidden?: boolean; className?: string }> = ({
  hidden = false,
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} aria-hidden="true">
    <path
      fill="currentColor"
      fillRule="evenodd"
      d="M5 10.76l-.41-.72-.03-.04.03-.04a15 15 0 012.09-2.9c1.47-1.6 3.6-3.12 6.32-3.12 2.73 0 4.85 1.53 6.33 3.12a15.01 15.01 0 012.08 2.9l.03.04-.03.04a15 15 0 01-2.09 2.9c-1.47 1.6-3.6 3.12-6.32 3.12-2.73 0-4.85-1.53-6.33-3.12a15 15 0 01-1.66-2.18zm17.45-.98L22 10l.45.22-.01.02a5.04 5.04 0 01-.15.28 16.01 16.01 0 01-2.23 3.1c-1.56 1.69-3.94 3.44-7.06 3.44-3.12 0-5.5-1.75-7.06-3.44a16 16 0 01-2.38-3.38v-.02h-.01L4 10l-.45-.22.01-.02a5.4 5.4 0 01.15-.28 16 16 0 012.23-3.1C7.5 4.69 9.88 2.94 13 2.94c3.12 0 5.5 1.75 7.06 3.44a16.01 16.01 0 012.38 3.38v-.02h.01zM22 10l.45-.22.1.22-.1.22L22 10zM3.55 9.78L4 10l-.45.22-.1-.22.1-.22zm6.8.22A2.6 2.6 0 0113 7.44 2.6 2.6 0 0115.65 10 2.6 2.6 0 0113 12.56 2.6 2.6 0 0110.35 10zM13 6.44A3.6 3.6 0 009.35 10 3.6 3.6 0 0013 13.56c2 0 3.65-1.58 3.65-3.56A3.6 3.6 0 0013 6.44zm7.85 12l.8-.8.7.71-.79.8a.5.5 0 000 .7l.59.59c.2.2.5.2.7 0l1.8-1.8.7.71-1.79 1.8a1.5 1.5 0 01-2.12 0l-.59-.59a1.5 1.5 0 010-2.12zM16.5 21.5l-.35-.35a.5.5 0 00-.07.07l-1 1.5-1 1.5a.5.5 0 00.42.78h4a2.5 2.5 0 001.73-.77A2.5 2.5 0 0021 22.5a2.5 2.5 0 00-.77-1.73A2.5 2.5 0 0018.5 20a3.1 3.1 0 00-1.65.58 5.28 5.28 0 00-.69.55v.01h-.01l.35.36zm.39.32l-.97 1.46-.49.72h3.07c.34 0 .72-.17 1.02-.48.3-.3.48-.68.48-1.02 0-.34-.17-.72-.48-1.02-.3-.3-.68-.48-1.02-.48-.35 0-.75.18-1.1.42a4.27 4.27 0 00-.51.4z"
    />
    {hidden && (
      <path d="M6 22L22 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    )}
  </svg>
);

export const DeleteAllDrawingsIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} aria-hidden="true">
    <path
      fill="currentColor"
      d="M18 7h5v1h-2.01l-1.33 14.64a1.5 1.5 0 0 1-1.5 1.36H9.84a1.5 1.5 0 0 1-1.49-1.36L7.01 8H5V7h5V6c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v1Zm-6-2a1 1 0 0 0-1 1v1h6V6a1 1 0 0 0-1-1h-4ZM8.02 8l1.32 14.54a.5.5 0 0 0 .5.46h8.33a.5.5 0 0 0 .5-.46L19.99 8H8.02Z"
    />
  </svg>
);

export const FavoritesToolbarIcon: React.FC<{
  filled?: boolean;
  className?: string;
}> = ({ filled = false, className = 'w-full h-full text-current' }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 28 28"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    <path
      fill="currentColor"
      fillRule={filled ? 'nonzero' : 'evenodd'}
      d={
        filled
          ? 'm17.13 9.74 7.37.9-5.44 5.06L20.4 23 14 19.38 7.6 23l1.34-7.3-5.44-5.06 7.37-.9L14 3l3.13 6.74Z'
          : 'm17.13 9.74 7.37.9-5.44 5.06L20.4 23 14 19.38 7.6 23l1.34-7.3-5.44-5.06 7.37-.9L14 3l3.13 6.74Zm5.11 1.63-4.26 3.97 1.04 5.74L14 18.24l-5.02 2.84 1.04-5.74-4.26-3.97 5.79-.7L14 5.37l2.45 5.3 5.8.7Z'
      }
    />
  </svg>
);

export const CursorToolIcon: React.FC<{ cursorId: CursorToolId; className?: string }> = ({
  cursorId,
  className = 'w-full h-full text-current',
}) => {
  switch (cursorId) {
    case 'dot':
      return <DotCursorIcon className={className} />;
    case 'arrow':
      return (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} aria-hidden="true">
          <path
            fill="currentColor"
            d="M11.682 16.09l3.504 6.068 1.732-1-3.497-6.057 3.595-2.1L8 7.74v10.512l3.682-2.163zm-.362 1.372L7 20V6l12 7-4.216 2.462 3.5 6.062-3.464 2-3.5-6.062z"
          />
        </svg>
      );
    case 'eraser':
      return (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 31" className={className} aria-hidden="true">
          <g fill="currentColor" fillRule="nonzero">
            <path d="M15.3 22l8.187-8.187c.394-.394.395-1.028.004-1.418l-4.243-4.243c-.394-.394-1.019-.395-1.407-.006l-11.325 11.325c-.383.383-.383 1.018.007 1.407l1.121 1.121h7.656zm-9.484-.414c-.781-.781-.779-2.049-.007-2.821l11.325-11.325c.777-.777 2.035-.78 2.821.006l4.243 4.243c.781.781.78 2.048-.004 2.832l-8.48 8.48h-8.484l-1.414-1.414z" />
            <path d="M13.011 22.999h7.999v-1h-7.999zM13.501 11.294l6.717 6.717.707-.707-6.717-6.717z" />
          </g>
        </svg>
      );
    case 'cross':
    default:
      return (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} aria-hidden="true">
          <g fill="currentColor">
            <path d="M18 15h8v-1h-8z" />
            <path d="M14 18v8h1v-8zM14 3v8h1v-8zM3 15h8v-1h-8z" />
          </g>
        </svg>
      );
  }
};

export const ChartStyleIcon: React.FC<{ styleType: ChartStyle; className?: string }> = ({
  styleType,
  className = 'w-4 h-4',
}) => {
  switch (styleType) {
    case 'bars':
      return <BarChart2 className={className} />;
    case 'line':
      return <LineChart className={className} />;
    case 'area':
      return <Activity className={className} />;
    case 'baseline':
      return <GitCommitHorizontal className={className} />;
    case 'heikin_ashi':
      return <Layers className={className} />;
    case 'candles':
    default:
      return <CandlestickChart className={className} />;
  }
};

export const LayoutMiniIcon: React.FC<{ layoutType: LayoutType }> = ({ layoutType }) => {
  switch (layoutType) {
    case '1':
      return <div className="w-5 h-5 border border-current rounded-xs" />;
    case '2v':
      return (
        <div className="w-5 h-5 border border-current rounded-xs flex">
          <div className="w-1/2 h-full border-r border-current" />
          <div className="w-1/2 h-full" />
        </div>
      );
    case '2h':
      return (
        <div className="w-5 h-5 border border-current rounded-xs flex flex-col">
          <div className="w-full h-1/2 border-b border-current" />
          <div className="w-full h-1/2" />
        </div>
      );
    case '3v':
      return (
        <div className="w-5 h-5 border border-current rounded-xs flex">
          <div className="w-1/3 h-full border-r border-current" />
          <div className="w-1/3 h-full border-r border-current" />
          <div className="w-1/3 h-full" />
        </div>
      );
    case '3h':
      return (
        <div className="w-5 h-5 border border-current rounded-xs flex flex-col">
          <div className="w-full h-1/3 border-b border-current" />
          <div className="w-full h-1/3 border-b border-current" />
          <div className="w-full h-1/3" />
        </div>
      );
    case '3g1':
      return (
        <div className="w-5 h-5 border border-current rounded-xs flex">
          <div className="w-1/2 h-full border-r border-current" />
          <div className="w-1/2 h-full flex flex-col">
            <div className="w-full h-1/2 border-b border-current" />
            <div className="w-full h-1/2" />
          </div>
        </div>
      );
    case '3g2':
      return (
        <div className="w-5 h-5 border border-current rounded-xs flex flex-col">
          <div className="w-full h-1/2 border-b border-current" />
          <div className="w-full h-1/2 flex">
            <div className="w-1/2 h-full border-r border-current" />
            <div className="w-1/2 h-full" />
          </div>
        </div>
      );
    case '4g':
      return (
        <div className="w-5 h-5 border border-current rounded-xs grid grid-cols-2 grid-rows-2">
          <div className="border-r border-b border-current" />
          <div className="border-b border-current" />
          <div className="border-r border-current" />
          <div />
        </div>
      );
    case '4v':
      return (
        <div className="w-5 h-5 border border-current rounded-xs grid grid-cols-4">
          <div className="border-r border-current" />
          <div className="border-r border-current" />
          <div className="border-r border-current" />
          <div />
        </div>
      );
    case '4h':
      return (
        <div className="w-5 h-5 border border-current rounded-xs grid grid-rows-4">
          <div className="border-b border-current" />
          <div className="border-b border-current" />
          <div className="border-b border-current" />
          <div />
        </div>
      );
  }
};

export const DrawingGroupIcon: React.FC<{
  group: DrawingToolItem['group'];
  toolId?: string;
  size?: number;
  className?: string;
}> = ({ group, toolId, size, className = 'w-5 h-5 text-current' }) => {
  const velaSvg = getVelaDrawingIconSvg(toolId);
  if (velaSvg) {
    const resolvedSize =
      size ?? (className.includes('w-3.5') ? 15 : className.includes('w-4') ? 18 : 22);
    return (
      <span
        className={`inline-flex items-center justify-center shrink-0 ${className}`}
        style={{ fontSize: `${resolvedSize}px`, lineHeight: 1 }}
        dangerouslySetInnerHTML={{ __html: velaSvg }}
        aria-hidden="true"
      />
    );
  }

  if (toolId === 'box' || toolId === 'rotatedrect') return <Square className={className} />;
  if (toolId === 'circle' || toolId === 'ellipse') return <Circle className={className} />;
  if (toolId === 'triangle') return <Triangle className={className} />;
  if (toolId === 'freehand') return <Brush className={className} />;
  if (toolId === 'highlighter') return <Highlighter className={className} />;
  if (toolId === 'curve' || toolId === 'arc') return <Spline className={className} />;
  if (toolId === 'datepricerange') return <Ruler className={className} />;

  switch (group) {
    case 'lines':
      return <PenLine className={className} />;
    case 'fibonacci':
      return <SlidersHorizontal className={className} />;
    case 'shapes':
      return <Shapes className={className} />;
    case 'annotations':
      return <Type className={className} />;
    case 'patterns':
      return <Waves className={className} />;
    case 'forecast':
      return <TrendingUp className={className} />;
  }
};
