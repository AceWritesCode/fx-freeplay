import assert from 'node:assert/strict';
import test from 'node:test';

import { createDrawing, drawingTypes } from '@luxalgo/vela';
import {
  DEFAULT_LINE_WIDTH,
  LINE_TEXT_ANCHOR_OFFSET,
  LINE_TEXT_GAP_PAD,
  LINE_TEXT_VERTICAL_GAP,
  computeLineLabelGeometry,
  extendLineEndpoints,
  hitTestLineLabel,
  installVelaLineEnhancements,
  lineFontSize,
  shouldShowLinePlaceholder,
  splitLineAroundGap,
} from '../src/features/charting-workspace/tools/line/velaLineEnhancer.ts';

test('velaLineEnhancer - vertical offsets place above, on, and below tightly', () => {
  const pts: Array<[number, number]> = [[100, 200], [300, 200]];

  const above = computeLineLabelGeometry({
    type: 'trendline',
    pts,
    width: 800,
    height: 600,
    place: 'middle',
    side: 'above',
    fontSize: 14,
    lineCount: 1,
    lineWidth: 2,
    textWidth: 60,
  });
  assert.ok(above);
  // halfLw (1) + gap (3) + fontSize/2 (7) = 11px above line center
  assert.equal(above.firstLineY, -(1 + LINE_TEXT_VERTICAL_GAP + 7));
  assert.equal(above.align, 'center');
  assert.equal(above.anchorX, 200);
  assert.equal(above.anchorY, 200);
  assert.equal(above.gapStartDist, 0);
  assert.equal(above.gapEndDist, 0);

  const on = computeLineLabelGeometry({
    type: 'trendline',
    pts,
    width: 800,
    height: 600,
    place: 'middle',
    side: 'on',
    fontSize: 14,
    lineCount: 1,
    lineWidth: 2,
    textWidth: 60,
  });
  assert.ok(on);
  assert.equal(on.firstLineY, 0);
  assert.equal(on.gapStartDist, 100 - 30 - LINE_TEXT_GAP_PAD);
  assert.equal(on.gapEndDist, 100 + 30 + LINE_TEXT_GAP_PAD);

  const below = computeLineLabelGeometry({
    type: 'trendline',
    pts,
    width: 800,
    height: 600,
    place: 'middle',
    side: 'below',
    fontSize: 14,
    lineCount: 1,
    lineWidth: 2,
    textWidth: 60,
  });
  assert.ok(below);
  assert.equal(below.firstLineY, 1 + LINE_TEXT_VERTICAL_GAP + 7);
});

test('velaLineEnhancer - splits line cleanly around centered, start, and end text gaps', () => {
  const pts: Array<[number, number]> = [[100, 200], [300, 200]];

  const mid = computeLineLabelGeometry({
    type: 'trendline',
    pts,
    width: 800,
    height: 600,
    place: 'middle',
    side: 'on',
    fontSize: 14,
    lineCount: 1,
    textWidth: 40,
  })!;
  const midSegs = splitLineAroundGap(mid.renderedLine, mid.gapStartDist, mid.gapEndDist);
  assert.equal(midSegs.length, 2);
  assert.equal(midSegs[0].x1, 100);
  assert.equal(midSegs[0].x2, 177);
  assert.equal(midSegs[1].x1, 223);
  assert.equal(midSegs[1].x2, 300);

  const start = computeLineLabelGeometry({
    type: 'trendline',
    pts,
    width: 800,
    height: 600,
    place: 'start',
    side: 'on',
    fontSize: 14,
    lineCount: 1,
    textWidth: 40,
  })!;
  assert.equal(start.anchorX, 100 + LINE_TEXT_ANCHOR_OFFSET);
  assert.equal(start.align, 'left');
  const startSegs = splitLineAroundGap(start.renderedLine, start.gapStartDist, start.gapEndDist);
  assert.equal(startSegs.length, 2);
  assert.equal(startSegs[0].x2, 100 + LINE_TEXT_ANCHOR_OFFSET - LINE_TEXT_GAP_PAD);
  assert.equal(startSegs[1].x1, 100 + LINE_TEXT_ANCHOR_OFFSET + 40 + LINE_TEXT_GAP_PAD);

  const end = computeLineLabelGeometry({
    type: 'trendline',
    pts,
    width: 800,
    height: 600,
    place: 'end',
    side: 'on',
    fontSize: 14,
    lineCount: 1,
    textWidth: 40,
  })!;
  assert.equal(end.anchorX, 300 - LINE_TEXT_ANCHOR_OFFSET);
  assert.equal(end.align, 'right');
});

test('velaLineEnhancer - preserves extended tails when splitting extended trendline', () => {
  const pts: Array<[number, number]> = [[200, 150], [400, 150]];
  const geom = computeLineLabelGeometry({
    type: 'trendline',
    pts,
    extend: 'both',
    width: 800,
    height: 600,
    place: 'middle',
    side: 'on',
    fontSize: 14,
    lineCount: 1,
    textWidth: 40,
  })!;
  assert.equal(geom.renderedLine.x1, 0);
  assert.equal(geom.renderedLine.x2, 800);
  const segs = splitLineAroundGap(geom.renderedLine, geom.gapStartDist, geom.gapEndDist);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].x1, 0);
  assert.equal(segs[0].x2, 277);
  assert.equal(segs[1].x1, 323);
  assert.equal(segs[1].x2, 800);
});

test('velaLineEnhancer - supports reversed anchor order and upright angles', () => {
  const geom = computeLineLabelGeometry({
    type: 'trendline',
    pts: [[400, 100], [200, 300]],
    width: 800,
    height: 600,
    place: 'start',
    side: 'above',
    fontSize: 14,
    lineCount: 1,
    textWidth: 50,
  })!;
  assert.ok(geom.angle >= -Math.PI / 2 && geom.angle <= Math.PI / 2);
  assert.equal(geom.align, 'left');
  assert.ok(geom.anchorX < 300); // anchored near left endpoint (200, 300), not (400, 100)
});

test('velaLineEnhancer - supports hline and hray placement controls', () => {
  const hlineStart = computeLineLabelGeometry({
    type: 'hline',
    pts: [[250, 120]],
    width: 800,
    height: 600,
    side: 'on',
    fontSize: 14,
    lineCount: 1,
    textWidth: 50,
  })!;
  assert.equal(hlineStart.anchorX, LINE_TEXT_ANCHOR_OFFSET);
  assert.equal(hlineStart.align, 'left');
  assert.equal(hlineStart.renderedLine.x1, 0);
  assert.equal(hlineStart.renderedLine.x2, 800);

  const hrayEnd = computeLineLabelGeometry({
    type: 'hray',
    pts: [[200, 120]],
    width: 800,
    height: 600,
    place: 'end',
    side: 'above',
    fontSize: 14,
    lineCount: 1,
    textWidth: 50,
  })!;
  assert.equal(hrayEnd.anchorX, 800 - LINE_TEXT_ANCHOR_OFFSET);
  assert.equal(hrayEnd.align, 'right');
  assert.equal(hrayEnd.renderedLine.x1, 200);
});

test('velaLineEnhancer - extendLineEndpoints and lineFontSize match Vela conventions', () => {
  assert.equal(lineFontSize('tiny'), 10);
  assert.equal(lineFontSize('small'), 12);
  assert.equal(lineFontSize('normal'), 14);
  assert.equal(lineFontSize('large'), 18);
  assert.equal(lineFontSize('huge'), 28);

  const ext = extendLineEndpoints(100, 100, 200, 200, 'right', 500, 400);
  assert.deepEqual(ext, { x1: 100, y1: 100, x2: 500, y2: 500 });
});

test('velaLineEnhancer - shouldShowLinePlaceholder only triggers when line is both selected and hovered', () => {
  const emptyLine = { id: 'l1', type: 'trendline', text: { value: '' } };
  // Neither selected nor hovered
  assert.equal(shouldShowLinePlaceholder(emptyLine, {}), false);
  // Hovered only (inactive line) -> anchors only, NO + Add text
  assert.equal(shouldShowLinePlaceholder(emptyLine, { hovered: 'l1' }), false);
  // Selected only (active, not hovered) -> toolbar + anchors, NO + Add text
  assert.equal(shouldShowLinePlaceholder(emptyLine, { selected: new Set(['l1']) }), false);
  // Selected AND hovered -> show + Add text
  assert.equal(shouldShowLinePlaceholder(emptyLine, { selected: new Set(['l1']), hovered: 'l1' }), true);
  // Muted while editing inline -> hide canvas placeholder
  assert.equal(
    shouldShowLinePlaceholder(emptyLine, { selected: new Set(['l1']), hovered: 'l1', mutedLabel: 'l1' }),
    false
  );

  const filledLine = { id: 'l2', type: 'trendline', text: { value: 'Support' } };
  assert.equal(shouldShowLinePlaceholder(filledLine, { selected: new Set(['l2']), hovered: 'l2' }), false);

  const box = { id: 'b1', type: 'box', text: { value: '' } };
  assert.equal(shouldShowLinePlaceholder(box, { selected: new Set(['b1']), hovered: 'b1' }), false);
});

test('velaLineEnhancer - hitTestLineLabel handles aligned and rotated placeholder boxes', () => {
  const geom = computeLineLabelGeometry({
    type: 'trendline',
    pts: [[100, 200], [300, 200]],
    width: 800,
    height: 600,
    place: 'end',
    side: 'on',
    fontSize: 14,
    lineCount: 1,
    textWidth: 60,
  })!;
  // anchorX = 292.5, align = 'right' -> box spans [232.5, 292.5] horizontally, [193, 207] vertically
  assert.equal(hitTestLineLabel(260, 200, geom, 60, 1, 14), true);
  assert.equal(hitTestLineLabel(200, 200, geom, 60, 1, 14), false);
  assert.equal(hitTestLineLabel(260, 220, geom, 60, 1, 14), false);

  // Diagonal line centered label
  const diag = computeLineLabelGeometry({
    type: 'trendline',
    pts: [[100, 100], [300, 300]],
    width: 800,
    height: 600,
    place: 'middle',
    side: 'above',
    fontSize: 14,
    lineCount: 1,
    textWidth: 60,
  })!;
  const nx = Math.sin(diag.angle);
  const ny = -Math.cos(diag.angle);
  const labelCenterX = diag.anchorX - nx * diag.firstLineY;
  const labelCenterY = diag.anchorY - ny * diag.firstLineY;
  assert.equal(hitTestLineLabel(labelCenterX, labelCenterY, diag, 60, 1, 14), true);
  assert.equal(hitTestLineLabel(100, 300, diag, 60, 1, 14), false);
});

test('velaLineEnhancer - installVelaLineEnhancements sets default lineWidth to 1px for all line tools', () => {
  installVelaLineEnhancements();
  const lineMetas = drawingTypes().filter((m) => m.group === 'lines' || m.type === 'arrow');
  assert.ok(lineMetas.length >= 10);
  for (const meta of lineMetas) {
    assert.equal(meta.defaultStyle?.lineWidth, DEFAULT_LINE_WIDTH, `Expected 1px default for ${meta.type}`);
    const instance = createDrawing(meta.type, { paneId: 'price' });
    assert.equal(instance?.style?.lineWidth, 1, `Expected created ${meta.type} to have lineWidth 1`);
  }
});
