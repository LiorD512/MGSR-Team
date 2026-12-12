/**
 * LED BOARD — the poster as a stadium LED wall.
 *
 * The whole poster is composed flat, then "LED-ified": sampled onto a 6 px pixel
 * grid, each pixel drawn as a round lit dot with dark gaps, plus a soft bloom.
 * The player is still the real photograph (just seen through the LED grid);
 * the two mono variants render the entire wall in a single LED colour.
 *
 * Variants: 0 Full colour · 1 Amber · 2 Red alert
 */
import sharp from 'sharp';
import { type RenderV2Input, V2_W, V2_H, placeLayer, textLayer, text } from '../render';
import { hasSecond, secondSheet } from '../kit/second';
import { abs, root, sheet } from '../kit/compose';
import { discBadge } from '../kit/badges';
import { fitFontSize, fitText, splitName, compLineFit } from '../kit/fit';
import { posterDate, countdownLabel } from '../kit/dates';
import type { BrandOptions } from '../kit/brand';

export const LED_BRAND: BrandOptions = { corner: 'top-right', size: 70, margin: 34 };

const CELL = 6;
const THEMES = [
  { led: '#ff9d00', white: '#fff1d6', dim: '#e86a00', mono: null as string | null },
  { led: '#ff9d00', white: '#ffc766', dim: '#e86a00', mono: '#ff9d00' },
  { led: '#ff3326', white: '#ff9a90', dim: '#b81a10', mono: '#ff3326' },
];

/** Map the photo's brightness onto one LED colour (black → colour), alpha untouched. */
async function monoTone(buf: Buffer, color: string): Promise<Buffer> {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const c = { r: parseInt(color.slice(1, 3), 16), g: parseInt(color.slice(3, 5), 16), b: parseInt(color.slice(5, 7), 16) };
  for (let k = 0; k < data.length; k += 4) {
    const y = Math.min(1, ((0.299 * data[k] + 0.587 * data[k + 1] + 0.114 * data[k + 2]) / 255) * 1.1);
    data[k] = c.r * y;
    data[k + 1] = c.g * y;
    data[k + 2] = c.b * y;
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

async function ledify(flat: Buffer): Promise<Buffer> {
  const sw = Math.round(V2_W / CELL);
  const sh = Math.round(V2_H / CELL);
  const small = await sharp(flat).resize(sw, sh, { kernel: 'lanczos3' }).modulate({ brightness: 1.12, saturation: 1.1 }).png().toBuffer();
  const up = await sharp(small).resize(V2_W, V2_H, { kernel: 'nearest' }).png().toBuffer();
  const mask = sheet(
    `<rect width="${V2_W}" height="${V2_H}" fill="#000"/><rect width="${V2_W}" height="${V2_H}" fill="url(#d)"/>`,
    `<pattern id="d" width="${CELL}" height="${CELL}" patternUnits="userSpaceOnUse"><circle cx="${CELL / 2}" cy="${CELL / 2}" r="${CELL * 0.42}" fill="#fff"/></pattern>`
  );
  const dotted = await sharp(up).composite([{ input: mask, blend: 'multiply' }]).png().toBuffer();
  const bloom = await sharp(dotted).blur(12).modulate({ brightness: 1.25 }).png().toBuffer();
  return sharp(dotted).composite([{ input: bloom, blend: 'screen' }]).png().toBuffer();
}

export async function renderLedBoard(i: RenderV2Input): Promise<Buffer> {
  const f = i.facts;
  const T = THEMES[(i.variant ?? 0) % THEMES.length];
  const two = hasSecond(i);
  const pd = posterDate(f.date);
  const countdown = countdownLabel(f.date);
  const time = f.time ?? 'TBC';
  const { given, surname } = splitName(i.playerName);
  const SUR = surname.toUpperCase();
  const dateShort = pd ? pd.short : f.date;

  const mono = async (b: Buffer | null) => (b && T.mono ? monoTone(b, T.mono) : b);
  const cut = await mono(i.layers.cutAction);
  const hero = await placeLayer(cut, 1120, (w) => ({ left: Math.round((two ? 640 : 540) - w / 2), top: 310 }), { fade: true, fadeStart: 93, maxW: two ? 600 : 780 });
  const secondBase = i.layers.heroIsDistinct ? await mono(i.layers.hero) : null;
  const second = two && secondBase
    ? await secondSheet({ ...i, layers: { ...i.layers, hero: secondBase } }, { height: 950, cx: 250, top: 480, flip: true, opacity: 0.95, fadeStart: 90, maxW: 420, treatment: { kind: 'photo', brightness: 0.9 } })
    : null;

  const titleSize = fitFontSize('MATCHDAY', 960, 'Anton', 230, 120, 6);
  const kick = compLineFit(f, 940, 'Bebas', 44, 22, 10);
  const surFit = fitFontSize(SUR, 760, 'Anton', 150, 80, 4);
  const fade = sheet(
    `<rect y="1180" width="${V2_W}" height="${V2_H - 1180}" fill="url(#f)"/>`,
    `<linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="0.28" stop-color="#000" stop-opacity="0.92"/><stop offset="1" stop-color="#000" stop-opacity="1"/></linearGradient>`
  );
  const lines = sheet(
    `<rect x="50" y="1292" width="${V2_W - 100}" height="10" fill="${T.dim}"/><rect x="50" y="1672" width="${V2_W - 100}" height="10" fill="${T.dim}"/>`
  );
  const copy = await textLayer(
    root([
      text(abs(54, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Bebas', fontSize: `${kick.size}px`, letterSpacing: '10px', color: T.dim }), kick.text),
      text(abs(100, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Anton', fontSize: `${titleSize}px`, lineHeight: 1, letterSpacing: '6px', color: T.led }), 'MATCHDAY'),
      ...(given || i.squadNumber ? [text(abs(1136, 54, { fontFamily: 'Bebas', fontSize: '52px', letterSpacing: '14px', color: T.dim }), `${given.toUpperCase()}${i.squadNumber ? `${given ? '   ' : ''}#${i.squadNumber}` : ''}`)] : []),
      text(abs(1176, 50, { fontFamily: 'Anton', fontSize: `${surFit}px`, lineHeight: 1, letterSpacing: '4px', color: T.white }), SUR),
      text(abs(1318, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Anton', fontSize: `${fitFontSize(dateShort, 900, 'Anton', 112, 70, 4)}px`, lineHeight: 1, letterSpacing: '4px', color: T.white }), dateShort),
      text(abs(1420, 0, { width: `${V2_W}px`, justifyContent: 'center', fontFamily: 'Anton', fontSize: '232px', lineHeight: 1, letterSpacing: '4px', color: T.led }), time),
      text(abs(1700, 200, { width: '680px', justifyContent: 'center', fontFamily: 'Bebas', fontSize: `${fitFontSize(f.homeTeam.toUpperCase(), 660, 'Bebas', 58, 36, 5)}px`, letterSpacing: '5px', color: T.white }), f.homeTeam.toUpperCase()),
      text(abs(1762, 200, { width: '680px', justifyContent: 'center', fontFamily: 'Bebas', fontSize: `${fitFontSize(`VS ${f.awayTeam.toUpperCase()}`, 660, 'Bebas', 58, 36, 5)}px`, letterSpacing: '5px', color: T.dim }), `VS ${f.awayTeam.toUpperCase()}`),
      ...(f.venue ? [text(abs(1832, 200, { width: '680px', justifyContent: 'center', fontFamily: 'Bebas', fontSize: '40px', letterSpacing: '8px', color: T.dim }), fitText(f.venue.toUpperCase(), 660, 'Bebas', 40, 28, 8).text)] : []),
      ...(countdown ? [text(abs(1146, 0, { width: `${V2_W - 54}px`, justifyContent: 'flex-end', fontFamily: 'Anton', fontSize: '56px', letterSpacing: '8px', color: T.led }), countdown)] : []),
    ])
  );
  const CS = 130;
  const [cH, cA] = await Promise.all([
    discBadge(i.homeCrest, CS, { fill: '#ffffff', ring: T.dim, ringWidth: 10 }),
    discBadge(i.awayCrest, CS, { fill: '#ffffff', ring: T.dim, ringWidth: 10 }),
  ]);

  const flat = await sharp(sheet(`<rect width="${V2_W}" height="${V2_H}" fill="#050505"/>`))
    .composite([
      ...(second ? [{ input: second }] : []),
      { input: hero },
      { input: fade },
      { input: lines },
      { input: copy },
      ...(cH ? [{ input: cH, left: 54, top: 1704 }] : []),
      ...(cA ? [{ input: cA, left: V2_W - 54 - CS, top: 1704 }] : []),
    ])
    .png()
    .toBuffer();

  const wall = await ledify(flat);
  // Bezel: dark vignette edge + a thin lit frame so it reads as a physical board.
  const bezel = sheet(
    `<rect width="${V2_W}" height="${V2_H}" fill="url(#v)"/><rect x="14" y="14" width="${V2_W - 28}" height="${V2_H - 28}" fill="none" stroke="#000" stroke-width="28"/>` +
      `<rect x="28" y="28" width="${V2_W - 56}" height="${V2_H - 56}" fill="none" stroke="${T.dim}" stroke-width="2" opacity="0.5"/>`,
    `<radialGradient id="v" cx="50%" cy="48%" r="75%"><stop offset="0.6" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.55"/></radialGradient>`
  );
  return sharp(wall).composite([{ input: bezel }]).png().toBuffer();
}
