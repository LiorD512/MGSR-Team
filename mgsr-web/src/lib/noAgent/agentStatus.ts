/**
 * Reads the "Player agent" row of a Transfermarkt profile and classifies it.
 *
 * Verified on real profiles (2026):
 *  - real agent:   <a href="/.../beraterfirma/berater/15206">Orizon Sports</a>
 *  - family:       <span>Relatives</span>            (plain text, no link)
 *  - declared:     <span>no agent</span>             (plain text, no link)
 *  - nobody:       the whole row is missing while the rest of the info table is rendered
 *
 * A partial / blocked page also lacks the row, so "no row" only counts as `blank` when the
 * info table clearly rendered (same signal as `agentInfoReliable` in transfermarkt.ts).
 */
import * as cheerio from 'cheerio';
import type { AgentStatus } from './types';

export interface AgentRead {
  status: AgentStatus;
  /** Visible text of the agent row ('' when the row is missing). */
  raw: string;
  /** Absolute agency URL when the row links to one. */
  agencyUrl: string | null;
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** "-", "unknown", "n/a" and similar fillers mean the same as an empty row. */
const BLANK = /^(|-+|unknown|n a|na|none|tbd|\?+)$/;

/** TM prints this when the player declares no agent (en, de, fr, es, it, pt, tr). */
const NO_AGENT =
  /^(no (player )?(agent|agents|agency|representation|representative|adviser|advisor)|without (an )?(agent|agency|representation)|player has no agent|ohne (spielerberater|berater|agent|vertretung)|kein (berater|agent)|sans (agent|representant)|pas d agent|sin (agente|representante)|sem (agente|empresario|representante)|senza (agente|procuratore|rappresentante)|menajeri yok|temsilci yok)/;

/** TM prints this when relatives represent the player. */
const FAMILY =
  /^(relatives?|family|family members?|parents?|father|mother|familie|angehorige\w*|verwandte\w*|famille|proches|familiares|familia|famiglia|parenti|parentes|akraba\w*|aile)/;

/** Classifies the visible text of the agent row. Pass `hasAgencyLink` when it links to /berater/. */
export function classifyAgentText(rawText: string, hasAgencyLink = false): AgentStatus {
  const t = fold(rawText);
  // A real agency page link always wins: "Family Sports Agency" is an agency, not relatives.
  if (hasAgencyLink) return 'has_agent';
  if (BLANK.test(t)) return 'blank';
  if (NO_AGENT.test(t)) return 'no_agent';
  if (FAMILY.test(t)) return 'family';
  // Free text without a link that we do not recognise: someone is named, so do not offer the player.
  return 'has_agent';
}

/** The labels TM prints in the info table. Seeing several proves the table rendered. */
const INFO_TABLE_SIGNALS = ['date of birth', 'place of birth', 'height', 'citizenship', 'position', 'foot', 'current club', 'contract expires', 'full name'];

export function isInfoTableRendered(labels: string[]): boolean {
  const lower = labels.map((l) => l.toLowerCase());
  return INFO_TABLE_SIGNALS.filter((s) => lower.some((l) => l.includes(s))).length >= 3;
}

export function readAgentFromHtml(html: string): AgentRead {
  const $ = cheerio.load(html);
  const labels: string[] = [];
  let row: { raw: string; href: string } | null = null;

  $('span.info-table__content--regular').each((_: number, el: cheerio.Element) => {
    const label = $(el).text().trim();
    labels.push(label);
    // The info-table row only. The "Player agents" recommendation widget is not one of these spans.
    if (!row && /^player agent\b/i.test(label)) {
      const value = $(el).next('.info-table__content--bold');
      const link = value.find('a[href*="/berater"]').first();
      const text = (link.attr('title') || link.text() || value.text()).replace(/\s+/g, ' ').trim();
      row = { raw: text, href: link.attr('href') || '' };
    }
  });

  if (row) {
    const { raw, href } = row as { raw: string; href: string };
    const status = classifyAgentText(raw, !!href);
    const agencyUrl = href ? (href.startsWith('http') ? href : `https://www.transfermarkt.com${href}`) : null;
    return { status, raw, agencyUrl };
  }
  // No row: nobody registered when the table is there, otherwise we simply do not know.
  return { status: isInfoTableRendered(labels) ? 'blank' : 'unknown', raw: '', agencyUrl: null };
}

export interface ProfileFacts {
  club: string | null;
  clubUrl: string | null;
  clubLogo: string | null;
  contractExpires: string | null;
  isFreeAgent: boolean;
  foot: 'left' | 'right' | 'both' | null;
  height: string | null;
}

/** Current club + contract end from the profile, so a re-check also refreshes a stale card. */
export function readProfileFacts(html: string): ProfileFacts {
  const $ = cheerio.load(html);
  let club: string | null = null;
  let clubUrl: string | null = null;
  let contractExpires: string | null = null;
  let foot: ProfileFacts['foot'] = null;
  let height: string | null = null;
  $('span.info-table__content--regular').each((_: number, el: cheerio.Element) => {
    const label = $(el).text().trim().toLowerCase();
    const value = $(el).next('.info-table__content--bold');
    if (label.startsWith('current club')) {
      const a = value.find('a[href*="/verein/"]').last();
      club = (a.attr('title') || a.text() || value.text()).replace(/\s+/g, ' ').trim() || null;
      const href = a.attr('href');
      clubUrl = href ? (href.startsWith('http') ? href : `https://www.transfermarkt.com${href}`) : null;
    } else if (label.startsWith('contract expires')) {
      const v = value.text().replace(/\s+/g, ' ').trim();
      contractExpires = v && v !== '-' ? v : null;
    } else if (label.startsWith('foot')) {
      const v = value.text().trim().toLowerCase();
      foot = v.startsWith('left') ? 'left' : v.startsWith('right') ? 'right' : v.startsWith('both') ? 'both' : null;
    } else if (label.startsWith('height')) {
      const v = value.text().replace(/\s+/g, ' ').trim();
      height = /\d/.test(v) ? v : null;
    }
  });
  const logoSrc = $('.data-header__club img').first().attr('src') || '';
  const isFreeAgent = !club || /without club|vereinslos|career break|retired/i.test(club);
  return {
    club: isFreeAgent ? null : club,
    clubUrl: isFreeAgent ? null : clubUrl,
    clubLogo: isFreeAgent || !logoSrc ? null : logoSrc.startsWith('//') ? `https:${logoSrc}` : logoSrc,
    contractExpires: isFreeAgent ? null : contractExpires,
    isFreeAgent,
    foot,
    height,
  };
}
