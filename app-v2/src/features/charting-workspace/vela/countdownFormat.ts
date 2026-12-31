const SEC = 1;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;

const HOUR_MS = HOUR * 1000;
const DAY_MS = DAY * 1000;
const WEEK_MS = WEEK * 1000;
const MONTH_MS = MONTH * 1000;

const pad2 = (value: number): string => String(value).padStart(2, '0');

function joinUnits(parts: Array<[number, string]>): string {
  return parts
    .filter(([value]) => value > 0)
    .map(([value, unit]) => `${value}${unit}`)
    .join(' ');
}

/**
 * Formats the remaining time until the current bar closes according to the
 * chart timeframe tier, hiding leading zero units on higher timeframes.
 *
 * - Minutes / seconds timeframes (< 1h): `MM:SS`
 * - Hours timeframes (1h to < 1d): `HH:MM:SS`
 * - Daily / Weekly / Monthly timeframes: unit-labeled (`1d 15h 42m`, `5d 15h`, `1M 2w 5d`)
 *   switching cleanly to `MM:SS` when less than 1 hour remains.
 */
export function formatBarCountdown(remainingMs: number, barIntervalMs = 0): string {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return '';
  }

  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const safeIntervalMs = Number.isFinite(barIntervalMs) && barIntervalMs > 0 ? barIntervalMs : 0;

  // Sub-hour tier (seconds / minutes timeframes)
  if (safeIntervalMs > 0 && safeIntervalMs < HOUR_MS && totalSec < HOUR) {
    const minutes = Math.floor(totalSec / MIN);
    const seconds = totalSec % MIN;
    return `${pad2(minutes)}:${pad2(seconds)}`;
  }

  // Hours tier (1h .. < 1d)
  if (safeIntervalMs > 0 && safeIntervalMs < DAY_MS && totalSec < DAY) {
    const hours = Math.floor(totalSec / HOUR);
    const minutes = Math.floor((totalSec % HOUR) / MIN);
    const seconds = totalSec % MIN;
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  }

  // When no bar interval is supplied, keep MM:SS / HH:MM:SS for sub-day durations.
  if (safeIntervalMs === 0 && totalSec < HOUR) {
    const minutes = Math.floor(totalSec / MIN);
    const seconds = totalSec % MIN;
    return `${pad2(minutes)}:${pad2(seconds)}`;
  }
  if (safeIntervalMs === 0 && totalSec < DAY) {
    const hours = Math.floor(totalSec / HOUR);
    const minutes = Math.floor((totalSec % HOUR) / MIN);
    const seconds = totalSec % MIN;
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  }

  // Higher timeframes with < 1 hour left: show MM:SS for precision approaching bar close.
  if (totalSec < HOUR) {
    const minutes = Math.floor(totalSec / MIN);
    const seconds = totalSec % MIN;
    return `${pad2(minutes)}:${pad2(seconds)}`;
  }

  const months = Math.floor(totalSec / MONTH);
  const remAfterMonth = totalSec % MONTH;
  const weeks = Math.floor(remAfterMonth / WEEK);
  const remAfterWeek = remAfterMonth % WEEK;
  const days = Math.floor(remAfterWeek / DAY);
  const remAfterDay = remAfterWeek % DAY;
  const hours = Math.floor(remAfterDay / HOUR);
  const minutes = Math.floor((remAfterDay % HOUR) / MIN);

  if (totalSec >= MONTH) {
    return joinUnits([
      [months, 'M'],
      [weeks, 'w'],
      [days, 'd'],
    ]);
  }

  if (totalSec >= WEEK) {
    return joinUnits([
      [weeks, 'w'],
      [days, 'd'],
      [hours, 'h'],
    ]);
  }

  if (totalSec >= DAY) {
    // On weekly/monthly timeframes, keep compact `d h` precision; on daily multi-day bars show `d h m`.
    if (safeIntervalMs >= WEEK_MS || safeIntervalMs >= MONTH_MS) {
      return joinUnits([
        [days, 'd'],
        [hours, 'h'],
      ]);
    }
    return joinUnits([
      [days, 'd'],
      [hours, 'h'],
      [minutes, 'm'],
    ]);
  }

  return joinUnits([
    [hours, 'h'],
    [minutes, 'm'],
  ]);
}
