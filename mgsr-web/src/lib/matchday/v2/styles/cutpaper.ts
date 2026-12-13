/**
 * CUT-PAPER SILHOUETTE — one visual idea, trusted completely.
 *
 * The real cutout is reduced to a single flat-colour silhouette (alpha only,
 * no tone) against two large flat shapes in genuine tension with it. Giant
 * type interleaves with the figure: the first word sits fully behind it, the
 * second sits in front and is visibly interrupted where the silhouette
 * crosses it — the actual technique, not a flat title card.
 *
 * Researched from Saul Bass's title-sequence work: extreme reduction to a bold
 * silhouette, and a deliberate interplay between type and shape.
 *
 * Variants: 0 Red & paper · 1 Ink & gold · 2 Club colour
 */
import sharp from 'sharp';
import { type RenderV2Input, V2_W, V2_H, textLayer, text, onCanvas } from '../render';
import { hasSecond, secondSheet } from '../kit/second';
import { abs, root, sheet } from '../kit/compose';
import { grain } from '../kit/texture';
import { squareBadge } from '../kit/badges';
import { fitCutout, seat, silhouette } from '../kit/place';
import { fitText, splitName, compLineFit } from '../kit/fit';
import { matchPalette } from '../kit/palette';
import type { BrandOptions } from '../kit/brand';

export const CUTPAPER_BRAND: BrandOptions = { corner: 'top-right', size: 64, margin: 32 };

const STATIC_THEMES = [
  { bg: '#e8362c', ink: '#0d0d0d', paper: '#f4ede0' },
  { bg: '#121212', ink: '#d8af4e', paper: '#f4ede0' },
];

export async function renderCutpaper(i: RenderV2Input): Promise<Buffer> {
  const f = i.facts;
  const v = (i.variant ?? 0) % 3;
  const seed = i.seed ?? 1;
  const two = hasSecond(i);
  const { given, surname } = splitName(i.playerName);
  const SUR = surname.toUpperCase();

  let T: { bg: string; ink: string; paper: string };
  if (v === 2) {
    const playerCrest = f.playerSide === 'home' ? i.homeCrest : i.awayCrest;
    const oppCrest = f.playerSide === 'home' ? i.awayCrest : i.homeCrest;
    const p = i.palette ?? (await matchPalette(playerCrest, oppCrest));
    T = { bg: p.home, ink: '#0d0d0d', paper: '#f4ede0' };
  } else {
    T = STATIC_THEMES[v];
  }

  const CX = two ? 640 : 540;
  const targetH = two ? 1150 : 1350;

  let sil = await sharp({ create: { width: 1, height: 1, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  let left = CX, top = 420, w = 0, h = targetH;
  if (i.layers.cutAction) {
    const fit = await fitCutout(i.layers.cutAction, targetH, two ? 520 : 620);
    const pos = seat(fit, CX, 420, targetH);
    left = pos.left;
    top = pos.top;
    w = fit.w;
    h = fit.h;
    sil = await silhouette(fit.img, T.ink);
  }

  // "MATCH" / "DAY" are fit to the available width so they never clip the
  // canvas edge — titleSize is now the computed (fitted) size, not a guess.
  const titleLeft = 50;
  const titleMax = V2_W - titleLeft - 40;
  const matchFit = fitText('MATCH', titleMax, 'ArchivoBlack', 170, 90, -1);
  const dayFit = fitText('DAY', titleMax, 'ArchivoBlack', 170, 90, -1);
  const titleSize = Math.min(matchFit.size, dayFit.size); // same size for both words

  // Keep the wedge's top edge clear of the title text (measured end of
  // "MATCH" at this size + a safety margin), not a fraction of canvas width.
  const matchEndX = titleLeft + matchFit.size * 0.78 * 5 + 40; // approx glyph width * letters + margin
  const wedgeApexX = Math.max(V2_W * (two ? 0.58 : 0.52), matchEndX);
  const bg = sheet(
    `<rect width="${V2_W}" height="${V2_H}" fill="${T.bg}"/>` +
      `<polygon points="0,${V2_H} 0,${top + h * 0.3} ${V2_W * 0.55},${V2_H}" fill="${T.paper}"/>` +
      `<polygon points="${V2_W},0 ${wedgeApexX},0 ${V2_W},${top + h * 0.55}" fill="${T.ink}"/>`
  );
  const bgBuf = await sharp(bg).png().toBuffer();

  const titleTop = 60;
  const titleNode1 = root([
    text(abs(titleTop, titleLeft, { fontFamily: 'ArchivoBlack', fontSize: `${titleSize}px`, lineHeight: 1, color: T.ink, letterSpacing: '-1px' }), 'MATCH'),
  ]);
  // "DAY" must clear the plate's top (V2_H - 170) with room for its own glyph
  // height (~titleSize * 1.2 for descenders/leading), so it's never covered by
  // the plate background that composites after it. It sits in the lower-left
  // paper-coloured wedge, so it must be INK coloured (paper-on-paper is
  // invisible) — the figure's black silhouette crossing it is the interruption.
  const dayTop = V2_H - 170 - Math.round(titleSize * 1.3);
  const titleNode2 = root([
    text(abs(dayTop, titleLeft, { fontFamily: 'ArchivoBlack', fontSize: `${titleSize}px`, lineHeight: 1, color: T.ink, letterSpacing: '-1px' }), 'DAY'),
  ]);
  const [matchLayer, dayLayer] = await Promise.all([textLayer(titleNode1), textLayer(titleNode2)]);

  // Second real photo: a smaller companion silhouette, lower-left. Full
  // opacity flat ink fill (not alpha-faded) so it reads as a second cut-paper
  // shape, not a washed-out ghost — scale and position (not transparency)
  // signal it's the secondary figure.
  const second = two
    ? await secondSheet(i, { height: 680, cx: 230, top: 1080, flip: true, opacity: 1, fadeStart: 90, maxW: 340, treatment: { kind: 'duotone', dark: T.ink, light: T.ink } })
    : null;

  const figSheet = await onCanvas(sil, w, h, left, top);

  // Composite order carries the Bass trick: "MATCH" is behind the figure,
  // "DAY" is behind the figure too but placed low enough that the figure's
  // legs/ball visibly interrupt it when the figure composites on top.
  let composed = await sharp(bgBuf)
    .composite([
      { input: matchLayer },
      { input: dayLayer },
      ...(second ? [{ input: second }] : []),
      { input: figSheet },
    ])
    .png()
    .toBuffer();

  // plate
  const kick = compLineFit(f, V2_W - 44, 'Montserrat', 18, 12, 2);
  const nameFit = fitText(`${SUR}${i.squadNumber ? ` #${i.squadNumber}` : ''}`, V2_W - 44, 'ArchivoBlack', 30, 20, 1);
  const plate = await textLayer(
    root([
      text(abs(V2_H - 110, 54, { fontFamily: 'ArchivoBlack', fontSize: `${nameFit.size}px`, letterSpacing: '1px', color: T.paper }), nameFit.text),
      text(abs(V2_H - 70, 54, { fontFamily: 'Montserrat', fontWeight: 400, fontSize: `${kick.size}px`, letterSpacing: '2px', color: v === 1 ? '#b89b5e' : '#c9bfa8' }), kick.text),
    ])
  );
  const plateBg = sheet(`<rect x="0" y="${V2_H - 170}" width="${V2_W}" height="170" fill="${T.ink}"/>`);

  const CS = 70;
  const [cH, cA] = await Promise.all([squareBadge(i.homeCrest, CS, { fill: T.paper, stroke: T.paper, strokeWidth: 0, radius: 8 }), squareBadge(i.awayCrest, CS, { fill: T.paper, stroke: T.paper, strokeWidth: 0, radius: 8 })]);

  const comp: sharp.OverlayOptions[] = [{ input: await sharp(plateBg).png().toBuffer() }, { input: plate }];
  if (cH) comp.push({ input: cH, left: V2_W - 54 - CS * 2 - 14, top: V2_H - 140 });
  if (cA) comp.push({ input: cA, left: V2_W - 54 - CS, top: V2_H - 140 });
  comp.push({ input: await grain(seed + 53, 0.08), blend: 'overlay' });

  composed = await sharp(composed).composite(comp).png().toBuffer();
  return composed;
}
