'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { collection, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { useAuth } from '@/contexts/AuthContext';
import { usePlatform } from '@/contexts/PlatformContext';
import { db } from '@/lib/firebase';
import { getAllAccounts, getCurrentAccountForShortlist, type AccountForShortlist } from '@/lib/accounts';
import { WINDOW_FOCUS_COLLECTION, getSelectableWindows, normalizeEntry, type Actor, type WindowFocusEntry } from '@/lib/windowFocus';
import { useFocusIntel } from '@/lib/windowFocusHooks';
import MenWindowFocus, { type WFPlayer } from '@/components/MenWindowFocus';
import BritLoader from '@/components/BritLoader';

export default function WindowFocusPage() {
  const { user, loading: authLoading } = useAuth();
  const { platform } = usePlatform();
  const router = useRouter();

  const windows = useMemo(() => getSelectableWindows(), []);
  const [windowId, setWindowId] = useState(windows[0].id);
  const [players, setPlayers] = useState<WFPlayer[]>([]);
  const [entries, setEntries] = useState<WindowFocusEntry[]>([]);
  const [playersLoading, setPlayersLoading] = useState(true);
  const [entriesLoading, setEntriesLoading] = useState(true);
  const [accounts, setAccounts] = useState<AccountForShortlist[]>([]);
  const [me, setMe] = useState<AccountForShortlist | null>(null);

  useEffect(() => {
    if (!authLoading && !user) router.replace('/login');
  }, [authLoading, user, router]);

  // Men only for now (the rail entry is hidden for youth; women uses a different shell).
  useEffect(() => {
    if (platform && platform !== 'men') router.replace('/dashboard');
  }, [platform, router]);

  useEffect(() => {
    if (!user) return;
    getAllAccounts().then(setAccounts).catch(() => setAccounts([]));
    getCurrentAccountForShortlist(user).then(setMe).catch(() => setMe({ id: user.uid, name: user.email || 'Unknown' }));
  }, [user]);

  useEffect(() => {
    if (!user) return;
    const q = query(collection(db, 'Players'), orderBy('createdAt', 'desc'));
    return onSnapshot(q, (snap) => {
      setPlayers(snap.docs.map((d) => ({ id: d.id, ...d.data() } as WFPlayer)));
      setPlayersLoading(false);
    }, () => setPlayersLoading(false));
  }, [user]);

  useEffect(() => {
    if (!user) return;
    setEntriesLoading(true);
    const q = query(collection(db, WINDOW_FOCUS_COLLECTION), where('windowId', '==', windowId));
    return onSnapshot(q, (snap) => {
      setEntries(snap.docs.map((d) => normalizeEntry(d.id, d.data())));
      setEntriesLoading(false);
    }, () => setEntriesLoading(false));
  }, [user, windowId]);

  const intel = useFocusIntel(!!user);

  const actor: Actor = useMemo(() => ({ id: me?.id, name: me?.name || user?.email || 'Unknown' }), [me, user]);

  if (authLoading || !user || (platform && platform !== 'men')) return <BritLoader />;

  return (
    <MenWindowFocus
      windows={windows}
      windowId={windowId}
      setWindowId={setWindowId}
      entries={entries}
      players={players}
      accounts={accounts}
      actor={actor}
      intel={intel}
      loading={playersLoading || entriesLoading}
    />
  );
}
