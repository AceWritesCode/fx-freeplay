import { useEffect, useRef } from 'react';
import { getNativeRenderer, type VelaChartInstanceLike } from '../vela/velaChartController';

export interface UseSelectionZoomOptions {
  readonly chartAreaEl: HTMLElement | null;
  readonly isZoomInActive: boolean;
  readonly resolveLiveActiveChart: () => VelaChartInstanceLike | null;
  readonly onPushZoomHistory: (entry: {
    chart: VelaChartInstanceLike;
    barSpacing: number;
    rightOffset: number;
  }) => void;
  readonly onZoomComplete: () => void;
}

export function useSelectionZoom({
  chartAreaEl,
  isZoomInActive,
  resolveLiveActiveChart,
  onPushZoomHistory,
  onZoomComplete,
}: UseSelectionZoomOptions): void {
  const isDraggingRef = useRef(false);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!chartAreaEl || !isZoomInActive) return;

    const prevCursor = chartAreaEl.style.cursor;
    chartAreaEl.style.cursor = 'crosshair';

    const clearPreview = () => {
      const pCanvas = previewCanvasRef.current;
      if (pCanvas) {
        const ctx = pCanvas.getContext('2d');
        if (ctx) {
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, pCanvas.width, pCanvas.height);
          ctx.restore();
        }
      }
      isDraggingRef.current = false;
      startPosRef.current = null;
    };

    const renderSelection = (currentX: number, currentY: number) => {
      const pCanvas = previewCanvasRef.current;
      const startPos = startPosRef.current;
      if (!pCanvas || !startPos) return;
      const ctx = pCanvas.getContext('2d');
      if (!ctx) return;

      const rect = chartAreaEl.getBoundingClientRect();
      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

      if (pCanvas.width !== Math.round(rect.width * dpr) || pCanvas.height !== Math.round(rect.height * dpr)) {
        pCanvas.width = Math.round(rect.width * dpr);
        pCanvas.height = Math.round(rect.height * dpr);
      }

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pCanvas.width, pCanvas.height);
      ctx.restore();

      ctx.save();
      ctx.scale(dpr, dpr);

      const left = Math.min(startPos.x, currentX);
      const top = Math.min(startPos.y, currentY);
      const width = Math.abs(currentX - startPos.x);
      const height = Math.abs(currentY - startPos.y);

      if (width > 2 || height > 2) {
        ctx.fillStyle = 'rgba(41, 98, 255, 0.25)';
        ctx.fillRect(left, top, width, height);
        ctx.strokeStyle = 'rgba(41, 98, 255, 0.8)';
        ctx.lineWidth = 1;
        ctx.strokeRect(left, top, width, height);
      }

      ctx.restore();
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target as Element | null;
      if (
        target &&
        target.closest('button, input, select, textarea, [role="button"], [role="menu"], [role="dialog"]')
      ) {
        return;
      }

      const rect = chartAreaEl.getBoundingClientRect();
      const startX = e.clientX - rect.left;
      const startY = e.clientY - rect.top;
      if (startX < 0 || startX > rect.width || startY < 0 || startY > rect.height) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      isDraggingRef.current = true;
      startPosRef.current = { x: startX, y: startY };

      let pCanvas = chartAreaEl.querySelector('.zoom-preview-canvas') as HTMLCanvasElement | null;
      if (!pCanvas) {
        pCanvas = document.createElement('canvas');
        pCanvas.className = 'zoom-preview-canvas';
        pCanvas.style.position = 'absolute';
        pCanvas.style.top = '0';
        pCanvas.style.left = '0';
        pCanvas.style.width = '100%';
        pCanvas.style.height = '100%';
        pCanvas.style.pointerEvents = 'none';
        pCanvas.style.zIndex = '37';
        chartAreaEl.appendChild(pCanvas);
      }
      previewCanvasRef.current = pCanvas;
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (!isDraggingRef.current || !startPosRef.current) return;
      const rect = chartAreaEl.getBoundingClientRect();
      const currentX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const currentY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      renderSelection(currentX, currentY);
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (!isDraggingRef.current || !startPosRef.current) return;
      const startPos = startPosRef.current;
      const rect = chartAreaEl.getBoundingClientRect();
      const endX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const endY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));

      clearPreview();

      const dx = Math.abs(endX - startPos.x);
      const dy = Math.abs(endY - startPos.y);

      if (dx >= 10 || dy >= 10) {
        const liveChart = resolveLiveActiveChart();
        const renderer = liveChart ? getNativeRenderer(liveChart) : null;
        const coords = renderer?.coords;
        if (liveChart && renderer && coords && coords.barCount > 0 && coords.width > 0) {
          const currentVp = coords.getViewport();
          onPushZoomHistory({
            chart: liveChart,
            barSpacing: currentVp.barSpacing,
            rightOffset: currentVp.rightOffset,
          });

          // Convert chartAreaEl-relative X to plot-canvas-relative X
          const plotCanvas =
            (liveChart as any)?.renderer?.canvas ??
            chartAreaEl.querySelector('canvas');
          const plotLeftOffset = plotCanvas
            ? plotCanvas.getBoundingClientRect().left - rect.left
            : 0;

          const leftX = Math.max(0, Math.min(startPos.x, endX) - plotLeftOffset);
          const rightX = Math.min(coords.width, Math.max(startPos.x, endX) - plotLeftOffset);
          const rawFrom =
            typeof coords.xToLogical === 'function' ? coords.xToLogical(leftX) : 0;
          const rawTo =
            typeof coords.xToLogical === 'function'
              ? coords.xToLogical(rightX)
              : coords.barCount - 1;

          const fromIdx = Math.max(0, Math.min(coords.barCount - 1, Math.floor(Math.min(rawFrom, rawTo))));
          const toIdx = Math.max(0, Math.min(coords.barCount - 1, Math.ceil(Math.max(rawFrom, rawTo))));
          const span = Math.max(2, toIdx - fromIdx);
          const spacingScale = (coords as { spacingScale?: number }).spacingScale || 1;
          const desiredBarSpacing = coords.width / (span * spacingScale);
          const targetRightOffset = toIdx - (coords.barCount - 1);

          if (typeof renderer.zoomTo === 'function') {
            if (renderer.animZoom && typeof renderer.animZoom.set === 'function') {
              renderer.animZoom.set(180);
            }
            renderer.zoomTo(desiredBarSpacing, toIdx, coords.width);
          } else {
            renderer.applyViewport?.({
              barSpacing: desiredBarSpacing,
              rightOffset: targetRightOffset,
            });
          }
          renderer.axisScaleButtons?.reposition?.();
          renderer.scheduler?.invalidate?.(4 /* Full */);
        }
      }

      onZoomComplete();
    };

    chartAreaEl.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    return () => {
      chartAreaEl.style.cursor = prevCursor;
      chartAreaEl.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      if (previewCanvasRef.current) {
        previewCanvasRef.current.remove();
        previewCanvasRef.current = null;
      }
    };
  }, [chartAreaEl, isZoomInActive, resolveLiveActiveChart, onPushZoomHistory, onZoomComplete]);
}
