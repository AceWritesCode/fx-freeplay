import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PersistentDataBridgeWorker } = require('../electron/persistentDataBridge.cjs');
const { runDataBridge, persistentDataBridge } = require('../electron/mt5DataHandler.cjs');

const BRIDGE_SCRIPT = path.resolve('app-v2/mt5-bridge/mt5_data_bridge.py');

test('Phase 8 Persistent Worker: sequential, concurrent, malformed, and crash/restart recovery', async () => {
  const worker = new PersistentDataBridgeWorker({
    resolvePython: async () => ({ cmd: 'python', prefixArgs: [] }),
    scriptPath: BRIDGE_SCRIPT,
  });

  // 1. Sequential & concurrent requests match _req_id accurately
  const [r1, r2, r3] = await Promise.all([
    worker.request({ cmd: 'resolve_timeframe', timeframe: '1m' }),
    worker.request({ cmd: 'resolve_timeframe', timeframe: '5m' }),
    worker.request({ cmd: 'resolve_timeframe', timeframe: '15m' }),
  ]);
  assert.equal(r1?.resolution?.canonical_id, '1m');
  assert.equal(r2?.resolution?.canonical_id, '5m');
  assert.equal(r3?.resolution?.canonical_id, '15m');

  // 2. Invalid/unknown command returns structured error without corrupting subsequent requests
  const badRes = await worker.request({ cmd: 'nonexistent_command_xyz' });
  assert.equal(badRes?.ok, false);

  const afterBad = await worker.request({ cmd: 'resolve_timeframe', timeframe: '1h' });
  assert.equal(afterBad?.resolution?.canonical_id, '1h');

  // 3. DatabaseError preserves structured error_code (MISSING_ENVIRONMENT_DB)
  const tmpEmpty = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-p8-empty-'));
  const missingDb = await worker.request({
    cmd: 'load_timeframe_dataset',
    symbol: 'EURUSD',
    timeframe: '1m',
    data_root: tmpEmpty,
  });
  assert.equal(missingDb?.ok, false);
  assert.equal(missingDb?.error_code, 'MISSING_ENVIRONMENT_DB');
  fs.rmSync(tmpEmpty, { recursive: true, force: true });

  // 4. Unexpected worker termination resolves pending/subsequent requests cleanly and restarts automatically
  worker.child?.kill();
  await new Promise((r) => setTimeout(r, 50));
  const restarted = await worker.request({ cmd: 'resolve_timeframe', timeframe: '4h' });
  assert.equal(restarted?.resolution?.canonical_id, '4h');

  await worker.stop();
  assert.equal(worker.child, null);
});

test('Phase 8 Persistent Worker: runDataBridge one-shot fallback works when persistent worker fails', async () => {
  const origRequest = persistentDataBridge.request.bind(persistentDataBridge);
  persistentDataBridge.request = async () => null; // Simulate persistent worker failure -> one-shot fallback
  try {
    const res = await runDataBridge({ cmd: 'resolve_timeframe', timeframe: '15m' });
    assert.equal(res?.ok, true);
    assert.equal(res?.resolution?.canonical_id, '15m');
  } finally {
    persistentDataBridge.request = origRequest;
    await persistentDataBridge.stop();
  }
});
