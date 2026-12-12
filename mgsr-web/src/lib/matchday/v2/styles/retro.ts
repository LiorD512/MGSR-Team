/**
 * RETRO 70s — a vintage sports-night poster.
 *
 * Warm paper, a sunburst, concentric rainbow rings with the player breaking out
 * of the middle, a chunky extruded title, a hard flat offset shadow under the
 * figure and a striped information band. Real cutout, real facts.
 *
 * Variants: 0 Sunset · 1 Mint · 2 Mono
 */
import sharp from 'sharp';
import { type RenderV2Input, V2_W, V2_H, placeLayer, textLayer, text, emptySheet, onCanvas } from '../render';
import { hasSecond, secondSheet } from '../kit/second';
import { abs, root, sheet } from '../kit/compose';
import { relightCutout } from '../kit/relight';
import { paper, grain } from '../kit/texture';
import { discBadge } from '../kit/badges';
import { fitFontSize, fitText, splitName, compLineFit } from '../kit/fit';
import { posterDate, countdownLabel } from '../kit/dates';
import { fitCutout, seat, silhouette } from '../kit/place';
import type { BrandOptions } from '../kit/brand';

export const RETRO_BRAND: BrandOptions = { corner: 'top-right', size: 72, margin: 36 };

const PALETTES = [
  { paper: '#f2e2c0', c1: '#f0a30a', c2: '#e8590c', c3: '#b8321f', dark: '#3a1f12' },
  { paper: '#efe6cf', c1: '#ffc94a', c2: '#ff6b57', c3: '#1f9d8a', dark: '#14283d' },
  { paper: '#ece6d6', c1: '#cfc8b4', c2: '#c8281e', c3: '#2a2a2a', dark: '#141414' },
];

export async function renderRetro(i: RenderV2Input): Promise<Buffer> {
  const f = i.facts;
  const P = PALETTES[(i.variant ?? 0) % PALETTES.length];
  const seed = i.seed ?? 1;
  const two = hasSecond(i);
  const pd = posterDate(f.date);
  const countdown = countdownLabel(f.date);
  const time = f.time ?? 'TBC';
  const { given, surname } = splitName(i.playerName);
  const SUR = surname.toUpperCase();
  const BAND = 1560;
  const RX = two ? 620 : 540;
  const RY = 1010;

  const base = await paper(seed, P.paper);

  // Sunburst + rainbow rings.
  const rays: string[] = [];
  const N = 28;
  for (let k = 0; k < N; k += 2) {
    const a0 = (k / N) * Math.PI * 2;
    const a1 = ((k + 1) / N) * Math.PI * 2;
    const R = 2600;
    rays.push(`<polygon points="${RX},${RY} ${(RX + Math.cos(a0) * R).toFixed(0)},${(RY + Math.sin(a0) * R).toFixed(0)} ${(RX + Math.cos(a1) * R).toFixed(0)},${(RY + Math.sin(a1) * R).toFixed(0)}" fill="${P.c1}" opacity="0.42"/>`);
  }
  const art = sheet(
    rays.join('') +
      `<circle cx="${RX}" cy="${RY}" r="500" fill="none" stroke="${P.c3}" stroke-width="62"/>` +
      `<circle cx="${RX}" cy="${RY}" r="438" fill="none" stroke="${P.c2}" stroke-width="62"/>` +
      `<circle cx="${RX}" cy="${RY}" r="376" fill="none" stroke="${P.c1}" stroke-width="62"/>` +
      `<circle cx="${RX}" cy="${RY}" r="345" fill="${P.dark}"/>`
  );

  const lit = i.layers.cutAction ? await relightCutout(i.layers.cutAction, { tint: '#ffb870', amount: 0.14, wrap: 0.8 }) : null;
  let flatShadow = await emptySheet();
  if (i.layers.cutAction) {
    const fit = await fitCutout(i.layers.cutAction, 1130, two ? 560 : 760);
    const { left, top } = seat(fit, RX, 330, 1130);
    const sil = await silhouette(fit.img, P.dark);
    flatShadow = await sharp(await onCanvas(sil, fit.w, fit.h, left + 18, top + 16)).ensureAlpha().linear([1, 1, 1, 0.42], [0, 0, 0, 0]).png().toBuffer();
  }
  const hero = await placeLayer(lit, 1130, (w) => ({ left: Math.round(RX - w / 2), top: 330 }), { mod: { saturation: 0.92 }, fade: true, fadeStart: 96, maxW: two ? 560 : 760 });
  const second = await secondSheet(i, { height: 900, cx: 215, top: 640, flip: true, opacity: 1, fadeStart: 84, maxW: 400, treatment: { kind: 'relit', tint: '#ffb870', amount: 0.2, brightness: 0.95 } });

  // Chunky title: extruded layers.
  const titleSize = fitFontSize('MATCHDAY', 860, 'ArchivoBlack', 190, 100, 2);
  const titleNode = (color: string, dx: number, dy: number) =>
    root([text(abs(60 + dy, 20 + dx, { width: '940px', justifyContent: 'center', fontFamily: 'ArchivoBlack', fontSize: `${titleSize}px`, lineHeight: 1, letterSpacing: '2px', color }), 'MATCHDAY')]);
  const t3 = await textLayer(titleNode(P.dark, 12, 12));
  const t2 = await textLayer(titleNode(P.c3, 6, 6));
  const t1 = await textLayer(titleNode(P.paper, 0, 0));
  const kick = compLineFit(f, 900, 'Bebas', 38, 20, 12);
  const kickLayer = await textLayer(
    root([text(abs(60 + titleSize + 28, 20, { width: '940px', justifyContent: 'center', fontFamily: 'Bebas', fontSize: `${kick.size}px`, letterSpacing: '12px', color: P.dark }), kick.text)])
  );

  // Band with the classic three stripes.
  const band = sheet(
    `<rect y="${BAND - 54}" width="${V2_W}" height="14" fill="${P.c1}"/><rect y="${BAND - 36}" width="${V2_W}" height="14" fill="${P.c2}"/><rect y="${BAND - 18}" width="${V2_W}" height="14" fill="${P.c3}"/>` +
      `<rect y="${BAND}" width="${V2_W}" height="${V2_H - BAND}" fill="${P.dark}"/>`
  );
  const surFit = fitFontSize(SUR, 500, 'ArchivoBlack', 104, 44, 2);
  const teams = fitText(`${f.homeTeam.toUpperCase()}  VS  ${f.awayTeam.toUpperCase()}`, 900, 'Bebas', 44, 22, 5);
  const dateShort = pd ? pd.short : f.date;
  const info = await textLayer(
    root([
      text(abs(BAND + 28, 56, { fontFamily: 'Bebas', fontSize: '42px', letterSpacing: '12px', color: P.c1 }), `${given.toUpperCase()}${i.squadNumber ? `${given ? '   ' : ''}#${i.squadNumber}` : ''}`),
      text(abs(BAND + 70, 52, { fontFamily: 'ArchivoBlack', fontSize: `${surFit}px`, lineHeight: 1, letterSpacing: '2px', color: P.paper }), SUR),
      text(abs(BAND + 28, 560, { width: `${V2_W - 616}px`, justifyContent: 'flex-end', fontFamily: 'ArchivoBlack', fontSize: `${fitFontSize(dateShort, 460, 'ArchivoBlack', 62, 36, 1)}px`, lineHeight: 1, color: P.c1 }), dateShort),
      text(abs(BAND + 100, 560, { width: `${V2_W - 616}px`, justifyContent: 'flex-end', fontFamily: 'ArchivoBlack', fontSize: '116px', lineHeight: 1, letterSpacing: '1px', color: P.paper }), time),
      text(abs(BAND + 222, 56, { fontFamily: 'Bebas', fontSize: `${teams.size}px`, letterSpacing: '5px', color: P.paper }), teams.text),
      ...(f.venue ? [text(abs(BAND + 282, 56, { fontFamily: 'Bebas', fontSize: '30px', letterSpacing: '8px', color: P.c2 }), fitText(f.venue.toUpperCase(), 760, 'Bebas', 30, 18, 8).text)] : []),
      ...(countdown ? [text(abs(BAND - 124, 56, { fontFamily: 'ArchivoBlack', fontSize: '30px', letterSpacing: '4px', padding: '8px 22px 4px', background: P.c2, color: P.paper }), countdown)] : []),
    ])
  );
  const CS = 112;
  const [cH, cA] = await Promise.all([
    discBadge(i.homeCrest, CS, { fill: P.paper, ring: P.c1, ringWidth: 6 }),
    discBadge(i.awayCrest, CS, { fill: P.paper, ring: P.c2, ringWidth: 6 }),
  ]);

  const comp: sharp.OverlayOptions[] = [
    { input: art },
    ...(second ? [{ input: second }] : []),
    { input: flatShadow },
    { input: hero },
    { input: band },
    { input: t3 },
    { input: t2 },
    { input: t1 },
    { input: kickLayer },
    { input: info },
  ];
  if (cH) comp.push({ input: cH, left: V2_W - 56 - CS * 2 - 20, top: BAND + 252 });
  if (cA) comp.push({ input: cA, left: V2_W - 56 - CS, top: BAND + 252 });
  comp.push({ input: await grain(seed + 61, 0.1), blend: 'multiply' });
  return sharp(base).composite(comp).png().toBuffer();
}
