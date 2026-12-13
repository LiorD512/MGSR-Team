/**
 * Window Focus (men web): the few roster players we commit to pushing hard in a
 * given transfer window. One Firestore doc per (window, player):
 *   WindowFocus/{windowId}_{playerId}
 *
 * Design rules:
 *  - Facts the system already knows (contract, mandate, minutes, value, request matches)
 *    are DETECTED, never typed. Only human knowledge is stored as a reason.
 *  - Progress lives per target club (a deal is player x club). The player's stage is derived.
 * Men platform only, so there is no per-platform collection map.
 */

import { collection, doc, getDoc, setDoc, updateDoc, arrayUnion } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { computeValueChangePercent, isFreeAgent, monthsUntilContractExpiry } from '@/lib/shortlistIntelligence';

export const WINDOW_FOCUS_COLLECTION = 'WindowFocus';

/** Total focus slots per window, and max players in Tier A. Tune here. */
export const MAX_FOCUS_SLOTS = 10;
export const MAX_TIER_A = 4;

const DAY = 86400000;

// ── Types ─────────────────────────────────────────────────────────────────

export type FocusTier = 'A' | 'B';
export const FOCUS_TIERS: FocusTier[] = ['A', 'B'];

/** Reasons a human adds (the system cannot know these). Labels: wf_reason_<key>. */
export type ManualReason = 'wants_move' | 'club_interest' | 'strategic';
export const MANUAL_REASONS: ManualReason[] = ['wants_move', 'club_interest', 'strategic'];

/** Reasons the system detects from data. Labels: wf_reason_<key>. */
export type AutoReason =
  | 'contract' | 'mandate' | 'free_agent' | 'low_minutes' | 'in_form' | 'peak_value' | 'request_match' | 'open_israel';
export const AUTO_REASONS: AutoReason[] = [
  'contract', 'mandate', 'free_agent', 'low_minutes', 'in_form', 'peak_value', 'request_match', 'open_israel',
];
export type FocusReason = ManualReason | AutoReason;

/** Progress with one target club. Labels: wf_cs_<state>. */
export type ClubState = 'not_contacted' | 'pitched' | 'interested' | 'negotiating' | 'offer' | 'declined';
export const CLUB_STATES: ClubState[] = ['not_contacted', 'pitched', 'interested', 'negotiating', 'offer', 'declined'];
const STATE_RANK: Record<ClubState, number> = { not_contacted: 0, pitched: 1, interested: 2, negotiating: 3, offer: 4, declined: -1 };

export type FocusOutcome = 'signed' | 'player_declined' | 'club_declined' | 'next_window' | 'dropped';
export const FOCUS_OUTCOMES: FocusOutcome[] = ['signed', 'player_declined', 'club_declined', 'next_window', 'dropped'];

export interface FocusTarget {
  club: string;
  state: ClubState;
  /** Club feedback or a short note. */
  note?: string;
  updatedAt?: number;
}

export interface FocusNextStep {
  text: string;
  /** ISO date yyyy-mm-dd, or '' when not set */
  due: string;
  ownerId?: string;
  ownerName?: string;
  done: boolean;
}

export interface FocusTimelineEntry {
  at: number;
  by: string;
  /** Short code the UI translates, e.g. `tier:A`, `club|state|Genk|offer`. */
  text: string;
}

export interface WindowFocusEntry {
  id: string;
  windowId: string;
  playerId: string;
  tier: FocusTier;
  /** Human-entered reasons only. Detected reasons are computed live. */
  reasons: ManualReason[];
  /** The thesis: why we are working on this player. */
  note: string;
  noteBy?: string;
  noteAt?: number;
  targets: FocusTarget[];
  ask?: string;
  nextStep: FocusNextStep;
  ownerId?: string;
  ownerName?: string;
  lastActivityAt: number;
  timeline: FocusTimelineEntry[];
  createdAt: number;
  createdBy?: string;
  status: 'active' | 'closed';
  outcome?: FocusOutcome;
  closedAt?: number;
}

export interface TransferWindow {
  id: string; // e.g. 2027-winter
  season: 'winter' | 'summer';
  year: number;
  start: Date;
  end: Date;
}

/** The slice of a Players doc this feature reads. */
export interface FocusPlayer {
  id: string;
  fullName?: string;
  profileImage?: string;
  positions?: (string | undefined)[];
  marketValue?: string;
  marketValueHistory?: { value?: string; date?: number }[];
  currentClub?: { clubName?: string; clubLogo?: string };
  age?: string;
  contractExpired?: string;
  tmProfile?: string;
  haveMandate?: boolean;
  interestedInIsrael?: boolean;
  agentInChargeId?: string;
  agentInChargeName?: string;
  salaryRange?: string;
  transferFee?: string;
}

// ── Windows ───────────────────────────────────────────────────────────────

function makeWindow(season: 'winter' | 'summer', year: number): TransferWindow {
  // Approximate dates. Winter: Jan 1 – Feb 2. Summer: Jun 15 – Sep 1.
  return season === 'winter'
    ? { id: `${year}-winter`, season, year, start: new Date(year, 0, 1), end: new Date(year, 1, 2, 23, 59, 59) }
    : { id: `${year}-summer`, season, year, start: new Date(year, 5, 15), end: new Date(year, 8, 1, 23, 59, 59) };
}

/** The window we are in, or the next one to open, followed by the one after it. */
export function getSelectableWindows(now = new Date()): TransferWindow[] {
  const y = now.getFullYear();
  const all = [makeWindow('winter', y), makeWindow('summer', y), makeWindow('winter', y + 1), makeWindow('summer', y + 1)];
  const idx = all.findIndex((w) => w.end.getTime() >= now.getTime());
  return all.slice(idx, idx + 2);
}

export function daysBetween(from: Date, to: Date): number {
  return Math.ceil((to.getTime() - from.getTime()) / DAY);
}

export function focusDocId(windowId: string, playerId: string): string {
  return `${windowId}_${playerId}`;
}

// ── Reading (tolerates older documents) ───────────────────────────────────

const LEGACY_HEAT: Record<string, ClubState> = { hot: 'interested', warm: 'pitched', cold: 'not_contacted' };

/** Turn a raw Firestore doc into a safe entry. Older docs had tier C, per-player stage and club heat. */
export function normalizeEntry(id: string, raw: Record<string, unknown>): WindowFocusEntry {
  const r = raw as Omit<Partial<WindowFocusEntry>, 'targets' | 'reasons'> & { reasons?: string[] };
  const rawTargets = (Array.isArray(raw.targets) ? raw.targets : []) as Array<Record<string, unknown>>;
  const targets: FocusTarget[] = rawTargets
    .filter((t) => typeof t?.club === 'string' && t.club)
    .map((t) => {
      const state = (CLUB_STATES as string[]).includes(t.state as string)
        ? (t.state as ClubState)
        : LEGACY_HEAT[t.heat as string] ?? 'not_contacted';
      const legacyText = typeof t.status === 'string' ? t.status : undefined;
      return {
        club: t.club as string,
        state,
        note: (typeof t.note === 'string' ? t.note : legacyText) || undefined,
        updatedAt: typeof t.updatedAt === 'number' ? t.updatedAt : undefined,
      };
    });
  return {
    id,
    windowId: String(r.windowId ?? ''),
    playerId: String(r.playerId ?? ''),
    tier: r.tier === 'A' ? 'A' : 'B',
    reasons: (Array.isArray(r.reasons) ? r.reasons : []).filter((x): x is ManualReason => (MANUAL_REASONS as string[]).includes(x)),
    note: r.note ?? '',
    noteBy: r.noteBy,
    noteAt: r.noteAt,
    targets,
    ask: r.ask ?? '',
    nextStep: { text: '', due: '', done: false, ...(r.nextStep ?? {}) },
    ownerId: r.ownerId,
    ownerName: r.ownerName,
    lastActivityAt: r.lastActivityAt ?? r.createdAt ?? Date.now(),
    timeline: Array.isArray(r.timeline) ? r.timeline : [],
    createdAt: r.createdAt ?? Date.now(),
    createdBy: r.createdBy,
    status: r.status === 'closed' ? 'closed' : 'active',
    outcome: r.outcome,
    closedAt: r.closedAt,
  };
}

// ── Intelligence (everything the system already knows) ────────────────────

export interface FocusOffer {
  id: string;
  clubName: string;
  clubFeedback?: string;
  offeredAt?: number;
}

/** Live lookups built from existing collections (see useFocusIntel). */
export interface FocusIntel {
  /** PlayerTiers/{playerId}: signal kinds from the weekly Roster Intelligence run. */
  signalsByPlayer: Map<string, string[]>;
  /** PlayerDocuments (MANDATE) by player TM profile: latest valid expiry (ms). */
  mandateExpiryByProfile: Map<string, number>;
  /** PlayerMatchResults/{playerId}: ids of requests this player matches. */
  requestIdsByPlayer: Map<string, string[]>;
  /** ClubRequests by id. */
  requestsById: Map<string, { clubName: string }>;
  /** PlayerOffers by player TM profile. */
  offersByProfile: Map<string, FocusOffer[]>;
}

export const EMPTY_INTEL: FocusIntel = {
  signalsByPlayer: new Map(),
  mandateExpiryByProfile: new Map(),
  requestIdsByPlayer: new Map(),
  requestsById: new Map(),
  offersByProfile: new Map(),
};

export type MandateRisk = 'none' | 'missing' | 'ending';

export interface PlayerFacts {
  months: number | null;
  auto: AutoReason[];
  mandateExpiry?: number;
  mandateRisk: MandateRisk;
  suggestedClubs: { club: string; source: 'request' | 'offer'; note?: string }[];
}

export function contractMonthsOf(contractExpired: string | undefined): number | null {
  if (!contractExpired || contractExpired === '-') return null;
  return monthsUntilContractExpiry(contractExpired);
}

function valueChangeSinceFiveMonths(p: FocusPlayer, now: number): number | null {
  const hist = (p.marketValueHistory ?? []).filter((h) => h.value && h.date).sort((a, b) => (a.date as number) - (b.date as number));
  if (!hist.length || !p.marketValue) return null;
  const base = [...hist].reverse().find((h) => (h.date as number) <= now - 150 * DAY) ?? hist[0];
  return computeValueChangePercent(base.value, p.marketValue);
}

/** Everything we can tell about a player for this window, without asking a human. */
export function computePlayerFacts(p: FocusPlayer | undefined, intel: FocusIntel, win: TransferWindow | undefined, now = Date.now()): PlayerFacts {
  if (!p) return { months: null, auto: [], mandateRisk: 'none', suggestedClubs: [] };
  const months = contractMonthsOf(p.contractExpired);
  const signals = intel.signalsByPlayer.get(p.id) ?? [];
  const mandateExpiry = p.tmProfile ? intel.mandateExpiryByProfile.get(p.tmProfile) : undefined;
  const reqIds = intel.requestIdsByPlayer.get(p.id) ?? [];
  const pct = valueChangeSinceFiveMonths(p, now);

  const auto: AutoReason[] = [];
  if (months != null && months <= 6) auto.push('contract');
  if ((mandateExpiry && mandateExpiry < now + 120 * DAY) || signals.includes('mandate_clock')) auto.push('mandate');
  if (isFreeAgent(p.currentClub?.clubName)) auto.push('free_agent');
  if (signals.includes('benched') || signals.includes('dropped_squad')) auto.push('low_minutes');
  if (signals.some((s) => s === 'hot_form' || s === 'output_surge' || s === 'breaking_in')) auto.push('in_form');
  if (signals.includes('value_jump') || (pct != null && pct >= 25)) auto.push('peak_value');
  if (reqIds.length > 0) auto.push('request_match');
  if (p.interestedInIsrael) auto.push('open_israel');

  let mandateRisk: MandateRisk = 'none';
  if (!p.haveMandate && !mandateExpiry) mandateRisk = 'missing';
  else if (mandateExpiry && win && mandateExpiry < win.end.getTime() + 30 * DAY) mandateRisk = 'ending';

  const suggested: PlayerFacts['suggestedClubs'] = [];
  const seen = new Set<string>();
  const push = (club: string, source: 'request' | 'offer', note?: string) => {
    const k = club.trim().toLowerCase();
    if (!k || seen.has(k)) return;
    seen.add(k);
    suggested.push({ club: club.trim(), source, note });
  };
  for (const o of (p.tmProfile ? intel.offersByProfile.get(p.tmProfile) : undefined) ?? []) push(o.clubName, 'offer', o.clubFeedback || undefined);
  for (const id of reqIds) {
    const r = intel.requestsById.get(id);
    if (r?.clubName) push(r.clubName, 'request');
  }
  return { months, auto, mandateExpiry, mandateRisk, suggestedClubs: suggested };
}

/** Default ask text from what the roster already records about the player. */
export function defaultAsk(p: FocusPlayer | undefined): string {
  if (!p) return '';
  return [p.transferFee, p.salaryRange].filter((x) => x && x.trim() && x.trim() !== '-').join(' · ');
}

// ── Deal progress (derived from target clubs) ─────────────────────────────

export interface DealProgress {
  /** 0 = prep (nothing sent), 1 pitched, 2 interested, 3 negotiating, 4 offer. */
  rank: number;
  allDeclined: boolean;
}

export function dealProgress(targets: FocusTarget[]): DealProgress {
  const live = targets.filter((t) => t.state !== 'declined');
  const rank = live.reduce((m, t) => Math.max(m, STATE_RANK[t.state]), 0);
  return { rank, allDeclined: targets.length > 0 && live.length === 0 };
}

// ── Attention ─────────────────────────────────────────────────────────────

export type AttentionFlag = 'late' | 'idle' | 'mandate' | 'declined' | 'nostep';

export function idleDays(entry: WindowFocusEntry, now = Date.now()): number {
  return Math.floor((now - entry.lastActivityAt) / DAY);
}

export function hasOpenStep(entry: WindowFocusEntry): boolean {
  return !!entry.nextStep.text && !entry.nextStep.done;
}

export function isStepLate(entry: WindowFocusEntry, now = new Date()): boolean {
  if (!hasOpenStep(entry) || !entry.nextStep.due) return false;
  return new Date(entry.nextStep.due + 'T23:59:59').getTime() < now.getTime();
}

export function attentionFlags(entry: WindowFocusEntry, risk: MandateRisk, now = new Date()): AttentionFlag[] {
  const f: AttentionFlag[] = [];
  if (isStepLate(entry, now)) f.push('late');
  if (idleDays(entry, now.getTime()) >= 14) f.push('idle');
  if (risk !== 'none') f.push('mandate');
  if (dealProgress(entry.targets).allDeclined) f.push('declined');
  if (entry.tier === 'A' && !hasOpenStep(entry)) f.push('nostep');
  return f;
}

/** Higher = needs attention sooner. Used for the default sort. */
export function attentionScore(entry: WindowFocusEntry, flags: AttentionFlag[], now = Date.now()): number {
  let s = 0;
  if (flags.includes('late')) s += 100;
  if (flags.includes('mandate')) s += 50;
  if (flags.includes('declined')) s += 40;
  if (flags.includes('nostep')) s += 30;
  s += Math.min(idleDays(entry, now), 30);
  if (entry.tier === 'A') s += 10;
  return s;
}

// ── Writes ────────────────────────────────────────────────────────────────

export interface Actor {
  id?: string;
  name: string;
}

function entryRef(windowId: string, playerId: string) {
  return doc(collection(db, WINDOW_FOCUS_COLLECTION), focusDocId(windowId, playerId));
}

export async function addFocusPlayer(params: {
  windowId: string;
  playerId: string;
  tier: FocusTier;
  reasons: ManualReason[];
  note: string;
  ask?: string;
  targets?: FocusTarget[];
  owner: Actor;
  actor: Actor;
}): Promise<void> {
  const { windowId, playerId, tier, reasons, note, ask, targets, owner, actor } = params;
  const now = Date.now();
  const entry: Omit<WindowFocusEntry, 'id'> = {
    windowId,
    playerId,
    tier,
    reasons,
    note,
    noteBy: actor.name,
    noteAt: now,
    targets: targets ?? [],
    ask: ask ?? '',
    nextStep: { text: '', due: '', ownerId: owner.id ?? '', ownerName: owner.name, done: false },
    ownerId: owner.id ?? '',
    ownerName: owner.name,
    lastActivityAt: now,
    timeline: [{ at: now, by: actor.name, text: `added:${tier}` }],
    createdAt: now,
    createdBy: actor.name,
    status: 'active',
  };
  await setDoc(entryRef(windowId, playerId), entry);
}

/**
 * Patch an entry and append a timeline line. Timeline codes are translated by the UI.
 * Never pass `undefined` values: Firestore rejects them.
 */
export async function patchFocus(
  entry: Pick<WindowFocusEntry, 'windowId' | 'playerId'>,
  patch: Partial<Omit<WindowFocusEntry, 'id' | 'timeline'>>,
  actor: Actor,
  timelineText?: string,
  touch = true,
): Promise<void> {
  const now = Date.now();
  const data: Record<string, unknown> = { ...patch };
  if (touch) data.lastActivityAt = now;
  if (timelineText) data.timeline = arrayUnion({ at: now, by: actor.name, text: timelineText });
  await updateDoc(entryRef(entry.windowId, entry.playerId), data);
}

/** Strip undefined so a target can be written to Firestore. */
export function cleanTarget(t: FocusTarget): FocusTarget {
  const out: FocusTarget = { club: t.club, state: t.state };
  if (t.note) out.note = t.note;
  if (t.updatedAt) out.updatedAt = t.updatedAt;
  return out;
}

/**
 * Close an entry with an outcome. For `next_window` the entry is carried over to the
 * following window (unless it already exists there). Returns true when carried.
 */
export async function closeFocus(
  entry: WindowFocusEntry,
  outcome: FocusOutcome,
  actor: Actor,
  nextWindowId?: string,
): Promise<boolean> {
  await patchFocus(entry, { status: 'closed', outcome, closedAt: Date.now() }, actor, `closed:${outcome}`);
  if (outcome !== 'next_window' || !nextWindowId) return false;
  const ref = entryRef(nextWindowId, entry.playerId);
  const existing = await getDoc(ref);
  if (existing.exists() && (existing.data() as { status?: string }).status === 'active') return false;
  const now = Date.now();
  const carried: Omit<WindowFocusEntry, 'id'> = {
    windowId: nextWindowId,
    playerId: entry.playerId,
    tier: entry.tier,
    reasons: entry.reasons,
    note: entry.note,
    noteBy: entry.noteBy ?? actor.name,
    noteAt: entry.noteAt ?? now,
    targets: entry.targets.filter((t) => t.state !== 'declined').map(cleanTarget),
    ask: entry.ask ?? '',
    nextStep: { text: '', due: '', ownerId: entry.ownerId ?? '', ownerName: entry.ownerName ?? actor.name, done: false },
    ownerId: entry.ownerId ?? '',
    ownerName: entry.ownerName ?? actor.name,
    lastActivityAt: now,
    timeline: [{ at: now, by: actor.name, text: 'carried' }],
    createdAt: now,
    createdBy: actor.name,
    status: 'active',
  };
  await setDoc(ref, carried);
  return true;
}

// ── Helpers ───────────────────────────────────────────────────────────────

/** The window that follows this one (used when a player is carried over). */
export function nextWindowId(win: Pick<TransferWindow, 'season' | 'year'>): string {
  return win.season === 'winter' ? `${win.year}-summer` : `${win.year + 1}-winter`;
}

interface OwnerAccount {
  id: string;
  name?: string;
  hebrewName?: string;
}

/** Who owns the work: the player's responsible agent when known, otherwise whoever adds him. */
export function resolveOwner(p: FocusPlayer | undefined, accounts: OwnerAccount[], actor: Actor): Actor {
  if (p?.agentInChargeId) {
    const a = accounts.find((x) => x.id === p.agentInChargeId);
    if (a) return { id: a.id, name: a.name || actor.name };
  }
  const nm = p?.agentInChargeName?.trim().toLowerCase();
  if (nm) {
    const a = accounts.find((x) => x.name?.trim().toLowerCase() === nm || x.hebrewName?.trim().toLowerCase() === nm);
    if (a) return { id: a.id, name: a.name || actor.name };
  }
  return actor;
}
