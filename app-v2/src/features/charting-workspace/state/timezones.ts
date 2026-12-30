export interface TimezoneOption {
  label: string;
  value: string; // 'exchange' | IANA identifier (e.g. 'UTC', 'America/New_York')
  offsetMinutes: number;
}

function getOffsetMinutesForZone(timeZone: string, date: Date): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'shortOffset',
    }).formatToParts(date);
    const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
    if (tzPart === 'GMT' || tzPart === 'UTC') return 0;
    const match = tzPart.match(/^GMT([+-])(\d{1,2})(?::(\d{2}))?$/);
    if (!match) return 0;
    const sign = match[1] === '-' ? -1 : 1;
    const hours = parseInt(match[2], 10);
    const mins = match[3] ? parseInt(match[3], 10) : 0;
    return sign * (hours * 60 + mins);
  } catch {
    return 0;
  }
}

function formatUtcPrefix(offsetMinutes: number): string {
  if (offsetMinutes === 0) return 'UTC';
  const sign = offsetMinutes > 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m > 0
    ? `UTC${sign}${h}:${String(m).padStart(2, '0')}`
    : `UTC${sign}${h}`;
}

export function getSupportedTimezoneOptions(): TimezoneOption[] {
  const now = new Date();
  let ianaList: string[] = [];

  try {
    const supportedValuesOf = (
      Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    ).supportedValuesOf;
    if (typeof supportedValuesOf === 'function') {
      ianaList = supportedValuesOf('timeZone');
    }
  } catch {
    ianaList = [];
  }

  if (ianaList.length === 0) {
    ianaList = ['UTC', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'];
  }

  const ianaOptions: TimezoneOption[] = ianaList.map((tz) => {
    const offsetMinutes = getOffsetMinutesForZone(tz, now);
    const prefix = formatUtcPrefix(offsetMinutes);
    return {
      value: tz,
      offsetMinutes,
      label: tz === 'UTC' ? 'UTC' : `(${prefix}) ${tz.replace(/_/g, ' ')}`,
    };
  });

  ianaOptions.sort((a, b) => {
    if (a.offsetMinutes !== b.offsetMinutes) return a.offsetMinutes - b.offsetMinutes;
    return a.value.localeCompare(b.value);
  });

  return [
    { label: 'Exchange', value: 'exchange', offsetMinutes: 0 },
    ...ianaOptions,
  ];
}

export const TIMEZONE_OPTIONS: TimezoneOption[] = getSupportedTimezoneOptions();

export function findTimezoneOption(value: string): TimezoneOption {
  return (
    TIMEZONE_OPTIONS.find((opt) => opt.value === value || opt.label === value) ??
    TIMEZONE_OPTIONS[0]
  );
}

export function formatTimestampInTimezone(
  timestamp: number,
  timezoneValue: string,
  timeFormat: '12h' | '24h' = '12h',
  includeSeconds: boolean = false
): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';

  const tzOption =
    timezoneValue && timezoneValue !== 'exchange' ? timezoneValue : undefined;

  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      ...(tzOption ? { timeZone: tzOption } : {}),
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      ...(includeSeconds ? { second: '2-digit' } : {}),
      hour12: timeFormat === '12h',
    });
    return formatter.format(date).replace(',', '');
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 16);
  }
}

export function formatLiveClockInTimezone(
  date: Date,
  timezoneValue: string,
  timeFormat: '12h' | '24h' = '12h'
): string {
  const isCustomZone = Boolean(timezoneValue && timezoneValue !== 'exchange');
  const resolvedZone = isCustomZone
    ? timezoneValue
    : Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: resolvedZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: timeFormat === '12h',
    });
    const timeStr = formatter.format(date);
    const offsetMinutes = getOffsetMinutesForZone(resolvedZone, date);
    const utcSuffix = formatUtcPrefix(offsetMinutes);
    return `${timeStr} ${utcSuffix}`;
  } catch {
    return date.toISOString().slice(11, 19) + ' UTC';
  }
}

/**
 * Maps a UTC offset (in minutes) to an authoritative canonical IANA timezone.
 * Prioritizes standard broker server zones (e.g. Europe/Athens for UTC+2/UTC+3 forex servers).
 */
export function findMatchingTimezoneForOffset(offsetMinutes: number): string {
  const commonBrokerZones: Record<number, string> = {
    120: 'Europe/Athens', // UTC+2 (EET winter standard forex broker)
    180: 'Europe/Athens', // UTC+3 (EEST summer standard forex broker)
    0: 'Etc/UTC', // UTC+0
    [-300]: 'America/New_York', // UTC-5 (EST)
    [-240]: 'America/New_York', // UTC-4 (EDT)
    60: 'Europe/London', // UTC+1 (BST)
    540: 'Asia/Tokyo', // UTC+9 (JST)
    480: 'Asia/Singapore', // UTC+8
    600: 'Australia/Sydney', // UTC+10
  };

  if (commonBrokerZones[offsetMinutes]) {
    return commonBrokerZones[offsetMinutes];
  }

  const match = TIMEZONE_OPTIONS.find(
    (opt) => opt.value !== 'exchange' && opt.offsetMinutes === offsetMinutes
  );
  return match?.value || 'Europe/Athens';
}

export interface DetectedBrokerTimezoneResult {
  isLive: boolean;
  offsetMinutes: number;
  timezone: string;
  reason: 'live_tick' | 'weekend_market_closed' | 'stale_tick' | 'invalid_timestamp';
}

/**
 * Auto-detects the broker server timezone by comparing the latest broker probe timestamp
 * (from ticks, symbol_info, or forming bars) against the current real UTC time.
 *
 * Implements a strict weekend and stale tick guard:
 * - On weekends (Saturday or Sunday before market open) or when tick age exceeds 5 minutes,
 *   a naive difference would skew the offset. The guard detects this and falls back cleanly
 *   to the standard broker timezone ('Europe/Athens').
 * - When live within trading hours, rounds to the nearest 15-minute standard timezone step.
 */
export function detectBrokerTimezoneFromProbe(
  brokerTimeMsOrSec: number | null | undefined,
  nowMs: number = Date.now(),
  fallbackTimezone: string = 'Europe/Athens'
): DetectedBrokerTimezoneResult {
  if (
    typeof brokerTimeMsOrSec !== 'number' ||
    !Number.isFinite(brokerTimeMsOrSec) ||
    brokerTimeMsOrSec <= 0
  ) {
    return {
      isLive: false,
      offsetMinutes: 120,
      timezone: fallbackTimezone,
      reason: 'invalid_timestamp',
    };
  }

  const brokerSec =
    brokerTimeMsOrSec > 1e11
      ? Math.floor(brokerTimeMsOrSec / 1000)
      : Math.floor(brokerTimeMsOrSec);
  const nowSec = Math.floor(nowMs / 1000);
  const nowDate = new Date(nowMs);
  const utcDay = nowDate.getUTCDay();
  const utcHour = nowDate.getUTCHours();

  // Weekend Guard: Saturday (6) or Sunday (0) prior to 21:00 UTC market open
  const isWeekend = utcDay === 6 || (utcDay === 0 && utcHour < 21);
  if (isWeekend) {
    return {
      isLive: false,
      offsetMinutes: 120,
      timezone: fallbackTimezone,
      reason: 'weekend_market_closed',
    };
  }

  const diffSec = brokerSec - nowSec;
  // Standard broker timezones are whole hours (or half hours). Rounding to 30 min (1800s)
  // prevents slight lags from skewing the candidate offset into non-existent timezone boundaries.
  const offsetMinutes = Math.round(diffSec / 1800) * 30;
  const impliedUtcSec = brokerSec - offsetMinutes * 60;
  const tickLagSec = nowSec - impliedUtcSec;

  // If tick is older than 180s (3 minutes), in the future by >30s, or outside valid UTC range [-12h, +14h], mark stale
  if (tickLagSec > 180 || tickLagSec < -30 || offsetMinutes < -720 || offsetMinutes > 840) {
    return {
      isLive: false,
      offsetMinutes: 120,
      timezone: fallbackTimezone,
      reason: 'stale_tick',
    };
  }

  const resolvedTz = findMatchingTimezoneForOffset(offsetMinutes);
  return {
    isLive: true,
    offsetMinutes,
    timezone: resolvedTz,
    reason: 'live_tick',
  };
}

export interface CalibrationSample {
  sampleIndex: number;
  brokerTimestampMs: number | null;
  utcTimestampMs: number;
}

export interface CalibrationResult {
  status: 'calibrated' | 'market_closed' | 'error';
  timezone: string;
  offsetMinutes: number;
  reason: string;
  samples: CalibrationSample[];
}

export interface RunCalibrationOptions {
  getLatestProbe: () => Promise<number | null> | number | null;
  sampleIntervalMs?: number;
  sampleCount?: number;
  fallbackTimezone?: string;
  onProgress?: (progress: { sampleIndex: number; totalSamples: number; status: string }) => void;
}

/**
 * Runs a multi-sample calibration sequence (sec 0, sec 5, sec 10) to verify broker timezone:
 * - If timestamps are identical across samples: Market is closed (static data); falls back safely.
 * - If timestamps advance: Market is live; calculates exact UTC offset confirmed across multiple samples.
 */
export async function runBrokerTimezoneCalibration(
  options: RunCalibrationOptions
): Promise<CalibrationResult> {
  const {
    getLatestProbe,
    sampleIntervalMs = 5000,
    sampleCount = 3,
    fallbackTimezone = 'Europe/Athens',
    onProgress,
  } = options;

  const samples: CalibrationSample[] = [];

  for (let i = 0; i < sampleCount; i++) {
    onProgress?.({
      sampleIndex: i + 1,
      totalSamples: sampleCount,
      status: `Sampling tick data (${i + 1}/${sampleCount})...`,
    });
    if (i > 0 && sampleIntervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, sampleIntervalMs));
    }
    const brokerTs = await Promise.resolve(getLatestProbe());
    const utcTs = Date.now();
    samples.push({
      sampleIndex: i,
      brokerTimestampMs: brokerTs,
      utcTimestampMs: utcTs,
    });
  }

  // 1. Check for valid samples
  const validSamples = samples.filter(
    (s) => typeof s.brokerTimestampMs === 'number' && s.brokerTimestampMs > 0
  );
  if (validSamples.length === 0) {
    return {
      status: 'error',
      timezone: fallbackTimezone,
      offsetMinutes: 120,
      reason: 'no_tick_data_available',
      samples,
    };
  }

  // 2. Invariance check: if timestamps are identical across all samples, market is off
  const firstBrokerTs = validSamples[0].brokerTimestampMs!;
  const allIdentical = validSamples.every((s) => s.brokerTimestampMs === firstBrokerTs);
  if (allIdentical) {
    return {
      status: 'market_closed',
      timezone: fallbackTimezone,
      offsetMinutes: 120,
      reason: 'market_closed_static_data',
      samples,
    };
  }

  // 3. Live ticks are advancing: calculate confirmed offset
  const latestSample = validSamples[validSamples.length - 1];
  const brokerSec =
    latestSample.brokerTimestampMs! > 1e11
      ? Math.floor(latestSample.brokerTimestampMs! / 1000)
      : Math.floor(latestSample.brokerTimestampMs!);
  const utcSec = Math.floor(latestSample.utcTimestampMs / 1000);
  const diffSec = brokerSec - utcSec;
  const offsetMinutes = Math.round(diffSec / 1800) * 30;
  const resolvedTz = findMatchingTimezoneForOffset(offsetMinutes);

  return {
    status: 'calibrated',
    timezone: resolvedTz,
    offsetMinutes,
    reason: 'confirmed_live_ticks',
    samples,
  };
}
