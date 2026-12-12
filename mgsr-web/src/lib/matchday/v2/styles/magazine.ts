/**
 * MAGAZINE COVER — the player on the front of a glossy sports monthly.
 *
 * A giant serif masthead the player's head breaks in front of, a surname
 * headline over the lower torso, a round "kick-off" sticker, an issue strip and
 * a three-column fixture footer with a (purely decorative) barcode. Every line
 * of copy is a real fact; nothing editorial is invented.
 *
 * Variants: 0 Studio (light) · 1 Noir · 2 Club colour
 */
import sharp from 'sharp';
import { isCroppedBottom } from '../kit/figure';
import { type RenderV2Input, V2_W, V2_H, placeLayer, textLayer, text, div, contactShadow } from '../render';
import { hasSecond, secondSheet } from '../kit/second';
import { abs, root, sheet, barcodeSvg } from '../kit/compose';
import { relightCutout } from '../kit/relight';
import { grain } from '../kit/texture';
import { discBadge } from '../kit/badges';
import { matchPalette, mix, readableOn } from '../kit/palette';
import { fitFontSize, fitText, splitName, compLineFit } from '../kit/fit';
import { posterDate, countdownLabel } from '../kit/dates';
import { makeRng } from '../kit/prng';
import type { BrandOptions } from '../kit/brand';

export const MAGAZINE_BRAND: BrandOptions = { corner: 'bottom-right', size: 72, margin: 36 };

export async function renderMagazine(i: RenderV2Input): Promise<Buffer> {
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

  const T =
    v === 1
      ? { bg: '#0a0a0c', glow: '#2a2418', ink: '#f4efe4', accent: '#d8af4e', onAccent: '#14110a', rim: '#d8af4e' }
      : v === 2
        ? { bg: mix(p.home, '#000000', 0.25), glow: mix(p.home, '#ffffff', 0.25), ink: readableOn(mix(p.home, '#000000', 0.25)), accent: '#ffe14a', onAccent: '#14110a', rim: '#ffffff' }
        : { bg: '#e8e4db', glow: '#f7f4ee', ink: '#111114', accent: '#d71920', onAccent: '#ffffff', rim: '#ffffff' };
  const FOOT = 1500;

  const bg = await sharp(
    sheet(
      `<rect width="${V2_W}" height="${V2_H}" fill="${T.bg}"/><rect width="${V2_W}" height="${V2_H}" fill="url(#g)"/>`,
      `<radialGradient id="g" cx="62%" cy="38%" r="75%"><stop offset="0" stop-color="${T.glow}" stop-opacity="0.95"/><stop offset="1" stop-color="${T.glow}" stop-opacity="0"/></radialGradient>`
    )
  ).png().toBuffer();

  const lit = i.layers.cutAction ? await relightCutout(i.layers.cutAction, { tint: T.rim, amount: 0.12, wrap: 0.8 }) : null;
  const cx = two ? 700 : 640;
  const hero = await placeLayer(lit, 1330, (w) => ({ left: Math.round(cx - w / 2), top: 235 }), { fade: true, fadeStart: 84, maxW: two ? 600 : 800 });
  const second = await secondSheet(i, { height: 1120, cx: 270, top: 430, flip: true, opacity: 0.95, fadeStart: 80, maxW: 460, treatment: { kind: 'photo', brightness: 0.82, saturation: 0.85 } });

  // Masthead first (the hero draws over it), then footer gradient, then cover copy.
  const MAST = 'MATCHDAY';
  const mastSize = fitFontSize(MAST, 1000, 'DMSerif', 300, 120, -4);
  const stripTxt = pd ? pd.long : f.date;
  const kick = compLineFit(f, 520, 'Bebas', 30, 16, 6);
  const mast = await textLayer(
    root([
      text(abs(34, 50, { fontFamily: 'Bebas', fontSize: '30px', letterSpacing: '6px', color: T.ink, opacity: 0.8 }), fitText(stripTxt, 470, 'Bebas', 30, 18, 6).text),
      text(abs(34, 560, { fontFamily: 'Bebas', fontSize: `${kick.size}px`, letterSpacing: '6px', color: T.ink, opacity: 0.8, width: '470px', justifyContent: 'flex-end' }), kick.text),
      text(abs(82, 28, { fontFamily: 'DMSerif', fontSize: `${mastSize}px`, lineHeight: 1, letterSpacing: '-4px', color: T.ink }), MAST),
    ])
  );
  const rules = sheet(
    `<rect x="50" y="76" width="${V2_W - 100}" height="3" fill="${T.ink}" opacity="0.8"/>` +
      `<rect x="50" y="${FOOT + 60}" width="${V2_W - 100}" height="2" fill="${T.ink}" opacity="0.55"/>`
  );
  const footFade = sheet(
    `<rect y="1000" width="${V2_W}" height="${V2_H - 1000}" fill="url(#f)"/>`,
    `<linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${T.bg}" stop-opacity="0"/><stop offset="0.38" stop-color="${T.bg}" stop-opacity="0.96"/><stop offset="1" stop-color="${T.bg}" stop-opacity="1"/></linearGradient>`
  );

  const surFit = fitFontSize(SUR, 940, 'DMSerif', 250, 110, -3);
  const rng = makeRng((i.seed ?? 1) + 303);
  const barcode = sheet(
    `<rect x="838" y="1776" width="196" height="96" fill="#ffffff"/>${barcodeSvg(rng, 848, 1784, 176, 66, '#111114')}`
  );
  const lab = (top: number, left: number, s: string) => text(abs(top, left, { fontFamily: 'ArchivoBlack', fontSize: '20px', letterSpacing: '4px', color: T.accent }), s);
  const copy = await textLayer(
    root([
      ...(given ? [text(abs(1262, 56, { fontFamily: 'Bebas', fontSize: '50px', letterSpacing: '14px', color: T.accent }), given.toUpperCase() + (i.squadNumber ? `   #${i.squadNumber}` : ''))] : []),
      text(abs(1290, 48, { fontFamily: 'DMSerif', fontSize: `${surFit}px`, lineHeight: 1, letterSpacing: '-3px', color: T.ink }), SUR),
      // footer columns
      lab(FOOT + 86, 56, 'KICK-OFF'),
      text(abs(FOOT + 112, 52, { fontFamily: 'DMSerif', fontSize: '124px', lineHeight: 1, color: T.ink }), time),
      lab(FOOT + 86, 380, 'THE FIXTURE'),
      text(abs(FOOT + 116, 380, { fontFamily: 'DMSerif', fontSize: '46px', lineHeight: 1.05, width: '440px', color: T.ink }), `${f.homeTeam} vs ${f.awayTeam}`),
      ...(f.venue ? [text(abs(FOOT + 282, 380, { fontFamily: 'Bebas', fontSize: '30px', letterSpacing: '4px', color: T.ink, opacity: 0.75, width: '440px' }), fitText(f.venue.toUpperCase(), 440, 'Bebas', 30, 18, 4).text)] : []),
      lab(FOOT + 86, 840, 'DATE'),
      text(abs(FOOT + 112, 840, { fontFamily: 'DMSerif', fontSize: '62px', lineHeight: 1, color: T.ink }), pd ? pd.weekday : ''),
      text(abs(FOOT + 176, 840, { fontFamily: 'DMSerif', fontSize: '62px', lineHeight: 1, color: T.ink }), pd ? `${pd.day} ${pd.month}` : f.date),
    ])
  );

  // Round kick-off sticker, slightly rotated.
  const sticker = await textLayer(
    root([
      div(
        { position: 'absolute', left: '46px', top: '560px', width: '200px', height: '200px', borderRadius: '100px', background: T.accent, flexDirection: 'column', alignItems: 'center', justifyContent: 'center', transform: 'rotate(-12deg)' },
        [
          text({ fontFamily: 'Bebas', fontSize: '30px', letterSpacing: '5px', color: T.onAccent }, countdown ?? 'MATCH DAY'),
          text({ fontFamily: 'Anton', fontSize: '74px', lineHeight: 1, color: T.onAccent }, time),
        ]
      ),
    ])
  );

  const CS = 96;
  const [cH, cA] = await Promise.all([
    discBadge(i.homeCrest, CS, { fill: '#ffffff', ring: T.ink, ringWidth: 3 }),
    discBadge(i.awayCrest, CS, { fill: '#ffffff', ring: T.ink, ringWidth: 3 }),
  ]);

  // The masthead sits BEHIND the player so his head breaks in front of the letters.
  const comp: sharp.OverlayOptions[] = [
    { input: mast },
    { input: rules },
    ...(second ? [{ input: second }] : []),
    ...(cropped ? [] : [{ input: contactShadow(cx, 1280, 360) }]),
    { input: hero },
    { input: footFade },
    { input: copy },
    { input: sticker },
    { input: barcode },
  ];
  if (cH) comp.push({ input: cH, left: 56, top: FOOT + 250 });
  if (cA) comp.push({ input: cA, left: 56 + CS + 20, top: FOOT + 250 });
  comp.push({ input: await grain((i.seed ?? 1) + 33, 0.06), blend: 'overlay' });
  return sharp(bg).composite(comp).png().toBuffer();
}
