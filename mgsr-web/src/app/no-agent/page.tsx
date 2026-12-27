'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { collection, doc, deleteDoc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { callShortlistAdd } from '@/lib/callables';
import { getCurrentAccountForShortlist } from '@/lib/accounts';
import { enrichShortlistInstagram } from '@/lib/outreach';
import MenNoAgent, { type NoAgentRow, type RequestOption, type SortKey, type StateFilter } from '@/components/MenNoAgent';
import BritLoader from '@/components/BritLoader';
import { COLLECTIONS } from '@/lib/noAgent/config';
import { contractBucket, type ContractBucket } from '@/lib/noAgent/view';
import { toMatchPlayer } from '@/lib/noAgent/matchPlayer';
import { evaluateMatch, isVisibleMatch, type MatchRequest, type MatchResult } from '@/lib/matching/engine';
import { useMatchingContext } from '@/hooks/useMatchingContext';
import { CLUB_REQUESTS_COLLECTIONS } from '@/lib/platformCollections';
import {
  POOL_IDS,
  type AgentStatus,
  type NoAgentPlayer,
  type NoAgentRunSummary,
  type NoAgentTriage,
  type PoolId,
} from '@/lib/noAgent/types';

const DAY = 86_400_000;
const STATUS_ORDER: AgentStatus[] = ['blank', 'no_agent', 'family'];
const CONTRACT_ORDER: ContractBucket[] = ['free', '6m', '12m', 'long'];
const POSITION_GROUPS = ['GK', 'DEF', 'MID', 'FWD'] as const;
const POSITION_CODES: Record<string, Set<string>> = {
  GK: new Set(['GK']),
  DEF: new Set(['CB', 'RB', 'LB']),
  MID: new Set(['CM', 'DM', 'AM', 'LM', 'RM']),
  FWD: new Set(['ST', 'CF', 'LW', 'RW', 'SS']),
};
const VALUE_BANDS = [
  { key: 'all', min: null as number | null, max: null as number | null },
  { key: '100k_150k', min: 100_000, max: 150_000 },
  { key: '150k_500k', min: 150_000, max: 500_000 },
  { key: '500k_1m', min: 500_000, max: 1_000_000 },
  { key: '1m_2m', min: 1_000_000, max: 2_000_000 },
  { key: '2m_3m', min: 2_000_000, max: 3_000_000 },
  { key: '3m_4m', min: 3_000_000, max: 4_000_000 },
  { key: '4m_6m', min: 4_000_000, max: 6_000_000 },
];

const positionGroup = (pos?: string): string | null => {
  const up = (pos ?? '').toUpperCase();
  return POSITION_GROUPS.find((g) => POSITION_CODES[g].has(up)) ?? null;
};

interface Filters {
  search: string;
  status: AgentStatus | 'all';
  contract: ContractBucket | 'all';
  pool: PoolId | 'all';
  position: string | null;
  value: string;
  state: StateFilter;
  /** Players that fit the selected request (null = no request selected). */
  matchIds: Set<string> | null;
}

const stateOf = (r: NoAgentRow): StateFilter => (r.triage?.status === 'contacted' ? 'contacted' : r.triage?.status === 'dismissed' ? 'dismissed' : 'open');

/** `skip` leaves one dimension out, so each chip can show how many players it would add. */
function matches(r: NoAgentRow, f: Filters, skip?: keyof Filters): boolean {
  if (skip !== 'search' && f.search.trim()) {
    const q = f.search.trim().toLowerCase();
    const hay = `${r.name} ${r.club ?? ''} ${r.nationality ?? ''} ${r.position ?? ''}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  if (skip !== 'status' && f.status !== 'all' && r.agentStatus !== f.status) return false;
  if (skip !== 'contract' && f.contract !== 'all' && contractBucket(r) !== f.contract) return false;
  if (skip !== 'pool' && f.pool !== 'all' && !r.pools.includes(f.pool)) return false;
  if (skip !== 'position' && f.position && positionGroup(r.position) !== f.position) return false;
  if (skip !== 'value' && f.value !== 'all') {
    const band = VALUE_BANDS.find((b) => b.key === f.value);
    if (band && ((band.min != null && r.marketValueEur < band.min) || (band.max != null && r.marketValueEur >= band.max))) return false;
  }
  if (skip !== 'state' && f.state !== 'all' && stateOf(r) !== f.state) return false;
  if (f.matchIds && !f.matchIds.has(r.tmId)) return false;
  return true;
}

function compare(sort: SortKey): (a: NoAgentRow, b: NoAgentRow) => number {
  const byValue = (a: NoAgentRow, b: NoAgentRow) => b.marketValueEur - a.marketValueEur;
  const end = (r: NoAgentRow) => (r.isFreeAgent ? -Infinity : r.contractEndsAt ?? Infinity);
  switch (sort) {
    case 'match':
      return (a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0) || (b.match?.confidence ?? 0) - (a.match?.confidence ?? 0) || byValue(a, b);
    case 'newest':
      return (a, b) => b.firstSeenAt - a.firstSeenAt || byValue(a, b);
    case 'value':
      return byValue;
    case 'contract':
      return (a, b) => (end(a) === end(b) ? byValue(a, b) : end(a) < end(b) ? -1 : 1);
    default:
      // Free agents first, then the soonest contract end, then the higher value.
      return (a, b) => (end(a) === end(b) ? byValue(a, b) : end(a) < end(b) ? -1 : 1);
  }
}

type RequestDoc = MatchRequest & { clubLogo?: string; createdAt?: number; quantity?: number; contactName?: string };

/**
 * Scores every No-Agent player against one request with the same engine as the Requests board.
 * It is mounted only while a request is selected, so the matching data (club levels, form signals,
 * mandates) is not loaded for people who never use the filter.
 */
function RequestMatcher({ request, players, onResult }: {
  request: RequestDoc;
  players: NoAgentPlayer[];
  onResult: (r: { byId: Map<string, MatchResult>; loading: boolean }) => void;
}) {
  const { ctx, levelsLoading } = useMatchingContext(useMemo(() => [request.clubTmProfile], [request.clubTmProfile]));
  const byId = useMemo(() => {
    const out = new Map<string, MatchResult>();
    for (const p of players) {
      const e = evaluateMatch(request, toMatchPlayer(p), ctx);
      if (e.ok) out.set(p.tmId, e.result);
    }
    return out;
  }, [request, players, ctx]);
  useEffect(() => { onResult({ byId, loading: levelsLoading }); }, [byId, levelsLoading, onResult]);
  return null;
}

export default function NoAgentPage() {
  const { user, loading } = useAuth();
  const { t } = useLanguage();
  const router = useRouter();

  const [players, setPlayers] = useState<NoAgentPlayer[]>([]);
  const [triage, setTriage] = useState<Record<string, NoAgentTriage>>({});
  const [lastRun, setLastRun] = useState<NoAgentRunSummary | null>(null);
  const [rosterIds, setRosterIds] = useState<Set<string>>(new Set());
  const [shortlistUrls, setShortlistUrls] = useState<Set<string>>(new Set());
  const [listLoading, setListLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [addingUrl, setAddingUrl] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<AgentStatus | 'all'>('all');
  const [contract, setContract] = useState<ContractBucket | 'all'>('all');
  const [pool, setPool] = useState<PoolId | 'all'>('all');
  const [position, setPosition] = useState<string | null>(null);
  const [value, setValue] = useState('all');
  const [state, setState] = useState<StateFilter>('open');
  const [sort, setSort] = useState<SortKey>('opportunity');

  // Request filter: pick a pending club request and keep only the players that fit it.
  const [requests, setRequests] = useState<RequestDoc[]>([]);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [includeStretch, setIncludeStretch] = useState(false);
  const [matchState, setMatchState] = useState<{ byId: Map<string, MatchResult>; loading: boolean } | null>(null);

  useEffect(() => {
    if (!loading && !user) router.replace('/login');
  }, [user, loading, router]);

  useEffect(() => {
    if (!user) return;
    const fail = () => {
      setError(t('no_agent_error'));
      setListLoading(false);
    };
    const unsubs = [
      onSnapshot(collection(db, COLLECTIONS.players), (snap) => {
        setPlayers(snap.docs.map((d) => ({ ...(d.data() as NoAgentPlayer), tmId: d.id })));
        setListLoading(false);
        setError(null);
      }, fail),
      onSnapshot(collection(db, COLLECTIONS.triage), (snap) => {
        const next: Record<string, NoAgentTriage> = {};
        snap.docs.forEach((d) => (next[d.id] = d.data() as NoAgentTriage));
        setTriage(next);
      }, () => {}),
      onSnapshot(doc(db, COLLECTIONS.scan, 'lastRun'), (snap) => setLastRun(snap.exists() ? (snap.data() as NoAgentRunSummary) : null), () => {}),
      onSnapshot(collection(db, 'Players'), (snap) => {
        const ids = new Set<string>();
        snap.docs.forEach((d) => {
          const id = String(d.data().tmProfile ?? '').match(/spieler\/(\d+)/)?.[1];
          if (id) ids.add(id);
        });
        setRosterIds(ids);
      }, () => {}),
      onSnapshot(collection(db, CLUB_REQUESTS_COLLECTIONS.men), (snap) => {
        setRequests(
          snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<RequestDoc, 'id'>) }))
            .filter((r) => (r.status || 'pending') === 'pending' && !!r.position)
            .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
        );
      }, () => {}),
      onSnapshot(collection(db, 'Shortlists'), (snap) => {
        setShortlistUrls(new Set(snap.docs.map((d) => d.data().tmProfileUrl as string).filter((u): u is string => !!u)));
      }, () => {}),
    ];
    return () => unsubs.forEach((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // Players we already represent leave the list even before the worker notices.
  const all: NoAgentRow[] = useMemo(() => {
    const weekAgo = Date.now() - 7 * DAY;
    return players
      .filter((p) => !rosterIds.has(p.tmId))
      .map((p) => ({ ...p, triage: triage[p.tmId], isNew: p.firstSeenAt >= weekAgo, match: matchState?.byId.get(p.tmId) }));
  }, [players, triage, rosterIds, matchState]);

  const selectedRequest = useMemo(() => requests.find((r) => r.id === requestId) ?? null, [requests, requestId]);

  // Players that fit the request. "Stretch" matches (a weaker fit) only show when asked for.
  const matchIds = useMemo(() => {
    if (!selectedRequest || !matchState) return selectedRequest ? new Set<string>() : null;
    const ids = new Set<string>();
    matchState.byId.forEach((m, id) => { if (includeStretch || isVisibleMatch(m)) ids.add(id); });
    return ids;
  }, [selectedRequest, matchState, includeStretch]);

  const filters: Filters = { search, status, contract, pool, position, value, state, matchIds };

  const rows = useMemo(() => all.filter((r) => matches(r, filters)).sort(compare(sort)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, search, status, contract, pool, position, value, state, sort, matchIds]);

  const countWhere = useCallback(
    (skip: keyof Filters, pred: (r: NoAgentRow) => boolean) => all.filter((r) => matches(r, filters, skip) && pred(r)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, search, status, contract, pool, position, value, state, matchIds]
  );

  const pickRequest = useCallback((id: string | null) => {
    setRequestId(id);
    setMatchState(null);
    setIncludeStretch(false);
    setSort((cur) => (id ? 'match' : cur === 'match' ? 'opportunity' : cur));
    const url = new URL(window.location.href);
    if (id) url.searchParams.set('request', id); else url.searchParams.delete('request');
    window.history.replaceState(null, '', url.toString());
  }, []);

  // /no-agent?request=ID opens with that request selected (e.g. from a link on the Requests page).
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('request');
    if (id) { setRequestId(id); setSort('match'); }
  }, []);
  // A request that was closed or deleted in the meantime clears itself.
  useEffect(() => {
    if (requestId && requests.length > 0 && !requests.some((r) => r.id === requestId)) pickRequest(null);
  }, [requests, requestId, pickRequest]);

  const stats = useMemo(() => {
    const live = all.filter((r) => r.triage?.status !== 'dismissed');
    return {
      open: live.length,
      free: live.filter((r) => r.isFreeAgent).length,
      newThisWeek: live.filter((r) => r.isNew).length,
      contacted: all.filter((r) => r.triage?.status === 'contacted').length,
    };
  }, [all]);

  const activeFilterCount =
    (status !== 'all' ? 1 : 0) + (contract !== 'all' ? 1 : 0) + (pool !== 'all' ? 1 : 0) + (position ? 1 : 0) +
    (value !== 'all' ? 1 : 0) + (state !== 'open' ? 1 : 0) + (requestId ? 1 : 0) + (sort !== 'opportunity' && sort !== 'match' ? 1 : 0);

  const clearFilters = () => {
    setStatus('all'); setContract('all'); setPool('all'); setPosition(null); setValue('all'); setState('open'); setSort('opportunity');
    if (requestId) pickRequest(null);
  };

  const onAddToShortlist = useCallback(async (row: NoAgentRow) => {
    if (!user) return;
    setAddingUrl(row.tmUrl);
    try {
      const account = await getCurrentAccountForShortlist(user);
      const result = await callShortlistAdd({
        platform: 'men',
        tmProfileUrl: row.tmUrl,
        playerImage: row.image ?? null,
        playerName: row.name ?? null,
        playerPosition: row.position ?? null,
        playerAge: row.age != null ? String(row.age) : null,
        playerNationality: row.nationality ?? null,
        playerNationalityFlag: row.nationalityFlag ?? null,
        clubJoinedName: row.club ?? null,
        transferDate: row.contractExpires ?? null,
        marketValue: row.marketValue ?? null,
        addedByAgentId: account.id,
        addedByAgentName: account.name ?? null,
        addedByAgentHebrewName: account.hebrewName ?? null,
      });
      if (result.status === 'added') enrichShortlistInstagram(row.tmUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add');
    } finally {
      setAddingUrl(null);
    }
  }, [user]);

  const onSetTriage = useCallback(async (row: NoAgentRow, st: 'contacted' | 'dismissed', note?: string) => {
    if (!user) return;
    try {
      const account = await getCurrentAccountForShortlist(user);
      const data: NoAgentTriage = {
        status: st,
        byId: account.id ?? '',
        byName: (document.documentElement.lang === 'he' ? account.hebrewName || account.name : account.name || account.hebrewName) ?? '',
        at: Date.now(),
        ...(note ? { note } : {}),
      };
      await setDoc(doc(db, COLLECTIONS.triage, row.tmId), data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    }
  }, [user]);

  const onClearTriage = useCallback(async (row: NoAgentRow) => {
    try {
      await deleteDoc(doc(db, COLLECTIONS.triage, row.tmId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    }
  }, []);

  if (loading || !user) return <BritLoader fullPage={true} />;

  const requestOptions: RequestOption[] = requests.map((r) => ({
    id: r.id, clubName: r.clubName, clubLogo: r.clubLogo, position: r.position, minAge: r.minAge, maxAge: r.maxAge,
    ageDoesntMatter: r.ageDoesntMatter, foot: r.dominateFoot, transferFee: r.transferFee, salaryRange: r.salaryRange,
    euOnly: r.euOnly, minHeight: r.minHeight, notes: r.notes, clubCountry: r.clubCountry,
  }));

  return (
    <>
    {selectedRequest && <RequestMatcher request={selectedRequest} players={players} onResult={setMatchState} />}
    <MenNoAgent
      requests={requestOptions}
      requestId={requestId}
      setRequestId={pickRequest}
      includeStretch={includeStretch}
      setIncludeStretch={setIncludeStretch}
      matchLoading={!!selectedRequest && (!matchState || matchState.loading)}
      stats={stats}
      lastRun={lastRun}
      loading={listLoading}
      error={error}
      rows={rows}
      filteredCount={rows.length}
      totalCount={all.length}
      search={search}
      setSearch={setSearch}
      statusOptions={STATUS_ORDER.map((k) => ({ key: k, count: countWhere('status', (r) => r.agentStatus === k) }))}
      statusFilter={status}
      setStatusFilter={setStatus}
      contractOptions={CONTRACT_ORDER.map((k) => ({ key: k, count: countWhere('contract', (r) => contractBucket(r) === k) }))}
      contractFilter={contract}
      setContractFilter={setContract}
      poolOptions={POOL_IDS.map((k) => ({ key: k, count: countWhere('pool', (r) => r.pools.includes(k)) }))}
      poolFilter={pool}
      setPoolFilter={setPool}
      positionOptions={POSITION_GROUPS.map((k) => ({ key: k as string, count: countWhere('position', (r) => positionGroup(r.position) === k) }))}
      positionFilter={position}
      setPositionFilter={setPosition}
      valueOptions={VALUE_BANDS.map((b) => ({
        key: b.key,
        count: b.key === 'all' ? all.length : countWhere('value', (r) => r.marketValueEur >= (b.min ?? 0) && r.marketValueEur < (b.max ?? Infinity)),
      }))}
      valueFilter={value}
      setValueFilter={setValue}
      stateOptions={(['open', 'contacted', 'dismissed', 'all'] as StateFilter[]).map((k) => ({ key: k, count: countWhere('state', (r) => k === 'all' || stateOf(r) === k) }))}
      stateFilter={state}
      setStateFilter={setState}
      sort={sort}
      setSort={setSort}
      activeFilterCount={activeFilterCount}
      clearFilters={clearFilters}
      shortlistUrls={shortlistUrls}
      addingUrl={addingUrl}
      onAddToShortlist={onAddToShortlist}
      onSetTriage={onSetTriage}
      onClearTriage={onClearTriage}
    />
    </>
  );
}
