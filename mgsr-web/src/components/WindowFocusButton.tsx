'use client';

/**
 * "Add to Window Focus" button + quick-add dialog, used from the roster drawer and the
 * player profile. Self-contained: it reads the focus index, accounts and the current agent.
 * When the player is already in focus it becomes a link to the Window Focus page.
 */

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { usePlatform } from '@/contexts/PlatformContext';
import { getAllAccounts, getCurrentAccountForShortlist, type AccountForShortlist } from '@/lib/accounts';
import { useWindowFocusIndex } from '@/lib/windowFocusHooks';
import {
  FOCUS_TIERS, MANUAL_REASONS, MAX_FOCUS_SLOTS, MAX_TIER_A, WINDOW_FOCUS_COLLECTION,
  addFocusPlayer, defaultAsk, focusDocId, getSelectableWindows, resolveOwner,
  type FocusPlayer, type FocusTier, type ManualReason,
} from '@/lib/windowFocus';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';

interface Props {
  player: FocusPlayer;
  className?: string;
}

export default function WindowFocusButton({ player, className = '' }: Props) {
  const { t } = useLanguage();
  const { platform } = usePlatform();
  const { user } = useAuth();
  const { index } = useWindowFocusIndex(platform === 'men');
  const [open, setOpen] = useState(false);

  if (platform !== 'men' || !user) return null;
  const inFocus = index.get(player.id) ?? [];
  if (inFocus.length) {
    const best = inFocus.some((x) => x.tier === 'A') ? 'A' : 'B';
    return (
      <Link href="/window-focus" className={`${className} wf-quick in`} title={t('wf_view_focus')}>
        {t('wf_in_focus')} · {best}
      </Link>
    );
  }
  return (
    <>
      <button type="button" className={`${className} wf-quick`} onClick={() => setOpen(true)}>
        + {t('wf_add_to_focus')}
      </button>
      {open && <QuickAdd player={player} onClose={() => setOpen(false)} />}
    </>
  );
}

function QuickAdd({ player, onClose }: { player: FocusPlayer; onClose: () => void }) {
  const { t } = useLanguage();
  const { user } = useAuth();
  const windows = getSelectableWindows();
  const [windowId, setWindowId] = useState(windows[0].id);
  const [tier, setTier] = useState<FocusTier>('B');
  const [manual, setManual] = useState<ManualReason[]>([]);
  const [note, setNote] = useState('');
  const [ask, setAsk] = useState(defaultAsk(player));
  const [accounts, setAccounts] = useState<AccountForShortlist[]>([]);
  const [me, setMe] = useState<AccountForShortlist | null>(null);
  const [counts, setCounts] = useState<{ total: number; tierA: number; taken: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [host, setHost] = useState<Element | null>(null);

  useEffect(() => {
    setHost(document.querySelector('.brit-room') ?? document.body);
  }, []);
  useEffect(() => {
    if (!user) return;
    getAllAccounts().then(setAccounts).catch(() => setAccounts([]));
    getCurrentAccountForShortlist(user).then(setMe).catch(() => setMe({ id: user.uid, name: user.email || 'Unknown' }));
  }, [user]);

  // Slot usage for the chosen window.
  useEffect(() => {
    let alive = true;
    setCounts(null);
    getDocs(query(collection(db, WINDOW_FOCUS_COLLECTION), where('windowId', '==', windowId), where('status', '==', 'active')))
      .then((snap) => {
        if (!alive) return;
        const docs = snap.docs.map((d) => d.data() as { tier?: string; playerId?: string });
        setCounts({ total: docs.length, tierA: docs.filter((d) => d.tier === 'A').length, taken: snap.docs.some((d) => d.id === focusDocId(windowId, player.id)) });
      })
      .catch(() => alive && setCounts({ total: 0, tierA: 0, taken: false }));
    return () => { alive = false; };
  }, [windowId, player.id]);

  const actor = { id: me?.id, name: me?.name || user?.email || 'Unknown' };
  const full = !!counts && counts.total >= MAX_FOCUS_SLOTS;
  const tierAFull = !!counts && counts.tierA >= MAX_TIER_A;

  const submit = async () => {
    if (!note.trim()) return setMsg(t('wf_why_required'));
    if (counts?.taken) return setMsg(t('wf_already'));
    if (full) return setMsg(t('wf_full'));
    if (tier === 'A' && tierAFull) return setMsg(t('wf_tier_a_full'));
    setBusy(true);
    setMsg('');
    try {
      await addFocusPlayer({ windowId, playerId: player.id, tier, reasons: manual, note: note.trim(), ask: ask.trim(), owner: resolveOwner(player, accounts, actor), actor });
      onClose();
    } catch (e) {
      const code = (e as { code?: string })?.code;
      setMsg(code === 'permission-denied' ? t('wf_error_permission') : `${t('wf_error')}${code ? ` (${code})` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  if (!host) return null;
  return createPortal(
    <div className="wf-modal on" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="wf-m-box">
        <div className="wf-m-head"><h2>{t('wf_add_title')}</h2><button onClick={onClose} aria-label="Close">×</button></div>
        <div className="wf-m-body">
          <div className="wf-sug" style={{ gridTemplateColumns: '1fr' }}>
            <div><h5>{player.fullName}</h5><p>{[player.age, player.currentClub?.clubName, player.marketValue].filter(Boolean).join(' · ')}</p></div>
          </div>
          <div className="wf-sec" style={{ marginTop: 16 }}>
            <h4>{t('wf_pick_window')}</h4>
            <div className="wf-pills">
              {windows.map((w) => (
                <button key={w.id} className={windowId === w.id ? 'on' : ''} onClick={() => setWindowId(w.id)}>
                  {t(w.season === 'winter' ? 'wf_winter' : 'wf_summer')} {w.year}
                </button>
              ))}
            </div>
            {counts && <p className="wf-lbl" style={{ marginTop: 8 }}>{counts.total} / {MAX_FOCUS_SLOTS} {t('wf_slots')}{counts.taken ? ` · ${t('wf_already')}` : ''}</p>}
          </div>
          <div className="wf-sec">
            <h4>{t('wf_add_tier')}</h4>
            <div className="wf-pills">
              {FOCUS_TIERS.map((x) => <button key={x} className={tier === x ? 'on' : ''} onClick={() => setTier(x)}>{t('wf_tier_short')} {x}</button>)}
            </div>
          </div>
          <div className="wf-sec">
            <h4>{t('wf_thesis')}</h4>
            <div className="wf-checks">
              {MANUAL_REASONS.map((k) => (
                <label key={k} className={manual.includes(k) ? 'on' : ''}>
                  <input type="checkbox" checked={manual.includes(k)} onChange={() => setManual(manual.includes(k) ? manual.filter((x) => x !== k) : [...manual, k])} />
                  {t(`wf_reason_${k}`)}
                </label>
              ))}
            </div>
            <textarea className="wf-ta" style={{ marginTop: 12 }} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('wf_note_placeholder')} />
            <input className="wf-input" style={{ width: '100%', marginTop: 8 }} value={ask} onChange={(e) => setAsk(e.target.value)} placeholder={`${t('wf_ask')}: ${t('wf_ask_placeholder')}`} />
          </div>
          {msg && <p className="wf-lbl" style={{ color: 'var(--red)', marginBottom: 10 }}>{msg}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="wf-btn primary" onClick={submit} disabled={busy || !counts}>{t('wf_add_confirm')}</button>
            <button className="wf-btn" onClick={onClose}>{t('wf_cancel')}</button>
          </div>
        </div>
      </div>
    </div>,
    host,
  );
}
