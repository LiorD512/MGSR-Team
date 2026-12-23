/**
 * Server-only: search FMInside live (fminside.net/players) with the FM Easy Search form.
 *
 * Works from a residential IP (your localhost). Cloudflare blocks datacenter IPs, so on Vercel it will
 * usually fail with `blocked`.
 *
 * How: GET /players (cookie + the filter form) -> POST update_filter.php with the filter fields ->
 * GET generate-player-table.php. The filter field NAMES are discovered from the live form at runtime
 * (heuristic mapping below). Every condition that could not be mapped is applied locally on the parsed rows,
 * so results stay correct, only less complete. `debug` reports what was mapped.
 */
import * as cheerio from 'cheerio';
import { matchesFmForm, normalizeText, sortFmPlayers, type FmPlayer, type FmSearchForm } from './fmEasySearch';

const BASE = 'https://fminside.net';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const HEADERS: Record<string, string> = { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' };
const MAX_DETAIL_FETCHES = 30;
const DETAIL_DELAY_MS = 700;

export class FmInsideBlockedError extends Error {
  constructor(status: number) {
    super(`FMInside blocked the request (HTTP ${status}). Cloudflare blocks datacenter IPs: run the app on your own machine.`);
  }
}

export interface FilterField { name: string; type: string; label: string; options?: { value: string; label: string }[] }

export interface LiveDebug {
  fields: number;
  /** Conditions sent to FMInside as filter fields: concept -> `field=value`. */
  sent: Record<string, string>;
  /** Conditions FMInside could not filter on; applied locally. */
  local: string[];
  rowsParsed: number;
  detailFetched: number;
  /** Raw first row HTML, to adjust the parser if FMInside changes its markup. */
  sampleRow?: string;
}

/* ─── cookies ─── */
function cookiesOf(res: Response): string[] {
  const h = res.headers as Headers & { getSetCookie?: () => string[] };
  const raw = typeof h.getSetCookie === 'function' ? h.getSetCookie() : [res.headers.get('set-cookie') || ''];
  return raw.map((c) => c.split(';')[0].trim()).filter((c) => c.includes('='));
}
function mergeCookies(...lists: string[][]): string {
  const m = new Map<string, string>();
  for (const l of lists) for (const c of l) m.set(c.slice(0, c.indexOf('=')), c);
  return Array.from(m.values()).join('; ');
}

async function get(url: string, cookie: string, timeout = 15000): Promise<Response> {
  const res = await fetch(url, { headers: { ...HEADERS, ...(cookie ? { Cookie: cookie } : {}) }, cache: 'no-store', signal: AbortSignal.timeout(timeout) });
  if (res.status === 403 || res.status === 503 || res.status === 429) throw new FmInsideBlockedError(res.status);
  return res;
}

/* ─── filter form discovery ─── */
export function parseFilterFields(html: string): FilterField[] {
  const $ = cheerio.load(html);
  const fields: FilterField[] = [];
  $('input[name], select[name]').each((_, el) => {
    const $el = $(el);
    const name = $el.attr('name') || '';
    if (!name) return;
    const id = $el.attr('id');
    const label = (id ? $(`label[for="${id}"]`).first().text() : '') || $el.closest('label').text() || $el.attr('placeholder') || $el.attr('title') || '';
    const f: FilterField = { name, type: $el.is('select') ? 'select' : ($el.attr('type') || 'text'), label: label.replace(/\s+/g, ' ').trim() };
    if (f.type === 'select') {
      f.options = $el.find('option').map((__, o) => ({ value: $(o).attr('value') ?? '', label: $(o).text().replace(/\s+/g, ' ').trim() })).get();
    }
    fields.push(f);
  });
  return fields;
}

const hay = (f: FilterField) => `${f.name} ${f.label}`.toLowerCase().replace(/[\[\]_\-]/g, ' ');

function findField(fields: FilterField[], must: RegExp[], bounds?: 'min' | 'max'): FilterField | undefined {
  const minRe = /\b(min|from|gte|low|start)\b/;
  const maxRe = /\b(max|to|lte|high|end|until)\b/;
  return fields.find((f) => {
    const h = hay(f);
    if (!must.every((r) => r.test(h))) return false;
    if (bounds === 'min') return minRe.test(h) && !maxRe.test(h);
    if (bounds === 'max') return maxRe.test(h) && !minRe.test(h);
    return true;
  });
}

const POSITION_WORDS: Record<string, string[]> = {
  GK: ['gk', 'goalkeeper'],
  CB: ['d c', 'dc', 'centre back', 'center back', 'central defender', 'cb'],
  LB: ['d l', 'dl', 'left back', 'wb l', 'lb'],
  RB: ['d r', 'dr', 'right back', 'wb r', 'rb'],
  DM: ['dm', 'defensive midfielder', 'defensive midfield'],
  CM: ['m c', 'mc', 'central midfielder', 'centre midfield', 'cm'],
  AM: ['am c', 'amc', 'attacking midfielder', 'am'],
  LW: ['am l', 'aml', 'left winger', 'lw'],
  RW: ['am r', 'amr', 'right winger', 'rw'],
  CF: ['st', 'striker', 'forward', 'cf'],
};

function pickOption(f: FilterField, words: string[]): string | null {
  for (const o of f.options ?? []) {
    const l = normalizeText(o.label);
    const v = normalizeText(o.value);
    if (words.some((w) => l === w || v === w)) return o.value;
  }
  for (const o of f.options ?? []) {
    const l = normalizeText(o.label);
    if (words.some((w) => w.length > 3 && l.includes(w))) return o.value;
  }
  return null;
}

export function mapFormToFilter(form: FmSearchForm, fields: FilterField[]): { body: Record<string, string>; sent: Record<string, string>; local: string[] } {
  const body: Record<string, string> = {};
  const sent: Record<string, string> = {};
  const local: string[] = [];
  const put = (concept: string, f: FilterField | undefined, value: string | null) => {
    if (!f || value == null) { local.push(concept); return; }
    body[f.name] = value;
    sent[concept] = `${f.name}=${value}`;
  };
  const num = (concept: string, v: string, f: FilterField | undefined) => { if (v.trim()) put(concept, f, v.trim()); };

  num('minAge', form.minAge, findField(fields, [/age/], 'min'));
  num('maxAge', form.maxAge, findField(fields, [/age/], 'max'));
  num('minCa', form.minCa, findField(fields, [/\b(ca|current)\b/], 'min'));
  num('minPa', form.minPa, findField(fields, [/\b(pa|potential)\b/], 'min'));
  if (form.position) {
    const f = findField(fields, [/pos/]);
    put('position', f, f ? pickOption(f, POSITION_WORDS[form.position] ?? [form.position.toLowerCase()]) : null);
  }
  if (form.nationality.trim()) {
    const f = findField(fields, [/nation|country/]);
    put('nationality', f, f?.options ? pickOption(f, [normalizeText(form.nationality)]) : f ? form.nationality.trim() : null);
  }
  // No FMInside filter exists (or is mapped) for these: always applied locally.
  if (form.maxValue) local.push('maxValue');
  if (form.minHeight || form.maxHeight) local.push('height');
  if (form.foot) local.push('foot');
  if (form.contractUntil) local.push('contractUntil');
  return { body, sent, local };
}

/* ─── row parsing ─── */
const POS_RE = /(?<![A-Za-z])(GK|D\s*\([RLC]+\)|WB\s*\([RLC]+\)|DM|M\s*\([RLC]+\)|AM\s*\([RLC]+\)|ST(?:\s*\(C\))?|CB|LB|RB|CM|LM|RM|LW|RW|CF|SS)(?![A-Za-z])/g;

export function parseRows(html: string): { players: Partial<FmPlayer>[]; sampleRow?: string } {
  const $ = cheerio.load(html);
  const out: Partial<FmPlayer>[] = [];
  let sampleRow: string | undefined;
  const seen = new Set<string>();
  $('a[href*="/players/"]').each((_, a) => {
    const href = $(a).attr('href') || '';
    const m = href.match(/\/players\/\d+-fm-\d+\/(\d+)-([^/?#"]+)/);
    if (!m || seen.has(m[1])) return;
    seen.add(m[1]);
    const row = $(a).closest('tr, li, .player, .row');
    const scope = row.length ? row : $(a).parent();
    sampleRow ??= $.html(scope).slice(0, 1500);
    // Tags -> spaces so adjacent cells do not glue together ("19D (C)").
    const text = ($.html(scope) || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const name = ($(a).attr('title') || $(a).text() || '').trim() || m[2].split('-').map((w) => w[0]?.toUpperCase() + w.slice(1)).join(' ');
    const ageTxt = scope.find('.age, td.age, li.age').first().text().trim() || (text.match(/\b(1[5-9]|[2-4]\d)\b/) ?? [])[1];
    const cards = scope.find('.card').map((__, c) => parseInt($(c).text(), 10)).get().filter((n) => Number.isFinite(n));
    const positions = Array.from(new Set((text.match(POS_RE) ?? []).map((p) => p.replace(/\s+/g, ' '))));
    const club = scope.find('a[href*="/clubs/"], .club').first().text().trim() || (text.match(/\[([^\]]+)\]/) ?? [])[1] || '';
    const nat = scope.find('a[href*="nation"], img[title], .nation').first().attr('title') || scope.find('a[href*="nation"], .nation').first().text().trim() || '';
    const p: Partial<FmPlayer> = {
      id: m[1],
      name,
      age: ageTxt ? parseInt(ageTxt, 10) : undefined,
      club,
      nationality: nat,
      positions: parsePositions(positions),
      fminsideUrl: `${BASE}${href.startsWith('/') ? href : `/${href}`}`,
    };
    if (cards.length >= 2) { p.ca = cards[0]; p.pa = Math.max(cards[0], cards[1]); }
    out.push(p);
  });
  return { players: out, sampleRow };
}

function parsePositions(raw: string[]): string[] {
  const set = new Set<string>();
  for (const r of raw) {
    const m = r.match(/^([A-Z]+)\s*(?:\(([RLC]+)\))?$/);
    if (!m) continue;
    const g = m[1], s = m[2] ?? '';
    if (g === 'GK') set.add('GK');
    else if (g === 'D') { if (!s || s.includes('C')) set.add('CB'); if (s.includes('L')) set.add('LB'); if (s.includes('R')) set.add('RB'); }
    else if (g === 'WB') { if (!s || s.includes('L')) set.add('LB'); if (!s || s.includes('R')) set.add('RB'); }
    else if (g === 'M') { if (!s || s.includes('C')) set.add('CM'); if (s.includes('L')) set.add('LM'); if (s.includes('R')) set.add('RM'); }
    else if (g === 'AM') { if (!s || s.includes('C')) set.add('AM'); if (s.includes('L')) set.add('LW'); if (s.includes('R')) set.add('RW'); }
    else if (g === 'ST') set.add('CF');
    else set.add(g);
  }
  return Array.from(set);
}

/** CA/PA (and height/foot) from a player detail page. */
export function parseDetail(html: string): Partial<FmPlayer> {
  const out: Partial<FmPlayer> = {};
  const ab = html.match(/class="meta"[^>]*>[\s\S]*?<span[^>]*class="[^"]*card[^"]*"[^>]*>(\d{1,3})<\/span>\s*<span[^>]*class="[^"]*card[^"]*"[^>]*>(\d{1,3})<\/span>/i);
  const dyn = html.match(/class="meta"[^>]*>[\s\S]*?<span[^>]*class="[^"]*card[^"]*"[^>]*>(\d{1,3})<\/span>\s*<span[^>]*data-title="Potential between (\d+) and (\d+)/i);
  if (dyn) { out.ca = +dyn[1]; out.pa = Math.max(+dyn[2], +dyn[3]); }
  else if (ab) { out.ca = +ab[1]; out.pa = Math.max(+ab[1], +ab[2]); }
  const h = html.match(/Height<\/span><span class="value">(\d+)\s*CM/i);
  if (h) out.heightCm = +h[1];
  const l = html.match(/Left foot<\/span><span class="value"><span[^>]*>(\d{1,3})</i);
  const r = html.match(/Right foot<\/span><span class="value"><span[^>]*>(\d{1,3})</i);
  if (l && r) {
    const a = +l[1], b = +r[1];
    out.foot = a >= 70 && b >= 70 ? 'both' : a > b ? 'left' : 'right';
  }
  return out;
}

/* ─── main ─── */
export async function searchFmInsideLive(form: FmSearchForm, limit = 60): Promise<{ players: FmPlayer[]; total: number; debug: LiveDebug }> {
  const init = await get(`${BASE}/players`, '');
  if (!init.ok) throw new Error(`FMInside /players returned HTTP ${init.status}`);
  const initCookies = cookiesOf(init);
  const fields = parseFilterFields(await init.text());
  const { body, sent, local } = mapFormToFilter(form, fields);

  const upd = await fetch(`${BASE}/resources/inc/ajax/update_filter.php`, {
    method: 'POST',
    headers: { ...HEADERS, Cookie: mergeCookies(initCookies), 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest', Referer: `${BASE}/players` },
    body: new URLSearchParams({ page: 'players', database_version: '7', gender: '-1', ...body }).toString(),
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  if (upd.status === 403 || upd.status === 503) throw new FmInsideBlockedError(upd.status);
  const cookie = mergeCookies(initCookies, cookiesOf(upd));

  const tableRes = await get(`${BASE}/beheer/modules/players/resources/inc/frontend/generate-player-table.php?ajax_request=1`, cookie);
  if (!tableRes.ok) throw new Error(`FMInside player table returned HTTP ${tableRes.status}`);
  const { players: rows, sampleRow } = parseRows(await tableRes.text());

  // Rows without CA/PA need the detail page (limited + throttled).
  let detailFetched = 0;
  for (const r of rows) {
    if (r.ca != null && r.pa != null) continue;
    if (detailFetched >= MAX_DETAIL_FETCHES || !r.fminsideUrl) break;
    detailFetched++;
    try {
      const res = await get(r.fminsideUrl, cookie, 12000);
      if (res.ok) Object.assign(r, parseDetail(await res.text()));
    } catch (e) {
      if (e instanceof FmInsideBlockedError) throw e;
    }
    await new Promise((res) => setTimeout(res, DETAIL_DELAY_MS));
  }

  const complete = rows.filter((r): r is FmPlayer => !!r.name && r.age != null && !Number.isNaN(r.age) && r.ca != null && r.pa != null)
    .map((r) => ({ ...r, club: r.club ?? '', nationality: r.nationality ?? '', positions: r.positions ?? [] }) as FmPlayer);
  const matched = sortFmPlayers(complete.filter((p) => matchesFmForm(p, form)));
  return {
    players: matched.slice(0, limit),
    total: matched.length,
    debug: { fields: fields.length, sent, local, rowsParsed: rows.length, detailFetched, sampleRow },
  };
}

/** For the probe script: the raw filter schema of fminside.net/players. */
export async function probeFmInside(): Promise<FilterField[]> {
  const res = await get(`${BASE}/players`, '');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseFilterFields(await res.text());
}
