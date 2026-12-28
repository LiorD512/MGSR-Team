/**
 * Filtering and sorting of the No Agent list (pure, no React / Firebase), so it can be tested.
 * Each group allows several ticked options (OR inside a group, AND between groups).
 */
import { contractBucket, type ContractBucket } from './view';
import type { AgentStatus, NoAgentPlayer, NoAgentTriage } from './types';

export interface FilterRow extends NoAgentPlayer {
  triage?: NoAgentTriage;
  isNew?: boolean;
  /** Fit against the selected request, when one is selected. */
  match?: { score: number; confidence: number };
}

export type Sort = 'match' | 'opportunity' | 'newest' | 'value' | 'contract';

export const STATUS_ORDER: AgentStatus[] = ['blank', 'no_agent', 'family'];
export const CONTRACT_ORDER: ContractBucket[] = ['free', '6m', '12m', 'long'];
export const POSITION_GROUPS = ['GK', 'DEF', 'MID', 'FWD'] as const;
const POSITION_CODES: Record<string, Set<string>> = {
  GK: new Set(['GK']),
  DEF: new Set(['CB', 'RB', 'LB']),
  MID: new Set(['CM', 'DM', 'AM', 'LM', 'RM']),
  FWD: new Set(['ST', 'CF', 'LW', 'RW', 'SS']),
};
export const VALUE_BANDS = [
  { key: '100k_150k', label: 'no_agent_value_100k_150k', min: 100_000, max: 150_000 },
  { key: '150k_500k', label: 'contract_finisher_filter_value_150k_500k', min: 150_000, max: 500_000 },
  { key: '500k_1m', label: 'contract_finisher_filter_value_500k_1m', min: 500_000, max: 1_000_000 },
  { key: '1m_2m', label: 'contract_finisher_filter_value_1m_2m', min: 1_000_000, max: 2_000_000 },
  { key: '2m_6m', label: 'no_agent_value_2m_6m', min: 2_000_000, max: Infinity },
];

export const positionGroup = (pos?: string): string | null => {
  const up = (pos ?? '').toUpperCase();
  return POSITION_GROUPS.find((g) => POSITION_CODES[g].has(up)) ?? null;
};

export interface Filters {
  search: string;
  /** Ticked options per group; an empty set means "no filter". */
  status: Set<string>;
  contract: Set<string>;
  position: Set<string>;
  value: Set<string>;
  /** Dismissed players are hidden unless asked for. */
  showDismissed: boolean;
  /** Players that fit the selected request (null = no request selected). */
  matchIds: Set<string> | null;
}

export type GroupKey = 'status' | 'contract' | 'position' | 'value';

const inBand = (r: FilterRow, key: string) => {
  const band = VALUE_BANDS.find((b) => b.key === key);
  return !!band && r.marketValueEur >= band.min && r.marketValueEur < band.max;
};
export const attrOf: Record<GroupKey, (r: FilterRow, key: string) => boolean> = {
  status: (r, k) => r.agentStatus === k,
  contract: (r, k) => contractBucket(r) === k,
  position: (r, k) => positionGroup(r.position) === k,
  value: inBand,
};

/** `skip` leaves one group out, so each option can show how many players ticking it would give. */
export function matches(r: FilterRow, f: Filters, skip?: GroupKey): boolean {
  if (f.search.trim()) {
    const q = f.search.trim().toLowerCase();
    const hay = `${r.name} ${r.club ?? ''} ${r.nationality ?? ''} ${r.position ?? ''}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  for (const g of Object.keys(attrOf) as GroupKey[]) {
    if (g === skip || f[g].size === 0) continue;
    if (!Array.from(f[g]).some((k) => attrOf[g](r, k))) return false;
  }
  if (!f.showDismissed && r.triage?.status === 'dismissed') return false;
  if (f.matchIds && !f.matchIds.has(r.tmId)) return false;
  return true;
}

export function compare(sort: Sort): (a: FilterRow, b: FilterRow) => number {
  const byValue = (a: FilterRow, b: FilterRow) => b.marketValueEur - a.marketValueEur;
  const end = (r: FilterRow) => (r.isFreeAgent ? -Infinity : r.contractEndsAt ?? Infinity);
  switch (sort) {
    case 'match':
      return (a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0) || (b.match?.confidence ?? 0) - (a.match?.confidence ?? 0) || byValue(a, b);
    case 'newest':
      return (a, b) => b.firstSeenAt - a.firstSeenAt || byValue(a, b);
    case 'value':
      return byValue;
    case 'contract':
      return (a, b) => (end(a) === end(b) ? byValue(a, b) : end(a) < end(b) ? -1 : 1);
    default:
      // Free agents first, then the soonest contract end, then the higher value.
      return (a, b) => (end(a) === end(b) ? byValue(a, b) : end(a) < end(b) ? -1 : 1);
  }
}
