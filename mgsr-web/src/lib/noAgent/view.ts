import type { NoAgentPlayer } from './types';

export type ContractBucket = 'free' | '6m' | '12m' | 'long';

const DAY = 86_400_000;

/** Where a player sits on the contract clock. Players without a known end date count as "long". */
export function contractBucket(p: Pick<NoAgentPlayer, 'isFreeAgent' | 'contractEndsAt'>, now = Date.now()): ContractBucket {
  if (p.isFreeAgent) return 'free';
  if (!p.contractEndsAt) return 'long';
  const left = p.contractEndsAt - now;
  if (left <= 183 * DAY) return '6m';
  if (left <= 365 * DAY) return '12m';
  return 'long';
}
