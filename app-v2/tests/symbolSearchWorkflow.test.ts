import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import { isTimeframeSwitchStale } from '../src/features/charting-workspace/state/timeframeWorkflow.ts';
import type { ChartSlotState, Mt5SymbolMetadata } from '../src/features/charting-workspace/types/workspace.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

function loadTsModule<T = Record<string, unknown>>(relPathFromTests: string): T {
  const cache = new Map<string, unknown>();
  const compileAndEval = (filePath: string): unknown => {
    const norm = path.normalize(filePath);
    if (cache.has(norm)) return cache.get(norm);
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
    cache.set(norm, mod.exports);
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
  return compileAndEval(path.resolve(__dirname, relPathFromTests)) as T;
}

const { SymbolSearchModal } = loadTsModule<{
  SymbolSearchModal: React.ComponentType<Record<string, unknown>>;
}>('../src/features/charting-workspace/modals/SymbolSearchModal.tsx');

const SAMPLE_SYMBOLS: Mt5SymbolMetadata[] = [
  { name: 'EURUSD', description: 'Euro vs US Dollar', category: 'Forex', digits: 5, spread: 8 },
  { name: 'GBPUSD', description: 'British Pound vs US Dollar', category: 'Forex', digits: 5, spread: 12 },
  { name: 'GBPUSD', description: 'Duplicate entry', category: 'Forex', digits: 5, spread: 12 },
  { name: 'XAUUSD', description: 'Gold vs US Dollar', category: 'Metals', digits: 2, spread: 25 },
];

test('SymbolSearchModal renders distinct Chart vs Watchlist mode hints, deduplicates symbols, and distinguishes empty match vs disconnected', () => {
  const chartHtml = renderToStaticMarkup(
    React.createElement(SymbolSearchModal, {
      isOpen: true,
      mode: 'chart',
      initialQuery: 'GBP',
      symbols: SAMPLE_SYMBOLS,
      watchlistSymbols: ['EURUSD'],
      onClose: () => {},
      onOpenBridgeWizard: () => {},
    })
  );
  assert.match(chartHtml, /Switch Chart Symbol/);
  assert.match(chartHtml, /GBPUSD/);
  assert.doesNotMatch(chartHtml, /Duplicate entry/);
  assert.doesNotMatch(chartHtml, /EURUSD/);

  const watchlistHtml = renderToStaticMarkup(
    React.createElement(SymbolSearchModal, {
      isOpen: true,
      mode: 'watchlist',
      symbols: SAMPLE_SYMBOLS,
      watchlistSymbols: ['EURUSD'],
      onClose: () => {},
      onOpenBridgeWizard: () => {},
    })
  );
  assert.match(watchlistHtml, /Add to Watchlist/);
  assert.match(watchlistHtml, /In Watchlist/);

  const noMatchHtml = renderToStaticMarkup(
    React.createElement(SymbolSearchModal, {
      isOpen: true,
      mode: 'chart',
      initialQuery: 'NONEXISTENT',
      symbols: SAMPLE_SYMBOLS,
      onClose: () => {},
      onOpenBridgeWizard: () => {},
    })
  );
  assert.match(noMatchHtml, /No Matching Symbols/);
  assert.doesNotMatch(noMatchHtml, /No Market Data Source Connected/);

  const disconnectedHtml = renderToStaticMarkup(
    React.createElement(SymbolSearchModal, {
      isOpen: true,
      mode: 'chart',
      symbols: [],
      catalogError: 'MT5 terminal is not connected.',
      onClose: () => {},
      onOpenBridgeWizard: () => {},
    })
  );
  assert.match(disconnectedHtml, /No Market Data Source Connected/);
  assert.match(disconnectedHtml, /MT5 terminal is not connected\./);
});

test('isTimeframeSwitchStale supports allowSymbolChange while still invalidating superseded rapid selections', () => {
  const slots: ChartSlotState[] = [
    { id: 'slot-1', symbol: 'EURUSD', timeframe: '5m', chartStyle: 'candles' },
  ];
  const snapshot = {
    seq: 2,
    epoch: 5,
    slotIndex: 0,
    symbol: 'GBPUSD',
    targetTimeframe: '5m',
    allowSymbolChange: true,
  };

  // Previous chart is still EURUSD while GBPUSD is loading -> NOT stale
  assert.equal(
    isTimeframeSwitchStale(snapshot, { mounted: true, seq: 2, epoch: 5, slots }),
    false
  );
  // Newer rapid selection increments seq -> stale
  assert.equal(
    isTimeframeSwitchStale(snapshot, { mounted: true, seq: 3, epoch: 5, slots }),
    true
  );
  // Manual action or cancellation increments epoch -> stale
  assert.equal(
    isTimeframeSwitchStale(snapshot, { mounted: true, seq: 2, epoch: 6, slots }),
    true
  );
});
