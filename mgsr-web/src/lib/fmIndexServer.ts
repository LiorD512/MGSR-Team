/**
 * Server-only: query the FM player index (Firestore `FmPlayers`, filled by scripts/import-fm-players.ts).
 *
 * Firestore can only range-filter one field without extra indexes, so we pre-filter on `pa`
 * (a player needs PA >= wanted CA/PA) and apply every other filter in memory (matchesFmForm).
 * Cost per search = docs scanned (capped at SCAN_CAP reads).
 */
import { adminDb, getFirebaseAdmin } from './firebaseAdmin';
import { matchesFmForm, sortFmPlayers, type FmPlayer, type FmSearchForm } from './fmEasySearch';

export const FM_PLAYERS_COLLECTION = 'FmPlayers';
export const FM_META_DOC = 'FmPlayersMeta/current';
export const SCAN_CAP = 3000;

export interface FmIndexMeta {
  count?: number;
  importedAt?: number;
  source?: string;
}

export interface FmIndexSearchResult {
  players: FmPlayer[];
  total: number;
  scanned: number;
  /** True when the scan hit SCAN_CAP, so lower-PA players were not looked at. Narrow the filters. */
  truncated: boolean;
  meta: FmIndexMeta | null;
}

const num = (s: string): number | null => (s.trim() === '' || !Number.isFinite(Number(s)) ? null : Number(s));

export async function getFmIndexMeta(): Promise<FmIndexMeta | null> {
  const snap = await adminDb().doc(FM_META_DOC).get();
  return snap.exists ? (snap.data() as FmIndexMeta) : null;
}

export async function searchFmIndex(form: FmSearchForm, limit = 60): Promise<FmIndexSearchResult> {
  if (!getFirebaseAdmin()) throw new Error('Firebase Admin is not configured');
  const db = adminDb();
  const floor = Math.max(num(form.minPa) ?? 0, num(form.minCa) ?? 0);

  let q = db.collection(FM_PLAYERS_COLLECTION).orderBy('pa', 'desc');
  if (floor > 0) q = q.where('pa', '>=', floor);
  const [snap, meta] = await Promise.all([q.limit(SCAN_CAP).get(), getFmIndexMeta()]);

  const matched = sortFmPlayers(
    snap.docs.map((d) => ({ ...(d.data() as Omit<FmPlayer, 'id'>), id: d.id })).filter((p) => matchesFmForm(p, form))
  );
  return {
    players: matched.slice(0, limit),
    total: matched.length,
    scanned: snap.size,
    truncated: snap.size >= SCAN_CAP,
    meta,
  };
}
