import React from 'react';
import { VelaChartCanvas, type VelaChartCanvasProps } from './VelaChartCanvas.tsx';

export type EmptyChartCanvasProps = Omit<VelaChartCanvasProps, 'onRetryChartInit' | 'onChartLifecycleChange'> & {
  onResetView?: () => void;
};

/**
 * Compatibility wrapper preserving any external imports of `EmptyChartCanvas`
 * while delegating directly to `VelaChartCanvas` (no static Data-Ready placeholder).
 */
export const EmptyChartCanvas: React.FC<EmptyChartCanvasProps> = (props) => {
  return <VelaChartCanvas {...props} />;
};
