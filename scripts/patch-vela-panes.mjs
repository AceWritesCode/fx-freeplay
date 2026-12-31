import fs from 'node:fs';
import path from 'node:path';

const velaDistDir = path.resolve(process.cwd(), 'node_modules', '@luxalgo', 'vela', 'dist');
if (!fs.existsSync(velaDistDir)) {
  console.log('[patch-vela-panes] @luxalgo/vela dist not found, skipping.');
  process.exit(0);
}

const files = fs.readdirSync(velaDistDir).filter((f) => f.endsWith('.js') || f.endsWith('.mjs'));
let patchedCount = 0;

for (const file of files) {
  const fullPath = path.join(velaDistDir, file);
  const src = fs.readFileSync(fullPath, 'utf8');
  let next = src;

  // 1) Allow study pane Move Up button at index 1 (so it can swap above main price pane at index 0)
  next = next.replace(
    'this.button(ICONS.up, this.t(TEXT4.moveUp), p.index <= 1, () => this.deps.onMove(p.id, "up"), { role: "up" })',
    'this.button(ICONS.up, this.t(TEXT4.moveUp), p.index <= 0, () => this.deps.onMove(p.id, "up"), { role: "up" })'
  );

  // 2) Allow movePaneLocal to swap with index 0 (main price pane)
  next = next.replace(
    'const j = dir === "up" ? i - 1 : i + 1;\n    if (j < 1 || j >= ordered.length) return;',
    'const j = dir === "up" ? i - 1 : i + 1;\n    if (j < 0 || j >= ordered.length) return;'
  );

  if (next !== src) {
    fs.writeFileSync(fullPath, next, 'utf8');
    patchedCount += 1;
    console.log(`[patch-vela-panes] Patched ${file}`);
  }
}

if (patchedCount === 0) {
  console.log('[patch-vela-panes] Already patched or target patterns not present.');
}
