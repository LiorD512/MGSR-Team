'use client';

/**
 * Men platform "Window Focus": the roster players we commit to pushing hard in
 * a transfer window. Tiered board + player plan drawer + add modal.
 * Data comes from window-focus/page.tsx; writes go through lib/windowFocus.ts.
 */

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLanguage } from '@/contexts/LanguageContext';
import BritRail from '@/components/BritRail';
import BritPlatformSwitch from '@/components/BritPlatformSwitch';
import type { AccountForShortlist } from '@/lib/accounts';
import {
  CLUB_HEATS, FOCUS_OUTCOMES, FOCUS_REASONS, FOCUS_STAGES, FOCUS_TIERS, MAX_FOCUS_SLOTS, MAX_TIER_A,
  addFocusPlayer, closeFocus, computeReadiness, contractMonthsOf, daysBetween, idleDays, isStepLate, needsAttention, patchFocus,
  type Actor, type ClubHeat, type FocusOutcome, type FocusReason, type FocusStage, type FocusTier, type TransferWindow, type WindowFocusEntry,
} from '@/lib/windowFocus';

export interface WFPlayer {
  id: string;
  fullName?: string;
  profileImage?: string;
  positions?: (string | undefined)[];
  marketValue?: string;
  currentClub?: { clubName?: string; clubLogo?: string };
  age?: string;
  contractExpired?: string;
  tmProfile?: string;
  haveMandate?: boolean;
  interestedInIsrael?: boolean;
}

interface Props {
  windows: TransferWindow[];
  windowId: string;
  setWindowId: (id: string) => void;
  entries: WindowFocusEntry[];
  players: WFPlayer[];
  accounts: AccountForShortlist[];
  actor: Actor;
  loading: boolean;
}

type SortKey = 'score' | 'contract' | 'due';

const posClass = (p?: string) => {
  const x = (p || '').toUpperCase();
  if (x === 'GK') return 'wf-pos-gk';
  if (['CB', 'LB', 'RB'].includes(x)) return 'wf-pos-def';
  if (['CF', 'SS', 'LW', 'RW'].includes(x)) return 'wf-pos-fwd';
  return 'wf-pos-mid';
};
const initials = (n?: string) => (n || '?').split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase();

interface Row {
  entry: WindowFocusEntry;
  player: WFPlayer | undefined;
  months: number | null;
  score: number;
}

interface Ctx {
  t: (k: string) => string;
  isRtl: boolean;
  accounts: AccountForShortlist[];
  actor: Actor;
  run: (fn: () => Promise<void>, okMsg?: string) => Promise<void>;
  flash: (m: string) => void;
  busy: boolean;
  accName: (a: AccountForShortlist) => string;
  ownerLabel: (name?: string) => string;
  timelineLabel: (code: string) => string;
  setOpenId: (id: string | null) => void;
  setTier: (r: Row, tier: FocusTier) => void;
  setStage: (r: Row, stage: FocusStage) => void;
  toggleReason: (r: Row, k: FocusReason) => void;
  removing: boolean;
  setRemoving: (v: boolean) => void;
  setAdding: (v: boolean) => void;
  active: WindowFocusEntry[];
  rows: Row[];
  win: TransferWindow | undefined;
  windowLabel: string;
  tierACount: number;
  players: WFPlayer[];
}

export default function MenWindowFocus({ windows, windowId, setWindowId, entries, players, accounts, actor, loading }: Props) {
  const { t, lang, setLang, isRtl } = useLanguage();
  const [agent, setAgent] = useState<string>('ALL');
  const [sort, setSort] = useState<SortKey>('score');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<string | null>(null); // entry.id
  const [removing, setRemoving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);

  const win = windows.find((w) => w.id === windowId) ?? windows[0];
  const now = new Date();
  const playerById = useMemo(() => new Map(players.map((p) => [p.id, p])), [players]);
  const accName = (a: AccountForShortlist) => (lang === 'he' && a.hebrewName ? a.hebrewName : a.name || '—');
  const ownerLabel = (name?: string) => {
    const a = accounts.find((x) => x.name === name || x.hebrewName === name);
    return a ? accName(a) : name || '—';
  };

  const flash = (m: string) => {
    setToast(m);
    window.setTimeout(() => setToast(""), 4200);
  };
  const run = async (fn: () => Promise<void>, okMsg?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      if (okMsg) flash(okMsg);
    } catch (e) {
      console.error('[WindowFocus]', e);
      const code = (e as { code?: string })?.code;
      flash(code === 'permission-denied' ? t('wf_error_permission') : `${t('wf_error')}${code ? ` (${code})` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  const active = useMemo(() => entries.filter((e) => e.status === 'active'), [entries]);

  const rows: Row[] = useMemo(
    () =>
      active.map((entry) => {
        const player = playerById.get(entry.playerId);
        const months = contractMonthsOf(player?.contractExpired);
        return { entry, player, months, score: computeReadiness({ entry, contractMonths: months, haveMandate: !!player?.haveMandate }) };
      }),
    [active, playerById],
  );

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (agent !== 'ALL' && r.entry.ownerId !== agent) return false;
      if (!needle) return true;
      const hay = `${r.player?.fullName ?? ''} ${r.player?.currentClub?.clubName ?? ''} ${r.entry.targets.map((x) => x.club).join(' ')}`.toLowerCase();
      return hay.includes(needle);
    });
    const dueKey = (r: Row) => (r.entry.nextStep.due && !r.entry.nextStep.done ? r.entry.nextStep.due : '9999');
    list.sort((a, b) => {
      if (sort === 'contract') return (a.months ?? 999) - (b.months ?? 999);
      if (sort === 'due') return dueKey(a).localeCompare(dueKey(b));
      return b.score - a.score;
    });
    return list;
  }, [rows, agent, q, sort]);

  const attention = rows.filter((r) => needsAttention(r.entry)).length;
  const inMotion = rows.filter((r) => r.entry.stage >= 2).length;
  const tierACount = rows.filter((r) => r.entry.tier === 'A').length;
  const daysToOpen = win ? daysBetween(now, win.start) : 0;
  const daysToClose = win ? daysBetween(now, win.end) : 0;
  const windowLabel = win ? `${t(win.season === 'winter' ? 'wf_winter' : 'wf_summer')} ${win.year}` : '';

  const openRow = rows.find((r) => r.entry.id === openId) ?? null;
  useEffect(() => {
    if (openId && !openRow) setOpenId(null);
  }, [openId, openRow]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenId(null);
        setAdding(false);
        setRemoving(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => setRemoving(false), [openId]);

  const dateStr = now.toLocaleDateString(isRtl ? 'he-IL' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric' });
  const fmtDue = (iso: string) =>
    iso ? new Date(iso + 'T12:00:00').toLocaleDateString(isRtl ? 'he-IL' : 'en-US', { day: 'numeric', month: 'short' }) : '';

  const timelineLabel = (code: string): string => {
    const [k, v] = code.split(':');
    switch (k) {
      case 'added': return `${t('wf_tl_added')} (${t('wf_tier_short')} ${v})`;
      case 'tier': return `${t('wf_tl_tier')} ${v}`;
      case 'stage': return `${t('wf_tl_stage')} ${t(`wf_stage_${v}`)}`;
      case 'note': return t('wf_tl_note');
      case 'step': return v === 'done' ? t('wf_tl_step_done') : t('wf_tl_step_set');
      case 'closed': return `${t('wf_tl_closed')}: ${t(`wf_outcome_${v}`)}`;
      case 'clubs': return t('wf_tl_clubs');
      case 'reasons': return t('wf_tl_reasons');
      case 'terms': return t('wf_tl_terms');
      default: return code;
    }
  };

  // ── actions ──
  const setTier = (r: Row, tier: FocusTier) => {
    if (tier === r.entry.tier) return;
    if (tier === 'A' && tierACount >= MAX_TIER_A) return flash(t('wf_tier_a_full'));
    run(() => patchFocus(r.entry, { tier }, actor, `tier:${tier}`));
  };
  const setStage = (r: Row, stage: FocusStage) => run(() => patchFocus(r.entry, { stage }, actor, `stage:${stage}`));
  const toggleReason = (r: Row, k: FocusReason) => {
    const has = r.entry.reasons.includes(k);
    if (has && r.entry.reasons.length === 1) return; // keep at least one reason
    const reasons = has ? r.entry.reasons.filter((x) => x !== k) : [...r.entry.reasons, k];
    run(() => patchFocus(r.entry, { reasons }, actor, 'reasons'));
  };
  const toggleDone = (r: Row) => {
    const next = !r.entry.nextStep.done;
    run(
      () => patchFocus(r.entry, { nextStep: { ...r.entry.nextStep, done: next } }, actor, next ? 'step:done' : undefined),
      next ? t('wf_done_toast') : undefined,
    );
  };

  const ctx: Ctx = {
    t, isRtl, accounts, actor, run, flash, busy, accName, ownerLabel, timelineLabel, setOpenId, setTier, setStage, toggleReason,
    removing, setRemoving, setAdding, active, rows, win, windowLabel, tierACount, players,
  };

  return (
    <div className="brit-room" dir={isRtl ? 'rtl' : 'ltr'} lang={isRtl ? 'he' : 'en'}>
      <div className="brit-app">
        <BritRail active="window-focus" />
        <div className="brit-main">
          <header className="brit-topbar">
            <div>
              BRIT / <strong>{t('nav_window_focus')}</strong> / {dateStr}
            </div>
            <div className="brit-actions">
              <BritPlatformSwitch />
              <button onClick={() => setLang(lang === 'en' ? 'he' : 'en')}>{lang === 'en' ? 'HE / EN' : 'EN / HE'}</button>
            </div>
          </header>

          <main className="brit-canvas">
            <header className="brit-masthead">
              <div>
                <p className="brit-kicker">{t('wf_kicker')}</p>
                <h1>{t('wf_head_a')} <span>{t('wf_head_b')}</span></h1>
                <p className="brit-mast-note" style={{ maxWidth: 560, marginTop: 18, textTransform: 'none', fontFamily: 'var(--body)', fontSize: 14 }}>{t('wf_lede')}</p>
              </div>
              <div className="wf-actions">
                <button className="wf-btn primary" onClick={() => setAdding(true)} disabled={!win}>{t('wf_add')}</button>
              </div>
            </header>

            {/* Window + stats */}
            <section className="brit-signals wf-signals">
              <div className="brit-signal">
                <label>{t('wf_window')}</label>
                <div className="wf-win-sel">
                  {windows.map((w) => (
                    <button key={w.id} className={w.id === windowId ? 'on' : ''} onClick={() => setWindowId(w.id)}>
                      {t(w.season === 'winter' ? 'wf_winter' : 'wf_summer')} {w.year}
                    </button>
                  ))}
                </div>
                <small>{win ? `${win.start.toLocaleDateString(isRtl ? 'he-IL' : 'en-US', { day: 'numeric', month: 'short' })} – ${win.end.toLocaleDateString(isRtl ? 'he-IL' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}</small>
              </div>
              <div className="brit-signal">
                <label>{daysToOpen > 0 ? t('wf_opens_in') : t('wf_closes_in')}</label>
                <strong className={daysToOpen > 0 ? 'brit-red' : ''}>{daysToOpen > 0 ? daysToOpen : Math.max(daysToClose, 0)}</strong>
                <small>{daysToOpen > 0 ? `${t('wf_closes_in')} ${daysToClose} ${t('wf_days')}` : t('wf_days')}</small>
              </div>
              <div className="brit-signal">
                <label>{t('wf_slots')}</label>
                <strong dir="ltr">{rows.length} / {MAX_FOCUS_SLOTS}</strong>
                <div className="wf-slotbar">{Array.from({ length: MAX_FOCUS_SLOTS }, (_, i) => <i key={i} className={i < rows.length ? 'f' : ''} />)}</div>
              </div>
              <div className="brit-signal">
                <label>{t('wf_in_motion')}</label>
                <strong>{String(inMotion).padStart(2, '0')}</strong>
                <small>{t('wf_in_motion_note')}</small>
              </div>
              <div className="brit-signal">
                <label>{t('wf_attention')}</label>
                <strong className={attention ? 'brit-red' : ''}>{String(attention).padStart(2, '0')}</strong>
                <small>{t('wf_attention_note')}</small>
              </div>
            </section>

            {/* Toolbar */}
            <div className="wf-toolbar">
              <div className="wf-chips">
                <button className={`wf-chip${agent === 'ALL' ? ' on' : ''}`} onClick={() => setAgent('ALL')}>{t('wf_all_agents')}</button>
                {accounts.filter((a) => rows.some((r) => r.entry.ownerId === a.id)).map((a) => (
                  <button key={a.id} className={`wf-chip${agent === a.id ? ' on' : ''}`} onClick={() => setAgent(a.id)}>{accName(a)}</button>
                ))}
              </div>
              <div className="wf-sp" />
              <input className="wf-input" style={{ minWidth: 220 }} placeholder={t('wf_search')} value={q} onChange={(e) => setQ(e.target.value)} />
              <div className="wf-seg">
                {([['score', 'wf_sort_readiness'], ['contract', 'wf_sort_contract'], ['due', 'wf_sort_next']] as [SortKey, string][]).map(([k, label]) => (
                  <button key={k} className={sort === k ? 'on' : ''} onClick={() => setSort(k)}>{t(label)}</button>
                ))}
              </div>
            </div>

            {loading ? (
              <div className="wf-empty">{t('wf_loading')}</div>
            ) : rows.length === 0 ? (
              <div className="wf-empty">{t('wf_empty_all')}</div>
            ) : (
              FOCUS_TIERS.map((tier) => {
                const list = visible.filter((r) => r.entry.tier === tier);
                return (
                  <section key={tier} className={`wf-tier ${tier}`}>
                    <div className="wf-tier-h">
                      <span className="wf-dot" />
                      <h2>{t(`wf_tier_${tier}`)}</h2>
                      <span className="rule">{t(`wf_tier_${tier}_rule`)}</span>
                      <span className="count">{list.length}</span>
                    </div>
                    {list.length ? (
                      <div className="wf-grid">{list.map((r) => renderCard(r))}</div>
                    ) : (
                      <div className="wf-empty">{t('wf_empty_tier')}</div>
                    )}
                  </section>
                );
              })
            )}
          </main>
        </div>
      </div>

      <div className={`wf-scrim${openRow || adding ? ' on' : ''}`} onClick={() => { setOpenId(null); setAdding(false); }} />
      <aside className={`wf-drawer${openRow ? ' on' : ''}`} aria-hidden={!openRow}>
        {openRow && <Drawer key={openRow.entry.id} r={openRow} c={ctx} />}
      </aside>
      <div className={`wf-modal${adding ? ' on' : ''}`} onClick={(e) => { if (e.target === e.currentTarget) setAdding(false); }}>
        {adding && win && <AddModal c={ctx} />}
      </div>
      <div className={`wf-toast${toast ? ' on' : ''}`}>{toast}</div>
    </div>
  );

  // ── Card ──
  function renderCard(r: Row) {
    const { entry: e, player: p } = r;
    const late = isStepLate(e, now);
    const idle = idleDays(e);
    const pos = p?.positions?.find(Boolean) || '';
    const hot = e.tier === 'A' && needsAttention(e);
    return (
      <article key={r.entry.id} className={`wf-card${hot ? ' hot' : ''}`}>
        <button className="wf-top" onClick={() => setOpenId(e.id)}>
          <div className="wf-av">
            {p?.profileImage ? <img src={p.profileImage} alt="" /> : initials(p?.fullName)}
            {pos && <em className={posClass(pos)}>{pos}</em>}
          </div>
          <div className="wf-id">
            <h3>{p?.fullName || t('wf_player_missing')}</h3>
            <p>{[p?.age && `${p.age}`, p?.currentClub?.clubName].filter(Boolean).join(' · ')}</p>
            <p style={{ marginTop: 3 }}>{t('wf_owner')} · {ownerLabel(e.ownerName)}</p>
          </div>
          <div className="wf-score"><b className={r.score >= 70 ? 'hi' : r.score < 40 ? 'lo' : ''}>{r.score}</b><small>{t('wf_readiness')}</small></div>
        </button>
        <div className="wf-facts">
          <div><label>{t('wf_value')}</label><b>{p?.marketValue || '—'}</b></div>
          <div><label>{t('wf_contract')}</label><b className={r.months != null && r.months <= 6 ? 'warn' : ''}>{p?.contractExpired && p.contractExpired !== '-' ? p.contractExpired : '—'}</b></div>
          <div><label>{t('wf_mandate')}</label><b className={p?.haveMandate ? 'ok' : 'warn'}>{p?.haveMandate ? t('wf_mandate_yes') : t('wf_mandate_no')}</b></div>
          <div><label>{t('wf_ask')}</label><b title={e.ask}>{e.ask || '—'}</b></div>
        </div>
        <div className="wf-why">
          <div className="wf-lbl">{t('wf_why')}</div>
          <div className="wf-reasons">{e.reasons.map((k) => <span key={k} className={`wf-reason ${k}`}>{t(`wf_reason_${k}`)}</span>)}</div>
          {e.note && <p className="wf-note">{e.note}<cite>{ownerLabel(e.noteBy)}{e.noteAt ? ` · ${new Date(e.noteAt).toLocaleDateString(isRtl ? 'he-IL' : 'en-US', { day: 'numeric', month: 'short' })}` : ''}</cite></p>}
        </div>
        <div className="wf-stages">{FOCUS_STAGES.map((s) => <i key={s} className={s < e.stage ? 'd' : s === e.stage ? 'cur' : ''} />)}</div>
        <div className="wf-stage-l"><span>{t('wf_stage')} · <b>{t(`wf_stage_${e.stage}`)}</b></span><span>{e.targets.length} {t('wf_clubs_count')}</span></div>
        <div className="wf-targets">
          <span className="l">{t('wf_targets')}</span>
          {e.targets.length ? e.targets.map((x) => <span key={x.club} className="wf-tg"><i className={x.heat} />{x.club}</span>) : <span className="wf-reason">{t('wf_no_targets')}</span>}
        </div>
        {idle >= 14 && <div className="wf-stale">{t('wf_idle').replace('{n}', String(idle))}</div>}
        <div className="wf-next">
          <button className={`wf-chk${e.nextStep.done ? ' done' : ''}`} disabled={!e.nextStep.text || busy} onClick={() => toggleDone(r)} aria-label={t('wf_next_step')}>{e.nextStep.done ? '✓' : ''}</button>
          <div className={`t${e.nextStep.done ? ' done' : ''}`}>{e.nextStep.text || t('wf_no_next_step')}<small>{t('wf_next_step')}</small></div>
          {e.nextStep.due && <span className={`wf-due${late ? ' late' : ''}`}>{late ? `${t('wf_late')} · ` : ''}{fmtDue(e.nextStep.due)}</span>}
          <span className="wf-owner" title={ownerLabel(e.nextStep.ownerName)}>{initials(ownerLabel(e.nextStep.ownerName))}</span>
        </div>
      </article>
    );
  }
}

// ── Drawer ──
function Drawer({ r, c }: { r: Row; c: Ctx }) {
  const { t, isRtl, accounts, actor, run, busy, accName, ownerLabel, timelineLabel, setOpenId, setTier, setStage, toggleReason, removing, setRemoving } = c;
  const { entry: e, player: p } = r;
  const [noteTxt, setNoteTxt] = useState('');
  const [clubName, setClubName] = useState('');
  const [clubHeat, setClubHeat] = useState<ClubHeat>('warm');
  const [ask, setAsk] = useState(e.ask || '');
  const [stepText, setStepText] = useState(e.nextStep.text);
  const [stepDue, setStepDue] = useState(e.nextStep.due);
  const [stepOwner, setStepOwner] = useState(e.nextStep.ownerId || e.ownerId || '');
  const pos = p?.positions?.find(Boolean) || '';

  const saveNote = () => {
    const v = noteTxt.trim();
    if (!v) return;
    run(async () => {
      await patchFocus(e, { note: v, noteBy: actor.name, noteAt: Date.now() }, actor, 'note');
      setNoteTxt('');
    }, undefined);
  };
  const addClub = () => {
    const c = clubName.trim();
    if (!c || e.targets.some((x) => x.club.toLowerCase() === c.toLowerCase())) return;
    run(async () => {
      await patchFocus(e, { targets: [...e.targets, { club: c, heat: clubHeat }] }, actor, 'clubs');
      setClubName('');
    });
  };
  const cycleHeat = (club: string) =>
    run(() => patchFocus(e, {
      targets: e.targets.map((x) => (x.club === club ? { ...x, heat: CLUB_HEATS[(CLUB_HEATS.indexOf(x.heat) + 1) % CLUB_HEATS.length] } : x)),
    }, actor, 'clubs'));
  const delClub = (club: string) => run(() => patchFocus(e, { targets: e.targets.filter((x) => x.club !== club) }, actor, 'clubs'));
  const saveAsk = () => { if (ask.trim() !== (e.ask || '')) run(() => patchFocus(e, { ask: ask.trim() }, actor, 'terms')); };
  const saveStep = () => {
    const txt = stepText.trim();
    if (!txt) return;
    const owner = accounts.find((a) => a.id === stepOwner);
    run(() => patchFocus(e, {
      nextStep: { text: txt, due: stepDue, ownerId: owner?.id ?? '', ownerName: owner?.name ?? actor.name, done: false },
      ...(owner ? { ownerId: owner.id, ownerName: owner.name ?? actor.name } : {}),
    }, actor, 'step:set'));
  };

  return (
    <>
      <div className="wf-d-head">
        <div className="wf-av" style={{ width: 64, height: 64 }}>
          {p?.profileImage ? <img src={p.profileImage} alt="" /> : initials(p?.fullName)}
          {pos && <em className={posClass(pos)}>{pos}</em>}
        </div>
        <div>
          <h2>{p?.fullName || t('wf_player_missing')}</h2>
          <p>{[p?.age, p?.currentClub?.clubName, p?.marketValue, p?.contractExpired && p.contractExpired !== '-' ? `${t('wf_contract')} ${p.contractExpired}` : ''].filter(Boolean).join(' · ')}</p>
        </div>
        <button className="x" onClick={() => setOpenId(null)} aria-label="Close">×</button>
      </div>
      <div className="wf-d-body">
        <div className="wf-sec">
          <h4>{t('wf_priority')}</h4>
          <div className="wf-pills">
            {FOCUS_TIERS.map((x) => <button key={x} className={e.tier === x ? 'on' : ''} onClick={() => setTier(r, x)}>{t('wf_tier_short')} {x}</button>)}
          </div>
        </div>

        <div className="wf-sec">
          <h4>{t('wf_thesis')} <small>{t('wf_thesis_hint')}</small></h4>
          <div className="wf-checks">
            {FOCUS_REASONS.map((k) => (
              <label key={k} className={e.reasons.includes(k) ? 'on' : ''}>
                <input type="checkbox" checked={e.reasons.includes(k)} onChange={() => toggleReason(r, k)} />
                {t(`wf_reason_${k}`)}
              </label>
            ))}
          </div>
          {e.note && <p className="wf-note" style={{ marginTop: 14 }}>{e.note}<cite>{ownerLabel(e.noteBy)}</cite></p>}
          <textarea className="wf-ta" value={noteTxt} onChange={(ev) => setNoteTxt(ev.target.value)} placeholder={t('wf_thesis_placeholder')} />
          <div style={{ marginTop: 8 }}><button className="wf-btn sm primary" onClick={saveNote} disabled={!noteTxt.trim() || busy}>{t('wf_save_note')}</button></div>
        </div>

        <div className="wf-sec">
          <h4>{t('wf_pipeline')}</h4>
          <div className="wf-pills">
            {FOCUS_STAGES.map((s) => <button key={s} className={e.stage === s ? 'on' : ''} onClick={() => setStage(r, s)}>{t(`wf_stage_${s}`)}</button>)}
          </div>
        </div>

        <div className="wf-sec">
          <h4>{t('wf_next_step')}</h4>
          <div className="wf-form">
            <input className="wf-input" value={stepText} onChange={(ev) => setStepText(ev.target.value)} placeholder={t('wf_step_text')} />
            <div className="wf-form row">
              <input className="wf-input" type="date" value={stepDue} onChange={(ev) => setStepDue(ev.target.value)} aria-label={t('wf_step_due')} />
              <select className="wf-input" value={stepOwner} onChange={(ev) => setStepOwner(ev.target.value)} aria-label={t('wf_step_owner')}>
                <option value="">—</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{accName(a)}</option>)}
              </select>
            </div>
            <div><button className="wf-btn sm primary" onClick={saveStep} disabled={!stepText.trim() || busy}>{t('wf_step_save')}</button></div>
          </div>
        </div>

        <div className="wf-sec">
          <h4>{t('wf_target_clubs')} <small>{e.targets.length}</small></h4>
          {e.targets.map((x) => (
            <div key={x.club} className="wf-club">
              <div><b>{x.club}</b>{x.status && <small>{x.status}</small>}</div>
              <span className={`wf-heat ${x.heat}`}>{t(`wf_heat_${x.heat}`)}</span>
              <button className="wf-btn sm" onClick={() => cycleHeat(x.club)} disabled={busy}>{t('wf_change')}</button>
              <button className="wf-btn sm danger" onClick={() => delClub(x.club)} disabled={busy} aria-label={t('wf_delete')}>×</button>
            </div>
          ))}
          <div className="wf-form row" style={{ gridTemplateColumns: '1fr auto auto' }}>
            <input className="wf-input" value={clubName} onChange={(ev) => setClubName(ev.target.value)} placeholder={t('wf_club_name')} onKeyDown={(ev) => { if (ev.key === 'Enter') addClub(); }} />
            <select className="wf-input" value={clubHeat} onChange={(ev) => setClubHeat(ev.target.value as ClubHeat)}>
              {CLUB_HEATS.map((h) => <option key={h} value={h}>{t(`wf_heat_${h}`)}</option>)}
            </select>
            <button className="wf-btn sm primary" onClick={addClub} disabled={!clubName.trim() || busy}>{t('wf_add_club')}</button>
          </div>
        </div>

        <div className="wf-sec">
          <h4>{t('wf_deal_terms')}</h4>
          <div className="wf-form row" style={{ gridTemplateColumns: '1fr auto' }}>
            <input className="wf-input" value={ask} onChange={(ev) => setAsk(ev.target.value)} placeholder={t('wf_ask_placeholder')} onKeyDown={(ev) => { if (ev.key === 'Enter') saveAsk(); }} />
            <button className="wf-btn sm" onClick={saveAsk} disabled={busy || ask.trim() === (e.ask || '')}>{t('wf_save')}</button>
          </div>
        </div>

        <div className="wf-sec">
          <h4>{t('wf_activity')}</h4>
          <div className="wf-tl">
            {[...e.timeline].sort((a, b) => b.at - a.at).map((x, i) => (
              <div key={i}>
                <b>{new Date(x.at).toLocaleDateString(isRtl ? 'he-IL' : 'en-US', { day: 'numeric', month: 'short' })} · {ownerLabel(x.by)}</b>
                <p>{timelineLabel(x.text)}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="wf-d-foot">
        {removing ? (
          <div style={{ width: '100%' }}>
            <div className="wf-lbl" style={{ marginBottom: 8 }}>{t('wf_outcome_title')}</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {FOCUS_OUTCOMES.map((o: FocusOutcome) => (
                <button key={o} className="wf-btn sm" disabled={busy} onClick={() => run(async () => { await closeFocus(e, o, actor); setOpenId(null); })}>{t(`wf_outcome_${o}`)}</button>
              ))}
              <button className="wf-btn sm" onClick={() => setRemoving(false)}>{t('wf_cancel')}</button>
            </div>
          </div>
        ) : (
          <>
            <Link className="wf-btn" href={`/players/${e.playerId}`}>{t('wf_open_profile')}</Link>
            {p?.tmProfile && /^https?:\/\//.test(p.tmProfile) && (
              <a className="wf-btn" href={p.tmProfile} target="_blank" rel="noopener noreferrer">{t('shortlist_open_transfermarkt')} ↗</a>
            )}
            <div className="wf-sp" />
            <button className="wf-btn danger" onClick={() => setRemoving(true)}>{t('wf_remove')}</button>
          </>
        )}
      </div>
    </>
  );
}

// ── Add modal ──
function AddModal({ c }: { c: Ctx }) {
  const { t, actor, run, flash, busy, setAdding, active, rows, win, windowLabel, tierACount, players } = c;
  const [sel, setSel] = useState<{ player: WFPlayer; reasons: FocusReason[] } | null>(null);
  const [tier, setTier2] = useState<FocusTier>('B');
  const [note, setNote] = useState('');
  const [search, setSearch] = useState('');
  const taken = new Set(active.map((e) => e.playerId));
  const full = rows.length >= MAX_FOCUS_SLOTS;

  const suggestions = useMemo(() => {
    return players
      .filter((p) => !taken.has(p.id))
      .map((p) => {
        const m = contractMonthsOf(p.contractExpired);
        const why: FocusReason[] = [];
        const hints: string[] = [];
        if (m != null && m <= 6) { why.push('contract'); hints.push(m <= 0 ? t('wf_sugg_free') : m === 1 ? t('wf_sugg_contract_1') : t('wf_sugg_contract').replace('{n}', String(m))); }
        if (!p.haveMandate) { why.push('mandate'); hints.push(t('wf_sugg_mandate')); }
        if (p.interestedInIsrael) { why.push('open_israel'); hints.push(t('wf_sugg_israel')); }
        return { p, m, why, hints, rank: (m != null && m <= 6 ? 0 : 1) + (why.length ? 0 : 5) };
      })
      // Only suggest players that have a real signal beyond "no mandate".
      .filter((x) => x.why.includes('contract') || x.why.includes('open_israel'))
      .sort((a, b) => a.rank - b.rank || (a.m ?? 999) - (b.m ?? 999))
      .slice(0, 6);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const matches = useMemo(() => {
    const n = search.trim().toLowerCase();
    if (!n) return [];
    return players.filter((p) => !taken.has(p.id) && `${p.fullName ?? ''} ${p.currentClub?.clubName ?? ''}`.toLowerCase().includes(n)).slice(0, 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const submit = () => {
    if (!sel || !win) return;
    if (tier === 'A' && tierACount >= MAX_TIER_A) return flash(t('wf_tier_a_full'));
    if (!sel.reasons.length || !note.trim()) return flash(t('wf_why_required'));
    run(async () => {
      await addFocusPlayer({ windowId: win.id, playerId: sel.player.id, tier, reasons: sel.reasons, note: note.trim(), actor });
      setAdding(false);
    });
  };

  const PlayerRow = ({ p, why, hints }: { p: WFPlayer; why?: FocusReason[]; hints?: string[] }) => {
    const pos = p.positions?.find(Boolean) || '';
    return (
      <div className="wf-sug">
        <div className="wf-av">{p.profileImage ? <img src={p.profileImage} alt="" /> : initials(p.fullName)}{pos && <em className={posClass(pos)}>{pos}</em>}</div>
        <div>
          <h5>{p.fullName}</h5>
          <p>{[p.age, p.currentClub?.clubName, p.marketValue].filter(Boolean).join(' · ')}</p>
          {!!why?.length && <div className="wf-reasons" style={{ margin: '6px 0 0' }}>{why.map((k) => <span key={k} className={`wf-reason ${k}`}>{t(`wf_reason_${k}`)}</span>)}</div>}
          {!!hints?.length && <p style={{ textTransform: 'none', fontFamily: 'var(--body)', fontSize: 12, marginTop: 6 }}>{hints.join(' · ')}</p>}
        </div>
        <div><button className="wf-btn sm primary" disabled={full} onClick={() => { setSel({ player: p, reasons: why ?? [] }); }}>{t('wf_add_confirm')}</button></div>
      </div>
    );
  };

  return (
    <div className="wf-m-box">
      <div className="wf-m-head"><h2>{t('wf_add_title')} · {windowLabel}</h2><button onClick={() => setAdding(false)} aria-label="Close">×</button></div>
      <div className="wf-m-body">
        {full && <div className="wf-empty" style={{ marginBottom: 14 }}>{t('wf_full')}</div>}
        {sel ? (
          <>
            <PlayerRowStatic p={sel.player} />
            <div className="wf-sec" style={{ marginTop: 18 }}>
              <h4>{t('wf_add_tier')}</h4>
              <div className="wf-pills">
                {FOCUS_TIERS.map((x) => <button key={x} className={tier === x ? 'on' : ''} onClick={() => setTier2(x)}>{t('wf_tier_short')} {x}</button>)}
              </div>
            </div>
            <div className="wf-sec">
              <h4>{t('wf_thesis')} <small>{t('wf_thesis_hint')}</small></h4>
              <div className="wf-checks">
                {FOCUS_REASONS.map((k) => (
                  <label key={k} className={sel.reasons.includes(k) ? 'on' : ''}>
                    <input type="checkbox" checked={sel.reasons.includes(k)} onChange={() => setSel({ ...sel, reasons: sel.reasons.includes(k) ? sel.reasons.filter((x) => x !== k) : [...sel.reasons, k] })} />
                    {t(`wf_reason_${k}`)}
                  </label>
                ))}
              </div>
              <textarea className="wf-ta" style={{ marginTop: 12 }} value={note} onChange={(ev) => setNote(ev.target.value)} placeholder={t('wf_note_placeholder')} />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="wf-btn primary" onClick={submit} disabled={busy}>{t('wf_add_confirm')}</button>
              <button className="wf-btn" onClick={() => setSel(null)}>{t('wf_cancel')}</button>
            </div>
          </>
        ) : (
          <>
            <div className="wf-sub-h">{t('wf_suggested')}</div>
            {suggestions.length ? suggestions.map((s) => <PlayerRow key={s.p.id} p={s.p} why={s.why} hints={s.hints} />) : <div className="wf-empty">{t('wf_no_suggestions')}</div>}
            <div className="wf-sub-h" style={{ marginTop: 22 }}>{t('wf_pick_roster')}</div>
            <input className="wf-input" style={{ width: '100%', marginBottom: 12 }} value={search} onChange={(ev) => setSearch(ev.target.value)} placeholder={t('wf_search_roster')} />
            {matches.map((p) => <PlayerRow key={p.id} p={p} />)}
            <p style={{ font: '10px/1.5 var(--mono)', color: 'var(--muted)', textTransform: 'uppercase', marginTop: 14 }}>{t('wf_why_required')}</p>
          </>
        )}
      </div>
    </div>
  );
}

function PlayerRowStatic({ p }: { p: WFPlayer }) {
  const pos = p.positions?.find(Boolean) || '';
  return (
    <div className="wf-sug" style={{ gridTemplateColumns: '44px 1fr' }}>
      <div className="wf-av">{p.profileImage ? <img src={p.profileImage} alt="" /> : initials(p.fullName)}{pos && <em className={posClass(pos)}>{pos}</em>}</div>
      <div><h5>{p.fullName}</h5><p>{[p.age, p.currentClub?.clubName, p.marketValue].filter(Boolean).join(' · ')}</p></div>
    </div>
  );
}
