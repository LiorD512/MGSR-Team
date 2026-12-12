/**
 * FACE-OFF — the fixture as a head-to-head.
 *
 * The poster is split on a diagonal in BOTH clubs' real colours (the player's club
 * on the left). A giant VS sits on the slash, behind the players. With one photo the
 * player stands on his club's side and the opponent's crest fills the other half;
 * with two photos the second pose becomes a mirrored second figure on the other side.
 *
 * Variants: 0 Slash · 1 Steep · 2 Mono (club colour vs near-black)
 */
import sharp from 'sharp';
import { type RenderV2Input, V2_W, V2_H, placeLayer, textLayer, text, contactShadow, onCanvas, crestPng } from '../render';
import { hasSecond, secondSheet } from '../kit/second';
import { abs, root, sheet } from '../kit/compose';
import { relightCutout } from '../kit/relight';
import { grain, stripes } from '../kit/texture';
import { discBadge, withOpacity } from '../kit/badges';
import { matchPalette, mix } from '../kit/palette';
import { fitFontSize, fitText, splitName, compLineFit } from '../kit/fit';
import { posterDate, countdownLabel } from '../kit/dates';
import type { BrandOptions } from '../kit/brand';

export const FACEOFF_BRAND: BrandOptions = { corner: 'top-right', size: 72, margin: 36 };

export async function renderFaceoff(i: RenderV2Input): Promise<Buffer> {
  const f = i.facts;
  const v = (i.variant ?? 0) % 3;
  const playerCrest = f.playerSide === 'home' ? i.homeCrest : i.awayCrest;
  const oppCrest = f.playerSide === 'home' ? i.awayCrest : i.homeCrest;
  const playerTeam = f.playerSide === 'home' ? f.homeTeam : f.awayTeam;
  const oppTeam = f.playerSide === 'home' ? f.awayTeam : f.homeTeam;
  const p = i.palette ?? (await matchPalette(playerCrest, oppCrest));
  const two = hasSecond(i);
  const pd = posterDate(f.date);
  const countdown = countdownLabel(f.date);
  const time = f.time ?? 'TBC';
  const { given, surname } = splitName(i.playerName);
  const SUR = surname.toUpperCase();

  const L = mix(p.home, '#000000', 0.22);
  const R = v === 2 ? '#0b0b0e' : mix(p.away, '#000000', 0.28);
  // Slash geometry: x at top / x at bottom.
  const topX = v === 1 ? 760 : 640;
  const botX = v === 1 ? 300 : 440;

  const bg = await sharp(
    sheet(
      `<rect width="${V2_W}" height="${V2_H}" fill="${R}"/>` +
        `<polygon points="0,0 ${topX},0 ${botX},${V2_H} 0,${V2_H}" fill="${L}"/>` +
        `<polygon points="${topX - 26},0 ${topX + 4},0 ${botX + 4},${V2_H} ${botX - 26},${V2_H}" fill="#ffffff" opacity="0.9"/>`
    )
  ).png().toBuffer();

  // Giant faded crests: the player's club on its half, the opponent's on the other.
  const big = async (c: Buffer | null | undefined, size: number, opacity: number) => {
    const png = c ? await crestPng(c, size) : null;
    return png ? withOpacity(png, opacity) : null;
  };
  const bigL = await big(playerCrest, 640, 0.14);
  const bigR = await big(oppCrest, two ? 640 : 760, two ? 0.14 : 0.9);

  const lit = i.layers.cutAction ? await relightCutout(i.layers.cutAction, { tint: '#ffffff', amount: 0.1, wrap: 0.85 }) : null;
  const heroCx = two ? 330 : 400;
  const hero = await placeLayer(lit, 1230, (w) => ({ left: Math.round(heroCx - w / 2), top: 330 }), { fade: true, fadeStart: 93, maxW: two ? 560 : 700 });
  const second = await secondSheet(i, { height: 1130, cx: 770, top: 430, flip: true, opacity: 1, fadeStart: 92, maxW: 520, treatment: { kind: 'photo', brightness: 0.95, saturation: 1 } });

  // VS on the slash, behind the players.
  const vs = await textLayer(
    root([
      text(
        abs(two ? 560 : 470, 0, { width: `${V2_W}px`, justifyContent: two ? 'center' : 'flex-end', paddingRight: two ? '0px' : '36px', fontFamily: 'ArchivoBlack', fontSize: two ? '300px' : '380px', lineHeight: 1, letterSpacing: '-8px', color: '#ffffff', opacity: 0.96 }),
        'VS'
      ),
    ])
  );
  const vsShadow = await sharp(vs).ensureAlpha().extractChannel(3).blur(14).linear(0.5, 0).png().toBuffer();
  const black = await sharp({ create: { width: V2_W, height: V2_H, channels: 3, background: '#000' } }).png().toBuffer();
  const vsDrop = await sharp(black).joinChannel(vsShadow).png().toBuffer();

  const kick = compLineFit(f, 900, 'Bebas', 40, 20, 12);
  const surFit = fitFontSize(SUR, 640, 'Anton', 130, 70, 3);
  const dateShort = pd ? pd.short : f.date;
  const nameH = fitText(playerTeam.toUpperCase(), 360, 'Bebas', 44, 22, 4);
  const nameA = fitText(oppTeam.toUpperCase(), 360, 'Bebas', 44, 22, 4);
  const PANEL = 1500;
  const panel = sheet(
    `<rect y="${PANEL - 140}" width="${V2_W}" height="140" fill="url(#g)"/><rect y="${PANEL}" width="${V2_W}" height="${V2_H - PANEL}" fill="#07070a" opacity="0.94"/>`,
    `<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#07070a" stop-opacity="0"/><stop offset="1" stop-color="#07070a" stop-opacity="0.94"/></linearGradient>`
  );
  const info = await textLayer(
    root([
      text(abs(56, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Bebas', fontSize: `${kick.size}px`, letterSpacing: '12px', color: '#ffffff', opacity: 0.9 }), kick.text),
      text(abs(100, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Anton', fontSize: '124px', lineHeight: 1, letterSpacing: '10px', color: '#ffffff' }), 'MATCHDAY'),
      ...(given || i.squadNumber ? [text(abs(PANEL - 196, 56, { fontFamily: 'Bebas', fontSize: '42px', letterSpacing: '14px', color: '#ffffff', opacity: 0.9 }), `${given.toUpperCase()}${i.squadNumber ? `${given ? '   ' : ''}#${i.squadNumber}` : ''}`)] : []),
      text(abs(PANEL - 154, 50, { fontFamily: 'Anton', fontSize: `${surFit}px`, lineHeight: 1, letterSpacing: '3px', color: '#ffffff' }), SUR),
      text(abs(PANEL + 26, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Anton', fontSize: '104px', lineHeight: 1, letterSpacing: '4px', color: '#ffffff' }), `${dateShort}  ·  ${time}`),
      ...(f.venue ? [text(abs(PANEL + 150, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Bebas', fontSize: '34px', letterSpacing: '9px', color: '#ffffff', opacity: 0.75 }), fitText(f.venue.toUpperCase(), 520, 'Bebas', 34, 18, 9).text)] : []),
      text(abs(PANEL + 296, 40, { width: '360px', justifyContent: 'center', fontFamily: 'Bebas', fontSize: `${nameH.size}px`, letterSpacing: '4px', color: '#ffffff' }), nameH.text),
      text(abs(PANEL + 296, V2_W - 400, { width: '360px', justifyContent: 'center', fontFamily: 'Bebas', fontSize: `${nameA.size}px`, letterSpacing: '4px', color: '#ffffff' }), nameA.text),
      ...(countdown ? [text(abs(PANEL + 296, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'ArchivoBlack', fontSize: '30px', letterSpacing: '5px', color: mix(p.home, '#ffffff', 0.5) }), countdown)] : []),
    ])
  );
  const CS = 140;
  const [cH, cA] = await Promise.all([
    discBadge(playerCrest, CS, { fill: '#ffffff', ring: L, ringWidth: 8 }),
    discBadge(oppCrest, CS, { fill: '#ffffff', ring: R, ringWidth: 8 }),
  ]);

  const comp: sharp.OverlayOptions[] = [{ input: stripes('#ffffff', 0.05, 22, -35, 3) }];
  const placeBig = async (b: Buffer, left: number, top: number) => {
    const m = await sharp(b).metadata();
    return onCanvas(b, m.width ?? 1, m.height ?? 1, left, top);
  };
  if (bigL) comp.push({ input: await placeBig(bigL, -120, 560) });
  if (bigR) comp.push({ input: await placeBig(bigR, two ? 560 : 340, two ? 560 : 420) });
  const vsLayers: sharp.OverlayOptions[] = [{ input: await onCanvas(vsDrop, V2_W, V2_H, 6, 10) }, { input: vs }];
  if (!two) comp.push(...vsLayers);
  if (second) comp.push({ input: second });
  comp.push({ input: contactShadow(heroCx, 1550, 380) }, { input: hero });
  if (two) comp.push(...vsLayers);
  comp.push({ input: panel }, { input: info });
  if (cH) comp.push({ input: cH, left: 130, top: PANEL + 150 });
  if (cA) comp.push({ input: cA, left: V2_W - 130 - CS, top: PANEL + 150 });
  comp.push({ input: await grain((i.seed ?? 1) + 5, 0.07), blend: 'overlay' });
  return sharp(bg).composite(comp).png().toBuffer();
}
