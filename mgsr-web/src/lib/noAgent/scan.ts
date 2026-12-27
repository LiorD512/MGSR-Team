/**
 * No-Agent scan: finds players whose Transfermarkt agent row is blank, "no agent" or "Relatives".
 *
 * Order of work inside one run, all sharing one profile budget (each profile read = 1 TM request):
 *   A. re-verify players already on the page whose last check is older than `recheckDays.open`
 *      (an agent may have appeared, a club may have signed him);
 *   B. existing pools (Release notifications cache, Contract Finisher cache), read from Firestore, no search cost;
 *   C. new pools: saved advanced-search recipes, resumed from a cursor, one recipe at a time.
 * The cursor only moves past a recipe once every due player of it was read, so a run that ends
 * on budget or on a TM block continues exactly where it stopped.
 */
import { readAgentFromHtml, readProfileFacts } from './agentStatus';
import { NO_AGENT_CONFIG as C } from './config';
import {
  buildRecipes,
  candidateFromCache,
  candidateFromSearch,
  inWindow,
  parseContractDate,
  type Candidate,
} from './pools';
import { DAY_MS, dayNumber, statusCode, type IndexEntry, type ScanStore, type YieldStat } from './store';
import { isOpenAgentStatus, type NoAgentPlayer, type NoAgentRunSummary, type PoolId } from './types';
import type { TmSearchFilters, TmSearchResult } from '../tmAdvancedSearch';

export interface ScanDeps {
  store: ScanStore;
  searchPlayers: (filters: TmSearchFilters) => Promise<TmSearchResult>;
  fetchProfile: (url: string) => Promise<string>;
  now?: () => number;
  log?: (msg: string) => void;
  /** Pause used when TM blocks a request. Tests pass an instant one. */
  sleep?: (ms: number) => Promise<void>;
}

export interface ScanOptions {
  /** Max profile pages read in this run. */
  profileBudget: number;
  /** Max advanced-search pages (50 players each) in this run. */
  searchBudget: number;
  /** Hard stop in minutes. */
  maxMinutes: number;
  /** Skip the Release / Contract Finisher caches (tests). */
  skipExistingPools?: boolean;
  /** Only run the recipes of one pool. For dry runs: the saved cursor is not meant to be shared with it. */
  onlyPool?: PoolId;
}

export const DEFAULT_SCAN_OPTIONS: ScanOptions = { profileBudget: 400, searchBudget: 120, maxMinutes: 45 };

const isBlockError = (e: unknown) => /circuit breaker|HTTP (403|429|503|202)/i.test(e instanceof Error ? e.message : String(e));

/** Is the last check older than its status allows? */
export function isDue(entry: IndexEntry | undefined, nowMs: number): boolean {
  if (!entry) return true;
  const [code, day] = entry;
  const age = dayNumber(nowMs) - day;
  const status = ['blank', 'no_agent', 'family', 'has_agent', 'unknown'][code];
  const limit = status === 'has_agent' ? C.recheckDays.has_agent : status === 'unknown' ? C.recheckDays.unknown : C.recheckDays.open;
  return age >= limit;
}

/** Recipes that read enough profiles and found almost nobody are paused for a while. */
export function isPausedForYield(stat: YieldStat | undefined, nowMs: number): boolean {
  if (!stat || stat.c < C.yield.minSamples) return false;
  return stat.o / stat.c < C.yield.minRate && nowMs - stat.t < C.yield.pauseDays * DAY_MS;
}

/** Runs one scan. Only one run at a time: a second one (manual trigger during a scheduled run) returns at once. */
export async function runScan(deps: ScanDeps, options: ScanOptions = DEFAULT_SCAN_OPTIONS): Promise<NoAgentRunSummary> {
  const startedAt = (deps.now ?? Date.now)();
  const owner = `${startedAt}-${Math.random().toString(36).slice(2, 8)}`;
  const leaseMs = (options.maxMinutes + 15) * 60_000;
  if (!(await deps.store.acquireLease(owner, leaseMs, startedAt))) {
    (deps.log ?? (() => {}))('another run holds the lease, exiting');
    return {
      startedAt, finishedAt: startedAt, profilesChecked: 0, searchesRun: 0, newlyFound: 0, stillOpen: 0, agentAppeared: 0, unknown: 0,
      stoppedEarly: 'another run is in progress', perPool: {}, recipesTotal: 0, recipesDone: 0,
    };
  }
  try {
    return await scan(deps, options);
  } finally {
    await deps.store.releaseLease(owner).catch(() => undefined);
  }
}

async function scan(deps: ScanDeps, options: ScanOptions): Promise<NoAgentRunSummary> {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const { store } = deps;
  const startedAt = now();
  const deadline = startedAt + options.maxMinutes * 60_000;

  const [index, players, roster, state0, yields] = await Promise.all([
    store.loadIndex(),
    store.loadPlayers(),
    store.loadRosterIds(),
    store.loadState(),
    store.loadYield(),
  ]);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  log(`loaded: ${index.size} checked ids, ${players.size} on the page, ${roster.size} roster players`);

  const run: NoAgentRunSummary = {
    startedAt,
    finishedAt: 0,
    profilesChecked: 0,
    searchesRun: 0,
    newlyFound: 0,
    stillOpen: 0,
    agentAppeared: 0,
    unknown: 0,
    stoppedEarly: null,
    perPool: {},
    recipesTotal: 0,
    recipesDone: 0,
    blockWaits: 0,
    recipesSkipped: 0,
  };
  const pool = (p: PoolId) => (run.perPool[p] ??= { candidates: 0, checked: 0, open: 0 });

  const indexUpdates = new Map<string, IndexEntry>();
  const upserts = new Map<string, NoAgentPlayer>();
  const removals = new Set<string>();
  const seenThisRun = new Set<string>();

  const budgetLeft = () => options.profileBudget - run.profilesChecked;
  const timeLeft = () => now() < deadline;
  const canContinue = () => !run.stoppedEarly && budgetLeft() > 0 && timeLeft();

  const flush = async () => {
    if (indexUpdates.size) await store.saveIndex(new Map(indexUpdates));
    if (upserts.size || removals.size) await store.savePlayers(Array.from(upserts.values()), Array.from(removals));
    upserts.clear();
    removals.clear();
    indexUpdates.clear();
  };

  /** Runs one TM request; on a block (HTTP 202/403/429/503) waits and tries the same request again. */
  const withBlockRetry = async <T>(fn: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (e) {
        const wait = C.block.backoffMs[Math.min(attempt, C.block.backoffMs.length - 1)];
        if (!isBlockError(e) || attempt >= C.block.retries || now() + wait > deadline) throw e;
        run.blockWaits = (run.blockWaits ?? 0) + 1;
        log(`  TM blocked (${e instanceof Error ? e.message : e}); waiting ${Math.round(wait / 1000)}s, retry ${attempt + 1}/${C.block.retries}`);
        await sleep(wait);
      }
    }
  };

  const bump = (key: string | undefined, open: boolean) => {
    if (!key) return;
    const y = (yields[key] ??= { c: 0, o: 0, h: 0, t: 0 });
    y.c++;
    if (open) y.o++;
    y.t = now();
  };

  /** Reads one profile, updates index + page. Returns false when TM blocks us. */
  const check = async (c: Candidate): Promise<boolean> => {
    let html: string;
    try {
      html = await withBlockRetry(() => deps.fetchProfile(c.tmUrl));
    } catch (e) {
      if (isBlockError(e)) {
        run.stoppedEarly = `Transfermarkt blocked requests (${e instanceof Error ? e.message : e})`;
        return false;
      }
      // A single bad page (404, timeout): retry tomorrow, keep going.
      indexUpdates.set(c.tmId, [statusCode('unknown'), dayNumber(now())]);
      run.unknown++;
      return true;
    }
    run.profilesChecked++;
    pool(c.pool).checked++;

    const read = readAgentFromHtml(html);
    indexUpdates.set(c.tmId, [statusCode(read.status), dayNumber(now())]);
    const existing = players.get(c.tmId);

    if (read.status === 'unknown') {
      run.unknown++;
      return true;
    }
    bump(c.recipeKey, isOpenAgentStatus(read.status));
    if (!isOpenAgentStatus(read.status)) {
      if (existing) {
        removals.add(c.tmId);
        players.delete(c.tmId);
        run.agentAppeared++;
      }
      return true;
    }

    // Open player: refresh club + contract from the profile, then write the card.
    const facts = readProfileFacts(html);
    const contractExpires = facts.contractExpires ?? c.contractExpires ?? undefined;
    const t = now();
    const card: NoAgentPlayer = {
      tmId: c.tmId,
      tmUrl: c.tmUrl,
      name: c.name || existing?.name || '',
      image: c.image ?? existing?.image,
      position: c.position ?? existing?.position,
      otherPositions: c.otherPositions ?? existing?.otherPositions,
      age: c.age ?? existing?.age ?? null,
      nationality: c.nationality ?? existing?.nationality,
      nationalities: c.nationalities ?? existing?.nationalities,
      nationalityFlag: c.nationalityFlag ?? existing?.nationalityFlag,
      club: facts.isFreeAgent ? null : facts.club ?? c.club ?? null,
      clubLogo: facts.isFreeAgent ? null : facts.clubLogo ?? c.clubLogo ?? null,
      clubUrl: facts.isFreeAgent ? null : facts.clubUrl ?? c.clubUrl ?? null,
      marketValue: c.marketValue ?? existing?.marketValue,
      marketValueEur: c.marketValueEur || existing?.marketValueEur || 0,
      contractExpires,
      contractEndsAt: parseContractDate(contractExpires),
      isFreeAgent: facts.isFreeAgent,
      foot: facts.foot ?? existing?.foot,
      height: facts.height ?? c.height ?? existing?.height,
      agentStatus: read.status,
      agentRaw: read.raw,
      pools: Array.from(new Set<PoolId>([...(existing?.pools ?? []), c.pool])),
      firstSeenAt: existing?.firstSeenAt ?? t,
      lastSeenAt: t,
      checkedAt: t,
    };
    if (!existing) run.newlyFound++;
    else run.stillOpen++;
    pool(c.pool).open++;
    players.set(c.tmId, card);
    upserts.set(c.tmId, card);
    return true;
  };

  /** Runs `check` for every due candidate in `list` until the budget ends. Returns true when all were handled. */
  const checkAll = async (list: Candidate[]): Promise<boolean> => {
    for (const c of list) {
      if (seenThisRun.has(c.tmId)) continue;
      if (!canContinue()) return false;
      seenThisRun.add(c.tmId);
      if (!(await check(c))) return false;
      if (run.profilesChecked % 50 === 0 && run.profilesChecked > 0) {
        log(`  ${run.profilesChecked} profiles read, ${run.newlyFound} new`);
        await flush();
      }
    }
    return true;
  };

  /** Keeps players already on the page fresh when a pool sees them again; returns only the ones still to read. */
  const dueOnly = (cands: Candidate[]): Candidate[] => {
    const out: Candidate[] = [];
    for (const c of cands) {
      if (roster.has(c.tmId) || !inWindow(c)) continue;
      pool(c.pool).candidates++;
      if (isDue(index.get(c.tmId), now())) out.push(c);
      else {
        const e = players.get(c.tmId);
        if (e && !e.pools.includes(c.pool)) {
          const merged = { ...e, pools: [...e.pools, c.pool], lastSeenAt: now() };
          players.set(c.tmId, merged);
          upserts.set(c.tmId, merged);
        }
      }
    }
    return out;
  };

  // ── A. re-verify the page ──
  const reverify: Candidate[] = [];
  for (const p of Array.from(players.values())) {
    if (roster.has(p.tmId)) {
      removals.add(p.tmId); // signed by us: leaves the radar
      players.delete(p.tmId);
      continue;
    }
    if (!isDue(index.get(p.tmId), now())) continue;
    reverify.push({ ...p, pool: p.pools[0] ?? 'market_sweep' });
  }
  // oldest check first
  reverify.sort((a, b) => (players.get(a.tmId)?.checkedAt ?? 0) - (players.get(b.tmId)?.checkedAt ?? 0));
  log(`A. re-verifying ${reverify.length} players on the page`);
  for (const c of reverify) {
    if (!canContinue() || run.profilesChecked >= Math.ceil(options.profileBudget * C.share.reverify)) break;
    seenThisRun.add(c.tmId);
    if (!(await check(c))) break;
  }
  await flush();

  // ── B. existing pools ──
  if (!options.skipExistingPools && canContinue()) {
    const existingCands: Candidate[] = [];
    for (const poolId of ['releases', 'contract_finishers'] as const) {
      try {
        const rows = await store.loadCachedRows(poolId);
        for (const r of rows) {
          const cand = candidateFromCache(r, poolId);
          if (cand) existingCands.push(cand);
        }
        log(`B. ${poolId}: ${rows.length} cached rows`);
      } catch (e) {
        log(`B. ${poolId}: cache unreadable (${e instanceof Error ? e.message : e})`);
      }
    }
    // Free agents (releases) first, then the soonest contract ends.
    const due = dueOnly(existingCands).sort((a, b) => Number(b.isFreeAgent) - Number(a.isFreeAgent));
    // Re-verification and existing pools together leave at least half of the budget to the new pools.
    const cap = Math.ceil(options.profileBudget * (C.share.reverify + C.share.existingPools));
    await checkAll(due.slice(0, Math.max(0, cap - run.profilesChecked)));
    await flush();
  }

  // ── C. new pools: search recipes ──
  const recipes = buildRecipes(new Date(now())).filter((r) => !options.onlyPool || r.pool === options.onlyPool);
  run.recipesTotal = recipes.length;
  const sig = `${recipes.length}:${recipes[0]?.key}:${recipes[recipes.length - 1]?.key}`;
  const state = { ...state0 };
  if (state.recipeSig !== sig) {
    state.cursor = 0;
    state.recipeSig = sig;
  }
  let i = state.cursor;
  while (canContinue() && run.searchesRun < options.searchBudget && i < recipes.length) {
    const recipe = recipes[i];

    // A finer slice only runs when the slice above it was cut by TM's cap; a paused recipe is skipped.
    const parentHits = recipe.parent ? yields[recipe.parent]?.h ?? 0 : null;
    if ((parentHits != null && parentHits < C.cappedHits) || isPausedForYield(yields[recipe.key], now())) {
      run.recipesSkipped = (run.recipesSkipped ?? 0) + 1;
      i++;
      continue;
    }

    const found: Candidate[] = [];
    let searchFailed = false;
    let complete = false;
    for (let page = 1; page <= C.searchPagesPerRecipe; page++) {
      if (run.searchesRun >= options.searchBudget) break;
      try {
        const res = await withBlockRetry(() => deps.searchPlayers({ ...recipe.filters, page }));
        run.searchesRun++;
        if (page === 1) (yields[recipe.key] ??= { c: 0, o: 0, h: 0, t: 0 }).h = res.totalHits;
        for (const p of res.players) {
          const cand = candidateFromSearch(p, recipe.pool);
          if (cand) found.push({ ...cand, recipeKey: recipe.key });
        }
        if (!res.hasMore || page === C.searchPagesPerRecipe) {
          complete = true;
          break;
        }
      } catch (e) {
        if (isBlockError(e)) run.stoppedEarly = `Transfermarkt blocked requests (${e instanceof Error ? e.message : e})`;
        searchFailed = true;
        break;
      }
    }
    if (searchFailed) {
      if (run.stoppedEarly) break;
      log(`C. ${recipe.key}: search failed, skipping for this cycle`);
      i++;
      continue;
    }
    const due = dueOnly(found);
    log(`C. ${recipe.key}: ${found.length} found${yields[recipe.key]?.h ? ` of ${yields[recipe.key].h} hits` : ''}, ${due.length} to read`);
    const finished = await checkAll(due);
    await flush();
    if (!finished || !complete) break; // budget ended mid-recipe: resume here next run
    i++;
  }
  run.recipesDone = Math.min(i, recipes.length);
  if (i >= recipes.length) {
    state.cursor = 0;
    state.cycles++;
  } else {
    state.cursor = i;
  }

  await store.saveYield(yields);
  await flush();
  await store.saveState(state);
  run.finishedAt = now();
  await store.saveRun(run);
  return run;
}
