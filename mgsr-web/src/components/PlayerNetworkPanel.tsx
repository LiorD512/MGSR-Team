'use client';

/**
 * "Network" tab content for a men roster player: which other roster players have
 * played with this player before (Transfermarkt shared matches, via /api/transfermarkt/teammates).
 * Same data and matching logic as the "Locker room network" box in MenShortlistDrawer.
 */

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { PLAYERS_COLLECTIONS } from '@/lib/platformCollections';
import { getTeammates, extractPlayerIdFromUrl } from '@/lib/api';
import type { RosterPlayer } from '@/lib/requestMatcher';

interface NetworkMatch {
  player: RosterPlayer;
  matchesPlayedTogether: number;
  minutesTogether?: number | null;
}

interface PlayerNetworkPanelProps {
  /** Firestore id of the player whose profile is open (excluded from results). */
  playerId: string;
  tmProfileUrl?: string;
  /** Name of the player whose profile is open; used in the WhatsApp message. */
  playerName?: string;
  t: (k: string) => string;
  /** Reports the number of connections so the tab can show a count. */
  onCount?: (count: number) => void;
}

export default function PlayerNetworkPanel({ playerId, tmProfileUrl, playerName, t, onCount }: PlayerNetworkPanelProps) {
  const [roster, setRoster] = useState<RosterPlayer[] | null>(null);
  const [teammates, setTeammates] = useState<Awaited<ReturnType<typeof getTeammates>> | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const unsub = onSnapshot(
      collection(db, PLAYERS_COLLECTIONS.men),
      (snap) => setRoster(snap.docs.map((d) => ({ id: d.id, ...d.data() } as RosterPlayer))),
      () => setRoster([])
    );
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!tmProfileUrl) {
      setTeammates([]);
      return;
    }
    let cancelled = false;
    setTeammates(null);
    setError(false);
    getTeammates(tmProfileUrl)
      .then((items) => { if (!cancelled) setTeammates(items); })
      .catch(() => {
        if (cancelled) return;
        setError(true);
        setTeammates([]);
      });
    return () => { cancelled = true; };
  }, [tmProfileUrl]);

  const matches: NetworkMatch[] = useMemo(() => {
    if (!roster || !teammates) return [];
    const rosterById = new Map<string, RosterPlayer>();
    for (const p of roster) {
      if (p.id === playerId) continue;
      const tmId = extractPlayerIdFromUrl(p.tmProfile);
      if (tmId) rosterById.set(tmId, p);
    }
    const out: NetworkMatch[] = [];
    for (const tm of teammates) {
      const tmId = extractPlayerIdFromUrl(tm.tmProfileUrl);
      const rp = tmId ? rosterById.get(tmId) : undefined;
      if (rp) out.push({ player: rp, matchesPlayedTogether: tm.matchesPlayedTogether, minutesTogether: tm.minutesTogether });
    }
    return out.sort((a, b) => b.matchesPlayedTogether - a.matchesPlayedTogether);
  }, [roster, teammates, playerId]);

  const loading = roster === null || teammates === null;

  useEffect(() => {
    if (!loading) onCount?.(matches.length);
  }, [loading, matches.length, onCount]);

  return (
    <section className="bp-module" style={{ maxWidth: 760 }}>
      <div className="bp-mod-head">
        <h2>{t('shortlist_drawer_locker_room')}</h2>
      </div>
      {loading ? (
        <div className="bp-empty">{t('shortlist_drawer_searching_network')}</div>
      ) : error ? (
        <div className="bp-empty">{t('player_network_error')}</div>
      ) : matches.length === 0 ? (
        <div className="bp-empty">{t('shortlist_drawer_no_network')}</div>
      ) : (
        matches.map((m) => {
          // Same pre-written message as the shortlist drawer's "Ask {name}" button.
          const firstName = (m.player.fullName || '').split(' ')[0] || '';
          const waText = `Hey ${firstName},\nHope everything is well at your side.\nI need your help with something.\nAny chance you have ${playerName || ''} contact number or some thoughts on him?\nThank you!`;
          const cleanPhone = m.player.playerPhoneNumber?.replace(/[^0-9+]/g, '');
          const waHref = cleanPhone
            ? `https://wa.me/${cleanPhone.replace('+', '')}?text=${encodeURIComponent(waText)}`
            : null;

          return (
            <div className="bp-mate" key={m.player.id}>
              <img src={m.player.profileImage || 'https://via.placeholder.com/40'} alt="" />
              <Link className="mi" href={`/players/${m.player.id}`}>
                <b>{m.player.fullName}</b>
                <span>{t('shortlist_drawer_played_together').replace('{count}', String(m.matchesPlayedTogether))}</span>
                {m.player.agentInChargeName?.trim() && (
                  <span>{t('shortlist_drawer_added_by').replace('{name}', m.player.agentInChargeName.trim())}</span>
                )}
              </Link>
              {waHref && (
                <a
                  className="bp-wa-btn"
                  href={waHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`WhatsApp ${m.player.fullName}`}
                >
                  {t('shortlist_drawer_ask_teammate').replace('{name}', firstName || 'Player')}
                </a>
              )}
            </div>
          );
        })
      )}
    </section>
  );
}
