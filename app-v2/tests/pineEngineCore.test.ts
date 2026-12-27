import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPineEngine,
  extractPineDeclarationMeta,
  terminatePineEngine,
} from '../src/features/pine-script/pineEngineFactory.ts';

test('PineEngineFactory - extracts v5 and v6 indicator/strategy metadata accurately', () => {
  const ema = extractPineDeclarationMeta(`
    //@version=6
    indicator("EMA Ribbon", overlay=true)
    plot(ta.ema(close, 20))
  `);
  assert.deepEqual(ema, {
    title: 'EMA Ribbon',
    pineVersion: 6,
    kind: 'indicator',
    overlay: true,
  });

  const strat = extractPineDeclarationMeta(`
    //@version=5
    strategy(title='Breakout Strategy', overlay=false)
  `);
  assert.deepEqual(strat, {
    title: 'Breakout Strategy',
    pineVersion: 5,
    kind: 'strategy',
    overlay: false,
  });

  const fallback = extractPineDeclarationMeta(`plot(close)`);
  assert.equal(fallback.title, 'Untitled Indicator');
  assert.equal(fallback.pineVersion, 6);
  assert.equal(fallback.kind, 'indicator');
  assert.equal(fallback.overlay, false);
});

test('PineEngineFactory - prepares and executes a Pine Script v6 indicator over OHLCV bars', async () => {
  const engine = createPineEngine({ inProcess: true });
  assert.equal(engine.language, 'pine');

  const source = [
    '//@version=6',
    'indicator("Test EMA 3", overlay=true)',
    'len = input.int(3, "Length")',
    'plot(ta.ema(close, len), title="EMA", color=color.blue)',
  ].join('\n');

  const prepared = await engine.prepare(source, 'test_ema_1');
  assert.equal(prepared.meta?.title, 'Test EMA 3');
  assert.ok(prepared.inputs.length >= 1, `Expected parsed input schema, got ${JSON.stringify(prepared.inputs)}`);

  const baseTime = Date.UTC(2026, 0, 1, 0, 0, 0);
  const bars = Array.from({ length: 20 }, (_, i) => ({
    time: baseTime + i * 60_000,
    open: 100 + i,
    high: 101 + i,
    low: 99 + i,
    close: 100.5 + i,
    volume: 1000,
  }));

  let receivedModel: any = null;
  let receivedError: Error | null = null;
  await new Promise<void>((resolve) => {
    const session = engine.execute(
      {
        prepared,
        market: { symbol: 'EURUSD', timeframe: '1m' },
        bars,
        live: false,
      },
      {
        onModel: (model) => {
          receivedModel = model;
        },
        onError: (err) => {
          receivedError = err;
          resolve();
        },
        onDone: () => {
          session.stop();
          resolve();
        },
      }
    );
  });

  assert.equal(receivedError, null);
  assert.ok(receivedModel, 'Expected IndicatorModel output');
  assert.ok(
    Array.isArray(receivedModel.series) && receivedModel.series.length >= 1,
    'Expected at least one plotted series'
  );
  terminatePineEngine(engine);
});
