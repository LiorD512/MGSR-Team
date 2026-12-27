import type { MatchPlayer } from '../matching/engine';
import type { NoAgentPlayer } from './types';

/**
 * Shapes a No-Agent player for the request-matching engine (the same one the Requests board uses).
 * Unknown data (salary, transfer fee, recent games) is left out: the engine scores unknown as neutral
 * and never gates on it.
 */
export function toMatchPlayer(p: NoAgentPlayer): MatchPlayer {
  return {
    id: p.tmId,
    fullName: p.name,
    positions: [p.position ?? null, ...(p.otherPositions ?? [])].filter(Boolean),
    age: p.age ?? undefined,
    foot: p.foot,
    marketValue: p.marketValue,
    nationality: p.nationality,
    nationalities: p.nationalities,
    contractExpired: p.contractExpires,
    currentClub: { clubName: p.club ?? 'Without club', clubTmProfile: p.clubUrl ?? undefined },
    tmProfile: p.tmUrl,
    height: p.height,
  };
}
