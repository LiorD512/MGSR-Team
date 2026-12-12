/**
 * STICKER — a die-cut sticker pack on a playful pattern.
 *
 * The player is a die-cut sticker (thick white outline, drop shadow, slight
 * tilt). The title, the date/time and the crests are separate stickers, each
 * with its own tilt. A second photo becomes a second, smaller die-cut sticker.
 *
 * Variants: 0 Sunshine · 1 Bubblegum · 2 Mint
 */
import sharp from 'sharp';
import { type RenderV2Input, V2_W, V2_H, onCanvas, textLayer, text, div, emptySheet } from '../render';
import { hasSecond, secondCutout } from '../kit/second';
import { abs, root, sheet, rotateCanvas } from '../kit/compose';
import { grain } from '../kit/texture';
import { discBadge } from '../kit/badges';
import { fitFontSize, fitText, splitName } from '../kit/fit';
import { posterDate, countdownLabel } from '../kit/dates';
import { fitCutout, seat, outline, dropShadow } from '../kit/place';
import type { BrandOptions } from '../kit/brand';

export const STICKER_BRAND: BrandOptions = { corner: 'bottom-right', size: 70, margin: 34 };

const THEMES = [
  { bg: '#ffd23f', pat: '#f5b800', ink: '#16120a', pop: '#ff4d6d', alt: '#2f6bff', pattern: 'dots' },
  { bg: '#ff8fc7', pat: '#ff6bb3', ink: '#1a0b22', pop: '#ffe14a', alt: '#6c4bff', pattern: 'stripes' },
  { bg: '#7de0c0', pat: '#52c9a6', ink: '#08201a', pop: '#ff5d73', alt: '#ffd23f', pattern: 'grid' },
];

/** One die-cut figure (outline + shadow + cutout) as a full-canvas layer, tilted. */
async function diecut(cut: Buffer, targetH: number, maxW: number, cx: number, top: number, tilt: number, ring: number): Promise<Buffer> {
  const fit = await fitCutout(cut, targetH, maxW);
  const { left, top: t } = seat(fit, cx, top, targetH);
  const edge = await outline(fit.img, ring, '#ffffff');
  const shadow = await dropShadow(edge, 16, 0.5);
  const layer = await sharp(await emptySheet())
    .composite([
      { input: await onCanvas(shadow, fit.w + ring * 2, fit.h + ring * 2, left - ring + 10, t - ring + 18) },
      { input: await onCanvas(edge, fit.w + ring * 2, fit.h + ring * 2, left - ring, t - ring) },
      { input: await onCanvas(fit.img, fit.w, fit.h, left, t) },
    ])
    .png()
    .toBuffer();
  return rotateCanvas(layer, tilt);
}

/** A rounded text sticker (white border, drop shadow) rendered through satori, tilted. */
async function textSticker(node: unknown, tilt: number): Promise<Buffer> {
  const flat = await textLayer(root([node as never]));
  const shadow = await sharp(flat).ensureAlpha().extractChannel(3).blur(10).linear(0.45, 0).toBuffer();
  const black = await sharp({ create: { width: V2_W, height: V2_H, channels: 3, background: '#000' } }).png().toBuffer();
  const sh = await sharp(black).joinChannel(shadow).png().toBuffer();
  const both = await sharp(await emptySheet())
    .composite([{ input: await onCanvas(sh, V2_W, V2_H, 6, 12) }, { input: flat }])
    .png()
    .toBuffer();
  return rotateCanvas(both, tilt);
}

export async function renderSticker(i: RenderV2Input): Promise<Buffer> {
  const f = i.facts;
  const T = THEMES[(i.variant ?? 0) % THEMES.length];
  const two = hasSecond(i);
  const pd = posterDate(f.date);
  const countdown = countdownLabel(f.date);
  const time = f.time ?? 'TBC';
  const { given, surname } = splitName(i.playerName);
  const SUR = surname.toUpperCase();

  const patternDef =
    T.pattern === 'dots'
      ? `<pattern id="p" width="64" height="64" patternUnits="userSpaceOnUse"><circle cx="32" cy="32" r="9" fill="${T.pat}"/></pattern>`
      : T.pattern === 'stripes'
        ? `<pattern id="p" width="60" height="60" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)"><rect width="26" height="60" fill="${T.pat}"/></pattern>`
        : `<pattern id="p" width="80" height="80" patternUnits="userSpaceOnUse"><path d="M80 0H0V80" fill="none" stroke="${T.pat}" stroke-width="8"/></pattern>`;
  const bg = await sharp(sheet(`<rect width="${V2_W}" height="${V2_H}" fill="${T.bg}"/><rect width="${V2_W}" height="${V2_H}" fill="url(#p)"/>`, patternDef)).png().toBuffer();

  // Figures.
  const heroLayer = i.layers.cutAction ? await diecut(i.layers.cutAction, 1150, two ? 540 : 760, two ? 660 : 560, 340, -3, 26) : await emptySheet();
  let secondLayer: Buffer | null = null;
  if (two) {
    const cut2 = await secondCutout(i, 820, { kind: 'photo' }, true, 1, 380);
    if (cut2) secondLayer = await diecut(cut2, 820, 380, 250, 640, 5, 22);
  }

  // Text stickers.
  const titleSize = fitFontSize('MATCHDAY', 800, 'ArchivoBlack', 140, 90, 2);
  const title = await textSticker(
    div(
      { position: 'absolute', left: '60px', top: '70px', padding: '16px 40px 10px', background: T.ink, border: '12px solid #ffffff', borderRadius: '36px' },
      text({ fontFamily: 'ArchivoBlack', fontSize: `${titleSize}px`, lineHeight: 1, letterSpacing: '2px', color: T.bg }, 'MATCHDAY')
    ),
    -4
  );
  const nameSize = fitFontSize(SUR, 520, 'Anton', 120, 60, 2);
  const nameTag = await textSticker(
    div(
      { position: 'absolute', left: '70px', top: '1280px', padding: '10px 34px 6px', background: T.pop, border: '10px solid #ffffff', borderRadius: '30px', flexDirection: 'column' },
      [
        ...(given || i.squadNumber ? [text({ fontFamily: 'Bebas', fontSize: '38px', letterSpacing: '8px', color: T.ink }, `${given.toUpperCase()}${i.squadNumber ? `${given ? '  ' : ''}#${i.squadNumber}` : ''}`)] : []),
        text({ fontFamily: 'Anton', fontSize: `${nameSize}px`, lineHeight: 1, letterSpacing: '2px', color: '#ffffff' }, SUR),
      ]
    ),
    3
  );
  const dateSize = fitFontSize(pd ? pd.short : f.date, 380, 'ArchivoBlack', 62, 36, 1);
  const when = await textSticker(
    div(
      { position: 'absolute', left: '56px', top: '1560px', width: '470px', padding: '14px 20px 10px', background: '#ffffff', border: `10px solid ${T.ink}`, borderRadius: '34px', flexDirection: 'column', alignItems: 'center' },
      [
        text({ fontFamily: 'ArchivoBlack', fontSize: `${dateSize}px`, lineHeight: 1, color: T.ink }, pd ? pd.short : f.date),
        text({ fontFamily: 'ArchivoBlack', fontSize: '140px', lineHeight: 1, color: T.alt }, time),
      ]
    ),
    -3
  );
  const homeS = fitFontSize(f.homeTeam.toUpperCase(), 400, 'Bebas', 46, 24, 3);
  const awayS = fitFontSize(f.awayTeam.toUpperCase(), 400, 'Bebas', 46, 24, 3);
  const fixture = await textSticker(
    div(
      { position: 'absolute', left: '566px', top: '1566px', width: '456px', padding: '14px 18px 10px', background: T.ink, border: '10px solid #ffffff', borderRadius: '30px', flexDirection: 'column', alignItems: 'center' },
      [
        text({ fontFamily: 'Bebas', fontSize: `${homeS}px`, letterSpacing: '3px', color: '#ffffff', lineHeight: 1.05 }, f.homeTeam.toUpperCase()),
        text({ fontFamily: 'ArchivoBlack', fontSize: '26px', letterSpacing: '4px', color: T.pop, lineHeight: 1.3 }, 'VS'),
        text({ fontFamily: 'Bebas', fontSize: `${awayS}px`, letterSpacing: '3px', color: '#ffffff', lineHeight: 1.05 }, f.awayTeam.toUpperCase()),
        ...(f.venue ? [text({ fontFamily: 'Bebas', fontSize: '26px', letterSpacing: '4px', color: T.bg, marginTop: '8px' }, fitText(f.venue.toUpperCase(), 400, 'Bebas', 26, 14, 4).text)] : []),
        ...(countdown ? [text({ fontFamily: 'ArchivoBlack', fontSize: '26px', letterSpacing: '3px', color: T.pop, marginTop: '6px' }, countdown)] : []),
      ]
    ),
    2
  );

  const CS = 150;
  const [cH, cA] = await Promise.all([
    discBadge(i.homeCrest, CS, { fill: '#ffffff', ring: '#ffffff', ringWidth: 8 }),
    discBadge(i.awayCrest, CS, { fill: '#ffffff', ring: '#ffffff', ringWidth: 8 }),
  ]);
  const CL = { left: 70, top: 380 };
  const CR = { left: V2_W - 70 - CS, top: 420 };
  const crestShadows = await sharp(
    sheet(
      `<circle cx="${CL.left + CS / 2 + 6}" cy="${CL.top + CS / 2 + 12}" r="${CS / 2}" fill="#000" opacity="0.45"/>` +
        `<circle cx="${CR.left + CS / 2 + 6}" cy="${CR.top + CS / 2 + 12}" r="${CS / 2}" fill="#000" opacity="0.45"/>`
    )
  ).blur(8).png().toBuffer();

  const comp: sharp.OverlayOptions[] = [
    ...(secondLayer ? [{ input: secondLayer }] : []),
    { input: heroLayer },
    { input: crestShadows },
    { input: title },
    { input: nameTag },
    { input: when },
    { input: fixture },
  ];
  if (cH) comp.push({ input: cH, left: CL.left, top: CL.top });
  if (cA) comp.push({ input: cA, left: CR.left, top: CR.top });
  comp.push({ input: await grain((i.seed ?? 1) + 71, 0.05), blend: 'overlay' });
  return sharp(bg).composite(comp).png().toBuffer();
}
