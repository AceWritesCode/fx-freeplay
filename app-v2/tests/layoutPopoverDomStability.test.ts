import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const POPOVER_PATH = path.resolve(
  process.cwd(),
  'app-v2/src/features/charting-workspace/menus/LayoutPopover.tsx'
);

test('LayoutPopover stabilizes SVG DOM nodes and makes decorative SVG wrappers pointer-events-none', () => {
  const src = fs.readFileSync(POPOVER_PATH, 'utf8');

  // 1. LayoutIcon must be memoized and memoize its __html object so parent re-renders never recreate <svg>/<path> nodes
  assert.match(src, /LayoutIcon[\s\S]*React\.memo/);
  assert.match(src, /useMemo\(\(\) => \(\{ __html: svg \}\), \[svg\]\)/);

  // 2. Decorative icon span, inner svg, and InfoIcon must have pointer-events-none so the <button> owns the entire hit area
  assert.match(src, /pointer-events-none/);
  assert.match(src, /\[&>svg\]:pointer-events-none/);

  // 3. LayoutPopover itself must be wrapped in React.memo
  assert.match(src, /export const LayoutPopover[\s\S]*React\.memo/);
});
