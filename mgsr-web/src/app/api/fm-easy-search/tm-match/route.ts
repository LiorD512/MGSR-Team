/**
 * GET /api/fm-easy-search/tm-match?id=&name=&age=&club=
 * Finds the Transfermarkt profile of an FM player by name + age + club (TM quick search).
 * Results (including "not found") are cached in ScrapingCache for 30 days: one FM player costs
 * at most 2 TM page fetches, once.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/fmEasyAuth';
import { handleSearch } from '@/lib/transfermarkt';
import { pickTmMatch, type TmCandidate } from '@/lib/fmEasySearch';
import { getCached, setCache } from '@/lib/scrapingCache';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface TmQuickHit extends TmCandidate {
  playerImage?: string;
  playerValue?: string;
  nationality?: string;
  nationalityFlag?: string;
  currentClubLogo?: string;
}

async function quickSearch(q: string): Promise<TmQuickHit[]> {
  const res = await handleSearch(q);
  return (res.players ?? []) as unknown as TmQuickHit[];
}

export async function GET(request: NextRequest) {
  const denied = await requireUser(request);
  if (denied) return denied;

  const sp = request.nextUrl.searchParams;
  const name = (sp.get('name') || '').trim().slice(0, 80);
  const age = parseInt(sp.get('age') || '', 10);
  const club = (sp.get('club') || '').trim().slice(0, 80);
  const id = (sp.get('id') || '').toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 100);
  if (name.length < 2 || !Number.isFinite(age)) {
    return NextResponse.json({ error: 'name and age are required' }, { status: 400 });
  }

  const cacheKey = id ? `fmtm_${id}` : null;
  if (cacheKey) {
    const cached = await getCached<{ match: unknown }>(cacheKey, TTL_MS);
    if (cached) return NextResponse.json({ ...cached, cached: true });
  }

  try {
    let candidates = await quickSearch(name);
    let best = pickTmMatch({ name, age, club }, candidates);
    // Long / compound FM names often miss on TM: retry with first + last word only.
    const words = name.split(/\s+/);
    if (!best && words.length > 2) {
      candidates = await quickSearch(`${words[0]} ${words[words.length - 1]}`);
      best = pickTmMatch({ name, age, club }, candidates);
    }
    const payload = {
      match: best
        ? { ...best.candidate, confidence: best.confidence, score: best.score }
        : null,
    };
    if (cacheKey) await setCache(cacheKey, payload);
    return NextResponse.json(payload);
  } catch (err) {
    // Transfermarkt blocked / timed out: do not cache, let the user retry.
    console.error('[fm-easy-search] tm-match failed:', err);
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Transfermarkt lookup failed' }, { status: 502 });
  }
}
