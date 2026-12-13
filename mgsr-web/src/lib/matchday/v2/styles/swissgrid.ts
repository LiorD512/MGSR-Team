/**
 * SWISS GRID — the International Typographic Style.
 *
 * A visible modular grid is the actual layout law, not decoration: the real
 * photo sits duotoned inside ONE grid cell (never full-bleed), fixture facts
 * run as a strict label/value table, one signal colour against black and
 * off-white paper. Objective, confident — the deliberate opposite of every
 * loud/maximal style already shipped.
 *
 * Researched from Swiss / International Typographic Style: grid as structure,
 * a single accent colour, type carrying the hierarchy over imagery.
 *
 * Variants: 0 Swiss red · 1 Club colour · 2 Ink-only (no accent)
 */
import sharp from 'sharp';
import { type RenderV2Input, V2_W, V2_H, textLayer, text, onCanvas } from '../render';
import { hasSecond, secondSheet } from '../kit/second';
import { abs, root, sheet } from '../kit/compose';
import { grain } from '../kit/texture';
import { fitCutout, seat } from '../kit/place';
import { fitText, splitName } from '../kit/fit';
import { posterDate, countdownLabel } from '../kit/dates';
import { matchPalette } from '../kit/palette';
import type { BrandOptions } from '../kit/brand';

export const SWISSGRID_BRAND: BrandOptions = { corner: 'bottom-right', size: 56, margin: 28 };

const PAPER = '#f5f3ee';
const INK = '#101010';
const LINE = '#c9c5bb';
const GREY = '#8a8578';
const SWISS_RED = '#ff3000';

const MARGIN = 60;
const COLS = 6;

async function duotone(cut: Buffer, tint: string): Promise<Buffer> {
  const m = await sharp(cut).metadata();
  const w = m.width ?? 1, h = m.height ?? 1;
  const alpha = await sharp(cut).ensureAlpha().extractChannel(3).raw().toBuffer();
  const grey = await sharp(cut).flatten({ background: PAPER }).greyscale().clahe({ width: 40, height: 40, maxSlope: 5 }).toColourspace('b-w').raw().toBuffer();
  const r = parseInt(tint.slice(1, 3), 16) / 255, g = parseInt(tint.slice(3, 5), 16) / 255, b = parseInt(tint.slice(5, 7), 16) / 255;
  const out = Buffer.alloc(w * h * 4);
  for (let k = 0; k < w * h; k++) {
    const v = grey[k];
    out[k * 4] = Math.round(v * r);
    out[k * 4 + 1] = Math.round(v * g);
    out[k * 4 + 2] = Math.round(v * b);
    out[k * 4 + 3] = alpha[k];
  }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
}

export async function renderSwissgrid(i: RenderV2Input): Promise<Buffer> {
  const f = i.facts;
  const v = (i.variant ?? 0) % 3;
  const seed = i.seed ?? 1;
  const pd = posterDate(f.date);
  const countdown = countdownLabel(f.date);
  const time = f.time ?? 'TBC';
  const dateShort = pd ? pd.short : f.date;
  const { given, surname } = splitName(i.playerName);
  const SUR = surname.toUpperCase();

  let accent = SWISS_RED;
  if (v === 1) {
    const playerCrest = f.playerSide === 'home' ? i.homeCrest : i.awayCrest;
    const oppCrest = f.playerSide === 'home' ? i.awayCrest : i.homeCrest;
    const p = i.palette ?? (await matchPalette(playerCrest, oppCrest));
    accent = p.home;
  } else if (v === 2) {
    accent = INK;
  }

  const colW = (V2_W - MARGIN * 2) / COLS;
  const photoLeft = MARGIN;
  const photoTop = 240;
  const photoW = colW * 3;
  const photoH = 980;

  let figSheet = await sharp({ create: { width: V2_W, height: V2_H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  if (i.layers.cutAction) {
    const fit = await fitCutout(i.layers.cutAction, photoH, photoW * 0.92);
    const pos = seat(fit, photoLeft + photoW / 2, photoTop, photoH);
    const duo = await duotone(fit.img, v === 2 ? INK : '#1a1a1a');
    // clip to the grid cell so the photo never bleeds outside its column
    const cellMask = sheet(`<rect x="${photoLeft}" y="${photoTop}" width="${photoW}" height="${photoH}" fill="#fff"/>`);
    const placed = await onCanvas(duo, fit.w, fit.h, pos.left, pos.top);
    figSheet = await sharp(placed).composite([{ input: await sharp(cellMask).png().toBuffer(), blend: 'dest-in' }]).png().toBuffer();
  }

  const gridLines: string[] = [];
  for (let c = 0; c <= COLS; c++) {
    const x = MARGIN + c * colW;
    gridLines.push(`<line x1="${x}" y1="${MARGIN}" x2="${x}" y2="${V2_H - MARGIN}" stroke="${LINE}" stroke-width="1"/>`);
  }
  const rowsY = [140, 240, 1220, 1340, 1460, 1580, 1700, 1820];
  for (const y of rowsY) gridLines.push(`<line x1="${MARGIN}" y1="${y}" x2="${V2_W - MARGIN}" y2="${y}" stroke="${LINE}" stroke-width="1"/>`);

  const sans = (x: number, y: number, s: string, size = 20, color = INK, weight = 400, spacing = 0) =>
    `<text x="${x}" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="${size}" font-weight="${weight}" fill="${color}" letter-spacing="${spacing}">${s}</text>`;

  const factCol = MARGIN + colW * 3 + 30;
  const factW = colW * 3 - 60;
  const facts: Array<[string, string]> = [
    ['HOME', f.homeTeam.toUpperCase()],
    ['AWAY', f.awayTeam.toUpperCase()],
    ['DATE', dateShort],
    ['KICK-OFF', time],
    ...(f.venue ? [['VENUE', f.venue.toUpperCase()] as [string, string]] : []),
  ];
  let factSvg = '';
  rowsY.slice(2).forEach((y, idx) => {
    const row = facts[idx];
    if (!row) return;
    const fit = fitText(row[1], factW, 'SpaceMono', 26, 16, 0);
    factSvg += sans(factCol, y - 36, row[0], 13, GREY, 700, 3);
    factSvg += sans(factCol, y - 10, fit.text, fit.size, INK, 700, 0);
  });

  const titleFit = fitText('MATCHDAY', colW * COLS - colW - 40, 'ArchivoBlack', 46, 30, 1);
  const nameFit = fitText(SUR, V2_W - MARGIN * 2 - 220, 'ArchivoBlack', 28, 18, 1);

  const svg = Buffer.from(
    `<svg width="${V2_W}" height="${V2_H}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${V2_W}" height="${V2_H}" fill="${PAPER}"/>` +
      gridLines.join('') +
      `<rect x="${MARGIN}" y="${MARGIN}" width="${colW}" height="80" fill="${accent}"/>` +
      sans(MARGIN + colW + 20, MARGIN + 50, titleFit.text, titleFit.size, INK, 900, 1) +
      sans(MARGIN, MARGIN + 120, i.squadNumber ?? '', 15, GREY, 700, 2) +
      sans(photoLeft + photoW + 20, 200, '№', 18, accent, 700, 0) +
      factSvg +
      (countdown ? sans(factCol, rowsY[rowsY.length - 1] - 36, 'COUNTDOWN', 13, GREY, 700, 3) + sans(factCol, rowsY[rowsY.length - 1] - 10, countdown, 22, accent, 700, 0) : '') +
      `<rect x="${MARGIN}" y="${V2_H - MARGIN - 90}" width="${V2_W - MARGIN * 2}" height="2" fill="${INK}"/>` +
      sans(MARGIN, V2_H - MARGIN - 30, nameFit.text, nameFit.size, INK, 900, 1) +
      (given ? sans(MARGIN, V2_H - MARGIN - 60, given.toUpperCase(), 14, GREY, 700, 3) : '') +
      sans(V2_W - MARGIN - 180, V2_H - MARGIN - 30, i.squadNumber ? `#${i.squadNumber}` : '', 28, accent, 900, 0) +
      `</svg>`
  );
  const base = await sharp(svg).png().toBuffer();

  // Second real photo: a smaller duotoned thumbnail in the facts column's
  // lower-right grid cell, keeping the grid's one-cell-one-thing discipline.
  const second = hasSecond(i)
    ? await secondSheet(i, { height: 380, cx: factCol + factW - 90, top: rowsY[2] - 30, opacity: 1, maxW: 180, treatment: { kind: 'duotone', dark: INK, light: INK } })
    : null;

  const comp: sharp.OverlayOptions[] = [{ input: figSheet }, ...(second ? [{ input: second }] : [])];
  comp.push({ input: await grain(seed + 29, 0.04), blend: 'overlay' });
  return sharp(base).composite(comp).png().toBuffer();
}
