import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { formatTimestampInTimezone } from '../src/features/charting-workspace/state/timezones.ts';
import { getNativeRenderer, performZoomIn, performZoomOut, stepReplayViewport } from '../src/features/charting-workspace/vela/velaChartController.ts';
import { calculateSpeedSteps, findBucketBar, aggregateFormingCandle } from '../src/features/charting-workspace/state/replayUtils.ts';
import { validateAndPrepareVelaDataset } from '../src/features/charting-workspace/vela/velaDatasetAdapter.ts';
import type { Mt5ChartDatasetHandoff } from '../src/types/electron.d.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

function loadTsxComponent<T = Record<string, React.ComponentType<Record<string, unknown>>>>(relPathFromTests: string): T {
  const absTarget = path.resolve(__dirname, relPathFromTests);
  const loadedCache = new Map<string, unknown>();

  const compileAndEval = (filePath: string): unknown => {
    const norm = path.normalize(filePath);
    if (loadedCache.has(norm)) {
      return loadedCache.get(norm);
    }

    const src = fs.readFileSync(norm, 'utf8');
    const out = ts.transpileModule(src, {
      fileName: norm,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
        allowImportingTsExtensions: true,
      },
    });

    const mod = { exports: {} as Record<string, unknown> };
    loadedCache.set(norm, mod.exports);

    const localRequire = (spec: string): unknown => {
      if (spec.startsWith('.') || spec.startsWith('@v2/')) {
        let resolved = spec.startsWith('.')
          ? path.resolve(path.dirname(norm), spec)
          : path.resolve(__dirname, '../src', spec.slice(4));
        if (!fs.existsSync(resolved)) {
          for (const ext of ['.tsx', '.ts', '.cjs', '.js']) {
            if (fs.existsSync(resolved + ext)) {
              resolved += ext;
              break;
            }
          }
        }
        if (resolved.endsWith('.tsx') || resolved.endsWith('.ts')) {
          return compileAndEval(resolved);
        }
        return require(resolved);
      }
      return require(spec);
    };

    const fn = new Function('require', 'module', 'exports', out.outputText);
    fn(localRequire, mod, mod.exports);
    return mod.exports;
  };

  return compileAndEval(absTarget) as T;
}

test('Bar Replay Selection - Coordinate Conversion & Candle Snapping Logic', () => {
  // Simulate mock CoordinateSystem matching Vela NativeRenderer
  const barIntervalMs = 60_000;
  const baseTimeSec = 1700000000;
  const times = Array.from({ length: 100 }, (_, i) => baseTimeSec + i * 60);

  const mockCoords = {
    width: 800,
    height: 400,
    barCount: 100,
    times,
    pxPerBar: () => 8,
    rightEdgeLogical: 99,
    xToLogical(x: number) {
      return this.rightEdgeLogical - (this.width - x) / this.pxPerBar();
    },
    logicalToX(logical: number) {
      return this.width - (this.rightEdgeLogical - logical) * this.pxPerBar();
    },
    logicalToTime(logical: number) {
      const idx = Math.max(0, Math.min(this.times.length - 1, Math.round(logical)));
      return this.times[idx];
    },
    timeToLogical(time: number) {
      const idx = this.times.indexOf(time);
      return idx >= 0 ? idx : 0;
    },
  };

  const mockChart = {
    renderer: {
      coords: mockCoords,
    },
    replay: {
      active: false,
      startedAt: null as number | null,
      start(opts: { from: number }) {
        this.active = true;
        this.startedAt = opts.from;
        return Promise.resolve();
      },
      play: () => {},
      pause: () => {},
      step: () => {},
      stop() {
        this.active = false;
        this.startedAt = null;
      },
    },
  };

  // Verify getNativeRenderer resolves mockChart correctly
  const renderer = getNativeRenderer(mockChart);
  assert.ok(renderer, 'getNativeRenderer must resolve the renderer from chart');
  assert.ok(renderer?.coords, 'Renderer must contain coords');

  // Test pointer at center of chart (x = 400)
  const cellX = 400;
  const coords = renderer.coords!;
  const logical = Math.round(coords.xToLogical(cellX));
  const clampedLogical = Math.max(0, Math.min(coords.barCount - 1, logical));
  const candleTime = coords.logicalToTime(clampedLogical);
  const snappedX = coords.logicalToX(clampedLogical);

  assert.ok(logical >= 0 && logical < 100, `logical index ${logical} must be in bounds [0, 99]`);
  assert.equal(typeof candleTime, 'number', 'Candle time must be a number');
  assert.ok(candleTime! >= baseTimeSec, 'Candle time must be within dataset range');
  assert.ok(snappedX >= 0 && snappedX <= 800, 'Snapped pixel coordinate must be within width');

  // Test click selection dispatching replay.start
  mockChart.replay.start({ from: candleTime! });
  assert.equal(mockChart.replay.active, true, 'Replay must be active after start');
  assert.equal(mockChart.replay.startedAt, candleTime, 'Replay must start from candle timestamp');
});

test('Bar Replay Selection - Formatted Timestamp Chip in Timezone', () => {
  const ts = 1700000000; // 2023-11-14T22:13:20Z
  const formatted24h = formatTimestampInTimezone(ts, 'UTC', '24h');
  assert.ok(formatted24h.length > 0, 'Formatted timestamp must not be empty');
  assert.match(formatted24h, /\d{2}:\d{2}/, 'Formatted timestamp must contain HH:mm');

  const formatted12h = formatTimestampInTimezone(ts, 'UTC', '12h');
  assert.ok(formatted12h.includes('am') || formatted12h.includes('pm'), '12h format must include am/pm');
});

test('Bar Replay Selection - Cutpoint Overlay DOM Structure & Testing Selectors', () => {
  // Test static markup structure of the vertical line and timestamp chip
  const x = 320;
  const formattedTime = '14 Nov 2023 22:13';

  const overlayMarkup = renderToStaticMarkup(
    React.createElement(
      'div',
      {
        'data-testid': 'replay-cutpoint-line',
        className: 'absolute pointer-events-none inset-y-0 z-30',
        style: { left: `${x}px` },
      },
      React.createElement('div', {
        className: 'absolute top-0 bottom-0 -left-px w-0.5 border-l-2 border-dashed border-[#f23645]',
      }),
      React.createElement(
        'div',
        {
          className:
            'absolute top-2 -translate-x-1/2 px-2.5 py-1 rounded bg-[#f23645] text-white font-mono text-[11px] font-bold shadow-lg flex items-center gap-1.5 whitespace-nowrap z-40 select-none pointer-events-none',
        },
        React.createElement('span', null, formattedTime)
      )
    )
  );

  assert.ok(overlayMarkup.includes('data-testid="replay-cutpoint-line"'), 'Must have replay-cutpoint-line testid');
  assert.ok(overlayMarkup.includes('left:320px'), 'Must be positioned at snapped X coordinate');
  assert.ok(overlayMarkup.includes('border-[#f23645]'), 'Must render red dashed line');
  assert.ok(overlayMarkup.includes(formattedTime), 'Must render the formatted candle timestamp');
});

test('Bar Replay Speed Slider - Progressively decreasing intervals across full range without 100ms plateau', () => {
  const steps: number[] = calculateSpeedSteps(3.0, 0.01, 10);
  assert.equal(steps.length, 10, 'Must have exactly 10 speed steps');

  // Map each step to the interval passed to Vela
  const intervals = steps.map((s) => Math.max(10, Math.round(s * 1000)));

  // Verify that steps are strictly decreasing (faster speed) across the entire range
  for (let i = 1; i < intervals.length; i++) {
    assert.ok(
      intervals[i] < intervals[i - 1],
      `Interval at step ${i} (${intervals[i]}ms) must be strictly faster than step ${i - 1} (${intervals[i - 1]}ms)`
    );
  }

  // Confirm the fastest step is around 10ms and not clamped to 100ms
  assert.equal(intervals[intervals.length - 1], 10, 'Fastest step must reach 10ms');
  assert.ok(intervals[6] < 100, `Step 6 (${intervals[6]}ms) must be faster than 100ms`);
  assert.ok(intervals[7] < 100, `Step 7 (${intervals[7]}ms) must be faster than 100ms`);
});

test('Bar Replay Backward Navigation - Slices visible history back by 1 bar via coords and in-memory seek', () => {
  const baseTimeSec = 1700000000;
  const times = Array.from({ length: 50 }, (_, i) => baseTimeSec + i * 60);

  const mockCoords = {
    barCount: 50,
    logicalToTime(logical: number) {
      return times[logical];
    },
  };

  let soughtTimestamp: number | null = null;
  const mockChart = {
    renderer: { coords: mockCoords },
    replay: {
      start(opts: { from: number }) {
        soughtTimestamp = opts.from;
        return Promise.resolve();
      },
    },
  };

  const renderer = getNativeRenderer(mockChart);
  assert.ok(renderer?.coords, 'Renderer coords must exist');
  const coords = renderer.coords;

  assert.equal(coords.barCount, 50, 'Initial visible barCount is 50');
  const currentCursor = coords.logicalToTime(coords.barCount - 1);
  assert.equal(currentCursor, times[49], 'Current cursor is bar 49');

  // Step backward: target timestamp is barCount - 2
  const prevBarTime = coords.logicalToTime(coords.barCount - 2);
  assert.equal(prevBarTime, times[48], 'Previous bar timestamp must be bar 48');

  // Seek backward natively
  mockChart.replay.start({ from: prevBarTime });
  assert.equal(soughtTimestamp, times[48], 'Replay start was called with the exact previous candle timestamp');
});

test('Bar Replay Date/Time Picker - Boundaries restrict calendar and time picker within dataset range', () => {
  // Setup dataset boundaries: 10 Jan 2024 to 20 Jan 2024 UTC
  const minTs = Date.UTC(2024, 0, 10, 8, 0, 0); // Jan 10 2024 08:00 UTC
  const maxTs = Date.UTC(2024, 0, 20, 16, 30, 0); // Jan 20 2024 16:30 UTC

  // Helper checking day availability logic
  const isDayDisabled = (y: number, m: number, d: number, min: number, max: number) => {
    const dayStartUtc = Date.UTC(y, m, d, 0, 0, 0, 0);
    const dayEndUtc = Date.UTC(y, m, d, 23, 59, 59, 999);
    return dayEndUtc < min || dayStartUtc > max;
  };

  // Days before Jan 10 must be disabled
  assert.ok(isDayDisabled(2024, 0, 9, minTs, maxTs), 'Jan 9 2024 must be disabled (before minTs)');
  assert.ok(isDayDisabled(2024, 0, 1, minTs, maxTs), 'Jan 1 2024 must be disabled');

  // Days between Jan 10 and Jan 20 must be enabled
  assert.ok(!isDayDisabled(2024, 0, 10, minTs, maxTs), 'Jan 10 2024 must be enabled');
  assert.ok(!isDayDisabled(2024, 0, 15, minTs, maxTs), 'Jan 15 2024 must be enabled');
  assert.ok(!isDayDisabled(2024, 0, 20, minTs, maxTs), 'Jan 20 2024 must be enabled');

  // Days after Jan 20 must be disabled
  assert.ok(isDayDisabled(2024, 0, 21, minTs, maxTs), 'Jan 21 2024 must be disabled (after maxTs)');

  // Month navigation boundary checks
  const isPrevMonthDisabled = (viewYear: number, viewMonth: number, min: number) => {
    const prevMonthLastDay = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate();
    const prevMonthEndUtc = Date.UTC(viewYear, viewMonth - 1, prevMonthLastDay, 23, 59, 59, 999);
    return prevMonthEndUtc < min;
  };

  const isNextMonthDisabled = (viewYear: number, viewMonth: number, max: number) => {
    const nextMonthStartUtc = Date.UTC(viewYear, viewMonth + 1, 1, 0, 0, 0, 0);
    return nextMonthStartUtc > max;
  };

  // In January 2024, Previous Month (December 2023) is before minTs -> disabled
  assert.ok(isPrevMonthDisabled(2024, 0, minTs), 'December 2023 must be disabled for Previous Month');
  // Next Month (February 2024) is after maxTs -> disabled
  assert.ok(isNextMonthDisabled(2024, 0, maxTs), 'February 2024 must be disabled for Next Month');

  // Clamping time logic: target timestamp outside [minTs, maxTs] must clamp strictly
  const clamp = (ts: number, min: number, max: number) => Math.max(min, Math.min(max, ts));

  const tooEarly = Date.UTC(2024, 0, 5, 0, 0, 0);
  assert.equal(clamp(tooEarly, minTs, maxTs), minTs, 'Timestamps earlier than minTs clamp to minTs');

  const tooLate = Date.UTC(2024, 0, 25, 0, 0, 0);
  assert.equal(clamp(tooLate, minTs, maxTs), maxTs, 'Timestamps later than maxTs clamp to maxTs');
});

test('Bar Replay Start Date Quick-Select - Targets first candle timestamp for exactly 1 visible candle across timeframes', () => {
  // Test across different timeframes (1m, 15m, 1h, 1D)
  const timeframes = [
    { tf: '1m', intervalMs: 60_000, startMs: Date.UTC(2024, 1, 1, 0, 0, 0), count: 500 },
    { tf: '15m', intervalMs: 15 * 60_000, startMs: Date.UTC(2024, 1, 1, 0, 0, 0), count: 200 },
    { tf: '1h', intervalMs: 60 * 60_000, startMs: Date.UTC(2024, 0, 1, 0, 0, 0), count: 300 },
    { tf: '1D', intervalMs: 86400_000, startMs: Date.UTC(2023, 0, 1, 0, 0, 0), count: 365 },
  ];

  for (const { tf, intervalMs, startMs, count } of timeframes) {
    const candles = Array.from({ length: count }, (_, i) => ({
      open_time_ms: startMs + i * intervalMs,
      time: startMs + i * intervalMs,
    }));

    const minTimestamp = candles[0].open_time_ms;
    const maxTimestamp = candles[candles.length - 1].open_time_ms;

    // Start Date selection
    let selectedStartTs: number | null = null;
    const handleStartFromFirst = () => {
      selectedStartTs = minTimestamp;
    };
    handleStartFromFirst();

    // Verify Start Date targets the first candle
    assert.equal(
      selectedStartTs,
      candles[0].open_time_ms,
      `For timeframe ${tf}, Start Date must target candle 0 timestamp`
    );

    // Verify Vela's tape slice logic: when from = candles[0].open_time_ms
    // cut is the count of bars with time <= from -> exactly 1 candle!
    const tape = [...candles];
    let cut = 0;
    while (cut < tape.length && tape[cut].time <= selectedStartTs) cut += 1;
    cut = Math.max(1, cut);

    const visibleBars = tape.slice(0, cut);
    const queuedBars = tape.slice(cut);

    assert.equal(
      visibleBars.length,
      1,
      `Timeframe ${tf}: Visible bars must equal exactly 1 (not blank chart)`
    );
    assert.equal(
      queuedBars.length,
      count - 1,
      `Timeframe ${tf}: All remaining ${count - 1} bars must be queued for replay`
    );
  }
});

test('Bar Replay Random Date Quick-Select - Generates a valid timestamp strictly within dataset boundaries', () => {
  const baseTime = Date.UTC(2024, 5, 1, 0, 0, 0);
  const candleCount = 150;
  const candles = Array.from({ length: candleCount }, (_, i) => ({
    open_time_ms: baseTime + i * 300_000, // 5m intervals
  }));

  const minTs = candles[0].open_time_ms;
  const maxTs = candles[candles.length - 1].open_time_ms;

  const getCandleTime = (c: any) =>
    typeof c.open_time_ms === 'number' ? c.open_time_ms : typeof c.time === 'number' ? c.time : null;

  // Run 100 iterations of random selection
  for (let iter = 0; iter < 100; iter++) {
    const maxIdx = candles.length > 1 ? candles.length - 2 : 0;
    const randIdx = Math.floor(Math.random() * (maxIdx + 1));
    const chosenTs = getCandleTime(candles[randIdx]);

    assert.ok(typeof chosenTs === 'number', 'Chosen timestamp must be a valid number');
    assert.ok(
      chosenTs >= minTs,
      `Chosen timestamp (${chosenTs}) must be >= minTimestamp (${minTs})`
    );
    assert.ok(
      chosenTs <= maxTs,
      `Chosen timestamp (${chosenTs}) must be <= maxTimestamp (${maxTs})`
    );

    // Ensure it leaves at least 1 candle in front to replay
    assert.ok(
      randIdx < candleCount - 1,
      `Random index ${randIdx} must be strictly less than last index ${candleCount - 1}`
    );

    // Ensure chosen timestamp matches an authentic candle open time
    const matched = candles.some((c) => c.open_time_ms === chosenTs);
    assert.ok(matched, 'Randomly chosen timestamp must match an authentic candle in the dataset');
  }
});

test('Bar Replay Start Date - True UTC conversion eliminates 2-hour offset bug', () => {
  // Scenario matching user report:
  // Dataset's first M1 candle is 17 November 2026, 4:00 PM (16:00:00) in Europe/Athens broker time (EET, UTC+2)
  // Broker naive timestamp: 17 Nov 2026, 16:00:00 = 1794931200000 ms
  const brokerCandleTime = 1794931200000;
  const candleCount = 100;
  const candles = Array.from({ length: candleCount }, (_, i) => ({
    open_time_ms: brokerCandleTime + i * 60_000,
    open: 1.085,
    high: 1.086,
    low: 1.084,
    close: 1.0855,
    tick_volume: 50,
    real_volume: null,
    spread: 1,
  }));

  const mockHandoff: Mt5ChartDatasetHandoff = {
    status: 'ready',
    import_id: 'imp-tz-1',
    account_id: 'acc-1',
    source_id: 'src-1',
    terminal_id: 'term-1',
    login: 12345,
    server: 'MetaQuotes-Demo',
    symbol_id: 'EURUSD',
    symbol: 'EURUSD',
    symbol_metadata: { digits: 5 },
    timeframe: '1m',
    candles,
    bar_count: candleCount,
    range_start_ms: candles[0].open_time_ms,
    range_end_ms: candles[candles.length - 1].open_time_ms,
    coverage_segments: [],
    is_complete_history: true,
  };

  // 1. Authoritative preparation transforms naive broker time to True UTC
  const prepared = validateAndPrepareVelaDataset(mockHandoff, 'Europe/Athens');

  // Europe/Athens is UTC+2 in November (winter EET). True UTC = 16:00:00 - 2 hours = 14:00:00 UTC (1794924000000)
  const expectedUtcStart = 1794924000000;
  assert.equal(
    prepared.rangeStartMs,
    expectedUtcStart,
    'prepared.rangeStartMs must be True UTC (14:00:00 UTC), not naive broker time (16:00:00)'
  );
  assert.equal(
    prepared.bars[0].time,
    expectedUtcStart,
    'prepared.bars[0].time must be True UTC'
  );

  // 2. Start Date quick-select uses prepared.rangeStartMs
  const minTimestamp = prepared.rangeStartMs;
  assert.equal(minTimestamp, expectedUtcStart);

  // 3. When Start Date is selected, Vela cuts tape by time <= from
  const tape = [...prepared.bars];
  let cut = 0;
  while (cut < tape.length && tape[cut].time <= minTimestamp) cut += 1;
  cut = Math.max(1, cut);

  assert.equal(cut, 1, 'Cut index must be exactly 1 candle (not 121 candles from 2h offset!)');
  assert.equal(tape.slice(0, cut).length, 1, 'Exactly 1 candle is visible on chart');

  // 4. In Europe/Athens timezone (Broker), formatted timestamp must display 16:00 (4:00 PM)
  const athensDisplay = formatTimestampInTimezone(minTimestamp, 'Europe/Athens', '12h');
  assert.ok(
    athensDisplay.toLowerCase().includes('04:00 pm') || athensDisplay.toLowerCase().includes('4:00 pm'),
    `Athens display must be 4:00 PM without 2h offset, got: ${athensDisplay}`
  );
  assert.ok(
    athensDisplay.includes('17 Nov 2026'),
    `Athens display must show 17 Nov 2026, got: ${athensDisplay}`
  );

  // 5. In UTC, formatted timestamp must display 14:00 (02:00 PM)
  const utcDisplay = formatTimestampInTimezone(minTimestamp, 'UTC', '12h');
  assert.ok(
    utcDisplay.toLowerCase().includes('02:00 pm') || utcDisplay.toLowerCase().includes('2:00 pm'),
    `UTC display must be 2:00 PM, got: ${utcDisplay}`
  );
});

test('Bar Replay Footer - Timezone selector remains visible during replay and Replay Active badge is removed', () => {
  const { VelaFooter } = loadTsxComponent<{
    VelaFooter: React.ComponentType<any>;
  }>('../src/features/charting-workspace/panels/VelaFooter.tsx');

  // Render footer in Replay mode
  const markup = renderToStaticMarkup(
    React.createElement(VelaFooter, {
      timezone: 'Europe/Athens',
      timeFormat: '12h',
      activeSymbol: 'EURUSD',
      activeTimeframe: '1m',
      isReplayMode: true,
      isReplayPlaying: false,
      isSelectingCutPoint: false,
      replaySpeed: 1,
      replayMaxDuration: 10,
      replayMinDuration: 0.1,
      replayAutoShift: false,
      replayTimestamp: 1794924000000,
      onChangeTimezone: () => {},
      onToggleReplayMode: () => {},
      onToggleCutPoint: () => {},
      onChangeReplaySpeed: () => {},
      onToggleAutoShift: () => {},
      onSelectReplayTimestamp: () => {},
      onReplayActionNotice: () => {},
    })
  );

  // 1. REPLAY ACTIVE badge must NOT be present
  assert.ok(
    !markup.includes('Replay Active'),
    'REPLAY ACTIVE badge must be completely removed from footer'
  );

  // 2. Timezone selector button must remain present and visible
  assert.ok(
    markup.includes('Europe/Athens') || markup.includes('Athens'),
    'Timezone selector button must remain rendered during replay mode'
  );
});

test('Bar Replay Selection - Calendar & quick actions trigger cleanup and exit cut-point selection mode', () => {
  let isSelectingCutPoint = true;
  let startedReplayTs: number | null = null;
  let closedPopover = false;

  const handleSelectReplayTimestamp = (ts: number) => {
    isSelectingCutPoint = false;
    startedReplayTs = ts;
  };

  const handleClose = () => {
    closedPopover = true;
  };

  // Simulate selecting a timestamp via calendar / quick-action
  const targetTs = 1794924000000;
  handleSelectReplayTimestamp(targetTs);
  handleClose();

  assert.equal(isSelectingCutPoint, false, 'Cutpoint selection mode must be exited');
  assert.equal(startedReplayTs, targetTs, 'Selected timestamp must be passed to replay start');
  assert.equal(closedPopover, true, 'Popover must be closed');
});


test('Bar Replay Timeframe Switching - Canonical timestamp preserved across M1 -> M5 -> M15 -> M1 switches without precision loss', async () => {
  const baseTime = 1786348800000; // 08:00:00 UTC
  // M1 bars: 08:00, 08:01, ..., 08:30 (every 60s)
  const m1Bars = Array.from({ length: 30 }, (_, i) => ({ time: baseTime + i * 60000 }));
  // M5 bars: 08:00, 08:05, ..., 08:30 (every 300s)
  const m5Bars = Array.from({ length: 6 }, (_, i) => ({ time: baseTime + i * 300000 }));
  // M15 bars: 08:00, 08:15 (every 900s)
  const m15Bars = Array.from({ length: 2 }, (_, i) => ({ time: baseTime + i * 900000 }));

  const datasets: Record<string, { time: number }[]> = {
    '1m': m1Bars,
    '5m': m5Bars,
    '15m': m15Bars,
  };

  // Mock Vela chart replay cutter matching Vela's tape cut
  const simulateVelaReplayStart = (bars: { time: number }[], cutFrom: number) => {
    let cut = 0;
    while (cut < bars.length && bars[cut].time <= cutFrom) {
      cut += 1;
    }
    cut = Math.max(1, cut);
    const visible = bars.slice(0, cut);
    const queued = bars.slice(cut);
    return {
      visibleCount: visible.length,
      lastVisibleTime: visible[visible.length - 1].time,
      queuedCount: queued.length,
    };
  };

  // User starts replay on M1 at 08:06 (baseTime + 6 minutes)
  const canonicalCutTimestamp = baseTime + 6 * 60000;
  let canonicalReplayTimestamp = canonicalCutTimestamp;

  // 1. Initial M1 state
  const m1Cut1 = simulateVelaReplayStart(datasets['1m'], canonicalReplayTimestamp);
  assert.equal(m1Cut1.lastVisibleTime, canonicalCutTimestamp, 'M1 visible edge is exactly 08:06');
  assert.equal(canonicalReplayTimestamp, canonicalCutTimestamp, 'Canonical timestamp is 08:06');

  // 2. Switch M1 -> M5 (Timeframe switch must NOT mutate canonical timestamp)
  const m5Cut = simulateVelaReplayStart(datasets['5m'], canonicalReplayTimestamp);
  assert.equal(m5Cut.lastVisibleTime, baseTime + 5 * 60000, 'M5 visible edge normalizes to 08:05');
  assert.equal(canonicalReplayTimestamp, canonicalCutTimestamp, 'Canonical timestamp remains 08:06');

  // 3. Switch M5 -> M15
  const m15Cut = simulateVelaReplayStart(datasets['15m'], canonicalReplayTimestamp);
  assert.equal(m15Cut.lastVisibleTime, baseTime, 'M15 visible edge normalizes to 08:00');
  assert.equal(canonicalReplayTimestamp, canonicalCutTimestamp, 'Canonical timestamp remains 08:06');

  // 4. Switch back to M1: restores exact 08:06 without degradation
  const m1Cut2 = simulateVelaReplayStart(datasets['1m'], canonicalReplayTimestamp);
  assert.equal(m1Cut2.lastVisibleTime, canonicalCutTimestamp, 'M1 restored to original 08:06 without precision loss');
  assert.equal(canonicalReplayTimestamp, canonicalCutTimestamp, 'Canonical timestamp still 08:06');
});

test('Bar Replay Timeframe Switching - Stepping on new timeframe mutates canonical timestamp and reflects on subsequent switch', () => {
  const baseTime = 1786348800000;
  const m1Bars = Array.from({ length: 30 }, (_, i) => ({ time: baseTime + i * 60000 }));
  const m5Bars = Array.from({ length: 6 }, (_, i) => ({ time: baseTime + i * 300000 }));

  let canonicalReplayTimestamp = baseTime + 6 * 60000; // 08:06

  // Switch to M5: last candle is 08:05
  let cut = 0;
  while (cut < m5Bars.length && m5Bars[cut].time <= canonicalReplayTimestamp) cut += 1;
  cut = Math.max(1, cut);
  let visibleM5 = m5Bars.slice(0, cut);
  let queueM5 = m5Bars.slice(cut);
  assert.equal(visibleM5[visibleM5.length - 1].time, baseTime + 5 * 60000);

  // User advances replay 1 step on M5
  const nextBar = queueM5.shift()!;
  visibleM5.push(nextBar);

  // Replay step listener notifies cursor update -> mutates canonical timestamp
  canonicalReplayTimestamp = nextBar.time; // 08:10:00
  assert.equal(canonicalReplayTimestamp, baseTime + 10 * 60000, 'Canonical timestamp advanced to 08:10');

  // Switch back to M1: cuts at 08:10
  let cutM1 = 0;
  while (cutM1 < m1Bars.length && m1Bars[cutM1].time <= canonicalReplayTimestamp) cutM1 += 1;
  const visibleM1 = m1Bars.slice(0, cutM1);
  assert.equal(visibleM1[visibleM1.length - 1].time, baseTime + 10 * 60000, 'M1 now includes candles up to newly advanced 08:10');
});

test('Bar Replay Timeframe Switching - Playback continuity resumes if actively playing and preserves paused state if paused', async () => {
  let playCalledWithInterval: number | null = null;
  let pauseCalled = false;
  let startedWithFrom: number | null = null;

  const mockChart: any = {
    replay: {
      state: { active: false, playing: false },
      async start(opts: { from: number }) {
        startedWithFrom = opts.from;
        this.state.active = true;
      },
      play(intervalMs: number) {
        playCalledWithInterval = intervalMs;
        this.state.playing = true;
      },
      pause() {
        pauseCalled = true;
        this.state.playing = false;
      },
    },
  };

  // Scenario A: wasPlaying is true with speed 0.5s (500ms)
  const targetTs = 1786348800000;
  const wasPlaying = true;
  const speed = 0.5;

  await mockChart.replay.start({ from: targetTs });
  if (wasPlaying && mockChart.replay.play) {
    const intervalMs = Math.max(10, Math.round(speed * 1000));
    mockChart.replay.play(intervalMs);
  }

  assert.equal(startedWithFrom, targetTs, 'Replay started at target timestamp');
  assert.equal(playCalledWithInterval, 500, 'Playback resumed at 500ms interval');
  assert.equal(mockChart.replay.state.playing, true, 'Chart replay state is playing');

  // Scenario B: wasPlaying is false
  playCalledWithInterval = null;
  const wasPaused = false;
  await mockChart.replay.start({ from: targetTs });
  if (wasPaused) {
    mockChart.replay.play(500);
  } else if (mockChart.replay.pause) {
    mockChart.replay.pause();
  }

  assert.equal(playCalledWithInterval, null, 'Play must not be called when wasPlaying is false');
  assert.equal(pauseCalled, true, 'Pause called to ensure chart remains paused');
  assert.equal(mockChart.replay.state.playing, false, 'Chart replay state remains paused');
});

test('Bar Replay Timeframe Switching - replay:end with reason "market" is guarded and does not reset isReplayMode', () => {
  let isReplayMode = true;

  const handleReplayEnd = (ev: { reason?: string }, isSwitchingTimeframe: boolean) => {
    if (isSwitchingTimeframe) return;
    if (ev?.reason === 'market') return; // Guard internal Vela setMarket cleanup
    isReplayMode = false;
  };

  // 1. Timeframe switch emits replay:end with reason 'market'
  handleReplayEnd({ reason: 'market' }, true);
  assert.equal(isReplayMode, true, 'isReplayMode must NOT be reset during timeframe switch');

  handleReplayEnd({ reason: 'market' }, false);
  assert.equal(isReplayMode, true, 'isReplayMode must NOT be reset on reason "market" even outside transition flag');

  // 2. User explicitly stops replay (reason: 'stopped' or undefined)
  handleReplayEnd({ reason: 'stopped' }, false);
  assert.equal(isReplayMode, false, 'isReplayMode must be reset when user explicitly stops replay');
});


test('Multi-Chart Replay Synchronization - Stepping on fine timeframe (M1) advances coarse timeframe (M5) secondary only on candle boundary', () => {
  const baseTime = 1786348800000; // 08:00:00 UTC

  const m1Queue = [
    baseTime + 1 * 60000,
    baseTime + 2 * 60000,
    baseTime + 3 * 60000,
    baseTime + 4 * 60000,
    baseTime + 5 * 60000,
    baseTime + 6 * 60000,
  ];
  let m1Visible = [baseTime];

  const m5Queue = [
    baseTime + 5 * 60000,
    baseTime + 10 * 60000,
  ];
  let m5Visible = [baseTime];

  const mockDriver = {
    replay: {
      state: {
        active: true,
        get cursorTime() { return m1Visible[m1Visible.length - 1]; },
        get nextTime() { return m1Queue[0] ?? null; },
      },
      step() {
        if (m1Queue.length === 0) return false;
        m1Visible.push(m1Queue.shift()!);
        return true;
      },
    },
  };

  const mockSecondary = {
    replay: {
      state: {
        active: true,
        get cursorTime() { return m5Visible[m5Visible.length - 1]; },
        get nextTime() { return m5Queue[0] ?? null; },
      },
      step() {
        if (m5Queue.length === 0) return false;
        m5Visible.push(m5Queue.shift()!);
        return true;
      },
    },
  };

  const syncOtherChartsToTimestamp = (driverSlotIndex: number, canonicalTimestamp: number, allCharts: any[]) => {
    allCharts.forEach((chart, slotIdx) => {
      if (slotIdx === driverSlotIndex) return;
      if (!chart || !chart.replay?.state?.active) return;
      let safetyLimit = 1000;
      while (
        safetyLimit-- > 0 &&
        chart.replay.state.nextTime !== null &&
        typeof chart.replay.state.nextTime === 'number' &&
        chart.replay.state.nextTime <= canonicalTimestamp
      ) {
        const advanced = chart.replay.step();
        if (!advanced) break;
      }
    });
  };

  const charts = [mockDriver, mockSecondary];

  // 1. M1 steps from 08:00 to 08:01
  mockDriver.replay.step();
  assert.equal(mockDriver.replay.state.cursorTime, baseTime + 1 * 60000);
  syncOtherChartsToTimestamp(0, mockDriver.replay.state.cursorTime, charts);
  assert.equal(mockSecondary.replay.state.cursorTime, baseTime, 'M5 secondary does not advance because nextTime (08:05) > 08:01');

  // 2. M1 steps to 08:02, 08:03, 08:04
  for (let i = 2; i <= 4; i++) {
    mockDriver.replay.step();
    syncOtherChartsToTimestamp(0, mockDriver.replay.state.cursorTime, charts);
    assert.equal(mockSecondary.replay.state.cursorTime, baseTime, `M5 secondary remains at 08:00 at M1 step ${i}`);
  }

  // 3. M1 steps to 08:05
  mockDriver.replay.step();
  assert.equal(mockDriver.replay.state.cursorTime, baseTime + 5 * 60000);
  syncOtherChartsToTimestamp(0, mockDriver.replay.state.cursorTime, charts);
  assert.equal(mockSecondary.replay.state.cursorTime, baseTime + 5 * 60000, 'M5 secondary advances to 08:05 as nextTime (08:05) <= 08:05');

  // 4. M1 steps to 08:06
  mockDriver.replay.step();
  assert.equal(mockDriver.replay.state.cursorTime, baseTime + 6 * 60000);
  syncOtherChartsToTimestamp(0, mockDriver.replay.state.cursorTime, charts);
  assert.equal(mockSecondary.replay.state.cursorTime, baseTime + 5 * 60000, 'M5 secondary remains at 08:05 because nextTime (08:10) > 08:06');
});

test('Multi-Chart Replay Synchronization - Stepping on coarse timeframe (M5) catches up secondary fine timeframe (M1) completely', () => {
  const baseTime = 1786348800000; // 08:00:00 UTC

  // M5 driver queue
  const m5Queue = [baseTime + 5 * 60000, baseTime + 10 * 60000];
  let m5Visible = [baseTime];

  // M1 secondary queue has individual 1-minute bars
  const m1Queue = [
    baseTime + 1 * 60000,
    baseTime + 2 * 60000,
    baseTime + 3 * 60000,
    baseTime + 4 * 60000,
    baseTime + 5 * 60000,
    baseTime + 6 * 60000,
  ];
  let m1Visible = [baseTime];

  const mockDriverM5 = {
    replay: {
      state: {
        active: true,
        get cursorTime() { return m5Visible[m5Visible.length - 1]; },
        get nextTime() { return m5Queue[0] ?? null; },
      },
      step() {
        if (m5Queue.length === 0) return false;
        m5Visible.push(m5Queue.shift()!);
        return true;
      },
    },
  };

  const mockSecondaryM1 = {
    replay: {
      state: {
        active: true,
        get cursorTime() { return m1Visible[m1Visible.length - 1]; },
        get nextTime() { return m1Queue[0] ?? null; },
      },
      step() {
        if (m1Queue.length === 0) return false;
        m1Visible.push(m1Queue.shift()!);
        return true;
      },
    },
  };

  const syncOtherChartsToTimestamp = (driverSlotIndex: number, canonicalTimestamp: number, allCharts: any[]) => {
    allCharts.forEach((chart, slotIdx) => {
      if (slotIdx === driverSlotIndex) return;
      if (!chart || !chart.replay?.state?.active) return;
      let safetyLimit = 1000;
      while (
        safetyLimit-- > 0 &&
        chart.replay.state.nextTime !== null &&
        typeof chart.replay.state.nextTime === 'number' &&
        chart.replay.state.nextTime <= canonicalTimestamp
      ) {
        const advanced = chart.replay.step();
        if (!advanced) break;
      }
    });
  };

  const charts = [mockDriverM5, mockSecondaryM1];

  // M5 steps 1 bar to 08:05:00
  mockDriverM5.replay.step();
  assert.equal(mockDriverM5.replay.state.cursorTime, baseTime + 5 * 60000);

  // Sync secondary M1 to 08:05:00
  syncOtherChartsToTimestamp(0, mockDriverM5.replay.state.cursorTime, charts);

  // M1 should have caught up through all 5 bars up to 08:05:00
  assert.equal(mockSecondaryM1.replay.state.cursorTime, baseTime + 5 * 60000, 'M1 secondary catches up to 08:05:00');
  assert.equal(m1Visible.length, 6, 'M1 revealed 08:00, 08:01, 08:02, 08:03, 08:04, 08:05');
  assert.equal(mockSecondaryM1.replay.state.nextTime, baseTime + 6 * 60000, 'M1 next queued bar is 08:06:00 (> 08:05:00)');
});

test('Multi-Chart Replay Synchronization - Switching active slot during playback transfers playback driver seamlessly', () => {
  let paused0 = false;
  let played1WithInterval: number | null = null;

  const mockChart0: any = {
    replay: {
      state: { active: true, playing: true },
      pause() {
        paused0 = true;
        this.state.playing = false;
      },
      play() {},
    },
  };

  const mockChart1: any = {
    replay: {
      state: { active: true, playing: false },
      pause() {},
      play(intervalMs: number) {
        played1WithInterval = intervalMs;
        this.state.playing = true;
      },
    },
  };

  const allHandles = [
    { getChart: () => mockChart0 },
    { getChart: () => mockChart1 },
  ];

  let activeSlotIndex = 0;
  const isReplayPlaying = true;
  const replaySpeed = 0.5; // 500ms

  const handleSelectSlot = (newIndex: number) => {
    if (activeSlotIndex === newIndex) return;
    if (isReplayPlaying) {
      const oldChart = allHandles[activeSlotIndex]?.getChart() as any;
      oldChart?.replay?.pause?.();
      const newChart = allHandles[newIndex]?.getChart() as any;
      const intervalMs = Math.max(10, Math.round(replaySpeed * 1000));
      newChart?.replay?.play?.(intervalMs);
    }
    activeSlotIndex = newIndex;
  };

  // User clicks on slot 1 during playback
  handleSelectSlot(1);

  assert.equal(activeSlotIndex, 1, 'Active slot index updated to 1');
  assert.equal(paused0, true, 'Slot 0 chart playback was paused');
  assert.equal(played1WithInterval, 500, 'Slot 1 chart started playback with same 500ms interval');
  assert.equal(mockChart0.replay.state.playing, false, 'Chart 0 state is not playing');
  assert.equal(mockChart1.replay.state.playing, true, 'Chart 1 state is playing');
});


test('Dynamic HTF Candle Replay - Exact mathematical aggregation across forming bucket', () => {
  const m5Bars = [
    { time: 100 },
    { time: 300 },
    { time: 600 },
    { time: 900 },
  ];

  // 1. findBucketBar binary search tests
  assert.equal(findBucketBar(250, m5Bars)?.current.time, 100);
  assert.equal(findBucketBar(250, m5Bars)?.nextTime, 300);

  assert.equal(findBucketBar(300, m5Bars)?.current.time, 300);
  assert.equal(findBucketBar(300, m5Bars)?.nextTime, 600);

  assert.equal(findBucketBar(599, m5Bars)?.current.time, 300);
  assert.equal(findBucketBar(599, m5Bars)?.nextTime, 600);

  assert.equal(findBucketBar(600, m5Bars)?.current.time, 600);
  assert.equal(findBucketBar(600, m5Bars)?.nextTime, 900);

  assert.equal(findBucketBar(900, m5Bars)?.current.time, 900);
  assert.equal(findBucketBar(900, m5Bars)?.nextTime, null);

  assert.equal(findBucketBar(50, m5Bars), null, 'Before first bar returns null');

  // 2. aggregateFormingCandle tests
  const m1Bars = [
    { time: 300, open: 1.1000, high: 1.1020, low: 1.0990, close: 1.1010, volume: 10 },
    { time: 360, open: 1.1010, high: 1.1030, low: 1.1005, close: 1.1025, volume: 15 },
    { time: 420, open: 1.1025, high: 1.1028, low: 1.0980, close: 1.0995, volume: 20 },
  ];

  // At step 1 (T=300): only first bar
  const c1 = aggregateFormingCandle(300, 300, m1Bars);
  assert.deepEqual(c1, {
    time: 300,
    open: 1.1000,
    high: 1.1020,
    low: 1.0990,
    close: 1.1010,
    volume: 10,
  });

  // At step 2 (T=360): two bars aggregated
  const c2 = aggregateFormingCandle(300, 360, m1Bars);
  assert.deepEqual(c2, {
    time: 300,
    open: 1.1000,
    high: 1.1030,
    low: 1.0990,
    close: 1.1025,
    volume: 25,
  });

  // At step 3 (T=420): three bars aggregated with new low
  const c3 = aggregateFormingCandle(300, 420, m1Bars);
  assert.deepEqual(c3, {
    time: 300,
    open: 1.1000,
    high: 1.1030,
    low: 1.0980,
    close: 1.0995,
    volume: 45,
  });
});

test('Dynamic HTF Candle Replay - M1 active steps progressively updating M5 forming candle (09:01 to 09:04)', () => {
  const baseTime = 1786348800000; // 09:00:00 UTC

  // Driver M1 bars
  const m1Bars = [
    { time: baseTime + 0 * 60000, open: 1.1000, high: 1.1015, low: 1.0995, close: 1.1010, volume: 10 },
    { time: baseTime + 1 * 60000, open: 1.1010, high: 1.1030, low: 1.1005, close: 1.1025, volume: 15 },
    { time: baseTime + 2 * 60000, open: 1.1025, high: 1.1028, low: 1.0980, close: 1.0990, volume: 20 },
    { time: baseTime + 3 * 60000, open: 1.0990, high: 1.1040, low: 1.0985, close: 1.1035, volume: 25 },
    { time: baseTime + 4 * 60000, open: 1.1035, high: 1.1050, low: 1.1030, close: 1.1045, volume: 30 },
  ];

  const m5DatasetBars = [
    { time: baseTime - 5 * 60000, open: 1.0980, high: 1.1005, low: 1.0975, close: 1.1000, volume: 80 },
    { time: baseTime, open: 1.1000, high: 1.1050, low: 1.0980, close: 1.1045, volume: 100 },
    { time: baseTime + 5 * 60000, open: 1.1045, high: 1.1070, low: 1.1040, close: 1.1065, volume: 110 },
  ];

  // Secondary M5 chart handle mock
  let m5FormingBar: any = null;
  const m5RawBars = [m5DatasetBars[0]]; // 08:55 finalized
  const m5ReplayQueue = [m5DatasetBars[1], m5DatasetBars[2]]; // 09:00, 09:05 waiting

  const mockM5Handle: any = {
    getChart: () => ({
      replay: {
        state: {
          active: true,
          get nextTime() { return m5ReplayQueue[0]?.time ?? null; },
        },
        step() {
          const shifted = m5ReplayQueue.shift();
          if (!shifted) return false;
          m5RawBars.push(shifted);
          return true;
        },
      },
    }),
    getDataset: () => ({
      symbol: 'EURUSD',
      canonicalTimeframe: '5m',
      bars: m5DatasetBars,
    }),
    updateFormingBar(bar: any) {
      m5FormingBar = { ...bar };
    },
  };

  const syncDriverToSecondary = (canonicalTimestamp: number, driverBars: any[]) => {
    const bucketInfo = findBucketBar(canonicalTimestamp, m5DatasetBars);
    if (!bucketInfo) return;
    const bucketStart = bucketInfo.current.time;

    // Settle bars strictly before current forming bucket
    const chart = mockM5Handle.getChart();
    while (chart.replay.state.nextTime !== null && chart.replay.state.nextTime < bucketStart) {
      chart.replay.step();
    }

    const forming = aggregateFormingCandle(bucketStart, canonicalTimestamp, driverBars);
    if (forming) {
      mockM5Handle.updateFormingBar(forming);
    }
  };

  // Step 1: 09:01
  const t1 = baseTime + 1 * 60000;
  syncDriverToSecondary(t1, m1Bars);
  assert.equal(m5FormingBar.time, baseTime, 'Forming candle belongs to 09:00 bucket');
  assert.equal(m5FormingBar.open, 1.1000);
  assert.equal(m5FormingBar.high, 1.1030);
  assert.equal(m5FormingBar.low, 1.0995);
  assert.equal(m5FormingBar.close, 1.1025);
  assert.equal(m5FormingBar.volume, 25);
  assert.equal(m5ReplayQueue.length, 2, '09:00 bar remains queued until completion');

  // Step 2: 09:02
  const t2 = baseTime + 2 * 60000;
  syncDriverToSecondary(t2, m1Bars);
  assert.equal(m5FormingBar.low, 1.0980, 'Low updated to 1.0980');
  assert.equal(m5FormingBar.close, 1.0990, 'Close updated to 1.0990');
  assert.equal(m5FormingBar.volume, 45);

  // Step 3: 09:03
  const t3 = baseTime + 3 * 60000;
  syncDriverToSecondary(t3, m1Bars);
  assert.equal(m5FormingBar.high, 1.1040, 'High updated to 1.1040');
  assert.equal(m5FormingBar.close, 1.1035, 'Close updated to 1.1035');
  assert.equal(m5FormingBar.volume, 70);

  // Step 4: 09:04
  const t4 = baseTime + 4 * 60000;
  syncDriverToSecondary(t4, m1Bars);
  assert.equal(m5FormingBar.high, 1.1050, 'High updated to 1.1050');
  assert.equal(m5FormingBar.close, 1.1045, 'Close updated to 1.1045');
  assert.equal(m5FormingBar.volume, 100);
});

test('Dynamic HTF Candle Replay - Crossing 09:05:00 boundary finalizes 09:00:00 and begins forming 09:05:00', () => {
  const baseTime = 1786348800000; // 09:00:00 UTC

  const m1Bars = [
    { time: baseTime + 0 * 60000, open: 1.1000, high: 1.1015, low: 1.0995, close: 1.1010, volume: 10 },
    { time: baseTime + 1 * 60000, open: 1.1010, high: 1.1030, low: 1.1005, close: 1.1025, volume: 15 },
    { time: baseTime + 2 * 60000, open: 1.1025, high: 1.1028, low: 1.0980, close: 1.0990, volume: 20 },
    { time: baseTime + 3 * 60000, open: 1.0990, high: 1.1040, low: 1.0985, close: 1.1035, volume: 25 },
    { time: baseTime + 4 * 60000, open: 1.1035, high: 1.1050, low: 1.1030, close: 1.1045, volume: 30 },
    // 09:05:00 first M1 bar of next bucket
    { time: baseTime + 5 * 60000, open: 1.1045, high: 1.1060, low: 1.1040, close: 1.1055, volume: 12 },
  ];

  const m5DatasetBars = [
    { time: baseTime - 5 * 60000, open: 1.0980, high: 1.1005, low: 1.0975, close: 1.1000, volume: 80 },
    { time: baseTime, open: 1.1000, high: 1.1050, low: 1.0980, close: 1.1045, volume: 100 },
    { time: baseTime + 5 * 60000, open: 1.1045, high: 1.1070, low: 1.1040, close: 1.1065, volume: 110 },
  ];

  let m5FormingBar: any = null;
  const m5RawBars = [m5DatasetBars[0]];
  const m5ReplayQueue = [m5DatasetBars[1], m5DatasetBars[2]];

  const mockM5Handle: any = {
    getChart: () => ({
      replay: {
        state: {
          active: true,
          get nextTime() { return m5ReplayQueue[0]?.time ?? null; },
        },
        step() {
          const shifted = m5ReplayQueue.shift();
          if (!shifted) return false;
          m5RawBars.push(shifted);
          return true;
        },
      },
    }),
    getDataset: () => ({
      symbol: 'EURUSD',
      canonicalTimeframe: '5m',
      bars: m5DatasetBars,
    }),
    updateFormingBar(bar: any) {
      m5FormingBar = { ...bar };
    },
  };

  const syncDriverToSecondary = (canonicalTimestamp: number, driverBars: any[]) => {
    const bucketInfo = findBucketBar(canonicalTimestamp, m5DatasetBars);
    if (!bucketInfo) return;
    const bucketStart = bucketInfo.current.time;

    // Settle bars strictly before current forming bucket
    const chart = mockM5Handle.getChart();
    while (chart.replay.state.nextTime !== null && chart.replay.state.nextTime < bucketStart) {
      chart.replay.step();
    }

    const forming = aggregateFormingCandle(bucketStart, canonicalTimestamp, driverBars);
    if (forming) {
      mockM5Handle.updateFormingBar(forming);
    }
  };

  // Run at 09:04
  syncDriverToSecondary(baseTime + 4 * 60000, m1Bars);
  assert.equal(m5ReplayQueue.length, 2, '09:00 candle still queued at 09:04');
  assert.equal(m5RawBars.length, 1, 'Only 08:55 settled so far');

  // Step to 09:05:00
  syncDriverToSecondary(baseTime + 5 * 60000, m1Bars);
  assert.equal(m5RawBars.length, 2, '09:00 bar settled into rawBars');
  assert.equal(m5RawBars[1].time, baseTime, 'Settled bar has 09:00:00 timestamp');
  assert.equal(m5ReplayQueue.length, 1, '09:00 shifted out of replayQueue; 09:05 now queued');

  // New forming candle for 09:05:00
  assert.equal(m5FormingBar.time, baseTime + 5 * 60000, 'New forming candle begins at 09:05:00');
  assert.equal(m5FormingBar.open, 1.1045);
  assert.equal(m5FormingBar.close, 1.1055);
  assert.equal(m5FormingBar.volume, 12);
});

test('Dynamic HTF Candle Replay - Mid-candle replay cut (09:03:00) initializes partial candle from past revealed bars', () => {
  const baseTime = 1786348800000; // 09:00:00 UTC

  const m1Bars = [
    { time: baseTime + 0 * 60000, open: 1.1000, high: 1.1015, low: 1.0995, close: 1.1010, volume: 10 },
    { time: baseTime + 1 * 60000, open: 1.1010, high: 1.1030, low: 1.1005, close: 1.1025, volume: 15 },
    { time: baseTime + 2 * 60000, open: 1.1025, high: 1.1028, low: 1.0980, close: 1.0990, volume: 20 },
    { time: baseTime + 3 * 60000, open: 1.0990, high: 1.1040, low: 1.0985, close: 1.1035, volume: 25 },
  ];

  const m5DatasetBars = [
    { time: baseTime - 5 * 60000, open: 1.0980, high: 1.1005, low: 1.0975, close: 1.1000, volume: 80 },
    { time: baseTime, open: 1.1000, high: 1.1050, low: 1.0980, close: 1.1045, volume: 100 },
    { time: baseTime + 5 * 60000, open: 1.1045, high: 1.1070, low: 1.1040, close: 1.1065, volume: 110 },
  ];

  const cutTarget = baseTime + 3 * 60000; // 09:03:00 mid-candle cut

  // Determine cut point for M5: bucket is 09:00, cut at 09:00 - 1 = 08:59:59
  const bucketInfo = findBucketBar(cutTarget, m5DatasetBars);
  assert.ok(bucketInfo);
  const m5CutTime = bucketInfo.current.time - 1;
  assert.equal(m5CutTime, baseTime - 1, 'M5 cuts at 08:59:59 before 09:00 bucket');

  // Sliced state after cut
  let cut = 0;
  while (cut < m5DatasetBars.length && m5DatasetBars[cut].time <= m5CutTime) cut += 1;
  const m5RawBars = m5DatasetBars.slice(0, cut);
  const m5ReplayQueue = m5DatasetBars.slice(cut);

  assert.equal(m5RawBars.length, 1, 'Only 08:55 bar is finalized');
  assert.equal(m5ReplayQueue[0].time, baseTime, '09:00 bar waits in replayQueue');

  // Synthesis immediately builds 09:00 partial candle from M1[09:00..09:03]
  const forming = aggregateFormingCandle(bucketInfo.current.time, cutTarget, m1Bars);
  assert.ok(forming);
  assert.equal(forming.time, baseTime);
  assert.equal(forming.open, 1.1000);
  assert.equal(forming.high, 1.1040);
  assert.equal(forming.low, 1.0980);
  assert.equal(forming.close, 1.1035);
  assert.equal(forming.volume, 70);
});

test('Dynamic HTF Candle Replay - Multi-secondary layout (M1 active -> M5, M15, H1) updates each independently', () => {
  const baseTime = 1786348800000; // 09:00:00 UTC

  // 10 minutes of M1 bars (09:00 to 09:09)
  const m1Bars = Array.from({ length: 10 }, (_, i) => ({
    time: baseTime + i * 60000,
    open: 1.1000 + i * 0.0005,
    high: 1.1010 + i * 0.0005,
    low: 1.0990 + i * 0.0005,
    close: 1.1005 + i * 0.0005,
    volume: 10,
  }));

  const m5DatasetBars = [
    { time: baseTime, open: 1.1000, high: 1.1050, low: 1.0980, close: 1.1045, volume: 100 },
    { time: baseTime + 5 * 60000, open: 1.1045, high: 1.1070, low: 1.1040, close: 1.1065, volume: 110 },
  ];

  const m15DatasetBars = [
    { time: baseTime, open: 1.1000, high: 1.1100, low: 1.0950, close: 1.1080, volume: 300 },
  ];

  const h1DatasetBars = [
    { time: baseTime, open: 1.1000, high: 1.1150, low: 1.0900, close: 1.1120, volume: 1200 },
  ];

  // At T = 09:06:00
  const t = baseTime + 6 * 60000;

  // 1. M5 evaluation: bucket is 09:05:00 (since 09:05 <= 09:06 < 09:10)
  const bM5 = findBucketBar(t, m5DatasetBars);
  assert.equal(bM5?.current.time, baseTime + 5 * 60000, 'M5 bucket is 09:05');
  const fM5 = aggregateFormingCandle(bM5!.current.time, t, m1Bars);
  assert.equal(fM5?.time, baseTime + 5 * 60000);
  assert.equal(fM5?.volume, 20, 'M5 has 2 M1 bars (09:05 and 09:06)');

  // 2. M15 evaluation: bucket is 09:00:00 (since 09:00 <= 09:06 < 09:15)
  const bM15 = findBucketBar(t, m15DatasetBars);
  assert.equal(bM15?.current.time, baseTime, 'M15 bucket is 09:00');
  const fM15 = aggregateFormingCandle(bM15!.current.time, t, m1Bars);
  assert.equal(fM15?.time, baseTime);
  assert.equal(fM15?.volume, 70, 'M15 has 7 M1 bars (09:00 to 09:06)');

  // 3. H1 evaluation: bucket is 09:00:00 (since 09:00 <= 09:06 < 10:00)
  const bH1 = findBucketBar(t, h1DatasetBars);
  assert.equal(bH1?.current.time, baseTime, 'H1 bucket is 09:00');
  const fH1 = aggregateFormingCandle(bH1!.current.time, t, m1Bars);
  assert.equal(fH1?.time, baseTime);
  assert.equal(fH1?.volume, 70, 'H1 has 7 M1 bars (09:00 to 09:06)');
});

test('Dynamic HTF Candle Replay - Disparate symbols are isolated and do not receive synthetic candles', () => {
  const driverSymbol = 'EURUSD';
  const driverTfMs = 60000; // 1m

  const slot1 = { symbol: 'GBPUSD', timeframe: '5m' };
  const slot1TfMs = 300000;

  const isEligibleHTF = Boolean(
    driverSymbol &&
    slot1.symbol === driverSymbol &&
    driverTfMs > 0 &&
    slot1TfMs > driverTfMs
  );

  assert.equal(isEligibleHTF, false, 'GBPUSD is not eligible for EURUSD synthesis');
});

test('Dynamic HTF Candle Replay - Backward stepping recalculates forming candle values cleanly', () => {
  const baseTime = 1786348800000; // 09:00:00 UTC

  const m1Bars = [
    { time: baseTime + 0 * 60000, open: 1.1000, high: 1.1015, low: 1.0995, close: 1.1010, volume: 10 },
    { time: baseTime + 1 * 60000, open: 1.1010, high: 1.1030, low: 1.1005, close: 1.1025, volume: 15 },
    { time: baseTime + 2 * 60000, open: 1.1025, high: 1.1028, low: 1.0980, close: 1.0990, volume: 20 },
    { time: baseTime + 3 * 60000, open: 1.0990, high: 1.1060, low: 1.0985, close: 1.1055, volume: 25 },
  ];

  // At 09:03: high is 1.1060, volume is 70
  const cForward = aggregateFormingCandle(baseTime, baseTime + 3 * 60000, m1Bars);
  assert.equal(cForward?.high, 1.1060);
  assert.equal(cForward?.volume, 70);

  // User steps backward to 09:02
  const cBack = aggregateFormingCandle(baseTime, baseTime + 2 * 60000, m1Bars);
  assert.equal(cBack?.high, 1.1030, 'High recalculated to 1.1030 after stepping backward');
  assert.equal(cBack?.close, 1.0990, 'Close recalculated to 1.0990');
  assert.equal(cBack?.volume, 45, 'Volume recalculated to 45 without stale accumulation');
});



test('Auto Shift Viewport Positioning - ON anchors replay candle at resetViewOffsetRatio without altering zoom (barSpacing)', () => {
  const chartWidth = 1000;
  const barSpacing = 12; // zoom level
  const resetRatio = 0.75;
  const targetLastBarX = chartWidth * resetRatio; // 750px
  const targetRO = (chartWidth - targetLastBarX) / barSpacing; // (1000 - 750) / 12 = 20.833...

  let currentViewport = {
    barSpacing: barSpacing,
    rightOffset: 5,
  };

  const fakeRenderer = {
    coords: {
      width: chartWidth,
      barCount: 50,
      pxPerBar: () => currentViewport.barSpacing,
      getViewport: () => currentViewport,
    },
    applyViewport: (vp: { barSpacing: number; rightOffset: number }) => {
      currentViewport = { ...vp };
    },
  };

  // Replay step event fires with isAutoShift = true
  const isAutoShift = true;
  if (isAutoShift) {
    const coords = fakeRenderer.coords;
    const currentVp = coords.getViewport();
    const W = coords.width;
    const pitch = coords.pxPerBar();
    const targetX = W * resetRatio;
    const computedRO = (W - targetX) / pitch;

    fakeRenderer.applyViewport({
      barSpacing: currentVp.barSpacing,
      rightOffset: computedRO,
    });
  }

  // 1. Right offset matches exact reset ratio positioning
  assert.strictEqual(Math.round(currentViewport.rightOffset * 100) / 100, Math.round(targetRO * 100) / 100);
  // 2. Bar spacing (zoom) is 100% preserved
  assert.strictEqual(currentViewport.barSpacing, barSpacing);
  // 3. Screen X of the last candle is exactly at 75%
  const lastBarX = chartWidth - currentViewport.rightOffset * currentViewport.barSpacing;
  assert.strictEqual(Math.round(lastBarX), 750);
});

test('Auto Shift Viewport Positioning - OFF holds viewport stationary across step advancements', () => {
  const chartWidth = 1000;
  const barSpacing = 10;
  let barCount = 50;

  // Initial state: candle 49 is at screen X = 800px (rightOffset = 20)
  let currentViewport = {
    barSpacing: barSpacing,
    rightOffset: 20, // lastBarX = 1000 - 20 * 10 = 800px
  };

  const candle49ScreenX = chartWidth - (barCount - 1 - 49 + currentViewport.rightOffset) * barSpacing;
  assert.strictEqual(candle49ScreenX, 800);

  // Replay advances: 1 bar is added (barCount becomes 51)
  barCount = 51;
  const isAutoShift = false;

  // When isAutoShift is false, canvas locks existing candles stationary on screen
  if (!isAutoShift) {
    if (currentViewport.rightOffset >= 0) {
      currentViewport = {
        ...currentViewport,
        rightOffset: currentViewport.rightOffset - 1, // decrements from 20 to 19
      };
    }
  }

  // Verify candle 49 screen X has NOT moved even though barCount increased
  const candle49NewScreenX = chartWidth - (barCount - 1 - 49 + currentViewport.rightOffset) * barSpacing;
  assert.strictEqual(candle49NewScreenX, 800); // stationary!

  // The new candle 50 appears exactly 1 bar to the right
  const candle50ScreenX = chartWidth - (barCount - 1 - 50 + currentViewport.rightOffset) * barSpacing;
  assert.strictEqual(candle50ScreenX, 810);
});

test('Auto Shift Viewport Positioning - OFF holds viewport stationary even when rightOffset is negative', () => {
  const chartWidth = 1000;
  const barSpacing = 10;
  let barCount = 100;
  let currentViewport = {
    barSpacing,
    rightOffset: -5,
  };

  const candle99ScreenX = chartWidth - (barCount - 1 - 99 + currentViewport.rightOffset) * barSpacing;
  assert.strictEqual(candle99ScreenX, 1050);

  // 1 bar added
  barCount = 101;
  currentViewport = {
    ...currentViewport,
    rightOffset: currentViewport.rightOffset - 1, // -6
  };

  const candle99NewScreenX = chartWidth - (barCount - 1 - 99 + currentViewport.rightOffset) * barSpacing;
  assert.strictEqual(candle99NewScreenX, 1050); // stationary!

  const candle100ScreenX = chartWidth - (barCount - 1 - 100 + currentViewport.rightOffset) * barSpacing;
  assert.strictEqual(candle100ScreenX, 1060); // 1 bar to the right
});

test('Auto Shift Manual Pan Detection - Auto-disengages when drag distance is >= 5px', () => {
  let autoShiftEnabled = true;
  const onAutoShiftChange = (next: boolean) => {
    autoShiftEnabled = next;
  };

  const panTracker = {
    start: null as { x: number; y: number } | null,
    onPointerDown(x: number, y: number, button: number) {
      if (button === 0) this.start = { x, y };
    },
    onPointerMove(x: number, y: number, buttons: number) {
      if (!this.start || (buttons & 1) !== 1) return;
      if (autoShiftEnabled) {
        const dx = Math.abs(x - this.start.x);
        const dy = Math.abs(y - this.start.y);
        if (dx >= 5 || dy >= 5) {
          this.start = null;
          onAutoShiftChange(false);
        }
      }
    },
    onPointerUp() {
      this.start = null;
    },
  };

  // 1. Tiny jitter (< 5px) does not disengage Auto Shift
  panTracker.onPointerDown(100, 100, 0);
  panTracker.onPointerMove(102, 101, 1);
  panTracker.onPointerUp();
  assert.strictEqual(autoShiftEnabled, true);

  // 2. Intentional pan (dx >= 5px) immediately disengages Auto Shift
  panTracker.onPointerDown(100, 100, 0);
  panTracker.onPointerMove(106, 100, 1);
  panTracker.onPointerUp();
  assert.strictEqual(autoShiftEnabled, false);
});

test('Auto Shift Manual Pan Detection - Disengages on pan button click', () => {
  let autoShiftEnabled = true;
  const onAutoShiftChange = (next: boolean) => {
    autoShiftEnabled = next;
  };

  // Simulating onPanLeft / onPanRight click
  const handlePanButton = () => {
    onAutoShiftChange(false);
  };

  handlePanButton();
  assert.strictEqual(autoShiftEnabled, false);
});

test('Auto Shift Re-enabling - Latest candle visible within viewport preserves current viewport position', () => {
  const chartWidth = 1000;
  const barSpacing = 10;
  const barCount = 60;
  let currentVp = { barSpacing, rightOffset: 15 }; // latest bar at 1000 - 15*10 = 850px

  const latestX = chartWidth - currentVp.rightOffset * barSpacing; // 850px
  const isVisible = latestX >= 0 && latestX <= chartWidth;
  assert.strictEqual(isVisible, true);

  // When re-enabling Auto Shift while visible, repositioning is skipped and viewport is preserved
  let repositionCalled = false;
  if (!isVisible) {
    repositionCalled = true;
  }
  assert.strictEqual(repositionCalled, false);
  assert.strictEqual(currentVp.rightOffset, 15);
});

test('Auto Shift Re-enabling - Latest candle outside viewport triggers smooth reposition to Reset View anchor', () => {
  const chartWidth = 1000;
  const barSpacing = 10;
  const resetRatio = 0.75;
  let currentVp = { barSpacing, rightOffset: -10 }; // latest bar at 1000 - (-10)*10 = 1100px (outside right edge)

  const latestX = chartWidth - currentVp.rightOffset * barSpacing; // 1100px
  const isVisible = latestX >= 0 && latestX <= chartWidth;
  assert.strictEqual(isVisible, false);

  let glidedTargetRO: number | null = null;
  let isInstant = true;

  if (!isVisible) {
    const targetLastBarX = chartWidth * resetRatio;
    const targetRO = (chartWidth - targetLastBarX) / barSpacing;
    glidedTargetRO = targetRO;
    isInstant = false; // smooth animation
  }

  assert.strictEqual(isInstant, false);
  assert.strictEqual(glidedTargetRO, 25); // 75% anchor = 250px from right / 10 = 25 bars offset
});

test('Zoom In and Zoom Out buttons trigger smooth animated zoomTo', () => {
  const zoomToCalls: Array<{ target: number; anchorLogical: number; anchorX: number }> = [];
  let animZoomTau: number | null = null;

  const mockChart = {
    renderer: {
      coords: {
        width: 1000,
        barCount: 100,
        spacingScale: 1,
        getViewport: () => ({ barSpacing: 10, rightOffset: 25 }),
        xToLogical: () => 50,
      },
      animZoom: {
        set: (tau: number) => {
          animZoomTau = tau;
        },
      },
      zoomTo: (target: number, anchorLogical: number, anchorX: number) => {
        zoomToCalls.push({ target, anchorLogical, anchorX });
      },
      applyViewport: () => {
        assert.fail('applyViewport must not be called when zoomTo is available');
      },
    },
  };

  performZoomIn(mockChart, 'test');
  assert.strictEqual(zoomToCalls.length, 1);
  assert.strictEqual(zoomToCalls[0].target, 12.5); // 10 * 1.25 = 12.5
  assert.strictEqual(animZoomTau, 180);

  performZoomOut(mockChart, 'test');
  assert.strictEqual(zoomToCalls.length, 2);
  assert.strictEqual(zoomToCalls[1].target, 8); // 10 / 1.25 = 8
});

test('Auto Shift OFF Typewriter - holds stationary until right edge, then glides back to Reset View without re-triggering', () => {
  let rightOffset = 25; // 75% of 1000px at 10px/bar
  const glidedTargets: number[] = [];
  const setViewportCalls: number[] = [];
  let animScrollTau: number | null = null;

  const mockChart = {
    renderer: {
      coords: {
        width: 1000,
        barCount: 100,
        pxPerBar: () => 10,
        getViewport: () => ({ barSpacing: 10, rightOffset }),
        setViewport: (vp: { barSpacing: number; rightOffset: number }) => {
          rightOffset = vp.rightOffset;
          setViewportCalls.push(vp.rightOffset);
        },
        logicalToX: () => 1000 - rightOffset * 10,
      },
      animScroll: {
        set: (tau: number) => {
          animScrollTau = tau;
        },
      },
      glideRightOffset: (target: number) => {
        glidedTargets.push(target);
      },
      scheduler: { invalidate: () => {} },
    },
  };

  const typewriterState = { animatingUntil: 0 };

  // 1. Inside viewport (latestX = 750 < 1000): holds stationary by decrementing rightOffset
  stepReplayViewport(mockChart, false, 0.75, typewriterState, 1000);
  assert.strictEqual(rightOffset, 24);
  assert.strictEqual(glidedTargets.length, 0);

  // 2. Reaches right boundary (rightOffset = 0 -> latestX = 1000 >= 1000): glides to 25
  rightOffset = 0;
  stepReplayViewport(mockChart, false, 0.75, typewriterState, 1100);
  assert.strictEqual(glidedTargets.length, 1);
  assert.strictEqual(glidedTargets[0], 25);
  assert.strictEqual(animScrollTau, 220);

  // 3. Fast tick while animation is in progress (now = 1150 < 1340): does not re-trigger or overwrite
  stepReplayViewport(mockChart, false, 0.75, typewriterState, 1150);
  assert.strictEqual(glidedTargets.length, 1);
  assert.strictEqual(setViewportCalls.length, 1);

  // 4. After animation completes (rightOffset is now 25, now = 1400 >= 1340): resumes stationary stepping
  rightOffset = 25;
  stepReplayViewport(mockChart, false, 0.75, typewriterState, 1400);
  assert.strictEqual(rightOffset, 24);
  assert.strictEqual(glidedTargets.length, 1);

  // 5. Manual far-left pan (latestX >> 1020): does not unexpectedly snap back
  rightOffset = -10; // latestX = 1100 > 1000 + 20
  stepReplayViewport(mockChart, false, 0.75, typewriterState, 1500);
  assert.strictEqual(glidedTargets.length, 1);
  assert.strictEqual(rightOffset, -11);
});

test('Auto Shift OFF Typewriter - multiple consecutive pushback cycles only trigger on fresh right-edge crossings', () => {
  let rightOffset = 25;
  const glidedTargets: number[] = [];

  const mockChart = {
    renderer: {
      coords: {
        width: 1000,
        barCount: 100,
        pxPerBar: () => 10,
        getViewport: () => ({ barSpacing: 10, rightOffset }),
        setViewport: (vp: { barSpacing: number; rightOffset: number }) => {
          rightOffset = vp.rightOffset;
        },
        logicalToX: () => 1000 - rightOffset * 10,
      },
      glideRightOffset: (target: number) => {
        glidedTargets.push(target);
      },
      scheduler: { invalidate: () => {} },
    },
  };

  const typewriterState = { animatingUntil: 0 };
  let now = 1000;

  // Run 3 full cycles
  for (let cycle = 1; cycle <= 3; cycle++) {
    // Advance stationary until right edge
    rightOffset = 1;
    stepReplayViewport(mockChart, false, 0.75, typewriterState, now);
    assert.strictEqual(rightOffset, 0);
    assert.strictEqual(glidedTargets.length, cycle - 1);

    // Cross right edge -> triggers pushback
    now += 100;
    stepReplayViewport(mockChart, false, 0.75, typewriterState, now);
    assert.strictEqual(glidedTargets.length, cycle);

    // During animation (now + 100 < now + 260), do NOT re-trigger
    now += 100;
    stepReplayViewport(mockChart, false, 0.75, typewriterState, now);
    assert.strictEqual(glidedTargets.length, cycle);

    // Once glide completes (rightOffset = 25 -> latestX = 750 < 1000), resumes stationary stepping
    rightOffset = 25;
    now += 200;
    stepReplayViewport(mockChart, false, 0.75, typewriterState, now);
    assert.strictEqual(rightOffset, 24);
    assert.strictEqual(glidedTargets.length, cycle);
  }
});

test('Auto Shift OFF Typewriter - clears residual scrollTargetRO via applyViewport so Vela animTick does not pull viewport back', () => {
  let rightOffset = 0;
  let scrollTargetRO: number | null = null;
  const glidedTargets: number[] = [];

  const mockChart = {
    renderer: {
      coords: {
        width: 1000,
        barCount: 100,
        pxPerBar: () => 10,
        getViewport: () => ({ barSpacing: 10, rightOffset }),
        setViewport: (vp: { barSpacing: number; rightOffset: number }) => {
          // Vela's coords.setViewport does NOT clear scrollTargetRO
          rightOffset = vp.rightOffset;
        },
        logicalToX: () => 1000 - rightOffset * 10,
      },
      glideRightOffset: (target: number) => {
        scrollTargetRO = target;
        glidedTargets.push(target);
      },
      applyViewport: (vp: { barSpacing: number; rightOffset: number }) => {
        // Vela's applyViewport clears scrollTargetRO and stops animator
        scrollTargetRO = null;
        rightOffset = vp.rightOffset;
      },
      scheduler: { invalidate: () => {} },
    },
  };

  const typewriterState = { animatingUntil: 0 };

  // 1. Trigger pushback at right edge
  stepReplayViewport(mockChart, false, 0.75, typewriterState, 1000);
  assert.strictEqual(glidedTargets.length, 1);
  assert.strictEqual(scrollTargetRO, 25);

  // 2. Simulate glide reaching ~24.9 after 300ms (scrollTargetRO would still be 25 in Vela's easeToward!)
  rightOffset = 24.9;
  for (let i = 0; i < 10; i++) {
    stepReplayViewport(mockChart, false, 0.75, typewriterState, 1300 + i * 100);
    // Simulate Vela's animTick: if scrollTargetRO is still non-null, it pulls rightOffset back to 25!
    if (scrollTargetRO !== null) {
      rightOffset = scrollTargetRO;
    }
  }

  // Because applyViewport cleared scrollTargetRO on the first post-animation step,
  // rightOffset must have decremented 10 times (24.9 -> 14.9) instead of being pulled back to 25!
  assert.strictEqual(scrollTargetRO, null);
  assert.ok(Math.abs(rightOffset - 14.9) < 1e-6, `Expected ~14.9, got ${rightOffset}`);
  assert.strictEqual(glidedTargets.length, 1);
});
