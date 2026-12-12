/**
 * Shared figure helpers for the V4 styles: fit a cutout to a box by body width,
 * seat it on the canvas, flat-colour silhouettes and die-cut (sticker) outlines.
 * Pure image operations on the operator's real cutout; nothing is generated.
 */
import sharp from 'sharp';
import { boxScale, bodyWidth, isCroppedBottom } from './figure';

export interface Fit {
  img: Buffer;
  w: number;
  h: number;
  /** True for a waist-up / bottom-cropped photo. */
  cropped: boolean;
}

/** Scale a cutout to fit `targetH` tall × `maxW` (body width) wide. */
export async function fitCutout(buf: Buffer, targetH: number, maxW: number): Promise<Fit> {
  const m = await sharp(buf).metadata();
  const s = boxScale(m.width ?? 1, m.height ?? 1, targetH, maxW, await bodyWidth(buf));
  const h = Math.max(1, Math.round((m.height ?? 1) * s));
  const img = await sharp(buf).resize({ height: h }).png().toBuffer();
  const mm = await sharp(img).metadata();
  return { img, w: mm.width ?? 1, h, cropped: await isCroppedBottom(img) };
}

/** Top-left for a fitted figure: feet on the box bottom, or head at the box top when cropped. */
export function seat(f: Fit, cx: number, boxTop: number, boxH: number): { left: number; top: number } {
  return { left: Math.round(cx - f.w / 2), top: f.cropped ? boxTop : boxTop + (boxH - f.h) };
}

/** The cutout's silhouette filled with one flat colour (alpha preserved). */
export async function silhouette(buf: Buffer, color: string): Promise<Buffer> {
  const alpha = await sharp(buf).ensureAlpha().extractChannel(3).toBuffer();
  const m = await sharp(buf).metadata();
  const rgb = await sharp({ create: { width: m.width ?? 1, height: m.height ?? 1, channels: 3, background: color } }).png().toBuffer();
  return sharp(rgb).joinChannel(alpha).png().toBuffer();
}

/**
 * Die-cut outline: the silhouette grown by ~`px` pixels, filled with `color`.
 * Returned buffer is larger than the cutout by `px` on every side; draw it at
 * (left - px, top - px).
 */
export async function outline(buf: Buffer, px: number, color: string): Promise<Buffer> {
  const m = await sharp(buf).metadata();
  const w = (m.width ?? 1) + px * 2;
  const h = (m.height ?? 1) + px * 2;
  const padded = await sharp(buf).ensureAlpha().extend({ top: px, bottom: px, left: px, right: px, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  // sharp runs linear() BEFORE blur() whatever the call order, so each growth step is two
  // passes (blur, then amplify). Several small steps follow the silhouette far more
  // faithfully than one big blur, which would round everything into a blob.
  const steps = Math.max(1, Math.round(px / 9));
  const sigma = Math.max(0.6, px / steps / 1.38);
  let cur = await sharp(padded).extractChannel(3).png().toBuffer();
  for (let k = 0; k < steps; k++) {
    const soft = await sharp(cur).blur(sigma).png().toBuffer();
    cur = await sharp(soft).linear(12, 0).png().toBuffer();
  }
  const alpha = await sharp(cur).blur(1.2).toBuffer();
  const rgb = await sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
  return sharp(rgb).joinChannel(alpha).png().toBuffer();
}

/** Soft drop shadow of a silhouette (same size as the input, black, blurred). */
export async function dropShadow(buf: Buffer, blur: number, opacity: number): Promise<Buffer> {
  const soft = await sharp(buf).ensureAlpha().extractChannel(3).blur(Math.max(0.5, blur)).png().toBuffer();
  const alpha = await sharp(soft).linear(opacity, 0).png().toBuffer();
  const m = await sharp(buf).metadata();
  const rgb = await sharp({ create: { width: m.width ?? 1, height: m.height ?? 1, channels: 3, background: '#000000' } }).png().toBuffer();
  return sharp(rgb).joinChannel(alpha).png().toBuffer();
}
