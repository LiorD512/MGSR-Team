'use client';

/**
 * Shared "Light Management Room" rail used by the men dashboard, players,
 * and player-profile screens. Keeps navigation consistent in one place.
 *
 * The Players entry is an expandable group revealing Roster + Shortlist.
 * Window Focus is a top-level entry below Press Room.
 */

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLanguage } from '@/contexts/LanguageContext';
import { usePlatform } from '@/contexts/PlatformContext';
import { TRANSFER_RADAR_ENABLED } from '@/lib/featureFlags';

export type BritRailActive =
  | 'dashboard'
  | 'players'
  | 'shortlist'
  | 'window-focus'
  | 'requests'
  | 'contacts'
  | 'transfer-radar'
  | 'transfer-radar-sources'
  | 'release'
  | 'club-change'
  | 'returnees'
  | 'contract-finisher'
  | 'tm-search'
  | 'fm-search'
  | 'war-room'
  | 'war-room-alpha'
  | 'war-room-agents'
  | 'war-room-ask'
  | 'war-room-successors';

interface BritRailProps {
  active: BritRailActive;
}

export default function BritRail({ active }: BritRailProps) {
  const { t } = useLanguage();
  const { platform } = usePlatform();
  const isYouth = platform === 'youth';
  const pathname = usePathname();
  const playersActive = active === 'players' || active === 'shortlist';
  const [playersOpen, setPlayersOpen] = useState(playersActive);

  const signalsActive =
    active === 'release' || active === 'club-change' || active === 'returnees' || active === 'contract-finisher';
  const [signalsOpen, setSignalsOpen] = useState(signalsActive);

  const warRoomActive =
    active === 'war-room' || active === 'war-room-alpha' || active === 'war-room-agents' || active === 'war-room-ask' || active === 'war-room-successors';
  const [warRoomOpen, setWarRoomOpen] = useState(warRoomActive);

  // Mobile nav drawer open/closed. Desktop ignores this (the rail is always
  // visible via CSS); on phones/tablets the nav is collapsed behind a toggle so
  // page content starts at the top instead of below a full-height menu.
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeMobile = () => setMobileOpen(false);

  const isRoster = pathname === '/players' || pathname.startsWith('/players/');
  const isShortlist = pathname === '/shortlist';
  const isWindowFocus = pathname === '/window-focus';
  const isRadar = pathname === '/transfer-radar' || pathname.startsWith('/transfer-radar/players');
  const isRelease = pathname === '/release-notifications';
  const isClubChange = pathname === '/club-change-notifications';
  const isReturnees = pathname === '/returnees';
  const isContractFinisher = pathname === '/contract-finisher';
  const isWarAlpha = pathname.startsWith('/war-room/alpha-board');
  // const isWarAgents = pathname === '/war-room/scout-agents'; // Scout Agents dropped for now
  const isWarAsk = pathname === '/war-room/ask';
  const isWarSucc = pathname === '/war-room/successors';

  return (
    <aside className="brit-rail" data-mobile-open={mobileOpen ? 'true' : 'false'}>
      {/* Mobile bar — logo + hamburger. Hidden on desktop via CSS. */}
      <div className="brit-rail-mobilebar">
        <Link className="brit-lockup" href="/dashboard" aria-label="BRIT Sport Group home" onClick={closeMobile}>
          <img src="/brit_circle_black_gold.svg" alt="BRIT Sport Group logo" />
          <div>
            <strong>BRIT SPORT GROUP</strong>
            <small>{t('room_lockup_sub')}</small>
          </div>
        </Link>
        <button
          type="button"
          className="brit-rail-burger"
          aria-expanded={mobileOpen}
          aria-label="Menu"
          onClick={() => setMobileOpen((v) => !v)}
        >
          <span />
          <span />
          <span />
        </button>
      </div>

      {/* Tap-away scrim behind the open mobile drawer */}
      <div className="brit-rail-scrim" onClick={closeMobile} aria-hidden />

      <Link className="brit-lockup brit-lockup-desktop" href="/dashboard" aria-label="BRIT Sport Group home">
        <img src="/brit_circle_black_gold.svg" alt="BRIT Sport Group logo" />
        <div>
          <strong>BRIT SPORT GROUP</strong>
          <small>{t('room_lockup_sub')}</small>
        </div>
      </Link>

      <nav className="brit-nav" aria-label="Navigation" onClick={closeMobile}>
        <Link href="/dashboard" className={active === 'dashboard' ? 'active' : ''}>
          <span>{t('nav_dashboard')}</span>
        </Link>

        {/* Players group — expandable */}
        <button
          type="button"
          className={`brit-nav-group${playersActive ? ' active' : ''}`}
          aria-expanded={playersOpen}
          onClick={(e) => { e.stopPropagation(); setPlayersOpen((v) => !v); }}
        >
          <span>{isYouth ? t('nav_players_youth') : t('nav_players')}</span>
          <em>{playersOpen ? '−' : '+'}</em>
        </button>
        {playersOpen && (
          <div className="brit-nav-sub">
            <Link href="/players" className={active === 'players' || isRoster ? 'active' : ''}>
              <span>{t('nav_roster')}</span>
            </Link>
            <Link href="/shortlist" className={active === 'shortlist' || isShortlist ? 'active' : ''}>
              <span>{t('nav_shortlist')}</span>
            </Link>
          </div>
        )}

        {/* Club requests — not used on the youth platform */}
        {!isYouth && (
          <Link href="/requests" className={active === 'requests' ? 'active' : ''}>
            <span>{t('nav_requests')}</span>
          </Link>
        )}
        <Link href="/contacts" className={active === 'contacts' ? 'active' : ''}>
          <span>{t('nav_contacts')}</span>
        </Link>

        {/* Signals group — expandable (men-only; youth has no market signals) */}
        {!isYouth && (
          <>
            <button
              type="button"
              className={`brit-nav-group${signalsActive ? ' active' : ''}`}
              aria-expanded={signalsOpen}
              onClick={(e) => { e.stopPropagation(); setSignalsOpen((v) => !v); }}
            >
              <span>{t('nav_signals')}</span>
              <em>{signalsOpen ? '−' : '+'}</em>
            </button>
            {signalsOpen && (
              <div className="brit-nav-sub">
                <Link href="/release-notifications" className={active === 'release' || isRelease ? 'active' : ''}>
                  <span>{t('nav_release_notifications')}</span>
                </Link>
                <Link href="/club-change-notifications" className={active === 'club-change' || isClubChange ? 'active' : ''}>
                  <span>{t('nav_club_change_notifications')}</span>
                </Link>
                <Link href="/returnees" className={active === 'returnees' || isReturnees ? 'active' : ''}>
                  <span>{t('nav_returnee')}</span>
                </Link>
                <Link href="/contract-finisher" className={active === 'contract-finisher' || isContractFinisher ? 'active' : ''}>
                  <span>{t('nav_contract_finisher')}</span>
                </Link>
              </div>
            )}
          </>
        )}

        {/* Transfermarkt direct search — men platform only */}
        {platform === 'men' && (
          <Link href="/tm-search" className={active === 'tm-search' || pathname === '/tm-search' ? 'active' : ''}>
            <span>{t('nav_tm_search')}</span>
          </Link>
        )}

        {/* FM Easy Search — men platform only */}
        {platform === 'men' && (
          <Link href="/fm-easy-search" className={active === 'fm-search' || pathname === '/fm-easy-search' ? 'active' : ''}>
            <span>{t('nav_fm_easy_search')}</span>
          </Link>
        )}

        {/* War Room group — expandable (men-only) */}
        {!isYouth && (
          <>
            <button
              type="button"
              className={`brit-nav-group${warRoomActive ? ' active' : ''}`}
              aria-expanded={warRoomOpen}
              onClick={(e) => { e.stopPropagation(); setWarRoomOpen((v) => !v); }}
            >
              <span>{t('nav_war_room')}</span>
              <em>{warRoomOpen ? '−' : '+'}</em>
            </button>
            {warRoomOpen && (
              <div className="brit-nav-sub">
                <Link href="/war-room/alpha-board" className={active === 'war-room-alpha' || active === 'war-room' || isWarAlpha ? 'active' : ''}>
                  <span>{t('nav_war_room_alpha')}</span>
                </Link>
                {/* Scout Agents screen dropped for now — hidden from nav until re-enabled.
                <Link href="/war-room/scout-agents" className={active === 'war-room-agents' || isWarAgents ? 'active' : ''}>
                  <span>{t('nav_war_room_agents')}</span>
                </Link>
                */}
                <Link href="/war-room/ask" className={active === 'war-room-ask' || isWarAsk ? 'active' : ''}>
                  <span>{t('nav_war_room_ask')}</span>
                </Link>
                <Link href="/war-room/successors" className={active === 'war-room-successors' || isWarSucc ? 'active' : ''}>
                  <span>{t('nav_war_room_successors')}</span>
                </Link>
              </div>
            )}
          </>
        )}

        {/* Press Room (formerly Transfer Radar) — its own top-level entry below War Room (men-only) */}
        {!isYouth && TRANSFER_RADAR_ENABLED && (
          <Link href="/transfer-radar" className={active === 'transfer-radar' || active === 'transfer-radar-sources' || isRadar ? 'active' : ''}>
            <span>{t('nav_transfer_radar')}</span>
          </Link>
        )}

        {/* Window Focus — players we push hard this transfer window (men-only), below Press Room */}
        {!isYouth && (
          <Link href="/window-focus" className={active === 'window-focus' || isWindowFocus ? 'active' : ''}>
            <span>{t('nav_window_focus')}</span>
          </Link>
        )}
      </nav>
    </aside>
  );
}
