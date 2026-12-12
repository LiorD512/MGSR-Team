/**
 * Style categories for the MATCHDAY picker. UI grouping only: every style still
 * lives in MATCHDAY_DESIGNS (v2/types.ts); a style missing from here falls into
 * the last category so a newly added design is never hidden.
 */
import type { MatchdayDesignId } from './v2/types';

export interface MatchdayCategory {
  id: string;
  /** Translation keys. */
  nameKey: string;
  noteKey: string;
  designs: MatchdayDesignId[];
}

export const MATCHDAY_CATEGORIES: MatchdayCategory[] = [
  { id: 'cinematic', nameKey: 'matchday_cat_cinematic', noteKey: 'matchday_cat_cinematic_note', designs: ['inferno', 'frost', 'prestige', 'electric'] },
  { id: 'bold', nameKey: 'matchday_cat_bold', noteKey: 'matchday_cat_bold_note', designs: ['gianttype', 'clubcolors', 'cinema', 'riso', 'faceoff'] },
  { id: 'editorial', nameKey: 'matchday_cat_editorial', noteKey: 'matchday_cat_editorial_note', designs: ['broadsheet', 'magazine', 'ticket'] },
  { id: 'urban', nameKey: 'matchday_cat_urban', noteKey: 'matchday_cat_urban_note', designs: ['street', 'neon', 'sticker', 'ledboard'] },
  { id: 'clean', nameKey: 'matchday_cat_clean', noteKey: 'matchday_cat_clean_note', designs: ['glass', 'halo', 'blueprint'] },
  { id: 'collectible', nameKey: 'matchday_cat_collectible', noteKey: 'matchday_cat_collectible_note', designs: ['card', 'retro'] },
];

export function categoryOf(id: MatchdayDesignId): string {
  return MATCHDAY_CATEGORIES.find((c) => c.designs.includes(id))?.id ?? MATCHDAY_CATEGORIES[MATCHDAY_CATEGORIES.length - 1].id;
}
