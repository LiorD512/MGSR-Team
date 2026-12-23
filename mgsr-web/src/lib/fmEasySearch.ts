/**
 * FM Easy Search: pure, client-safe helpers (no server imports).
 *
 * Flow: club requirements -> FmSearchForm -> filter the FM player index ->
 * for each FM profile find the Transfermarkt profile (name + age + club) -> short "why" reasons.
 */
import { transferFeeUpperBound, type RequestForSearch } from './tmSearchFromRequest';

/** One player of the Football Manager database (a doc of the `FmPlayers` Firestore index). */
export interface FmPlayer {
  id: string;
  name: string;
  age: number;
  club: string;
  nationality: string;
  /** Our position codes: GK, CB, LB, RB, DM, CM, LM, RM, AM, LW, RW, SS, CF */
  positions: string[];
  /** Current / potential ability on FM's 0-200 scale. */
  ca: number;
  pa: number;
  heightCm?: number;
  foot?: 'left' | 'right' | 'both';
  /** FM in-game value, euros. */
  valueEur?: number;
  contractYear?: number;
  fminsideUrl?: string;
}

export interface FmSearchForm {
  position: string | null;
  /** Strings so an empty field means "no limit". */
  minAge: string;
  maxAge: string;
  minCa: string;
  minPa: string;
  /** Euros, FM in-game value. */
  maxValue: string;
  minHeight: string;
  maxHeight: string;
  foot: 'left' | 'right' | 'both' | null;
  /** Free text, matched against the FM nationality. */
  nationality: string;
  /** Contract expires in this year or earlier. */
  contractUntil: string;
}

export const EMPTY_FM_FORM: FmSearchForm = {
  position: null,
  minAge: '',
  maxAge: '',
  minCa: '',
  minPa: '',
  maxValue: '',
  minHeight: '',
  maxHeight: '',
  foot: null,
  nationality: '',
  contractUntil: '',
};

export const FM_POSITIONS = ['GK', 'CB', 'RB', 'LB', 'DM', 'CM', 'AM', 'LW', 'RW', 'CF'] as const;

/** CA/PA presets. FM's scale is 0-200; ~100 is a solid second-tier player, ~130 top-flight starter. */
export const FM_ABILITY_PRESETS = [60, 80, 100, 120, 140] as const;

export function isEmptyFmForm(f: FmSearchForm): boolean {
  return (Object.keys(EMPTY_FM_FORM) as (keyof FmSearchForm)[]).every((k) => f[k] === EMPTY_FM_FORM[k]);
}

const num = (s: string): number | null => {
  if (s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

export function normalizeText(s: string): string {
  return (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Club request -> FM search form. FM value is a loose proxy, so the ceiling is 2x the fee ceiling (same as TM Easy Search). */
export function requestToFmForm(req: RequestForSearch): { form: FmSearchForm; feeCeiling: number | null } {
  const pos = (req.position || '').trim().toUpperCase();
  const position = pos === 'ST' ? 'CF' : pos;
  const feeMax = transferFeeUpperBound(req.transferFee);
  const foot = (req.dominateFoot || '').trim().toLowerCase();
  const form: FmSearchForm = {
    ...EMPTY_FM_FORM,
    position: (FM_POSITIONS as readonly string[]).includes(position) ? position : null,
    minAge: !req.ageDoesntMatter && req.minAge ? String(req.minAge) : '',
    maxAge: !req.ageDoesntMatter && req.maxAge ? String(req.maxAge) : '',
    maxValue: feeMax ? String(feeMax * 2) : '',
    minHeight: req.minHeight ? String(req.minHeight) : '',
    maxHeight: req.maxHeight ? String(req.maxHeight) : '',
    foot: foot === 'left' || foot === 'right' || foot === 'both' ? foot : null,
  };
  return { form, feeCeiling: feeMax };
}

/** Position groups: asking for RW also accepts players listed as RM, etc. */
const POSITION_ALIASES: Record<string, string[]> = {
  CF: ['CF', 'ST', 'SS'],
  ST: ['CF', 'ST', 'SS'],
  LW: ['LW', 'LM'],
  RW: ['RW', 'RM'],
  CM: ['CM'],
  AM: ['AM'],
};
export function positionAccepts(wanted: string, have: string[]): boolean {
  const ok = POSITION_ALIASES[wanted] ?? [wanted];
  return have.some((p) => ok.includes(p));
}

/** True when the player passes every filled-in filter. Missing player data never excludes (except for the three core fields). */
export function matchesFmForm(p: FmPlayer, f: FmSearchForm): boolean {
  if (f.position && !positionAccepts(f.position, p.positions)) return false;
  const minAge = num(f.minAge), maxAge = num(f.maxAge);
  if (minAge != null && p.age < minAge) return false;
  if (maxAge != null && p.age > maxAge) return false;
  const minCa = num(f.minCa), minPa = num(f.minPa);
  if (minCa != null && p.ca < minCa) return false;
  if (minPa != null && p.pa < minPa) return false;
  const maxValue = num(f.maxValue);
  if (maxValue != null && p.valueEur != null && p.valueEur > maxValue) return false;
  const minH = num(f.minHeight), maxH = num(f.maxHeight);
  if (minH != null && p.heightCm != null && p.heightCm < minH) return false;
  if (maxH != null && p.heightCm != null && p.heightCm > maxH) return false;
  if (f.foot && f.foot !== 'both' && p.foot && p.foot !== 'both' && p.foot !== f.foot) return false;
  const nat = normalizeText(f.nationality);
  if (nat && !normalizeText(p.nationality).includes(nat)) return false;
  const until = num(f.contractUntil);
  if (until != null && p.contractYear != null && p.contractYear > until) return false;
  return true;
}

/**
 * Ranking: current level matters for older players, potential for young ones.
 * Under 23 weights PA 60%, 23+ weights CA 70%.
 */
export function rankScore(p: FmPlayer): number {
  const wPa = p.age <= 22 ? 0.6 : p.age <= 25 ? 0.4 : 0.3;
  return p.pa * wPa + p.ca * (1 - wPa);
}

export function sortFmPlayers(list: FmPlayer[]): FmPlayer[] {
  return [...list].sort((a, b) => rankScore(b) - rankScore(a) || a.name.localeCompare(b.name));
}

/** Reason lines are i18n keys + params so the UI can render them in EN or HE. */
export interface FmReason {
  key: string;
  params?: Record<string, string | number>;
}

export function buildReasons(p: FmPlayer, f: FmSearchForm): FmReason[] {
  const r: FmReason[] = [];
  const gap = p.pa - p.ca;
  if (f.position && positionAccepts(f.position, p.positions)) {
    r.push({ key: 'fm_easy_why_position', params: { pos: f.position, all: p.positions.join('/') } });
  }
  if (f.minAge || f.maxAge) r.push({ key: 'fm_easy_why_age', params: { age: p.age } });
  if (p.age <= 23 && gap >= 10) r.push({ key: 'fm_easy_why_growth', params: { ca: p.ca, pa: p.pa, age: p.age } });
  else if (gap >= 10) r.push({ key: 'fm_easy_why_room', params: { ca: p.ca, pa: p.pa } });
  else r.push({ key: 'fm_easy_why_level', params: { ca: p.ca, pa: p.pa } });
  if (f.foot && f.foot !== 'both' && p.foot === f.foot) r.push({ key: 'fm_easy_why_foot', params: { foot: f.foot } });
  if (p.heightCm && (f.minHeight || f.maxHeight)) r.push({ key: 'fm_easy_why_height', params: { cm: p.heightCm } });
  if (p.valueEur != null && f.maxValue) r.push({ key: 'fm_easy_why_value', params: { value: fmtEuroShort(p.valueEur) } });
  if (p.contractYear && p.contractYear <= new Date().getFullYear() + 1) {
    r.push({ key: 'fm_easy_why_contract', params: { year: p.contractYear } });
  }
  return r.slice(0, 4);
}

export function fmtEuroShort(n: number): string {
  if (n >= 1e6) return `€${+(n / 1e6).toFixed(1)}m`;
  if (n >= 1e3) return `€${Math.round(n / 1e3)}k`;
  return `€${n}`;
}

export function describeFmForm(f: FmSearchForm): string {
  const a: string[] = [];
  if (f.position) a.push(f.position);
  if (f.minAge || f.maxAge) a.push(f.minAge && f.maxAge ? `${f.minAge}-${f.maxAge}` : f.maxAge ? `u${f.maxAge}` : `${f.minAge}+`);
  if (f.minCa) a.push(`CA ${f.minCa}+`);
  if (f.minPa) a.push(`PA ${f.minPa}+`);
  if (f.maxValue) a.push(`up to ${fmtEuroShort(+f.maxValue)}`);
  if (f.minHeight || f.maxHeight) a.push(`${f.minHeight || ''}-${f.maxHeight || ''}cm`);
  if (f.foot) a.push(`${f.foot} foot`);
  if (f.nationality) a.push(f.nationality);
  if (f.contractUntil) a.push(`contract ≤ ${f.contractUntil}`);
  return a.join(' ');
}

/* ─── Transfermarkt matching ─────────────────────────────────────── */

export interface TmCandidate {
  tmProfile: string;
  playerName: string;
  playerAge: string;
  currentClub: string;
  playerPosition?: string;
  [k: string]: unknown;
}

export type TmMatchConfidence = 'high' | 'medium' | 'low';

export interface TmMatchResult<T extends TmCandidate = TmCandidate> {
  candidate: T;
  score: number;
  confidence: TmMatchConfidence;
}

function nameScore(a: string, b: string): number {
  const x = normalizeText(a), y = normalizeText(b);
  if (!x || !y) return 0;
  if (x === y) return 60;
  const xs = x.split(' '), ys = y.split(' ');
  const shared = xs.filter((w) => ys.includes(w)).length;
  const ratio = shared / Math.max(xs.length, ys.length);
  // Same surname + same first initial ("J. Smith" vs "John Smith")
  const sameLast = xs[xs.length - 1] === ys[ys.length - 1];
  const sameInitial = xs[0][0] === ys[0][0];
  if (sameLast && sameInitial) return Math.max(50, ratio * 60);
  if (sameLast) return Math.max(30, ratio * 60);
  return ratio * 60;
}

function clubScore(a: string, b: string): number {
  const x = normalizeText(a), y = normalizeText(b);
  if (!x || !y) return 0;
  if (x === y) return 25;
  if (x.includes(y) || y.includes(x)) return 20;
  const stop = new Set(['fc', 'cf', 'sc', 'ac', 'afc', 'sk', 'fk', 'cd', 'ud', 'sv', 'us', 'as', 'ss', 'club', 'de', 'the']);
  const xs = x.split(' ').filter((w) => !stop.has(w));
  const ys = y.split(' ').filter((w) => !stop.has(w));
  return xs.some((w) => w.length > 2 && ys.includes(w)) ? 15 : 0;
}

function ageScore(fmAge: number, tmAge: string): number {
  const n = parseInt(tmAge, 10);
  if (!Number.isFinite(n)) return 0;
  const d = Math.abs(fmAge - n);
  // FM database is a snapshot: players may be a year older by now.
  return d === 0 ? 15 : d === 1 ? 10 : d === 2 ? 3 : -20;
}

/**
 * Pick the Transfermarkt profile for an FM player. Score = name (0-60) + age (-20..15) + club (0-25).
 * The club is a weak signal because the FM snapshot can be outdated, so a name+age match is enough for "medium".
 */
export function pickTmMatch<T extends TmCandidate>(
  fm: Pick<FmPlayer, 'name' | 'age' | 'club'>,
  candidates: T[]
): TmMatchResult<T> | null {
  let best: TmMatchResult<T> | null = null;
  for (const c of candidates) {
    const n = nameScore(fm.name, c.playerName);
    if (n < 30) continue;
    const score = n + ageScore(fm.age, c.playerAge) + clubScore(fm.club, c.currentClub);
    if (!best || score > best.score) best = { candidate: c, score, confidence: 'low' };
  }
  if (!best) return null;
  best.confidence = best.score >= 85 ? 'high' : best.score >= 65 ? 'medium' : 'low';
  if (best.score < 45) return null;
  return best;
}
