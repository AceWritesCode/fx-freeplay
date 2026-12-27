import { test } from 'node:test';
import assert from 'node:assert/strict';
import { V2_STORES, V2_UI_DB_VERSION, V2_MIGRATIONS } from '../src/persistence/schema.ts';
import {
  IndexedDBPineScriptsRepository,
  createPineScriptId,
} from '../src/persistence/pineScriptsRepository.ts';
import { ChartIndicatorsRepository } from '../src/persistence/chartIndicatorsRepository.ts';
import { PINE_EXAMPLE_SCRIPTS } from '../src/features/pine-script/pineExamples.ts';
import { createPineEngine, terminatePineEngine } from '../src/features/pine-script/pineEngineFactory.ts';

test('Pine persistence schema - v4 adds pine_scripts and chart_indicators stores', () => {
  assert.ok(V2_UI_DB_VERSION >= 4);
  assert.equal(V2_STORES.PINE_SCRIPTS, 'pine_scripts');
  assert.equal(V2_STORES.CHART_INDICATORS, 'chart_indicators');
  assert.ok(V2_MIGRATIONS.some((m) => m.version === 4));
});

test('PineScriptsRepository - CRUD, favorite toggle, and sorting in memory', async () => {
  const repo = new IndexedDBPineScriptsRepository();
  const s1 = await repo.saveScript({
    id: createPineScriptId(),
    name: 'Alpha EMA',
    source: '//@version=6\nindicator("Alpha")',
    pineVersion: 6,
    kind: 'indicator',
    overlay: true,
    createdAt: 1,
    updatedAt: 1,
  });
  const s2 = await repo.saveScript({
    id: createPineScriptId(),
    name: 'Beta Strat',
    source: '//@version=6\nstrategy("Beta")',
    pineVersion: 6,
    kind: 'strategy',
    overlay: true,
    createdAt: 2,
    updatedAt: 2,
  });

  await repo.toggleFavorite(s1.id);
  const list = await repo.listScripts();
  assert.equal(list.length, 2);
  assert.equal(list[0].id, s1.id, 'Favorited script should sort first');

  await repo.deleteScript(s2.id);
  assert.equal((await repo.listScripts()).length, 1);
  assert.equal(await repo.getScript(s2.id), null);
});

test('ChartIndicatorsRepository - persists and removes per-chart indicator snapshots', async () => {
  const repo = new ChartIndicatorsRepository();
  await repo.saveChartIndicatorsImmediate('cell:c1', [
    {
      instanceId: 'ind_1',
      title: 'EMA Ribbon',
      scriptId: 'pine_abc',
      inputs: { lenFast: 9 },
      props: {},
      visible: true,
      paneId: 'price',
      order: 0,
    },
  ]);

  const loaded = await repo.getChartIndicators('cell:c1');
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].inputs.lenFast, 9);

  await repo.deleteChartIndicators('cell:c1');
  assert.deepEqual(await repo.getChartIndicators('cell:c1'), []);
});

test('Pine example scripts - all starter v6 scripts compile cleanly', async () => {
  const engine = createPineEngine({ inProcess: true });
  try {
    for (const ex of PINE_EXAMPLE_SCRIPTS) {
      const prepared = await engine.prepare(ex.source, ex.id);
      assert.ok(prepared.meta?.title, `Expected title for example ${ex.id}`);
    }
  } finally {
    terminatePineEngine(engine);
  }
});
