'use client';

/**
 * Men platform "No Agent" signal: players whose Transfermarkt agent row is empty, says "no agent"
 * or says "Relatives". PRESENTATIONAL ONLY: loading, filtering, sorting, shortlist and triage writes
 * live in app/no-agent/page.tsx; this renders the BRIT room layout and calls the handlers it gets.
 */

import { useState } from 'react';
import Link from 'next/link';
import { useLanguage } from '@/contexts/LanguageContext';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import BritRail from '@/components/BritRail';
import BritPlatformSwitch from '@/components/BritPlatformSwitch';
import BritFilterSheetPortal from '@/components/BritFilterSheetPortal';
import type { ContractBucket } from '@/lib/noAgent/view';
import { bucketLabel, reasonLabel } from '@/lib/matching/i18n';
import type { MatchResult } from '@/lib/matching/engine';
import type { AgentStatus, NoAgentPlayer, NoAgentRunSummary, NoAgentTriage, PoolId } from '@/lib/noAgent/types';

export interface NoAgentRow extends NoAgentPlayer {
  triage?: NoAgentTriage;
  isNew: boolean;
  /** Fit against the selected request (only when one is selected). */
  match?: MatchResult;
}

/** A pending club request, as the filter shows it. */
export interface RequestOption {
  id: string;
  clubName?: string;
  clubLogo?: string;
  clubCountry?: string;
  position?: string;
  minAge?: number;
  maxAge?: number;
  ageDoesntMatter?: boolean;
  foot?: string;
  transferFee?: string;
  salaryRange?: string;
  euOnly?: boolean;
  minHeight?: number;
  notes?: string;
}

export type StateFilter = 'open' | 'contacted' | 'dismissed' | 'all';
export type SortKey = 'match' | 'opportunity' | 'newest' | 'value' | 'contract';

interface Counted<K extends string> { key: K; count: number }

export interface MenNoAgentProps {
  requests: RequestOption[];
  requestId: string | null;
  setRequestId: (id: string | null) => void;
  includeStretch: boolean;
  setIncludeStretch: (v: boolean) => void;
  matchLoading: boolean;
  stats: { open: number; free: number; newThisWeek: number; contacted: number };
  lastRun: NoAgentRunSummary | null;
  loading: boolean;
  error: string | null;
  rows: NoAgentRow[];
  filteredCount: number;
  totalCount: number;

  search: string;
  setSearch: (v: string) => void;
  statusOptions: Counted<AgentStatus>[];
  statusFilter: AgentStatus | 'all';
  setStatusFilter: (v: AgentStatus | 'all') => void;
  contractOptions: Counted<ContractBucket>[];
  contractFilter: ContractBucket | 'all';
  setContractFilter: (v: ContractBucket | 'all') => void;
  poolOptions: Counted<PoolId>[];
  poolFilter: PoolId | 'all';
  setPoolFilter: (v: PoolId | 'all') => void;
  positionOptions: Counted<string>[];
  positionFilter: string | null;
  setPositionFilter: (v: string | null) => void;
  valueOptions: Counted<string>[];
  valueFilter: string;
  setValueFilter: (v: string) => void;
  stateOptions: Counted<StateFilter>[];
  stateFilter: StateFilter;
  setStateFilter: (v: StateFilter) => void;
  sort: SortKey;
  setSort: (v: SortKey) => void;
  activeFilterCount: number;
  clearFilters: () => void;

  shortlistUrls: Set<string>;
  addingUrl: string | null;
  onAddToShortlist: (row: NoAgentRow) => void;
  onSetTriage: (row: NoAgentRow, status: 'contacted' | 'dismissed', note?: string) => void;
  onClearTriage: (row: NoAgentRow) => void;
}

const VALUE_LABELS: Record<string, string> = {
  all: 'contract_finisher_filter_value_all',
  '100k_150k': 'no_agent_value_100k_150k',
  '150k_500k': 'contract_finisher_filter_value_150k_500k',
  '500k_1m': 'contract_finisher_filter_value_500k_1m',
  '1m_2m': 'contract_finisher_filter_value_1m_2m',
  '2m_3m': 'contract_finisher_filter_value_2m_3m',
  '3m_4m': 'contract_finisher_filter_value_3m_4m',
  '4m_6m': 'contract_finisher_filter_value_4m_6m',
};
const POSITION_LABELS = ['GK', 'DEF', 'MID', 'FWD'];
const SORTS: SortKey[] = ['opportunity', 'newest', 'value', 'contract'];

const requestLine = (r: RequestOption, t: (k: string) => string) => {
  const age = r.ageDoesntMatter || (!r.minAge && !r.maxAge) ? '' : ` · ${r.minAge || '…'}-${r.maxAge || '…'}`;
  return `${r.clubName || '—'} · ${r.position || '—'}${age}`;
};

const clubInitials = (name?: string | null) =>
  (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '··';

function useWhen() {
  const { isRtl } = useLanguage();
  return (ms: number) => new Date(ms).toLocaleDateString(isRtl ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function MenNoAgent(props: MenNoAgentProps) {
  const {
    requests, requestId, setRequestId, includeStretch, setIncludeStretch, matchLoading,
    stats, lastRun, loading, error, rows, filteredCount, totalCount,
    search, setSearch, statusOptions, statusFilter, setStatusFilter, contractOptions, contractFilter, setContractFilter,
    poolOptions, poolFilter, setPoolFilter, positionOptions, positionFilter, setPositionFilter, valueOptions, valueFilter,
    setValueFilter, stateOptions, stateFilter, setStateFilter, sort, setSort, activeFilterCount, clearFilters,
    shortlistUrls, addingUrl, onAddToShortlist, onSetTriage, onClearTriage,
  } = props;

  const { t, lang, setLang, isRtl } = useLanguage();
  const when = useWhen();
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const isMobileSheet = useMediaQuery('(max-width: 900px)');
  const dateStr = new Date().toLocaleDateString(isRtl ? 'he-IL' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric' });
  const timeStr = new Date().toLocaleTimeString(isRtl ? 'he-IL' : 'en-US', { hour: '2-digit', minute: '2-digit' });
  const selectedRequest = requests.find((r) => r.id === requestId) ?? null;
  const showing = t('no_agent_showing').replace('{n}', String(filteredCount)).replace('{total}', String(totalCount));

  const chips = <K extends string>(opts: Counted<K>[], value: K | null, set: (v: K) => void, label: (k: K) => string) =>
    opts.map((o) => (
      <button key={o.key} className={value === o.key ? 'on' : ''} disabled={o.count === 0 && value !== o.key} onClick={() => set(o.key)}>
        <span className="brit-ln-chip">{label(o.key)}{o.count > 0 ? <span className="c">{o.count}</span> : null}</span>
      </button>
    ));

  return (
    <div className="brit-room" dir={isRtl ? 'rtl' : 'ltr'} lang={isRtl ? 'he' : 'en'}>
      <div className="brit-app">
        <BritRail active="no-agent" />

        <div className="brit-main">
          <header className="brit-topbar">
            <div>BRIT / <strong>{t('nav_no_agent')}</strong> / {dateStr}</div>
            <div className="brit-actions">
              <BritPlatformSwitch />
              <button onClick={() => setLang(lang === 'en' ? 'he' : 'en')}>{lang === 'en' ? 'HE / EN' : 'EN / HE'}</button>
              <span>TLV {timeStr}</span>
            </div>
          </header>

          <main className="brit-canvas">
            <header className="brit-masthead">
              <div>
                <p className="brit-kicker">{t('no_agent_kicker')}</p>
                <h1>{t('no_agent_head_a')} <span>{t('no_agent_head_b')}</span></h1>
                <p className="brit-ln-sub">{t('no_agent_subtitle')}</p>
              </div>
              <div className="brit-ln-mast">
                <div className="brit-na-scan">
                  <label>{t('no_agent_last_scan')}</label>
                  <b>{lastRun ? when(lastRun.finishedAt || lastRun.startedAt) : t('no_agent_never_scanned')}</b>
                  {lastRun && (
                    <small>
                      {t('no_agent_scan_detail')
                        .replace('{checked}', String(lastRun.profilesChecked))
                        .replace('{recipes}', String(lastRun.recipesDone))
                        .replace('{total}', String(lastRun.recipesTotal))}
                    </small>
                  )}
                </div>
              </div>
            </header>

            <section className="brit-signals brit-signals-4">
              <div className="brit-signal"><label>{t('no_agent_stat_open')}</label><strong>{String(stats.open).padStart(2, '0')}</strong><small>{t('no_agent_stat_open_note')}</small></div>
              <div className="brit-signal"><label>{t('no_agent_stat_free')}</label><strong>{String(stats.free).padStart(2, '0')}</strong><small>{t('no_agent_stat_free_note')}</small></div>
              <div className="brit-signal"><label>{t('no_agent_stat_new')}</label><strong className="brit-ln-saved-num">{String(stats.newThisWeek).padStart(2, '0')}</strong><small>{t('no_agent_stat_new_note')}</small></div>
              <div className="brit-signal"><label>{t('no_agent_stat_contacted')}</label><strong>{String(stats.contacted).padStart(2, '0')}</strong><small>{t('no_agent_stat_contacted_note')}</small></div>
            </section>

            <div className="brit-mfilter">
              <label className="brit-search brit-mfilter-search">
                <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('no_agent_search')} aria-label={t('no_agent_search')} />
                {search && <button type="button" className="brit-search-clear" onClick={() => setSearch('')} aria-label={t('players_clear_filters')}>×</button>}
              </label>
              <button type="button" className="brit-mfilter-btn" onClick={() => setFilterSheetOpen(true)} aria-expanded={filterSheetOpen}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 4h18M6 12h12M10 20h4" /></svg>
                <span>{t('filters')}</span>
                {activeFilterCount > 0 && <span className="brit-mfilter-count">{activeFilterCount}</span>}
              </button>
            </div>

            <BritFilterSheetPortal active={isMobileSheet} isRtl={isRtl}>
              <div className={`brit-tray-scrim${filterSheetOpen ? ' open' : ''}`} onClick={() => setFilterSheetOpen(false)} aria-hidden />
              <section className="brit-tray" aria-label={t('filters')} data-sheet-open={filterSheetOpen ? 'true' : 'false'}>
                <div className="brit-tray-sheet-head">
                  <h3>{t('filters')}</h3>
                  <button type="button" onClick={() => setFilterSheetOpen(false)} aria-label={t('common_close') || 'Close'}>×</button>
                </div>
                <div className="brit-req-filterrow brit-na-reqrow">
                  <span className="brit-req-flabel">{t('no_agent_f_request')}</span>
                  <select
                    className="brit-na-select"
                    value={requestId ?? ''}
                    onChange={(e) => setRequestId(e.target.value || null)}
                    aria-label={t('no_agent_f_request')}
                  >
                    <option value="">{requests.length ? t('no_agent_request_none') : t('no_agent_request_empty')}</option>
                    {requests.map((r) => <option key={r.id} value={r.id}>{requestLine(r, t)}</option>)}
                  </select>
                </div>
                <label className="brit-search brit-na-deskSearch">
                  <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('no_agent_search')} />
                  {search && <button type="button" className="brit-search-clear" onClick={() => setSearch('')} aria-label={t('players_clear_filters')}>×</button>}
                </label>

                <div className="brit-req-filterrow">
                  <span className="brit-req-flabel">{t('no_agent_f_status')}</span>
                  <div className="brit-req-chipset">
                    <button className={statusFilter === 'all' ? 'on' : ''} onClick={() => setStatusFilter('all')}>
                      <span className="brit-ln-chip">{t('no_agent_status_all')}</span>
                    </button>
                    {chips(statusOptions, statusFilter === 'all' ? null : statusFilter, (k) => setStatusFilter(statusFilter === k ? 'all' : k), (k) => t(`no_agent_status_${k}`))}
                  </div>
                </div>
                <div className="brit-req-filterrow">
                  <span className="brit-req-flabel">{t('no_agent_f_contract')}</span>
                  <div className="brit-req-chipset">
                    <button className={contractFilter === 'all' ? 'on' : ''} onClick={() => setContractFilter('all')}>
                      <span className="brit-ln-chip">{t('releases_all')}</span>
                    </button>
                    {chips(contractOptions, contractFilter === 'all' ? null : contractFilter, (k) => setContractFilter(contractFilter === k ? 'all' : k), (k) => t(`no_agent_contract_${k}`))}
                  </div>
                </div>
                <div className="brit-req-filterrow">
                  <span className="brit-req-flabel">{t('releases_position')}</span>
                  <div className="brit-req-chipset">
                    <button className={!positionFilter ? 'on' : ''} onClick={() => setPositionFilter(null)}><span className="brit-ln-chip">{t('releases_all')}</span></button>
                    {chips(positionOptions.filter((o) => POSITION_LABELS.includes(o.key)), positionFilter, (k) => setPositionFilter(positionFilter === k ? null : k), (k) => k)}
                  </div>
                </div>
                <div className="brit-req-filterrow">
                  <span className="brit-req-flabel">{t('returnee_room_value')}</span>
                  <div className="brit-req-chipset">
                    {valueOptions.map((v) => (
                      <button key={v.key} className={valueFilter === v.key ? 'on' : ''} disabled={v.key !== 'all' && v.count === 0 && valueFilter !== v.key} onClick={() => setValueFilter(valueFilter === v.key ? 'all' : v.key)}>
                        <span className="brit-ln-chip">{t(VALUE_LABELS[v.key] ?? v.key)}{v.key !== 'all' && v.count > 0 ? <span className="c">{v.count}</span> : null}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="brit-req-filterrow">
                  <span className="brit-req-flabel">{t('no_agent_f_pool')}</span>
                  <div className="brit-req-chipset">
                    <button className={poolFilter === 'all' ? 'on' : ''} onClick={() => setPoolFilter('all')}><span className="brit-ln-chip">{t('releases_all')}</span></button>
                    {chips(poolOptions, poolFilter === 'all' ? null : poolFilter, (k) => setPoolFilter(poolFilter === k ? 'all' : k), (k) => t(`no_agent_pool_${k}`))}
                  </div>
                </div>
                <div className="brit-req-filterrow">
                  <span className="brit-req-flabel">{t('no_agent_f_state')}</span>
                  <div className="brit-req-chipset">{chips(stateOptions, stateFilter, setStateFilter, (k) => t(`no_agent_state_${k}`))}</div>
                </div>
                <div className="brit-req-filterrow">
                  <span className="brit-req-flabel">{t('no_agent_f_sort')}</span>
                  <div className="brit-req-chipset">
                    {(requestId ? (['match', ...SORTS] as SortKey[]) : SORTS).map((s) => (
                      <button key={s} className={sort === s ? 'on' : ''} onClick={() => setSort(s)}><span className="brit-ln-chip">{t(`no_agent_sort_${s}`)}</span></button>
                    ))}
                  </div>
                </div>

                <div className="brit-tray-sheet-foot">
                  {activeFilterCount > 0 && <button type="button" className="reset" onClick={clearFilters}>{t('players_clear_filters')}</button>}
                  <button type="button" className="apply" onClick={() => setFilterSheetOpen(false)}>{showing}</button>
                </div>
              </section>
            </BritFilterSheetPortal>

            {selectedRequest && (
              <section className="brit-na-req" aria-label={t('no_agent_f_request')}>
                <div className="brit-na-req-head">
                  {selectedRequest.clubLogo && <img src={selectedRequest.clubLogo} alt="" />}
                  <div>
                    <b>{selectedRequest.clubName || '—'}</b>
                    <small>{[selectedRequest.clubCountry, selectedRequest.position].filter(Boolean).join(' · ')}</small>
                  </div>
                  <div className="brit-na-req-actions">
                    <label className="brit-na-check">
                      <input type="checkbox" checked={includeStretch} onChange={(e) => setIncludeStretch(e.target.checked)} />
                      <span>{t('no_agent_match_include_stretch')}</span>
                    </label>
                    <button type="button" onClick={() => setRequestId(null)}>{t('no_agent_request_clear')}</button>
                  </div>
                </div>
                <div className="brit-na-req-facts">
                  {!selectedRequest.ageDoesntMatter && (selectedRequest.minAge || selectedRequest.maxAge) ? <span>{t('no_agent_f_age')}: {selectedRequest.minAge || '…'}-{selectedRequest.maxAge || '…'}</span> : null}
                  {selectedRequest.foot && selectedRequest.foot.toLowerCase() !== 'any' ? <span>{selectedRequest.foot}</span> : null}
                  {selectedRequest.transferFee ? <span>{selectedRequest.transferFee}</span> : null}
                  {selectedRequest.salaryRange ? <span>{selectedRequest.salaryRange}</span> : null}
                  {selectedRequest.euOnly ? <span>EU</span> : null}
                  {selectedRequest.minHeight ? <span>{selectedRequest.minHeight}+ cm</span> : null}
                </div>
                {selectedRequest.notes && <p className="brit-na-req-notes">{selectedRequest.notes}</p>}
                <p className="brit-na-req-count">
                  {matchLoading ? t('no_agent_request_loading') : t('no_agent_request_count').replace('{n}', String(filteredCount))}
                </p>
              </section>
            )}

            <p className="brit-result-count">{showing}</p>
            <p className="brit-na-caveat">{t('no_agent_caveat')}</p>

            {error ? (
              <div className="brit-empty">{error}</div>
            ) : rows.length === 0 && loading ? (
              <div className="brit-empty">{t('no_agent_loading')}</div>
            ) : rows.length === 0 ? (
              <div className="brit-empty">{totalCount === 0 ? t('no_agent_empty') : selectedRequest && !matchLoading ? t('no_agent_match_none') : t('no_agent_empty_filters')}</div>
            ) : (
              <div className="brit-ln-feed">
                {rows.map((r) => (
                  <NoAgentCard
                    key={r.tmId}
                    row={r}
                    isInShortlist={shortlistUrls.has(r.tmUrl)}
                    isAdding={addingUrl === r.tmUrl}
                    onAddToShortlist={onAddToShortlist}
                    onSetTriage={onSetTriage}
                    onClearTriage={onClearTriage}
                  />
                ))}
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}

function MatchStrip({ match }: { match: MatchResult }) {
  const { t, isRtl } = useLanguage();
  const codes = [...match.reasons.filter((c) => !/_position$/.test(c)).slice(0, 4), ...match.warnings.slice(0, 2)];
  return (
    <div className={`brit-na-match ${match.bucket}`}>
      <div className="brit-na-match-top">
        <span className="brit-na-bucket">{bucketLabel(match.bucket, isRtl)}</span>
        <b>{t('no_agent_match_score').replace('{n}', String(Math.round(match.score)))}</b>
      </div>
      <div className="brit-na-reasons">
        {codes.map((c) => <span key={c} className={match.warnings.includes(c) ? 'warn' : ''}>{reasonLabel(c, isRtl)}</span>)}
      </div>
    </div>
  );
}

export function NoAgentCard({
  row, isInShortlist, isAdding, onAddToShortlist, onSetTriage, onClearTriage,
}: {
  row: NoAgentRow;
  isInShortlist: boolean;
  isAdding: boolean;
  onAddToShortlist: (row: NoAgentRow) => void;
  onSetTriage: (row: NoAgentRow, status: 'contacted' | 'dismissed', note?: string) => void;
  onClearTriage: (row: NoAgentRow) => void;
}) {
  const { t, isRtl } = useLanguage();
  const when = useWhen();
  const [logoOk, setLogoOk] = useState(!!row.clubLogo);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState(row.triage?.note ?? '');
  const tri = row.triage;

  const contractEnd = row.contractEndsAt
    ? new Date(row.contractEndsAt).toLocaleDateString(isRtl ? 'he-IL' : 'en-GB', { month: 'short', year: 'numeric' })
    : row.contractExpires || '—';
  const daysAgo = Math.max(0, Math.floor((Date.now() - row.checkedAt) / 86_400_000));
  const badge = row.isFreeAgent ? t('no_agent_badge_free') : row.isNew ? t('no_agent_badge_new') : null;
  const statusText = t(`no_agent_status_${row.agentStatus}`);

  const open = () => window.open(row.tmUrl, '_blank', 'noopener,noreferrer');
  const onTopClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('a,button')) return;
    open();
  };

  return (
    <article className={`brit-ln-card brit-na-card${tri?.status === 'dismissed' ? ' dismissed' : ''}${tri?.status === 'contacted' ? ' contacted' : ''}`}>
      {badge && <span className="brit-ln-badge">{badge}</span>}

      <div className="brit-ln-top" role="button" tabIndex={0} onClick={onTopClick}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}>
        {row.nationalityFlag ? <img className="brit-ln-flagbg" src={row.nationalityFlag} alt="" aria-hidden="true" /> : <div className="brit-ln-flagbg-ph" aria-hidden="true" />}
        <div className="brit-ln-portrait"><img src={row.image || 'https://via.placeholder.com/72'} alt="" /></div>
        <div className="brit-ln-who">
          <div className="nm" title={row.name}>{row.name || (isRtl ? 'לא ידוע' : 'Unknown')}</div>
          <div className="meta">
            <span className="pos">{row.position || '—'}</span>
            {row.age != null && <span className="age">{t('players_age_display').replace('{age}', String(row.age))}</span>}
            {row.nationality && <span className="nat">{row.nationality}</span>}
          </div>
        </div>
      </div>

      <div className="brit-na-status" title={t(`no_agent_status_${row.agentStatus}_hint`)}>
        <span className={`brit-na-pill ${row.agentStatus}`}>{statusText}</span>
        <small>{daysAgo === 0 ? t('no_agent_checked_today') : t('no_agent_checked_days').replace('{n}', String(daysAgo))}</small>
      </div>

      {row.match && <MatchStrip match={row.match} />}

      <div className="brit-ln-facts">
        <div className="val"><label>{t('returnee_market_value')}</label><b>{row.marketValue || '—'}</b></div>
        <div className="ends"><label>{t('no_agent_contract_ends')}</label><b>{row.isFreeAgent ? t('no_agent_free_agent') : contractEnd}</b></div>
      </div>

      <div className="brit-na-club">
        <label>{t('no_agent_club')}</label>
        <div className="cn">
          {row.club ? (
            <>
              {logoOk && row.clubLogo ? <img className="logo" src={row.clubLogo} alt="" onError={() => setLogoOk(false)} /> : <div className="logo ph">{clubInitials(row.club)}</div>}
              <span className="cnm" title={row.club}>{row.club}</span>
            </>
          ) : <span className="cnm free">{t('no_agent_free_agent')}</span>}
        </div>
        <div className="brit-na-pools">{row.pools.map((p) => <span key={p}>{t(`no_agent_pool_${p}`)}</span>)}</div>
      </div>

      {tri && (
        <div className={`brit-na-triage ${tri.status}`}>
          <b>{(tri.status === 'contacted' ? t('no_agent_contacted_by') : t('no_agent_dismissed_by')).replace('{name}', tri.byName || '—')}</b>
          <span>{when(tri.at)}</span>
          {tri.note && <p>{tri.note}</p>}
        </div>
      )}

      {noteOpen && (
        <div className="brit-na-note">
          <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('no_agent_note_placeholder')} rows={2} maxLength={500} />
          <button type="button" onClick={() => { onSetTriage(row, 'contacted', note.trim()); setNoteOpen(false); }}>{t('no_agent_action_save')}</button>
        </div>
      )}

      <div className="brit-ln-actions">
        {isInShortlist ? (
          <>
            <span className="saved"><svg viewBox="0 0 24 24"><path d="M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2z" /></svg>{t('releases_saved')}</span>
            <Link className="viewsl" href="/shortlist">{t('releases_view_shortlist')} {isRtl ? '←' : '→'}</Link>
          </>
        ) : (
          <button className="save" disabled={isAdding} onClick={() => onAddToShortlist(row)}>
            <svg viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" /></svg>
            {isAdding ? t('shortlist_adding') : t('releases_bookmark')}
          </button>
        )}
        {tri?.status === 'contacted' ? (
          <button className="save" onClick={() => onClearTriage(row)}>{t('no_agent_action_uncontact')}</button>
        ) : tri?.status === 'dismissed' ? (
          <button className="save" onClick={() => onClearTriage(row)}>{t('no_agent_action_restore')}</button>
        ) : (
          <>
            <button className="save" onClick={() => setNoteOpen((v) => !v)}>{t('no_agent_action_contacted')}</button>
            <button className="save" onClick={() => onSetTriage(row, 'dismissed')}>{t('no_agent_action_dismiss')}</button>
          </>
        )}
        <a className="save" href={row.tmUrl} target="_blank" rel="noopener noreferrer">{isRtl ? 'טרנספרמרקט ↗' : 'Transfermarkt ↗'}</a>
      </div>
    </article>
  );
}
