import type {
  ActivationLineStyle,
  BreakevenRuleConfig,
  LotSizeMode,
  RiskInputMode,
  TrailingStopRuleConfig,
} from './rrTypes.ts';

export interface RrAccountProfile {
  id: string;
  name: string;
  accountBalance: number;
  accountCurrency: string;
  riskMode: RiskInputMode;
  riskPercent: number;
  fixedRiskAmount: number;
  lotSizeMode: LotSizeMode;
  contractSizeOverride: number | null;
}

export interface RrPositionTemplateTp {
  rrMultiple: number;
  closePercent: number;
  label: string;
}

export interface RrPositionTemplate {
  id: string;
  name: string;
  defaultRR: number;
  tpStructure: RrPositionTemplateTp[];
  breakevenRule: BreakevenRuleConfig;
  trailingStopRule: TrailingStopRuleConfig;
  visuals: {
    profitColor: string;
    lossColor: string;
    lineColor: string;
    textColor: string;
    lineWidth: number;
    lineStyle: 'solid' | 'dashed' | 'dotted';
    showActivationLine: boolean;
    activationLineStyle: ActivationLineStyle;
    showActivationHighlight: boolean;
    showMarkers: boolean;
    showPips: boolean;
    showYAxisTags: boolean;
  };
}

const ACCOUNT_PROFILES_KEY = 'fx_v2_rr_account_profiles_v1';
const POSITION_TEMPLATES_KEY = 'fx_v2_rr_position_templates_v1';

export const DEFAULT_ACCOUNT_PROFILES: RrAccountProfile[] = [
  {
    id: 'default_10k',
    name: 'Standard $10k (1%)',
    accountBalance: 10000,
    accountCurrency: 'USD',
    riskMode: 'percent',
    riskPercent: 1,
    fixedRiskAmount: 100,
    lotSizeMode: 'standard',
    contractSizeOverride: null,
  },
  {
    id: 'prop_100k',
    name: 'Prop $100k (0.5%)',
    accountBalance: 100000,
    accountCurrency: 'USD',
    riskMode: 'percent',
    riskPercent: 0.5,
    fixedRiskAmount: 500,
    lotSizeMode: 'standard',
    contractSizeOverride: null,
  },
];

export const DEFAULT_POSITION_TEMPLATES: RrPositionTemplate[] = [
  {
    id: 'tpl_classic_2r',
    name: 'Classic 1:2',
    defaultRR: 2,
    tpStructure: [{ rrMultiple: 2, closePercent: 100, label: 'TP1' }],
    breakevenRule: { enabled: false, triggerType: 'tp1', triggerRR: 1, offsetPips: 0 },
    trailingStopRule: { enabled: false, distancePips: 20, stepPips: 5 },
    visuals: {
      profitColor: '#089981',
      lossColor: '#f23645',
      lineColor: '#787b86',
      textColor: '#ffffff',
      lineWidth: 1,
      lineStyle: 'solid',
      showActivationLine: true,
      activationLineStyle: 'dashed',
      showActivationHighlight: true,
      showMarkers: true,
      showPips: true,
      showYAxisTags: true,
    },
  },
  {
    id: 'tpl_scaled_be',
    name: 'Scaled 3-TP + BE',
    defaultRR: 3,
    tpStructure: [
      { rrMultiple: 1, closePercent: 50, label: 'TP1' },
      { rrMultiple: 2, closePercent: 30, label: 'TP2' },
      { rrMultiple: 3, closePercent: 20, label: 'TP3' },
    ],
    breakevenRule: { enabled: true, triggerType: 'tp1', triggerRR: 1, offsetPips: 1 },
    trailingStopRule: { enabled: false, distancePips: 20, stepPips: 5 },
    visuals: {
      profitColor: '#089981',
      lossColor: '#f23645',
      lineColor: '#787b86',
      textColor: '#ffffff',
      lineWidth: 1,
      lineStyle: 'solid',
      showActivationLine: true,
      activationLineStyle: 'dashed',
      showActivationHighlight: true,
      showMarkers: true,
      showPips: true,
      showYAxisTags: true,
    },
  },
];

function getStorage(storage?: Storage | null): Storage | null {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

export function loadAccountProfiles(storage?: Storage | null): RrAccountProfile[] {
  const s = getStorage(storage);
  if (!s) return [...DEFAULT_ACCOUNT_PROFILES];
  try {
    const raw = s.getItem(ACCOUNT_PROFILES_KEY);
    if (!raw) return [...DEFAULT_ACCOUNT_PROFILES];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as RrAccountProfile[];
    }
  } catch {
    // Fall back cleanly on corrupted JSON
  }
  return [...DEFAULT_ACCOUNT_PROFILES];
}

export function saveAccountProfile(
  profile: RrAccountProfile,
  storage?: Storage | null
): RrAccountProfile[] {
  const list = loadAccountProfiles(storage);
  const idx = list.findIndex((p) => p.id === profile.id);
  const next = idx >= 0 ? list.map((p, i) => (i === idx ? profile : p)) : [...list, profile];
  const s = getStorage(storage);
  if (s) {
    try {
      s.setItem(ACCOUNT_PROFILES_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  }
  return next;
}

export function deleteAccountProfile(
  id: string,
  storage?: Storage | null
): RrAccountProfile[] {
  const next = loadAccountProfiles(storage).filter((p) => p.id !== id);
  const final = next.length > 0 ? next : [...DEFAULT_ACCOUNT_PROFILES];
  const s = getStorage(storage);
  if (s) {
    try {
      s.setItem(ACCOUNT_PROFILES_KEY, JSON.stringify(final));
    } catch {
      // ignore
    }
  }
  return final;
}

export function loadPositionTemplates(storage?: Storage | null): RrPositionTemplate[] {
  const s = getStorage(storage);
  if (!s) return [...DEFAULT_POSITION_TEMPLATES];
  try {
    const raw = s.getItem(POSITION_TEMPLATES_KEY);
    if (!raw) return [...DEFAULT_POSITION_TEMPLATES];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as RrPositionTemplate[];
    }
  } catch {
    // Fall back cleanly
  }
  return [...DEFAULT_POSITION_TEMPLATES];
}

export function savePositionTemplate(
  template: RrPositionTemplate,
  storage?: Storage | null
): RrPositionTemplate[] {
  const list = loadPositionTemplates(storage);
  const idx = list.findIndex((t) => t.id === template.id);
  const next = idx >= 0 ? list.map((t, i) => (i === idx ? template : t)) : [...list, template];
  const s = getStorage(storage);
  if (s) {
    try {
      s.setItem(POSITION_TEMPLATES_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

export function deletePositionTemplate(
  id: string,
  storage?: Storage | null
): RrPositionTemplate[] {
  const next = loadPositionTemplates(storage).filter((t) => t.id !== id);
  const final = next.length > 0 ? next : [...DEFAULT_POSITION_TEMPLATES];
  const s = getStorage(storage);
  if (s) {
    try {
      s.setItem(POSITION_TEMPLATES_KEY, JSON.stringify(final));
    } catch {
      // ignore
    }
  }
  return final;
}
