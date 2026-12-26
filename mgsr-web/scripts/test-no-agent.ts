/**
 * No-Agent Radar checks. No network, no Firebase.
 *   npx tsx scripts/test-no-agent.ts
 */
import assert from 'node:assert/strict';
import { classifyAgentText, readAgentFromHtml } from '../src/lib/noAgent/agentStatus';
import { buildRecipes, candidateFromCache, expiryYears, inWindow, parseContractDate } from '../src/lib/noAgent/pools';
import { isDue, runScan } from '../src/lib/noAgent/scan';
import { dayNumber, memoryStore, statusCode } from '../src/lib/noAgent/store';
import type { TmSearchPlayer, TmSearchResult } from '../src/lib/tmAdvancedSearch';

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
  await test('recipes: unique keys, all four new pools, free agents weighted first', () => {
    const r = buildRecipes(new Date(Date.UTC(2026, 2, 1)));
    assert.equal(new Set(r.map((x) => x.key)).size, r.length);
    assert.deepEqual(new Set(r.map((x) => x.pool)), new Set(['free_agents', 'expiring_soon', 'expiring_next', 'market_sweep']));
    assert.equal(r[0].pool, 'free_agents');
    assert.equal(r[1].pool, 'free_agents');
    assert.ok(r.filter((x) => x.pool === 'free_agents').every((x) => x.filters.freeAgentsOnly));
    assert.ok(r.filter((x) => x.pool === 'expiring_soon').every((x) => x.filters.contractYear === 2026));
    assert.ok(r.every((x) => (x.filters.minAge ?? 0) >= 16));
  });
  await test('market window', () => {
    assert.equal(inWindow({ marketValueEur: 100_000, age: 25 }), false);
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
    assert.equal(isDue([statusCode('blank'), dayNumber(now) - 3], now), false);
    assert.equal(isDue([statusCode('blank'), dayNumber(now) - 7], now), true);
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
      searchPlayers: async () => result(searchRows ?? Object.keys(kinds).map((id) => row(+id))),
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
    later.deps.now = () => NOW + 8 * 86_400_000;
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

  console.log(`\n${passed} passed`);
})();
