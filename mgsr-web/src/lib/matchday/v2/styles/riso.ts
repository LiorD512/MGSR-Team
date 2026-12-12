/**
 * RISO POP — two-ink risograph print.
 *
 * Cream paper, two spot inks that multiply where they overlap, the player as a
 * halftone photograph in ink B over a deliberately mis-registered ink A screen,
 * a big flat circle, stacked MATCH/DAY with an offset second ink, and a solid
 * ink-B info band. Everything is the real cutout; nothing is generated.
 *
 * Variants: 0 Pink & Blue · 1 Orange & Teal · 2 Yellow & Violet
 */
import sharp from 'sharp';
import { type RenderV2Input, V2_W, V2_H, onCanvas, bottomFade, textLayer, text, emptySheet } from '../render';
import { hasSecond, secondSheet } from '../kit/second';
import { abs, root, sheet } from '../kit/compose';
import { paper, halftone, grain } from '../kit/texture';
import { squareBadge } from '../kit/badges';
import { fitFontSize, fitText, splitName, compLineFit } from '../kit/fit';
import { posterDate, countdownLabel } from '../kit/dates';
import { fitCutout, seat, silhouette } from '../kit/place';
import type { BrandOptions } from '../kit/brand';

export const RISO_BRAND: BrandOptions = { corner: 'top-right', size: 76, margin: 40 };

const INKS = [
  { a: '#ff5fb0', b: '#1b4fb5', paper: '#f4eddc' },
  { a: '#ff8a3d', b: '#0b7a80', paper: '#f3ecd8' },
  { a: '#ffd21f', b: '#4c2fc4', paper: '#f6f0e0' },
];

export async function renderRiso(i: RenderV2Input): Promise<Buffer> {
  const f = i.facts;
  const P = INKS[(i.variant ?? 0) % INKS.length];
  const seed = i.seed ?? 1;
  const two = hasSecond(i);
  const { given, surname } = splitName(i.playerName);
  const SUR = surname.toUpperCase();
  const pd = posterDate(f.date);
  const countdown = countdownLabel(f.date);
  const time = f.time ?? 'TBC';
  const dateShort = pd ? pd.short : f.date;
  const BAND = 1536;
  const cx = two ? 660 : 590;

  const base = await paper(seed, P.paper);

  // Ink A plate: a big flat circle + a dot field top-right.
  const plateA = sheet(
    `<circle cx="${cx}" cy="1010" r="470" fill="${P.a}"/><rect x="690" y="70" width="350" height="400" fill="url(#d)"/>` +
      `<rect y="${BAND - 14}" width="${V2_W}" height="14" fill="${P.a}"/>`,
    `<pattern id="d" width="30" height="30" patternUnits="userSpaceOnUse"><circle cx="15" cy="15" r="6" fill="${P.a}"/></pattern>`
  );

  // The hero: paper-coloured knock-out, ink-B halftone, ink-A halftone offset.
  let knock = await emptySheet();
  let inkB = await emptySheet();
  let inkA = await emptySheet();
  if (i.layers.cutAction) {
    const fit = await fitCutout(i.layers.cutAction, 1200, two ? 540 : 780);
    const { left, top } = seat(fit, cx, 360, 1200);
    const fade = fit.cropped ? 62 : 94;
    const k = await silhouette(fit.img, P.paper);
    const hb = await halftone(fit.img, { cell: 5, angle: 45, ink: P.b, contrast: 1.25, gamma: 0.6 });
    const ha = await halftone(fit.img, { cell: 5, angle: 15, ink: P.a, contrast: 1.0, gamma: 0.85 });
    knock = await onCanvas(await bottomFade(k, fade), fit.w, fit.h, left, top);
    inkB = await onCanvas(await bottomFade(hb, fade), fit.w, fit.h, left, top);
    inkA = await onCanvas(await bottomFade(ha, fade), fit.w, fit.h, left + 12, top + 9);
  }
  // Second real photo: an ink-A halftone print on the left.
  const second = await secondSheet(i, { height: 960, cx: 215, top: 580, flip: true, opacity: 1, fadeStart: 88, maxW: 400, treatment: { kind: 'halftone', ink: P.a, cell: 6 } });

  const titleNode = (color: string, dx: number, dy: number) =>
    root([
      text(abs(52 + dy, 40 + dx, { fontFamily: 'Anton', fontSize: '270px', lineHeight: 0.92, color, letterSpacing: '2px' }), 'MATCH'),
      text(abs(300 + dy, 40 + dx, { fontFamily: 'Anton', fontSize: '270px', lineHeight: 0.92, color, letterSpacing: '2px' }), 'DAY'),
    ]);
  const titleA = await textLayer(titleNode(P.a, 9, 9));
  const titleB = await textLayer(titleNode(P.b, 0, 0));

  // Info band (solid ink B, paper-coloured type).
  const band = sheet(`<rect y="${BAND}" width="${V2_W}" height="${V2_H - BAND}" fill="${P.b}"/>`);
  const kick = compLineFit(f, 590, 'Bebas', 32, 16, 7);
  const surFit = fitFontSize(SUR, 600, 'Anton', 128, 70, 2);
  const teams = `${f.homeTeam.toUpperCase()}  VS  ${f.awayTeam.toUpperCase()}`;
  const tFit = fitText(teams, 620, 'Bebas', 44, 22, 3);
  const info = await textLayer(
    root([
      text(abs(BAND + 26, 52, { fontFamily: 'Bebas', fontSize: `${kick.size}px`, letterSpacing: '7px', color: P.paper, opacity: 0.85 }), kick.text),
      ...(given || i.squadNumber ? [text(abs(BAND + 66, 54, { fontFamily: 'Bebas', fontSize: '44px', letterSpacing: '12px', color: P.a }), `${given.toUpperCase()}${i.squadNumber ? `${given ? '   ' : ''}#${i.squadNumber}` : ''}`)] : []),
      text(abs(BAND + 108, 48, { fontFamily: 'Anton', fontSize: `${surFit}px`, lineHeight: 1, letterSpacing: '2px', color: P.paper }), SUR),
      text(abs(BAND + 28, 660, { fontFamily: 'Anton', fontSize: `${fitFontSize(dateShort, 360, 'Anton', 84, 40, 2)}px`, lineHeight: 1, letterSpacing: '2px', width: '372px', justifyContent: 'flex-end', color: P.paper }), dateShort),
      text(abs(BAND + 112, 640, { fontFamily: 'Anton', fontSize: '150px', lineHeight: 1, letterSpacing: '1px', width: '392px', justifyContent: 'flex-end', color: P.a }), time),
      ...(countdown ? [text(abs(BAND + 270, 660, { fontFamily: 'Bebas', fontSize: '34px', letterSpacing: '5px', width: '372px', justifyContent: 'flex-end', color: P.paper }), countdown)] : []),
      text(abs(1796, 300, { fontFamily: 'Bebas', fontSize: `${tFit.size}px`, letterSpacing: '3px', color: P.paper }), tFit.text),
      ...(f.venue ? (() => { const v = fitText(f.venue.toUpperCase(), 600, 'Bebas', 30, 18, 5); return [text(abs(1856, 302, { fontFamily: 'Bebas', fontSize: `${v.size}px`, letterSpacing: '5px', color: P.a }), v.text)]; })() : []),
    ])
  );
  const CS = 112;
  const [cH, cA] = await Promise.all([
    squareBadge(i.homeCrest, CS, { fill: P.paper, stroke: P.paper, strokeWidth: 0, radius: 10 }),
    squareBadge(i.awayCrest, CS, { fill: P.paper, stroke: P.paper, strokeWidth: 0, radius: 10 }),
  ]);

  const comp: sharp.OverlayOptions[] = [
    { input: plateA, blend: 'multiply' },
    ...(second ? [{ input: second, blend: 'multiply' as const }] : []),
    { input: knock },
    { input: inkA, blend: 'multiply' },
    { input: inkB, blend: 'multiply' },
    { input: titleA, blend: 'multiply' },
    { input: titleB, blend: 'multiply' },
    { input: band },
    { input: info },
  ];
  if (cH) comp.push({ input: cH, left: 52, top: 1792 });
  if (cA) comp.push({ input: cA, left: 52 + CS + 18, top: 1792 });
  comp.push({ input: await grain(seed + 17, 0.09), blend: 'multiply' });
  return sharp(base).composite(comp).png().toBuffer();
}
