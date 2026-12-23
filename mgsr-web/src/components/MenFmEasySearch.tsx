'use client';

/**
 * Men platform: FM Easy Search.
 * Search the Football Manager player index by club requirements, then resolve each FM profile
 * to its Transfermarkt profile (name + age + club) with a short "why this player" list.
 * Data: POST /api/fm-easy-search/search, GET /api/fm-easy-search/tm-match.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import BritRail from '@/components/BritRail';
import BritPlatformSwitch from '@/components/BritPlatformSwitch';
import { apiHeaders } from '@/lib/matchday/clientApi';
import { callShortlistAdd } from '@/lib/callables';
import { getCurrentAccountForShortlist } from '@/lib/accounts';
import { enrichShortlistInstagram } from '@/lib/outreach';
import { extractPlayerIdFromUrl } from '@/lib/api';
import type { RequestForSearch } from '@/lib/tmSearchFromRequest';
import {
  EMPTY_FM_FORM,
  FM_ABILITY_PRESETS,
  FM_POSITIONS,
  describeFmForm,
  isEmptyFmForm,
  requestToFmForm,
  type FmPlayer,
  type FmReason,
  type FmSearchForm,
  type TmMatchConfidence,
} from '@/lib/fmEasySearch';

interface FmResult extends FmPlayer {
  reasons: FmReason[];
}

interface TmMatch {
  tmProfile: string;
  playerName: string;
  playerImage?: string;
  playerAge?: string;
  playerPosition?: string;
  playerValue?: string;
  currentClub?: string;
  currentClubLogo?: string;
  nationality?: string;
  nationalityFlag?: string;
  confidence: TmMatchConfidence;
}

type TmState =
  | { status: 'loading' }
  | { status: 'none' }
  | { status: 'error' }
  | { status: 'found'; match: TmMatch };

interface LiveDebug {
  fields: number;
  sent: Record<string, string>;
  local: string[];
  rowsParsed: number;
  detailFetched: number;
}

interface SearchResponse {
  source?: 'live' | 'index';
  debug?: LiveDebug;
  players: FmResult[];
  total: number;
  scanned: number;
  truncated: boolean;
  indexCount: number | null;
  indexImportedAt: number | null;
}

interface ClubRequestDoc extends RequestForSearch {
  id: string;
  clubName?: string;
  status?: string;
  createdAt?: number;
}

/** TM profiles are looked up automatically for the first cards only; the rest on demand. */
const AUTO_TM_COUNT = 12;
const TM_CONCURRENCY = 2;

function fill(text: string, params?: Record<string, string | number>): string {
  if (!params) return text;
  return Object.entries(params).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), text);
}

export default function MenFmEasySearch() {
  const { user } = useAuth();
  const { t, lang, setLang, isRtl } = useLanguage();

  const [form, setForm] = useState<FmSearchForm>(EMPTY_FM_FORM);
  const [requests, setRequests] = useState<ClubRequestDoc[]>([]);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [source, setSource] = useState<'live' | 'index'>('live');
  const [data, setData] = useState<SearchResponse | null>(null);
  const [tm, setTm] = useState<Record<string, TmState>>({});
  const [shortlisted, setShortlisted] = useState<Set<string>>(new Set());
  const [rosterIds, setRosterIds] = useState<Set<string>>(new Set());
  const [shortlistIds, setShortlistIds] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState('');

  const searchSeq = useRef(0);
  const tmQueue = useRef<FmResult[]>([]);
  const tmRunning = useRef(0);
  const tmRequested = useRef<Set<string>>(new Set());
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 2200);
  }, []);

  useEffect(() => {
    if (!user) return;
    const unsubs = [
      onSnapshot(collection(db, 'ClubRequests'), (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() } as ClubRequestDoc));
        list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        setRequests(list);
      }, () => {}),
      onSnapshot(collection(db, 'Shortlists'), (snap) => {
        setShortlistIds(new Set(snap.docs.map((d) => extractPlayerIdFromUrl(d.data().tmProfileUrl as string)).filter((x): x is string => !!x)));
      }, () => {}),
      onSnapshot(collection(db, 'Players'), (snap) => {
        setRosterIds(new Set(snap.docs.map((d) => extractPlayerIdFromUrl(d.data().tmProfile as string)).filter((x): x is string => !!x)));
      }, () => {}),
    ];
    return () => unsubs.forEach((u) => u());
  }, [user]);

  const pendingRequests = useMemo(
    () => requests.filter((r) => !!r.position && (r.status || 'pending') === 'pending'),
    [requests]
  );

  /* ── Transfermarkt resolution (small queue, 2 at a time) ── */
  const resolveTm = useCallback(async (p: FmResult, seq: number) => {
    setTm((prev) => ({ ...prev, [p.id]: { status: 'loading' } }));
    try {
      const qs = new URLSearchParams({ id: p.id, name: p.name, age: String(p.age), club: p.club });
      const res = await fetch(`/api/fm-easy-search/tm-match?${qs}`, { headers: await apiHeaders() });
      if (seq !== searchSeq.current) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { match: TmMatch | null };
      setTm((prev) => ({ ...prev, [p.id]: json.match ? { status: 'found', match: json.match } : { status: 'none' } }));
    } catch {
      if (seq !== searchSeq.current) return;
      tmRequested.current.delete(p.id);
      setTm((prev) => ({ ...prev, [p.id]: { status: 'error' } }));
    }
  }, []);

  const pumpTmQueue = useCallback((seq: number) => {
    while (tmRunning.current < TM_CONCURRENCY && tmQueue.current.length > 0) {
      const next = tmQueue.current.shift()!;
      tmRunning.current++;
      void resolveTm(next, seq).finally(() => {
        tmRunning.current--;
        if (seq === searchSeq.current) pumpTmQueue(seq);
      });
    }
  }, [resolveTm]);

  const enqueueTm = useCallback((list: FmResult[]) => {
    const seq = searchSeq.current;
    for (const p of list) {
      if (tmRequested.current.has(p.id)) continue;
      tmRequested.current.add(p.id);
      tmQueue.current.push(p);
    }
    pumpTmQueue(seq);
  }, [pumpTmQueue]);

  /* ── FM search ── */
  const runSearch = useCallback(async (f: FmSearchForm) => {
    if (isEmptyFmForm(f)) { setError(t('fm_easy_need_filter')); return; }
    const seq = ++searchSeq.current;
    tmQueue.current = [];
    tmRequested.current = new Set();
    tmRunning.current = 0;
    setTm({});
    setSearching(true);
    setError('');
    try {
      const res = await fetch('/api/fm-easy-search/search', { method: 'POST', headers: await apiHeaders(), body: JSON.stringify({ form: f, source }) });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j?.blocked ? t('fm_easy_blocked') : `HTTP ${res.status}`);
      }
      const json = (await res.json()) as SearchResponse;
      if (seq !== searchSeq.current) return;
      setData(json);
      enqueueTm(json.players.slice(0, AUTO_TM_COUNT));
    } catch (err) {
      if (seq !== searchSeq.current) return;
      console.error('FM search failed:', err);
      setData(null);
      setError(err instanceof Error && err.message === t('fm_easy_blocked') ? err.message : t('fm_easy_error'));
    } finally {
      if (seq === searchSeq.current) setSearching(false);
    }
  }, [t, enqueueTm, source]);

  const patch = (p: Partial<FmSearchForm>) => { setForm((f) => ({ ...f, ...p })); setActiveRequestId(null); };

  const onSelectRequest = (id: string) => {
    if (activeRequestId === id) { setActiveRequestId(null); setForm(EMPTY_FM_FORM); return; }
    const req = requests.find((r) => r.id === id);
    if (!req) return;
    const { form: next } = requestToFmForm(req);
    setForm(next);
    setActiveRequestId(id);
    void runSearch(next);
  };

  const onReset = () => {
    searchSeq.current++;
    setForm(EMPTY_FM_FORM);
    setActiveRequestId(null);
    setData(null);
    setError('');
    setSearching(false);
    setTm({});
  };

  /* ── Shortlist ── */
  const addToShortlist = async (m: TmMatch) => {
    if (!user) return;
    try {
      const account = await getCurrentAccountForShortlist(user);
      const result = await callShortlistAdd({
        platform: 'men',
        tmProfileUrl: m.tmProfile,
        playerImage: m.playerImage || null,
        playerName: m.playerName || null,
        playerPosition: m.playerPosition || null,
        playerAge: m.playerAge || null,
        playerNationality: m.nationality || null,
        playerNationalityFlag: m.nationalityFlag || null,
        clubJoinedName: m.currentClub ?? null,
        marketValue: m.playerValue || null,
        addedByAgentId: account.id,
        addedByAgentName: account.name ?? null,
        addedByAgentHebrewName: account.hebrewName ?? null,
      });
      if (result.status === 'added') enrichShortlistInstagram(m.tmProfile);
      setShortlisted((prev) => new Set(prev).add(m.tmProfile));
      showToast(t('fm_easy_shortlist_added'));
    } catch (err) {
      console.error('Add to shortlist failed:', err);
      showToast(t('fm_easy_error'));
    }
  };

  const players = data?.players ?? [];
  const dateStr = new Date().toLocaleDateString(isRtl ? 'he-IL' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric' });
  const timeStr = new Date().toLocaleTimeString(isRtl ? 'he-IL' : 'en-US', { hour: '2-digit', minute: '2-digit' });
  const indexEmpty = data != null && data.source === 'index' && data.scanned === 0 && (data.indexCount ?? 0) === 0;
  const notAskedTm = players.filter((p) => !tm[p.id] || tm[p.id].status === 'error');

  const num = (key: keyof FmSearchForm, label: string, placeholder?: string) => (
    <label className="fm-field">
      <span>{label}</span>
      <input type="number" inputMode="numeric" value={form[key] as string} placeholder={placeholder}
        onChange={(e) => patch({ [key]: e.target.value } as Partial<FmSearchForm>)} />
    </label>
  );

  const abilityBlock = (key: 'minCa' | 'minPa', label: string) => (
    <div className="ts-grp">
      <div className="ts-lab"><span>{label}</span><span className="val">{form[key] ? `${form[key]}+` : t('tm_search_any')}</span></div>
      <div className="ts-presets">
        {FM_ABILITY_PRESETS.map((v) => (
          <button key={v} type="button" className={`ts-chip${form[key] === String(v) ? ' on' : ''}`}
            onClick={() => patch({ [key]: form[key] === String(v) ? '' : String(v) } as Partial<FmSearchForm>)}>{v}+</button>
        ))}
      </div>
    </div>
  );

  return (
    <div className="brit-room" dir={isRtl ? 'rtl' : 'ltr'} lang={isRtl ? 'he' : 'en'}>
      <div className="brit-app">
        <BritRail active="fm-search" />
        <div className="brit-main">
          <header className="brit-topbar">
            <div>BRIT / <strong>{t('nav_fm_easy_search')}</strong> / {dateStr}</div>
            <div className="brit-actions">
              <BritPlatformSwitch />
              <button onClick={() => setLang(lang === 'en' ? 'he' : 'en')}>{lang === 'en' ? 'HE / EN' : 'EN / HE'}</button>
              <span>TLV {timeStr}</span>
            </div>
          </header>

          <main className="brit-canvas">
            <header className="brit-masthead">
              <div>
                <p className="brit-kicker">{t('fm_easy_kicker')}</p>
                <h1>{t('fm_easy_head_a')} <span>{t('fm_easy_head_b')}</span></h1>
              </div>
            </header>

            {pendingRequests.length > 0 && (
              <>
                <div className="ts-sect">
                  <span><b>{t('fm_easy_requests_title')}</b> &nbsp;{t('fm_easy_requests_hint')}</span>
                  <span>{pendingRequests.length}</span>
                </div>
                <div className="fm-reqs">
                  {pendingRequests.map((r) => (
                    <button key={r.id} type="button" className={`ts-req${activeRequestId === r.id ? ' on' : ''}`} onClick={() => onSelectRequest(r.id)}>
                      <div className="club"><div className="nm">{r.clubName || '—'}</div></div>
                      <div className="row">
                        <span className="ts-tag pos">{(r.position || '').toUpperCase()}</span>
                        {!r.ageDoesntMatter && (r.minAge || r.maxAge) ? <span className="ts-tag">{r.minAge ?? ''}–{r.maxAge ?? ''}</span> : null}
                        {r.transferFee ? <span className="ts-tag">{r.transferFee}</span> : null}
                      </div>
                    </button>
                  ))}
                </div>
              </>
            )}

            <div className="fm-src" role="group" aria-label={t('fm_easy_source')}>
              <span>{t('fm_easy_source')}</span>
              {(['live', 'index'] as const).map((s) => (
                <button key={s} type="button" className={`ts-chip${source === s ? ' on' : ''}`} onClick={() => { setSource(s); setData(null); setError(''); }}>
                  {t(`fm_easy_source_${s}`)}
                </button>
              ))}
            </div>

            <section className="fm-form" aria-label={t('fm_easy_filters')}>
              <div className="ts-sect" style={{ margin: '0 0 12px' }}><span><b>{t('fm_easy_filters')}</b></span></div>

              <div className="ts-grp">
                <div className="ts-lab"><span>{t('fm_easy_position')}</span><span className="val">{form.position || t('tm_search_any')}</span></div>
                <div className="ts-presets">
                  {FM_POSITIONS.map((p) => (
                    <button key={p} type="button" className={`ts-chip${form.position === p ? ' on' : ''}`} onClick={() => patch({ position: form.position === p ? null : p })}>{p}</button>
                  ))}
                </div>
              </div>

              <div className="fm-row">
                {num('minAge', `${t('fm_easy_age')} · ${t('fm_easy_min')}`)}
                {num('maxAge', `${t('fm_easy_age')} · ${t('fm_easy_max')}`)}
                {num('maxValue', t('fm_easy_max_value'), '1500000')}
                {num('minHeight', `${t('fm_easy_height')} · ${t('fm_easy_min')}`)}
                {num('maxHeight', `${t('fm_easy_height')} · ${t('fm_easy_max')}`)}
                {num('contractUntil', t('fm_easy_contract_until'), String(new Date().getFullYear() + 1))}
              </div>

              {abilityBlock('minCa', t('fm_easy_ca'))}
              {abilityBlock('minPa', t('fm_easy_pa'))}
              <p className="ts-pickhint">{t('fm_easy_ability_hint')}</p>

              <div className="fm-row">
                <div className="ts-grp" style={{ margin: 0 }}>
                  <div className="ts-lab"><span>{t('fm_easy_foot')}</span></div>
                  <div className="ts-presets">
                    {(['left', 'right', 'both'] as const).map((f) => (
                      <button key={f} type="button" className={`ts-chip${form.foot === f ? ' on' : ''}`} onClick={() => patch({ foot: form.foot === f ? null : f })}>{t(`player_info_foot_${f}`)}</button>
                    ))}
                  </div>
                </div>
                <label className="fm-field">
                  <span>{t('fm_easy_nationality')}</span>
                  <input type="text" value={form.nationality} onChange={(e) => patch({ nationality: e.target.value })} />
                </label>
              </div>

              <div className="fm-actions">
                <button type="button" className="ts-btn dark" disabled={searching || isEmptyFmForm(form)} onClick={() => void runSearch(form)}>
                  {searching ? t('fm_easy_searching') : t('fm_easy_search_btn')}
                </button>
                <button type="button" className="ts-btn" onClick={onReset}>{t('fm_easy_reset')}</button>
                {!isEmptyFmForm(form) && <span className="fm-desc" dir="ltr">{describeFmForm(form)}</span>}
              </div>
            </section>

            {error && <p className="ts-note">{error}</p>}

            {data && !indexEmpty && (
              <div className="ts-toolbar" style={{ marginTop: 18 }}>
                <div className="ts-count">
                  <strong>{data.total}</strong>
                  <span>
                    {fill(t('fm_easy_results'), { n: '' }).trim()}
                    {players.length > 0 && <small>{fill(t('fm_easy_shown'), { n: players.length })}</small>}
                  </span>
                </div>
                {notAskedTm.length > 0 && (
                  <button type="button" className="ts-btn" onClick={() => enqueueTm(notAskedTm)}>{t('fm_easy_tm_find_all')}</button>
                )}
              </div>
            )}
            {data?.debug && (
              <p className="ts-note soft" dir="ltr">
                {fill(t('fm_easy_debug'), {
                  sent: Object.keys(data.debug.sent).join(', ') || '—',
                  local: data.debug.local.join(', ') || '—',
                  rows: data.debug.rowsParsed,
                })}
              </p>
            )}
            {data?.truncated && <p className="ts-note soft">{fill(t('fm_easy_truncated'), { n: data.scanned })}</p>}

            {indexEmpty ? (
              <div className="ts-empty"><h4>{t('fm_easy_index_empty')}</h4></div>
            ) : searching && !data ? (
              <div className="ts-grid">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="ts-skel" />)}</div>
            ) : data && players.length === 0 ? (
              <div className="ts-empty"><h4>{t('fm_easy_no_results')}</h4><p>{t('fm_easy_no_results_hint')}</p></div>
            ) : !data && !error ? (
              <div className="ts-empty"><p style={{ margin: 0 }}>{t('fm_easy_idle')}</p></div>
            ) : (
              <div className={`ts-grid${searching ? ' fm-busy' : ''}`}>
                {players.map((p) => (
                  <FmCard key={p.id} p={p} state={tm[p.id]} t={t}
                    inRoster={(() => { const s = tm[p.id]; const id = s?.status === 'found' ? extractPlayerIdFromUrl(s.match.tmProfile) : null; return !!id && rosterIds.has(id); })()}
                    saved={(() => { const s = tm[p.id]; const id = s?.status === 'found' ? extractPlayerIdFromUrl(s.match.tmProfile) : null; return (s?.status === 'found' && shortlisted.has(s.match.tmProfile)) || (!!id && shortlistIds.has(id)); })()}
                    onFind={() => enqueueTm([p])}
                    onSave={addToShortlist} />
                ))}
              </div>
            )}

            {data?.indexCount != null && (
              <p className="ts-pickhint" style={{ marginTop: 18 }}>
                {fill(t('fm_easy_index_info'), {
                  n: data.indexCount,
                  date: data.indexImportedAt ? new Date(data.indexImportedAt).toLocaleDateString(isRtl ? 'he-IL' : 'en-US') : '—',
                })}
              </p>
            )}
          </main>
        </div>
      </div>
      <div className={`ts-toast${toast ? ' show' : ''}`} role="status">{toast}</div>
    </div>
  );
}

function FmCard({
  p, state, t, inRoster, saved, onFind, onSave,
}: {
  p: FmResult;
  state: TmState | undefined;
  t: (k: string) => string;
  inRoster: boolean;
  saved: boolean;
  onFind: () => void;
  onSave: (m: TmMatch) => void;
}) {
  return (
    <article className="fm-card">
      <header className="fm-card-h">
        <div>
          <h3>{p.name}</h3>
          <p>{p.age} · {p.club || '—'}{p.nationality ? ` · ${p.nationality}` : ''}</p>
        </div>
        <div className="fm-pos">{p.positions.slice(0, 3).map((x) => <span key={x} className="ts-tag pos">{x}</span>)}</div>
      </header>

      <div className="fm-abil" title={fill(t('fm_easy_ca_pa'), { ca: p.ca, pa: p.pa })}>
        <div className="bar"><i className="pa" style={{ width: `${Math.min(100, (p.pa / 200) * 100)}%` }} /><i className="ca" style={{ width: `${Math.min(100, (p.ca / 200) * 100)}%` }} /></div>
        <span dir="ltr">{fill(t('fm_easy_ca_pa'), { ca: p.ca, pa: p.pa })}</span>
      </div>

      <ul className="fm-why">
        {p.reasons.map((r, i) => <li key={i}>{fill(t(r.key), r.params)}</li>)}
      </ul>

      <div className="fm-tm">
        {!state && <button type="button" className="ts-btn" onClick={onFind}>{t('fm_easy_tm_find')}</button>}
        {state?.status === 'loading' && <span className="fm-muted">{t('fm_easy_tm_loading')}</span>}
        {state?.status === 'none' && <span className="fm-muted">{t('fm_easy_tm_none')}</span>}
        {state?.status === 'error' && <button type="button" className="ts-btn" onClick={onFind}>{t('fm_easy_tm_error')}</button>}
        {state?.status === 'found' && (
          <>
            <div className="fm-tm-id">
              {state.match.playerImage ? <img src={state.match.playerImage} alt="" /> : <i />}
              <div>
                <b>{state.match.playerName}</b>
                <small>{[state.match.playerPosition, state.match.playerAge, state.match.currentClub, state.match.playerValue].filter(Boolean).join(' · ')}</small>
              </div>
              <span className={`fm-conf ${state.match.confidence}`} title={t('fm_easy_tm_conf_hint')}>{t(`fm_easy_tm_conf_${state.match.confidence}`)}</span>
            </div>
            <div className="fm-tm-acts">
              <a className="ts-btn" href={state.match.tmProfile} target="_blank" rel="noopener noreferrer">{t('fm_easy_tm_open')}</a>
              {inRoster ? <span className="fm-muted">{t('fm_easy_in_roster')}</span>
                : saved ? <span className="fm-muted">{t('fm_easy_shortlist_added')}</span>
                : <button type="button" className="ts-btn dark" onClick={() => onSave(state.match)}>{t('fm_easy_shortlist_add')}</button>}
            </div>
          </>
        )}
        {p.fminsideUrl && <a className="fm-link" href={p.fminsideUrl} target="_blank" rel="noopener noreferrer">{t('fm_easy_fm_profile')}</a>}
      </div>
    </article>
  );
}
