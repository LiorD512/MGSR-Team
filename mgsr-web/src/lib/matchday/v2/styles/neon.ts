/**
 * NEON TUBE — a night-club neon sign on a dark brick wall.
 *
 * The title and fixture are drawn as glowing tubes (crisp white-hot core + two
 * blurred colour halos, screen-blended), a neon ring frames the player, who is
 * rim-lit in the sign colours. Real cutout, real facts.
 *
 * Variants: 0 Pink & Cyan · 1 Green & Lime · 2 Amber & Red
 */
import sharp from 'sharp';
import { isCroppedBottom } from '../kit/figure';
import { type RenderV2Input, V2_W, V2_H, placeLayer, textLayer, text, rimGlow, contactShadow } from '../render';
import { hasSecond, secondSheet } from '../kit/second';
import { abs, root, sheet } from '../kit/compose';
import { relightCutout } from '../kit/relight';
import { grain } from '../kit/texture';
import { discBadge } from '../kit/badges';
import { fitFontSize, fitText, splitName, compLineFit } from '../kit/fit';
import { posterDate, countdownLabel } from '../kit/dates';
import { makeRng } from '../kit/prng';
import type { BrandOptions } from '../kit/brand';

export const NEON_BRAND: BrandOptions = { corner: 'bottom-right', size: 72, margin: 36 };

const THEMES = [
  { a: '#ff2bd6', b: '#19e6ff', wall: '#0a0612' },
  { a: '#39ff88', b: '#d4ff3a', wall: '#04100a' },
  { a: '#ffb02e', b: '#ff3b30', wall: '#120804' },
];

/** Glow a layer: the layer itself + two blurred copies screen-blended. */
async function glowed(layer: Buffer, strong = 1): Promise<sharp.OverlayOptions[]> {
  const near = await sharp(layer).blur(10).png().toBuffer();
  const far = await sharp(layer).blur(34).png().toBuffer();
  return [
    { input: far, blend: 'screen' },
    { input: far, blend: 'screen' },
    ...(strong > 1 ? [{ input: near, blend: 'screen' as const }] : []),
    { input: near, blend: 'screen' },
    { input: layer },
  ];
}

export async function renderNeon(i: RenderV2Input): Promise<Buffer> {
  const f = i.facts;
  const cropped = i.layers.cutAction ? await isCroppedBottom(i.layers.cutAction) : false;
  const T = THEMES[(i.variant ?? 0) % THEMES.length];
  const rng = makeRng((i.seed ?? 1) + 909);
  const two = hasSecond(i);
  const pd = posterDate(f.date);
  const countdown = countdownLabel(f.date);
  const time = f.time ?? 'TBC';
  const { given, surname } = splitName(i.playerName);
  const SUR = surname.toUpperCase();

  // Brick wall: dark base, mortar lines, random brick tint, vignette.
  const BH = 46;
  const BW = 130;
  const bricks: string[] = [];
  for (let r = 0; r * BH < V2_H; r++) {
    const off = r % 2 ? BW / 2 : 0;
    for (let x = -BW; x < V2_W + BW; x += BW) {
      const shade = (rng() * 0.07).toFixed(3);
      bricks.push(`<rect x="${x + off + 3}" y="${r * BH + 3}" width="${BW - 6}" height="${BH - 6}" fill="#fff" opacity="${shade}"/>`);
    }
  }
  const wall = await sharp(
    sheet(
      `<rect width="${V2_W}" height="${V2_H}" fill="${T.wall}"/>${bricks.join('')}<rect width="${V2_W}" height="${V2_H}" fill="url(#v)"/>`,
      `<radialGradient id="v" cx="50%" cy="42%" r="75%"><stop offset="0.35" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.78"/></radialGradient>`
    )
  ).png().toBuffer();

  // Coloured wall wash behind the hero (light thrown by the sign).
  const wash = await sharp(
    sheet(`<ellipse cx="560" cy="900" rx="520" ry="700" fill="${T.a}" opacity="0.30"/><ellipse cx="560" cy="1100" rx="380" ry="420" fill="${T.b}" opacity="0.18"/>`)
  ).blur(120).png().toBuffer();

  // The neon ring around the hero.
  const ringSvg = sheet(
    `<circle cx="560" cy="900" r="420" fill="none" stroke="${T.b}" stroke-width="12"/>` +
      `<circle cx="560" cy="900" r="420" fill="none" stroke="#ffffff" stroke-width="4" opacity="0.85"/>`
  );

  const lit = i.layers.cutAction ? await relightCutout(i.layers.cutAction, { tint: T.a, amount: 0.3, wrap: 0.85 }) : null;
  const cx = two ? 660 : 560;
  const hero = await placeLayer(lit, 1120, (w) => ({ left: Math.round(cx - w / 2), top: 300 }), { fade: true, fadeStart: 92, maxW: two ? 560 : 780 });
  const rim = await rimGlow(hero, T.b);
  const second = await secondSheet(i, { height: 1000, cx: 230, top: 520, flip: true, opacity: 0.85, fadeStart: 86, maxW: 420, treatment: { kind: 'duotone', dark: '#05030a', light: T.a } });

  // Tubes: bright core text, glowed.
  const kick = compLineFit(f, 900, 'Bebas', 36, 20, 12);
  const titleSize = fitFontSize('MATCHDAY', 980, 'ArchivoBlack', 176, 100, 4);
  const sign = (color: string, core: string) =>
    textLayer(
      root([
        text(abs(60, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Bebas', fontSize: `${kick.size}px`, letterSpacing: '12px', color: core }), kick.text),
        text(abs(112, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'ArchivoBlack', fontSize: `${titleSize}px`, lineHeight: 1, letterSpacing: '4px', color }), 'MATCHDAY'),
      ])
    );
  const signLayer = await sign(T.a, '#ffffff');
  const signCore = await textLayer(
    root([text(abs(112, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'ArchivoBlack', fontSize: `${titleSize}px`, lineHeight: 1, letterSpacing: '4px', color: '#fff3fb', opacity: 0.55 }), 'MATCHDAY')])
  );

  // Fixture panel (neon frame + tube text).
  const PX = 70, PY = 1446, PW = 940, PH = 380;
  const frame = sheet(
    `<rect x="${PX}" y="${PY}" width="${PW}" height="${PH}" rx="40" fill="none" stroke="${T.b}" stroke-width="10"/>` +
      `<rect x="${PX}" y="${PY}" width="${PW}" height="${PH}" rx="40" fill="none" stroke="#ffffff" stroke-width="3" opacity="0.85"/>`
  );
  const surFit = fitFontSize(SUR, 820, 'Bebas', 112, 64, 10);
  const teams = fitText(`${f.homeTeam.toUpperCase()}  VS  ${f.awayTeam.toUpperCase()}`, 820, 'Bebas', 42, 22, 6);
  const nameLine = `${SUR}${i.squadNumber ? `  ${i.squadNumber}` : ''}`;
  const tubes = await textLayer(
    root([text(abs(PY + 20, PX, { width: `${PW}px`, justifyContent: 'center', fontFamily: 'Bebas', fontSize: `${surFit}px`, lineHeight: 1, letterSpacing: '10px', color: '#ffffff' }), nameLine)])
  );
  const info = await textLayer(
    root([
      text(abs(PY + 20 + surFit + 6, PX, { width: `${PW}px`, justifyContent: 'center', fontFamily: 'Bebas', fontSize: `${teams.size}px`, letterSpacing: '6px', color: T.a }), teams.text),
      text(abs(PY + 262, PX + 40, { width: `${PW / 2 - 40}px`, justifyContent: 'center', fontFamily: 'ArchivoBlack', fontSize: `${fitFontSize(pd ? pd.short : f.date, 400, 'ArchivoBlack', 64, 36, 2)}px`, lineHeight: 1, letterSpacing: '2px', color: T.b }), pd ? pd.short : f.date),
      text(abs(PY + 262, PX + PW / 2, { width: `${PW / 2 - 40}px`, justifyContent: 'center', fontFamily: 'ArchivoBlack', fontSize: '84px', lineHeight: 1, letterSpacing: '2px', color: '#ffffff' }), time),
      ...(f.venue ? [text(abs(PY + PH + 30, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Bebas', fontSize: '34px', letterSpacing: '8px', color: T.a }), fitText(f.venue.toUpperCase(), 900, 'Bebas', 34, 20, 8).text)] : []),
      ...(countdown ? [text(abs(PY - 74, PX + PW / 2 - 130, { fontFamily: 'ArchivoBlack', fontSize: '28px', letterSpacing: '4px', padding: '8px 22px 4px', background: T.b, color: '#07040c', width: '260px', justifyContent: 'center' }), countdown)] : []),
    ])
  );

  const CS = 130;
  const [cH, cA] = await Promise.all([
    discBadge(i.homeCrest, CS, { fill: '#0b0716', fillOpacity: 0.9, ring: T.a, ringWidth: 6 }),
    discBadge(i.awayCrest, CS, { fill: '#0b0716', fillOpacity: 0.9, ring: T.b, ringWidth: 6 }),
  ]);

  const ringNodes = await glowed(await sharp(ringSvg).png().toBuffer());
  const glowNodes = [
    ...(await glowed(signLayer, 2)),
    ...(await glowed(await sharp(frame).png().toBuffer())),
    ...(await glowed(tubes)),
  ];
  const comp: sharp.OverlayOptions[] = [
    { input: wash, blend: 'screen' },
    ...ringNodes,
    ...(second ? [{ input: second, blend: 'screen' as const }] : []),
    ...(cropped ? [] : [{ input: contactShadow(cx, 1405, 420) }]),
    { input: rim, blend: 'screen' },
    { input: hero },
    ...glowNodes,
    { input: signCore, blend: 'screen' },
    { input: info },
  ];
  if (cH) comp.push({ input: cH, left: PX + 24, top: PY - 50 + 6 });
  if (cA) comp.push({ input: cA, left: PX + PW - 24 - CS, top: PY - 50 + 6 });
  comp.push({ input: await grain((i.seed ?? 1) + 7, 0.1), blend: 'overlay' });
  return sharp(wall).composite(comp).png().toBuffer();
}
