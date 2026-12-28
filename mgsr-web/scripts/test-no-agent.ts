/**
 * No-Agent Radar checks. No network, no Firebase.
 *   npx tsx scripts/test-no-agent.ts
 */
import assert from 'node:assert/strict';
import { classifyAgentText, readAgentFromHtml } from '../src/lib/noAgent/agentStatus';
import { buildRecipes, candidateFromCache, expiryYears, inWindow, parseContractDate, sweepCountries } from '../src/lib/noAgent/pools';
import { isDue, isPausedForYield, runScan } from '../src/lib/noAgent/scan';
import { readProfileFacts } from '../src/lib/noAgent/agentStatus';
import { toMatchPlayer } from '../src/lib/noAgent/matchPlayer';
import { evaluateMatch, resolveWeights, type MatchContext, type MatchRequest } from '../src/lib/matching/engine';
import type { NoAgentPlayer } from '../src/lib/noAgent/types';
import { attrOf, compare, matches, positionGroup, type Filters, type FilterRow } from '../src/lib/noAgent/filters';
import { makeProxyTransport } from '../src/lib/noAgent/transport';
import { isAllowedProxyTarget } from '../src/lib/tmProxyPolicy';
import { dayNumber, memoryStore, statusCode } from '../src/lib/noAgent/store';
import type { TmSearchFilters, TmSearchPlayer, TmSearchResult } from '../src/lib/tmAdvancedSearch';

let passed = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}\n`, e);
    process.exitCode = 1;
  }
};

// Profile pages: only the parts the reader looks at. Agent markup copied from real TM profiles.
const INFO = (agentHtml: string, withTable = true) => `<html><body>
${withTable ? `<span class="info-table__content info-table__content--regular">Date of birth/Age:</span><span class="info-table__content info-table__content--bold">Jan 1, 2000</span>
<span class="info-table__content info-table__content--regular">Height:</span><span class="info-table__content info-table__content--bold">1,80 m</span>
<span class="info-table__content info-table__content--regular">Foot:</span><span class="info-table__content info-table__content--bold">left</span>
<span class="info-table__content info-table__content--regular">Citizenship:</span><span class="info-table__content info-table__content--bold">Spain</span>
<span class="info-table__content info-table__content--regular">Current club:</span><span class="info-table__content info-table__content--bold"><a href="/fc-test/startseite/verein/12" title="FC Test">FC Test</a></span>
<span class="info-table__content info-table__content--regular">Contract expires:</span><span class="info-table__content info-table__content--bold">30/06/2026</span>` : ''}
${agentHtml}
<div class="widget"><span class="info-table__content--regular2">Player agents</span></div>
</body></html>`;
const AGENT_ROW = (inner: string) =>
  `<span class="info-table__content info-table__content--regular">Player agent:</span><span class="info-table__content info-table__content--bold info-table__content--flex">${inner}</span>`;

(async () => {
  await test('real agency link is has_agent', () => {
    const r = readAgentFromHtml(INFO(AGENT_ROW('<a onclick="x" href="/orizon-sports-management/beraterfirma/berater/15206">Orizon Sports</a> <img alt="verified">')));
    assert.equal(r.status, 'has_agent');
    assert.equal(r.agencyUrl, 'https://www.transfermarkt.com/orizon-sports-management/beraterfirma/berater/15206');
  });
  await test('"Relatives" without link is family', () => {
    assert.equal(readAgentFromHtml(INFO(AGENT_ROW('<span onclick="x">Relatives</span>'))).status, 'family');
  });
  await test('"no agent" row is no_agent and keeps the text', () => {
    const r = readAgentFromHtml(INFO(AGENT_ROW('<span onclick="x">no agent</span>')));
    assert.equal(r.status, 'no_agent');
    assert.equal(r.raw, 'no agent');
  });
  await test('missing row with a rendered table is blank', () => {
    assert.equal(readAgentFromHtml(INFO('')).status, 'blank');
  });
  await test('missing row on a partial page is unknown, never blank', () => {
    assert.equal(readAgentFromHtml(INFO('', false)).status, 'unknown');
  });
  await test('an agency whose name says "Family" stays has_agent because it links to an agency page', () => {
    assert.equal(readAgentFromHtml(INFO(AGENT_ROW('<a href="/family-sports/beraterfirma/berater/9">Family Sports</a>'))).status, 'has_agent');
  });
  await test('"Player agents" widget is not the info row', () => {
    assert.equal(readAgentFromHtml(INFO('')).raw, '');
  });
  await test('text classification across languages', () => {
    for (const t of ['no agent', 'No Agent', 'without agent', 'Ohne Berater', 'sans agent', 'Sin agente', 'Senza procuratore', 'sem agente'])
      assert.equal(classifyAgentText(t), 'no_agent', t);
    for (const t of ['Relatives', 'relative', 'Familie', 'Famille', 'Familiares', 'Famiglia']) assert.equal(classifyAgentText(t), 'family', t);
    for (const t of ['', '-', '–', 'unknown', 'n/a']) assert.equal(classifyAgentText(t), 'blank', JSON.stringify(t));
    assert.equal(classifyAgentText('John Smith'), 'has_agent');
    assert.equal(classifyAgentText('Relatives', true), 'has_agent');
  });

  await test('contract dates', () => {
    assert.equal(parseContractDate('Jun 30, 2026'), Date.UTC(2026, 5, 30, 12));
    assert.equal(parseContractDate('30.06.2026'), Date.UTC(2026, 5, 30, 12));
    assert.equal(parseContractDate('31/12/2028'), Date.UTC(2028, 11, 31, 12));
    assert.equal(parseContractDate('-'), null);
    assert.equal(parseContractDate(undefined), null);
  });
  await test('expiry years follow the summer window', () => {
    assert.deepEqual(expiryYears(new Date(Date.UTC(2026, 2, 1))), { soon: 2026, next: 2027 });
    assert.deepEqual(expiryYears(new Date(Date.UTC(2026, 6, 1))), { soon: 2027, next: 2028 });
  });
  await test('recipes: unique keys, five new pools, free agents first, finer slices only under a parent', () => {
    const r = buildRecipes(new Date(Date.UTC(2026, 2, 1)));
    assert.equal(new Set(r.map((x) => x.key)).size, r.length);
    assert.deepEqual(new Set(r.map((x) => x.pool)), new Set(['free_agents', 'expiring_soon', 'expiring_next', 'country_sweep', 'market_sweep']));
    assert.equal(r[0].pool, 'free_agents');
    assert.ok(r.filter((x) => x.pool === 'free_agents').every((x) => x.filters.freeAgentsOnly));
    assert.ok(r.filter((x) => x.pool === 'expiring_soon').every((x) => x.filters.contractYear === 2026));
    assert.ok(r.every((x) => (x.filters.minValue ?? 0) >= 100_000), 'nothing below the EUR 100K floor');
    assert.ok(r.every((x) => (x.filters.minAge ?? 0) >= 16));
    const keys = new Set(r.map((x) => x.key));
    for (const x of r) if (x.parent) assert.ok(keys.has(x.parent), `${x.key} has a parent`);
    // a parent always comes before its children, so its hit count is known by then
    r.forEach((x, i) => { if (x.parent) assert.ok(r.findIndex((y) => y.key === x.parent) < i); });
  });
  await test('country sweep resolves every country id and slices nationality > position > age', () => {
    const c = sweepCountries();
    assert.ok(c.length >= 85, `resolved ${c.length}`);
    assert.ok(c.some((x) => x.name === 'Israel'));
    const r = buildRecipes(new Date(Date.UTC(2026, 2, 1))).filter((x) => x.pool === 'country_sweep');
    const brazil = r.filter((x) => x.key.startsWith('country_sweep:26'));
    assert.equal(brazil.length, 1 + 10 * (1 + 3));
    assert.equal(brazil[0].filters.countryId, 26);
    assert.equal(brazil[0].filters.position, undefined);
    assert.ok(brazil.slice(1).every((x) => x.filters.position));
    assert.ok(r.every((x) => x.filters.minValue === 100_000 && x.filters.maxValue === 150_000));
  });
  await test('market window', () => {
    assert.equal(inWindow({ marketValueEur: 99_000, age: 25 }), false);
    assert.equal(inWindow({ marketValueEur: 100_000, age: 25 }), true);
    assert.equal(inWindow({ marketValueEur: 300_000, age: 25 }), true);
    assert.equal(inWindow({ marketValueEur: 9_000_000, age: 25 }), false);
    assert.equal(inWindow({ marketValueEur: 300_000, age: 40 }), false);
    assert.equal(inWindow({ marketValueEur: 0, age: 25 }), false);
  });
  await test('cached rows map to candidates', () => {
    const c = candidateFromCache({ playerUrl: 'https://www.transfermarkt.com/x/profil/spieler/42', playerName: 'X', playerAge: '24', marketValue: '€500k', clubJoinedName: 'Without Club' }, 'releases');
    assert.equal(c?.tmId, '42');
    assert.equal(c?.isFreeAgent, true);
    assert.equal(c?.club, null);
    assert.equal(c?.marketValueEur, 500_000);
  });
  await test('recheck windows', () => {
    const now = Date.UTC(2026, 3, 10);
    assert.equal(isDue(undefined, now), true);
    assert.equal(isDue([statusCode('blank'), dayNumber(now) - 13], now), false);
    assert.equal(isDue([statusCode('blank'), dayNumber(now) - 14], now), true);
    assert.equal(isDue([statusCode('has_agent'), dayNumber(now) - 30], now), false);
    assert.equal(isDue([statusCode('has_agent'), dayNumber(now) - 45], now), true);
    assert.equal(isDue([statusCode('unknown'), dayNumber(now) - 1], now), true);
  });

  // ── scan against fakes ──
  const NOW = Date.UTC(2026, 3, 10, 9);
  const row = (id: number, o: Partial<TmSearchPlayer> = {}): TmSearchPlayer => ({
    playerUrl: `https://www.transfermarkt.com/p${id}/profil/spieler/${id}`,
    playerName: `Player ${id}`, playerImage: '', playerPosition: 'CB', otherPositions: [], playerAge: '25', dateOfBirth: '',
    playerNationality: 'Spain', playerNationalities: ['Spain'], playerNationalityFlag: '', clubJoinedName: null, clubJoinedLogo: null,
    clubUrl: null, height: '', marketValue: '€500k', ...o,
  });
  const result = (players: TmSearchPlayer[]): TmSearchResult => ({ players, totalHits: players.length, page: 1, pageCount: 1, hasMore: false });
  const htmlFor = (kind: 'blank' | 'no_agent' | 'family' | 'agent' | 'partial') =>
    kind === 'blank' ? INFO('') : kind === 'partial' ? INFO('', false)
    : kind === 'no_agent' ? INFO(AGENT_ROW('<span>no agent</span>'))
    : kind === 'family' ? INFO(AGENT_ROW('<span>Relatives</span>'))
    : INFO(AGENT_ROW('<a href="/a/beraterfirma/berater/1">Agency</a>'));

  const makeDeps = (kinds: Record<string, Parameters<typeof htmlFor>[0] | 'error' | 'block'>, store = memoryStore(), searchRows?: TmSearchPlayer[]) => {
    const fetched: string[] = [];
    const deps = {
      store,
      now: () => NOW,
      sleep: async (_ms?: number) => {},
      searchPlayers: async (_filters?: TmSearchFilters) => result(searchRows ?? Object.keys(kinds).map((id) => row(+id))),
      fetchProfile: async (url: string) => {
        const id = url.match(/spieler\/(\d+)/)![1];
        fetched.push(id);
        const k = kinds[id] ?? 'agent';
        if (k === 'error') throw new Error('HTTP 404');
        if (k === 'block') throw new Error('TM circuit breaker open');
        return htmlFor(k);
      },
    };
    return { deps, fetched };
  };
  const OPTS = { profileBudget: 100, searchBudget: 1, maxMinutes: 5, skipExistingPools: true };

  await test('scan stores blank / no_agent / family and drops has_agent + partial', async () => {
    const store = memoryStore();
    const { deps } = makeDeps({ 1: 'blank', 2: 'no_agent', 3: 'family', 4: 'agent', 5: 'partial', 6: 'error' }, store);
    const run = await runScan(deps, OPTS);
    assert.deepEqual(Array.from(store.players.keys()).sort(), ['1', '2', '3']);
    assert.equal(store.players.get('2')!.agentStatus, 'no_agent');
    assert.equal(store.players.get('2')!.agentRaw, 'no agent');
    assert.equal(store.players.get('3')!.agentStatus, 'family');
    assert.equal(store.players.get('1')!.isFreeAgent, false);
    assert.equal(store.players.get('1')!.club, 'FC Test');
    assert.equal(store.players.get('1')!.contractEndsAt, Date.UTC(2026, 5, 30, 12));
    assert.equal(run.newlyFound, 3);
    assert.equal(run.unknown, 2);
    assert.equal(store.index.get('5')![0], statusCode('unknown'));
  });
  await test('scan skips roster players and out-of-window values', async () => {
    const store = memoryStore({ roster: ['1'] });
    const { deps, fetched } = makeDeps({}, store, [row(1), row(2, { marketValue: '€50k' }), row(3, { marketValue: '€20m' }), row(4)]);
    await runScan(deps, OPTS);
    assert.deepEqual(fetched, ['4']);
  });
  await test('scan does not re-read fresh players and re-reads due ones', async () => {
    const store = memoryStore();
    const first = makeDeps({ 1: 'blank' }, store);
    await runScan(first.deps, OPTS);
    const second = makeDeps({ 1: 'blank' }, store);
    await runScan(second.deps, OPTS);
    assert.equal(second.fetched.length, 0);
    const later = makeDeps({ 1: 'agent' }, store);
    later.deps.now = () => NOW + 15 * 86_400_000;
    const run = await runScan(later.deps, OPTS);
    assert.equal(store.players.has('1'), false);
    assert.equal(run.agentAppeared, 1);
  });
  await test('profile budget stops the run and the cursor resumes on the same recipe', async () => {
    const store = memoryStore();
    const many = Array.from({ length: 10 }, (_, i) => row(100 + i));
    const { deps } = makeDeps({}, store, many);
    const run = await runScan(deps, { ...OPTS, profileBudget: 4 });
    assert.equal(run.profilesChecked, 4);
    assert.equal(store.state.cursor, 0);
    const next = makeDeps({}, store, many);
    const run2 = await runScan(next.deps, { ...OPTS, profileBudget: 20 });
    assert.equal(next.fetched.length, 6);
    assert.equal(run2.recipesDone, 1);
    assert.equal(store.state.cursor, 1);
  });
  await test('a Transfermarkt block ends the run early without losing progress', async () => {
    const store = memoryStore();
    const { deps } = makeDeps({ 1: 'blank', 2: 'block', 3: 'blank' }, store);
    const run = await runScan(deps, OPTS);
    assert.match(run.stoppedEarly ?? '', /blocked/i);
    assert.equal(store.players.has('1'), true);
    assert.equal(store.players.has('3'), false);
    assert.ok(store.lastRun);
  });
  await test('a roster signing leaves the radar', async () => {
    const store = memoryStore();
    await runScan(makeDeps({ 1: 'blank' }, store).deps, OPTS);
    store.index.clear();
    const roster = memoryStore({ roster: ['1'] });
    roster.players = store.players;
    roster.index = store.index;
    await runScan(makeDeps({}, roster, []).deps, OPTS);
    assert.equal(roster.players.has('1'), false);
  });
  await test('existing pools feed the scan', async () => {
    const store = memoryStore({
      releases: [{ playerUrl: 'https://www.transfermarkt.com/r/profil/spieler/900', playerName: 'R', playerAge: '23', marketValue: '€400k', clubJoinedName: 'Without Club' }],
      contractFinishers: [{ playerUrl: 'https://www.transfermarkt.com/c/profil/spieler/901', playerName: 'C', playerAge: '27', marketValue: '€700k', clubJoinedName: 'FC Test', transferDate: 'Jun 30, 2026' }],
    });
    const { deps } = makeDeps({ 900: 'blank', 901: 'family' }, store, []);
    await runScan(deps, { ...OPTS, skipExistingPools: false });
    assert.deepEqual(store.players.get('900')!.pools, ['releases']);
    assert.deepEqual(store.players.get('901')!.pools, ['contract_finishers']);
  });

  await test('profile facts carry foot and height', () => {
    const f = readProfileFacts(INFO(AGENT_ROW('<span>no agent</span>')));
    assert.equal(f.foot, 'left');
    assert.equal(f.height, '1,80 m');
    assert.equal(f.club, 'FC Test');
  });
  await test('scan stores foot and height for requests to match on', async () => {
    const store = memoryStore();
    await runScan(makeDeps({ 1: 'blank' }, store).deps, OPTS);
    assert.equal(store.players.get('1')!.foot, 'left');
    assert.equal(store.players.get('1')!.height, '1,80 m');
  });
  await test('yield pause: only after enough samples, only while recent', () => {
    const now = Date.UTC(2026, 3, 10);
    assert.equal(isPausedForYield(undefined, now), false);
    assert.equal(isPausedForYield({ c: 10, o: 0, h: 250, t: now }, now), false, 'too few samples');
    assert.equal(isPausedForYield({ c: 40, o: 0, h: 250, t: now }, now), true);
    assert.equal(isPausedForYield({ c: 40, o: 10, h: 250, t: now }, now), false, 'productive');
    assert.equal(isPausedForYield({ c: 40, o: 0, h: 250, t: now - 31 * 86_400_000 }, now), false, 'pause expired');
  });
  await test('a recipe is paused and a finer slice is skipped when its parent was not capped', async () => {
    const store = memoryStore();
    const first = buildRecipes(new Date(NOW));
    const parent = first[0];
    const kids = first.filter((r) => r.parent === parent.key);
    assert.ok(kids.length === 3);
    // search returns 3 hits (< cap), so none of the age splits may run
    let searches = 0;
    const { deps } = makeDeps({}, store, [row(1), row(2), row(3)]);
    const orig = deps.searchPlayers;
    deps.searchPlayers = async (f?: TmSearchFilters) => { searches++; return orig(f); };
    const run = await runScan(deps, { ...OPTS, searchBudget: 4 });
    assert.equal(searches, 4, 'four base recipes ran, the 3 age splits of the first were skipped');
    assert.ok((run.recipesSkipped ?? 0) >= 3);
    assert.equal(store.yields[parent.key].h, 3);
  });
  await test('a capped parent unlocks its finer slices', async () => {
    const store = memoryStore();
    const parent = buildRecipes(new Date(NOW))[0];
    const hits = Array.from({ length: 50 }, (_, i) => row(500 + i));
    let calls: number[] = [];
    const { deps } = makeDeps({}, store, hits);
    deps.searchPlayers = async (f?: TmSearchFilters) => { calls.push(f?.minAge ?? 0); return { ...result(hits), totalHits: 250, hasMore: false, pageCount: 1 }; };
    await runScan(deps, { ...OPTS, searchBudget: 4, profileBudget: 500 });
    assert.equal(store.yields[parent.key].h, 250);
    assert.deepEqual(calls.slice(0, 4), [16, 16, 21, 26], 'parent (age 16 floor) then its three age splits');
  });
  await test('yield statistics count profiles read and open players per recipe', async () => {
    const store = memoryStore();
    const { deps } = makeDeps({ 1: 'blank', 2: 'agent', 3: 'agent', 4: 'family' }, store);
    await runScan(deps, OPTS);
    const key = buildRecipes(new Date(NOW))[0].key;
    assert.deepEqual([store.yields[key].c, store.yields[key].o], [4, 2]);
  });
  await test('a TM block waits and retries the same request, then continues', async () => {
    const store = memoryStore();
    let blocked = 0;
    const waits: number[] = [];
    const { deps } = makeDeps({ 1: 'blank', 2: 'blank' }, store);
    const orig = deps.fetchProfile;
    deps.fetchProfile = async (u) => { if (u.endsWith('/1') && blocked++ < 2) throw new Error('HTTP 202'); return orig(u); };
    deps.sleep = async (ms?: number) => { waits.push(ms ?? 0); };
    const run = await runScan(deps, OPTS);
    assert.deepEqual(waits, [45_000, 90_000]);
    assert.equal(run.blockWaits, 2);
    assert.equal(run.stoppedEarly, null);
    assert.equal(store.players.size, 2);
  });
  await test('a TM block that never clears stops the run after the retries', async () => {
    const store = memoryStore();
    const { deps } = makeDeps({ 1: 'blank', 2: 'blank' }, store);
    deps.fetchProfile = async () => { throw new Error('HTTP 202'); };
    const run = await runScan(deps, OPTS);
    assert.match(run.stoppedEarly ?? '', /blocked/i);
    assert.equal(run.blockWaits, 4);
  });

  await test('only one run at a time: a second run exits at once and the lease is released afterwards', async () => {
    const store = memoryStore();
    store.lease = { owner: 'someone-else', until: NOW + 60_000 };
    const blocked = await runScan(makeDeps({ 1: 'blank' }, store).deps, OPTS);
    assert.equal(blocked.stoppedEarly, 'another run is in progress');
    assert.equal(store.players.size, 0);
    assert.equal(store.lastRun, null, 'does not overwrite the last real run');
    store.lease = { owner: 'someone-else', until: NOW - 1 };
    await runScan(makeDeps({ 1: 'blank' }, store).deps, OPTS);
    assert.equal(store.players.size, 1, 'an expired lease is taken over');
    assert.equal(store.lease, null, 'released at the end');
  });

  // ── request filter: the Requests-board engine run on No-Agent players ──
  const ctx: MatchContext = {
    euCountries: new Set(['spain', 'france']), mandatesByTmId: new Map(), offers: [], clubLevels: {}, clubStrength: {}, playerLevels: {},
    feedback: {}, weights: resolveWeights(null), now: NOW,
  };
  const naPlayer = (o: Partial<NoAgentPlayer> = {}): NoAgentPlayer => ({
    tmId: '7', tmUrl: 'https://www.transfermarkt.com/x/profil/spieler/7', name: 'Test', position: 'CF', otherPositions: ['LW'], age: 24,
    nationality: 'Spain', nationalities: ['Spain'], club: null, clubUrl: null, marketValue: '€150k', marketValueEur: 150_000, contractExpires: undefined,
    isFreeAgent: true, foot: 'left', height: '1,85 m', agentStatus: 'blank', agentRaw: '', pools: ['free_agents'], firstSeenAt: NOW, lastSeenAt: NOW, checkedAt: NOW, ...o,
  });
  const req = (o: Partial<MatchRequest> = {}): MatchRequest => ({ id: 'r1', position: 'CF', minAge: 20, maxAge: 28, dominateFoot: 'left', transferFee: 'Free/Free loan', clubName: 'Some FC', status: 'pending', ...o });

  await test('request filter: a free agent striker fits a striker request', () => {
    const e = evaluateMatch(req(), toMatchPlayer(naPlayer()), ctx);
    assert.equal(e.ok, true);
    if (e.ok) {
      assert.equal(e.result.positionFit, 'primary');
      assert.ok(e.result.reasons.includes('free_agent'));
      assert.ok(e.result.score > 50);
    }
  });
  await test('request filter: wrong position, age, foot and EU are gated out', () => {
    const gate = (r: Partial<MatchRequest>, p: Partial<NoAgentPlayer> = {}) => { const e = evaluateMatch(req(r), toMatchPlayer(naPlayer(p)), ctx); return e.ok ? 'ok' : e.gate; };
    assert.equal(gate({ position: 'GK' }), 'no_position');
    assert.equal(gate({ minAge: 30, maxAge: 35 }), 'age');
    assert.equal(gate({ dominateFoot: 'right' }), 'foot');
    assert.equal(gate({ euOnly: true }, { nationality: 'Brazil', nationalities: ['Brazil'] }), 'eu');
    assert.equal(gate({ euOnly: true }), 'ok');
  });
  await test('request filter: unknown foot or age never gates', () => {
    const e = evaluateMatch(req(), toMatchPlayer(naPlayer({ foot: undefined, age: null })), ctx);
    assert.equal(e.ok, true);
  });
  await test('request filter: a secondary position still matches', () => {
    const e = evaluateMatch(req({ position: 'LW' }), toMatchPlayer(naPlayer()), ctx);
    assert.equal(e.ok, true);
    if (e.ok) assert.equal(e.result.positionFit, 'secondary');
  });

  // ── site html-proxy ──
  await test('proxy policy: GET any transfermarkt page, POST only the player search', () => {
    assert.equal(isAllowedProxyTarget('GET', 'https://www.transfermarkt.com/x/profil/spieler/1'), true);
    assert.equal(isAllowedProxyTarget('GET', 'https://evil.example.com/transfermarkt.com'), false);
    assert.equal(isAllowedProxyTarget('GET', 'http://www.transfermarkt.com/x'), false, 'https only');
    assert.equal(isAllowedProxyTarget('GET', 'https://transfermarkt.com.evil.io/x'), false);
    assert.equal(isAllowedProxyTarget('POST', 'https://www.transfermarkt.com/detailsuche/spielerdetail/suche?page=2'), true);
    assert.equal(isAllowedProxyTarget('POST', 'https://www.transfermarkt.com/x/profil/spieler/1'), false);
    assert.equal(isAllowedProxyTarget('POST', 'not a url'), false);
  });
  await test('proxy transport: passes GET and POST through and maps TM blocks back to their status', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const reply = (status: number, body: string) => (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(body, { status });
    }) as typeof fetch;
    const proxy = 'https://site.example/api/transfermarkt/html-proxy';

    const ok = await makeProxyTransport(proxy, reply(200, '<html>ok</html>'))('https://www.transfermarkt.com/a/profil/spieler/1');
    assert.equal(ok.ok, true);
    assert.equal(await ok.text(), '<html>ok</html>');
    assert.equal(calls[0].url, `${proxy}?url=${encodeURIComponent('https://www.transfermarkt.com/a/profil/spieler/1')}`);
    assert.equal(calls[0].init?.method, undefined);

    await makeProxyTransport(proxy, reply(200, 'x'))('https://www.transfermarkt.com/detailsuche/spielerdetail/suche?page=2', { postBody: 'a=1' });
    assert.equal(calls[1].init?.method, 'POST');
    assert.equal(calls[1].init?.body, 'a=1');

    const blocked = await makeProxyTransport(proxy, reply(502, '{"error":"HTTP 202"}'))('https://www.transfermarkt.com/x');
    assert.deepEqual([blocked.ok, blocked.status], [false, 202]);
    const breaker = await makeProxyTransport(proxy, reply(502, '{"error":"TM circuit breaker open — cooling down"}'))('https://www.transfermarkt.com/x');
    assert.equal(breaker.status, 503);
    const gone = await makeProxyTransport(proxy, reply(502, '{"error":"HTTP 404"}'))('https://www.transfermarkt.com/x');
    assert.equal(gone.status, 404);
  });

  // ── side-panel filters ──
  const fr = (o: Partial<FilterRow> = {}): FilterRow => ({ ...naPlayer(), ...o });
  const none = (): Filters => ({ search: '', status: new Set(), contract: new Set(), position: new Set(), value: new Set(), showDismissed: false, matchIds: null });

  await test('filters: several ticks in one group are OR, different groups are AND', () => {
    const gk = fr({ position: 'GK', agentStatus: 'blank' });
    const cb = fr({ position: 'CB', agentStatus: 'family' });
    const cf = fr({ position: 'CF', agentStatus: 'blank' });
    const f = { ...none(), position: new Set(['GK', 'DEF']) };
    assert.deepEqual([gk, cb, cf].map((r) => matches(r, f)), [true, true, false]);
    const g = { ...f, status: new Set(['blank']) };
    assert.deepEqual([gk, cb, cf].map((r) => matches(r, g)), [true, false, false]);
  });
  await test('filters: dismissed players are hidden until asked for, contacted ones stay', () => {
    const dismissed = fr({ triage: { status: 'dismissed', at: NOW } });
    const contacted = fr({ triage: { status: 'contacted', at: NOW } });
    assert.equal(matches(dismissed, none()), false);
    assert.equal(matches(contacted, none()), true);
    assert.equal(matches(dismissed, { ...none(), showDismissed: true }), true);
  });
  await test('filters: an option count ignores its own group but respects the others', () => {
    const rows = [fr({ position: 'GK', agentStatus: 'blank' }), fr({ position: 'CB', agentStatus: 'blank' }), fr({ position: 'CF', agentStatus: 'family' })];
    const f = { ...none(), position: new Set(['GK']), status: new Set(['blank']) };
    const count = (skip: 'status' | 'position', key: string) => rows.filter((r) => matches(r, f, skip) && attrOf[skip](r, key)).length;
    assert.equal(count('position', 'DEF'), 1, 'ticking DEF would add the blank centre-back');
    assert.equal(count('status', 'family'), 0, 'no family player is a GK');
    assert.equal(count('status', 'blank'), 1);
  });
  await test('filters: value bands cut at 150K / 500K / 1M / 2M and position groups', () => {
    const band = (eur: number) => ['100k_150k', '150k_500k', '500k_1m', '1m_2m', '2m_6m'].filter((k) => attrOf.value(fr({ marketValueEur: eur }), k));
    assert.deepEqual(band(100_000), ['100k_150k']);
    assert.deepEqual(band(150_000), ['150k_500k']);
    assert.deepEqual(band(999_999), ['500k_1m']);
    assert.deepEqual(band(1_000_000), ['1m_2m']);
    assert.deepEqual(band(5_000_000), ['2m_6m']);
    assert.deepEqual(['GK', 'RB', 'DM', 'AM', 'CF', 'LW', 'ST', undefined].map((p) => positionGroup(p)), ['GK', 'DEF', 'MID', 'MID', 'FWD', 'FWD', 'FWD', null]);
  });
  await test('filters: a request keeps only the players that fit it; search looks at name, club and nationality', () => {
    const a = fr({ tmId: '1', name: 'Ali Test', club: 'Alba FC', nationality: 'Spain' });
    const b = fr({ tmId: '2', name: 'Bo Test', club: null, nationality: 'Peru' });
    assert.equal(matches(a, { ...none(), matchIds: new Set(['2']) }), false);
    assert.equal(matches(b, { ...none(), matchIds: new Set(['2']) }), true);
    assert.deepEqual([a, b].map((r) => matches(r, { ...none(), search: 'alba' })), [true, false]);
    assert.deepEqual([a, b].map((r) => matches(r, { ...none(), search: 'peru' })), [false, true]);
  });
  await test('sort: opportunity puts free agents first, then the soonest contract end, then value', () => {
    const free = fr({ tmId: 'f', isFreeAgent: true, marketValueEur: 100_000 });
    const soon = fr({ tmId: 's', isFreeAgent: false, contractEndsAt: NOW + 30 * 86_400_000, marketValueEur: 100_000 });
    const late = fr({ tmId: 'l', isFreeAgent: false, contractEndsAt: NOW + 900 * 86_400_000, marketValueEur: 5_000_000 });
    assert.deepEqual([late, soon, free].sort(compare('opportunity')).map((r) => r.tmId), ['f', 's', 'l']);
    assert.equal([free, soon, late].sort(compare('value'))[0].tmId, 'l');
    const m1 = fr({ tmId: 'a', match: { score: 70, confidence: 0.5 } });
    const m2 = fr({ tmId: 'b', match: { score: 90, confidence: 0.5 } });
    assert.deepEqual([m1, m2].sort(compare('match')).map((r) => r.tmId), ['b', 'a']);
  });

  console.log(`\n${passed} passed`);
})();
