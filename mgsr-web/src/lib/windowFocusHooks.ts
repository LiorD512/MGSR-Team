'use client';

/**
 * Live data hooks for Window Focus. They only read collections that already exist
 * (PlayerTiers, PlayerDocuments, PlayerMatchResults, ClubRequests, PlayerOffers, WindowFocus).
 */

import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import {
  WINDOW_FOCUS_COLLECTION, normalizeEntry,
  type FocusIntel, type FocusOffer, type FocusTier, type WindowFocusEntry,
} from '@/lib/windowFocus';

/** Everything the system already knows about the roster, for auto-detected reasons and club suggestions. */
export function useFocusIntel(enabled = true): FocusIntel {
  const [signals, setSignals] = useState<Map<string, string[]>>(new Map());
  const [mandates, setMandates] = useState<Map<string, number>>(new Map());
  const [matches, setMatches] = useState<Map<string, string[]>>(new Map());
  const [requests, setRequests] = useState<Map<string, { clubName: string }>>(new Map());
  const [offers, setOffers] = useState<Map<string, FocusOffer[]>>(new Map());

  useEffect(() => {
    if (!enabled) return;
    const noop = () => undefined;
    const unsubs = [
      onSnapshot(collection(db, 'PlayerTiers'), (snap) => {
        const m = new Map<string, string[]>();
        snap.docs.forEach((d) => {
          const sigs = (d.data().intel?.signals as { kind?: string }[] | undefined) ?? [];
          m.set(d.id, sigs.map((s) => s.kind ?? '').filter(Boolean));
        });
        setSignals(m);
      }, noop),
      onSnapshot(query(collection(db, 'PlayerDocuments'), where('type', '==', 'MANDATE')), (snap) => {
        const now = Date.now();
        const m = new Map<string, number>();
        snap.docs.forEach((d) => {
          const x = d.data();
          const profile = x.playerTmProfile as string | undefined;
          const exp = x.expiresAt as number | undefined;
          if (!profile || !exp || x.expired || exp < now) return;
          if ((m.get(profile) ?? 0) < exp) m.set(profile, exp);
        });
        setMandates(m);
      }, noop),
      onSnapshot(collection(db, 'PlayerMatchResults'), (snap) => {
        const m = new Map<string, string[]>();
        snap.docs.forEach((d) => m.set(d.id, (d.data().matchingRequestIds as string[]) ?? []));
        setMatches(m);
      }, noop),
      onSnapshot(collection(db, 'ClubRequests'), (snap) => {
        const m = new Map<string, { clubName: string }>();
        snap.docs.forEach((d) => {
          const name = (d.data().clubName as string | undefined)?.trim();
          if (name) m.set(d.id, { clubName: name });
        });
        setRequests(m);
      }, noop),
      onSnapshot(collection(db, 'PlayerOffers'), (snap) => {
        const m = new Map<string, FocusOffer[]>();
        snap.docs.forEach((d) => {
          const x = d.data();
          const profile = x.playerTmProfile as string | undefined;
          const clubName = (x.clubName as string | undefined)?.trim();
          if (!profile || !clubName) return;
          const list = m.get(profile) ?? [];
          list.push({ id: d.id, clubName, clubFeedback: (x.clubFeedback as string) || undefined, offeredAt: x.offeredAt as number | undefined });
          m.set(profile, list);
        });
        m.forEach((list) => list.sort((a, b) => (b.offeredAt ?? 0) - (a.offeredAt ?? 0)));
        setOffers(m);
      }, noop),
    ];
    return () => unsubs.forEach((u) => u());
  }, [enabled]);

  return useMemo(
    () => ({ signalsByPlayer: signals, mandateExpiryByProfile: mandates, requestIdsByPlayer: matches, requestsById: requests, offersByProfile: offers }),
    [signals, mandates, matches, requests, offers],
  );
}

export interface FocusIndexItem {
  windowId: string;
  tier: FocusTier;
}

/** playerId -> the windows he is currently in focus for. Used for badges and the quick-add button. */
export function useWindowFocusIndex(enabled = true): { index: Map<string, FocusIndexItem[]>; ready: boolean } {
  const [entries, setEntries] = useState<WindowFocusEntry[]>([]);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const q = query(collection(db, WINDOW_FOCUS_COLLECTION), where('status', '==', 'active'));
    return onSnapshot(q, (snap) => {
      setEntries(snap.docs.map((d) => normalizeEntry(d.id, d.data())));
      setReady(true);
    }, () => setReady(true));
  }, [enabled]);
  const index = useMemo(() => {
    const m = new Map<string, FocusIndexItem[]>();
    entries.forEach((e) => {
      const list = m.get(e.playerId) ?? [];
      list.push({ windowId: e.windowId, tier: e.tier });
      m.set(e.playerId, list);
    });
    return m;
  }, [entries]);
  return { index, ready };
}
