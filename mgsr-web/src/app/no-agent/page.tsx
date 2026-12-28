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
import MenNoAgent, { type FilterGroup, type NoAgentRow, type RequestOption, type SortKey } from '@/components/MenNoAgent';
import BritLoader from '@/components/BritLoader';
import { COLLECTIONS } from '@/lib/noAgent/config';
import { CONTRACT_ORDER, POSITION_GROUPS, STATUS_ORDER, VALUE_BANDS, attrOf, compare, matches, type Filters, type GroupKey } from '@/lib/noAgent/filters';
import { toMatchPlayer } from '@/lib/noAgent/matchPlayer';
import { evaluateMatch, isVisibleMatch, type MatchRequest, type MatchResult } from '@/lib/matching/engine';
import { useMatchingContext } from '@/hooks/useMatchingContext';
import { CLUB_REQUESTS_COLLECTIONS } from '@/lib/platformCollections';
import { type NoAgentPlayer, type NoAgentRunSummary, type NoAgentTriage } from '@/lib/noAgent/types';

const DAY = 86_400_000;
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
  const [status, setStatus] = useState<Set<string>>(new Set());
  const [contract, setContract] = useState<Set<string>>(new Set());
  const [position, setPosition] = useState<Set<string>>(new Set());
  const [value, setValue] = useState<Set<string>>(new Set());
  const [showDismissed, setShowDismissed] = useState(false);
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

  const filters: Filters = { search, status, contract, position, value, showDismissed, matchIds };

  const rows = useMemo(() => all.filter((r) => matches(r, filters)).sort(compare(sort)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, search, status, contract, position, value, showDismissed, sort, matchIds]);

  const countWhere = useCallback(
    (skip: GroupKey, key: string) => all.filter((r) => matches(r, filters, skip) && attrOf[skip](r, key)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, search, status, contract, position, value, showDismissed, matchIds]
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

  const clearFilters = () => {
    setStatus(new Set()); setContract(new Set()); setPosition(new Set()); setValue(new Set());
    if (requestId) pickRequest(null);
  };

  const toggleIn = (set: Set<string>, setter: (v: Set<string>) => void) => (key: string) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key); else next.add(key);
    setter(next);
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

  const group = (id: GroupKey, label: string, keys: { key: string; label: string }[], sel: Set<string>, setter: (v: Set<string>) => void): FilterGroup => ({
    id,
    label,
    options: keys.map((k) => ({ ...k, count: countWhere(id, k.key) })),
    selected: sel,
    toggle: toggleIn(sel, setter),
    clear: () => setter(new Set()),
  });
  const groups: FilterGroup[] = [
    group('status', t('no_agent_f_status'), STATUS_ORDER.map((k) => ({ key: k, label: t(`no_agent_status_${k}`) })), status, setStatus),
    group('contract', t('no_agent_f_contract'), CONTRACT_ORDER.map((k) => ({ key: k, label: t(`no_agent_contract_${k}`) })), contract, setContract),
    group('position', t('releases_position'), POSITION_GROUPS.map((k) => ({ key: k, label: k })), position, setPosition),
    group('value', t('returnee_room_value'), VALUE_BANDS.map((b) => ({ key: b.key, label: t(b.label) })), value, setValue),
  ];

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
      groups={groups}
      sort={sort}
      setSort={setSort}
      dismissedCount={all.filter((r) => r.triage?.status === 'dismissed' && matches(r, { ...filters, showDismissed: true })).length}
      showDismissed={showDismissed}
      setShowDismissed={setShowDismissed}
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
