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
  isFreeAgent: boolean;
  pool: PoolId;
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
  /** Stable id so the cursor survives code changes: `${pool}:${position}:${age}:${value}`. */
  key: string;
  pool: PoolId;
  filters: Omit<TmSearchFilters, 'page'>;
}

const POSITIONS = ['GK', 'CB', 'LB', 'RB', 'DM', 'CM', 'AM', 'LW', 'RW', 'CF'] as const;
const VALUE_BANDS: Array<[number, number]> = [
  [150_000, 400_000],
  [400_000, 1_000_000],
  [1_000_000, 6_000_000],
];
const AGE_BANDS: Array<[number, number]> = [
  [16, 21],
  [22, 25],
  [26, 29],
  [30, 35],
];

const bandKey = ([a, b]: [number, number]) => `${a / 1000}-${b / 1000}k`;

/**
 * The contract year TM filters on is the calendar year the contract ENDS in. After the summer window
 * has opened (July) the next expiry date is June 30 of the following year.
 */
export function expiryYears(now: Date): { soon: number; next: number } {
  const soon = now.getUTCMonth() >= 6 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  return { soon, next: soon + 1 };
}

export function buildRecipes(now = new Date()): SearchRecipe[] {
  const { soon, next } = expiryYears(now);
  const common = { minAge: C.minAge, maxAge: C.maxAge, excludeLoans: true } as const;
  const out: SearchRecipe[] = [];

  // 1) free agents: highest value to the agency, so first in line.
  for (const position of POSITIONS)
    for (const band of VALUE_BANDS)
      out.push({
        key: `free_agents:${position}:${bandKey(band)}`,
        pool: 'free_agents',
        filters: { ...common, position, minValue: band[0], maxValue: band[1], freeAgentsOnly: true },
      });

  // 2) contract ends this season, 3) next year.
  for (const [pool, year] of [['expiring_soon', soon], ['expiring_next', next]] as const)
    for (const position of POSITIONS)
      for (const band of VALUE_BANDS)
        out.push({
          key: `${pool}:${year}:${position}:${bandKey(band)}`,
          pool,
          filters: { ...common, position, minValue: band[0], maxValue: band[1], contractYear: year },
        });

  // 4) wide sweep: everybody else (long contracts), cut into slices below TM's 250-hit cap.
  for (const position of POSITIONS)
    for (const age of AGE_BANDS)
      for (const band of VALUE_BANDS)
        out.push({
          key: `market_sweep:${position}:${age[0]}-${age[1]}:${bandKey(band)}`,
          pool: 'market_sweep',
          filters: { excludeLoans: true, position, minAge: age[0], maxAge: age[1], minValue: band[0], maxValue: band[1] },
        });

  return interleave(out);
}

/** Round-robin across pools so each run advances every pool instead of finishing one first. */
function interleave(recipes: SearchRecipe[]): SearchRecipe[] {
  const byPool = new Map<PoolId, SearchRecipe[]>();
  for (const r of recipes) byPool.set(r.pool, [...(byPool.get(r.pool) ?? []), r]);
  const queues = Array.from(byPool.values());
  const out: SearchRecipe[] = [];
  // Free agents are weighted 2:1 because they are the most actionable.
  while (queues.some((q) => q.length)) {
    for (const q of queues) {
      const take = q[0]?.pool === 'free_agents' ? 2 : 1;
      for (let i = 0; i < take && q.length; i++) out.push(q.shift() as SearchRecipe);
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
