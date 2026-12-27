const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveUnpackedPath } = require('../electron/resolveUnpackedPath.cjs');

test('resolveUnpackedPath leaves dev paths unchanged', () => {
  const base = path.join('C:', 'repo', 'app-v2', 'electron');
  assert.equal(
    resolveUnpackedPath(base, '..', 'mt5-bridge', 'mt5_data_bridge.py'),
    path.join(base, '..', 'mt5-bridge', 'mt5_data_bridge.py')
  );
});

test('resolveUnpackedPath rewrites app.asar to app.asar.unpacked when unpacked file exists', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-asar-test-'));
  try {
    const asarElectronDir = path.join(tmpRoot, 'resources', 'app.asar', 'app-v2', 'electron');
    const unpackedScript = path.join(
      tmpRoot,
      'resources',
      'app.asar.unpacked',
      'app-v2',
      'mt5-bridge',
      'mt5_data_bridge.py'
    );
    fs.mkdirSync(path.dirname(unpackedScript), { recursive: true });
    fs.writeFileSync(unpackedScript, '# ok\n', 'utf8');

    assert.equal(
      resolveUnpackedPath(asarElectronDir, '..', 'mt5-bridge', 'mt5_data_bridge.py'),
      unpackedScript
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('resolveUnpackedPath falls back to original path when unpacked file does not exist', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fx-asar-miss-'));
  try {
    const asarElectronDir = path.join(tmpRoot, 'resources', 'app.asar', 'app-v2', 'electron');
    const expected = path.join(asarElectronDir, '..', 'mt5-bridge', 'missing.py');
    assert.equal(resolveUnpackedPath(asarElectronDir, '..', 'mt5-bridge', 'missing.py'), expected);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
