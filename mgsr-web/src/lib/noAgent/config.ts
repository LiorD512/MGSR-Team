/** Tunables for the No-Agent Radar. Same market window as the Release / Returnee pages. */
export const NO_AGENT_CONFIG = {
  minValueEur: 150_000,
  maxValueEur: 6_000_000,
  minAge: 16,
  maxAge: 35,
  /** TM advanced-search pages (50 players each) read per recipe. */
  searchPagesPerRecipe: 2,
  /** Days before a profile is read again, by last known status. */
  recheckDays: { open: 7, has_agent: 45, unknown: 1 },
  /** Shards of NoAgentIndex (last check per player id). */
  indexShards: 64,
} as const;

export const COLLECTIONS = {
  players: 'NoAgentPlayers',
  triage: 'NoAgentTriage',
  index: 'NoAgentIndex',
  scan: 'NoAgentScan',
} as const;
