/**
 * Local background removal (server-only): MODNet via Transformers.js / ONNX Runtime.
 *
 * Why: asking Gemini to repaint the background magenta sometimes leaves part of the
 * original photo (a rectangle of stands) behind the player. This model cuts the
 * player out of the ORIGINAL pixels (no repainting, so the face is untouched), runs
 * in ~0.3 s on CPU, and costs nothing per poster. It is optional: if the package or
 * model cannot load (e.g. a serverless size limit), every function returns null and
 * the caller falls back to the Gemini cutout.
 *
 *   MATCHDAY_CUTOUT = auto (default: local model first, Gemini as fallback)
 *                   | gemini (old behaviour) | matte (local model only)
 *   TRANSFORMERS_CACHE = where the ~26 MB model is cached (default: OS temp dir)
 *
 * Model: Xenova/modnet (MODNet, Apache-2.0).
 */
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { cleanCutout } from './figure';

export type CutoutMode = 'auto' | 'gemini' | 'matte';

export function cutoutMode(): CutoutMode {
  const m = (process.env.MATCHDAY_CUTOUT ?? 'auto').trim().toLowerCase();
  return m === 'gemini' || m === 'matte' ? m : 'auto';
}

type Segmenter = (img: unknown) => Promise<unknown>;

/**
 * Loaded at RUN time on purpose (webpackIgnore): the package is optional. If it is not
 * installed (e.g. `npm install` was not run yet) the build still compiles, this throws
 * at call time, and the caller falls back to the Gemini cutout.
 */
const TF_MODULE = '@huggingface/transformers';
async function loadTf(): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return import(/* webpackIgnore: true */ TF_MODULE);
}
let segmenter: Promise<Segmenter> | null = null;

async function getSegmenter(): Promise<Segmenter> {
  if (!segmenter) {
    segmenter = (async () => {
      const tf = await loadTf();
      tf.env.cacheDir = process.env.TRANSFORMERS_CACHE || path.join(os.tmpdir(), 'mgsr-hf-cache');
      const pipe = (await tf.pipeline('background-removal', 'Xenova/modnet', { dtype: 'fp32' })) as Segmenter;
      return pipe;
    })();
    segmenter.catch(() => {
      segmenter = null; // allow a later retry (e.g. a transient download failure)
    });
  }
  return segmenter;
}

/** A trimmed transparent PNG of the player, or null when the model is unavailable / unsure. */
export async function matteCutout(photo: Buffer): Promise<Buffer | null> {
  if (cutoutMode() === 'gemini') return null;
  try {
    const { data, info } = await sharp(photo, { failOn: 'none' })
      .rotate()
      .resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const tf = await loadTf();
    const seg = await getSegmenter();
    const input = new tf.RawImage(new Uint8ClampedArray(data), info.width, info.height, 3);
    const out = (await seg(input)) as unknown;
    const o = (Array.isArray(out) ? out[0] : out) as { data: Uint8ClampedArray; width: number; height: number; channels: number } | undefined;
    if (!o || o.channels !== 4) return null;
    const png = await sharp(Buffer.from(o.data.buffer, o.data.byteOffset, o.data.byteLength), { raw: { width: o.width, height: o.height, channels: 4 } }).png().toBuffer();

    // Sanity: a person fills a sensible share of the frame. Nothing / everything = the model failed.
    const alpha = await sharp(png).extractChannel(3).resize({ width: 120 }).raw().toBuffer();
    let opaque = 0;
    for (let k = 0; k < alpha.length; k++) if (alpha[k] > 128) opaque++;
    const share = opaque / alpha.length;
    if (share < 0.02 || share > 0.9) return null;

    const cleaned = await cleanCutout(png);
    return await sharp(cleaned).trim({ threshold: 1 }).png().toBuffer();
  } catch (e) {
    console.warn('[matchday matte] unavailable:', (e as Error).message);
    return null;
  }
}
