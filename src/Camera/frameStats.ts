/**
 * Cheap measurements of the live preview, used to check that locking
 * exposure / white balance / focus kept the picture looking the same.
 * (Browsers have no "AE lock": the app can only switch to manual and supply
 * values, and the values cameras report while on auto are often stale.)
 */

export type FrameStats = {
  /** Mean luma, 0-255 */
  luma: number;
  /** Mean red / blue (white balance indicator) */
  redBlue: number;
  /** Variance of the Laplacian (focus indicator; higher = sharper) */
  sharpness: number;
};

const SAMPLE_WIDTH = 160;
let canvas: HTMLCanvasElement | undefined;

export const measureFrame = (video: HTMLVideoElement): FrameStats | undefined => {
  if (!video.videoWidth || !video.videoHeight) return undefined;
  const w = SAMPLE_WIDTH;
  const h = Math.max(1, Math.round((SAMPLE_WIDTH * video.videoHeight) / video.videoWidth));
  canvas ??= document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return undefined;
  ctx.drawImage(video, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  const gray = new Float32Array(w * h);
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    gray[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }
  const n = gray.length;

  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      const lap = 4 * gray[p] - gray[p - 1] - gray[p + 1] - gray[p - w] - gray[p + w];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  const mean = count ? sum / count : 0;
  return {
    luma: (0.2126 * r + 0.7152 * g + 0.0722 * b) / n,
    redBlue: (r + 1) / (b + 1),
    sharpness: count ? sumSq / count - mean * mean : 0,
  };
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Average a few frames to smooth out noise and small movements */
export const measureAverage = async (
  video: HTMLVideoElement,
  samples = 3
): Promise<FrameStats | undefined> => {
  const all: FrameStats[] = [];
  for (let i = 0; i < samples; i++) {
    if (i > 0) await sleep(70);
    const s = measureFrame(video);
    if (s) all.push(s);
  }
  if (all.length === 0) return undefined;
  const avg = (k: keyof FrameStats) => all.reduce((a, s) => a + s[k], 0) / all.length;
  return { luma: avg("luma"), redBlue: avg("redBlue"), sharpness: avg("sharpness") };
};

/**
 * After a settings change: wait until the preview stops changing, then
 * return its stats. Cameras take a few frames to apply a change, so we wait
 * at least MIN_MS, then until two readings ~100 ms apart agree (MAX_MS cap).
 * Usually ~300-400 ms instead of a fixed worst-case wait.
 */
const MIN_MS = 250;
const MAX_MS = 1200;
const close = (a: FrameStats, b: FrameStats) =>
  Math.abs(a.luma - b.luma) <= Math.max(1, a.luma * 0.02) &&
  Math.abs(Math.log(a.redBlue / b.redBlue)) <= 0.015 &&
  Math.abs(a.sharpness - b.sharpness) <= Math.max(a.sharpness, b.sharpness) * 0.15;

export const settledStats = async (
  video: HTMLVideoElement
): Promise<FrameStats | undefined> => {
  const start = performance.now();
  await sleep(MIN_MS - 100);
  let prev = measureFrame(video);
  while (performance.now() - start < MAX_MS) {
    await sleep(100);
    const next = measureFrame(video);
    if (!next) return prev;
    if (prev && close(prev, next)) {
      return {
        luma: (prev.luma + next.luma) / 2,
        redBlue: (prev.redBlue + next.redBlue) / 2,
        sharpness: (prev.sharpness + next.sharpness) / 2,
      };
    }
    prev = next;
  }
  return prev;
};
