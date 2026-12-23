/**
 * Parser for Football Manager player exports (FM "Export to CSV", Genie Scout, FM Scout, FM Inside dumps).
 * Header names are matched through aliases, so column order and extra columns do not matter.
 * Pure (no I/O) so it is shared by the import script and the tests.
 */
import type { FmPlayer } from './fmEasySearch';
import { normalizeText } from './fmEasySearch';

/** Split text into rows of cells. Handles quotes, escaped quotes, CRLF and `,` `;` or tab delimiters. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const delim = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0];

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQ = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else inQ = false;
      } else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

const ALIASES: Record<string, string[]> = {
  fmId: ['uid', 'id', 'unique id', 'player id'],
  name: ['name', 'player', 'player name', 'full name'],
  age: ['age'],
  club: ['club', 'team', 'current club'],
  nationality: ['nat', 'nation', 'nationality'],
  position: ['position', 'positions', 'pos', 'best pos', 'best position'],
  ca: ['ca', 'current ability', 'current', 'cur ability'],
  pa: ['pa', 'potential ability', 'potential', 'pot ability'],
  height: ['height', 'height cm', 'hgt'],
  leftFoot: ['left foot', 'lf', 'left'],
  rightFoot: ['right foot', 'rf', 'right'],
  foot: ['foot', 'preferred foot', 'footedness'],
  value: ['value', 'market value', 'transfer value'],
  contract: ['contract', 'contract expires', 'contract end', 'expires', 'contract until', 'contract expiry'],
  url: ['url', 'fminside url', 'link'],
};

/** FM position string ("D (RC), WB (R), M (C)") -> our codes. Plain codes ("CB", "ST") are accepted too. */
export function parseFmPositions(raw: string): string[] {
  const out = new Set<string>();
  const add = (p: string) => out.add(p);
  for (const part of raw.split(/[,/]/).map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^([A-Za-z]+)\s*(?:\(([A-Za-z]+)\))?$/);
    if (!m) continue;
    const grp = m[1].toUpperCase();
    const sides = (m[2] || '').toUpperCase();
    if (grp === 'GK') add('GK');
    else if (grp === 'D') {
      if (!sides || sides.includes('C')) add('CB');
      if (sides.includes('L')) add('LB');
      if (sides.includes('R')) add('RB');
    } else if (grp === 'WB') {
      if (!sides || sides.includes('L')) add('LB');
      if (!sides || sides.includes('R')) add('RB');
    } else if (grp === 'DM') add('DM');
    else if (grp === 'M') {
      if (!sides || sides.includes('C')) add('CM');
      if (sides.includes('L')) add('LM');
      if (sides.includes('R')) add('RM');
    } else if (grp === 'AM') {
      if (!sides || sides.includes('C')) add('AM');
      if (sides.includes('L')) add('LW');
      if (sides.includes('R')) add('RW');
    } else if (grp === 'ST') add('CF');
    else if (['CB', 'LB', 'RB', 'CM', 'LM', 'RM', 'LW', 'RW', 'SS', 'CF', 'AM', 'ST'].includes(grp)) add(grp === 'ST' ? 'CF' : grp);
  }
  return Array.from(out);
}

/** "€1.5M", "1,500,000", "€750K", "£2M" -> euros. Ranges ("€1M - €2M") use the upper end. */
export function parseMoney(raw: string): number | undefined {
  const parts = raw.split(/\s+-\s+|\sto\s/i);
  const s = parts[parts.length - 1].replace(/[€$£,\s]/g, '').toLowerCase();
  const m = s.match(/^([\d.]+)(k|m|b)?/);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return undefined;
  const mult = m[2] === 'b' ? 1e9 : m[2] === 'm' ? 1e6 : m[2] === 'k' ? 1e3 : 1;
  return Math.round(n * mult);
}

/** FM ability: dynamic potential comes as "-65" or "50-65". Use the upper bound. */
function parseAbility(raw: string): number | undefined {
  const nums = raw.match(/\d+/g);
  if (!nums) return undefined;
  return Math.max(...nums.map(Number));
}

function parseFoot(left: string | undefined, right: string | undefined, single: string | undefined): FmPlayer['foot'] {
  if (single) {
    const s = single.toLowerCase();
    if (s.includes('either') || s.includes('both')) return 'both';
    if (s.startsWith('left')) return 'left';
    if (s.startsWith('right')) return 'right';
  }
  const l = left ? parseInt(left, 10) : NaN;
  const r = right ? parseInt(right, 10) : NaN;
  if (Number.isFinite(l) && Number.isFinite(r)) {
    // FM foot ratings are 1-20 (or 0-100 on FMInside). Both strong = two-footed.
    const scale = Math.max(l, r) > 20 ? 100 : 20;
    const strong = scale * 0.7;
    if (l >= strong && r >= strong) return 'both';
    return l > r ? 'left' : 'right';
  }
  return undefined;
}

export interface ParsedFmCsv {
  players: FmPlayer[];
  skipped: { line: number; reason: string }[];
  missingColumns: string[];
}

export function parseFmPlayersCsv(text: string, opts: { minCa?: number; minPa?: number } = {}): ParsedFmCsv {
  const rows = parseCsv(text);
  if (rows.length < 2) return { players: [], skipped: [], missingColumns: ['name', 'age', 'ca', 'pa'] };

  const header = rows[0].map((h) => normalizeText(h));
  const col: Record<string, number> = {};
  for (const [key, names] of Object.entries(ALIASES)) {
    const idx = header.findIndex((h) => names.includes(h));
    if (idx >= 0) col[key] = idx;
  }
  const missingColumns = ['name', 'age', 'ca', 'pa', 'position'].filter((k) => col[k] === undefined);
  if (missingColumns.some((k) => ['name', 'age', 'ca', 'pa'].includes(k))) return { players: [], skipped: [], missingColumns };

  const get = (r: string[], k: string) => (col[k] !== undefined ? (r[col[k]] ?? '').trim() : '');
  const players: FmPlayer[] = [];
  const skipped: ParsedFmCsv['skipped'] = [];
  const seen = new Set<string>();

  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const name = get(r, 'name');
    const age = parseInt(get(r, 'age'), 10);
    const ca = parseAbility(get(r, 'ca'));
    const pa = parseAbility(get(r, 'pa'));
    if (!name || !Number.isFinite(age) || ca == null || pa == null) { skipped.push({ line, reason: 'missing name/age/CA/PA' }); return; }
    const paFinal = Math.max(pa, ca);
    // Keep a player who clears either bar (good now, or good later).
    if (opts.minCa != null || opts.minPa != null) {
      const keep = (opts.minCa != null && ca >= opts.minCa) || (opts.minPa != null && paFinal >= opts.minPa);
      if (!keep) return;
    }

    const club = get(r, 'club');
    const fmId = get(r, 'fmId');
    const id = (fmId || `${normalizeText(name)}_${age}_${normalizeText(club)}`).replace(/\s+/g, '_').slice(0, 120);
    if (seen.has(id)) { skipped.push({ line, reason: `duplicate id ${id}` }); return; }
    seen.add(id);

    const h = parseInt(get(r, 'height').replace(/[^\d]/g, ''), 10);
    const contractRaw = get(r, 'contract');
    const yearMatch = contractRaw.match(/(19|20)\d{2}/);
    const value = get(r, 'value') ? parseMoney(get(r, 'value')) : undefined;
    const p: FmPlayer = {
      id,
      name,
      age,
      club,
      nationality: get(r, 'nationality'),
      positions: parseFmPositions(get(r, 'position')),
      ca,
      pa: paFinal,
    };
    if (Number.isFinite(h) && h > 100 && h < 230) p.heightCm = h;
    const foot = parseFoot(get(r, 'leftFoot'), get(r, 'rightFoot'), get(r, 'foot'));
    if (foot) p.foot = foot;
    if (value != null) p.valueEur = value;
    if (yearMatch) p.contractYear = parseInt(yearMatch[0], 10);
    const url = get(r, 'url');
    if (url.startsWith('http')) p.fminsideUrl = url;
    players.push(p);
  });
  return { players, skipped, missingColumns };
}
