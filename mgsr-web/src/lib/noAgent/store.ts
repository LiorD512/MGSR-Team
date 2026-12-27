/**
 * Persistence for the No-Agent scan. The scan only talks to this interface, so it runs against
 * Firestore in production and against memory in tests / `--dry-run`.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, NO_AGENT_CONFIG } from './config';
import type { CachedPlayerRow } from './pools';
import type { AgentStatus, NoAgentPlayer, NoAgentRunSummary } from './types';

/** [statusCode, dayNumber] per tm id. */
export type IndexEntry = [number, number];
export const STATUS_CODES: AgentStatus[] = ['blank', 'no_agent', 'family', 'has_agent', 'unknown'];
export const statusCode = (s: AgentStatus) => STATUS_CODES.indexOf(s);
export const DAY_MS = 86_400_000;
export const dayNumber = (ms: number) => Math.floor(ms / DAY_MS);

export interface ScanState {
  cursor: number;
  /** Signature of the recipe list; a change (new year, edited recipes) restarts the cursor. */
  recipeSig: string;
  cycles: number;
}

/** Per recipe: profiles read, open players found, last totalHits, last run (ms). */
export interface YieldStat {
  c: number;
  o: number;
  h: number;
  t: number;
}

export interface ScanStore {
  loadIndex(): Promise<Map<string, IndexEntry>>;
  saveIndex(updates: Map<string, IndexEntry>): Promise<void>;
  loadPlayers(): Promise<Map<string, NoAgentPlayer>>;
  savePlayers(upserts: NoAgentPlayer[], removeIds: string[]): Promise<void>;
  loadRosterIds(): Promise<Set<string>>;
  loadCachedRows(pool: 'releases' | 'contract_finishers'): Promise<CachedPlayerRow[]>;
  loadState(): Promise<ScanState>;
  saveState(state: ScanState): Promise<void>;
  /** One run at a time: false when another run holds an unexpired lease. */
  acquireLease(owner: string, ttlMs: number, nowMs: number): Promise<boolean>;
  releaseLease(owner: string): Promise<void>;
  loadYield(): Promise<Record<string, YieldStat>>;
  saveYield(stats: Record<string, YieldStat>): Promise<void>;
  saveRun(run: NoAgentRunSummary): Promise<void>;
}

const shardOf = (tmId: string) => Number(tmId) % NO_AGENT_CONFIG.indexShards;
const EMPTY_STATE: ScanState = { cursor: 0, recipeSig: '', cycles: 0 };

// ── Firestore ────────────────────────────────────────────────────────────

const CACHE_KEYS = { releases: 'releases-all', contract_finishers: 'contract-finishers-v3' } as const;

export function firestoreStore(db: Firestore): ScanStore {
  const col = (n: string) => db.collection(n);
  return {
    async loadIndex() {
      const snaps = await col(COLLECTIONS.index).get();
      const out = new Map<string, IndexEntry>();
      snaps.forEach((d) => {
        const e = (d.data().e ?? {}) as Record<string, IndexEntry>;
        for (const [id, v] of Object.entries(e)) out.set(id, v);
      });
      return out;
    },
    async saveIndex(updates) {
      const byShard = new Map<number, Record<string, IndexEntry>>();
      updates.forEach((v, id) => {
        const s = shardOf(id);
        byShard.set(s, { ...(byShard.get(s) ?? {}), [id]: v });
      });
      const batch = db.batch();
      byShard.forEach((e, s) => batch.set(col(COLLECTIONS.index).doc(`s${s}`), { e }, { merge: true }));
      if (byShard.size) await batch.commit();
    },
    async loadPlayers() {
      const snaps = await col(COLLECTIONS.players).get();
      const out = new Map<string, NoAgentPlayer>();
      snaps.forEach((d) => out.set(d.id, d.data() as NoAgentPlayer));
      return out;
    },
    async savePlayers(upserts, removeIds) {
      const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [
        ...upserts.map((p) => (b: FirebaseFirestore.WriteBatch) => b.set(col(COLLECTIONS.players).doc(p.tmId), stripUndefined(p))),
        ...removeIds.map((id) => (b: FirebaseFirestore.WriteBatch) => b.delete(col(COLLECTIONS.players).doc(id))),
      ];
      for (let i = 0; i < ops.length; i += 400) {
        const batch = db.batch();
        ops.slice(i, i + 400).forEach((op) => op(batch));
        await batch.commit();
      }
    },
    async loadRosterIds() {
      const snaps = await col('Players').select('tmProfile').get();
      const ids = new Set<string>();
      snaps.forEach((d) => {
        const id = String(d.data().tmProfile ?? '').match(/spieler\/(\d+)/)?.[1];
        if (id) ids.add(id);
      });
      return ids;
    },
    async loadCachedRows(pool) {
      const key = CACHE_KEYS[pool];
      const first = await col('ScrapingCache').doc(`${key}-chunk-0`).get();
      if (!first.exists) return [];
      const d = first.data() ?? {};
      const rows: CachedPlayerRow[] = [...((d.payload as CachedPlayerRow[]) ?? [])];
      const total = Number(d.totalChunks) || 1;
      for (let i = 1; i < total; i++) {
        const s = await col('ScrapingCache').doc(`${key}-chunk-${i}`).get();
        if (s.exists) rows.push(...(((s.data() ?? {}).payload as CachedPlayerRow[]) ?? []));
      }
      return rows;
    },
    async loadState() {
      const s = await col(COLLECTIONS.scan).doc('state').get();
      return s.exists ? { ...EMPTY_STATE, ...(s.data() as Partial<ScanState>) } : { ...EMPTY_STATE };
    },
    async saveState(state) {
      await col(COLLECTIONS.scan).doc('state').set(state);
    },
    async acquireLease(owner, ttlMs, nowMs) {
      const ref = col(COLLECTIONS.scan).doc('lease');
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? (snap.data() as { owner?: string; until?: number }) : null;
        if (cur?.owner && cur.owner !== owner && (cur.until ?? 0) > nowMs) return false;
        tx.set(ref, { owner, until: nowMs + ttlMs });
        return true;
      });
    },
    async releaseLease(owner) {
      const ref = col(COLLECTIONS.scan).doc('lease');
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists && (snap.data() as { owner?: string }).owner === owner) tx.set(ref, { owner: '', until: 0 });
      });
    },
    async loadYield() {
      const s = await col(COLLECTIONS.scan).doc('yield').get();
      return s.exists ? ((s.data() ?? {}).stats as Record<string, YieldStat>) ?? {} : {};
    },
    async saveYield(stats) {
      await col(COLLECTIONS.scan).doc('yield').set({ stats });
    },
    async saveRun(run) {
      await col(COLLECTIONS.scan).doc('lastRun').set(run);
    },
  };
}

/** Firestore rejects `undefined` field values. */
function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

// ── Memory (tests, --dry-run) ────────────────────────────────────────────

export interface MemoryStore extends ScanStore {
  index: Map<string, IndexEntry>;
  players: Map<string, NoAgentPlayer>;
  state: ScanState;
  yields: Record<string, YieldStat>;
  lease: { owner: string; until: number } | null;
  lastRun: NoAgentRunSummary | null;
}

export function memoryStore(seed?: {
  roster?: string[];
  releases?: CachedPlayerRow[];
  contractFinishers?: CachedPlayerRow[];
}): MemoryStore {
  const store: MemoryStore = {
    index: new Map(),
    players: new Map(),
    state: { ...EMPTY_STATE },
    yields: {},
    lease: null,
    lastRun: null,
    async loadIndex() {
      return new Map(store.index);
    },
    async saveIndex(u) {
      u.forEach((v, k) => store.index.set(k, v));
    },
    async loadPlayers() {
      return new Map(store.players);
    },
    async savePlayers(upserts, removeIds) {
      upserts.forEach((p) => store.players.set(p.tmId, p));
      removeIds.forEach((id) => store.players.delete(id));
    },
    async loadRosterIds() {
      return new Set(seed?.roster ?? []);
    },
    async loadCachedRows(pool) {
      return (pool === 'releases' ? seed?.releases : seed?.contractFinishers) ?? [];
    },
    async loadState() {
      return { ...store.state };
    },
    async saveState(s) {
      store.state = { ...s };
    },
    async acquireLease(owner, ttlMs, nowMs) {
      if (store.lease && store.lease.owner !== owner && store.lease.until > nowMs) return false;
      store.lease = { owner, until: nowMs + ttlMs };
      return true;
    },
    async releaseLease(owner) {
      if (store.lease?.owner === owner) store.lease = null;
    },
    async loadYield() {
      return { ...store.yields };
    },
    async saveYield(y) {
      store.yields = { ...y };
    },
    async saveRun(r) {
      store.lastRun = r;
    },
  };
  return store;
}
