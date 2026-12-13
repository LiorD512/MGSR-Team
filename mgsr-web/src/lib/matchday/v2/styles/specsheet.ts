/**
 * SPEC SHEET — the match treated as an engineered product, not a portrait.
 *
 * The real cutout is duotoned into a flat industrial grey-blue (a "product
 * render"), leader-line callouts tag real anatomy (head / kit / boots) the way
 * a tech-pack diagram annotates a garment, a dimension rule runs down the
 * margin, and the fixture is set as a literal spec table. One safety-orange
 * accent, monospace type throughout.
 *
 * Researched from techwear / streetwear "spec-sheet" vector systems: diagrams,
 * badge templates and callouts built to read as engineered, not decorative.
 *
 * All text renders through satori with the kit's embedded SpaceMono font
 * (never raw SVG <text> with a system "Courier New" fallback — that font
 * isn't installed in the render environment and silently substitutes a wider
 * proportional font, which overflowed the canvas on narrower/wider fitted
 * figures). Only pure vector shapes (lines, rects, circles) are raw SVG.
 *
 * Variants: 0 Orange (safety) · 1 Cyan (lab) · 2 Olive (field)
 */
import sharp from 'sharp';
import { type RenderV2Input, V2_W, V2_H, textLayer, text, onCanvas, bottomFade, emptySheet } from '../render';
import { hasSecond, secondSheet } from '../kit/second';
import { abs, root, sheet } from '../kit/compose';
import { grain } from '../kit/texture';
import { squareBadge } from '../kit/badges';
import { fitCutout, seat } from '../kit/place';
import { fitText, estimateWidth, splitName } from '../kit/fit';
import { posterDate, countdownLabel } from '../kit/dates';
import type { BrandOptions } from '../kit/brand';

export const SPECSHEET_BRAND: BrandOptions = { corner: 'top-right', size: 60, margin: 30 };

const THEMES = [
  { accent: '#ff5a1f', tint: '#3a4450' },
  { accent: '#20d0e0', tint: '#2f4048' },
  { accent: '#b8c23a', tint: '#3c4234' },
];
const INK = '#e8eef2';
const LINE = '#4a5560';
const PANEL = '#161b20';
const PANEL_DARK = '#0d1013';
const FONT = 'SpaceMono';

/** Duotone a real cutout into the panel's flat industrial grey, alpha preserved. */
async function industrial(cut: Buffer, tint: string): Promise<Buffer> {
  const m = await sharp(cut).metadata();
  const w = m.width ?? 1, h = m.height ?? 1;
  const alpha = await sharp(cut).ensureAlpha().extractChannel(3).raw().toBuffer();
  const grey = await sharp(cut)
    .flatten({ background: '#808080' })
    .greyscale()
    .clahe({ width: 40, height: 40, maxSlope: 5 })
    .linear(0.82, 70)
    .toColourspace('b-w')
    .raw()
    .toBuffer();
  const r = parseInt(tint.slice(1, 3), 16) / 255, g = parseInt(tint.slice(3, 5), 16) / 255, b = parseInt(tint.slice(5, 7), 16) / 255;
  const out = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = grey[i];
    out[i * 4] = Math.round(v * r);
    out[i * 4 + 1] = Math.round(v * g);
    out[i * 4 + 2] = Math.round(v * b);
    out[i * 4 + 3] = alpha[i];
  }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
}

export async function renderSpecsheet(i: RenderV2Input): Promise<Buffer> {
  const f = i.facts;
  const T = THEMES[(i.variant ?? 0) % THEMES.length];
  const seed = i.seed ?? 1;
  const two = hasSecond(i);
  const pd = posterDate(f.date);
  const countdown = countdownLabel(f.date);
  const time = f.time ?? 'TBC';
  const dateShort = pd ? pd.short : f.date;
  const { given, surname } = splitName(i.playerName);
  const SUR = surname.toUpperCase();
  const CX = two ? 640 : 540;

  // The figure, fitted to a known box so callout anchors are computed in the
  // SAME coordinate space the figure is drawn in (not guessed independently).
  let figSheet = await emptySheet();
  let left = CX, top = 430, w = 0, h = 0;
  let cropped = false;
  if (i.layers.cutAction) {
    const fit = await fitCutout(i.layers.cutAction, 1150, two ? 560 : 760);
    const seatPos = seat(fit, CX, 430, 1150);
    left = seatPos.left;
    top = seatPos.top;
    w = fit.w;
    h = fit.h;
    cropped = fit.cropped;
    const duo = await industrial(fit.img, T.tint);
    const faded = cropped ? await bottomFade(duo, 62) : duo;
    figSheet = await onCanvas(faded, w, h, left, top);
  }

  // Leader-line callouts anchored to the actual fitted-figure box. The label
  // TEXT is rendered via satori/SpaceMono (real embedded font, real measured
  // width via estimateWidth — no system-font fallback risk), while the
  // leader-line geometry stays as cheap raw SVG. Label x is clamped so a
  // wider/narrower-than-usual fitted figure never pushes a label off-canvas.
  const SAFE_RIGHT = V2_W - 40;
  const SAFE_LEFT = 40;
  const LABEL_SIZE = 17;
  const LABEL_SPACING = 1.2;
  const lines: string[] = [];
  const labels: Array<{ x: number; y: number; s: string; align: 'left' | 'right' }> = [];
  const callout = (fx: number, fy: number, lx: number, ly: number, tx: number, ty: number, label: string, align: 'left' | 'right' = 'left') => {
    const estW = estimateWidth(label, LABEL_SIZE, FONT, LABEL_SPACING);
    let textX = align === 'left' ? tx + 10 : tx - 10 - estW;
    if (align === 'left' && textX + estW > SAFE_RIGHT) textX = SAFE_RIGHT - estW;
    if (align === 'right' && textX < SAFE_LEFT) textX = SAFE_LEFT;
    lines.push(
      `<circle cx="${fx}" cy="${fy}" r="4" fill="${T.accent}"/>` +
        `<line x1="${fx}" y1="${fy}" x2="${lx}" y2="${ly}" stroke="${T.accent}" stroke-width="1.5"/>` +
        `<line x1="${lx}" y1="${ly}" x2="${tx}" y2="${ty}" stroke="${T.accent}" stroke-width="1.5"/>`
    );
    labels.push({ x: textX, y: ty - LABEL_SIZE + 2, s: label, align: 'left' });
  };

  const headX = left + w * 0.44, headY = top + (cropped ? 10 : h * 0.05);
  const shirtX = left + w * 0.5, shirtY = top + h * 0.33;
  const bootX = left + w * 0.34, bootY = top + h * 0.95;

  callout(headX, headY, Math.min(headX + 150, SAFE_RIGHT - 20), headY - 26, Math.min(headX + 160, SAFE_RIGHT - 10), headY - 26, 'HEAD — IDENTITY LOCKED');
  callout(shirtX, shirtY, Math.min(shirtX + 210, SAFE_RIGHT - 20), shirtY, Math.min(shirtX + 220, SAFE_RIGHT - 10), shirtY, 'KIT — HOME ISSUE');
  callout(bootX, bootY, Math.max(bootX - 170, SAFE_LEFT + 20), bootY + 18, Math.max(bootX - 250, SAFE_LEFT + 10), bootY + 18, 'FOOTWEAR — MATCH SPEC', 'right');

  const PAD = 40, MARGIN = 60;
  const homeLine = fitText(f.homeTeam.toUpperCase(), V2_W - 600 - PAD - MARGIN, FONT, 22, 15, 1);
  const awayLine = fitText(f.awayTeam.toUpperCase(), V2_W - 600 - PAD - MARGIN, FONT, 22, 15, 1);
  const venueLine = f.venue ? fitText(f.venue.toUpperCase(), 360, FONT, 18, 13, 1) : null;
  const fixtureStr = `${homeLine.text}  vs  ${awayLine.text}`;
  const nameStr = `${SUR}${given ? `, ${given.toUpperCase()}` : ''}${i.squadNumber ? ` — #${i.squadNumber}` : ''}`;
  const nameFit = fitText(nameStr, V2_W - 80 - 56, FONT, 28, 18, 1);

  // vector-only sheet: panel, frame, registration marks, dimension rule, data
  // panel box, leader lines — no text here.
  const vectors = sheet(
    `<rect width="${V2_W}" height="${V2_H}" fill="${PANEL}"/>` +
      `<rect x="40" y="40" width="${V2_W - 80}" height="${V2_H - 80}" fill="none" stroke="${LINE}" stroke-width="1"/>` +
      `<g stroke="${LINE}" stroke-width="1">` +
      `<line x1="40" y1="60" x2="60" y2="60"/><line x1="50" y1="50" x2="50" y2="70"/>` +
      `<line x1="${V2_W - 40}" y1="60" x2="${V2_W - 60}" y2="60"/><line x1="${V2_W - 50}" y1="50" x2="${V2_W - 50}" y2="70"/>` +
      `</g>` +
      `<g stroke="${LINE}" stroke-width="1"><line x1="${left - 40}" y1="${top}" x2="${left - 40}" y2="${top + h}"/>` +
      `<line x1="${left - 48}" y1="${top}" x2="${left - 32}" y2="${top}"/><line x1="${left - 48}" y1="${top + h}" x2="${left - 32}" y2="${top + h}"/></g>` +
      lines.join('') +
      `<rect x="40" y="${V2_H - 360}" width="${V2_W - 80}" height="320" fill="${PANEL_DARK}" stroke="${LINE}" stroke-width="1"/>`
  );
  const base = await sharp(vectors).png().toBuffer();

  const mono = (x: number, y: number, s: string, size: number, color = INK, spacing = 1) =>
    text(abs(y, x, { fontFamily: FONT, fontSize: `${size}px`, color, letterSpacing: `${spacing}px` }), s);

  const textNodes = [
    mono(60, 78, 'MATCHDAY // SPEC SHEET', 26, INK, 2),
    mono(60, 112, `FIG. ${seed % 900}-A  —  SCALE 1:1  —  REV ${1 + (seed % 5)}`, 13, LINE, 0.5),
    mono(V2_W - 230, 78, 'DOC NO.', 11, LINE, 1),
    mono(V2_W - 230, 100, `${(seed % 900).toString().padStart(3, '0')}.MD.II`, 17, T.accent, 0.5),
    mono(left - 90, top + h / 2 - 7, `${h}mm`, 12, LINE, 0.5),
    ...labels.map((l) => mono(l.x, l.y, l.s, LABEL_SIZE, INK, LABEL_SPACING)),
    mono(68, V2_H - 335, 'PLAYER', 12, LINE, 1.5),
    mono(68, V2_H - 305, nameFit.text, nameFit.size, INK, 0.5),
    mono(68, V2_H - 250, 'FIXTURE', 12, LINE, 1.5),
    mono(68, V2_H - 222, fixtureStr, 19, INK, 0.5),
    mono(68, V2_H - 178, 'KICK-OFF', 12, LINE, 1.5),
    mono(68, V2_H - 150, time, 23, T.accent, 0.5),
    mono(300, V2_H - 178, 'DATE', 12, LINE, 1.5),
    mono(300, V2_H - 150, dateShort, 17, INK, 0.5),
    ...(venueLine ? [mono(540, V2_H - 178, 'VENUE', 12, LINE, 1.5), mono(540, V2_H - 150, venueLine.text, 15, INK, 0.5)] : []),
    ...(countdown ? [mono(68, V2_H - 98, `> ${countdown}`, 15, T.accent, 1)] : []),
    mono(V2_W - 60 - estimateWidth('REFS', 12, FONT, 1.5), 136, 'REFS', 12, LINE, 1.5),
  ];
  const textLayerBuf = await textLayer(root(textNodes));

  // Second real photo: duotoned the same industrial grey as the hero so both
  // figures read as the same "product render", not a colour photo next to one.
  const second = two
    ? await secondSheet(i, { height: 760, cx: 220, top: 760, flip: true, opacity: 0.92, fadeStart: 86, maxW: 360, treatment: { kind: 'duotone', dark: '#0d1013', light: T.tint } })
    : null;

  // Crests sit top-right, clear of the boot callout and the data panel.
  const CS = 90;
  const refsY = 160;
  const [cH, cA] = await Promise.all([squareBadge(i.homeCrest, CS, { fill: PANEL_DARK, stroke: LINE, strokeWidth: 2, radius: 4 }), squareBadge(i.awayCrest, CS, { fill: PANEL_DARK, stroke: LINE, strokeWidth: 2, radius: 4 })]);

  const comp: sharp.OverlayOptions[] = [
    ...(second ? [{ input: second }] : []),
    { input: figSheet },
    { input: textLayerBuf },
  ];
  if (cH) comp.push({ input: cH, left: V2_W - 60 - CS * 2 - 14, top: refsY });
  if (cA) comp.push({ input: cA, left: V2_W - 60 - CS, top: refsY });
  comp.push({ input: await grain(seed + 71, 0.06), blend: 'overlay' });
  return sharp(base).composite(comp).png().toBuffer();
}
