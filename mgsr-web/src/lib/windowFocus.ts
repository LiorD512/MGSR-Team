/**
 * Window Focus (men web): the few roster players we commit to pushing hard in a
 * given transfer window. One Firestore doc per (window, player):
 *   WindowFocus/{windowId}_{playerId}
 * Men platform only, so there is no per-platform collection map.
 */

import { collection, doc, setDoc, updateDoc, arrayUnion } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { monthsUntilContractExpiry } from '@/lib/shortlistIntelligence';

export const WINDOW_FOCUS_COLLECTION = 'WindowFocus';

/** Total focus slots per window, and max players in Tier A. Tune here. */
export const MAX_FOCUS_SLOTS = 10;
export const MAX_TIER_A = 4;

export type FocusTier = 'A' | 'B' | 'C';
export const FOCUS_TIERS: FocusTier[] = ['A', 'B', 'C'];

export type FocusStage = 0 | 1 | 2 | 3 | 4;
/** Labels are translation keys: wf_stage_0 ... wf_stage_4 */
export const FOCUS_STAGES: FocusStage[] = [0, 1, 2, 3, 4];

export type FocusReason =
  | 'contract'
  | 'mandate'
  | 'wants_move'
  | 'peak_value'
  | 'club_interest'
  | 'low_minutes'
  | 'request_match'
  | 'open_israel';
/** Labels are translation keys: wf_reason_<key> */
export const FOCUS_REASONS: FocusReason[] = [
  'contract', 'mandate', 'wants_move', 'peak_value', 'club_interest', 'low_minutes', 'request_match', 'open_israel',
];

export type ClubHeat = 'hot' | 'warm' | 'cold';
export const CLUB_HEATS: ClubHeat[] = ['hot', 'warm', 'cold'];

export type FocusOutcome = 'signed' | 'player_declined' | 'club_declined' | 'next_window' | 'dropped';
export const FOCUS_OUTCOMES: FocusOutcome[] = ['signed', 'player_declined', 'club_declined', 'next_window', 'dropped'];

export interface FocusTarget {
  club: string;
  heat: ClubHeat;
  status?: string;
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
  text: string;
}

export interface WindowFocusEntry {
  id: string;
  windowId: string;
  playerId: string;
  tier: FocusTier;
  stage: FocusStage;
  reasons: FocusReason[];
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
  return Math.ceil((to.getTime() - from.getTime()) / 86400000);
}

export function focusDocId(windowId: string, playerId: string): string {
  return `${windowId}_${playerId}`;
}

// ── Readiness score (0–100) ───────────────────────────────────────────────

export interface ReadinessInput {
  entry: WindowFocusEntry;
  contractMonths: number | null;
  haveMandate: boolean;
  now?: number;
}

/**
 * How ready is this player to be moved this window. Simple and explainable:
 *  contract (max 30) + mandate (20) + club interest (20) + stage (20) + freshness (10).
 */
export function computeReadiness({ entry, contractMonths, haveMandate, now = Date.now() }: ReadinessInput): number {
  let s = 0;
  if (contractMonths != null) s += contractMonths <= 6 ? 30 : contractMonths <= 12 ? 22 : contractMonths <= 24 ? 12 : 5;
  if (haveMandate) s += 20;
  const hot = entry.targets.filter((t) => t.heat === 'hot').length;
  const warm = entry.targets.filter((t) => t.heat === 'warm').length;
  s += Math.min(20, hot * 10 + warm * 5);
  s += entry.stage * 5;
  const idleDays = (now - entry.lastActivityAt) / 86400000;
  s += idleDays < 7 ? 10 : idleDays < 14 ? 5 : 0;
  return Math.max(0, Math.min(100, Math.round(s)));
}

export function contractMonthsOf(contractExpired: string | undefined): number | null {
  if (!contractExpired || contractExpired === '-') return null;
  return monthsUntilContractExpiry(contractExpired);
}

export function idleDays(entry: WindowFocusEntry, now = Date.now()): number {
  return Math.floor((now - entry.lastActivityAt) / 86400000);
}

export function isStepLate(entry: WindowFocusEntry, now = new Date()): boolean {
  if (entry.nextStep.done || !entry.nextStep.due) return false;
  const due = new Date(entry.nextStep.due + 'T23:59:59');
  return due.getTime() < now.getTime();
}

export function needsAttention(entry: WindowFocusEntry): boolean {
  if (entry.nextStep.done && !entry.nextStep.text) return false;
  return isStepLate(entry) || idleDays(entry) >= 14;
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
  reasons: FocusReason[];
  note: string;
  actor: Actor;
}): Promise<void> {
  const { windowId, playerId, tier, reasons, note, actor } = params;
  const now = Date.now();
  const entry: Omit<WindowFocusEntry, 'id'> = {
    windowId,
    playerId,
    tier,
    stage: 0,
    reasons,
    note,
    noteBy: actor.name,
    noteAt: now,
    targets: [],
    ask: '',
    nextStep: { text: '', due: '', ownerId: actor.id ?? '', ownerName: actor.name, done: false },
    ownerId: actor.id ?? '',
    ownerName: actor.name,
    lastActivityAt: now,
    timeline: [{ at: now, by: actor.name, text: `added:${tier}` }],
    createdAt: now,
    createdBy: actor.name,
    status: 'active',
  };
  await setDoc(entryRef(windowId, playerId), entry);
}

/**
 * Patch an entry and append a timeline line. `timelineText` uses short codes the UI
 * translates (see timelineLabel in MenWindowFocus): `tier:B`, `stage:2`, `note`, `step:done`, ...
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

export async function closeFocus(
  entry: Pick<WindowFocusEntry, 'windowId' | 'playerId'>,
  outcome: FocusOutcome,
  actor: Actor,
): Promise<void> {
  await patchFocus(entry, { status: 'closed', outcome, closedAt: Date.now() }, actor, `closed:${outcome}`);
}
