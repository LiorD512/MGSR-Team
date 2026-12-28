'use client';

import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { usePlatform } from '@/contexts/PlatformContext';
import { getScreenCache, setScreenCache } from '@/lib/screenCache';
import { doc, onSnapshot, getDoc, collection, getDocs, query, orderBy, where, writeBatch } from 'firebase/firestore';
import { callShortlistUpdate, callShortlistRemove, callShortlistAddNote, callShortlistUpdateNote, callShortlistDeleteNote } from '@/lib/callables';
import { db } from '@/lib/firebase';
import { getCurrentAccountForShortlist, getAllAccounts, type AccountForShortlist } from '@/lib/accounts';
import NoteTextarea, { type NoteAccount } from '@/components/NoteTextarea';
import { getTeammates, extractPlayerIdFromUrl, getPlayerDetails, getPlayerPerformanceStats, getCurrentSeasonLabel } from '@/lib/api';
import { SHORTLISTS_COLLECTIONS, PLAYERS_COLLECTIONS, FEED_EVENTS_COLLECTIONS, CLUB_REQUESTS_COLLECTIONS } from '@/lib/platformCollections';
import { subscribePlayersWomen, type WomanPlayer } from '@/lib/playersWomen';
import { subscribePlayersYouth, type YouthPlayer } from '@/lib/playersYouth';
import { matchingRequestsForPlayer, type ClubRequest } from '@/lib/requestMatcher';
import { resolveTemplate, getInstagramDmUrl } from '@/lib/outreach';
import { openWhatsAppShare } from '@/lib/whatsapp';
import {
  parseMarketValueToEuros,
  computeValueChangePercent,
  isFreeAgent,
  monthsUntilContractExpiry,
  daysSince,
} from '@/lib/shortlistIntelligence';
import AppLayout from '@/components/AppLayout';
import MenShortlist from '@/components/MenShortlist';
import YouthShortlist from '@/components/YouthShortlist';
import BritLoader from '@/components/BritLoader';
import Link from 'next/link';
import { useEuCountries, isEuNational } from '@/hooks/useEuCountries';

interface ShortlistNote {
  text: string;
  createdBy?: string;
  createdByHebrewName?: string;
  createdById?: string;
  createdAt?: number;
}

interface ShortlistEntry {
  tmProfileUrl: string;
  addedAt?: number;
  playerImage?: string;
  playerName?: string;
  playerPosition?: string;
  playerAge?: string;
  playerNationality?: string;
  playerNationalities?: string[];
  clubJoinedName?: string;
  transferDate?: string;
  marketValue?: string;
  addedByAgentId?: string;
  addedByAgentName?: string;
  addedByAgentHebrewName?: string;
  notes?: ShortlistNote[];
  lastRefreshedAt?: number;
  marketValueHistory?: { value?: string; date?: number }[];
  contractExpires?: string;
  positions?: string[];
  foot?: string;
  salaryRange?: string;
  transferFee?: string;
  currentClub?: { clubName?: string; clubLogo?: string };
  instagramHandle?: string;
  instagramUrl?: string;
  instagramSentAt?: number;
}

interface RosterPlayer {
  id: string;
  fullName?: string;
  profileImage?: string;
  positions?: string[];
  marketValue?: string;
  currentClub?: { clubName?: string; clubLogo?: string };
  age?: string;
  tmProfile?: string;
  playerPhoneNumber?: string;
}

interface RosterTeammateMatch {
  player: RosterPlayer;
  matchesPlayedTogether: number;
}

function womanToRosterPlayer(w: WomanPlayer): RosterPlayer {
  return {
    id: w.id,
    fullName: w.fullName,
    profileImage: w.profileImage,
    positions: w.positions ?? [],
    marketValue: w.marketValue,
    currentClub: w.currentClub,
    age: w.age,
    tmProfile: w.fmInsideUrl ?? w.soccerDonnaUrl ?? undefined,
  };
}

function youthToRosterPlayer(y: YouthPlayer): RosterPlayer {
  return {
    id: y.id,
    fullName: y.fullName,
    profileImage: y.profileImage,
    positions: y.positions ?? [],
    marketValue: y.marketValue,
    currentClub: y.currentClub,
    age: y.age,
    tmProfile: y.ifaUrl ?? undefined,
  };
}

export default function ShortlistPage() {
  const { user, loading } = useAuth();
  const { t, isRtl, lang } = useLanguage();
  const { platform } = usePlatform();
  const router = useRouter();
  const searchParams = useSearchParams();
  const shortlistsCollection = SHORTLISTS_COLLECTIONS[platform];
  const isWomen = platform === 'women';
  const isYouth = platform === 'youth';
  const euCountries = useEuCountries();
  const shortlistCacheKey = user ? `shortlist_${platform}_${user.uid}` : undefined;
  const filtersCacheKey = shortlistCacheKey ? `${shortlistCacheKey}_filters` : undefined;
  const scrollCacheKey = shortlistCacheKey ? `${shortlistCacheKey}_scrollY` : undefined;
  const cached = shortlistCacheKey ? getScreenCache<ShortlistEntry[]>(shortlistCacheKey) : undefined;
  const cachedFilters = filtersCacheKey ? getScreenCache<{
    sortBy: string; filterBy: string; agentFilter: string | null;
    positionFilter: string | null; specificPositionFilter: string | null;
    withNotesOnly: boolean; searchQuery: string;
  }>(filtersCacheKey) : undefined;
  const [entries, setEntries] = useState<ShortlistEntry[]>(cached ?? []);
  const [loadingList, setLoadingList] = useState(cached === undefined);
  const [removingUrl, setRemovingUrl] = useState<string | null>(null);
  const pendingRemoveRef = useRef<Set<string>>(new Set());
  const scrollRestoreRef = useRef(false);
  const [rosterPlayers, setRosterPlayers] = useState<RosterPlayer[]>([]);
  const [teammatesCache, setTeammatesCache] = useState<Record<string, RosterTeammateMatch[]>>({});
  const [loadingTeammatesUrl, setLoadingTeammatesUrl] = useState<string | null>(null);
  const [expandedTeammatesUrl, setExpandedTeammatesUrl] = useState<string | null>(null);
  const [highlightedUrl, setHighlightedUrl] = useState<string | null>(null);
  const [expandedPerformanceUrl, setExpandedPerformanceUrl] = useState<string | null>(null);
  const [expandedMatchingUrl, setExpandedMatchingUrl] = useState<string | null>(null);

  // ── Intelligence state ──
  const [clubRequests, setClubRequests] = useState<(ClubRequest & { clubName?: string; clubLogo?: string })[]>([]);
  const [performanceCache, setPerformanceCache] = useState<Record<string, { appearances: number; goals: number; assists: number; minutes: number; season: string }>>({});
  const [loadingPerformanceUrl, setLoadingPerformanceUrl] = useState<string | null>(null);
  const [refreshingUrl, setRefreshingUrl] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<'added' | 'market_value' | 'matches' | 'name' | 'age'>((cachedFilters?.sortBy as 'added' | 'market_value' | 'matches' | 'name' | 'age') ?? 'added');
  const [filterBy, setFilterBy] = useState<'all' | 'has_matches' | 'contract_expiring' | 'free_agent' | 'my_players'>((cachedFilters?.filterBy as 'all' | 'has_matches' | 'contract_expiring' | 'free_agent' | 'my_players') ?? 'all');
  const [agentFilter, setAgentFilter] = useState<string | null>(cachedFilters?.agentFilter ?? null);
  const [currentAccountId, setCurrentAccountId] = useState<string | null>(null);
  const [allAccounts, setAllAccounts] = useState<AccountForShortlist[]>([]);
  const [positionFilter, setPositionFilter] = useState<string | null>(cachedFilters?.positionFilter ?? null);
  const [specificPositionFilter, setSpecificPositionFilter] = useState<string | null>(cachedFilters?.specificPositionFilter ?? null);
  const [withNotesOnly, setWithNotesOnly] = useState(cachedFilters?.withNotesOnly ?? false);
  const [searchQuery, setSearchQuery] = useState(cachedFilters?.searchQuery ?? '');

  // ── Notes state ──
  const [noteModalEntry, setNoteModalEntry] = useState<ShortlistEntry | null>(null);
  const [noteModalMode, setNoteModalMode] = useState<'add' | 'edit'>('add');
  const [noteModalText, setNoteModalText] = useState('');
  const [noteModalEditIndex, setNoteModalEditIndex] = useState(-1);
  const [savingNote, setSavingNote] = useState(false);
  const [deletingNoteKey, setDeletingNoteKey] = useState<string | null>(null);
  const [expandedNotesUrl, setExpandedNotesUrl] = useState<string | null>(null);
  const [noteTaggedAgentIds, setNoteTaggedAgentIds] = useState<string[]>([]);
  const [igLoadingUrl, setIgLoadingUrl] = useState<string | null>(null);
  const [igCopiedUrl, setIgCopiedUrl] = useState<string | null>(null);
  const [igConfirmUrl, setIgConfirmUrl] = useState<string | null>(null);

  const handleInstagramOutreach = useCallback(async (entry: ShortlistEntry) => {
    if (!entry.instagramHandle || !user) return;
    setIgLoadingUrl(entry.tmProfileUrl);
    try {
      const account = await getCurrentAccountForShortlist(user);
      const message = resolveTemplate({
        playerName: entry.playerName || undefined,
        agentName: account.name || undefined,
        playerPosition: entry.playerPosition || undefined,
      });
      await navigator.clipboard.writeText(message);
      setIgCopiedUrl(entry.tmProfileUrl);
      setTimeout(() => setIgCopiedUrl(null), 3000);
      window.open(getInstagramDmUrl(entry.instagramHandle), '_blank', 'noopener,noreferrer');
      // Show confirmation prompt after opening DM
      setIgConfirmUrl(entry.tmProfileUrl);
    } catch (err) {
      console.error('Instagram outreach error:', err);
    } finally {
      setIgLoadingUrl(null);
    }
  }, [user]);

  const findDocByUrl = useCallback(async (url: string) => {
    const q = query(collection(db, shortlistsCollection), where('tmProfileUrl', '==', url));
    const snap = await getDocs(q);
    return snap.empty ? null : snap.docs[0];
  }, [shortlistsCollection]);

  const confirmIgSent = useCallback(async (tmProfileUrl: string) => {
    try {
      await callShortlistUpdate({ platform, tmProfileUrl, instagramSentAt: Date.now() });
    } catch (err) {
      console.error('confirmIgSent error:', err);
    }
    setIgConfirmUrl(null);
  }, [platform]);

  const dismissIgConfirm = useCallback(() => {
    setIgConfirmUrl(null);
  }, []);

  useEffect(() => {
    if (!loading && !user) router.replace('/login');
  }, [user, loading, router]);

  // Fetch current account ID for "my players" filter
  useEffect(() => {
    if (!user) return;
    getCurrentAccountForShortlist(user).then((acc) => {
      setCurrentAccountId(acc.id);
    });
    getAllAccounts().then(setAllAccounts);
  }, [user]);

  // Persist filter state to cache whenever it changes
  useEffect(() => {
    if (!filtersCacheKey) return;
    setScreenCache(filtersCacheKey, { sortBy, filterBy, agentFilter, positionFilter, specificPositionFilter, withNotesOnly, searchQuery });
  }, [filtersCacheKey, sortBy, filterBy, agentFilter, positionFilter, specificPositionFilter, withNotesOnly, searchQuery]);

  // Save scroll position before navigating away; restore once after mount
  useEffect(() => {
    if (!scrollCacheKey) return;
    const saveScroll = () => setScreenCache(scrollCacheKey, window.scrollY);
    // Save on every click that may trigger navigation (Link clicks)
    const handleClick = (e: MouseEvent) => {
      const anchor = (e.target as HTMLElement)?.closest?.('a');
      if (anchor && anchor.href && !anchor.href.startsWith('javascript')) saveScroll();
    };
    document.addEventListener('click', handleClick, true);
    // Also save on beforeunload (browser back/refresh)
    window.addEventListener('beforeunload', saveScroll);
    return () => {
      document.removeEventListener('click', handleClick, true);
      window.removeEventListener('beforeunload', saveScroll);
    };
  }, [scrollCacheKey]);

  // Restore scroll position once entries are rendered
  useEffect(() => {
    if (scrollRestoreRef.current || !scrollCacheKey || entries.length === 0) return;
    const savedY = getScreenCache<number>(scrollCacheKey);
    if (savedY != null && savedY > 0) {
      scrollRestoreRef.current = true;
      // Use rAF to ensure DOM has rendered the cards
      requestAnimationFrame(() => {
        window.scrollTo({ top: savedY, behavior: 'instant' as ScrollBehavior });
      });
    } else {
      scrollRestoreRef.current = true;
    }
  }, [entries.length, scrollCacheKey]);

  // Handle ?highlight=url — scroll to and animate the matching shortlist entry
  const highlightParam = searchParams.get('highlight');
  useEffect(() => {
    if (!highlightParam || entries.length === 0) return;
    const decoded = decodeURIComponent(highlightParam);
    const sorted = [...entries].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    const idx = sorted.findIndex((e) => e.tmProfileUrl === decoded || e.tmProfileUrl === highlightParam);
    if (idx < 0) return;
    setHighlightedUrl(decoded);
    const el = document.getElementById(`shortlist-entry-${idx}`);
    if (el) {
      requestAnimationFrame(() => {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
    // Clear highlight from URL and animation after a delay
    const t1 = setTimeout(() => {
      router.replace('/shortlist', { scroll: false });
    }, 500);
    const t2 = setTimeout(() => setHighlightedUrl(null), 2500);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [highlightParam, entries.length, router]);

  useEffect(() => {
    if (!user) return;
    const colRef = collection(db, shortlistsCollection);

    // One-time migration from legacy "team" document to per-player documents
    const migrateFromLegacy = async () => {
      try {
        const teamRef = doc(db, shortlistsCollection, 'team');
        const teamSnap = await getDoc(teamRef);
        if (!teamSnap.exists()) return;
        const teamEntries = (teamSnap.data()?.entries as Record<string, unknown>[]) || [];

        // Check which URLs already exist as individual docs (handles re-runs / races)
        const existingSnap = await getDocs(colRef);
        const existingUrls = new Set<string>();
        const duplicateDocIds: string[] = [];
        for (const d of existingSnap.docs) {
          if (d.id === 'team') continue;
          const url = d.data().tmProfileUrl as string;
          if (!url) continue;
          if (existingUrls.has(url)) {
            duplicateDocIds.push(d.id);
          } else {
            existingUrls.add(url);
          }
        }

        const batch = writeBatch(db);
        const sanitize = (x: Record<string, unknown>) =>
          Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v === undefined ? null : v]));
        let count = 0;
        for (const e of teamEntries) {
          const url = e.tmProfileUrl as string;
          if (!url || existingUrls.has(url)) continue;
          existingUrls.add(url);
          batch.set(doc(colRef), sanitize(e));
          count++;
        }
        // Delete duplicate docs found
        for (const id of duplicateDocIds) {
          batch.delete(doc(db, shortlistsCollection, id));
        }
        // Delete team doc in the same atomic batch
        batch.delete(teamRef);
        await batch.commit();
        console.log(`[Shortlist] Migrated ${count} new entries, removed ${duplicateDocIds.length} duplicates`);
      } catch (err) {
        console.warn('[Shortlist] Migration skipped:', err);
      }
    };

    migrateFromLegacy();

    const unsub = onSnapshot(
      colRef,
      (snap) => {
        const seen = new Set<string>();
        const mapped = snap.docs
          .map((d) => {
            const e = d.data();
            const url = (e.tmProfileUrl as string) ?? '';
            if (!url) return null; // skip docs without tmProfileUrl (legacy/team doc)
            if (seen.has(url)) return null; // skip duplicates
            seen.add(url);
            const clubRaw = e.clubJoinedName ?? (e.currentClub && typeof e.currentClub === 'object' ? (e.currentClub as { clubName?: string }).clubName : null) ?? (e.currentClub as string);
            const nameVal = e.playerName ?? e.fullName;
            const playerName = typeof nameVal === 'string' ? nameVal : undefined;
            const currentClub = e.currentClub && typeof e.currentClub === 'object' ? (e.currentClub as { clubName?: string; clubLogo?: string }) : undefined;
            return {
              tmProfileUrl: url,
            addedAt: e.addedAt as number,
            playerImage: (e.playerImage as string) ?? undefined,
            playerName,
            playerPosition: (e.playerPosition as string) ?? undefined,
            playerAge: (e.playerAge as string) ?? undefined,
            playerNationality: (e.playerNationality as string) ?? undefined,
            playerNationalities: Array.isArray(e.playerNationalities) ? (e.playerNationalities as string[]) : undefined,
            clubJoinedName: typeof clubRaw === 'string' ? clubRaw : (currentClub?.clubName ?? undefined),
            transferDate: (e.transferDate as string) ?? undefined,
            marketValue: (e.marketValue as string) ?? undefined,
            addedByAgentId: (e.addedByAgentId as string) ?? undefined,
            addedByAgentName: (e.addedByAgentName as string) ?? undefined,
            addedByAgentHebrewName: (e.addedByAgentHebrewName as string) ?? undefined,
            instagramHandle: (e.instagramHandle as string) ?? undefined,
            instagramUrl: (e.instagramUrl as string) ?? undefined,
            instagramSentAt: (e.instagramSentAt as number) ?? undefined,
            notes: Array.isArray(e.notes)
              ? (e.notes as Record<string, unknown>[]).map((n) => ({
                  text: (n.text as string) ?? '',
                  createdBy: (n.createdBy as string) ?? undefined,
                  createdByHebrewName: (n.createdByHebrewName as string) ?? undefined,
                  createdById: (n.createdById as string) ?? undefined,
                  createdAt: (n.createdAt as number) ?? undefined,
                }))
              : [],
            lastRefreshedAt: (e.lastRefreshedAt as number) ?? undefined,
            marketValueHistory: Array.isArray(e.marketValueHistory) ? (e.marketValueHistory as { value?: string; date?: number }[]) : undefined,
            contractExpires: (e.contractExpires as string) ?? undefined,
            positions: Array.isArray(e.positions) ? (e.positions as string[]) : (e.playerPosition ? [e.playerPosition as string] : undefined),
            foot: (e.foot as string) ?? undefined,
            salaryRange: (e.salaryRange as string) ?? undefined,
            transferFee: (e.transferFee as string) ?? undefined,
            currentClub,
          };
        }).filter((x): x is NonNullable<typeof x> => x !== null);
        // Filter out entries with pending optimistic removals
        const pending = pendingRemoveRef.current;
        const filtered = pending.size > 0 ? mapped.filter((e) => !pending.has(e.tmProfileUrl)) : mapped;
        // Clean up confirmed removals (URL no longer in snapshot → removal confirmed)
        const snapshotUrls = new Set(mapped.map((e) => e.tmProfileUrl));
        Array.from(pending).forEach((url) => {
          if (!snapshotUrls.has(url)) pending.delete(url);
        });
        setEntries(filtered);
        setLoadingList(false);
        if (shortlistCacheKey) setScreenCache(shortlistCacheKey, filtered);
      },
      (err) => {
        console.error('Shortlist snapshot error:', err);
        setLoadingList(false);
      }
    );
    return () => unsub();
  }, [user, shortlistsCollection, platform]);

  // Load ClubRequests for matching (men only)
  useEffect(() => {
    if (platform !== 'men') return;
    const reqCol = CLUB_REQUESTS_COLLECTIONS[platform];
    const q = query(collection(db, reqCol), orderBy('createdAt', 'desc'));
    const unsub = onSnapshot(q, (snap) => {
      const reqs = snap.docs.map((d) => ({ id: d.id, ...d.data() } as ClubRequest & { clubName?: string; clubLogo?: string }));
      setClubRequests(reqs.filter((r) => (r as { status?: string }).status !== 'closed'));
    });
    return () => unsub();
  }, [platform]);

  // Load roster players for teammates matching
  useEffect(() => {
    if (platform === 'youth') {
      const unsub = subscribePlayersYouth((list) => {
        setRosterPlayers(list.map(youthToRosterPlayer));
      });
      return unsub;
    }
    if (platform === 'women') {
      const unsub = subscribePlayersWomen((list) => {
        setRosterPlayers(list.map(womanToRosterPlayer));
      });
      return unsub;
    }
    const q = query(collection(db, PLAYERS_COLLECTIONS[platform]), orderBy('createdAt', 'desc'));
    const unsub = onSnapshot(q, (snap) => {
      setRosterPlayers(snap.docs.map((d) => ({ id: d.id, ...d.data() } as RosterPlayer)));
    });
    return () => unsub();
  }, [platform]);

  const fetchTeammates = useCallback(async (playerUrl: string) => {
    setLoadingTeammatesUrl(playerUrl);
    try {
      const teammates = await getTeammates(playerUrl);
      const rosterIds = new Set(rosterPlayers.map((p) => extractPlayerIdFromUrl(p.tmProfile)).filter(Boolean));
      const matches: RosterTeammateMatch[] = teammates
        .filter((t) => rosterIds.has(extractPlayerIdFromUrl(t.tmProfileUrl) ?? ''))
        .map((t) => {
          const id = extractPlayerIdFromUrl(t.tmProfileUrl);
          const rosterPlayer = rosterPlayers.find((p) => extractPlayerIdFromUrl(p.tmProfile) === id);
          return rosterPlayer ? { player: rosterPlayer, matchesPlayedTogether: t.matchesPlayedTogether } : null;
        })
        .filter((m): m is RosterTeammateMatch => m != null)
        .sort((a, b) => b.matchesPlayedTogether - a.matchesPlayedTogether);
      setTeammatesCache((prev) => ({ ...prev, [playerUrl]: matches }));
    } catch {
      setTeammatesCache((prev) => ({ ...prev, [playerUrl]: [] }));
    } finally {
      setLoadingTeammatesUrl(null);
    }
  }, [rosterPlayers]);

  const toggleTeammates = useCallback((url: string) => {
    setExpandedTeammatesUrl((prev) => (prev === url ? null : url));
  }, []);

  const sanitizeForFirestore = (obj: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) {
        out[k] = null;
      } else if (Array.isArray(v)) {
        out[k] = v.map((item) =>
          typeof item === 'object' && item !== null
            ? sanitizeForFirestore(item as Record<string, unknown>)
            : item === undefined ? null : item
        );
      } else {
        out[k] = v;
      }
    }
    return out;
  };

  // ── Notes CRUD ──
  const addNoteToEntry = useCallback(async (entry: ShortlistEntry, noteText: string, taggedIds: string[] = []) => {
    if (!user) return;
    setSavingNote(true);
    try {
      const account = await getCurrentAccountForShortlist(user);
      await callShortlistAddNote({
        platform,
        tmProfileUrl: entry.tmProfileUrl,
        noteText,
        createdBy: account.name ?? 'Unknown',
        createdByHebrewName: account.hebrewName ?? undefined,
        createdById: account.id,
        taggedAgentIds: taggedIds.length > 0 ? taggedIds : undefined,
        agentName: account.name ?? undefined,
        playerName: entry.playerName ?? undefined,
        playerImage: entry.playerImage ?? undefined,
      });
    } finally {
      setSavingNote(false);
    }
  }, [user, platform]);

  const updateNoteInEntry = useCallback(async (entry: ShortlistEntry, noteIndex: number, newText: string) => {
    if (!user) return;
    setSavingNote(true);
    try {
      await callShortlistUpdateNote({ platform, tmProfileUrl: entry.tmProfileUrl, noteIndex, newText });
    } finally {
      setSavingNote(false);
    }
  }, [user, platform]);

  const deleteNoteFromEntry = useCallback(async (entry: ShortlistEntry, noteIndex: number) => {
    if (!user) return;
    const key = `${entry.tmProfileUrl}_${noteIndex}`;
    setDeletingNoteKey(key);
    try {
      await callShortlistDeleteNote({ platform, tmProfileUrl: entry.tmProfileUrl, noteIndex });
    } catch (err) {
      console.error('Delete note error:', err);
    } finally {
      setDeletingNoteKey(null);
    }
  }, [user, platform]);

  const handleSaveNote = useCallback(async () => {
    if (!noteModalEntry || !noteModalText.trim()) return;
    if (noteModalMode === 'edit' && noteModalEditIndex >= 0) {
      await updateNoteInEntry(noteModalEntry, noteModalEditIndex, noteModalText.trim());
    } else {
      await addNoteToEntry(noteModalEntry, noteModalText.trim(), noteTaggedAgentIds);
    }
    setNoteModalEntry(null);
    setNoteModalText('');
    setNoteModalEditIndex(-1);
    setNoteTaggedAgentIds([]);
  }, [noteModalEntry, noteModalText, noteModalMode, noteModalEditIndex, addNoteToEntry, updateNoteInEntry, noteTaggedAgentIds]);

  const formatNoteDate = useCallback((timestamp?: number) => {
    if (!timestamp) return '';
    const now = Date.now();
    const diff = now - timestamp;
    const days = Math.floor(diff / (24 * 60 * 60 * 1000));
    if (days < 1) return t('shortlist_date_today');
    if (days === 1) return t('shortlist_date_yesterday');
    if (days < 7) return t('shortlist_notes_days_ago').replace('{n}', String(days));
    return new Date(timestamp).toLocaleDateString();
  }, [t]);

  const getNoteAuthor = useCallback((note: ShortlistNote) =>
    isRtl
      ? note.createdByHebrewName || note.createdBy || '—'
      : note.createdBy || note.createdByHebrewName || '—',
  [isRtl]);

  const removeFromShortlist = useCallback(async (entry: ShortlistEntry) => {
    if (!user) return;
    const url = entry.tmProfileUrl;
    // Optimistic removal — hide the card immediately
    pendingRemoveRef.current.add(url);
    setEntries((prev) => prev.filter((e) => e.tmProfileUrl !== url));
    setRemovingUrl(url);
    try {
      const account = await getCurrentAccountForShortlist(user);
      await callShortlistRemove({
        platform,
        tmProfileUrl: url,
        playerName: entry.playerName,
        playerImage: entry.playerImage,
        agentName: account.name ?? undefined,
      });
    } catch (err) {
      // Rollback — re-add entry on failure (onSnapshot will reconcile)
      pendingRemoveRef.current.delete(url);
      console.error('[Shortlist] Remove failed, rolling back:', err);
    } finally {
      setRemovingUrl(null);
    }
  }, [user, platform]);

  // Refresh entry from Transfermarkt (men only, TM URLs)
  const refreshEntry = useCallback(
    async (entry: ShortlistEntry) => {
      if (!user || !entry.tmProfileUrl?.includes('transfermarkt')) return;
      setRefreshingUrl(entry.tmProfileUrl);
      try {
        const details = await getPlayerDetails(entry.tmProfileUrl);
        const found = await findDocByUrl(entry.tmProfileUrl);
        if (!found) return;
        const prev = found.data() as Record<string, unknown>;
        const prevValue = prev.marketValue as string | undefined;
        const history = Array.isArray(prev.marketValueHistory) ? [...(prev.marketValueHistory as { value?: string; date?: number }[])] : [];
        if (prevValue && details.marketValue && prevValue !== details.marketValue) {
          history.unshift({ value: details.marketValue, date: Date.now() });
          if (history.length > 5) history.pop();
        }
        await callShortlistUpdate(sanitizeForFirestore({
          platform,
          tmProfileUrl: entry.tmProfileUrl,
          playerImage: details.profileImage ?? prev.playerImage,
          playerName: details.fullName ?? prev.playerName,
          playerPosition: details.positions?.[0] ?? prev.playerPosition,
          playerAge: details.age ?? prev.playerAge,
          playerNationality: details.nationality ?? prev.playerNationality,
          playerNationalities: details.nationalities ?? prev.playerNationalities,
          marketValue: details.marketValue ?? prev.marketValue,
          clubJoinedName: details.currentClub?.clubName ?? prev.clubJoinedName,
          currentClub: details.currentClub ?? prev.currentClub,
          contractExpires: details.contractExpires ?? prev.contractExpires,
          positions: details.positions ?? prev.positions,
          foot: details.foot ?? prev.foot,
          instagramHandle: details.instagramHandle ?? prev.instagramHandle,
          instagramUrl: details.instagramUrl ?? prev.instagramUrl,
          lastRefreshedAt: Date.now(),
          marketValueHistory: history.length ? history : prev.marketValueHistory,
        }) as Parameters<typeof callShortlistUpdate>[0]);
      } catch (err) {
        console.error('Refresh failed:', err);
      } finally {
        setRefreshingUrl(null);
      }
    },
    [user, platform, findDocByUrl]
  );

  // Refresh on load: first 3 entries that are stale (>7 days) and TM URLs (men only) — run once when entries load
  const hasRunInitialRefresh = useRef(false);
  useEffect(() => {
    if (platform !== 'men' || entries.length === 0 || hasRunInitialRefresh.current) return;
    hasRunInitialRefresh.current = true;
    const toRefresh = entries
      .filter((e) => e.tmProfileUrl?.includes('transfermarkt'))
      .filter((e) => !e.lastRefreshedAt || (daysSince(e.lastRefreshedAt) ?? 999) > 7)
      .slice(0, 3);
    toRefresh.forEach((e) => void refreshEntry(e));
  }, [platform, entries.length, refreshEntry]);

  // Enrich shortlist entries missing instagramHandle (one-time on load, max 5)
  const hasRunIgEnrich = useRef(false);
  useEffect(() => {
    if (platform !== 'men' || entries.length === 0 || hasRunIgEnrich.current) return;
    hasRunIgEnrich.current = true;
    const missing = entries
      .filter((e) => e.tmProfileUrl?.includes('transfermarkt') && !e.instagramHandle)
      .slice(0, 5);
    missing.forEach((e) => void refreshEntry(e));
  }, [platform, entries.length, refreshEntry]);

  const fetchPerformance = useCallback(async (url: string) => {
    if (!url?.includes('transfermarkt')) return;
    setLoadingPerformanceUrl(url);
    try {
      const stats = await getPlayerPerformanceStats(url);
      setPerformanceCache((prev) => ({
        ...prev,
        [url]: stats
          ? { appearances: stats.appearances, goals: stats.goals, assists: stats.assists, minutes: stats.minutes, season: stats.season }
          : { appearances: 0, goals: 0, assists: 0, minutes: 0, season: '' },
      }));
    } finally {
      setLoadingPerformanceUrl(null);
    }
  }, []);

  // Auto-fetch performance for all TM entries when entering the shortlist
  // REMOVED — performance is now fetched on-demand when user expands the section

  // Compute matching requests and contact score per entry (men only)
  const entryIntelligence = useMemo(() => {
    if (platform !== 'men') return new Map<string, { matchCount: number; matchingRequests: (ClubRequest & { clubName?: string; clubLogo?: string })[] }>();
    const map = new Map<string, { matchCount: number; matchingRequests: (ClubRequest & { clubName?: string; clubLogo?: string })[] }>();
    for (const entry of entries) {
      const playerForMatch = {
        id: entry.tmProfileUrl,
        fullName: entry.playerName,
        age: entry.playerAge,
        positions: entry.positions ?? (entry.playerPosition ? [entry.playerPosition] : []),
        foot: entry.foot,
        salaryRange: entry.salaryRange,
        transferFee: entry.transferFee,
        marketValue: entry.marketValue,
        nationality: entry.playerNationality,
        nationalities: entry.playerNationalities,
      };
      const matching = matchingRequestsForPlayer(playerForMatch, clubRequests, euCountries);
      map.set(entry.tmProfileUrl, { matchCount: matching.length, matchingRequests: matching });
    }
    return map;
  }, [platform, entries, clubRequests, performanceCache, euCountries]);

  const formatRefreshedAgo = useCallback(
    (ts?: number) => {
      if (!ts) return '';
      const days = daysSince(ts);
      if (days == null) return '';
      if (days < 1) return t('shortlist_refreshed_ago').replace('{n}', isRtl ? 'היום' : 'today');
      if (days === 1) return t('shortlist_refreshed_ago').replace('{n}', isRtl ? 'אתמול' : 'yesterday');
      if (days < 7) return t('shortlist_refreshed_ago').replace('{n}', t('shortlist_date_days_ago').replace('{n}', String(days)));
      return t('shortlist_refreshed_ago').replace('{n}', `${days} ${isRtl ? 'ימים' : 'days'}`);
    },
    [t, isRtl]
  );

  const sorted = useMemo(() => {
    let list = [...entries];
    if (filterBy === 'has_matches') list = list.filter((e) => (entryIntelligence.get(e.tmProfileUrl)?.matchCount ?? 0) >= 1);
    if (filterBy === 'contract_expiring')
      list = list.filter((e) => {
        const m = monthsUntilContractExpiry(e.contractExpires);
        return m != null && m <= 6 && m > 0;
      });
    if (filterBy === 'free_agent') list = list.filter((e) => isFreeAgent(e.currentClub?.clubName ?? e.clubJoinedName));
    if (filterBy === 'my_players' && currentAccountId) list = list.filter((e) => e.addedByAgentId === currentAccountId);
    if (agentFilter) {
      const matchAccount = allAccounts.find((a) => a.name === agentFilter);
      if (matchAccount) list = list.filter((e) => e.addedByAgentId === matchAccount.id || e.addedByAgentName?.toLowerCase() === agentFilter.toLowerCase());
    }
    // Position filter — specific position takes precedence over group
    if (specificPositionFilter) {
      const code = specificPositionFilter.toUpperCase();
      list = list.filter((e) => {
        const positions = e.positions ?? (e.playerPosition ? [e.playerPosition] : []);
        return positions.some((p) => p.toUpperCase().trim() === code);
      });
    } else if (positionFilter) {
      const positionCodes: Record<string, Set<string>> = {
        GK: new Set(['GK', 'GOALKEEPER']),
        DEF: new Set(['CB', 'RB', 'LB', 'CENTRE-BACK', 'LEFT-BACK', 'RIGHT-BACK', 'BACK']),
        MID: new Set(['CM', 'DM', 'AM', 'MIDFIELD', 'DEFENSIVE MIDFIELD', 'CENTRAL MIDFIELD', 'ATTACKING MIDFIELD', 'LEFT MIDFIELD', 'RIGHT MIDFIELD']),
        FWD: new Set(['ST', 'CF', 'LW', 'RW', 'SS', 'FORWARD', 'CENTRE-FORWARD', 'LEFT WINGER', 'RIGHT WINGER', 'SECOND STRIKER', 'WINGER', 'STRIKER']),
      };
      const codes = positionCodes[positionFilter];
      if (codes) {
        list = list.filter((e) => {
          const positions = e.positions ?? (e.playerPosition ? [e.playerPosition] : []);
          return positions.some((p) => {
            const upper = p.toUpperCase().trim();
            return Array.from(codes).some((code) => upper === code || upper.includes(code));
          });
        });
      }
    }
    // With notes filter
    if (withNotesOnly) {
      list = list.filter((e) => e.notes && e.notes.length > 0);
    }
    // Name search
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter((e) => e.playerName?.toLowerCase().includes(q));
    }
    if (sortBy === 'added') list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    else if (sortBy === 'matches') list.sort((a, b) => (entryIntelligence.get(b.tmProfileUrl)?.matchCount ?? 0) - (entryIntelligence.get(a.tmProfileUrl)?.matchCount ?? 0));
    else if (sortBy === 'name') list.sort((a, b) => (a.playerName ?? '').localeCompare(b.playerName ?? ''));
    else if (sortBy === 'age') list.sort((a, b) => (parseInt(a.playerAge ?? '99') || 99) - (parseInt(b.playerAge ?? '99') || 99));
    else if (sortBy === 'market_value') {
      list.sort((a, b) => parseMarketValueToEuros(b.marketValue) - parseMarketValueToEuros(a.marketValue));
    } else list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    return list;
  }, [entries, filterBy, sortBy, entryIntelligence, currentAccountId, agentFilter, allAccounts, positionFilter, specificPositionFilter, withNotesOnly, searchQuery]);

  const formatAddedDate = (addedAt?: number) => {
    if (!addedAt) return '';
    const DAY_MS = 24 * 60 * 60 * 1000;
    const days = Math.floor(Date.now() / DAY_MS) - Math.floor(addedAt / DAY_MS);
    const weeks = Math.floor(days / 7);
    if (days <= 0) return t('shortlist_added_today');
    if (days === 1) return t('shortlist_added_yesterday');
    if (days < 7) return t('shortlist_added_days_ago').replace('{n}', String(days));
    if (weeks === 1) return t('shortlist_added_week_ago');
    if (weeks < 4) return t('shortlist_added_weeks_ago').replace('{n}', String(weeks));
    return t('shortlist_added_months_ago').replace('{n}', String(Math.floor(days / 30)));
  };

  const formatAddedDateShort = (addedAt?: number) => {
    if (!addedAt) return '';
    const DAY_MS = 24 * 60 * 60 * 1000;
    const days = Math.floor(Date.now() / DAY_MS) - Math.floor(addedAt / DAY_MS);
    const weeks = Math.floor(days / 7);
    if (days <= 0) return t('shortlist_date_today');
    if (days === 1) return t('shortlist_date_yesterday');
    if (days < 7) return t('shortlist_date_days_ago').replace('{n}', String(days));
    if (weeks === 1) return t('shortlist_date_week_ago');
    if (weeks < 4) return t('shortlist_date_weeks_ago').replace('{n}', String(weeks));
    return t('shortlist_date_months_ago').replace('{n}', String(Math.floor(days / 30)));
  };

  const sanitizeMarketValue = (val: string | undefined) => {
    if (!val?.trim()) return '—';
    return val
      .replace(/&euro;/gi, '€')
      .replace(/&#8364;/g, '€')
      .replace(/euro&/gi, '€')
      .replace(/;&euro;?/gi, '€')
      .replace(/;euro&/gi, '€')
      .replace(/&euro/gi, '€')
      .trim();
  };

  const shareToBritSportWhatsApp = useCallback((entry: ShortlistEntry) => {
    if (!entry.tmProfileUrl || !entry.tmProfileUrl.includes('transfermarkt')) return;
    const message = `${entry.tmProfileUrl}\n\nהוספתי אותו לרשימת מעקב, תבדקו אם יש לנו איך להגיע אליו זה שחקן שמאוד יכול להתאים לדרישות.`;
    openWhatsAppShare(message);
  }, []);

  const getAgentDisplayName = (entry: ShortlistEntry) =>
    isRtl
      ? entry.addedByAgentHebrewName || entry.addedByAgentName || '—'
      : entry.addedByAgentName || entry.addedByAgentHebrewName || '—';

  if (loading || !user) {
    if (!isWomen) return <BritLoader fullPage={true} />;
    return (
      <div className="min-h-screen bg-mgsr-dark flex items-center justify-center">
        <div className={`animate-pulse font-display ${isWomen ? 'text-[var(--women-rose)]' : 'text-[var(--mgsr-accent)]'}`}>{t('loading')}</div>
      </div>
    );
  }

  // ── Men & Youth platforms: "Light Management Room" full-bleed shortlist ──
  if (platform === 'men') {
    return <MenShortlist />;
  }
  if (platform === 'youth') {
    return <YouthShortlist />;
  }

  // From here on the platform is narrowed to 'women' | 'youth'; alias keeps the
  // residual men-only branches below well-typed without runtime change.
  const platformStr: string = platform;

  const showingCount = sorted.length;
  const totalCount = entries.length;
  const isFiltered = (platformStr === 'men' || platformStr === 'youth') && (filterBy !== 'all' || positionFilter !== null || specificPositionFilter !== null || withNotesOnly || agentFilter !== null || searchQuery.trim() !== '') && showingCount < totalCount;

  return (
    <AppLayout>
      <div dir={isRtl ? 'rtl' : 'ltr'} className="max-w-6xl mx-auto sm:px-0">
        {/* Header — clean, informative */}
        <div className="brit-hero-panel rounded-[28px] p-5 sm:p-6 lg:p-7 mb-4 sm:mb-6">
          <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 sm:gap-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-display font-bold text-mgsr-text tracking-tight">
                {isWomen ? t('shortlist_title_women') : t('shortlist_title')}
              </h1>
              <p className="text-mgsr-muted mt-1 text-sm">
                {isFiltered
                  ? t('shortlist_showing_filtered').replace('{showing}', String(showingCount)).replace('{total}', String(totalCount))
                  : `${totalCount} ${isWomen ? t('players_women') : t('players')}`}
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
            {platformStr === 'men' && (
              <>
                <Link
                  href="/release-notifications"
                  className="inline-flex items-center justify-center px-4 py-2.5 rounded-xl bg-mgsr-card border border-mgsr-border text-mgsr-text font-medium hover:border-[var(--mgsr-accent)]/50 hover:text-[var(--mgsr-accent)] transition"
                >
                  {t('shortlist_browse_releases')}
                </Link>
                <Link
                  href="/returnees"
                  className="inline-flex items-center justify-center px-4 py-2.5 rounded-xl bg-mgsr-card border border-mgsr-border text-mgsr-text font-medium hover:border-[var(--mgsr-accent)]/50 hover:text-[var(--mgsr-accent)] transition"
                >
                  {t('shortlist_browse_returnees')}
                </Link>
              </>
            )}
            <Link
              href="/players/add?shortlist=1"
              className={`inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl font-semibold transition-all hover:scale-[1.02] ${
                isYouth
                  ? 'bg-gradient-to-r from-[var(--youth-cyan)] to-[var(--youth-violet)] text-white shadow-[0_0_20px_rgba(0,212,255,0.2)] hover:opacity-90'
                  : isWomen
                    ? 'bg-[image:var(--women-gradient)] text-white shadow-[var(--women-glow)] hover:opacity-90'
                    : 'bg-[var(--mgsr-accent)] text-mgsr-dark hover:bg-[var(--mgsr-accent)]/90'
              }`}
            >
              <span>+</span>
              {isYouth ? t('shortlist_add_youth_player') : t(isWomen ? 'shortlist_add_from_soccerdonna' : 'shortlist_add_from_tm')}
            </Link>
            </div>
          </div>
        </div>

        {loadingList ? (
          <div className="flex items-center justify-center py-20">
            <div className={`flex items-center gap-3 ${isYouth ? 'text-[var(--youth-cyan)]/70' : isWomen ? 'text-[var(--women-rose)]/70' : 'text-mgsr-muted'}`}>
              <div className={`w-3 h-3 rounded-full animate-pulse ${isYouth ? 'bg-[var(--youth-cyan)]/50' : isWomen ? 'bg-[var(--women-rose)]/50' : 'bg-[var(--mgsr-accent)]/50'}`} />
              {isWomen ? t('shortlist_loading_women') : t('shortlist_loading')}
            </div>
          </div>
        ) : (
          <>
            {/* Sort & Filter bar — youth, search + with-notes filter */}
            {platformStr === 'youth' && entries.length > 0 && (
              <div className="flex flex-col gap-3 mb-4 sm:mb-6 p-3 sm:p-4 rounded-2xl youth-glass-card">
                {/* Search bar */}
                <div className="relative">
                  <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-mgsr-muted pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={isRtl ? 'חפש שחקן לפי שם…' : 'Search player by name…'}
                    className="w-full pl-10 pr-9 py-2.5 rounded-2xl text-sm youth-glass-input text-mgsr-text placeholder:text-mgsr-muted/50 focus:outline-none focus:ring-2 focus:ring-[var(--youth-cyan)]/40 focus:border-[var(--youth-cyan)]/50 transition"
                  />
                  {searchQuery && (
                    <button type="button" onClick={() => setSearchQuery('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-mgsr-muted hover:text-mgsr-text transition">
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                  )}
                </div>
                {/* Filter chips */}
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setWithNotesOnly((prev) => !prev)}
                    className={`shrink-0 px-3.5 py-2 rounded-2xl text-xs sm:text-sm font-medium transition-all ${
                      withNotesOnly
                        ? 'bg-[var(--youth-cyan)]/20 text-[var(--youth-cyan)] border border-[var(--youth-cyan)]/40 shadow-[0_0_12px_rgba(0,212,255,0.15)]'
                        : 'bg-white/5 border border-white/10 text-mgsr-muted hover:text-mgsr-text hover:border-[var(--youth-cyan)]/30'
                    }`}
                  >
                    {t('shortlist_filter_with_notes')}
                  </button>
                  {(withNotesOnly || searchQuery.trim()) && (
                    <button
                      type="button"
                      onClick={() => { setWithNotesOnly(false); setSearchQuery(''); }}
                      className="shrink-0 px-3 py-2 rounded-2xl text-xs sm:text-sm font-medium text-mgsr-muted hover:text-mgsr-red border border-white/10 hover:border-mgsr-red/50 transition-all"
                    >
                      {t('players_filter_clear')}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Sort & Filter bar — men only, always visible when we have entries */}
            {platformStr === 'men' && entries.length > 0 && (
              <div className="brit-filter-tray flex flex-col gap-3 sm:gap-4 mb-4 sm:mb-6 p-3 sm:p-4 rounded-2xl">
                {/* Search bar */}
                <div className="relative">
                  <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-mgsr-muted pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={isRtl ? '\u05D7\u05E4\u05E9 \u05E9\u05D7\u05E7\u05DF \u05DC\u05E4\u05D9 \u05E9\u05DD\u2026' : 'Search player by name\u2026'}
                    className="w-full pl-10 pr-9 py-2.5 rounded-xl text-sm bg-mgsr-dark border border-mgsr-border text-mgsr-text placeholder:text-mgsr-muted/50 focus:outline-none focus:ring-2 focus:ring-[var(--mgsr-accent)]/50 focus:border-[var(--mgsr-accent)]/50 transition"
                  />
                  {searchQuery && (
                    <button type="button" onClick={() => setSearchQuery('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-mgsr-muted hover:text-mgsr-text transition">
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                  )}
                </div>
                {/* Row 1: Sort + Position chips */}
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6">
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-semibold uppercase tracking-wider text-mgsr-muted shrink-0">
                      {isRtl ? 'מיון' : 'Sort'}
                    </span>
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                      className="rounded-xl px-4 py-2.5 text-sm font-medium bg-mgsr-dark border border-mgsr-border text-mgsr-text focus:outline-none focus:ring-2 focus:ring-[var(--mgsr-accent)]/50 hover:border-[var(--mgsr-accent)]/50 transition"
                    >
                      <option value="added">{t('shortlist_sort_added')}</option>
                      <option value="market_value">{t('shortlist_sort_market_value')}</option>
                      <option value="name">{t('shortlist_sort_name')}</option>
                      <option value="age">{t('shortlist_sort_age')}</option>
                      <option value="matches">{t('shortlist_sort_matches')}</option>
                    </select>
                  </div>
                  <div className="flex items-center gap-2 overflow-x-auto sm:overflow-visible sm:flex-wrap" style={{ scrollbarWidth: 'none', WebkitOverflowScrolling: 'touch' }}>
                    <span className="text-xs font-semibold uppercase tracking-wider text-mgsr-muted shrink-0">
                      {isRtl ? 'עמדה' : 'Position'}
                    </span>
                    {(['All', 'GK', 'DEF', 'MID', 'FWD'] as const).map((pos) => {
                      const isSelected = pos === 'All' ? positionFilter === null : positionFilter === pos;
                      return (
                        <button
                          key={pos}
                          type="button"
                          onClick={() => {
                            if (pos === 'All' || positionFilter === pos) {
                              setPositionFilter(null);
                              setSpecificPositionFilter(null);
                            } else {
                              setPositionFilter(pos);
                              setSpecificPositionFilter(null);
                            }
                          }}
                          className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                            isSelected
                              ? 'bg-[var(--mgsr-accent)] text-mgsr-dark shadow-lg shadow-[var(--mgsr-accent)]/20'
                              : 'bg-mgsr-dark/60 border border-mgsr-border text-mgsr-muted hover:text-mgsr-text hover:border-[var(--mgsr-accent)]/40'
                          }`}
                        >
                          {t(`shortlist_filter_position_${pos.toLowerCase()}`)}
                        </button>
                      );
                    })}
                    {/* Specific position dropdown */}
                    {(() => {
                      const SPECIFIC_POSITIONS_BY_GROUP: Record<string, string[]> = {
                        GK: ['GK'],
                        DEF: ['CB', 'RB', 'LB'],
                        MID: ['DM', 'CM', 'AM'],
                        FWD: ['LW', 'RW', 'CF', 'ST', 'SS'],
                      };
                      const ALL_SPECIFIC = ['GK', 'CB', 'RB', 'LB', 'DM', 'CM', 'AM', 'LW', 'RW', 'CF', 'ST', 'SS'];
                      const LABELS_EN: Record<string, string> = { GK: 'Goalkeeper', CB: 'Centre Back', RB: 'Right Back', LB: 'Left Back', DM: 'Defensive Mid', CM: 'Central Mid', AM: 'Attacking Mid', LW: 'Left Winger', RW: 'Right Winger', CF: 'Centre Forward', ST: 'Striker', SS: 'Second Striker' };
                      const LABELS_HE: Record<string, string> = { GK: '\u05e9\u05d5\u05e2\u05e8', CB: '\u05d1\u05dc\u05dd', RB: '\u05de\u05d2\u05df \u05d9\u05de\u05e0\u05d9', LB: '\u05de\u05d2\u05df \u05e9\u05de\u05d0\u05dc\u05d9', DM: '\u05e7\u05e9\u05e8 \u05d4\u05d2\u05e0\u05ea\u05d9', CM: '\u05e7\u05e9\u05e8 \u05de\u05e8\u05db\u05d6\u05d9', AM: '\u05e7\u05e9\u05e8 \u05d4\u05ea\u05e7\u05e4\u05d9', LW: '\u05db\u05e0\u05e3 \u05e9\u05de\u05d0\u05dc', RW: '\u05db\u05e0\u05e3 \u05d9\u05de\u05d9\u05df', CF: '\u05d7\u05dc\u05d5\u05e5 \u05de\u05e8\u05db\u05d6\u05d9', ST: '\u05d7\u05dc\u05d5\u05e5', SS: '\u05d7\u05dc\u05d5\u05e5 \u05e9\u05e0\u05d9' };
                      const options = positionFilter ? (SPECIFIC_POSITIONS_BY_GROUP[positionFilter] ?? ALL_SPECIFIC) : ALL_SPECIFIC;
                      const labels = lang === 'he' ? LABELS_HE : LABELS_EN;
                      return (
                        <select
                          value={specificPositionFilter ?? ''}
                          onChange={(e) => setSpecificPositionFilter(e.target.value || null)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all appearance-none cursor-pointer ${
                            specificPositionFilter
                              ? 'bg-[var(--mgsr-accent)] text-mgsr-dark shadow-lg shadow-[var(--mgsr-accent)]/20'
                              : 'bg-mgsr-dark/60 border border-mgsr-border text-mgsr-muted hover:text-mgsr-text hover:border-[var(--mgsr-accent)]/40'
                          }`}
                          style={{ paddingRight: '24px', backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%239ca3af' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E")`, backgroundRepeat: 'no-repeat', backgroundPosition: `${isRtl ? 'left 6px center' : 'right 6px center'}` }}
                        >
                          <option value="">{lang === 'he' ? '\u05e2\u05de\u05d3\u05d4 \u05e1\u05e4\u05e6\u05d9\u05e4\u05d9\u05ea' : 'Specific Position'}</option>
                          {options.map((code) => (
                            <option key={code} value={code}>
                              {labels[code] ?? code} ({code})
                            </option>
                          ))}
                        </select>
                      );
                    })()}
                  </div>
                </div>
                {/* Row 2: Quick filters */}
                <div className="flex items-center gap-2 overflow-x-auto sm:overflow-visible sm:flex-wrap pb-1 sm:pb-0" style={{ scrollbarWidth: 'none', WebkitOverflowScrolling: 'touch' }}>
                  <span className="text-xs font-semibold uppercase tracking-wider text-mgsr-muted shrink-0">
                    {isRtl ? 'סינון' : 'Filter'}
                  </span>
                  {(['all', 'my_players', 'has_matches', 'contract_expiring', 'free_agent'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => { setFilterBy(f); if (f !== 'all') setAgentFilter(null); }}
                      className={`shrink-0 px-3 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all ${
                        filterBy === f && !agentFilter
                          ? 'bg-[var(--mgsr-accent)] text-mgsr-dark shadow-lg shadow-[var(--mgsr-accent)]/20'
                          : 'bg-mgsr-dark/60 border border-mgsr-border text-mgsr-muted hover:text-mgsr-text hover:border-[var(--mgsr-accent)]/40'
                      }`}
                    >
                      {t(`shortlist_filter_${f}`)}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setWithNotesOnly((prev) => !prev)}
                    className={`shrink-0 px-3 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all ${
                      withNotesOnly
                        ? 'bg-[var(--mgsr-accent)] text-mgsr-dark shadow-lg shadow-[var(--mgsr-accent)]/20'
                        : 'bg-mgsr-dark/60 border border-mgsr-border text-mgsr-muted hover:text-mgsr-text hover:border-[var(--mgsr-accent)]/40'
                    }`}
                  >
                    {t('shortlist_filter_with_notes')}
                  </button>
                  <select
                    value={agentFilter ?? ''}
                    onChange={(e) => { setAgentFilter(e.target.value || null); if (e.target.value) setFilterBy('all'); }}
                    className={`shrink-0 px-3 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all appearance-none cursor-pointer ${
                      agentFilter
                        ? 'bg-[var(--mgsr-accent)] text-mgsr-dark shadow-lg shadow-[var(--mgsr-accent)]/20'
                        : 'bg-mgsr-dark/60 border border-mgsr-border text-mgsr-muted hover:text-mgsr-text hover:border-[var(--mgsr-accent)]/40'
                    }`}
                  >
                    <option value="">{t('shortlist_filter_agent')} ▾</option>
                    {allAccounts.filter((acc) => acc.id !== currentAccountId).map((acc) => (
                      <option key={acc.id} value={acc.name ?? ''}>
                        {(lang === 'he' ? acc.hebrewName : null) ?? acc.name ?? acc.id}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {sorted.length === 0 ? (
              entries.length > 0 && (platformStr === 'men' || platformStr === 'youth') && (filterBy !== 'all' || agentFilter || positionFilter || specificPositionFilter || withNotesOnly || searchQuery.trim()) ? (
            <div className={`py-20 px-6 rounded-2xl bg-mgsr-card/50 border border-mgsr-border text-center ${isYouth ? 'youth-glass-card' : ''}`}>
              <p className="text-mgsr-text text-lg font-medium mb-2">{t('shortlist_filter_empty')}</p>
              <p className="text-mgsr-muted text-sm mb-6 max-w-sm mx-auto">{t('shortlist_filter_empty_hint').replace('{n}', String(entries.length))}</p>
              <button
                type="button"
                onClick={() => { setFilterBy('all'); setAgentFilter(null); setPositionFilter(null); setSpecificPositionFilter(null); setWithNotesOnly(false); setSearchQuery(''); }}
                className={`px-6 py-3 rounded-xl font-semibold transition shadow-lg ${
                  isYouth
                    ? 'text-white hover:opacity-90 shadow-[0_0_20px_rgba(0,212,255,0.2)]'
                    : 'bg-[var(--mgsr-accent)] text-mgsr-dark hover:bg-[var(--mgsr-accent)]/90 shadow-[var(--mgsr-accent)]/20'
                }`}
                style={isYouth ? { background: 'linear-gradient(135deg, var(--youth-cyan), var(--youth-violet))' } : undefined}
              >
                {t('shortlist_filter_clear')}
              </button>
            </div>
          ) : (
            /* Truly empty shortlist */
                <div className={`py-20 px-6 rounded-2xl bg-mgsr-card/50 border border-mgsr-border text-center`}>
              <p className="text-mgsr-text text-xl font-semibold mb-2">{isWomen ? t('shortlist_empty_women') : t('shortlist_empty')}</p>
              <p className="text-mgsr-muted text-sm mb-8">{isYouth ? t('shortlist_empty_hint_youth') : isWomen ? t('shortlist_empty_hint_women') : t('shortlist_empty_hint')}</p>
              <div className="flex flex-wrap justify-center gap-3 relative">
                {platformStr === 'men' && (
                  <>
                    <Link
                      href="/release-notifications"
                      className="inline-block px-5 py-2.5 rounded-xl bg-[var(--mgsr-accent)] text-mgsr-dark font-semibold hover:bg-[var(--mgsr-accent)]/90 transition"
                    >
                      {t('shortlist_browse_releases')}
                    </Link>
                    <Link
                      href="/returnees"
                      className="inline-block px-5 py-2.5 rounded-xl bg-[var(--mgsr-accent)] text-mgsr-dark font-semibold hover:bg-[var(--mgsr-accent)]/90 transition"
                    >
                      {t('shortlist_browse_returnees')}
                    </Link>
                    <span className="text-mgsr-muted self-center">{t('common_or')}</span>
                  </>
                )}
                <Link
                  href="/players/add?shortlist=1"
                  className={`inline-block px-5 py-2.5 rounded-xl font-semibold transition ${
                    isYouth
                      ? 'bg-gradient-to-r from-[var(--youth-cyan)] to-[var(--youth-violet)] text-white hover:opacity-90'
                      : isWomen
                        ? 'bg-[image:var(--women-gradient)] text-white hover:opacity-90'
                        : 'border border-[var(--mgsr-accent)] text-[var(--mgsr-accent)] hover:bg-[var(--mgsr-accent)]/10'
                  }`}
                >
                  {isYouth ? t('shortlist_add_youth_player') : t(isWomen ? 'shortlist_add_from_soccerdonna' : 'shortlist_add_from_tm')}
                </Link>
              </div>
            </div>
              )
            ) : (
            <div className={`grid gap-4 sm:gap-5 sm:grid-cols-2 xl:grid-cols-3 ${isWomen ? '' : ''}`}>
            {sorted.map((entry, i) => {
              const playerUrl = entry.tmProfileUrl;
              const intel = platformStr === 'men' ? entryIntelligence.get(playerUrl) : null;
              const matchCount = intel?.matchCount ?? 0;
              const matchingReqs = intel?.matchingRequests ?? [];
              const freeAgent = isFreeAgent(entry.currentClub?.clubName ?? entry.clubJoinedName);
              const contractMonths = monthsUntilContractExpiry(entry.contractExpires);
              const hist = entry.marketValueHistory;
              const prevVal = hist && hist.length >= 2 ? hist[1]?.value : undefined;
              const valueChangePct = computeValueChangePercent(prevVal, entry.marketValue);
              const daysStale = daysSince(entry.lastRefreshedAt);
              const perf = playerUrl ? performanceCache[playerUrl] : undefined;
              const isHot = matchCount >= 2;
              const rosterTeammates = playerUrl ? teammatesCache[playerUrl] : undefined;
              const isLoadingTeammates = loadingTeammatesUrl === playerUrl;
              const isExpanded = expandedTeammatesUrl === playerUrl;
              const clubDisplay = (() => {
                const c = entry.clubJoinedName?.trim();
                if (!c) return '—';
                if (c.toLowerCase() === 'vereinslos' || c === 'Without Club') return t('without_club');
                return c;
              })();
              const ageDisplay = entry.playerAge
                ? t(isWomen ? 'players_age_display_women' : 'players_age_display').replace('{age}', entry.playerAge)
                : null;
              const infoParts = [entry.playerPosition, clubDisplay, entry.playerNationality, ageDisplay].filter(Boolean);
              const isSoccerDonnaUrl = playerUrl?.includes('soccerdonna');
              const isFmInsideUrl = playerUrl?.includes('fminside');

              const isEu = platformStr === 'men' && isEuNational(entry.playerNationality, euCountries, entry.playerNationalities);
              const isHighlighted = highlightedUrl === entry.tmProfileUrl;
              const isNotesExpanded = expandedNotesUrl === entry.tmProfileUrl;
              const notes = entry.notes ?? [];
              return (
              <div
                key={entry.tmProfileUrl}
                id={`shortlist-entry-${i}`}
                className={`group overflow-visible transition-all duration-300 animate-fade-in ${
                  isHighlighted ? 'shortlist-entry-highlight' : ''
                } ${
                  isYouth
                    ? 'rounded-2xl border border-[var(--youth-cyan)]/25 bg-mgsr-card shadow-[0_0_30px_rgba(0,212,255,0.06)] hover:border-[var(--youth-cyan)]/40 hover:shadow-[0_0_30px_rgba(0,212,255,0.12)]'
                    : isWomen
                      ? 'rounded-2xl border border-[var(--women-rose)]/25 bg-mgsr-card shadow-[0_0_30px_rgba(232,160,191,0.06)] hover:border-[var(--women-rose)]/40 hover:shadow-[0_0_30px_rgba(232,160,191,0.12)]'
                      : `rounded-2xl border bg-mgsr-card transition-all ${
                          isHot ? 'border-amber-500/30 shadow-lg shadow-amber-500/5' : 'border-mgsr-border/60 hover:border-[var(--mgsr-accent)]/30'
                        }`
                }`}
                style={{ animationDelay: `${i * 40}ms` }}
              >
                {isYouth && (
                  <div className="h-1 bg-gradient-to-r from-[var(--youth-cyan)] via-[var(--youth-violet)] to-[var(--youth-cyan)]/60" />
                )}
                {isWomen && (
                  <div className="h-1 bg-gradient-to-r from-[var(--women-rose)] via-[var(--women-blush)] to-[var(--women-rose)]/60" />
                )}
                {isYouth ? (
                  /* Youth: glassmorphism card — cyan/violet accent */
                  <div className="p-4 space-y-4">
                    <Link
                      href={`/players/add?url=${encodeURIComponent(entry.tmProfileUrl)}&from=shortlist${entry.playerName ? `&name=${encodeURIComponent(entry.playerName)}` : ''}${entry.playerPosition ? `&position=${encodeURIComponent(entry.playerPosition)}` : ''}${entry.playerNationality ? `&nationality=${encodeURIComponent(entry.playerNationality)}` : ''}${entry.clubJoinedName ? `&club=${encodeURIComponent(entry.clubJoinedName)}` : ''}${entry.playerImage ? `&image=${encodeURIComponent(entry.playerImage)}` : ''}${entry.playerAge ? `&age=${encodeURIComponent(entry.playerAge)}` : ''}${entry.marketValue ? `&value=${encodeURIComponent(entry.marketValue)}` : ''}`}
                      className="block group/link"
                    >
                      <div className="flex gap-4">
                        <img
                          src={entry.playerImage || 'https://placehold.co/64x64/1A2736/00D4FF?text=?'}
                          alt=""
                          className="w-16 h-16 rounded-2xl object-cover bg-mgsr-dark ring-2 ring-[var(--youth-cyan)]/20 group-hover/link:ring-[var(--youth-cyan)]/50 transition shrink-0"
                          onError={(e) => {
                            (e.target as HTMLImageElement).src = 'https://placehold.co/64x64/1A2736/00D4FF?text=?';
                          }}
                        />
                        <div className="flex-1 min-w-0">
                          <h3 className="text-lg font-bold text-mgsr-text truncate group-hover/link:text-[var(--youth-cyan)] transition">
                            {entry.playerName || t('shortlist_unknown_player')}
                          </h3>
                          <p className="text-sm text-mgsr-muted mt-0.5 line-clamp-2">
                            {infoParts.length > 0 ? infoParts.join(' • ') : t('shortlist_no_info')}
                          </p>
                          <p className="text-xs text-mgsr-muted/80 mt-2">
                            {entry.addedAt
                              ? t('shortlist_added_by_date')
                                .replace('{agent}', getAgentDisplayName(entry))
                                .replace('{date}', formatAddedDateShort(entry.addedAt))
                              : `${t('shortlist_added_by')} ${getAgentDisplayName(entry)}`}
                          </p>
                        </div>
                      </div>
                    </Link>
                    {/* Notes accordion */}
                    <div className="border-t border-[var(--youth-cyan)]/10 pt-2">
                      <button
                        type="button"
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setExpandedNotesUrl(isNotesExpanded ? null : entry.tmProfileUrl); }}
                        className="w-full flex items-center justify-between text-left rtl:text-right py-0.5"
                      >
                        <span className="text-[12px] font-semibold uppercase tracking-wider text-[var(--youth-cyan)]/60">
                          {notes.length === 0 ? t('shortlist_notes_title') : t('shortlist_notes_count').replace('{n}', String(notes.length))}
                        </span>
                        <svg className={`w-4 h-4 text-mgsr-muted/50 transition-transform ${isNotesExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                        </svg>
                      </button>
                      {isNotesExpanded && (
                        <div className="mt-2 space-y-2">
                          {notes.map((note, ni) => (
                            <div key={ni} className="p-2.5 rounded-lg bg-mgsr-dark/30 border border-[var(--youth-cyan)]/10">
                              <p className="text-[13px] text-mgsr-text whitespace-pre-wrap">{note.text}</p>
                              <div className="flex items-center justify-between mt-1.5">
                                <span className="text-[11px] text-mgsr-muted/50">{getNoteAuthor(note)} · {formatNoteDate(note.createdAt)}</span>
                                <div className="flex gap-2">
                                  <button type="button" onClick={(ev) => { ev.preventDefault(); ev.stopPropagation(); setNoteModalEntry(entry); setNoteModalMode('edit'); setNoteModalText(note.text); setNoteModalEditIndex(ni); }} className="text-[11px] text-mgsr-muted/60 hover:text-mgsr-text">{t('shortlist_notes_edit')}</button>
                                  <button type="button" onClick={(ev) => { ev.preventDefault(); ev.stopPropagation(); deleteNoteFromEntry(entry, ni); }} disabled={deletingNoteKey === `${entry.tmProfileUrl}_${ni}`} className="text-[11px] text-mgsr-red/50 hover:text-mgsr-red disabled:opacity-40">{deletingNoteKey === `${entry.tmProfileUrl}_${ni}` ? '...' : t('shortlist_notes_delete')}</button>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--youth-cyan)]/10">
                      <button
                        type="button"
                        onClick={(ev) => { ev.preventDefault(); ev.stopPropagation(); setNoteModalEntry(entry); setNoteModalMode('add'); setNoteModalText(''); setNoteModalEditIndex(-1); }}
                        className="flex items-center gap-1.5 px-3.5 py-[7px] rounded-full text-[13px] font-semibold bg-[var(--youth-cyan)]/[0.12] text-[var(--youth-cyan)] border border-[var(--youth-cyan)]/20 hover:bg-[var(--youth-cyan)]/20 hover:border-[var(--youth-cyan)]/35 active:scale-[0.97] transition-all duration-150"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" /></svg>
                        {t('shortlist_notes_add')}
                      </button>
                      <button
                        onClick={() => removeFromShortlist(entry)}
                        disabled={removingUrl === entry.tmProfileUrl}
                        className="px-4 py-2 rounded-xl text-sm font-medium text-mgsr-red hover:bg-mgsr-red/15 disabled:opacity-50 transition"
                      >
                        {removingUrl === entry.tmProfileUrl ? '...' : t('shortlist_remove')}
                      </button>
                    </div>
                  </div>
                ) : isWomen ? (
                  /* Women: editorial card — clear hierarchy, no cramping */
                  <div className="p-4 space-y-4">
                    <Link
                      href={`/players/add?url=${encodeURIComponent(entry.tmProfileUrl)}&from=shortlist`}
                      className="block group/link"
                    >
                      <div className="flex gap-4">
                        <img
                          src={entry.playerImage || 'https://placehold.co/64x64/1A2736/E8A0BF?text=?'}
                          alt=""
                          className="w-16 h-16 rounded-2xl object-cover bg-mgsr-dark ring-2 ring-[var(--women-rose)]/20 group-hover/link:ring-[var(--women-rose)]/50 transition shrink-0"
                          onError={(e) => {
                            (e.target as HTMLImageElement).src = 'https://placehold.co/64x64/1A2736/E8A0BF?text=?';
                          }}
                        />
                        <div className="flex-1 min-w-0">
                          <h3 className="text-lg font-bold text-mgsr-text truncate group-hover/link:text-[var(--women-rose)] transition">
                            {entry.playerName || t('shortlist_unknown_player')}
                          </h3>
                          <p className="text-sm text-mgsr-muted mt-0.5 line-clamp-2">
                            {infoParts.length > 0 ? infoParts.join(' • ') : t('shortlist_no_info')}
                          </p>
                          <p className="text-xs text-mgsr-muted/80 mt-2">
                            {entry.addedAt
                              ? t('shortlist_added_by_date')
                                .replace('{agent}', getAgentDisplayName(entry))
                                .replace('{date}', formatAddedDateShort(entry.addedAt))
                              : `${t('shortlist_added_by')} ${getAgentDisplayName(entry)}`}
                          </p>
                        </div>
                      </div>
                    </Link>
                    <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--women-rose)]/10">
                      {isSoccerDonnaUrl || isFmInsideUrl ? (
                        <a
                          href={playerUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-2 rounded-xl bg-[var(--women-rose)]/15 text-[var(--women-rose)] text-sm font-medium hover:bg-[var(--women-rose)]/25 transition"
                        >
                          {isSoccerDonnaUrl ? t('similar_players_view_soccerdonna') : t('similar_players_view_fminside')}
                        </a>
                      ) : (
                        <span />
                      )}
                      <button
                        onClick={() => removeFromShortlist(entry)}
                        disabled={removingUrl === entry.tmProfileUrl}
                        className="px-4 py-2 rounded-xl text-sm font-medium text-mgsr-red hover:bg-mgsr-red/15 disabled:opacity-50 transition"
                      >
                        {removingUrl === entry.tmProfileUrl ? '...' : t('shortlist_remove')}
                      </button>
                    </div>
                  </div>
                ) : (
                /* Men: ordered dossier card */
                <div className="flex flex-col h-full">
                  {isHot && <div className="h-[2px] bg-gradient-to-r from-amber-500 via-amber-400/70 to-transparent" />}

                  {/* ─── Zone 1: Player identity ─── */}
                  <div className="p-4 pb-2.5">
                    <Link
                      href={`/players/add?url=${encodeURIComponent(entry.tmProfileUrl)}&from=shortlist`}
                      className="flex gap-3.5"
                    >
                      <img
                        src={entry.playerImage || 'https://via.placeholder.com/64'}
                        alt=""
                        className={`w-[52px] h-[52px] rounded-xl object-cover bg-mgsr-dark shrink-0 ring-1 transition-all ${isHot ? 'ring-amber-500/40' : 'ring-mgsr-border/50 group-hover:ring-[var(--mgsr-accent)]/40'}`}
                        onError={(e) => { (e.target as HTMLImageElement).src = 'https://via.placeholder.com/64'; }}
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-baseline justify-between gap-2">
                          <h3 className="text-[15px] font-semibold text-mgsr-text truncate leading-snug group-hover:text-[var(--mgsr-accent)] transition">
                            {entry.playerName || 'Unknown'}
                          </h3>
                          <div className="flex items-baseline gap-1.5 shrink-0">
                            <span className={`text-[15px] font-bold tabular-nums leading-snug ${valueChangePct != null && valueChangePct < -10 ? 'text-red-400' : 'text-[var(--mgsr-accent)]'}`}>
                              {sanitizeMarketValue(entry.marketValue)}
                            </span>
                            {valueChangePct != null && valueChangePct !== 0 && (
                              <span className={`text-[11px] font-semibold ${valueChangePct < 0 ? 'text-red-400' : 'text-emerald-400'}`}>
                                {valueChangePct < 0 ? '↓' : '↑'}{Math.abs(valueChangePct)}%
                              </span>
                            )}
                          </div>
                        </div>
                        <p className="text-[13px] text-mgsr-muted/80 mt-0.5 truncate">
                          {entry.playerPosition || '—'} · {clubDisplay}
                          {entry.playerAge ? ` · ${entry.playerAge}` : ''}
                        </p>
                        <p className="text-[12px] text-mgsr-muted/60 mt-1">
                          {entry.addedAt
                            ? t('shortlist_added_by_date')
                              .replace('{agent}', getAgentDisplayName(entry))
                              .replace('{date}', formatAddedDateShort(entry.addedAt))
                            : `${t('shortlist_added_by')} ${getAgentDisplayName(entry)}`}
                        </p>
                        {entry.instagramSentAt && (
                          <p className="text-[11px] text-pink-400/70 mt-0.5 flex items-center gap-1">
                            <svg className="w-3 h-3" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z"/></svg>
                            {t('shortlist_ig_sent').replace('{date}', formatAddedDateShort(entry.instagramSentAt))}
                          </p>
                        )}
                      </div>
                    </Link>
                  </div>

                  {/* ─── Zone 3: Expandable accordion ─── */}
                  <div className="flex-1 border-t border-mgsr-border/15 divide-y divide-mgsr-border/15">
                    {/* Matching requests */}
                    {matchingReqs.length > 0 && (
                      <div className="px-4 py-2">
                        <button
                          type="button"
                          onClick={(e) => { e.preventDefault(); e.stopPropagation(); setExpandedMatchingUrl(expandedMatchingUrl === entry.tmProfileUrl ? null : entry.tmProfileUrl); }}
                          className="w-full flex items-center justify-between text-left rtl:text-right py-0.5"
                        >
                          <span className="text-[12px] font-semibold uppercase tracking-wider text-mgsr-muted/70">
                            {t('shortlist_matches_requests').replace('{n}', String(matchingReqs.length))}
                          </span>
                          <svg className={`w-4 h-4 text-mgsr-muted/50 transition-transform ${expandedMatchingUrl === entry.tmProfileUrl ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                          </svg>
                        </button>
                        {expandedMatchingUrl === entry.tmProfileUrl && (
                          <div className="mt-2 pb-1 flex flex-wrap gap-1.5">
                            {matchingReqs.map((req) => {
                              const r = req as ClubRequest & { clubName?: string; clubLogo?: string; clubCountry?: string; clubCountryFlag?: string; minAge?: number; maxAge?: number; ageDoesntMatter?: boolean; dominateFoot?: string; euOnly?: boolean; salaryRange?: string; transferFee?: string; notes?: string; contactName?: string };
                              const rows: { icon: string; img?: string; label: string }[] = [];
                              if (r.clubCountry) rows.push({ icon: '🌍', img: r.clubCountryFlag?.startsWith('http') ? r.clubCountryFlag : undefined, label: r.clubCountry });
                              if (r.ageDoesntMatter) rows.push({ icon: '📅', label: lang === 'he' ? 'גיל: לא משנה' : 'Age: Any' });
                              else if (r.minAge || r.maxAge) rows.push({ icon: '📅', label: `${lang === 'he' ? 'גיל' : 'Age'}: ${r.minAge ?? '—'}–${r.maxAge ?? '—'}` });
                              if (r.dominateFoot && r.dominateFoot !== 'any') rows.push({ icon: r.dominateFoot === 'left' ? '🦶' : '🦶', label: `${lang === 'he' ? 'רגל' : 'Foot'}: ${r.dominateFoot === 'left' ? (lang === 'he' ? 'שמאל' : 'Left') : (lang === 'he' ? 'ימין' : 'Right')}` });
                              if (r.euOnly) rows.push({ icon: '🇪🇺', label: lang === 'he' ? 'EU בלבד' : 'EU Only' });
                              if (r.salaryRange) rows.push({ icon: '💰', label: `${lang === 'he' ? 'שכר' : 'Salary'}: ${r.salaryRange}k` });
                              if (r.transferFee) rows.push({ icon: '🏷️', label: `${lang === 'he' ? 'עלות' : 'Fee'}: ${r.transferFee}` });
                              if (r.contactName) rows.push({ icon: '👤', label: r.contactName });
                              if (r.notes) rows.push({ icon: '📝', label: r.notes.length > 60 ? r.notes.slice(0, 57) + '…' : r.notes });
                              return (
                                <span key={req.id} className="relative group/tip inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-mgsr-dark/30 text-[12px] text-mgsr-text cursor-default hover:bg-[var(--mgsr-accent)]/20 transition">
                                  {req.clubLogo && <img src={req.clubLogo} alt="" className="w-4 h-4 rounded object-cover" />}
                                  {req.clubName ?? '—'} · {req.position}
                                  {rows.length > 0 && (
                                    <span className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2.5 hidden group-hover/tip:block z-50 animate-fade-in">
                                      <span className="block rounded-xl bg-gradient-to-b from-mgsr-card to-mgsr-dark border border-[var(--mgsr-accent)]/20 shadow-[0_8px_30px_rgba(0,0,0,0.5)] px-4 py-3 min-w-[180px] max-w-[260px]">
                                        <span className="flex items-center gap-2 mb-2 pb-2 border-b border-mgsr-border/30">
                                          {req.clubLogo && <img src={req.clubLogo} alt="" className="w-5 h-5 rounded object-cover" />}
                                          <span className="font-semibold text-[13px] text-mgsr-text">{req.clubName ?? '—'}</span>
                                          <span className="ml-auto text-[var(--mgsr-accent)] font-bold text-[13px]">{req.position}</span>
                                        </span>
                                        <span className="flex flex-col gap-1.5">
                                          {rows.map((row, i) => (
                                            <span key={i} className="flex items-start gap-2 text-[11px] text-mgsr-muted leading-tight">
                                              <span className="shrink-0 w-4 text-center">{row.img ? <img src={row.img} alt="" className="w-4 h-3 object-cover inline-block rounded-sm" /> : row.icon}</span>
                                              <span className="text-mgsr-text/80">{row.label}</span>
                                            </span>
                                          ))}
                                        </span>
                                      </span>
                                      <span className="block w-2.5 h-2.5 mx-auto bg-mgsr-dark border-b border-r border-[var(--mgsr-accent)]/20 rotate-45 -mt-[6px]" />
                                    </span>
                                  )}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Performance */}
                    {entry.tmProfileUrl?.includes('transfermarkt') && (
                      <div className="px-4 py-2">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            const isOpen = expandedPerformanceUrl === entry.tmProfileUrl;
                            setExpandedPerformanceUrl(isOpen ? null : entry.tmProfileUrl);
                            if (!isOpen && entry.tmProfileUrl && !(entry.tmProfileUrl in performanceCache)) {
                              void fetchPerformance(entry.tmProfileUrl);
                            }
                          }}
                          className="w-full flex items-center justify-between text-left rtl:text-right py-0.5"
                        >
                          <span className="text-[12px] font-semibold uppercase tracking-wider text-mgsr-muted/70">
                            {t('shortlist_performance').replace('{season}', perf?.season ?? getCurrentSeasonLabel())}
                          </span>
                          <svg className={`w-4 h-4 text-mgsr-muted/50 transition-transform ${expandedPerformanceUrl === entry.tmProfileUrl ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                          </svg>
                        </button>
                        {expandedPerformanceUrl === entry.tmProfileUrl && (
                          <div className="mt-2 pb-1">
                            {perf ? (
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                                {[
                                  [t('shortlist_appearances'), perf.appearances],
                                  [t('shortlist_goals'), perf.goals],
                                  [t('shortlist_assists'), perf.assists],
                                  [t('shortlist_minutes'), perf.minutes.toLocaleString()],
                                ].map(([label, val]) => (
                                  <div key={String(label)} className="py-2 px-1.5 rounded-md bg-mgsr-dark/30 text-center">
                                    <p className="text-[10px] uppercase tracking-wider text-mgsr-muted/70">{label}</p>
                                    <p className="text-sm font-bold text-mgsr-text mt-0.5">{val}</p>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                                {[1, 2, 3, 4].map((ii) => (
                                  <div key={ii} className="py-2 px-1.5 rounded-md bg-mgsr-dark/30 overflow-hidden">
                                    <div className="h-2.5 w-10 rounded mb-1.5 bg-mgsr-border/30 skeleton-shimmer" />
                                    <div className="h-4 w-6 rounded mt-1 bg-mgsr-border/30 skeleton-shimmer" style={{ animationDelay: `${ii * 0.15}s` }} />
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Notes */}
                    <div className="px-4 py-2">
                      <button
                        type="button"
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setExpandedNotesUrl(isNotesExpanded ? null : entry.tmProfileUrl); }}
                        className="w-full flex items-center justify-between text-left rtl:text-right py-0.5"
                      >
                        <span className="text-[12px] font-semibold uppercase tracking-wider text-mgsr-muted/70">
                          {notes.length === 0 ? t('shortlist_notes_title') : t('shortlist_notes_count').replace('{n}', String(notes.length))}
                        </span>
                        <svg className={`w-4 h-4 text-mgsr-muted/50 transition-transform ${isNotesExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                        </svg>
                      </button>
                      {isNotesExpanded && (
                        <div className="mt-2 pb-1 space-y-2">
                          {notes.map((note, ni) => (
                            <div key={ni} className="p-2.5 rounded-lg bg-mgsr-dark/30 border border-mgsr-border/30">
                              <p className="text-[13px] text-mgsr-text whitespace-pre-wrap">{note.text}</p>
                              <div className="flex items-center justify-between mt-1.5">
                                <span className="text-[11px] text-mgsr-muted/50">{getNoteAuthor(note)} · {formatNoteDate(note.createdAt)}</span>
                                <div className="flex gap-2">
                                  <button type="button" onClick={(ev) => { ev.preventDefault(); ev.stopPropagation(); setNoteModalEntry(entry); setNoteModalMode('edit'); setNoteModalText(note.text); setNoteModalEditIndex(ni); }} className="text-[11px] text-mgsr-muted/60 hover:text-mgsr-text">{t('shortlist_notes_edit')}</button>
                                  <button type="button" onClick={(ev) => { ev.preventDefault(); ev.stopPropagation(); deleteNoteFromEntry(entry, ni); }} disabled={deletingNoteKey === `${entry.tmProfileUrl}_${ni}`} className="text-[11px] text-mgsr-red/50 hover:text-mgsr-red disabled:opacity-40">{deletingNoteKey === `${entry.tmProfileUrl}_${ni}` ? '...' : t('shortlist_notes_delete')}</button>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Teammates */}
                    {platformStr === 'men' && (
                      <div className="px-4 py-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (!playerUrl) return;
                            toggleTeammates(playerUrl);
                            if (!(playerUrl in teammatesCache) && !loadingTeammatesUrl) void fetchTeammates(playerUrl);
                          }}
                          className="w-full flex items-center justify-between text-left rtl:text-right py-0.5"
                        >
                          <span className="text-[12px] font-semibold uppercase tracking-wider text-mgsr-muted/70">
                            {isLoadingTeammates ? t('releases_roster_teammates_loading') : rosterTeammates != null ? t('releases_roster_teammates').replace('{count}', String(rosterTeammates.length)) : t('releases_roster_teammates_tap')}
                          </span>
                          <svg className={`w-4 h-4 text-mgsr-muted/50 transition-transform ${isExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                          </svg>
                        </button>
                        {isExpanded && (
                          <div className="mt-2 pb-1 space-y-1.5">
                            {isLoadingTeammates ? (
                              <div className="py-6 flex justify-center"><span className="w-4 h-4 border-2 border-[var(--mgsr-accent)]/40 border-t-[var(--mgsr-accent)] rounded-full animate-spin" /></div>
                            ) : rosterTeammates?.length === 0 ? (
                              <p className="text-[13px] text-mgsr-muted/50 py-3 text-center">{t('releases_no_roster_teammates')}</p>
                            ) : (
                              rosterTeammates?.map((match) => (
                                <div key={match.player.id} className="flex items-center gap-2.5 p-2 rounded-lg bg-mgsr-dark/30 border border-mgsr-border/30 hover:border-[var(--mgsr-accent)]/30 transition">
                                  <Link href={`/players/${match.player.id}?from=/shortlist`} className="flex items-center gap-2.5 flex-1 min-w-0">
                                    <img src={match.player.profileImage || 'https://via.placeholder.com/40'} alt="" className="w-8 h-8 rounded-full object-cover ring-1 ring-mgsr-border/50" />
                                    <div className="flex-1 min-w-0">
                                      <p className="text-[13px] font-medium text-mgsr-text truncate">{match.player.fullName || 'Unknown'}</p>
                                      <p className="text-[11px] text-mgsr-muted/60 truncate">{match.player.positions?.filter(Boolean).join(', ') || '—'} · {match.player.age ? t('players_age_display').replace('{age}', match.player.age) : '—'}</p>
                                    </div>
                                  </Link>
                                  <div className="flex items-center gap-1 shrink-0">
                                    {match.player.playerPhoneNumber && (
                                      <a
                                        href={`https://wa.me/${match.player.playerPhoneNumber.replace(/[^0-9]/g, '')}?text=${encodeURIComponent(`Hey ${(match.player.fullName || '').split(' ')[0]},\nHope everything is well at your side.\nI need your help with something.\nAny chance you have ${entry.playerName || ''} contact number?\nThank you!`)}`}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        title={`WhatsApp ${match.player.fullName || ''}`}
                                        className="p-1 rounded-lg bg-green-500/10 hover:bg-green-500/25 transition-colors"
                                      >
                                        <svg className="w-3.5 h-3.5 text-green-400" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
                                      </a>
                                    )}
                                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md text-[var(--mgsr-accent)] bg-[var(--mgsr-accent)]/10">{t('releases_games_together').replace('{n}', String(match.matchesPlayedTogether))}</span>
                                  </div>
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* ─── Tags row ─── */}
                  {(isEu || matchCount > 0 || freeAgent || (contractMonths != null && contractMonths <= 6 && contractMonths > 0) || (valueChangePct != null && valueChangePct < -10) || (daysStale != null && daysStale > 14)) && (
                    <div className="border-t border-mgsr-border/15 px-4 py-2 flex flex-wrap gap-1.5 mt-auto">
                      {isEu && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-blue-500/10 text-blue-400">
                          🇪🇺 {t('eu_nat_tag')}
                        </span>
                      )}
                      {matchCount > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-[var(--mgsr-accent)]/10 text-[var(--mgsr-accent)]">
                          <span className="w-1 h-1 rounded-full bg-[var(--mgsr-accent)]" />
                          {t('shortlist_matches_requests').replace('{n}', String(matchCount))}
                        </span>
                      )}
                      {freeAgent && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/10 text-emerald-400">
                          {t('shortlist_free_agent')}
                        </span>
                      )}
                      {contractMonths != null && contractMonths <= 6 && contractMonths > 0 && (
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-500/10 text-amber-400">
                          {t('shortlist_contract_expiring').replace('{n}', String(contractMonths))}
                        </span>
                      )}
                      {valueChangePct != null && valueChangePct < -10 && (
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-red-500/10 text-red-400">
                          {t('shortlist_value_dropped').replace('{n}', String(Math.abs(valueChangePct)))}
                        </span>
                      )}
                      {daysStale != null && daysStale > 14 && (
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-medium text-mgsr-muted/50 bg-mgsr-border/15">
                          {t('shortlist_data_stale').replace('{n}', String(daysStale))}
                        </span>
                      )}
                    </div>
                  )}

                  {/* ─── IG Confirmation bar ─── */}
                  {igConfirmUrl === entry.tmProfileUrl && (
                    <div className="border-t border-pink-500/20 bg-pink-500/[0.06] px-4 py-2.5 flex items-center gap-2">
                      <svg className="w-4 h-4 text-pink-400 shrink-0" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z"/></svg>
                      <span className="text-[12px] text-pink-300/80 flex-1">{t('shortlist_ig_confirm_question')}</span>
                      <button
                        type="button"
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); confirmIgSent(entry.tmProfileUrl); }}
                        className="px-3 py-1 rounded-full text-[11px] font-semibold bg-pink-500/20 text-pink-300 hover:bg-pink-500/30 border border-pink-500/25 transition"
                      >
                        {t('shortlist_ig_confirm_yes')}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); dismissIgConfirm(); }}
                        className="px-2.5 py-1 rounded-full text-[11px] font-medium text-mgsr-muted/50 hover:text-mgsr-muted/80 transition"
                      >
                        {t('shortlist_ig_confirm_no')}
                      </button>
                    </div>
                  )}

                  {/* ─── Zone 4: Action bar (pinned bottom) ─── */}
                  <div className="border-t border-mgsr-border/20 px-4 py-3 flex items-center gap-2">
                    {/* Add Note — pill button with teal glass background */}
                    <button
                      type="button"
                      onClick={(ev) => { ev.preventDefault(); ev.stopPropagation(); setNoteModalEntry(entry); setNoteModalMode('add'); setNoteModalText(''); setNoteModalEditIndex(-1); }}
                      className="flex items-center gap-1.5 px-3.5 py-[7px] rounded-full text-[13px] font-semibold bg-[var(--mgsr-accent)]/10 text-[var(--mgsr-accent)] border border-[var(--mgsr-accent)]/20 hover:bg-[var(--mgsr-accent)]/20 hover:border-[var(--mgsr-accent)]/35 active:scale-[0.97] transition-all duration-150"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" /></svg>
                      {t('shortlist_notes_add')}
                    </button>

                    <div className="flex-1" />

                    {/* Icon actions — grouped pill toolbar */}
                    <div className="flex items-center rounded-full bg-mgsr-border/[0.12] border border-mgsr-border/15 overflow-hidden">
                      {entry.tmProfileUrl?.includes('transfermarkt') && (
                        <a
                          href={entry.tmProfileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-9 h-9 flex items-center justify-center text-emerald-500/60 hover:text-emerald-400 hover:bg-emerald-500/10 active:scale-95 transition-all duration-150"
                          title={t('shortlist_open_transfermarkt')}
                        >
                          <span className="text-[10px] font-extrabold tracking-tight">TM</span>
                        </a>
                      )}
                      {entry.tmProfileUrl?.includes('transfermarkt') && <div className="w-px h-4 bg-mgsr-border/20" />}
                      {entry.tmProfileUrl?.includes('transfermarkt') && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            void shareToBritSportWhatsApp(entry);
                          }}
                          className="w-9 h-9 flex items-center justify-center text-green-500/70 hover:text-green-400 hover:bg-green-500/10 active:scale-95 transition-all duration-150"
                          title={t('shortlist_share_brit_team_whatsapp')}
                        >
                          <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
                        </button>
                      )}
                      {entry.instagramHandle && (
                        <>
                          <div className="w-px h-4 bg-mgsr-border/20" />
                          <button
                            type="button"
                            onClick={(e) => { e.preventDefault(); handleInstagramOutreach(entry); }}
                            disabled={igLoadingUrl === entry.tmProfileUrl}
                            className="w-9 h-9 flex items-center justify-center text-pink-400/60 hover:text-pink-400 hover:bg-pink-500/10 disabled:opacity-40 active:scale-95 transition-all duration-150"
                            title={igCopiedUrl === entry.tmProfileUrl ? 'Message copied — paste in DM (Cmd+V)' : `DM @${entry.instagramHandle} on Instagram`}
                          >
                            {igLoadingUrl === entry.tmProfileUrl ? (
                              <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                              </svg>
                            ) : igCopiedUrl === entry.tmProfileUrl ? (
                              <svg className="w-4 h-4 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                            ) : (
                              <svg className="w-[15px] h-[15px]" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z"/></svg>
                            )}
                          </button>
                        </>
                      )}
                      <div className="w-px h-4 bg-mgsr-border/20" />
                      <button
                        type="button"
                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); removeFromShortlist(entry); }}
                        disabled={removingUrl === entry.tmProfileUrl}
                        className="w-9 h-9 flex items-center justify-center text-mgsr-muted/40 hover:text-mgsr-red hover:bg-mgsr-red/10 disabled:opacity-40 active:scale-95 transition-all duration-150"
                        title={t('shortlist_remove')}
                      >
                        <svg className="w-[15px] h-[15px]" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                      </button>
                    </div>
                  </div>
                </div>
                )}
              </div>
              );
            })}
          </div>
            )}
          </>
        )}
      </div>

      {/* ── Note Add/Edit Modal ── */}
      {noteModalEntry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" onClick={() => { setNoteModalEntry(null); setNoteModalText(''); setNoteModalEditIndex(-1); setNoteTaggedAgentIds([]); }}>
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-md rounded-2xl border p-6 shadow-2xl ${
              isYouth
                ? 'bg-mgsr-card border-[var(--youth-cyan)]/30'
                : isWomen
                  ? 'bg-mgsr-card border-[var(--women-rose)]/30'
                  : 'bg-mgsr-card border-mgsr-border'
            }`}
          >
            {/* Title */}
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-mgsr-text">
                {noteModalMode === 'edit' ? t('shortlist_notes_edit_title') : t('shortlist_notes_add_title')}
              </h3>
              <button onClick={() => { setNoteModalEntry(null); setNoteModalText(''); setNoteModalEditIndex(-1); setNoteTaggedAgentIds([]); }} className="text-mgsr-muted hover:text-mgsr-text transition">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Player context */}
            <div className="flex items-center gap-3 mb-4 p-3 rounded-xl bg-mgsr-dark/50 border border-mgsr-border/60">
              <img
                src={noteModalEntry.playerImage || 'https://via.placeholder.com/40'}
                alt=""
                className="w-10 h-10 rounded-full object-cover bg-mgsr-dark"
              />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-mgsr-text truncate">
                  {noteModalEntry.playerName || t('shortlist_unknown_player')}
                </p>
                <p className="text-xs text-mgsr-muted truncate">
                  {[noteModalEntry.playerPosition, noteModalEntry.clubJoinedName].filter(Boolean).join(' · ')}
                </p>
              </div>
            </div>

            {/* Text input with @mention support */}
            <NoteTextarea
              value={noteModalText}
              onChange={setNoteModalText}
              accounts={allAccounts.map((a) => ({ id: a.id, name: a.name ?? undefined, hebrewName: a.hebrewName ?? undefined })) as NoteAccount[]}
              isRtl={isRtl}
              placeholder={t('shortlist_notes_placeholder')}
              rows={4}
              autoFocus
              className={`w-full rounded-xl border p-3 text-sm text-mgsr-text bg-mgsr-dark/60 placeholder:text-mgsr-muted/60 resize-none focus:outline-none transition ${
                isYouth
                  ? 'border-[var(--youth-cyan)]/30 focus:border-[var(--youth-cyan)]/60'
                  : isWomen
                    ? 'border-[var(--women-rose)]/30 focus:border-[var(--women-rose)]/60'
                    : 'border-mgsr-border focus:border-orange-400/60'
              }`}
              onTaggedAgentsChange={setNoteTaggedAgentIds}
            />

            {/* Actions */}
            <div className="flex justify-end gap-3 mt-4">
              <button
                onClick={() => { setNoteModalEntry(null); setNoteModalText(''); setNoteModalEditIndex(-1); setNoteTaggedAgentIds([]); }}
                className="px-4 py-2 rounded-xl text-sm font-medium text-mgsr-muted border border-mgsr-border hover:text-mgsr-text transition"
              >
                {t('common_cancel')}
              </button>
              <button
                onClick={handleSaveNote}
                disabled={!noteModalText.trim() || savingNote}
                className={`px-5 py-2 rounded-xl text-sm font-semibold text-white disabled:opacity-40 transition ${
                  isYouth
                    ? 'bg-gradient-to-r from-[var(--youth-cyan)] to-[var(--youth-violet)]'
                    : isWomen
                      ? 'bg-[var(--women-rose)]'
                      : 'bg-orange-500 hover:bg-orange-600'
                }`}
              >
                {savingNote ? '...' : t('shortlist_notes_save')}
              </button>
            </div>
          </div>
        </div>
      )}

    </AppLayout>
  );
}
