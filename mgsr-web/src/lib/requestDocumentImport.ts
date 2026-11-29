/**
 * Club requirements document import (men).
 *
 * Shared by the server route (`/api/requests/extract-document`, which normalizes
 * Gemini's answer) and the Add Request drawer (which maps the values onto the
 * app's salary / fee option lists). Nothing here saves anything: the drawer
 * pre-fills its form and the agent reviews it.
 */

/** One position block found in the document, already normalized. */
export interface ExtractedPosition {
  /** App position code (GK, CB, RB, LB, DM, CM, AM, LW, RW, CF, SS). */
  position: string;
  minAge: number | null;
  maxAge: number | null;
  /** Minimum height in cm, also when the document says "preferably". */
  minHeightCm: number | null;
  /** `left` / `right` only when the document makes it exclusive; otherwise `any`. */
  foot: 'left' | 'right' | 'any';
  euOnly: boolean;
  /** Maximum net monthly salary in EUR, null when the document does not say. */
  salaryMaxMonthlyEur: number | null;
  /** Transfer fee budget in EUR (0 = free / no fee), null when the document does not say. */
  transferFeeEur: number | null;
  /** Short English summary: role + key must-haves, plus any preference not captured by a field. */
  notes: string;
}

export interface ExtractedRequestDocument {
  clubName: string;
  clubCountry: string | null;
  positions: ExtractedPosition[];
  /** Position labels found in the document that the app has no matching position for. */
  skippedPositions: string[];
}

const POSITION_ALIASES: Record<string, string> = {
  ST: 'CF', CF: 'CF', FW: 'CF', STRIKER: 'CF',
  CAM: 'AM', AM: 'AM', CDM: 'DM', DM: 'DM', DMF: 'DM',
  CM: 'CM', LW: 'LW', RW: 'RW', SS: 'SS',
  CB: 'CB', LB: 'LB', RB: 'RB', GK: 'GK',
};

const toInt = (v: unknown, min: number, max: number): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN;
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  return r >= min && r <= max ? r : null;
};

const toMoney = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};

/** Cleans Gemini's JSON into a safe, typed shape. Unknown positions are listed in `skippedPositions`. */
export function normalizeExtractedDocument(raw: unknown, allowedPositions: string[]): ExtractedRequestDocument {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const clubName = typeof obj.clubName === 'string' ? obj.clubName.trim() : '';
  const clubCountry = typeof obj.clubCountry === 'string' && obj.clubCountry.trim() ? obj.clubCountry.trim() : null;
  const list = Array.isArray(obj.positions) ? obj.positions : [];

  const positions: ExtractedPosition[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    const label = typeof p.position === 'string' ? p.position.trim() : '';
    if (!label) continue;
    const code = POSITION_ALIASES[label.toUpperCase()] ?? label.toUpperCase();
    if (!allowedPositions.includes(code)) { skipped.push(label); continue; }
    if (seen.has(code)) continue;
    seen.add(code);

    let minAge = toInt(p.minAge, 14, 45);
    let maxAge = toInt(p.maxAge, 14, 45);
    if (minAge && maxAge && minAge > maxAge) [minAge, maxAge] = [maxAge, minAge];

    const foot = typeof p.foot === 'string' ? p.foot.toLowerCase() : 'any';
    positions.push({
      position: code,
      minAge,
      maxAge,
      minHeightCm: toInt(p.minHeightCm, 150, 215),
      foot: foot === 'left' || foot === 'right' ? foot : 'any',
      euOnly: p.euOnly === true,
      salaryMaxMonthlyEur: toMoney(p.salaryMaxMonthlyEur),
      transferFeeEur: toMoney(p.transferFeeEur),
      notes: typeof p.notes === 'string' ? p.notes.trim().slice(0, 700) : '',
    });
  }

  return { clubName, clubCountry, positions, skippedPositions: skipped };
}

// ── Mapping onto the app's option lists ─────────────────────────────────────

/**
 * Parses an option label like ">5", "6-10", "100+", "<200", "900k-1m", "1-1.5m"
 * into [lowEur, highEur]. Numbers without a unit use the unit written on the other
 * end of the range, otherwise `defaultUnit` (both lists are in thousands by default).
 */
export function parseOptionRange(option: string, defaultUnit: 'k' | 'm' = 'k'): [number, number] | null {
  const s = option.toLowerCase().replace(/[\s€]/g, '');
  const matches = Array.from(s.matchAll(/(\d+(?:\.\d+)?)([km])?/g));
  if (matches.length === 0) return null;
  const lastUnit = [...matches].reverse().find((m) => m[2])?.[2] as 'k' | 'm' | undefined;
  const values = matches.map((m) => {
    const unit = (m[2] as 'k' | 'm' | undefined) ?? lastUnit ?? defaultUnit;
    return parseFloat(m[1]) * (unit === 'm' ? 1_000_000 : 1_000);
  });
  if (s.startsWith('<') || s.startsWith('>')) return [0, values[0]];
  if (s.endsWith('+')) return [values[0], Infinity];
  if (values.length >= 2) return [values[0], values[1]];
  return null;
}

/** Smallest option whose upper bound covers `eur`. Null when nothing fits. */
function pickByUpperBound(eur: number, options: string[]): string | null {
  const parsed = options
    .map((opt) => ({ opt, range: parseOptionRange(opt) }))
    .filter((x): x is { opt: string; range: [number, number] } => x.range !== null)
    .sort((a, b) => a.range[1] - b.range[1] || a.range[0] - b.range[0]);
  return parsed.find((x) => x.range[1] >= eur)?.opt ?? null;
}

/** "Up to €10K net / month" → the salary option that contains 10K. Null when not in the document. */
export function mapSalaryOption(monthlyEur: number | null, options: string[]): string | null {
  if (monthlyEur === null || monthlyEur <= 0) return null;
  return pickByUpperBound(monthlyEur, options);
}

/** €0 / free → the "Free" option; a budget → the smallest fee option that covers it. Null when not in the document. */
export function mapFeeOption(feeEur: number | null, options: string[]): string | null {
  if (feeEur === null) return null;
  if (feeEur === 0) return options.find((o) => /free/i.test(o)) ?? null;
  const paid = options.filter((o) => !/free/i.test(o));
  return pickByUpperBound(feeEur, paid);
}

/** Lower-case, no accents, no punctuation, so "FK Žalgiris Vilnius" matches "FK Zalgiris Vilnius". */
export function normalizeClubName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Search terms to try, most specific first (full name, unaccented, without a leading FK/FC/SC...). */
export function clubSearchVariants(name: string): string[] {
  const plain = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const noPrefix = plain.replace(/^(fk|fc|sc|cf|ac|as|sk|nk|kf|ks)\s+/i, '').trim();
  return Array.from(new Set([name.trim(), plain, noPrefix].filter((s) => s.length >= 2)));
}
