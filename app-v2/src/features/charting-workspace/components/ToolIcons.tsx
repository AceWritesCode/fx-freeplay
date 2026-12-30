import React from 'react';
import {
  Brush,
  Circle,
  Highlighter,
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
  className = 'w-5 h-5 text-current',
}) => {
  switch (styleType) {
    case 'bars':
      return (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
          <path d="M10 6h1v3h2v1h-2v8h2v1h-2v3h-1v-3H8v-1h2v-8H8V9h2V6Zm8 2h1v4h2v1h-2v5h2v1h-2v4h-1v-4h-2v-1h2v-5h-2v-1h2V8Z" />
        </svg>
      );
    case 'line':
      return (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.5 19.5l5.5-6 4.5 3.5 5.5-7 3.5 2.5" />
        </svg>
      );
    case 'area':
      return (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="none" aria-hidden="true">
          <path d="M4.5 19.5l5.5-6 4.5 3.5 5.5-7 3.5 2.5V22h-19v-2.5Z" fill="currentColor" fillOpacity="0.16" />
          <path d="M4.5 19.5l5.5-6 4.5 3.5 5.5-7 3.5 2.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'baseline':
      return (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="none" aria-hidden="true">
          <path d="M4 14.5h20" stroke="currentColor" strokeWidth="1" strokeDasharray="2 2" />
          <path d="M4.5 18l4-6.5 3.5 3 4-7 3.5 9.5 4-4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'heikin_ashi':
      return (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
          <path d="M9 5h1v3h1.5a.5.5 0 0 1 .5.5v11a.5.5 0 0 1-.5.5H10v3H9v-3H7.5a.5.5 0 0 1-.5-.5v-11a.5.5 0 0 1 .5-.5H9V5Zm-1 4v10h3V9H8Zm10-4h1v2h1.5a.5.5 0 0 1 .5.5v11a.5.5 0 0 1-.5.5H19v4h-1v-4h-1.5a.5.5 0 0 1-.5-.5v-11a.5.5 0 0 1 .5-.5H18V5Zm-1 3v10h3V8h-3Z" />
        </svg>
      );
    case 'candles':
    default:
      return (
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
          <path d="M9 5h1v4h2v10h-2v4H9v-4H7V9h2V5Zm-1 5v8h3v-8H8Zm10-3h1v3h2v8h-2v5h-1v-5h-2v-8h2V7Zm-1 4v6h3v-6h-3Z" />
        </svg>
      );
  }
};

// ── Unified TradingView-style 28x28 SVG Utility & Navigation Icons ────────

export const TimeframeClockIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M14 4a10 10 0 1 1 0 20 10 10 0 0 1 0-20Zm0 1a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm.5 3v5.79l4.15 2.4-.5.86-4.65-2.68V8h1Z" />
  </svg>
);

export const DrawingPenIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M17.27 4.56a2.5 2.5 0 0 0-3.54 0l-.58.59-9 9-1 1-.15.14V20h4.7l.15-.15 1-1 9-9 .59-.58a2.5 2.5 0 0 0 0-3.54l-1.17-1.17Zm-2.83.7a1.5 1.5 0 0 1 2.12 0l1.17 1.18a1.5 1.5 0 0 1 0 2.12l-.23.23-3.3-3.29.24-.23Zm-.94.95 3.3 3.29-8.3 8.3-3.3-3.3 8.3-8.3Zm-9 9 3.3 3.29-.5.5H4v-3.3l.5-.5ZM5 22h18v1H5v-1Z" />
  </svg>
);

export const SymbolsChartIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="m4.35 20.35 6-6 .36-.35.35.35 3.94 3.94 7.3-8.29H18V9h6v6h-1v-4.29l-7.62 8.64-.36.4-.37-.37-3.94-3.97-5.65 5.65-.71-.7Z" />
  </svg>
);

export const PanelsLayersIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M13.5 5.15a1 1 0 0 1 1 0l9.25 5.25a1 1 0 0 1 0 1.74l-9.25 5.25a1 1 0 0 1-1 0L4.25 12.14a1 1 0 0 1 0-1.74L13.5 5.15Zm.5.87L4.75 11.27 14 16.52l9.25-5.25L14 6.02ZM23.75 16.86 14 22.4 4.25 16.86l.5-.87L14 21.25l9.25-5.26.5.87Z" />
  </svg>
);

export const WatchlistTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M19 9H9v1h10V9Zm0 3.5H9v1h10v-1ZM9 16h10v1H9v-1Z" />
    <path
      fillRule="evenodd"
      d="m14 21-8 3V6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v18l-8-3Zm-7 1.56V6h14v16.56l-7-2.63-7 2.63Z"
    />
  </svg>
);

export const ActionsBoltIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M15.65 3.25a.5.5 0 0 1 .85.44L14.66 12H21.5a.5.5 0 0 1 .38.82l-9.5 11.5a.5.5 0 0 1-.87-.42L13.34 15H6.5a.5.5 0 0 1-.39-.81l9.54-10.94ZM7.58 14h6.37a.5.5 0 0 1 .49.6l-1.45 7.12L20.43 13h-6.38a.5.5 0 0 1-.49-.6l1.45-7.12L7.58 14Z" />
  </svg>
);

export const ReplayPlayIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M9.5 6.08a.5.5 0 0 1 .76-.43l12 7.5a.5.5 0 0 1 0 .85l-12 7.5a.5.5 0 0 1-.76-.42V6.08Zm1 .9v13.2L21.06 13.6 10.5 6.99Z" />
  </svg>
);

export const ReplayPauseIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M9 6h3.5a.5.5 0 0 1 .5.5v15a.5.5 0 0 1-.5.5H9a.5.5 0 0 1-.5-.5v-15A.5.5 0 0 1 9 6Zm.5 1v14H12V7H9.5Zm6-1H19a.5.5 0 0 1 .5.5v15a.5.5 0 0 1-.5.5h-3.5a.5.5 0 0 1-.5-.5v-15a.5.5 0 0 1 .5-.5Zm.5 1v14h2.5V7H16Z" />
  </svg>
);

export const ReplayStepBackIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M7 6h1v16H7V6Zm13.24.08a.5.5 0 0 1 .76.42v15a.5.5 0 0 1-.76.43l-11-7.5a.5.5 0 0 1 0-.86l11-7.5ZM20 7.45 10.38 14 20 20.55V7.45Z" />
  </svg>
);

export const ReplayStepForwardIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M20 6h1v16h-1V6ZM7.76 6.08l11 7.5a.5.5 0 0 1 0 .85l-11 7.5A.5.5 0 0 1 7 21.5v-15a.5.5 0 0 1 .76-.42ZM8 7.45v13.1L17.62 14 8 7.45Z" />
  </svg>
);

export const ReplayGoStartIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M13.35 7.35 6.71 14l6.64 6.65-.7.7L5.29 14l7.36-7.35.7.7Zm8 0L14.71 14l6.64 6.65-.7.7L13.29 14l7.36-7.35.7.7Z" />
  </svg>
);

export const ReplayGoEndIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="m14.65 7.35.7-.7L22.71 14l-7.36 7.35-.7-.7L21.29 14l-6.64-6.65Zm-8 0 .7-.7L14.71 14l-7.36 7.35-.7-.7L13.29 14 6.65 7.35Z" />
  </svg>
);

export const ReplayCutIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M11 8.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Zm-1 0a1.5 1.5 0 1 0-3 0 1.5 1.5 0 0 0 3 0Zm1 11a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Zm-1 0a1.5 1.5 0 1 0-3 0 1.5 1.5 0 0 0 3 0Zm12.35-12.85-.7-.7L13.5 14l-2.97-2.97-.7.7L12.79 14l-2.96 2.97.7.7 2.97-2.96 8.15 8.14.7-.7L14.21 14l8.14-8.15Z" />
  </svg>
);

export const ReplayStopIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M7.5 7h13a.5.5 0 0 1 .5.5v13a.5.5 0 0 1-.5.5h-13a.5.5 0 0 1-.5-.5v-13a.5.5 0 0 1 .5-.5ZM8 8v12h12V8H8Z" />
  </svg>
);

export const UndoTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="m8.7 13 3.65-3.65-.7-.7L6.79 13.5l4.86 4.85.7-.7L8.71 14H17a4 4 0 0 1 0 8h-3v1h3a5 5 0 0 0 0-10H8.7Z" />
  </svg>
);

export const RedoTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="m19.3 13-3.65-3.65.7-.7 4.86 4.85-4.86 4.85-.7-.7L19.29 14H11a4 4 0 0 0 0 8h3v1h-3a5 5 0 0 1 0-10h8.3Z" />
  </svg>
);

export const ResetViewTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M14 5a9 9 0 0 0-6.36 2.64L5.5 9.77V6h-1v5.5H10v-1H6.21l2.14-2.15a8 8 0 1 1-2.29 6.65h-1A9 9 0 1 0 14 5Z" />
  </svg>
);

export const RefreshTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M14 5a8.96 8.96 0 0 1 7 3.36V5.5h1v5h-5v-1h3.58A8 8 0 0 0 6.13 12.5l-.98-.2A9 9 0 0 1 14 5Zm8.85 10.7-.98-.2A8 8 0 0 1 7.42 18.5H11v-1H6v5h1v-2.86A9 9 0 0 0 22.85 15.7Z" />
  </svg>
);

export const CameraTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path
      fillRule="evenodd"
      d="M11.12 6h5.76l1.5 2H22a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2h3.62l1.5-2Zm.5 1-1.5 2H6a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V10a1 1 0 0 0-1-1h-4.12l-1.5-2h-4.76ZM14 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-1a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"
    />
  </svg>
);

export const SettingsTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path fillRule="evenodd" d="M18 14a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-1 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
    <path
      fillRule="evenodd"
      d="M8.5 5h11l5 9-5 9h-11l-5-9 5-9Zm-3.86 9L9.1 6h9.82l4.45 8-4.45 8H9.1l-4.45-8Z"
    />
  </svg>
);

export const SearchTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M12.5 5a7.5 7.5 0 0 1 5.64 12.43l4.71 4.72-.7.7-4.72-4.71A7.5 7.5 0 1 1 12.5 5Zm0 1a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z" />
  </svg>
);

export const LayoutGridTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path
      fillRule="evenodd"
      d="M5 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7Zm2-1a1 1 0 0 0-1 1v6.5h7.5V6H7Zm7.5 0v7.5H22V7a1 1 0 0 0-1-1h-6.5ZM22 14.5h-7.5V22H21a1 1 0 0 0 1-1v-6.5ZM13.5 22v-7.5H6V21a1 1 0 0 0 1 1h6.5Z"
    />
  </svg>
);

export const DatabaseTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M14 5c4.97 0 9 1.57 9 3.5v11c0 1.93-4.03 3.5-9 3.5s-9-1.57-9-3.5v-11C5 6.57 9.03 5 14 5Zm0 1c-4.42 0-8 1.29-8 2.5S9.58 11 14 11s8-1.29 8-2.5S18.42 6 14 6ZM6 10.55V14c0 1.21 3.58 2.5 8 2.5s8-1.29 8-2.5v-3.45c-1.53.9-4.53 1.45-8 1.45s-6.47-.55-8-1.45Zm0 5.5v3.45C6 20.71 9.58 22 14 22s8-1.29 8-2.5v-3.45c-1.53.9-4.53 1.45-8 1.45s-6.47-.55-8-1.45Z" />
  </svg>
);

export const AccountTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M14 6a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9Zm0 1a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Zm0 9.5c4.37 0 8 2.28 8 5.5v1h-1v-1c0-2.5-3.03-4.5-7-4.5s-7 2-7 4.5v1H6v-1c0-3.22 3.63-5.5 8-5.5Z" />
  </svg>
);

export const ChevronRightTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="m11.35 7.35 6.65 6.65-6.65 6.65-.7-.7L16.59 14l-5.94-5.95.7-.7Z" />
  </svg>
);

export const PineEditorTvIcon: React.FC<{ className?: string }> = ({
  className = 'w-full h-full text-current',
}) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" className={className} fill="currentColor" aria-hidden="true">
    <path d="M10.5 7.5a2 2 0 0 0-2 2v2.4c0 .9-.5 1.7-1.3 2.1.8.4 1.3 1.2 1.3 2.1v2.4a2 2 0 0 0 2 2h1v1h-1a3 3 0 0 1-3-3v-2.4c0-.8-.5-1.5-1.2-1.6l-.3-.06v-.88l.3-.06c.7-.1 1.2-.8 1.2-1.6V9.5a3 3 0 0 1 3-3h1v1h-1Zm7 0h-1v-1h1a3 3 0 0 1 3 3v2.4c0 .8.5 1.5 1.2 1.6l.3.06v.88l-.3.06c-.7.1-1.2.8-1.2 1.6v2.4a3 3 0 0 1-3 3h-1v-1h1a2 2 0 0 0 2-2v-2.4c0-.9.5-1.7 1.3-2.1-.8-.4-1.3-1.2-1.3-2.1V9.5a2 2 0 0 0-2-2Z" />
  </svg>
);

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
        style={{
          fontSize: `${resolvedSize}px`,
          width: `${resolvedSize}px`,
          height: `${resolvedSize}px`,
          lineHeight: 1,
        }}
        dangerouslySetInnerHTML={{ __html: velaSvg }}
        aria-hidden="true"
      />
    );
  }

  const strokeWidth = 1.15;
  if (toolId === 'box' || toolId === 'rotatedrect') return <Square className={className} strokeWidth={strokeWidth} />;
  if (toolId === 'circle' || toolId === 'ellipse') return <Circle className={className} strokeWidth={strokeWidth} />;
  if (toolId === 'triangle') return <Triangle className={className} strokeWidth={strokeWidth} />;
  if (toolId === 'freehand') return <Brush className={className} strokeWidth={strokeWidth} />;
  if (toolId === 'highlighter') return <Highlighter className={className} strokeWidth={strokeWidth} />;
  if (toolId === 'curve' || toolId === 'arc') return <Spline className={className} strokeWidth={strokeWidth} />;
  if (toolId === 'datepricerange') return <Ruler className={className} strokeWidth={strokeWidth} />;

  switch (group) {
    case 'lines':
      return <PenLine className={className} strokeWidth={strokeWidth} />;
    case 'fibonacci':
      return <SlidersHorizontal className={className} strokeWidth={strokeWidth} />;
    case 'shapes':
      return <Shapes className={className} strokeWidth={strokeWidth} />;
    case 'annotations':
      return <Type className={className} strokeWidth={strokeWidth} />;
    case 'patterns':
      return <Waves className={className} strokeWidth={strokeWidth} />;
    case 'forecast':
      return <TrendingUp className={className} strokeWidth={strokeWidth} />;
  }
};
