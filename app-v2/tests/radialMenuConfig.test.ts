import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampRadialCenter,
  computeChildArcSlices,
  computeRing1Slices,
  describeAnnularWedge,
  isAngleInArc,
  pointerToPolar,
} from '../src/features/charting-workspace/quick-menu/radialMenuConfig.ts';

test('computeRing1Slices distributes full 360° circle centered at 12 o clock', () => {
  const slices = computeRing1Slices(4);
  assert.equal(slices.length, 4);
  assert.equal(slices[0].midDeg, 0);
  assert.equal(slices[1].midDeg, 90);
  assert.equal(slices[2].midDeg, 180);
  assert.equal(slices[3].midDeg, 270);
  assert.equal(isAngleInArc(0, slices[0].startDeg, slices[0].endDeg), true);
  assert.equal(isAngleInArc(350, slices[0].startDeg, slices[0].endDeg), true);
  assert.equal(isAngleInArc(90, slices[0].startDeg, slices[0].endDeg), false);
});

test('computeChildArcSlices fans centered around parent angle and caps total span', () => {
  const few = computeChildArcSlices(3, 90, 26, 210);
  assert.equal(few.length, 3);
  assert.equal(few[1].midDeg, 90);
  assert.equal(few[2].endDeg - few[0].startDeg, 78);

  const many = computeChildArcSlices(12, 180, 26, 210);
  assert.equal(many.length, 12);
  assert.ok(Math.abs(many[11].endDeg - many[0].startDeg - 210) < 0.001);
});

test('pointerToPolar maps cardinal directions clockwise from 12 o clock', () => {
  assert.equal(Math.round(pointerToPolar(100, 50, 100, 100).angleDeg), 0);
  assert.equal(Math.round(pointerToPolar(150, 100, 100, 100).angleDeg), 90);
  assert.equal(Math.round(pointerToPolar(100, 150, 100, 100).angleDeg), 180);
  assert.equal(Math.round(pointerToPolar(50, 100, 100, 100).angleDeg), 270);
});

test('clampRadialCenter keeps full ring inside viewport bounds', () => {
  const topLeft = clampRadialCenter(10, 10, 200, 1280, 720);
  assert.ok(topLeft.x >= 212);
  assert.ok(topLeft.y >= 240);

  const bottomRight = clampRadialCenter(1275, 715, 200, 1280, 720);
  assert.ok(bottomRight.x <= 1280 - 212);
  assert.ok(bottomRight.y <= 720 - 212);
});

test('describeAnnularWedge generates valid closed SVG path', () => {
  const d = describeAnnularWedge(100, 100, 40, 80, -30, 30);
  assert.ok(d.startsWith('M '));
  assert.ok(d.endsWith('Z'));
  assert.equal((d.match(/A /g) || []).length, 2);
});
