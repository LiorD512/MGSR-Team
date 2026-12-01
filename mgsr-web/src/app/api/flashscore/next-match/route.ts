import { NextRequest, NextResponse } from 'next/server';
import { handleFlashscoreNextMatch, type FlashscoreNextMatch } from '@/lib/flashscore';
import { handleNextMatch, type NextMatch } from '@/lib/transfermarkt';

export const dynamic = 'force-dynamic';

/** Transfermarkt prints kickoff times in German time; the dashboard reads Israeli time. */
const TRANSFERMARKT_TIME_ZONE = 'Europe/Berlin';
const MATCH_TIME_ZONE = 'Asia/Jerusalem';

type DashboardMatch = Omit<FlashscoreNextMatch, 'time' | 'homeAway' | 'teamUrl'> & {
  time: string | null;
  homeAway: 'home' | 'away' | null;
  teamUrl?: string;
};

/** Minutes `timeZone` runs ahead of UTC at the given instant. */
function zoneOffsetMinutes(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(utcMs));
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wallAsUtc = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour') % 24, part('minute'));
  return (wallAsUtc - utcMs) / 60_000;
}

/** "Wed 02/12/2026" + "12:30 PM" (Berlin) → { date: "02/12/2026", time: "13:30" } (Jerusalem). */
function toMatchZone(dateLabel: string, timeLabel: string | null): { date: string; time: string | null } | null {
  const dm = dateLabel.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!dm) return null;
  const [day, month, year] = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
  const pad = (n: number) => String(n).padStart(2, '0');

  const tm = timeLabel?.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
  if (!tm) return { date: `${pad(day)}/${pad(month)}/${year}`, time: null };

  let hours = Number(tm[1]) % 24;
  const meridiem = tm[3]?.toUpperCase();
  if (meridiem === 'PM' && hours < 12) hours += 12;
  if (meridiem === 'AM' && hours === 12) hours = 0;

  const wallAsUtc = Date.UTC(year, month - 1, day, hours, Number(tm[2]));
  const instant = wallAsUtc - zoneOffsetMinutes(wallAsUtc, TRANSFERMARKT_TIME_ZONE) * 60_000;
  const date = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: MATCH_TIME_ZONE,
  }).format(instant);
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: MATCH_TIME_ZONE,
  }).format(instant);
  return { date, time };
}

function fromTransfermarkt(match: NextMatch): DashboardMatch | null {
  const when = toMatchZone(match.date, match.time);
  if (!when) return null;
  return {
    date: when.date,
    time: when.time,
    opponent: match.opponent,
    opponentLogo: null,
    venue: match.venue,
    homeAway: match.homeAway,
    competition: match.competition,
    round: null,
    sourceUrl: match.sourceUrl,
  };
}

export async function GET(request: NextRequest) {
  const url = request.nextUrl.searchParams.get('url') || '';
  const clubName = request.nextUrl.searchParams.get('club') || undefined;
  const clubCountry = request.nextUrl.searchParams.get('country') || undefined;
  const hasTmUrl = /^https?:\/\/([\w-]+\.)*transfermarkt\.com\//i.test(url);
  if (!hasTmUrl && !clubName?.trim()) {
    return NextResponse.json({ error: 'A Transfermarkt player URL or club name is required' }, { status: 400 });
  }

  // Flashscore first: it has exact kickoff, round, venue and crests.
  let flashscoreError: unknown = null;
  try {
    const { match } = await handleFlashscoreNextMatch(hasTmUrl ? url : undefined, {
      name: clubName,
      country: clubCountry,
    });
    if (match) {
      return NextResponse.json(
        { match, source: 'flashscore' },
        { headers: { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=600' } }
      );
    }
  } catch (err) {
    flashscoreError = err;
    console.error('Flashscore next match error:', err);
  }

  // Transfermarkt fallback: the club's own schedule, keyed by the player's live club.
  let transfermarktError: unknown = null;
  if (hasTmUrl) {
    try {
      const { match } = await handleNextMatch(url);
      const converted = match ? fromTransfermarkt(match) : null;
      if (converted) {
        return NextResponse.json(
          { match: converted, source: 'transfermarkt' },
          { headers: { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=600' } }
        );
      }
    } catch (err) {
      transfermarktError = err;
      console.error('Transfermarkt next match fallback error:', err);
    }
  }

  // Both sources answered "nothing scheduled" → a real empty result.
  // Any source failing → an error, so the client retries rather than hiding the player.
  const failure = flashscoreError ?? transfermarktError;
  if (failure) {
    return NextResponse.json(
      { error: failure instanceof Error ? failure.message : 'Could not load next match' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  return NextResponse.json({ match: null }, { headers: { 'Cache-Control': 'no-store' } });
}
