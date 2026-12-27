import test from 'node:test';
import assert from 'node:assert';
import {
  formatScreenshotFilename,
  copyBlobToClipboard,
} from '../src/features/charting-workspace/capture/engine/screenshotEngine.ts';
import {
  getBitrateForQuality,
  getSupportedVideoMimeType,
  formatVideoFilename,
  VideoEngine,
} from '../src/features/charting-workspace/capture/engine/videoEngine.ts';
import {
  computeGifDimensions,
  formatGifFilename,
  samplePixelsForQuantize,
  fastApplyPalette,
} from '../src/features/charting-workspace/capture/engine/gifEngine.ts';
import { DynamicCaptureCompositor } from '../src/features/charting-workspace/capture/engine/dynamicCaptureCompositor.ts';
import { normalizeCaptureRect } from '../src/features/charting-workspace/capture/engine/compositorUtils.ts';

test('screenshotEngine - formatScreenshotFilename generates deterministic names for canvas and workspace', () => {
  const fixedDate = new Date(2026, 10, 25, 14, 5, 9);
  const canvasName = formatScreenshotFilename(
    { type: 'canvas', symbol: 'EUR/USD', timeframe: '1h' },
    'jpeg',
    fixedDate
  );
  assert.strictEqual(canvasName, 'FX-Freeplay_Screenshot_EURUSD_1H_2026-11-25_14-05-09.jpg');

  const workspaceName = formatScreenshotFilename({ type: 'workspace' }, 'png', fixedDate);
  assert.strictEqual(workspaceName, 'FX-Freeplay_Screenshot_Workspace_2026-11-25_14-05-09.png');
});

test('screenshotEngine - copyBlobToClipboard handles missing Clipboard API gracefully', async () => {
  const blob = new Blob(['test'], { type: 'image/png' });
  const res = await copyBlobToClipboard(blob);
  assert.strictEqual(res.copied, false);
  assert.ok(typeof res.error === 'string' && res.error.length > 0);
});

test('videoEngine - bitrate presets, filename formatting, and codec negotiation', () => {
  assert.strictEqual(getBitrateForQuality('standard'), 3_000_000);
  assert.strictEqual(getBitrateForQuality('high'), 6_000_000);
  assert.strictEqual(getBitrateForQuality('ultra'), 10_000_000);

  const fixedDate = new Date(2026, 10, 25, 9, 30, 0);
  assert.strictEqual(formatVideoFilename('webm', fixedDate), 'FX-Freeplay_Recording_2026-11-25_09-30-00.webm');

  // In Node without MediaRecorder, webm falls back to 'video/webm' and mp4 returns null
  assert.strictEqual(getSupportedVideoMimeType('webm'), 'video/webm');
  assert.strictEqual(getSupportedVideoMimeType('mp4'), null);
});

test('videoEngine - VideoEngine lifecycle (start, pause, resume, stop, cancel) with mocked MediaRecorder', async () => {
  const originalMediaRecorder = (globalThis as any).MediaRecorder;

  class MockMediaRecorder {
    static isTypeSupported = (mime: string) => mime === 'video/webm;codecs=vp9';
    state: 'inactive' | 'recording' | 'paused' = 'inactive';
    ondataavailable: ((ev: { data: Blob }) => void) | null = null;
    onerror: (() => void) | null = null;
    onstop: (() => void) | null = null;
    start() {
      this.state = 'recording';
      this.ondataavailable?.({ data: new Blob(['chunk-1'], { type: 'video/webm' }) });
    }
    pause() {
      this.state = 'paused';
    }
    resume() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.onstop?.();
    }
  }

  (globalThis as any).MediaRecorder = MockMediaRecorder;

  try {
    const engine = new VideoEngine();
    assert.strictEqual(engine.getState(), 'inactive');

    engine.start({} as MediaStream, { format: 'webm', quality: 'ultra' });
    assert.strictEqual(engine.getState(), 'recording');
    assert.strictEqual(engine.getMimeType(), 'video/webm;codecs=vp9');

    engine.pause();
    assert.strictEqual(engine.getState(), 'paused');

    engine.resume();
    assert.strictEqual(engine.getState(), 'recording');

    const result = await engine.stop();
    assert.strictEqual(engine.getState(), 'inactive');
    assert.strictEqual(result.mimeType, 'video/webm;codecs=vp9');
    assert.ok(result.blob.size > 0);

    // Cancel path
    engine.start({ getVideoTracks: () => [{ onended: null, stop: () => {} }] } as unknown as MediaStream);
    engine.cancel();
    assert.strictEqual(engine.getState(), 'inactive');

    // Explicit error when MP4 is requested but unsupported
    assert.throws(
      () =>
        engine.start(
          { getVideoTracks: () => [{ onended: null, stop: () => {} }] } as unknown as MediaStream,
          { format: 'mp4' }
        ),
      /Native MP4 recording is not supported/
    );
  } finally {
    (globalThis as any).MediaRecorder = originalMediaRecorder;
  }
});

test('videoEngine - formatVideoFilename supports target metadata and result includes width/height', () => {
  const fixedDate = new Date(2026, 10, 25, 9, 30, 0);
  assert.strictEqual(
    formatVideoFilename({ type: 'canvas', symbol: 'EUR/USD', timeframe: '1h' }, 'webm', fixedDate),
    'FX-Freeplay_Chart_EURUSD_1H_2026-11-25_09-30-00.webm'
  );
  assert.strictEqual(
    formatVideoFilename({ type: 'custom' }, 'mp4', fixedDate),
    'FX-Freeplay_Custom_Region_2026-11-25_09-30-00.mp4'
  );
});

test('gifEngine - even output dimensions, pixel sampling, and cached fastApplyPalette', () => {
  const oddDims = computeGifDimensions(1920, 1080, {
    cropRect: { x: 0, y: 0, width: 301, height: 201 },
    resolutionScale: 1,
  });
  assert.strictEqual(oddDims.outWidth % 2, 0);
  assert.strictEqual(oddDims.outHeight % 2, 0);

  const rgba = new Uint8ClampedArray([
    255, 0, 0, 255,
    0, 255, 0, 255,
    0, 0, 255, 255,
    255, 0, 0, 255,
  ]);
  const sampled = samplePixelsForQuantize(rgba, 2);
  assert.strictEqual(sampled.length, 8);

  const palette = [
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
  ];
  const cache = new Int16Array(65536).fill(-1);
  const indexed = fastApplyPalette(rgba, palette, cache);
  assert.deepStrictEqual(Array.from(indexed), [0, 1, 2, 0]);
});

test('compositorUtils - normalizeCaptureRect enforces even positive dimensions', () => {
  const norm = normalizeCaptureRect({ x: 10.4, y: 20.6, width: 801, height: 603 });
  assert.strictEqual(norm.width, 800);
  assert.strictEqual(norm.height, 602);
});

test('gifEngine - computeGifDimensions and formatGifFilename', () => {
  const dims = computeGifDimensions(1920, 1080, {
    cropRect: { x: 100, y: 50, width: 800, height: 600 },
    resolutionScale: 0.5,
  });
  assert.deepStrictEqual(dims, {
    sx: 100,
    sy: 50,
    sw: 800,
    sh: 600,
    outWidth: 400,
    outHeight: 300,
  });

  const fixedDate = new Date(2026, 10, 25, 14, 0, 0);
  assert.strictEqual(formatGifFilename(fixedDate), 'FX-Freeplay_GIF_2026-11-25_14-00-00.gif');
});

test('dynamicCaptureCompositor - lifecycle, stream capture, and track cleanup on destroy', () => {
  const originalDocument = (globalThis as any).document;
  let stoppedTracks = 0;

  const mockCtx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    fillStyle: '',
    fillRect: () => {},
    drawImage: () => {},
  };

  const mockCanvas = {
    width: 0,
    height: 0,
    getContext: () => mockCtx,
    captureStream: () => ({
      getTracks: () => [
        {
          stop: () => {
            stoppedTracks += 1;
          },
        },
      ],
    }),
  };

  (globalThis as any).document = {
    createElement: (tag: string) => (tag === 'canvas' ? mockCanvas : {}),
  };

  try {
    const compositor = new DynamicCaptureCompositor(() => null, { fps: 30, scale: 1 });
    assert.strictEqual(compositor.getState(), 'idle');

    const stream = compositor.start();
    assert.ok(stream);
    assert.strictEqual(compositor.getState(), 'running');
    assert.strictEqual(mockCanvas.width, 800);
    assert.strictEqual(mockCanvas.height, 600);

    compositor.destroy();
    assert.strictEqual(compositor.getState(), 'destroyed');
    assert.strictEqual(stoppedTracks, 1);

    assert.throws(() => compositor.start());
  } finally {
    (globalThis as any).document = originalDocument;
  }
});

test('dynamicCaptureCompositor - uses Vela chart.renderer.screenshotCanvas() when chartsResolver is provided', () => {
  const originalDocument = (globalThis as any).document;
  const drawnSources: unknown[] = [];

  const mockCtx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    fillStyle: '',
    fillRect: () => {},
    drawImage: (src: unknown) => {
      drawnSources.push(src);
    },
  };

  const mockCanvas = {
    width: 0,
    height: 0,
    getContext: () => mockCtx,
    captureStream: () => ({ getTracks: () => [{ stop: () => {} }] }),
  };

  const fakeVelaCanvas = { width: 800, height: 600 } as HTMLCanvasElement;
  const fakeSlotEl = {
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
  } as unknown as HTMLElement;

  (globalThis as any).document = {
    createElement: (tag: string) => (tag === 'canvas' ? mockCanvas : {}),
    querySelectorAll: () => [],
  };

  try {
    const compositor = new DynamicCaptureCompositor(
      () => ({ x: 0, y: 0, width: 800, height: 600 }),
      {
        fps: 30,
        scale: 1,
        chartsResolver: () => [
          {
            element: fakeSlotEl,
            chart: {
              renderer: {
                screenshotCanvas: () => fakeVelaCanvas,
              },
            },
          },
        ],
      }
    );

    compositor.start();
    assert.strictEqual(drawnSources.includes(fakeVelaCanvas), true);
    compositor.destroy();
  } finally {
    (globalThis as any).document = originalDocument;
  }
});
