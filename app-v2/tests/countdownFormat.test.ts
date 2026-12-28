import assert from 'node:assert/strict';
import test from 'node:test';

import { formatBarCountdown } from '../src/features/charting-workspace/vela/countdownFormat.ts';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;

test('formatBarCountdown - handles invalid and non-positive values', () => {
  assert.equal(formatBarCountdown(0, MIN), '');
  assert.equal(formatBarCountdown(-5000, MIN), '');
  assert.equal(formatBarCountdown(Number.NaN, MIN), '');
  assert.equal(formatBarCountdown(Number.POSITIVE_INFINITY, MIN), '');
});

test('formatBarCountdown - formats minutes/seconds timeframes as MM:SS', () => {
  assert.equal(formatBarCountdown(58 * SEC, MIN), '00:58');
  assert.equal(formatBarCountdown(500, MIN), '00:01');
  assert.equal(formatBarCountdown(14 * MIN + 32 * SEC, 15 * MIN), '14:32');
  assert.equal(formatBarCountdown(4 * MIN + 5 * SEC, 5 * MIN), '04:05');
  assert.equal(formatBarCountdown(59 * MIN + 59 * SEC, 45 * MIN), '59:59');
});

test('formatBarCountdown - formats hours timeframes as HH:MM:SS', () => {
  assert.equal(formatBarCountdown(3 * HOUR + 42 * MIN + 51 * SEC, 4 * HOUR), '03:42:51');
  assert.equal(formatBarCountdown(45 * MIN + 12 * SEC, HOUR), '00:45:12');
  assert.equal(formatBarCountdown(11 * HOUR + 59 * MIN + 59 * SEC, 12 * HOUR), '11:59:59');
  assert.equal(formatBarCountdown(HOUR, HOUR), '01:00:00');
  assert.equal(formatBarCountdown(3_599_500, 45 * MIN), '01:00:00');
});

test('formatBarCountdown - formats daily timeframes with unit labels and hides leading zeros', () => {
  assert.equal(formatBarCountdown(DAY + 15 * HOUR + 42 * MIN, 2 * DAY), '1d 15h 42m');
  assert.equal(formatBarCountdown(2 * DAY + 4 * HOUR, 3 * DAY), '2d 4h');
  assert.equal(formatBarCountdown(DAY, DAY), '1d');
  assert.equal(formatBarCountdown(15 * HOUR + 42 * MIN + 51 * SEC, DAY), '15h 42m');
  assert.equal(formatBarCountdown(42 * MIN + 15 * SEC, DAY), '42:15');
  assert.equal(formatBarCountdown(9 * SEC, DAY), '00:09');
});

test('formatBarCountdown - formats weekly timeframes omitting leading 0w', () => {
  // Exact value from reported bug screenshot: 135:42:51 = 5d 15h 42m 51s
  const screenshotRemaining = 135 * HOUR + 42 * MIN + 51 * SEC;
  assert.equal(formatBarCountdown(screenshotRemaining, WEEK), '5d 15h');
  assert.equal(formatBarCountdown(WEEK + 2 * DAY + 5 * HOUR, 2 * WEEK), '1w 2d 5h');
  assert.equal(formatBarCountdown(WEEK, WEEK), '1w');
  assert.equal(formatBarCountdown(15 * HOUR + 20 * MIN, WEEK), '15h 20m');
  assert.equal(formatBarCountdown(3 * MIN + 4 * SEC, WEEK), '03:04');
});

test('formatBarCountdown - formats monthly timeframes with M/w/d hierarchy', () => {
  assert.equal(formatBarCountdown(MONTH + 2 * WEEK + 5 * DAY, 3 * MONTH), '1M 2w 5d');
  assert.equal(formatBarCountdown(MONTH + 5 * DAY, 3 * MONTH), '1M 5d');
  assert.equal(formatBarCountdown(MONTH, MONTH), '1M');
  assert.equal(formatBarCountdown(2 * WEEK + 3 * DAY + 4 * HOUR, MONTH), '2w 3d 4h');
  assert.equal(formatBarCountdown(5 * DAY + 15 * HOUR + 42 * MIN, MONTH), '5d 15h');
});

test('formatBarCountdown - falls back cleanly when remaining exceeds sub-day bar interval', () => {
  assert.equal(formatBarCountdown(135 * HOUR + 42 * MIN + 51 * SEC, HOUR), '5d 15h 42m');
  assert.equal(formatBarCountdown(135 * HOUR + 42 * MIN + 51 * SEC, 0), '5d 15h 42m');
  assert.equal(formatBarCountdown(2 * HOUR + 5 * MIN + 3 * SEC, 0), '02:05:03');
  assert.equal(formatBarCountdown(12 * MIN + 3 * SEC, 0), '12:03');
});
