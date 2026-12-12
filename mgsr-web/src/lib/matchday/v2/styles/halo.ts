/**
 * HALO — minimal and premium: a flat colour field, one big circle, thin
 * concentric rings, and the player breaking out of the circle. Generous
 * whitespace, small refined type, one strong surname.
 *
 * Two photos: a second, smaller circle with its own player at the lower left.
 *
 * Variants: 0 Club colour · 1 Paper · 2 Night
 */
import sharp from 'sharp';
import { isCroppedBottom } from '../kit/figure';
import { type RenderV2Input, V2_W, V2_H, placeLayer, textLayer, text, contactShadow } from '../render';
import { hasSecond, secondSheet } from '../kit/second';
import { abs, root, sheet } from '../kit/compose';
import { relightCutout } from '../kit/relight';
import { grain } from '../kit/texture';
import { discBadge } from '../kit/badges';
import { matchPalette, mix, readableOn } from '../kit/palette';
import { fitFontSize, fitText, splitName, compLineFit } from '../kit/fit';
import { posterDate, countdownLabel } from '../kit/dates';
import type { BrandOptions } from '../kit/brand';

export const HALO_BRAND: BrandOptions = { corner: 'top-right', size: 72, margin: 36 };

export async function renderHalo(i: RenderV2Input): Promise<Buffer> {
  const f = i.facts;
  const cropped = i.layers.cutAction ? await isCroppedBottom(i.layers.cutAction) : false;
  const v = (i.variant ?? 0) % 3;
  const playerCrest = f.playerSide === 'home' ? i.homeCrest : i.awayCrest;
  const oppCrest = f.playerSide === 'home' ? i.awayCrest : i.homeCrest;
  const p = i.palette ?? (await matchPalette(playerCrest, oppCrest));
  const two = hasSecond(i);
  const pd = posterDate(f.date);
  const countdown = countdownLabel(f.date);
  const time = f.time ?? 'TBC';
  const { given, surname } = splitName(i.playerName);
  const SUR = surname.toUpperCase();

  const clubBg = mix(p.home, '#000000', 0.12);
  const T =
    v === 1
      ? { bg: '#efece6', disc: p.home, disc2: mix(p.home, '#000000', 0.25), ink: '#111114', ringC: p.home, sub: '#5a5750', rim: '#ffffff' }
      : v === 2
        ? { bg: '#07080c', disc: '#d8af4e', disc2: '#8a6420', ink: '#f4efe4', ringC: '#d8af4e', sub: '#a8a396', rim: '#ffe9a8' }
        : { bg: clubBg, disc: mix(p.home, '#ffffff', 0.2), disc2: mix(p.home, '#000000', 0.25), ink: readableOn(clubBg), ringC: '#ffffff', sub: mix(readableOn(clubBg), clubBg, 0.35), rim: '#ffffff' };

  const CX = two ? 620 : 540;
  const CY = 930;
  const R = two ? 440 : 470;
  const bg = await sharp(
    sheet(
      `<rect width="${V2_W}" height="${V2_H}" fill="${T.bg}"/>` +
        `<circle cx="${CX}" cy="${CY}" r="${R + 70}" fill="none" stroke="${T.ringC}" stroke-width="2" opacity="0.4"/>` +
        `<circle cx="${CX}" cy="${CY}" r="${R + 140}" fill="none" stroke="${T.ringC}" stroke-width="2" opacity="0.2"/>` +
        `<circle cx="${CX}" cy="${CY}" r="${R}" fill="url(#d)"/>` +
        (two ? `<circle cx="285" cy="1240" r="250" fill="url(#d2)"/><circle cx="285" cy="1240" r="${250 + 44}" fill="none" stroke="${T.ringC}" stroke-width="2" opacity="0.4"/>` : ''),
      `<radialGradient id="d" cx="35%" cy="30%" r="85%"><stop offset="0" stop-color="${T.disc}"/><stop offset="1" stop-color="${T.disc2}"/></radialGradient>` +
        `<radialGradient id="d2" cx="35%" cy="30%" r="85%"><stop offset="0" stop-color="${T.disc2}"/><stop offset="1" stop-color="${mix(T.disc2, '#000000', 0.35)}"/></radialGradient>`
    )
  ).png().toBuffer();

  const lit = i.layers.cutAction ? await relightCutout(i.layers.cutAction, { tint: T.rim, amount: 0.15, wrap: 0.85 }) : null;
  const hero = await placeLayer(lit, 1180, (w) => ({ left: Math.round(CX - w / 2), top: 290 }), { fade: true, fadeStart: 94, maxW: two ? 560 : 800 });
  const second = await secondSheet(i, { height: 780, cx: 285, top: 740, flip: true, opacity: 1, fadeStart: 92, maxW: 380, treatment: { kind: 'photo', brightness: 0.95, saturation: 0.95 } });

  const kick = compLineFit(f, 800, 'Montserrat', 24, 14, 8);
  const top = await textLayer(
    root([
      text(abs(70, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Bebas', fontSize: '54px', letterSpacing: '40px', color: T.ink, paddingLeft: '40px' }), 'MATCHDAY'),
      text(abs(138, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Montserrat', fontWeight: 400, fontSize: `${kick.size}px`, letterSpacing: '8px', color: T.sub }), kick.text),
    ])
  );

  const FY = 1560;
  const surFit = fitFontSize(SUR, 560, 'Anton', 168, 80, 2);
  const dateShort = pd ? pd.short : f.date;
  const teams = fitText(`${f.homeTeam.toUpperCase()}  VS  ${f.awayTeam.toUpperCase()}`, 700, 'Montserrat', 26, 14, 5);
  const foot = await textLayer(
    root([
      ...(given || i.squadNumber ? [text(abs(FY, 60, { fontFamily: 'Montserrat', fontWeight: 400, fontSize: '28px', letterSpacing: '14px', color: T.sub }), `${given.toUpperCase()}${i.squadNumber ? `${given ? '   ' : ''}${i.squadNumber}` : ''}`)] : []),
      text(abs(FY + 40, 54, { fontFamily: 'Anton', fontSize: `${surFit}px`, lineHeight: 1, letterSpacing: '2px', color: T.ink }), SUR),
      text(abs(FY + 4, 620, { width: `${V2_W - 620 - 60}px`, justifyContent: 'flex-end', fontFamily: 'Montserrat', fontWeight: 600, fontSize: '36px', letterSpacing: '6px', color: T.ink }), dateShort),
      text(abs(FY + 52, 560, { width: `${V2_W - 560 - 60}px`, justifyContent: 'flex-end', fontFamily: 'Anton', fontSize: '150px', lineHeight: 1, letterSpacing: '2px', color: T.ink }), time),
      ...(countdown ? [text(abs(FY + 214, 560, { width: `${V2_W - 560 - 60}px`, justifyContent: 'flex-end', fontFamily: 'Montserrat', fontWeight: 600, fontSize: '22px', letterSpacing: '8px', color: v === 2 ? '#d8af4e' : p.home }), countdown)] : []),
      text(abs(1786, 276, { fontFamily: 'Montserrat', fontWeight: 600, fontSize: `${teams.size}px`, letterSpacing: '5px', color: T.ink }), teams.text),
      ...(f.venue ? [text(abs(1832, 276, { fontFamily: 'Montserrat', fontWeight: 400, fontSize: '20px', letterSpacing: '7px', color: T.sub }), fitText(f.venue.toUpperCase(), 700, 'Montserrat', 20, 12, 7).text)] : []),
    ])
  );
  const rule = sheet(`<rect x="60" y="1762" width="${V2_W - 120}" height="2" fill="${T.ink}" opacity="0.35"/>`);

  const CS = 92;
  const [cH, cA] = await Promise.all([
    discBadge(i.homeCrest, CS, { fill: '#ffffff', ring: T.ink, ringWidth: 2 }),
    discBadge(i.awayCrest, CS, { fill: '#ffffff', ring: T.ink, ringWidth: 2 }),
  ]);

  const comp: sharp.OverlayOptions[] = [
    { input: top },
    ...(second ? [{ input: contactShadow(285, 1500, 300) }, { input: second }] : []),
    ...(cropped ? [] : [{ input: contactShadow(CX, 1440, 440) }]),
    { input: hero },
    { input: rule },
    { input: foot },
  ];
  if (cH) comp.push({ input: cH, left: 60, top: 1784 });
  if (cA) comp.push({ input: cA, left: 60 + CS + 14, top: 1784 });
  comp.push({ input: await grain((i.seed ?? 1) + 83, 0.05), blend: 'overlay' });
  return sharp(bg).composite(comp).png().toBuffer();
}
