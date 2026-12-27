/**
 * Candidate pools for the No-Agent Radar.
 *
 * New pools read straight from Transfermarkt's advanced search (a "recipe" = one saved search).
 * Existing pools reuse what the other pages already cache (Release notifications, Contract Finisher),
 * so nothing is scraped twice.
 *
 * A pool only supplies CANDIDATES. Whether a player has an agent is decided later from the profile.
 */
import { parseValueToEuros } from '../transfermarkt';
import type { TmSearchFilters, TmSearchPlayer } from '../tmAdvancedSearch';
import { TM_COUNTRIES } from '../tmCountries';
import { NO_AGENT_CONFIG as C } from './config';
import type { PoolId } from './types';

export interface Candidate {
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
  contractExpires?: string;
  height?: string;
  isFreeAgent: boolean;
  pool: PoolId;
  /** Recipe that found him, for the yield statistics. */
  recipeKey?: string;
}

export const tmIdFromUrl = (url?: string | null): string | null => url?.match(/spieler\/(\d+)/)?.[1] ?? null;

/** Month names TM uses in "Jun 30, 2026". */
const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** "Jun 30, 2026", "30.06.2026" or "30/06/2026" -> epoch ms (UTC noon), null when not a date. */
export function parseContractDate(s?: string | null): number | null {
  if (!s) return null;
  const en = s.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s+(\d{4})/);
  if (en && MONTHS[en[1].toLowerCase()] !== undefined) return Date.UTC(+en[3], MONTHS[en[1].toLowerCase()], +en[2], 12);
  // TM prints day first: "30.06.2026" (de) and "30/06/2026" (en profile page).
  const de = s.match(/(\d{1,2})[./](\d{1,2})[./](\d{4})/);
  if (de) return Date.UTC(+de[3], +de[2] - 1, +de[1], 12);
  return null;
}

/** Applies the shared market window. Players without a value are skipped: they are amateur noise. */
export function inWindow(c: Pick<Candidate, 'marketValueEur' | 'age'>): boolean {
  if (c.marketValueEur < C.minValueEur || c.marketValueEur > C.maxValueEur) return false;
  if (c.age != null && (c.age < C.minAge || c.age > C.maxAge)) return false;
  return true;
}

// ── New pools: advanced-search recipes ───────────────────────────────────

export interface SearchRecipe {
  /** Stable id so the cursor and the yield stats survive code changes. */
  key: string;
  pool: PoolId;
  filters: Omit<TmSearchFilters, 'page'>;
  /**
   * Only run when the parent slice was cut by TM's 250-hit cap (its last `totalHits` reached the cap).
   * A slice below the cap is already complete, so splitting it further would only repeat requests.
   */
  parent?: string;
}

const POSITIONS = ['GK', 'CB', 'LB', 'RB', 'DM', 'CM', 'AM', 'LW', 'RW', 'CF'] as const;
const AGE_SPLITS: Array<[number, number]> = [
  [16, 20],
  [21, 25],
  [26, 35],
];
const FREE_BANDS: Array<[number, number]> = [
  [100_000, 250_000],
  [250_000, 600_000],
  [600_000, 1_500_000],
  [1_500_000, 6_000_000],
];
const EXPIRING_BANDS: Array<[number, number]> = [
  [100_000, 250_000],
  [250_000, 1_000_000],
  [1_000_000, 6_000_000],
];
const MID_BANDS: Array<[number, number]> = [
  [150_000, 400_000],
  [400_000, 1_000_000],
];
/** The band where most agent-less players are (measured: ~70% of players valued under EUR 150K). */
const SWEEP_BAND: [number, number] = [100_000, 150_000];

/** Countries swept one by one (TM nationality filter). Names as in tmCountries.ts. */
const SWEEP_COUNTRIES = [
  'Brazil', 'Argentina', 'Colombia', 'Uruguay', 'Chile', 'Paraguay', 'Ecuador', 'Peru', 'Venezuela', 'Mexico', 'United States', 'Canada',
  'Costa Rica', 'Honduras', 'Jamaica',
  'Spain', 'Portugal', 'France', 'Italy', 'Germany', 'England', 'Scotland', 'Wales', 'Ireland', 'Northern Ireland', 'Netherlands', 'Belgium',
  'Switzerland', 'Austria', 'Denmark', 'Sweden', 'Norway', 'Finland', 'Iceland', 'Poland', 'Czech Republic', 'Slovakia', 'Hungary', 'Romania',
  'Bulgaria', 'Serbia', 'Croatia', 'Bosnia-Herzegovina', 'Slovenia', 'North Macedonia', 'Albania', 'Kosovo', 'Montenegro', 'Greece', 'Cyprus',
  'Türkiye', 'Israel', 'Ukraine', 'Russia', 'Georgia', 'Armenia', 'Azerbaijan', 'Kazakhstan', 'Lithuania', 'Latvia', 'Estonia', 'Belarus', 'Moldova',
  'Luxembourg', 'Malta',
  'Nigeria', 'Ghana', 'Senegal', "Cote d'Ivoire", 'Cameroon', 'Mali', 'Guinea', 'Burkina Faso', 'The Gambia', 'Angola', 'Zambia', 'Cape Verde', 'Gabon',
  'Benin', 'Togo', 'DR Congo', 'Morocco', 'Algeria', 'Tunisia', 'Egypt', 'South Africa',
  'Japan', 'Korea, South', 'Australia', 'Iran', 'Iraq', 'Saudi Arabia', 'China',
] as const;

export function sweepCountries(): Array<{ id: number; name: string }> {
  return SWEEP_COUNTRIES.map((n) => TM_COUNTRIES.find((c) => c.name === n)).filter((c): c is { id: number; name: string } => !!c);
}

const bandKey = ([a, b]: [number, number]) => `${a / 1000}-${b / 1000}k`;

/**
 * The contract year TM filters on is the calendar year the contract ENDS in. After the summer window
 * has opened (July) the next expiry date is June 30 of the following year.
 */
export function expiryYears(now: Date): { soon: number; next: number } {
  const soon = now.getUTCMonth() >= 6 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  return { soon, next: soon + 1 };
}

type Filters = SearchRecipe['filters'];

/** A slice plus the slices that cut it finer (only run when the slice hit TM's cap). */
function withAgeSplits(base: SearchRecipe): SearchRecipe[] {
  const kids = AGE_SPLITS.map(([lo, hi]) => ({
    key: `${base.key}:age${lo}-${hi}`,
    pool: base.pool,
    parent: base.key,
    filters: { ...base.filters, minAge: lo, maxAge: hi },
  }));
  return [base, ...kids];
}

export function buildRecipes(now = new Date()): SearchRecipe[] {
  const { soon, next } = expiryYears(now);
  const common = { minAge: C.minAge, maxAge: C.maxAge, excludeLoans: true } as const;
  const units = new Map<PoolId, SearchRecipe[][]>();
  const add = (pool: PoolId, unit: SearchRecipe[]) => units.set(pool, [...(units.get(pool) ?? []), unit]);
  const make = (key: string, pool: PoolId, filters: Filters, parent?: string): SearchRecipe => ({ key, pool, filters, ...(parent ? { parent } : {}) });

  // 1) free agents: the most actionable, so they come first and twice as often.
  for (const position of POSITIONS)
    for (const band of FREE_BANDS)
      add('free_agents', withAgeSplits(make(`free_agents:${position}:${bandKey(band)}`, 'free_agents', { ...common, position, minValue: band[0], maxValue: band[1], freeAgentsOnly: true })));

  // 2) contract ends this window / next year
  for (const [pool, year] of [['expiring_soon', soon], ['expiring_next', next]] as const)
    for (const position of POSITIONS)
      for (const band of EXPIRING_BANDS)
        add(pool, withAgeSplits(make(`${pool}:${year}:${position}:${bandKey(band)}`, pool, { ...common, position, minValue: band[0], maxValue: band[1], contractYear: year })));

  // 3) country sweep: nationality, then position, then age, each level only when the one above was cut by the cap.
  for (const country of sweepCountries()) {
    const root = make(`country_sweep:${country.id}`, 'country_sweep', { ...common, countryId: country.id, minValue: SWEEP_BAND[0], maxValue: SWEEP_BAND[1] });
    const unit: SearchRecipe[] = [root];
    for (const position of POSITIONS) {
      const pos = make(`${root.key}:${position}`, 'country_sweep', { ...root.filters, position }, root.key);
      unit.push(...withAgeSplits(pos));
    }
    add('country_sweep', unit);
  }

  // 4) mid-value sweep: rarely agent-less, so it runs last and is paused automatically when it yields nothing.
  for (const position of POSITIONS)
    for (const band of MID_BANDS)
      add('market_sweep', withAgeSplits(make(`market_sweep:${position}:${bandKey(band)}`, 'market_sweep', { excludeLoans: true, minAge: C.minAge, maxAge: C.maxAge, position, minValue: band[0], maxValue: band[1] })));

  return interleave(units);
}

/** How many units of each pool go per round, so every pool advances in every run. */
const POOL_WEIGHT: Record<PoolId, number> = {
  free_agents: 2, country_sweep: 2, expiring_soon: 1, expiring_next: 1, market_sweep: 1, releases: 0, contract_finishers: 0,
};

function interleave(units: Map<PoolId, SearchRecipe[][]>): SearchRecipe[] {
  const queues = Array.from(units.entries()).map(([pool, q]) => ({ pool, q: [...q] }));
  const out: SearchRecipe[] = [];
  while (queues.some((x) => x.q.length)) {
    for (const { pool, q } of queues) {
      for (let i = 0; i < POOL_WEIGHT[pool] && q.length; i++) out.push(...(q.shift() as SearchRecipe[]));
    }
  }
  return out;
}

export function candidateFromSearch(p: TmSearchPlayer, pool: PoolId): Candidate | null {
  const tmId = tmIdFromUrl(p.playerUrl);
  if (!tmId) return null;
  const age = parseInt(p.playerAge, 10);
  return {
    tmId,
    tmUrl: p.playerUrl,
    name: p.playerName,
    image: p.playerImage || undefined,
    position: p.playerPosition || undefined,
    otherPositions: p.otherPositions?.length ? p.otherPositions : undefined,
    age: Number.isFinite(age) ? age : null,
    nationality: p.playerNationality || undefined,
    nationalities: p.playerNationalities?.length ? p.playerNationalities : undefined,
    nationalityFlag: p.playerNationalityFlag || undefined,
    club: p.clubJoinedName,
    clubLogo: p.clubJoinedLogo,
    clubUrl: p.clubUrl,
    marketValue: p.marketValue || undefined,
    marketValueEur: parseValueToEuros(p.marketValue),
    contractExpires: p.contractExpires || undefined,
    height: /\d/.test(p.height ?? '') ? p.height : undefined,
    isFreeAgent: pool === 'free_agents' || !p.clubJoinedName,
    pool,
  };
}

// ── Existing pools: rows cached by the other pages ───────────────────────

/** Shape shared by the `releases-all` and `contract-finishers-v3` ScrapingCache payloads. */
export interface CachedPlayerRow {
  playerUrl?: string;
  playerName?: string;
  playerImage?: string;
  playerPosition?: string;
  playerAge?: string;
  playerNationality?: string;
  playerNationalities?: string[];
  playerNationalityFlag?: string;
  clubJoinedName?: string | null;
  clubJoinedLogo?: string | null;
  transferDate?: string;
  marketValue?: string;
}

export function candidateFromCache(r: CachedPlayerRow, pool: 'releases' | 'contract_finishers'): Candidate | null {
  const tmId = tmIdFromUrl(r.playerUrl);
  if (!tmId || !r.playerUrl) return null;
  const age = parseInt(r.playerAge ?? '', 10);
  const club = r.clubJoinedName?.trim() || null;
  const free = !club || /without club|free agent/i.test(club);
  return {
    tmId,
    tmUrl: r.playerUrl,
    name: r.playerName || '',
    image: r.playerImage || undefined,
    position: r.playerPosition || undefined,
    age: Number.isFinite(age) ? age : null,
    nationality: r.playerNationality || undefined,
    nationalities: r.playerNationalities?.length ? r.playerNationalities : undefined,
    nationalityFlag: r.playerNationalityFlag || undefined,
    club: free ? null : club,
    clubLogo: free ? null : r.clubJoinedLogo ?? null,
    marketValue: r.marketValue || undefined,
    marketValueEur: parseValueToEuros(r.marketValue),
    // Contract Finisher rows carry the contract end in `transferDate`; release rows carry the release date.
    contractExpires: pool === 'contract_finishers' ? r.transferDate || undefined : undefined,
    isFreeAgent: pool === 'releases' ? true : free,
    pool,
  };
}
