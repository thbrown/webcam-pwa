/**
 * Auto interval and smart pacing for timelapses.
 *
 * Every captured frame carries a tiny greyscale "signature" (SIG_SIZE²
 * pixels) so we can tell how much the scene changed between frames without
 * decoding the full-size JPEGs again.
 */

/** Auto interval: first gap between frames */
export const AUTO_START_INTERVAL_MS = 1000;
/**
 * Auto interval: on reaching this many frames, every other frame is dropped
 * and the interval doubles. The video is always 600-1200 frames (20-40 s at
 * 30 fps), however long the recording runs, and storage stays bounded.
 */
export const AUTO_MAX_FRAMES = 1200;

/** Smart pacing never skips more than this many frames per frame shown */
export const MAX_SPEEDUP = 8;
/**
 * Change at or below this percentile is "nothing happening" (sensor noise),
 * at or above BUSY_PERCENTILE is "busy" and plays frame by frame
 */
const CALM_PERCENTILE = 0.1;
const BUSY_PERCENTILE = 0.95;
/** Busy must be this much above calm, else the scene is evenly paced */
const MIN_CONTRAST = 1.5;
/** Frames either side used to smooth the change (no sudden speed jumps) */
const SMOOTH_RADIUS = 3;

export const SIG_SIZE = 64;

let sigCanvas: OffscreenCanvas | HTMLCanvasElement | undefined;
const getSigContext = () => {
  if (!sigCanvas) {
    if (typeof OffscreenCanvas !== "undefined") {
      sigCanvas = new OffscreenCanvas(SIG_SIZE, SIG_SIZE);
    } else {
      sigCanvas = document.createElement("canvas");
      sigCanvas.width = sigCanvas.height = SIG_SIZE;
    }
  }
  return sigCanvas.getContext("2d", { willReadFrequently: true }) as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D;
};

/** Greyscale SIG_SIZE x SIG_SIZE thumbnail of an image or video frame */
export const frameSignature = (
  source: CanvasImageSource
): Uint8Array | undefined => {
  try {
    const ctx = getSigContext();
    ctx.drawImage(source, 0, 0, SIG_SIZE, SIG_SIZE);
    const { data } = ctx.getImageData(0, 0, SIG_SIZE, SIG_SIZE);
    const sig = new Uint8Array(SIG_SIZE * SIG_SIZE);
    for (let i = 0; i < sig.length; i++) {
      const p = i * 4;
      sig[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    }
    return sig;
  } catch (e) {
    console.warn("Couldn't compute frame signature", e);
    return undefined;
  }
};

/** For frames captured before signatures existed (or restored sets) */
export const signatureFromBlob = async (
  blob: Blob
): Promise<Uint8Array | undefined> => {
  try {
    const bitmap = await createImageBitmap(blob, {
      resizeWidth: SIG_SIZE,
      resizeHeight: SIG_SIZE,
      resizeQuality: "low",
    });
    const sig = frameSignature(bitmap);
    bitmap.close();
    return sig;
  } catch (e) {
    console.warn("Couldn't decode frame for signature", e);
    return undefined;
  }
};

/**
 * How different two frames look, ignoring overall brightness (so leftover
 * exposure flicker doesn't count as "something happening").
 */
export const signatureChange = (a: Uint8Array, b: Uint8Array): number => {
  const n = Math.min(a.length, b.length);
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  const offset = (meanA - meanB) / n;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += Math.abs(a[i] - b[i] - offset);
  }
  return sum / n;
};

/**
 * Smart pacing: which frames to keep. Each frame "costs" between
 * 1/MAX_SPEEDUP (nothing happening) and 1 (busy), scaled between this
 * video's own calm and busy levels; a frame is shown each time
 * the running cost passes a whole number. Busy stretches therefore play every
 * frame and calm ones are sped through, and no frame is ever shown twice.
 * Frames without a signature count as busy.
 */
export const pacedIndices = (
  signatures: (Uint8Array | undefined)[]
): number[] => {
  const n = signatures.length;
  const all = signatures.map((_, i) => i);
  if (n < 3) return all;

  // change[i] = difference between frame i-1 and i (NaN when unknown)
  const change: number[] = [NaN];
  for (let i = 1; i < n; i++) {
    const a = signatures[i - 1];
    const b = signatures[i];
    change.push(a && b ? signatureChange(a, b) : NaN);
  }

  const smoothed = change.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let j = i - SMOOTH_RADIUS; j <= i + SMOOTH_RADIUS; j++) {
      if (j >= 1 && j < n && !isNaN(change[j])) {
        sum += change[j];
        count++;
      }
    }
    return count ? sum / count : NaN;
  });

  const known = smoothed.filter((v) => !isNaN(v)).sort((a, b) => a - b);
  if (known.length === 0) return all;
  const at = (q: number) =>
    known[Math.min(known.length - 1, Math.floor(known.length * q))];
  const calm = at(CALM_PERCENTILE);
  const busy = at(BUSY_PERCENTILE);
  if (!(busy > 0) || busy < calm * MIN_CONTRAST) return all;

  const picked = [0];
  let acc = 0;
  for (let i = 1; i < n; i++) {
    const cost = isNaN(smoothed[i])
      ? 1
      : Math.min(
          1,
          Math.max(1 / MAX_SPEEDUP, (smoothed[i] - calm) / (busy - calm))
        );
    acc += cost;
    if (acc >= 1 - 1e-9) {
      picked.push(i);
      acc -= 1;
    }
  }
  if (picked[picked.length - 1] !== n - 1) picked.push(n - 1);
  return picked;
};
