import spec from '../../shared/timeframes.spec.json' with { type: 'json' };

export type TimeframeKind = 'fixed' | 'calendar';
export type TimeframeUnit = 'm' | 'h' | 'D' | 'W' | 'M';
export type ResolutionMode =
  | 'mt5_native'
  | 'aggregate_local'
  | 'source_data_unavailable'
  | 'invalid';

export type TimeframeErrorCode =
  | 'INVALID_TIMEFRAME'
  | 'AMBIGUOUS_TIMEFRAME'
  | 'OUT_OF_RANGE_TIMEFRAME'
  | 'UNSUPPORTED_TIMEFRAME'
  | 'SOURCE_DATA_UNAVAILABLE';

export interface CanonicalTimeframeSpec {
  id: string;
  label: string;
  kind: TimeframeKind;
  unit: TimeframeUnit;
  value: number;
  duration_ms: number | null;
  mt5_native: boolean;
  mt5_constant: string | null;
  mt5_enum: number | null;
  chart_engine_supported: boolean;
  standard_selector?: boolean;
  aliases: string[];
}

export interface TimeframeResolution {
  valid: boolean;
  canonical_id: string | null;
  label: string | null;
  kind: TimeframeKind | null;
  unit: TimeframeUnit | null;
  value: number | null;
  duration_ms: number | null;
  mt5_native: boolean;
  mt5_constant: string | null;
  mt5_enum: number | null;
  is_custom: boolean;
  chart_engine_supported: boolean;
  selector_supported: boolean;
  resolution_mode: ResolutionMode;
  candidate_sources: string[];
  selected_source: string | null;
  error_code: TimeframeErrorCode | null;
  error_message: string | null;
}

const CANONICAL_SPECS = spec.canonical_timeframes as CanonicalTimeframeSpec[];
const SPEC_BY_ID = new Map<string, CanonicalTimeframeSpec>();
const ALIAS_TO_SPEC = new Map<string, CanonicalTimeframeSpec>();

for (const entry of CANONICAL_SPECS) {
  SPEC_BY_ID.set(entry.id, entry);
  ALIAS_TO_SPEC.set(entry.id, entry);
  for (const alias of entry.aliases) {
    ALIAS_TO_SPEC.set(alias, entry);
    ALIAS_TO_SPEC.set(alias.toLowerCase(), entry);
  }
}

const CUSTOM_PATTERN = /^(\d+)\s*([a-zA-Z]+)$/;
const PREFIX_PATTERN = /^([a-zA-Z]+?)(\d+)$/;

function invalidResult(
  code: TimeframeErrorCode,
  message: string
): TimeframeResolution {
  return {
    valid: false,
    canonical_id: null,
    label: null,
    kind: null,
    unit: null,
    value: null,
    duration_ms: null,
    mt5_native: false,
    mt5_constant: null,
    mt5_enum: null,
    is_custom: false,
    chart_engine_supported: false,
    selector_supported: false,
    resolution_mode: 'invalid',
    candidate_sources: [],
    selected_source: null,
    error_code: code,
    error_message: message,
  };
}

function getCandidateFixedSources(durationMs: number): string[] {
  const candidates: Array<{ id: string; durationMs: number }> = [];
  for (const entry of CANONICAL_SPECS) {
    if (
      entry.kind === 'fixed' &&
      entry.mt5_native &&
      entry.duration_ms !== null &&
      entry.duration_ms < durationMs &&
      durationMs % entry.duration_ms === 0
    ) {
      candidates.push({ id: entry.id, durationMs: entry.duration_ms });
    }
  }
  candidates.sort((a, b) => b.durationMs - a.durationMs);
  return candidates.map((c) => c.id);
}

function getCandidateCalendarSources(unit: 'D' | 'W'): string[] {
  const list = spec.custom_rules.calendar_candidate_sources[unit] ?? [];
  return [...list];
}

function selectBestSource(
  candidates: string[],
  availableSources?: readonly string[]
): string | null {
  if (!availableSources || availableSources.length === 0) return null;
  const availableSet = new Set(availableSources);
  for (const candidate of candidates) {
    if (availableSet.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

export const TimeframeService = {
  getAllNative(): readonly CanonicalTimeframeSpec[] {
    return CANONICAL_SPECS;
  },

  getStandardSelectorTimeframes(): readonly CanonicalTimeframeSpec[] {
    return CANONICAL_SPECS.filter((entry) => Boolean(entry.standard_selector));
  },

  isStandardSelectorSupported(rawInput: string | number | null | undefined): boolean {
    const res = this.resolve(rawInput);
    return Boolean(res.valid && res.selector_supported);
  },

  getById(canonicalId: string): CanonicalTimeframeSpec | undefined {
    return SPEC_BY_ID.get(canonicalId);
  },

  resolve(
    rawInput: string | number | null | undefined,
    availableSources?: readonly string[]
  ): TimeframeResolution {
    if (rawInput === null || rawInput === undefined) {
      return invalidResult('INVALID_TIMEFRAME', 'Timeframe cannot be empty.');
    }

    const trimmed = String(rawInput).trim();
    if (!trimmed) {
      return invalidResult('INVALID_TIMEFRAME', 'Timeframe cannot be empty.');
    }

    // Explicitly reject ambiguous uppercase '<digits>M' (e.g. '1M', '3M') before case-folding.
    if (/^\d+\s*M$/.test(trimmed)) {
      return invalidResult(
        'AMBIGUOUS_TIMEFRAME',
        `Ambiguous timeframe '${trimmed}': use '${trimmed.slice(0, -1).trim()}m' for minutes or 'M' for monthly.`
      );
    }

    // Check exact alias match first (case-sensitive, then case-insensitive).
    const directSpec = ALIAS_TO_SPEC.get(trimmed) ?? ALIAS_TO_SPEC.get(trimmed.toLowerCase());
    if (directSpec) {
      return {
        valid: true,
        canonical_id: directSpec.id,
        label: directSpec.label,
        kind: directSpec.kind,
        unit: directSpec.unit,
        value: directSpec.value,
        duration_ms: directSpec.duration_ms,
        mt5_native: directSpec.mt5_native,
        mt5_constant: directSpec.mt5_constant,
        mt5_enum: directSpec.mt5_enum,
        is_custom: false,
        chart_engine_supported: directSpec.chart_engine_supported,
        selector_supported: Boolean(directSpec.standard_selector),
        resolution_mode: 'mt5_native',
        candidate_sources: [],
        selected_source: null,
        error_code: null,
        error_message: null,
      };
    }

    // Normalize optional prefix aliases like 'h5' -> '5h', 'm45' -> '45m'
    let normalizedRaw = trimmed;
    const prefixMatch = PREFIX_PATTERN.exec(trimmed);
    if (prefixMatch) {
      const unitToken = prefixMatch[1].toLowerCase();
      const numToken = prefixMatch[2];
      if (unitToken === 'm' || unitToken === 'h' || unitToken === 'd' || unitToken === 'w') {
        normalizedRaw = `${numToken}${unitToken}`;
      }
    }

    const match = CUSTOM_PATTERN.exec(normalizedRaw);
    if (!match) {
      return invalidResult(
        'INVALID_TIMEFRAME',
        `Unrecognized timeframe '${trimmed}'.`
      );
    }

    const value = Number.parseInt(match[1], 10);
    const rawUnit = match[2].toLowerCase();

    if (!Number.isInteger(value) || value < spec.custom_rules.min_value) {
      return invalidResult(
        'INVALID_TIMEFRAME',
        `Timeframe interval must be >= ${spec.custom_rules.min_value}, received '${trimmed}'.`
      );
    }

    if (rawUnit === 'mo' || rawUnit === 'month' || rawUnit === 'months') {
      return invalidResult(
        'UNSUPPORTED_TIMEFRAME',
        `Multi-month timeframe '${trimmed}' is not supported by the chart engine.`
      );
    }

    let unit: TimeframeUnit;
    if (rawUnit === 'm' || rawUnit === 'min') {
      unit = 'm';
    } else if (rawUnit === 'h' || rawUnit === 'hr') {
      unit = 'h';
    } else if (rawUnit === 'd' || rawUnit === 'day') {
      unit = 'D';
    } else if (rawUnit === 'w' || rawUnit === 'wk') {
      unit = 'W';
    } else {
      return invalidResult(
        'INVALID_TIMEFRAME',
        `Unsupported timeframe unit in '${trimmed}'.`
      );
    }

    const maxVal = spec.custom_rules.max_values[unit];
    if (value > maxVal) {
      return invalidResult(
        'OUT_OF_RANGE_TIMEFRAME',
        `Timeframe '${trimmed}' exceeds maximum value (${maxVal}${unit}).`
      );
    }

    const canonicalId = `${value}${unit}`;
    const again = SPEC_BY_ID.get(canonicalId);
    if (again) {
      return {
        valid: true,
        canonical_id: again.id,
        label: again.label,
        kind: again.kind,
        unit: again.unit,
        value: again.value,
        duration_ms: again.duration_ms,
        mt5_native: again.mt5_native,
        mt5_constant: again.mt5_constant,
        mt5_enum: again.mt5_enum,
        is_custom: false,
        chart_engine_supported: again.chart_engine_supported,
        selector_supported: Boolean(again.standard_selector),
        resolution_mode: 'mt5_native',
        candidate_sources: [],
        selected_source: null,
        error_code: null,
        error_message: null,
      };
    }

    // Calendar equivalences for value == 1 (e.g. '1D' -> 'D', '1W' -> 'W')
    if (value === 1 && (unit === 'D' || unit === 'W')) {
      const calSpec = SPEC_BY_ID.get(unit)!;
      return {
        valid: true,
        canonical_id: calSpec.id,
        label: calSpec.label,
        kind: calSpec.kind,
        unit: calSpec.unit,
        value: calSpec.value,
        duration_ms: calSpec.duration_ms,
        mt5_native: calSpec.mt5_native,
        mt5_constant: calSpec.mt5_constant,
        mt5_enum: calSpec.mt5_enum,
        is_custom: false,
        chart_engine_supported: calSpec.chart_engine_supported,
        selector_supported: Boolean(calSpec.standard_selector),
        resolution_mode: 'mt5_native',
        candidate_sources: [],
        selected_source: null,
        error_code: null,
        error_message: null,
      };
    }

    // Custom timeframe
    const isFixed = unit === 'm' || unit === 'h';
    const kind: TimeframeKind = isFixed ? 'fixed' : 'calendar';
    const durationMs =
      unit === 'm' ? value * 60_000 : unit === 'h' ? value * 3_600_000 : null;

    const candidates =
      isFixed && durationMs !== null
        ? getCandidateFixedSources(durationMs)
        : getCandidateCalendarSources(unit as 'D' | 'W');

    const selected = selectBestSource(candidates, availableSources);
    const resolutionMode: ResolutionMode =
      availableSources === undefined
        ? 'aggregate_local'
        : selected
        ? 'aggregate_local'
        : 'source_data_unavailable';

    return {
      valid: true,
      canonical_id: canonicalId,
      label: canonicalId,
      kind,
      unit,
      value,
      duration_ms: durationMs,
      mt5_native: false,
      mt5_constant: null,
      mt5_enum: null,
      is_custom: true,
      chart_engine_supported: true,
      selector_supported: false,
      resolution_mode: resolutionMode,
      candidate_sources: candidates,
      selected_source: selected,
      error_code:
        resolutionMode === 'source_data_unavailable'
          ? 'SOURCE_DATA_UNAVAILABLE'
          : null,
      error_message:
        resolutionMode === 'source_data_unavailable'
          ? `No suitable local source timeframe available to construct '${canonicalId}'. Required one of: ${candidates.join(', ')}.`
          : null,
    };
  },

  normalizeOrThrow(rawInput: string | number | null | undefined): string {
    const res = this.resolve(rawInput);
    if (!res.valid || !res.canonical_id) {
      throw new Error(res.error_message ?? `Invalid timeframe: ${String(rawInput)}`);
    }
    return res.canonical_id;
  },
};
