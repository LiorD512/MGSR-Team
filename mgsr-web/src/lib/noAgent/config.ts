/** Tunables for the No-Agent Radar. */
export const NO_AGENT_CONFIG = {
  /** Measured on real profiles: below EUR 150K about 7 in 10 players have no agent, above it almost none (free agents excepted). */
  minValueEur: 100_000,
  maxValueEur: 6_000_000,
  minAge: 16,
  maxAge: 35,
  /** Advanced-search pages (50 players = 2 TM pages) read per recipe. 5 pages = TM's 250-hit cap. */
  searchPagesPerRecipe: 5,
  /** TM never returns more than this many hits for one search: a slice that reaches it is cut and gets split further. */
  cappedHits: 250,
  /** Days before a profile is read again, by last known status. */
  recheckDays: { open: 14, has_agent: 45, unknown: 1 },
  /** Shards of NoAgentIndex (last check per player id). */
  indexShards: 64,
  /** A recipe that produced almost nothing is paused so the budget goes where players are. */
  yield: { minSamples: 25, minRate: 0.03, pauseDays: 30 },
  /** TM blocks (HTTP 202/403/429/503): wait and retry the same request before giving up. */
  block: { retries: 4, backoffMs: [45_000, 90_000, 180_000, 300_000] },
  /** Shares of one run's profile budget, so the new pools always get at least half. */
  share: { reverify: 0.25, existingPools: 0.25 },
} as const;

export const COLLECTIONS = {
  players: 'NoAgentPlayers',
  triage: 'NoAgentTriage',
  index: 'NoAgentIndex',
  scan: 'NoAgentScan',
} as const;
