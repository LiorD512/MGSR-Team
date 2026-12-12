/**
 * Figure-fitting helpers: a player cutout must stay inside the region a style
 * reserves for it, whatever shape the photo is (narrow full-body, waist-up
 * portrait, arms-out celebration…).
 */
import sharp from 'sharp';

/**
 * Scale for a cutout so it fits a `maxW` × `targetH` box: height-limited for
 * normal full-body photos (identical to the old behaviour), width-limited for
 * wide / waist-up photos.
 */
export function boxScale(w: number, h: number, targetH: number, maxW?: number, bodyW?: number): number {
  const byH = targetH / h;
  // Width cap applies to the BODY (torso mass), not the bounding box, so
  // outstretched arms or a ball no longer shrink the whole figure.
  return maxW ? Math.min(byH, maxW / (bodyW ?? w)) : byH;
}

/**
 * Width (in source pixels) of the main body mass: the span holding the middle
 * 90% of opaque pixels, widened for shoulders. Arms-out poses and balls sit in the
 * tails and are ignored, but never wider than the bounding box.
 */
export async function bodyWidth(buf: Buffer): Promise<number> {
  const m = await sharp(buf).metadata();
  const W = m.width ?? 1;
  const { data, info } = await sharp(buf).ensureAlpha().extractChannel(3).resize({ width: 160 }).raw().toBuffer({ resolveWithObject: true });
  const col = new Array<number>(info.width).fill(0);
  let total = 0;
  for (let y = 0; y < info.height; y++)
    for (let x = 0; x < info.width; x++) {
      const a = data[y * info.width + x] > 128 ? 1 : 0;
      col[x] += a;
      total += a;
    }
  if (!total) return W;
  let acc = 0, lo = 0, hi = info.width - 1;
  for (let x = 0; x < info.width; x++) { acc += col[x]; if (acc >= total * 0.07) { lo = x; break; } }
  acc = 0;
  for (let x = info.width - 1; x >= 0; x--) { acc += col[x]; if (acc >= total * 0.07) { hi = x; break; } }
  const span = ((hi - lo + 1) / info.width) * W * 1.3;
  return Math.max(Math.min(span, W), W * 0.45);
}

/**
 * True when the photo was cropped at the bottom (e.g. a waist-up shot): the
 * last rows are one wide, solid band (a cut torso). Feet and a ball on the
 * ground also touch the bottom, but as separate narrow blobs — measured on real
 * cutouts: full-body 0.17–0.22 coverage, waist-up 0.45 — so we require BOTH
 * high coverage and a long continuous run.
 */
export async function isCroppedBottom(buf: Buffer): Promise<boolean> {
  const { data, info } = await sharp(buf).ensureAlpha().extractChannel(3).resize({ width: 120 }).raw().toBuffer({ resolveWithObject: true });
  const rows = Math.max(2, Math.round(info.height * 0.015));
  let opaque = 0;
  let longest = 0;
  for (let y = info.height - rows; y < info.height; y++) {
    let run = 0;
    for (let x = 0; x < info.width; x++) {
      if (data[y * info.width + x] > 128) {
        opaque++;
        run++;
        if (run > longest) longest = run;
      } else run = 0;
    }
  }
  return opaque / (rows * info.width) > 0.32 && longest / info.width > 0.3;
}

/**
 * Remove debris from a transparent cutout: stray specks and rectangular
 * background leftovers that survived the chroma key. The main body (largest
 * connected region) is always kept, plus any other region that looks like a
 * real part of the player (a ball or boot: sizeable and not box-shaped).
 * Never throws; returns the input untouched on any problem or when nothing
 * needs removing.
 */
export async function cleanCutout(buf: Buffer): Promise<Buffer> {
  try {
    const meta = await sharp(buf).metadata();
    const W = meta.width ?? 0;
    const H = meta.height ?? 0;
    if (!W || !H) return buf;
    const gw = 200;
    const gh = Math.max(1, Math.round((H / W) * gw));
    const { data } = await sharp(buf).ensureAlpha().extractChannel(3).resize(gw, gh, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
    const label = new Int32Array(gw * gh).fill(0);
    const comps: { area: number; x0: number; y0: number; x1: number; y1: number }[] = [{ area: 0, x0: 0, y0: 0, x1: 0, y1: 0 }];
    const stack: number[] = [];
    for (let s = 0; s < gw * gh; s++) {
      if (data[s] <= 40 || label[s]) continue;
      const id = comps.length;
      const c = { area: 0, x0: gw, y0: gh, x1: 0, y1: 0 };
      comps.push(c);
      stack.push(s);
      label[s] = id;
      while (stack.length) {
        const p = stack.pop()!;
        const x = p % gw, y = (p / gw) | 0;
        c.area++;
        if (x < c.x0) c.x0 = x;
        if (x > c.x1) c.x1 = x;
        if (y < c.y0) c.y0 = y;
        if (y > c.y1) c.y1 = y;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
            const q = ny * gw + nx;
            if (data[q] > 40 && !label[q]) { label[q] = id; stack.push(q); }
          }
      }
    }
    if (comps.length <= 2) return buf;
    let main = 1;
    for (let k = 2; k < comps.length; k++) if (comps[k].area > comps[main].area) main = k;
    const keep = new Uint8Array(comps.length);
    keep[main] = 1;
    for (let k = 1; k < comps.length; k++) {
      if (k === main) continue;
      const c = comps[k];
      const rel = c.area / comps[main].area;
      const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
      const fill = c.area / (bw * bh);
      const boxy = fill > 0.9 && bw > 6 && bh > 6;
      if (rel >= 0.012 && !boxy) keep[k] = 1;
    }
    if (keep.every((v, k) => k === 0 || v === 1)) return buf;
    // Mask at grid resolution, grown by one cell so kept regions keep soft edges.
    const mask = Buffer.alloc(gw * gh * 4, 255);
    for (let y = 0; y < gh; y++)
      for (let x = 0; x < gw; x++) {
        let on = 0;
        for (let dy = -1; dy <= 1 && !on; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
            if (keep[label[ny * gw + nx]]) { on = 1; break; }
          }
        mask[(y * gw + x) * 4 + 3] = on ? 255 : 0;
      }
    const big = await sharp(mask, { raw: { width: gw, height: gh, channels: 4 } }).resize(W, H, { kernel: 'nearest' }).png().toBuffer();
    return await sharp(buf).ensureAlpha().composite([{ input: big, blend: 'dest-in' }]).png().toBuffer();
  } catch {
    return buf;
  }
}

/**
 * True when a "cutout" still contains a rectangle of the ORIGINAL photo (the stands,
 * the pitch…) because the background removal missed part of it. A real player is
 * never a solid box, so two signatures give it away:
 *   1. the top / left / right border of the trimmed cutout is almost fully opaque
 *      for several rows (a head or an arm only touches an edge for a few pixels);
 *   2. a very large, perfectly solid rectangle that does not rest on the bottom edge
 *      (a waist-up photo legitimately has a solid torso, but it touches the bottom).
 * Measured on real local-model cutouts: border runs are 0 %, a leftover box gives 20-40 %.
 * Conservative on purpose: when unsure it says false.
 */
export async function isBoxedCutout(buf: Buffer): Promise<boolean> {
  try {
    const { data, info } = await sharp(buf).ensureAlpha().extractChannel(3).resize({ width: 100 }).raw().toBuffer({ resolveWithObject: true });
    const w = info.width;
    const h = info.height;
    const on = (x: number, y: number) => data[y * w + x] > 128;
    const rowFrac = (y: number) => {
      let c = 0;
      for (let x = 0; x < w; x++) if (on(x, y)) c++;
      return c / w;
    };
    const colFrac = (x: number) => {
      let c = 0;
      for (let y = 0; y < h; y++) if (on(x, y)) c++;
      return c / h;
    };
    const run = (n: number, frac: (i: number) => number, from: 'start' | 'end') => {
      let r = 0;
      for (let k = 0; k < n; k++) {
        const i = from === 'start' ? k : n - 1 - k;
        if (frac(i) >= 0.9) r++;
        else break;
      }
      return r;
    };
    if (run(h, rowFrac, 'start') >= Math.max(4, Math.round(h * 0.08))) return true;
    const side = Math.max(4, Math.round(w * 0.08));
    if (run(w, colFrac, 'start') >= side || run(w, colFrac, 'end') >= side) return true;

    // Largest solid rectangle (histogram method).
    const heights = new Array<number>(w).fill(0);
    let best = { area: 0, width: 0, height: 0, bottom: 0 };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) heights[x] = on(x, y) ? heights[x] + 1 : 0;
      const stack: number[] = [];
      for (let x = 0; x <= w; x++) {
        const cur = x === w ? 0 : heights[x];
        while (stack.length && heights[stack[stack.length - 1]] >= cur) {
          const hh = heights[stack.pop()!];
          const left = stack.length ? stack[stack.length - 1] + 1 : 0;
          const ww = x - left;
          if (hh * ww > best.area) best = { area: hh * ww, width: ww, height: hh, bottom: y };
        }
        stack.push(x);
      }
    }
    return best.width >= w * 0.62 && best.height >= h * 0.38 && best.bottom < h - 2;
  } catch {
    return false;
  }
}
