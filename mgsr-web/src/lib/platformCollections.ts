/**
 * Platform-specific Firestore collection names.
 * MGSR Team (men) and MGSR Women use separate collections — no shared data.
 */

import type { Platform } from '@/contexts/PlatformContext';

export const CLUB_REQUESTS_COLLECTIONS: Record<Platform, string> = {
  men: 'ClubRequests',
  women: 'ClubRequestsWomen',
};

export const SHORTLISTS_COLLECTIONS: Record<Platform, string> = {
  men: 'Shortlists',
  women: 'ShortlistsWomen',
};

export const CONTACTS_COLLECTIONS: Record<Platform, string> = {
  men: 'Contacts',
  women: 'ContactsWomen',
};

export const PLAYERS_COLLECTIONS: Record<Platform, string> = {
  men: 'Players',
  women: 'PlayersWomen',
};

export const AGENT_TASKS_COLLECTIONS: Record<Platform, string> = {
  men: 'AgentTasks',
  women: 'AgentTasksWomen',
};

export const FEED_EVENTS_COLLECTIONS: Record<Platform, string> = {
  men: 'FeedEvents',
  women: 'FeedEventsWomen',
};

export const PORTFOLIO_COLLECTIONS: Record<Platform, string> = {
  men: 'Portfolio',
  women: 'PortfolioWomen',
};

export const PLAYER_DOCUMENTS_COLLECTIONS: Record<Platform, string> = {
  men: 'PlayerDocuments',
  women: 'PlayerDocumentsWomen',
};

export const REQUEST_MATCH_RESULTS_COLLECTIONS: Record<Platform, string> = {
  men: 'RequestMatchResults',
  women: 'RequestMatchResultsWomen',
};

export const PLAYER_MATCH_RESULTS_COLLECTIONS: Record<Platform, string> = {
  men: 'PlayerMatchResults',
  women: 'PlayerMatchResultsWomen',
};
