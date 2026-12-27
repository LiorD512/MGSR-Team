/**
 * No-Agent Radar: shared types (client + worker).
 *
 * Firestore layout (men platform only):
 *   NoAgentPlayers/{tmId}   one doc per player currently without a registered agent.
 *                           Written ONLY by the worker (Admin SDK); read-only for clients.
 *   NoAgentTriage/{tmId}    team state for a player ("contacted" / "dismissed" + note).
 *                           Written by the web app so the worker never overwrites it.
 *   NoAgentIndex/{shard}    worker bookkeeping: last check per player id (64 shards).
 *   NoAgentScan/{state|lastRun}   worker cursor + last run summary (the page shows lastRun).
 */

/**
 * What the Transfermarkt "Player agent" row says.
 *  - blank      the info table rendered but has NO agent row (nobody registered)
 *  - no_agent   the row is filled with "no agent" / "without agent" (any TM language)
 *  - family     the row says "Relatives" (family represents the player)
 *  - has_agent  a real agency / agent (links to /beraterfirma/berater/{id})
 *  - unknown    the page looked partial or blocked: never treated as "no agent"
 */
export type AgentStatus = 'blank' | 'no_agent' | 'family' | 'has_agent' | 'unknown';

/** Statuses that make a player show up on the No-Agent page. */
export const OPEN_AGENT_STATUSES: readonly AgentStatus[] = ['blank', 'no_agent', 'family'];

export const isOpenAgentStatus = (s: AgentStatus | string | undefined | null): s is AgentStatus =>
  s === 'blank' || s === 'no_agent' || s === 'family';

/** Where a player was found. A player can be seen by several pools. */
export type PoolId =
  | 'free_agents' // TM advanced search: without a club
  | 'expiring_soon' // TM advanced search: contract ends this season / window
  | 'expiring_next' // TM advanced search: contract ends the year after
  | 'country_sweep' // TM advanced search: nationality x position x age, EUR 100-150K, any contract
  | 'market_sweep' // TM advanced search: position x age slices of EUR 150K-1M, any contract
  | 'releases' // existing pool: Release notifications cache (releases-all)
  | 'contract_finishers'; // existing pool: Contract Finisher cache

export const POOL_IDS: readonly PoolId[] = [
  'free_agents',
  'expiring_soon',
  'expiring_next',
  'country_sweep',
  'market_sweep',
  'releases',
  'contract_finishers',
];

/** NoAgentPlayers/{tmId}. Timestamps are epoch milliseconds. */
export interface NoAgentPlayer {
  tmId: string;
  tmUrl: string;
  name: string;
  image?: string;
  position?: string;
  otherPositions?: string[];
  age?: number | null;
  nationality?: string;
  nationalities?: string[];
  nationalityFlag?: string;
  club?: string | null;
  clubLogo?: string | null;
  clubUrl?: string | null;
  marketValue?: string;
  marketValueEur: number;
  /** Contract end as TM prints it, e.g. "Jun 30, 2026". Empty for free agents. */
  contractExpires?: string;
  /** Contract end as epoch ms when it could be parsed, for sorting. */
  contractEndsAt?: number | null;
  isFreeAgent: boolean;
  /** From the profile: 'left' | 'right' | 'both'. Used to match requests. */
  foot?: 'left' | 'right' | 'both';
  /** Height as TM prints it, e.g. "1,85 m". */
  height?: string;
  agentStatus: AgentStatus;
  /** The text TM shows in the agent row ("no agent", "Relatives", "" when blank). */
  agentRaw: string;
  pools: PoolId[];
  firstSeenAt: number;
  lastSeenAt: number;
  /** Last time the agent row was read from the profile. */
  checkedAt: number;
}

export type TriageStatus = 'contacted' | 'dismissed';

/** NoAgentTriage/{tmId}. */
export interface NoAgentTriage {
  status: TriageStatus;
  note?: string;
  byId?: string;
  byName?: string;
  at: number;
}

/** NoAgentScan/lastRun */
export interface NoAgentRunSummary {
  startedAt: number;
  finishedAt: number;
  profilesChecked: number;
  searchesRun: number;
  newlyFound: number;
  stillOpen: number;
  agentAppeared: number;
  unknown: number;
  stoppedEarly?: string | null;
  /** Times the run paused because TM blocked a request, and recipes skipped (paused for low yield / parent not capped). */
  blockWaits?: number;
  recipesSkipped?: number;
  perPool: Partial<Record<PoolId, { candidates: number; checked: number; open: number }>>;
  recipesTotal: number;
  recipesDone: number;
}
